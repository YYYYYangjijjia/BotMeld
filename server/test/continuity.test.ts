import { deferredCodex } from '../src/codex/host.ts';
import { workspaceKey } from '../src/runtime.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { administrator } from '../src/devices.ts';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { fixture, until } from './util.ts';
import { engineFixture } from './chat-fixture.ts';
import { ChatSession } from '../src/chat-engines.ts';

function scenario(t: TestContext, onlyClaude = false, env: Record<string, string> = {}, clock = Date.now) {
  const root = mkdtempSync(join(tmpdir(), 'bm-continuity-'));
  const trace = join(root, 'inputs');
  const chatEngines = engineFixture(t, trace);
  const launch = { ...fixture, env, cwd: root, ...(onlyClaude && { bin: join(root, 'absent-codex') }) };
  const open = () =>
    new Runtime(new Store(join(root, 'data.db'), 'isolated', clock), { launch, chatEngines, autoRegister: true, clock });
  let app = open();
  const close = async () => {
    await app.shutdown();
    app.store.close();
  };
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  let counter = 0;
  const cmd = (sessionId: string, kind: string, extra: Record<string, unknown>) =>
    app.work.command({ id: 'cmd' + ++counter, sessionId, kind, ...extra });
  const send = async (sessionId: string, text: string, id = 'chat' + ++counter) => {
    await app.command({ id, sessionId, kind: 'message', text });
    await until(
      () =>
        app.messages
          .page(sessionId, 0, 100)
          .messages.some((m) => m.id === id && m.delivery === 'delivered') &&
        !app.work.ledger.state(sessionId)?.active,
    );
  };
  const inputs = () =>
    readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sid: string; text: string });
  return {
    get app() {
      return app;
    },
    cmd,
    send,
    inputs,
    async restart() {
      await close();
      app = open();
    },
  };
}

test('one followup survives rotation, restart and provider switches without taking foreground history', async (t) => {
  let now = Date.parse('2026-01-05T00:00Z');
  const x = scenario(t, false, {}, () => now);
  const sid = 'papers';
  x.app.work.register(sid, 'Research');
  const plan = () => x.app.work.desk(sid).routines[0]!;
  const command = { sessionId: sid, kind: 'routine', mode: 'followup', text: 'PlanTemplate',
    time: '00:01', timeZone: 'UTC', weekdays: [1,2,3,4,5,6,7] };
  const id = x.app.work.board.command({ ...command, id: 'create', action: 'create' }).routine!.id;
  const revision = () => x.app.snapshot().sessions.find(s => s.id === sid)!.threads!.revision;
  await x.send(sid, 'first');
  const before = revision();
  await x.app.command({ id: 'rotate', kind: 'rotate', sessionId: sid, revision: before });
  await x.send(sid, 'privateMarker');
  assert.notEqual(revision(), before);
  const run = async () => {
    const due = plan().nextAt!;
    now = due + 1000;
    await x.app.sweep();
    await until(() => plan().lastCheck?.due === due && !x.app.work.ledger.state(sid)?.active);
    await x.app.sweep();
    assert.equal(plan().id, id);
    assert.equal(plan().last?.state, 'delivered');
    assert.ok(plan().nextAt! > now);
  };
  await run();
  await x.restart();
  for (const provider of ['claude', 'antigravity', 'codex'] as const) {
    if (provider !== 'codex') await x.app.inspect(provider);
    x.cmd(sid, 'model', { provider, model: null });
    const prior = plan().lastCheck!;
    await run();
    if (provider !== 'codex') {
      const text = x.inputs().at(-1)!.text;
      assert.match(text, /PlanTemplate/);
      assert.ok(text.includes(JSON.stringify(prior)));
      assert.doesNotMatch(text, /privateMarker|BotMeld handoff/);
      await x.send(sid, 'foreground');
      assert.match(x.inputs().at(-1)!.text, /Server schedules: 1 active/);
    }
  }
  assert.equal(x.inputs().filter(i => i.text.includes('Scheduled check for this Bot')).length, 2);
  x.app.work.board.command({ ...command, id: 'edit', action: 'edit', routineId: id, revision: plan().revision });
  assert.equal(plan().lastCheck, undefined);
});

