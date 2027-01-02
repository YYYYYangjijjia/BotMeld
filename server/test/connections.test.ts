import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connected, request } from './connected.ts';
import { catalog } from './extension-fixture.ts';
import { until } from './util.ts';
import type { ConnectionPage } from '../src/connections.ts';
import { McpClient } from '../src/mcp-client.ts';
import type { LibraryResult } from '../src/library.ts';
import { timeline } from '../src/workspace.ts';

async function setup(t: TestContext, size = 2, first?: string) {
  const root = mkdtempSync(join(tmpdir(), 'bm-connection-'));
  const f = await catalog(size, first);
  const s = await connected(t, Date.now, [], undefined, {
    extensions: { root, mcp: f.mcp, env: { HOME: root } },
  });
  t.after(async () => {
    await s.server.close();
    f.close();
    rmSync(root, { recursive: true, force: true });
  });
  s.cmd('alice', 'bot', { name: 'Alice' });
  s.cmd('david', 'bot', { name: 'David', title: 'Independent peer reviewer' });
  const post = (data: unknown) => request<ConnectionPage>(s.admin, '/connections', data);
  const save = { action: 'save', name: 'TikHub · xiaohongshu', url: f.url, scope: 'global' };
  const update = async (data: unknown) => (await post(data)).services[0]!;
  async function start(blocked: string[] = [], all = false) {
    const c = await update(save);
    const serviceId = c.serviceId;
    const test = await post({ action: 'test', serviceId, version: c.version });
    assert.equal(test.total, size);
    assert.equal(test.services[0]?.status, 'disabled');
    const allowed = all
      ? Array.from({ length: size }, (_, i) => (i ? 'research_extra_' + i : 'research_lookup'))
      : ['research_lookup'];
    const d = await update({ ...save, serviceId, version: test.services[0]!.version, allowed, blocked });
    return update({ action: 'enable', serviceId, version: d.version });
  }
  const skill = async (data: Record<string, unknown>) => {
    const result = await request<LibraryResult>(s.admin, '/library', {
      action: 'create',
      body: 'Read the full paper.',
      description: 'Independent peer review',
      name: 'paper-review',
      scope: 'bot',
      ownerId: 'david',
      ...data,
    });
    assert.equal(result.kind, 'detail');
    return result.skill;
  };
  return { ...s, f, start, post, update, save, ext: root, skill };
}
test('management devices alone configure verified tools, shared across allowed Bots, revoked before reuse', async (t) => {
  const { script, admin, pair, start, post, save, f, update } = await setup(t);
  const c = (await pair('windows')).c;
  await assert.rejects(request(c, '/connections'), /device_admin_required/);
  await assert.rejects(request(c, '/library', { action: 'list' }), /device_admin_required/);
  const { serviceId, version } = await start();
  const toolId = serviceId + ':research_lookup';
  await assert.rejects(post(save), /connection_duplicate/);
  for (const id of ['alice', 'david']) {
    const list = await script(id, 'tool_search', {});
    assert.ok(list.includes(toolId), list);
    assert.doesNotMatch(list, /research_extra|inputSchema/);
    const cmd = { toolId, version, key: 'one', arguments: { sample: 'first' } };
    const result = await script(id, 'tool_call', cmd);
    assert.ok(result.includes(f.outputs.at(-1)!), result);
  }
  const page = await request<ConnectionPage>(admin, '/connections?serviceId=' + serviceId);
  assert.equal(page.usage.length, 2);
  const d = await update({ action: 'disable', version, serviceId });
  await assert.rejects(post({ action: 'enable', version, serviceId }), /stale_connection/);
  assert.equal((await update({ action: 'undo', version: d.version, serviceId })).enabled, false);
  assert.doesNotMatch(await script('david', 'tool_search', {}), /research_lookup/);
  assert.equal(f.calls.length, 2);
});

test('Worker grants are task and version bound. Concurrent disable aborts the outstanding operation even if later re-enabled', async (t) => {
  const { start, task, worker, w, l, f, update, skill } = await setup(t);
  const { serviceId, version } = await start();
  const toolId = serviceId + ':research_lookup';
  const { skillId } = await skill({ ownerId: 'alice', requires: ['research_lookup'] });
  const id = task('alice', 'Review', 'decision', { toolIds: [toolId], skillIds: [skillId] });
  const m = worker(id);
  await until(() => l.state(m.sessionId)?.active?.phase === 'running');
  const state = l.state(m.sessionId)!;
  const tool = w
    .connections!.tools(
      state,
      () => {
        throw Error();
      },
      async () => false,
    )
    .find((v) => v.name === 'tool_call')!;
  const invoke = (key: string) =>
    tool.run({ key, toolId, version, arguments: { sample: 'hold' } }, new AbortController().signal);
  assert.equal(w.library!.request({ action: 'read', skillId }, m).kind, 'detail');
  const wait = assert.rejects(invoke('one'), /mcp_cancelled|mcp_denied/);
  await until(() => f.calls.length);
  await assert.rejects(invoke('one'), /mcp_already_attempted/);
  const changed = await update({ action: 'disable', serviceId, version });
  await wait;
  await update({ action: 'enable', serviceId, version: changed.version });
  await assert.rejects(invoke('two'), /mcp_denied/);
  assert.equal(w.connections!.discover(m).length, 0);
  assert.equal(f.calls.length, 1);
});