function folderScenario(t: TestContext, wait = false) {
  const root = mkdtempSync(join(tmpdir(), 'bm-project-folders-'));
  const trace = join(root, 'codex-inputs');
  const gate = join(root, 'release');
  const x = scenario(t, false, { FOLDER_TRACE: trace, ...(wait && { FOLDER_GATE: gate }) });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [['BOTMELD_PROJECT_ROOTS', root], ['BOTMELD_PROJECT_WRITE', '1']] as const) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const projectId = 'paper';
  const sid = x.cmd('home', 'project', { projectId, name: 'Paper' }).sessionId;
  const command = (args: unknown) => x.app.work.files.repositories.command(args, () => administrator);
  const change = async (kind: string, options: Record<string, unknown>) => {
    const { revision } = x.app.work.files.repositories.directories.locations(projectId, administrator);
    await command({ kind, projectId, confirmed: true, revision, ...options });
  };
  const bind = async (name: string, writable = false, role = 'extra') => {
    mkdirSync(join(root, name));
    const list = await command({ kind: 'list' });
    assert.equal(list.kind, 'list');
    const ticket = await command({ kind: 'scan', key: list.items.find((f) => f.name === name)!.key });
    assert.equal(ticket.kind, 'preview');
    await change('bind', { token: ticket.token, writable, role });
    return x.app.work.files.repositories.directories.catalog({ kind: 'project', id: projectId }).at(-1)?.id;
  };
  const codex = () => readFileSync(trace, 'utf8').trim().split('\n').map((s) => JSON.parse(s).text as string);
  return { x, root, sid, bind, change, codex, gate };
}

test('project inputs coalesce effective changes separately for existing Bot and Worker, across restart', async (t) => {
  const { x, sid, root, bind, change, codex } = folderScenario(t);
  const worker = x.cmd(sid, 'worker', { name: 'Reader' }).sessionId;
  await x.send(sid, 'first');
  await x.send(worker, 'second');
  const id = await bind('实验数据');
  await change('extra', { id, action: 'write' });
  const tmp = await bind('temporary');
  await change('extra', { id: tmp, action: 'remove' });
  assert.deepEqual(codex(), ['first', 'second']);
  await x.send(sid, 'continue');
  const note = codex().at(-1)!;
  assert.match(note, /project folders.*added.*实验数据.*read-write/);
  assert.doesNotMatch(note, /temporary|read-only|bm-project-folders/);
  assert.ok(!note.includes(root));
  await x.restart();
  await x.send(sid, 'again');
  assert.equal(codex().at(-1), 'again');
  await x.send(worker, 'still here');
  assert.match(codex().at(-1)!, /added.*实验数据.*read-write/);
  await change('extra', { id, action: 'read' });
  await x.send(worker, 'check');
  assert.match(codex().at(-1)!, /updated.*实验数据.*read-only/);
  await change('extra', { id, action: 'remove' });
  await x.send(sid, 'next');
  assert.match(codex().at(-1)!, /unavailable.*实验数据/);
  await x.send(sid, 'done');
  assert.equal(codex().at(-1), 'done');
  assert.doesNotMatch(JSON.stringify(x.app.messages.page(sid)), /project folders|实验数据/);
});

test('changing access during a Worker input denies its pending write and preserves the newer change', async (t) => {
  const { x, sid, root, bind, change, codex, gate } = folderScenario(t, true);
  const worker = x.cmd(sid, 'worker', { name: 'Analyst' }).sessionId;
  const id = await bind('Output', true);
  const writing = x.send(worker, 'Test tool:' + JSON.stringify({
    tool: 'directory_files', args: { path: id + '/late.txt', content: 'late' },
  }));
  await until(() => x.app.work.ledger.state(worker)?.active?.phase === 'running');
  assert.match(codex().at(-1)!, /Output.*read-write/);
  await change('extra', { id, action: 'read' });
  writeFileSync(gate, 'ok');
  await writing;
  assert.equal(existsSync(join(root, 'Output', 'late.txt')), false);
  assert.match(x.app.messages.page(worker).messages.at(-1)!.text, /denied/);
  await x.send(worker, 'next');
  assert.match(codex().at(-1)!, /updated.*Output.*read-only/);
});