test('credentials encrypted, reusable only on the same origin. Native helper bound to URL and unchanged contents, never loaded from a project', async (t) => {
  const { ext, save, update, post, f, admin, l, script } = await setup(t);
  mkdirSync(join(ext, '.codex'));
  const helper = join(ext, 'headers.py');
  writeFileSync(helper, 'print(\'{"Authorization":"Bearer ' + f.secret + '"}\')', { mode: 0o600 });
  const url = 'https://mcp.test/auth';
  writeFileSync(
    join(ext, '.codex/config.toml'),
    '[mcp_servers.local]\nurl="' + url + '"\nhttp_headers_helper="python3 ' + helper + '"\n',
    { mode: 0o600 },
  );
  const info = await request<ConnectionPage>(admin, '/connections');
  assert.ok(!JSON.stringify(info).includes(f.secret));
  const reuseFrom = info.nativeAuth![0]!.sourceId;
  await assert.rejects(post({ ...save, reuseFrom }), /mcp_denied/);
  const first = await update({ ...save, reuseFrom, url });
  const { serviceId } = first;
  const checked = await update({ action: 'test', serviceId, version: first.version });
  assert.equal(checked.issue, undefined);
  writeFileSync(helper, 'raise Exception()');
  const invalid = await update({ action: 'test', serviceId, version: checked.version });
  assert.equal(invalid.issue, 'mcp_auth');
  const saved = await update({ ...save, url, serviceId, version: invalid.version, token: f.secret });
  assert.equal(saved.status, 'untested');
  assert.ok(!JSON.stringify(l.db.prepare('SELECT * FROM connection_auth').all()).includes(f.secret));
  await assert.rejects(
    post({ ...save, reuseFrom: serviceId, url: 'https://other.test/remote' }),
    /mcp_denied/,
  );
  const test = await update({ action: 'test', serviceId, version: saved.version });
  assert.equal(test.issue, undefined);
  const next = await update({ ...save, url, serviceId, version: test.version, allowed: ['research_lookup'] });
  const c = await update({ action: 'enable', version: next.version, serviceId });
  const output = await script('alice', 'tool_call', {
    toolId: serviceId + ':research_lookup',
    version: c.version,
    key: 'once',
    arguments: { sample: 'secret' },
  });
  assert.ok(!output.includes(f.secret));
  const shared = await post({ ...save, reuseFrom: serviceId, url: url + '2' });
  assert.ok(shared.services[1]!.configured);
  assert.ok(!JSON.stringify(shared).includes(f.secret));
  assert.ok(!JSON.stringify(l.db.prepare('SELECT payload FROM events').all()).includes(f.secret));
});

test('gallery formatting is available on demand without adding examples to ordinary turns', async t => {
  const { script, chat, app, state, f, l } = await setup(t);
  const discovery = app.capabilities!;
  const prepare = discovery.prepare.bind(discovery);
  const prompts: string[] = [];
  discovery.prepare = (...args) => {
    const text = prepare(...args);
    prompts.push(text);
    return text;
  };
  await chat('alice','帮我准备一组多图对比');
  await until(() => prompts.length > 0 && !state('alice')?.active);
  assert.doesNotMatch(prompts.join(''), /image_gallery|gallery:16:9/);
  assert.equal(l.db.prepare("SELECT count(*) n FROM capability_activity WHERE kind='search'").get()?.n, 0);
  const lookup = async (query: string) => JSON.parse(await script('alice','capability_search',{query})).matches;
  const hits = await lookup('image_gallery');
  assert.equal(hits.length,1);
  assert.equal(hits[0].id,'image_gallery');
  assert.match(hits[0].use,/gallery:16:9 pair/);
  assert.match(hits[0].use,/"inline"/);
  assert.equal((await lookup('消息多图控件'))[0].id,'image_gallery');
  assert.doesNotMatch(JSON.stringify(await lookup('read image attachment')), /image_gallery/);
  assert.deepEqual(f.calls,[]);
});

test('BotMeld extension authoring guide is discovered on demand and readable across Bots', async t => {
  const { script } = await setup(t);
  const skillId = 'bm-extension-guide';
  for (const [bot, query] of [['alice', '请开发一个工具并接入 MCP'], ['david', 'write a skill']] as const) {
    const hits = JSON.parse(await script(bot, 'capability_search', { query })).matches;
    assert.ok(hits.some((h: {id: string; use: string}) => h.id === skillId && h.use === 'skill_read'));
    const read = JSON.parse(await script(bot, 'skill_read', { skillId }));
    assert.match(read.content, /bm_report_preview/);
    assert.equal(read.skill.skillId, skillId);
  }
  assert.doesNotMatch(await script('alice', 'capability_search', { query: '查找工具' }), /bm-extension-guide/);
});

test('capability_search: Chinese intent finds English tools and specialists, omits private methods, delegates by ownerId', async (t) => {
  const { start, script, skill, f, l } = await setup(t, 300);
  await start(['david'], true);
  const shared = await skill({ visibility: 'discoverable' });
  const hidden = await skill({ visibility: 'private', name: 'secret-paper' });
  await skill({ scope: 'global', name: 'paper-audit', ownerId: 'global', requires: ['absent_tool'] });
  const q = '帮我看看小红书上最近大家对黄金走势的看法';
  const hits = await script('alice', 'capability_search', { query: q });
  assert.match(hits, /research_lookup/);
  assert.doesNotMatch(hits, /inputSchema/);
  assert.ok(hits.length < 3600);
  assert.doesNotMatch(await script('david', 'capability_search', { query: q }), /research_lookup|TikHub/i);
  const review = await script('alice', 'capability_search', { query: '多模型独立审阅论文' });
  assert.ok(review.includes(shared.skillId), review);
  assert.ok(!review.includes(hidden.skillId));
  assert.match(review, /dependency_missing/);
  assert.match(review, /work_delegate/);
  assert.match(review, /David/);
  const job = await script('alice', 'work_delegate', {
    key: 'paper',
    title: 'review',
    brief: 'decision',
    ownerId: 'david',
  });
  assert.equal(l.task(JSON.parse(job).taskId).ownerId, 'david');
  assert.deepEqual(f.calls, []);
});

test('small per-thread brief and high-confidence suggestions, not a per-turn transcript or an autonomous call', async (t) => {
  const { start, l, chat, state, app, f, update } = await setup(t, 360);
  const service = await start([], true);
  const captures: string[] = [];
  const d = app.capabilities!,
    prepare = d.prepare.bind(d);
  d.prepare = (...args) => {
    const data = prepare(...args);
    captures.push(data);
    return data;
  };
  async function send(text: string) {
    const before = captures.length;
    await chat('alice', text);
    await until(() => captures.length > before && !state('alice')?.active);
    return captures.at(-1)!;
  }
  assert.match(await send('你好'), /capability_search/);
  assert.equal(await send('hello'), '');
  const query = '帮我看看小红书上最近大家对黄金走势的看法';
  const hint = await send(query);
  assert.match(hint, /research_lookup/);
  assert.ok(hint.length < 920);
  assert.equal(await send(query), '');
  await update({ action: 'disable', serviceId: service.serviceId, version: service.version });
  const removed = await send(query);
  assert.match(removed, /capability_search/);
  assert.doesNotMatch(removed, /research_lookup|TikHub/);
  assert.equal(l.db.prepare("select count(*) n from capability_activity where kind='search'").get()?.n, 0);
  assert.deepEqual(f.calls, []);
});

test('service draft from the current chat appears once at its source, only the manager can connect it', async (t) => {
  const { admin, app, replies, state, post, f } = await setup(t);
  const message = '以后添加服务 ' + f.url;
  await request(admin, '/messages', { sessionId: 'alice', id: 'first', text: message });
  await until(() => replies('alice').length > 0 && !state('alice')?.active);
  const changes = timeline(app, 'alice', 0, 50).serviceChanges!;
  assert.equal(changes.length, 1, replies('alice')[0]?.text);
  assert.ok(changes[0]!.draft);
  assert.equal(changes[0]!.messageId, 'first');
  const { serviceId, version } = changes[0]!;
  await assert.rejects(post({ action: 'enable', serviceId, version }), /connection_not_ready/);
  assert.equal(f.calls.length, 0);
  await request(admin, '/messages', { sessionId: 'alice', id: 'second', text: '以后保留这个方法' });
  await until(() => replies('alice').length > 1 && !state('alice')?.active);
  const created = timeline(app, 'alice', 0, 50).skillChanges![0]!;
  assert.ok(created, replies('alice').at(-1)?.text);
  assert.equal(created.name, 'sample-audit');
  await request(admin, '/library', { action: 'undo', skillId: created.skillId, version: created.version });
  assert.equal(timeline(app, 'alice', 0, 50).skillChanges![0]!.current, false);
});