test('project folder knowledge follows each native thread and respects main permissions', async (t) => {
  const { x, sid, bind, change, codex } = folderScenario(t);
  await bind('Study', false, 'main');
  await x.send(sid, 'start');
  assert.match(codex().at(-1)!, /main.*Study.*read-only/);
  await x.app.inspect('claude');
  x.cmd(sid, 'model', { provider: 'claude', model: 'sonnet' });
  await x.send(sid, 'switch');
  assert.match(x.inputs().at(-1)!.text, /main.*Study.*read-only/);
  await change('permission', { writable: true });
  await x.send(sid, 'now');
  assert.match(x.inputs().at(-1)!.text, /main.*Study.*read-write/);
  await x.send(sid, 'quiet');
  assert.equal(x.inputs().at(-1)!.text, 'quiet');
  await x.app.inspect('antigravity');
  x.cmd(sid, 'model', { provider: 'antigravity', model: 'gem' });
  await x.send(sid, 'third');
  assert.match(x.inputs().at(-1)!.text, /main.*Study.*read-write/);
  x.cmd(sid, 'model', { provider: 'codex', model: null });
  await x.send(sid, 'return');
  assert.match(codex().at(-1)!, /main.*Study.*read-write/);
  await bind('Next', false, 'main');
  await x.send(sid, 'new workspace');
  assert.match(codex().at(-1)!, /main.*Next.*read-only/);
});

test('Claude → Codex → restart → Claude receives live B once, in the original thread, without withdrawn bodies', async (t) => {
  const x = scenario(t);
  const { cmd, send, inputs } = x;
  await x.app.inspect('claude');
  const sid = cmd('admin', 'project', {
    projectId: 'p',
    name: 'Paper',
    coordinator: { provider: 'claude', model: 'sonnet' },
  }).sessionId;
  const other = cmd('admin', 'project', { projectId: 'q', name: 'Other' }).sessionId;
  await send(sid, 'Plan A');
  const claude = x.app.work.ledger.state(sid)!.chatBindings!.claude!;
  assert.equal(inputs()[0]!.text, 'Plan A');
  cmd(sid, 'model', { provider: 'codex', model: null });
  await send(sid, 'obsolete choice', 'choice');
  await send(sid, 'withdraw this text', 'removed');
  for (const op of [
    { kind: 'edit' as const, messageId: 'choice', text: 'Use plan B, cap at 10' },
    { kind: 'withdraw' as const, messageId: 'removed' },
  ]) {
    await x.app.command({ ...op, id: 'change' + op.messageId, version: 1, sessionId: sid });
    await until(() => !x.app.work.ledger.state(sid)?.active && !x.app.work.ledger.state(sid)?.queue.length);
  }
  for (const [sessionId, text] of [
    [sid, 'confirmed B'],
    [other, 'other project'],
  ] as const)
    x.app.work.board.command({
      id: 'decision' + sessionId,
      sessionId,
      kind: 'decision',
      confirmed: true,
      text,
    });
  x.app.store.transaction(() =>
    x.app.store.append(
      sid,
      {
        type: 'tool.completed',
        turnId: 'changechoice',
        itemId: 'item',
        tool: 'fileChange',
        status: 'completed',
        files: ['results.csv', '../private', 'auth.json'].map((path) => ({ operation: 'update', path })),
      },
      'codex',
    ),
  );
  await until(
    () =>
      x.app.snapshot().sessions.length === 2 &&
      x.app.snapshot().sessions.every((s) => !s.active && !s.queue.length),
  );
  await x.restart();
  await x.app.inspect('claude');
  cmd(sid, 'model', { provider: 'claude', model: 'sonnet' });
  await send(sid, 'continue', 'resume');
  const last = inputs().at(-1)!;
  assert.equal(last.sid, claude.nativeId);
  for (const wanted of ['Use plan B, cap at 10', 'confirmed B', 'results.csv', 'withdrawn', 'input:choice@1'])
    assert.ok(last.text.includes(wanted), wanted);
  assert.doesNotMatch(last.text, /Plan A|obsolete choice|withdraw this text|other project|auth.json|private/);
  assert.ok(last.text.endsWith('continue'));
  const cursor = x.app.continuity.batches.cursor({ sessionId: sid, engine: 'claude', ...claude });
  assert.ok(cursor > 0);
  await send(sid, 'continue', 'resume');
  await send(sid, 'no duplicate');
  assert.deepEqual(
    inputs()
      .map((v) => v.text)
      .slice(2),
    ['no duplicate'],
  );
  cmd(sid, 'model', { provider: 'codex', model: null });
  await send(sid, 'new constraint only');
  cmd(sid, 'model', { provider: 'claude', model: 'sonnet' });
  await send(sid, 'continue again');
  assert.match(inputs().at(-1)!.text, /new constraint only/);
  assert.doesNotMatch(inputs().at(-1)!.text, /confirmed B|results.csv|cap at 10|withdrawn/);
  assert.doesNotMatch(
    JSON.stringify(x.app.store.after(0, 256).filter((e) => e.source === 'user')),
    /BotMeld handoff/,
  );
});