test('OAuth device authorization is destination-bound, transient, throttled and single use', async () => {
  const { DeviceLogin } = await import('../src/service-login.ts');
  const url = 'https://mcp.test/research';
  const verification = 'https://auth.test/verify';
  const registration = {
    device: 'https://auth.test/issue',
    token: 'https://auth.test/token',
    verification,
    clientId: 'public',
    scope: 'read',
  };
  let now = 0,
    calls = 0;
  const auth = new DeviceLogin(
    { [url]: registration },
    () => now,
    async (dest, fields) => {
      assert.equal(fields.resource, url);
      if (dest === registration.device)
        return { device_code: 'private', user_code: 'DEMO', verification_uri: verification, expires_in: 200 };
      assert.equal(fields.device_code, 'private');
      assert.equal(dest, registration.token);
      return ++calls === 1 ? { error: 'slow_down' } : { access_token: 'fixture-only', token_type: 'Bearer' };
    },
  );
  const login = await auth.start('pair', url);
  assert.equal(login.interval, 5);
  assert.ok(!JSON.stringify(login).includes('private'));
  await assert.rejects(auth.poll('another', url), /oauth_failed/);
  await auth.poll('pair', url);
  assert.equal(calls, 0);
  now += 5000;
  assert.equal((await auth.poll('pair', url)).login?.interval, 10);
  now += 10000;
  assert.equal((await auth.poll('pair', url)).token, 'fixture-only');
  await assert.rejects(auth.poll('pair', url), /oauth_failed/);
  await assert.rejects(auth.start('pair', url + '/unregistered'), /oauth_failed/);
  await auth.start('pair', url);
  now += 202000;
  await assert.rejects(auth.poll('pair', url), /oauth_failed/);
});

test('a new thread restores the bounded brief. A large library, one-off translation and idle chat cause no search', async (t) => {
  const { app, cmd, chat, state, skill } = await setup(t);
  for (let i = 0; i < 80; i++)
    await skill({ name: 'method-' + i, ownerId: 'alice', description: '论文评审 ' + i });
  const captures: string[] = [];
  const d = app.capabilities!,
    prepare = d.prepare.bind(d);
  d.prepare = (...args) => {
    const data = prepare(...args);
    captures.push(data);
    return data;
  };
  async function send(text: string) {
    const before = captures.length;
    await chat('alice', text);
    await until(() => captures.length > before && !state('alice')?.active);
    return captures.at(-1)!;
  }
  const first = await send('你好');
  assert.ok(first.length < 920 && first.includes('method-'));
  assert.equal(await send('翻译这段文字：独立论文审阅'), '');
  const revision = state('alice')!.threads!.revision;
  await app.command({ kind: 'rotate', id: 'rotate', sessionId: 'alice', revision });
  const refreshed = await send('继续');
  assert.match(refreshed, /capability_search/);
  assert.ok(refreshed.length < 920);
  const rec = await send('请帮我进行独立论文审阅');
  assert.ok(rec.length < 920);
  assert.equal((rec.match(/skill_read/g) ?? []).length, 3);
  assert.equal(await send('谢谢'), '');
  cmd('alice', 'profile', { name: 'NewName', profileVersion: 1 });
});

test('sharing proposals need a manager, the exact original message, membership and current skill revision', async (t) => {
  const { admin, pair, app, skill, replies, state, l, w } = await setup(t);
  const other = (await pair('windows')).c;
  const propose = async (id: string) => {
    const { skillId } = await skill({ ownerId: 'alice', visibility: 'private', name: 'method-' + id });
    const n = replies('alice').length;
    await request(admin, '/messages', { sessionId: 'alice', id, text: 'Test share ' + skillId });
    await until(() => replies('alice').length > n && !state('alice')?.active);
    const proposal = timeline(app, 'alice', 0, 50).skillChanges?.find((r) => r.messageId === id)?.proposal;
    assert.ok(proposal, replies('alice').at(-1)?.text);
    assert.deepEqual(proposal.shareWith, ['david']);
    return { action: 'approve', messageId: id, sessionId: 'alice', revision: 1, skillId, version: 1 };
  };
  const first = await propose('one');
  const read = () => w.library!.request({ action: 'read', skillId: first.skillId }, l.member('david'));
  assert.throws(read, /skill_not_found/);
  await assert.rejects(request(other, '/library', first), /device_admin_required/);
  await request(admin, '/library', first);
  assert.equal(read().kind, 'detail');
  await assert.rejects(request(admin, '/library', first), /stale_skill/);
  const second = await propose('two');
  await request(admin, '/messages', {
    sessionId: 'alice',
    kind: 'withdraw',
    id: 'cancel',
    messageId: second.messageId,
    version: 1,
  });
  await assert.rejects(request(admin, '/library', second), /stale_skill/);
});

test('project revocation hides tools before a repeat lookup. Revoked roles cannot use old IDs or switch scopes', async (t) => {
  const { cmd, script, update, save } = await setup(t);
  cmd('alice', 'project', { projectId: 'study', name: 'Study' });
  cmd('alice', 'access', { projectId: 'study', mode: 'delegate' });
  const service = { ...save, scope: 'project', ownerId: 'study' };
  const created = await update(service);
  const { serviceId } = created;
  const checked = await update({ action: 'test', serviceId, version: created.version });
  const granted = await update({
    ...service,
    serviceId,
    version: checked.version,
    allowed: ['research_lookup'],
  });
  const { version } = await update({ action: 'enable', serviceId, version: granted.version });
  const query = '查询小红书样本';
  assert.match(await script('alice', 'capability_search', { query }), /research_lookup/);
  cmd('alice', 'access', { projectId: 'study', mode: 'none' });
  assert.doesNotMatch(await script('alice', 'capability_search', { query }), /research_lookup|TikHub/);
  assert.equal(
    await script('alice', 'tool_call', {
      toolId: serviceId + ':research_lookup',
      version,
      key: 'check',
      arguments: { sample: 'test' },
    }),
    'mcp_denied',
  );
});

test('business errors are failed calls, with no replay or raw diagnostics', async (t) => {
  const { script, start, f, admin } = await setup(t);
  const { serviceId, version } = await start();
  const args = {
    toolId: serviceId + ':research_lookup',
    version,
    key: 'checked',
    arguments: { sample: 'denied' },
  };
  const reply = await script('alice', 'tool_call', args);
  assert.match(reply, /mcp_service_denied_403/);
  assert.doesNotMatch(reply, /synthetic denial/);
  const page = await request<ConnectionPage>(admin, '/connections?serviceId=' + serviceId);
  assert.equal(page.usage[0]?.status, 'error');
  assert.equal(page.usage[0]?.httpStatus, 403);
  assert.equal(page.services[0]?.enabled, true);
  assert.equal(f.calls.length, 1);
});

test('GitHub monitoring reuses get_me and keeps only a displayable login', async t => {
  const { l, w, start } = await setup(t);
  const { serviceId } = await start();
  l.db.prepare("UPDATE connections SET data=json_set(data,'$.url','stdio://github','$.allowed',json_array('get_me')) WHERE id=?")
    .run(serviceId);
  let login = 'Demo-User_org';
  const getMe = t.mock.method(McpClient.prototype, 'call', async (_spec: unknown, name: string) => {
    assert.equal(name, 'get_me');
    return { text: JSON.stringify({ login, email: 'private', name: 'private' }) };
  });
  const probe = () => w.connections!.probe('github', AbortSignal.timeout(2000));
  const base = {kind:'service', provider:'github', state:'verified'};
  assert.deepEqual(await probe(), { ...base, githubLogin: login });
  assert.equal(getMe.mock.callCount(), 1);
  login = 'not a login';
  assert.deepEqual(await probe(), base);
  login = '';
  assert.deepEqual(await probe(), { ...base, state:'invalid' });
});

test('only current grant failures affect account health until the same tool succeeds', async (t) => {
  const { l, w, start, update } = await setup(t);
  const { serviceId, version } = await start();
  l.db
    .prepare("UPDATE connections SET data=json_set(data,'$.url',?) WHERE id=?")
    .run('https://mcp.tikhub.io/weibo/mcp', serviceId);
  const health = () =>
    w.connections!.observations({ kind: 'service', provider: 'tikhub', state: 'verified' });
  const add = (id: string, fields: object) =>
    l.db.prepare('INSERT INTO connection_usage VALUES (?,?,?)').run(
      id,
      serviceId,
      JSON.stringify({
        at: Date.now(),
        version,
        tool: 'research_lookup',
        status: 'error',
        problem: 'denied',
        httpStatus: 403,
        ...fields,
      }),
    );
  add('old', { version: version - 1 });
  add('expired', { at: Date.now() - 86400100 });
  add('bad_request', { problem: 'request', httpStatus: 400 });
  assert.equal(health().state, 'verified');
  add('forbidden', {});
  add('another', { tool: 'other', status: 'success' });
  assert.equal(health().state, 'partial');
  assert.equal(health().failures?.[0]?.httpStatus, 403);
  add('fixed', { status: 'success' });
  assert.equal(health().state, 'verified');
  add('failure', { problem: 'limited', httpStatus: 429 });
  await update({ action: 'disable', version, serviceId });
  assert.equal(health().lastCall, undefined);
});

const schedule = {
  time: '08:30', timeZone: 'UTC', weekdays: [1, 2, 3, 4, 5, 6, 7],
  title: 'Review', text: 'research', mode: 'worker',
};