test('quick chats keep native inputs free of automatic work context', async (t) => {
  const x = scenario(t);
  await x.app.inspect('claude');
  x.cmd('quick', 'chat', { name: 'Quick' });
  await x.send('quick', 'exploration');
  x.cmd('quick', 'model', { provider: 'claude', model: 'sonnet' });
  await x.send('quick', 'new topic');
  assert.equal(x.inputs()[0]!.text, 'new topic');
  assert.equal(x.app.store.db.prepare('SELECT 1 FROM handoff_inputs').get(), undefined);
});

test('Claude-only team works without a Codex executable or valid Codex configuration', async (t) => {
  const x = scenario(t, true);
  const prior = process.env.CODEX_HOME;
  const home = mkdtempSync(join(tmpdir(), 'bm-unrelated-config-'));
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'config.toml'), '[broken');
  const options = { launch: deferredCodex(home), harness: {} };
  const key = workspaceKey(options);
  assert.throws(() => options.launch.args, /invalid_codex_config/);
  new Store(':memory:', key, Date.now, () => workspaceKey({ launch: options.launch })).close();
  await x.app.inspect('claude');
  const provider = { provider: 'claude', model: 'sonnet' };
  const { sessionId: sid } = x.cmd('admin', 'project', {
    projectId: 'p',
    name: 'Paper',
    coordinator: provider,
    team: [{ name: 'peer', ...provider }],
  });
  x.cmd('alice', 'bot', { name: 'Alice', ...provider });
  const joined = x.cmd('alice', 'access', { projectId: 'p', mode: 'join' });
  assert.equal(x.app.work.ledger.member(joined.memberId!).provider, 'claude');
  await x.send(sid, 'hello');
  const native = x.app.work.ledger.state(sid)!.chatBindings!.claude!.nativeId;
  x.app.work.board.command({ id: 'post', kind: 'post', sessionId: sid, text: 'Team brief' });
  const task = x.cmd(sid, 'delegate', { title: 'Review', brief: 'Check data' }).taskId!;
  const l = x.app.work.ledger;
  await until(
    () => l.task(task).status === 'submitted' && !l.state(sid)?.queue.length && !l.state(sid)?.active,
  );
  assert.equal(l.task(task).reports.at(-1)?.summary, 'checked');
  x.cmd(sid, 'control', { taskId: task, version: l.task(task).version, from: 'panel', action: 'accept' });
  const scope = { scope: 'project:p', sid };
  assert.equal(x.app.notes.dreams.list(scope).unavailable, true);
  assert.throws(() => x.app.notes.dreams.edit(scope, { action: 'dream' }), /dream_unsupported/);
  await x.restart();
  await x.send(sid, 'after restart');
  assert.equal(x.app.work.ledger.state(sid)?.chatBindings?.claude?.nativeId, native);
  assert.equal(x.app.work.ledger.task(task).status, 'accepted');
  assert.equal(
    x.app.store.sessions().every((s) => !s.binding),
    true,
  );
  assert.equal(x.app.work.board.page(x.app.work.ledger.actor(sid)!.id, 'p').items[0]?.text, 'Team brief');
});

test('long chat switches Claude → Codex → Antigravity → original Claude, with bounded pairs, earlier search and no source process', async (t) => {
  const x = scenario(t);
  await x.app.inspect('claude');
  x.cmd('alice', 'bot', { name: 'Alice', provider: 'claude', model: 'sonnet' });
  await x.send('alice', '早期设计：移动端首页，独立会话单列');
  for (let i = 0; i < 25; i++) await x.send('alice', 'Discuss ' + i + ' ' + '案例'.repeat(40));
  await x.send('alice', '选择第二个方案');
  const claude = x.app.work.ledger.state('alice')!.chatBindings!.claude!;
  await x.restart();
  x.cmd('alice', 'model', { provider: 'codex', model: null });
  await x.send('alice', '继续');
  const latest = () => x.app.messages.page('alice', 0, 100).messages.at(-1)!.text;
  const text = latest();
  assert.match(text, /history_read/);
  assert.doesNotMatch(text, /独立会话单列/);
  const packet = JSON.parse(text.split('\n')[1]!);
  const history = packet.changes.find((c: { kind: string }) => c.kind === 'conversation').history;
  assert.ok(history.omitted);
  assert.ok(JSON.stringify(history.lines).length <= 3600);
  assert.deepEqual(
    history.lines.slice(-2).map((v: { text: string }) => v.text),
    ['选择第二个方案', 'Claude'],
  );
  await x.send(
    'alice',
    'Test tool:' + JSON.stringify({ tool: 'history_read', args: { query: '首页 移动端' } }),
  );
  assert.equal(JSON.parse(latest()).items[0].text, '早期设计：移动端首页，独立会话单列');
  await x.app.inspect('antigravity');
  x.cmd('alice', 'model', { provider: 'antigravity', model: 'gem' });
  await x.send('alice', '另一个视角');
  assert.match(x.inputs().at(-1)!.text, /BotMeld handoff/);
  await x.app.inspect('claude');
  x.cmd('alice', 'model', { provider: 'claude', model: 'sonnet' });
  await x.send('alice', '切回来');
  const back = x.inputs().at(-1)!;
  assert.equal(back.sid, claude.nativeId);
  assert.match(back.text, /另一个视角/);
  assert.doesNotMatch(back.text, /Discuss 24/);
  await x.send('alice', '照常交流');
  assert.equal(x.inputs().at(-1)!.text, '照常交流');
});