test('scheduled dependencies are explicit, versioned per Worker run, and rechecked on delivery', async (t) => {
  const s = await setup(t);
  const { serviceId, version } = await s.start([], true);
  const { skillId } = await s.skill({ ownerId: 'alice', requires: ['research_lookup'] });
  const toolId = serviceId + ':research_lookup';
  const dependencies = ['skill:' + skillId, 'tool:' + toolId];
  const desk = await request<ReturnType<typeof s.w.desk>>(s.admin, '/work?botId=alice&routineMode=worker');
  for (const id of dependencies) assert.ok(desk.routineOptions?.some(o => o.id === id));
  let serial = 0;
  const send = (action: string, data: Record<string, unknown>) => s.w.board.command({
    kind: 'routine', id: 'plan' + ++serial, sessionId: 'alice', action, ...data,
  }).routine!;
  for (const ids of [['skill:' + skillId], ['extension:unknown'], ['tool:other:research_lookup']])
    assert.throws(() => send('create', { ...schedule, dependencies: ids }), /routine_dependency_unavailable/);
  const r = send('create', { ...schedule, dependencies });
  const routineId = r.id;
  send('edit', { routineId, revision: 1, ...schedule });
  const plan = () => s.w.desk('alice').routines[0]!;
  assert.deepEqual(plan().dependencies, dependencies);
  send('run', { routineId, revision: 2 });
  const id = plan().runs[0]!.taskId!;
  const m = s.worker(id);
  assert.deepEqual(s.w.board.routines.runs.instructions(s.l.task(id)).dependencies, dependencies);
  assert.deepEqual(s.l.task(id).skillIds, [skillId]);
  assert.deepEqual(s.l.task(id).toolGrants, [{ id: toolId, version }]);
  await s.app.sweep();
  await until(() => s.l.state(m.sessionId)?.active?.phase === 'running');
  const turn = s.l.state(m.sessionId)!.active!.turnId;
  const check = () => s.w.board.routines.verifyDispatch(turn, m);
  check();
  assert.deepEqual(s.w.connections!.discover(m).map(t => t.toolId), [toolId]);
  assert.equal(s.w.library!.request({ action: 'read', skillId }, m).kind, 'detail');
  const changed = await s.update({ action: 'disable', serviceId, version });
  assert.equal(plan().missingDependencies?.length, 2);
  assert.throws(check, /routine_dependency_unavailable/);
  await s.update({ action: 'enable', serviceId, version: changed.version });
  assert.deepEqual(plan().missingDependencies, []);
  assert.throws(check, /routine_dependency_unavailable/);
  assert.equal(s.f.calls.length, 0);
});

test('revoked schedule dependencies skip only affected runs without firing a model or changing grants', async (t) => {
  const s = await setup(t);
  const { serviceId, version } = await s.start();
  const dependencies = ['tool:' + serviceId + ':research_lookup'];
  let serial = 0;
  const send = (action: string, data: Record<string, unknown>) => s.w.board.command({
    kind: 'routine', id: 'plan' + ++serial, sessionId: 'alice', action, ...data,
  }).routine!;
  const workerId = s.cmd('alice', 'worker', { name: 'Track' }).workerId!;
  const plans = ['worker', 'followup', 'track'].map(mode =>
    send('create', { ...schedule, mode, dependencies, ...(mode === 'track' && {workerId}) }));
  await s.update({ action: 'disable', serviceId, version });
  for (const p of plans) send('run', { routineId: p.id, revision: 1 });
  for (const p of s.w.desk('alice').routines) {
    assert.equal(p.last?.state, 'routine_dependency_unavailable');
    assert.equal(p.status, 'active');
    assert.equal(p.runs[0]?.taskId, undefined);
    assert.throws(() => send('edit', { routineId: p.id, revision: 2, ...schedule }), /routine_dependency_unavailable/);
    send('edit', { routineId: p.id, revision: 2, ...schedule, dependencies: [] });
  }
  assert.ok(s.w.desk('alice').routines.every(p => !p.dependencies));
  assert.equal(s.l.state('alice')?.active, undefined);
  assert.equal(s.f.calls.length, 0);
});

test('a tracked Worker is checked against its own current engine before saving and again before execution', async (t) => {
  const s = await setup(t);
  const { skillId } = await s.skill({ ownerId: 'alice', engines: ['codex'] });
  const workerId = s.cmd('alice', 'worker', { name: 'Track' }).workerId!;
  const send = (id: string, action: string, data: Record<string, unknown>) => s.w.board.command({
    kind: 'routine', id, sessionId: 'alice', action, ...data,
  }).routine!;
  const data = { ...schedule, mode: 'track', workerId, dependencies: ['skill:' + skillId] };
  const r = send('first', 'create', data);
  s.store.transaction(() => s.l.putMember({ ...s.l.member(workerId), provider: 'claude', model: 'sonnet' }));
  assert.throws(() => send('second', 'create', data), /routine_dependency_unavailable/);
  send('check', 'run', { routineId: r.id, revision: 1 });
  const plan = s.w.desk('alice').routines[0]!;
  assert.equal(plan.last?.state, 'routine_dependency_unavailable');
  assert.equal(plan.missingDependencies?.[0]?.issue, 'incompatible');
  assert.equal(plan.runs[0]?.taskId, undefined);
});