test('a verified missing managed Codex thread gets a fresh cursor on the same account before dispatch', async (t) => {
  const x = scenario(t, false, { MISSING_RESUME: 'yes' });
  x.cmd('alice', 'bot', { name: 'Alice' });
  await x.send('alice', 'A 混排，B 单列，C 隐藏');
  await x.send('alice', '采用 B');
  const before = x.app.work.ledger.state('alice')!.binding!;
  await x.restart();
  await x.send('alice', '继续');
  const after = x.app.work.ledger.state('alice')!.binding!;
  assert.notEqual(after.nativeId, before.nativeId);
  assert.equal(after.accountKey, before.accountKey);
  const latest = () => x.app.messages.page('alice', 0, 100).messages.at(-1)!.text;
  assert.match(latest(), /B 单列.*采用 B/);
  assert.ok(
    x.app.store
      .after(0, 256)
      .some(({ event: e }) => e.type === 'host.ready' && e.reason === 'thread_missing'),
  );
  await x.send('alice', '新问题');
  assert.doesNotMatch(latest(), /handoff|单列/);
});

for (const provider of ['codex', 'claude', 'antigravity'] as const)
  test(
    provider +
      ' rotates only on next input, retaining history and retiring the old generation after delivery',
    async (t) => {
      const x = scenario(t);
      if (provider !== 'codex') await x.app.inspect(provider);
      x.cmd('alice', 'bot', { name: 'Alice', provider, model: null });
      const view = () => x.app.snapshot().sessions.find((s) => s.id === 'alice')!.threads!;
      const op = (id: string, kind: 'rotate' | 'cancelRotation', revision: string) =>
        x.app.command({ id, kind, sessionId: 'alice', revision });
      await x.send('alice', 'Keep marker Cobalt');
      const before = view().revision;
      await op('plan', 'rotate', before);
      assert.equal(view().cancellable, true);
      await op('cancel', 'cancelRotation', before);
      assert.equal(view().pending, undefined);
      await op('plan2', 'rotate', before);
      await x.restart();
      assert.equal(view().revision, before);
      assert.equal(view().pending, 'manual');
      await x.send('alice', 'Continue');
      assert.notEqual(view().revision, before);
      assert.equal(view().pending, undefined);
      assert.equal(view().recent.filter((r) => r.archived && r.reason === 'manual').length, 1);
      assert.doesNotMatch(JSON.stringify(view()), /nativeId|accountKey/);
      const last = () =>
        provider === 'codex'
          ? x.app.messages.page('alice', 0, 100).messages.at(-1)!.text
          : x.inputs().at(-1)!.text;
      assert.match(last(), /Cobalt/);
      await assert.rejects(op('stale', 'rotate', before), /native_changed/);
      await x.send('alice', 'ordinary');
      assert.doesNotMatch(last(), /BotMeld handoff/);
    },
  );

test('rotation does not take control away from a pending turn', async (t) => {
  const x = scenario(t);
  x.cmd('alice', 'bot', { name: 'Alice' });
  await x.send('alice', 'hello');
  const revision = x.app.snapshot().sessions[0]!.threads!.revision;
  await x.app.command({ kind: 'message', id: 'busy', sessionId: 'alice', text: 'approve' });
  await until(() => !!x.app.work.ledger.state('alice')?.active?.questions.length);
  await assert.rejects(
    x.app.command({ kind: 'rotate', id: 'rotate', sessionId: 'alice', revision }),
    /not_idle/,
  );
  assert.equal(x.app.snapshot().sessions[0]!.threads!.pending, undefined);
});

test('only legacy managed Codex registrations queue one handoff at startup, with no synthetic turn', async t => {
  const x = scenario(t);
  x.cmd('alice', 'bot', { name: 'Alice' });
  await x.send('alice', 'Keep marker Cobalt');
  const view = () => x.app.snapshot().sessions.find(s => s.id === 'alice')!.threads!;
  const prior = view().revision;
  const state = x.app.work.ledger.state('alice')!;
  state.binding!.toolNames = ['botmeld_ask', 'tool_search'];
  x.app.store.record(state, { type: 'session.fixtureLegacy' });
  await x.restart();
  await x.restart();
  assert.equal(view().revision, prior);
  assert.equal(view().pending, 'tool_catalog');
  assert.equal(x.app.messages.page('alice').messages.length, 2);
  assert.equal(x.app.work.ledger.state('alice')!.queue.length, 0);
  await x.send('alice', 'Continue');
  assert.match(x.app.messages.page('alice').messages.at(-1)!.text, /Cobalt/);
  const current = view().revision;
  assert.notEqual(current, prior);
  assert.equal(view().recent.filter(r => r.archived && r.reason === 'tool_catalog').length, 1);
  assert.ok(!x.app.work.ledger.state('alice')!.binding!.toolNames!.includes('tool_search'));
  await x.restart();
  assert.equal(view().pending, undefined);
  await x.send('alice', 'Continue again');
  assert.equal(view().revision, current);
});

test('legacy Codex handoff waits for explicit review and never replays the failed input', async t => {
  const x = scenario(t);
  const sessionId = 'alice';
  x.cmd(sessionId, 'bot', { name: 'Alice' });
  const view = () => x.app.snapshot().sessions.find(s => s.id === sessionId)!;
  await x.app.command({ kind: 'message', id: 'overflow', sessionId, text: 'tool-overflow' });
  await until(() => !!view().review && !view().loaded);
  const reviewId = view().review!.id;
  const state = x.app.work.ledger.state(sessionId)!;
  state.binding!.toolNames = ['botmeld_ask', 'tool_search'];
  x.app.store.record(state, { type: 'session.fixtureLegacy' });
  await x.restart();
  assert.equal(view().review!.id, reviewId);
  assert.equal(view().threads!.pending, undefined);
  await x.app.command({ kind: 'confirm', sessionId, id: 'checked', reviewId });
  assert.equal(view().threads!.pending, 'tool_catalog');
  assert.equal(view().queue.length, 0);
  assert.ok(view().paused);
  assert.equal(x.app.messages.page(sessionId).messages.filter(m => m.id === 'overflow').length, 1);
});