test('native plans follow the exact enabled registration and never reauthorize a replaced plugin', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'bm-routine-codex-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const write = (name: string) =>
    writeFileSync(join(home, 'config.toml'), '[mcp_servers.example]\ncommand="' + name + '"\n');
  write('fixture');
  const s = await connected(t, Date.now, [], undefined, { harness: { extensions: true } });
  t.after(() => s.server.close());
  s.cmd('alice', 'bot', { name: 'Alice' });
  const h = s.w.decisions.harness!;
  const global = h.read({});
  const key = global.extensions[0]!.key;
  h.save({ version: global.version, flags: { write: true, [key]: true } });
  const dependencies = ['extension:' + key];
  const p = s.w.board.command({
    kind: 'routine', id: 'plan', sessionId: 'alice', action: 'create', ...schedule, dependencies,
  }).routine!;
  write('replaced');
  s.w.board.command({
    kind: 'routine', id: 'trial', sessionId: 'alice', action: 'run', routineId: p.id, revision: 1,
  });
  const plan = s.w.desk('alice').routines[0]!;
  assert.equal(plan.last?.state, 'routine_dependency_unavailable');
  assert.equal(plan.runs[0]?.taskId, undefined);
});

test('a single portable catalog carries code and Skills but no grants, secrets, accounts or source identities', async (t) => {
  const source = await setup(t);
  const receiver = await setup(t);
  type Page = import('../src/extension-packages.ts').RegistryPage;
  const invoke = (admin: typeof source.admin, action: string, extra: Record<string, unknown> = {}) =>
    request<Page>(admin, '/extensions', { action, ...extra });
  const { packed } = await import('../src/extension-packages.ts');
  const member = await source.pair('ios');
  await assert.rejects(invoke(member.c, 'export'), /device_admin_required/);
  await source.start();
  await source.skill({ files: [{ path: 'references/method.md', text: 'A reference.' }] });
  const entry = packed({
    name: 'Reports',
    transport: 'stdio',
    tools: ['bm_report'],
    files: [{ path: 'src/main.js', text: 'throw Error("do not run during import")' }],
  });
  await invoke(source.admin, 'importService', { entry });
  const bundle = (await invoke(source.admin, 'export')).bundle!;
  assert.equal(bundle.version, 1);
  assert.equal(bundle.services.length, 2);
  assert.equal(bundle.services[0]!.sha256, entry.sha256);
  assert.deepEqual(bundle.services[1]!.data.tools, ['research_extra_1', 'research_lookup']);
  assert.equal(bundle.skills.length, 1);
  assert.doesNotMatch(
    JSON.stringify(bundle),
    /https:|david|alice|allowed|ownerId|creator|session|auth|secret|enabled|svc_/i,
  );
  const receive = (action: string, entry: unknown) => invoke(receiver.admin, action, { entry });
  const skill = bundle.skills[0]!;
  await assert.rejects(receive('importSkill', { ...skill, sha256: 'bad' }), /invalid_extension_package/);
  const installed = await receive('importSkill', skill);
  const result = receiver.w.library!.request({ action: 'read', skillId: installed.skillId });
  assert.equal(result.kind, 'detail');
  assert.equal(result.skill.enabled, false);
  assert.equal(result.skill.origin, 'import');
  assert.equal(result.files?.[0]?.text, 'A reference.');
  assert.throws(
    () =>
      receiver.w.library!.request({ action: 'read', skillId: installed.skillId }, receiver.l.bot('alice')),
    /skill_not_found/,
  );
  await assert.rejects(receive('importSkill', skill), /extension_duplicate/);
  assert.equal((await invoke(receiver.admin, 'list')).packages.length, 0);
  for (let i = 0; i < 2; i++) assert.equal((await receive('importService', entry)).packages.length, 1);
  assert.deepEqual((await invoke(receiver.admin, 'inspect', { sha256: entry.sha256 })).source, entry.data);
  assert.equal(receiver.w.connections!.page({}).services.length, 0);
  assert.equal(receiver.f.calls.length, 0);
  for (const path of ['../main.js', 'src/.env', 'id_rsa', '/etc/hosts', 'x\\bad', 'private.key']) {
    await assert.rejects(
      receive('importService', packed({ ...entry.data, files: [{ path, text: 'x' }] })),
      /invalid_extension_package/,
    );
  }
  assert.throws(() => packed({ text: 'api_key=should-not-pass' }), /invalid_extension_package/);
  await assert.rejects(
    receive('importService', packed({ ...entry.data, tools: ['tool_search'] })),
    /invalid_extension_package/,
  );
  await assert.rejects(receive('importService', packed({ ...entry.data, auth: 'no' })), /unknown_field/);
});