test('tool schema overflow identifies the exact failed turn, without replay or automatic rotation', async (t) => {
  const x = scenario(t);
  const sessionId = 'alice';
  x.cmd(sessionId, 'bot', { name: 'Alice' });
  const snapshot = () => x.app.snapshot().sessions.find((s) => s.id === sessionId)!;
  await x.app.command({ kind: 'message', id: 'overflow', sessionId, text: 'tool-overflow' });
  await until(() => !!snapshot().review && !snapshot().loaded);
  const review = snapshot().review!;
  assert.equal(review.turnId, 'overflow');
  assert.ok(review.at);
  assert.equal(review.outcome, 'failed');
  assert.equal(review.reason, 'tool_description_too_long');
  assert.equal(review.diagnostic?.category, 'configuration');
  assert.doesNotMatch(JSON.stringify(review), /PRIVATE|input\[/);
  await x.app.command({ kind: 'confirm', sessionId, id: 'checked', reviewId: review.id });
  assert.equal(snapshot().threads?.pending, undefined);
  assert.equal(snapshot().queue.length, 0);
  assert.equal(x.app.messages.page(sessionId).messages.filter((m) => m.id === 'overflow').length, 1);
});

test('context exhaustion waits for review and rotates without replaying the failed operation', async (t) => {
  const x = scenario(t);
  const sessionId = 'alice';
  x.cmd(sessionId, 'bot', { name: 'Alice' });
  await x.send(sessionId, 'recent question');
  const snapshot = () => x.app.snapshot().sessions.find((s) => s.id === sessionId)!;
  const original = snapshot().threads!.revision;
  await x.app.command({ kind: 'message', id: 'full', sessionId, text: 'context-full' });
  await until(() => !!snapshot().review && !snapshot().loaded);
  assert.equal(snapshot().review?.reason, 'context_full');
  assert.equal(snapshot().threads!.pending, undefined);
  await x.app.command({ kind: 'confirm', sessionId, id: 'checked', reviewId: snapshot().review!.id });
  assert.equal(snapshot().threads!.pending, 'context_full');
  await x.app.command({ kind: 'resume', sessionId, id: 'go' });
  await x.send(sessionId, 'new request');
  assert.notEqual(snapshot().threads!.revision, original);
  assert.equal(snapshot().threads!.recent.filter((t) => t.reason === 'context_full').length, 1);
  assert.equal(x.app.messages.page(sessionId).messages.filter((m) => m.id === 'full').length, 1);
});

test('a large batch of withdrawals hands off a bounded warning and a paged metadata-only cursor', async t => {
  const x=scenario(t);
  const {app,cmd,send}=x;
  const sid='reader';
  cmd(sid,'bot',{name:'Reader'});
  for(let i=0;i<14;i++){
    await send(sid,'discarded text '+i,'old'+i);
    await app.command({sessionId:sid,kind:'withdraw',messageId:'old'+i,id:'delete'+i,version:1});
    await until(()=>!app.work.ledger.state(sid)?.active&&!app.work.ledger.state(sid)?.queue.length);
  }
  await app.inspect('claude');
  cmd(sid,'model',{provider:'claude',model:'sonnet'});
  await send(sid,'continue');
  const text=x.inputs().at(-1)!.text;
  assert.match(text,/changesAfter/);
  assert.doesNotMatch(text,/discarded text/);
  const state={...app.work.ledger.state(sid)!,active:{turnId:'active',phase:'running' as const,questions:[]}};
  const tool=app.continuity.history.tool(state);
  const read=async(changesAfter:number)=>JSON.parse(await tool.run({changesAfter},new AbortController().signal));
  const first=await read(0);
  assert.equal(first.changes.length,12);
  const next=await read(first.nextChangesAfter);
  assert.equal(next.changes.length,2);
  assert.equal(next.nextChangesAfter,undefined);
  assert.deepEqual([...first.changes,...next.changes].map(x=>[x.messageId,x.withdrawn,x.version,x.text]),
    Array.from({length:14},(_,i)=>['old'+i,true,2,undefined]));
});

test('resumed Claude receives an updated profile once on the original thread, also after restart',async t=>{
 const x=scenario(t);
 await x.app.inspect('claude');
 x.cmd('helper','bot',{name:'Earlier',provider:'claude',model:'sonnet'});
 await x.send('helper','start');
 const thread=()=>x.app.work.ledger.state('helper')!.chatBindings!.claude!.nativeId;
 const first=thread();
 x.cmd('helper','profile',{profileVersion:1,name:'Later',instructions:'Remember Violet'});
 await x.restart();
 await x.app.inspect('claude');
 await x.send('helper','again');
 assert.equal(thread(),first);
 assert.match(x.inputs().at(-1)!.text,/Remember Violet/);
 await x.send('helper','another');
 assert.equal(x.inputs().at(-1)!.text,'another');
});

test('a rejected input never acknowledges a project folder notice', async (t) => {
  const {x,sid,bind,codex} = folderScenario(t);
  await bind('notes');
  await x.app.command({id:'bad',sessionId:sid,kind:'message',text:'reject'});
  const state = () => x.app.work.ledger.state(sid);
  await until(()=>state()?.recovery?.status==='failed');
  const recoveryId=state()!.recovery!.id;
  assert.equal(x.app.store.db.prepare('SELECT 1 FROM project_folder_receipts WHERE session=?').get(sid), undefined);
  await x.app.command({sessionId:sid,kind:'edit',id:'fixed',messageId:'bad',version:1,text:'ok'});
  await x.app.command({sessionId:sid,kind:'retry',id:'manual',recoveryId});
  await until(()=>codex().length===2 && !state()?.active);
  assert.match(codex()[1]!, /notes/);
  await x.send(sid,'normal');
  assert.equal(codex()[2],'normal');
});

test('idle maintenance validates the original thread after restart and cannot loop on a second restart', async t => {
  let now = Date.now();
  const x = scenario(t, false, {}, () => now);
  await x.app.inspect('claude');
  x.cmd('memory', 'bot', { name:'Research', provider:'claude' });
  await x.send('memory', 'meter-fixture');
  const view = () => x.app.snapshot().sessions.find(s => s.id === 'memory')!.threads!;
  await until(() => !!view().reminder);
  const revision = view().revision;
  await x.restart();
  assert.equal(view().canCompact, true);
  now += 55 * 60_000;
  await x.app.sweep();
  await until(() => !view().compacting);
  assert.equal(view().recent[0]?.auto, 1);
  assert.equal(view().revision, revision);
  await x.restart();
  now += 86_400_000;
  await x.app.sweep();
  assert.equal(view().compacting, false);
  assert.equal(view().recent[0]?.auto, 1);
  assert.equal(view().reminder, undefined);
});

for (const mode of ['auto', 'manual'] as const) {
  test(
    mode + ' compaction uses current grants after an upgrade without replaying the conversation',
    async (t) => {
      let now = Date.now();
      const x = scenario(t, false, {}, () => now);
      await x.app.inspect('claude');
      x.cmd('memory', 'bot', { name: 'Research', provider: 'claude' });
      await x.send('memory', 'meter-fixture');
      const view = () => x.app.snapshot().sessions.find((s) => s.id === 'memory')!.threads!;
      await until(() => !!view().reminder);
      const { revision, compactToken } = view();
      const db = x.app.store.db;
      db.exec("UPDATE thread_reopen SET catalog='earlier-tool-descriptions'");
      db.exec('UPDATE managed_threads SET used=205900');
      if (mode === 'manual') db.exec('UPDATE thread_context SET breakdown=NULL,threshold=NULL');
      await x.restart();
      const h = x.app.harness!;
      const memberId = x.app.work.ledger.actor('memory')!.id;
      h.save({ memberId, version: h.read({ memberId }).version, flags: { web: false, write: false } });
      if (mode === 'auto') {
        now += 55 * 60_000;
        await x.app.sweep();
      } else {
        await x.app.command({ kind: 'compact', id: 'manual', sessionId: 'memory', revision: compactToken });
      }
      await until(() => !view().compacting);
      assert.equal(view().compactSkip, undefined);
      assert.equal(view().recent[0]?.[mode], 1);
      assert.equal(view().revision, revision);
      assert.equal(x.inputs().length, 1);
      assert.equal(view().compactToken, undefined);
      const row = x.app.store.db.prepare('SELECT mode,before FROM thread_maintenance').get();
      assert.equal(row?.mode, mode);
      if (mode === 'auto') assert.equal(row?.before, 206000);
    },
  );
}

test('a Claude reconnect can redistribute messages without changing the total or resetting idle time', async t => {
  let now = Date.now();
  const x = scenario(t, false, {}, () => now);
  await x.app.inspect('claude');
  x.cmd('memory', 'bot', { name: 'Research', provider: 'claude' });
  await x.send('memory', 'meter-fixture');
  const view = () => x.app.snapshot().sessions.find(s => s.id === 'memory')!.threads!;
  await until(() => !!view().reminder);
  x.app.store.db.exec(`UPDATE thread_context SET breakdown='{"messages":496013}';
    UPDATE managed_threads SET used=516898`);
  await x.restart();
  t.mock.method(ChatSession.prototype, 'currentContext', async () => ({
    capacity: 1000000, contextTokens: 516898, threshold: 967000, breakdown: { messages: 505605 },
  }));
  now += 55 * 60_000;
  await x.app.sweep();
  await until(() => !view().compacting);
  assert.equal(view().recent[0]?.auto, 1);
  assert.equal(x.inputs().length, 1);
});

test('changed native conversation skips unattended maintenance but leaves explicit compaction available', async (t) => {
  let now = Date.now();
  const x = scenario(t, false, {}, () => now);
  await x.app.inspect('claude');
  x.cmd('memory', 'bot', { name: 'Research', provider: 'claude' });
  await x.send('memory', 'meter-fixture');
  const view = () => x.app.snapshot().sessions.find((s) => s.id === 'memory')!.threads!;
  await until(() => !!view().reminder);
  const revision = view().compactToken;
  t.mock.method(ChatSession.prototype, 'advancedSince', () => true);
  await x.restart();
  now += 55 * 60_000;
  await x.app.sweep();
  await until(() => !view().compacting);
  assert.equal(view().compactSkip, 'reading_changed');
  assert.equal(view().compactToken, revision);
  await x.app.command({ kind: 'compact', sessionId: 'memory', id: 'now', revision });
  await until(() => !view().compacting);
  assert.equal(view().compactSkip, undefined);
  assert.equal(view().recent[0]?.manual, 1);
});