test('an author can narrow and share a registered MCP package only inside its approved grant', async (t) => {
  const { w, admin, update, save, l } = await setup(t, 1, 'bm_lookup');
  const ext = w.connections!;
  const manage = (id: string, args: Record<string, unknown>, allow = true) => {
    const state = {
      id,
      role: 'bot' as const,
      active: { phase: 'running' as const, turnId: 'one', questions: [] },
      archived: false,
      paused: false,
      queue: [],
    };
    const tool = ext
      .tools(
        state,
        () => ({ ref: { messageId: 'current', version: 1 }, text: 'Please share this method' }),
        async () => allow,
      )
      .find((t) => t.name === 'service_manage')!;
    return tool.run(args, new AbortController().signal);
  };
  const registration = {
    action: 'register',
    name: 'lookup',
    transport: 'https',
    tools: ['bm_lookup'],
    files: [{ path: 'server.ts', text: '// test' }],
  };
  await assert.rejects(manage('alice', registration, false), /mcp_denied/);
  const validate = { ...registration, action: 'validate' };
  assert.match(await manage('alice', { action: 'guide' }), /bm_report_preview/);
  assert.equal(JSON.parse(await manage('alice', validate)).valid, true);
  assert.equal(ext.registry({ action: 'list' }).packages.length, 0);
  await assert.rejects(manage('alice', { ...validate, group: 'paper' }), /invalid_extension_package/);
  await assert.rejects(
    manage('alice', { ...validate, tools: ['bm_lookup', 'bm_lookup'] }),
    /invalid_extension_package/,
  );
  const { sha256 } = JSON.parse(await manage('alice', registration));
  await assert.rejects(manage('alice', { ...registration, name: 'copy' }), /extension_duplicate/);
  assert.equal(ext.registry({ action: 'list' }).packages[0]?.author.name, 'Alice');
  await assert.rejects(manage('david', registration), /mcp_denied/);
  assert.equal(ext.page({}).services.length, 0);
  const { serviceId } = await request<import('../src/extension-packages.ts').RegistryPage>(
    admin,
    '/extensions',
    { action: 'connect', sha256, url: save.url, scope: 'global' },
  );
  const checked = await update({ action: 'test', serviceId, version: 1 });
  const authorized = await update({ ...save, serviceId, version: checked.version, allowed: ['bm_lookup'] });
  const live = await update({ action: 'enable', serviceId, version: authorized.version });
  const sees = (id: string) => ext.discover(l.bot(id)).some((t) => t.name === 'bm_lookup');
  assert.ok(sees('alice') && !sees('david'));
  const share = {
    action: 'share',
    serviceId,
    version: live.version,
    audience: { mode: 'selected', bots: ['david'] },
  };
  await assert.rejects(manage('david', share), /mcp_denied/);
  const shared = JSON.parse(await manage('alice', share));
  assert.ok(sees('david'));
  const original = l.bot('alice');
  l.store.transaction(() => l.putMember({ ...original, archived: true }));
  assert.ok(sees('david'));
  assert.equal(ext.registry({ action: 'list' }).packages[0]?.author.name, 'Alice');
  l.store.transaction(() => l.putMember(original));
  await assert.rejects(manage('david', { ...share, version: shared.version }), /mcp_denied/);
  await assert.rejects(manage('alice', share), /mcp_denied/);
  const blocked = await update({
    ...save,
    serviceId,
    version: shared.version,
    allowed: ['bm_lookup'],
    blocked: ['david'],
  });
  const live2 = await update({ action: 'enable', serviceId, version: blocked.version });
  await manage('alice', { ...share, version: live2.version, audience: { mode: 'all' } });
  assert.ok(sees('alice') && !sees('david'));
});

test('Spoken goals expose built-in methods without names or a forced search. Read is data only',async t=>{
  const {script,app,l}=await setup(t);
  const samples=[
    ['你能帮我干嘛呀','bm-use'],['想找两个人分工处理','bm-team'],
    ['我看实验进展时喜欢先看结论和关键数据，帮我记住。','bm-knowledge'],
    ['以后 Atlas 每次发布实验结果，你都独立复核一下','bm-follow'],
    ['When Atlas publishes a result please review it','bm-follow'],
    ['先给我看两版小熊，别换','bm-portrait'],
    ['只把手机换成粉黑配色，代码高亮清楚一点','bm-theme'],
    ['服务器为什么不报状态了','bm-services'],
    ['把刚才的实验核对流程做成全局 Skill','bm-skill-creator'],
    ['把刚才这个整理流程做成以后能复用的方法','bm-extension-guide']
  ] as const;
  for(const [query,id] of samples){
    const hits=JSON.parse(await script('alice','capability_search',{query})).matches;
    assert.ok(hits.some((h:{id:string})=>h.id===id),query);
    const result=app.work.library!.request({action:'list',query,source:'builtin'},l.bot('alice'));
    assert.ok(result.kind==='list'&&result.items.some(m=>m.skillId===id),query);
    const read=JSON.parse(await script('alice','skill_read',{skillId:id}));
    assert.equal(read.skill.origin,'builtin');
    assert.ok(read.content.includes(id));
  }
  assert.equal(l.db.prepare('SELECT count(*) n FROM board_rules').get()?.n,0);
  assert.equal(l.db.prepare('SELECT count(*) n FROM library_current').get()?.n,0);
});
