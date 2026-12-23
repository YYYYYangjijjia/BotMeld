import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import { connected, request } from './connected.ts';
import { serverFolders } from '../src/project-files.ts';
import { until } from './util.ts';

async function suite(t: TestContext, network = false) {
  const temp = mkdtempSync(join(tmpdir(), 'bm-folders-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'Data');
  const sub = join(root, 'Study');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, 'note.md'), 'hello');
  const s = await connected(t, Date.now, [], undefined, { harness: network ? {network:true} : {} }, serverFolders(root, [], root));
  t.after(() => s.server.close());
  const bot = s.w.register('alice', 'Alice');
  s.w.register('bob', 'Bob');
  const dir = s.app.directories!;
  const save = (path: string, mode: string, memberId?: string) =>
    dir.save({ path, mode, memberId, version: dir.read(memberId, path).version });
  return { ...s, root, sub, bot, dir, save };
}
test('directory rules require manager, global defaults, bot override, removal, actual agent IO', async (t) => {
  const { script, pair, admin, save, sub, dir, bot } = await suite(t);
  const guest = (await pair('android')).c;
  await assert.rejects(request(guest, '/directories'), /device_admin_required/);
  await assert.rejects(
    request(guest, '/directories', { mode: 'write', path: 'Data' }),
    /device_admin_required/,
  );
  const version = dir.read(undefined, 'Data').version;
  await request(admin, '/directories', { mode: 'read', path: 'Data', version });
  await assert.rejects(
    request(admin, '/directories', { mode: 'write', path: 'Data', version }),
    /stale_settings/,
  );
  const run = (args: Record<string, unknown>, sid = 'alice') => script(sid, 'directory_files', args);
  const path = 'Data/Study/note.md';
  const file = JSON.parse(await run({ path }));
  assert.equal(file.text, 'hello');
  assert.match(await run({ path, content: 'edit', revision: file.revision }), /denied/);
  save('Data/Study', 'write', bot.id);
  assert.match(await run({ path, content: 'edit', revision: file.revision }), /saved/);
  assert.equal(readFileSync(join(sub, 'note.md'), 'utf8'), 'edit');
  assert.match(await run({ path, content: 'overwrite', revision: file.revision }), /changed/);
  assert.match(await run({ path: 'Data/Study/new.md', content: 'x' }), /saved/);
  assert.match(await run({ path: 'Data/Study/new2.md', content: 'x' }, 'bob'), /denied/);
  save('Data/Study', 'none', bot.id);
  assert.match(await run({ path }), /denied/);
  assert.doesNotMatch(await run({ path: 'Data' }), /Study/);
  save('Data/Study', 'inherit', bot.id);
  assert.match(await run({ path }), /edit/);
});
test('directory attacks and stale bindings fail closed', async (t) => {
  const { script, save, root, sub } = await suite(t);
  save('Data/Study', 'write');
  const run = (path: string) => script('alice', 'directory_files', { path });
  symlinkSync('note.md', join(sub, 'link'));
  for (const path of ['/tmp', 'Data/Study/.env', 'Data/Study/../note.md', 'Data/Study/link'])
    assert.doesNotMatch(await run(path), /hello/);
  linkSync(join(sub, 'note.md'), join(root, 'second'));
  assert.doesNotMatch(await run('Data/Study/note.md'), /hello/);
  renameSync(sub, sub + 'Old');
  mkdirSync(sub);
  writeFileSync(join(sub, 'note.md'), 'replacement');
  assert.match(await run('Data/Study/note.md'), /denied/);
});
test('directory approvals are live human decisions, not ordinary chat or permanent grants', async (t) => {
  const { app, chat, pair, admin, script, state, replies } = await suite(t);
  const guest = (await pair('android')).c;
  await chat('alice', 'Test folder request');
  await until(() => !!app.decisions.list().items.length);
  const q = app.decisions.list().items[0]!;
  assert.equal(q.request.kind, 'approval');
  const answer = {
    sessionId: 'alice',
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept' },
  };
  await assert.rejects(request(guest, '/commands', { ...answer, id: 'wrong' }), /device_admin_required/);
  await request(admin, '/commands', { ...answer, id: 'ok' });
  await until(() => !state('alice')?.active);
  assert.equal(app.decisions.records.get(q.requestId)?.phase, 'applied');
  assert.match(replies('alice').at(-1)!.text, /hello/);
  await assert.rejects(request(admin, '/commands', { ...answer, id: 'again' }), /expired/);
  assert.match(await script('alice', 'directory_files', { path: 'Data/Study/note.md' }), /request_required/);
});
test('remembered reads persist for the named Bot only and respect the original folder, revocation and replay', async (t) => {
  const { app, admin, pair, chat, script, replies, state, bot, dir, save } = await suite(t);
  const manager = (await pair('ios', true)).c;
  const guest = (await pair('android')).c;
  await chat('alice', 'Test folder request');
  await until(() => !!app.decisions.list().items.length);
  const q = app.decisions.list().items[0]!;
  assert.equal(q.request.kind, 'approval');
  assert.equal(q.request.directory?.rememberRead, true);
  assert.equal(q.request.directory?.subject, bot.id);
  const answer = {
    id: 'remember',
    sessionId: 'alice',
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept', rememberRead: true },
  };
  await assert.rejects(request(guest, '/commands', { ...answer, id: 'guest' }), /device_admin_required/);
  await assert.rejects(
    request(admin, '/commands', {
      ...answer,
      id: 'forged',
      answer: { ...answer.answer, path: 'Data' },
    }),
    /invalid_answer/,
  );
  const receipt = await request(manager, '/commands', answer);
  await until(() => !state('alice')?.active);
  assert.match(replies('alice').at(-1)!.text, /hello/);
  assert.equal(app.decisions.records.get(q.requestId)?.phase, 'applied');
  assert.equal(dir.read(bot.id).items.find((r) => r.path === 'Data/Study')?.custom, 'read');
  const io = (sid: string, path = 'Data/Study/note.md', content?: string) =>
    script(sid, 'directory_files', { path, content });
  assert.match(await io('alice'), /hello/);
  assert.match(await io('alice', 'Data'), /request_required/);
  assert.match(await io('alice', 'Data/Study/new.md', 'no'), /denied/);
  assert.match(await io('bob'), /request_required/);
  save('Data/Study', 'inherit', bot.id);
  assert.deepEqual(await request(manager, '/commands', answer), receipt);
  await assert.rejects(request(admin, '/commands', { ...answer, id: 'late' }), /expired/);
  assert.match(await io('alice'), /request_required/);
});
test('a write request cannot be turned into a standing grant by an answer', async (t) => {
  const { app, admin, chat, dir, bot } = await suite(t);
  await chat(
    'alice',
    'Test tool:' +
      JSON.stringify({
        tool: 'directory_request',
        args: { path: 'Data/Study', mode: 'write', reason: 'Update report' },
      }),
  );
  await until(() => !!app.decisions.list().items.length);
  const q = app.decisions.list().items[0]!;
  assert.equal(q.request.kind, 'approval');
  assert.equal(q.request.directory?.rememberRead, undefined);
  const answer = { kind: 'answer', requestId: q.requestId, revision: q.revision, sessionId: 'alice' };
  await assert.rejects(
    request(admin, '/commands', {
      ...answer,
      id: 'bad-write',
      answer: { decision: 'accept', rememberRead: true },
    }),
    /directory_denied/,
  );
  assert.equal(
    dir.read(bot.id).items.some((r) => r.custom),
    false,
  );
  await request(admin, '/commands', { ...answer, id: 'declined', answer: { decision: 'decline' } });
});
test('remembering a read resolves other live reads for the same Bot, not another Bot', async (t) => {
  const { app, admin, task, chat } = await suite(t);
  const first = task('alice', 'study one', 'folder-request');
  const second = task('alice', 'study two', 'folder-request');
  await chat('bob', 'Test folder request');
  const pending = () => app.decisions.list().items;
  await until(() => pending().length === 3);
  const q = pending().find(r => r.taskId === first)!;
  const other = pending().find(r => r.taskId === second)!;
  const unrelated = pending().find(r => r.executorSession === 'bob')!;
  await request(admin, '/commands', {
    id: 'share-read', kind: 'answer', sessionId: 'alice', requestId: q.requestId, revision: q.revision,
    answer: { decision: 'accept', rememberRead: true },
  });
  await app.sweep();
  await until(() => app.decisions.records.get(other.requestId)?.phase === 'applied');
  assert.equal(app.decisions.get(other.requestId)?.routingReason, 'automatic_policy');
  assert.deepEqual(pending().map(r => r.requestId), [unrelated.requestId]);
  assert.ok(!app.inbox.page('viewer').items.some(r => r.requestId === other.requestId && !r.closed));
});
test('a sibling folder is still a separate actionable approval after remembering a read', async t => {
  const { app, admin, task, root, bot, dir } = await suite(t);
  mkdirSync(join(root, 'Other'));
  const first = task('alice', 'study notes', 'folder-request');
  const second = task('alice', 'read other', 'other-folder-request');
  const prompt = (id: string) => app.decisions.list('alice').items.find(r => r.taskId === id)!;
  const remember = (id: string, q: ReturnType<typeof prompt>) => request(admin, '/commands', {
    id, kind: 'answer', sessionId: 'alice', requestId: q.requestId, revision: q.revision,
    answer: { decision: 'accept', rememberRead: true },
  });
  await until(() => !!prompt(first) && !!prompt(second));
  const before = prompt(second);
  await remember('one-read', prompt(first));
  const next = prompt(second);
  assert.equal(next.requestId, before.requestId);
  assert.notEqual(next.revision, before.revision);
  await assert.rejects(remember('outdated', before), /stale_request/);
  await remember('two-read', next);
  assert.equal(dir.read(bot.id).items.find(r => r.path === 'Data/Other')?.custom, 'read');
});
test('remembering a Worker read uses the task owner and rejects a stale approval', async (t) => {
  const { task, app, admin, worker, save, bot, dir, script } = await suite(t);
  const id = task('alice', 'study', 'folder-request');
  await until(() => !!app.decisions.list('alice').items.length);
  const q = app.decisions.list('alice').items[0]!;
  assert.equal(q.executorSession, worker(id).sessionId);
  const payload = {
    id: 'worker-read',
    sessionId: 'alice',
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept', rememberRead: true },
  };
  await request(admin, '/commands', payload);
  await until(() => app.decisions.records.get(q.requestId)?.phase === 'applied');
  assert.equal(dir.read(bot.id).items.find((r) => r.path === 'Data/Study')?.custom, 'read');
  assert.match(await script('alice', 'directory_files', { path: 'Data/Study/note.md' }), /hello/);
  const second = task('bob', 'other', 'folder-request');
  await until(() => !!app.decisions.list('bob').items.length);
  const other = app.decisions.list('bob').items[0]!;
  assert.equal(other.executorSession, worker(second).sessionId);
  save('Data', 'none');
  await assert.rejects(
    request(admin, '/commands', {
      ...payload,
      id: 'stale-worker',
      sessionId: 'bob',
      requestId: other.requestId,
      revision: other.revision,
    }),
    /denied|stale/,
  );
  assert.equal(
    dir.read(app.work.ledger.actor('bob')!.id).items.some((r) => r.custom === 'read'),
    false,
  );
});
test('reused project worker follows live rules of its current task owner', async (t) => {
  const { cmd, l, dir, save, app, task, worker } = await suite(t);
  const a = cmd('home', 'project', { projectId: 'sample', name: 'Example' });
  const b = cmd(a.sessionId, 'bot', { projectId: 'sample', name: 'Bob' });
  const created = cmd(a.sessionId, 'worker', { name: 'Shared worker' });
  const id = task(b.sessionId, 'review', 'research', { workerId: created.workerId });
  await until(() => !!l.task(id).executorId && l.task(id).status === 'running');
  const executor = worker(id);
  assert.equal(executor.creatorId, a.memberId);
  const state = l.state(executor.sessionId)!;
  const read = () =>
    dir
      .tools(state)
      .find((tool) => tool.name === 'directory_files')!
      .run({ path: 'Data/Study/note.md' }, new AbortController().signal);
  const inspect = () => dir.tools(state).find(tool=>tool.name==='directory_inspect')!
    .run({action:'usage',path:'Data'},new AbortController().signal);
  save('Data', 'read', a.memberId);
  await assert.rejects(read(), /request_required/);
  await assert.rejects(inspect(), /request_required/);
  save('Data', 'read', b.memberId);
  assert.match(await read(), /hello/);
  assert.match(await inspect(),/note.md/);
  const inFlight = inspect();
  save('Data', 'none', b.memberId);
  await assert.rejects(inFlight, /denied/);
  await assert.rejects(read(), /denied/);
  assert.throws(() => app.directories!.read(executor.id), /bot_required/);
});
test('worker approval is routed to its owner and enables reading on the same live call', async (t) => {
  const { task, admin, app, replies, worker } = await suite(t);
  const id = task('alice', 'study', 'folder-request');
  await until(() => !!app.decisions.list('alice').items.length);
  const q = app.decisions.list('alice').items[0]!;
  assert.equal(q.executorSession, worker(id).sessionId);
  await request(admin, '/commands', {
    id: 'permit',
    sessionId: 'alice',
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept' },
  });
  await until(() => !!replies(worker(id).sessionId).length);
  assert.match(replies(worker(id).sessionId).at(-1)!.text, /hello/);
});
test('linking an existing directory stops broad inheritance and preserves its read-only ceiling', async (t) => {
  const { root, admin, script, save, dir } = await suite(t);
  const previous = process.env.BOTMELD_PROJECT_ROOTS;
  process.env.BOTMELD_PROJECT_ROOTS = root;
  t.after(() => {
    if (previous === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
    else process.env.BOTMELD_PROJECT_ROOTS = previous;
  });
  save('Data', 'write');
  const path = 'Data/Study/note.md';
  assert.match(await script('alice', 'directory_files', { path }), /hello/);
  const list = await request<{ items: { name: string; key: string }[] }>(admin, '/repositories', {
    kind: 'list',
  });
  const key = list.items.find((i) => i.name === 'Study')!.key;
  const preview = await request<{ token: string }>(admin, '/repositories', { kind: 'scan', key });
  await request(admin, '/repositories', {
    kind: 'attach',
    token: preview.token,
    confirmed: true,
    writable: false,
    name: 'Study',
    coordinatorName: 'Coordinator',
    team: [],
  });
  assert.match(await script('alice', 'directory_files', { path }), /request_required/);
  assert.equal(dir.read('alice', 'Data/Study').items.find((i) => i.path === 'Data/Study')?.mode, 'ask');
  assert.throws(() => save('Data/Study', 'write', 'alice'), /denied/);
  save('Data/Study', 'read', 'alice');
  assert.match(await script('alice', 'directory_files', { path }), /hello/);
  assert.match(
    await script('alice', 'directory_files', { path: 'Data/Study/out.txt', content: 'test' }),
    /denied/,
  );
});
test('revocation invalidates an outstanding grant and ordinary replies cannot authorize it', async (t) => {
  const { admin, chat, app, save } = await suite(t);
  await chat('alice', 'Test folder request');
  await until(() => !!app.decisions.list().items.length);
  const { requestId, revision } = app.decisions.list().items[0]!;
  const base = { sessionId: 'alice', requestId, revision };
  await assert.rejects(request(admin, '/messages', { ...base, kind: 'reply', id: 'ordinary', text: 'yes' }));
  save('Data', 'none');
  save('Data', 'inherit');
  await assert.rejects(
    request(admin, '/commands', { ...base, id: 'stale', kind: 'answer', answer: { decision: 'accept' } }),
    /stale_settings/,
  );
  await request(admin, '/commands', { ...base, id: 'deny', kind: 'answer', answer: { decision: 'decline' } });
});
test('a direct task inherits the approved turn, later unrelated work does not', async (t) => {
  const { admin, chat, app, worker, replies, l, dir, task } = await suite(t);
  await chat('alice', 'Test delegate folder');
  await until(() => !!app.decisions.list().items.length);
  const { requestId, revision } = app.decisions.list().items[0]!;
  await request(admin, '/commands', {
    sessionId: 'alice',
    requestId,
    revision,
    id: 'allow',
    kind: 'answer',
    answer: { decision: 'accept' },
  });
  await until(() => !!replies('alice').length && !l.state('alice')?.active);
  const { taskId } = JSON.parse(replies('alice').at(-1)!.text);
  const id = task('alice', 'Other', 'research');
  await until(() => l.task(taskId).status === 'running' && l.task(id).status === 'running');
  const read = (id: string) =>
    dir
      .tools(l.state(worker(id).sessionId)!)
      .find((tool) => tool.name === 'directory_files')!
      .run({ path: 'Data/Study/note.md' }, new AbortController().signal);
  assert.match(await read(taskId), /hello/);
  await assert.rejects(read(id), /request_required/);
});
test('a preview cannot authorize a replacement folder or a write outside the server ceiling', async (t) => {
  const { sub, dir, root, app } = await suite(t);
  const path = 'Data/Study';
  const { version } = dir.read(undefined, path);
  renameSync(sub, sub + '-before');
  mkdirSync(sub);
  assert.throws(() => dir.save({ path, mode: 'read', version }), /stale_settings/);
  const { DirectoryAccess } = await import('../src/directory-access.ts');
  const limited = new DirectoryAccess(app, serverFolders(root, []));
  assert.throws(
    () => limited.save({ path, mode: 'write', version: limited.read(undefined, path).version }),
    /denied/,
  );
});

test('management devices can add the first file root, grant writes, replace and remove it without deleting files', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'bm-root-'));
  const original = process.env.BOTMELD_PROJECT_ROOTS;
  process.env.BOTMELD_PROJECT_ROOTS = temp;
  t.after(() => {
    if (original === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
    else process.env.BOTMELD_PROJECT_ROOTS = original;
    rmSync(temp, { recursive: true, force: true });
  });
  const one = join(temp, '资料');
  const two = join(temp, '其他');
  mkdirSync(join(one, 'Study'), { recursive: true });
  mkdirSync(two);
  const roots = serverFolders('', []);
  const { pair, admin, app, w, server, script } = await connected(
    t,
    Date.now,
    [],
    undefined,
    { harness: {} },
    roots,
  );
  t.after(() => server.close());
  const phone = (await pair('ios', true)).c;
  const guest = (await pair('ios')).c;
  const bot = w.register('alice', 'Alice');
  const dir = app.directories!;
  const pick = async (path: string) =>
    (await request<{ folder: { key: string } }>(phone, '/repositories', { kind: 'browse', path })).folder.key;
  const first = {
    kind: 'root',
    action: 'add',
    key: await pick(one),
    confirmed: true,
    mode: 'read',
    writable: false,
    version: dir.read().version,
  };
  await assert.rejects(request(guest, '/directories', first), /device_admin_required/);
  await assert.rejects(request(phone, '/directories', { ...first, confirmed: false }), /denied/);
  assert.equal(roots.enabled, false);
  await request(phone, '/directories', first);
  assert.equal(roots.enabled, true);
  assert.equal(dir.read().items[0]?.root?.location, one);
  await assert.rejects(request(admin, '/directories', first), /stale_settings/);
  await assert.rejects(
    request(admin, '/directories', {
      ...first,
      key: await pick(join(one, 'Study')),
      version: dir.read().version,
    }),
    /directory_overlap/,
  );
  const write = () => script('alice', 'directory_files', { path: '资料/result.md', content: 'saved text' });
  assert.match(await write(), /denied/);
  const ownWrite = {
    path: '资料/Study',
    memberId: bot.id,
    mode: 'write',
    enableWrites: true,
    version: dir.read(bot.id, '资料/Study').version,
  };
  await assert.rejects(request(guest, '/directories', ownWrite), /device_admin_required/);
  await request(phone, '/directories', ownWrite);
  assert.equal(dir.read().items[0]?.mode, 'read');
  assert.match(
    await script('alice', 'directory_files', { path: '资料/Study/work.md', content: 'work' }),
    /saved/,
  );
  assert.match(await write(), /denied/);
  const allow = {
    kind: 'root',
    action: 'access',
    path: '资料',
    confirmed: true,
    mode: 'write',
    writable: true,
    version: dir.read(undefined, '资料').version,
  };
  await request(admin, '/directories', allow);
  assert.match(await write(), /saved/);
  const endpoint = '/project-files?server=1&path=' + encodeURIComponent('资料/result.md');
  assert.equal((await request<{ text: string }>(phone, endpoint)).text, 'saved text');
  dir.save({
    memberId: bot.id,
    path: '资料/Study',
    version: dir.read(bot.id, '资料/Study').version,
    mode: 'write',
  });
  await request(phone, '/directories', {
    ...allow,
    mode: 'read',
    writable: false,
    version: dir.read(undefined, '资料').version,
  });
  assert.match(
    await script('alice', 'directory_files', { path: '资料/Study/no.md', content: 'x' }),
    /denied/,
  );
  const restart = serverFolders('', [], undefined, app.store.db);
  restart.restore(app.store.db);
  assert.equal(restart.folders.get('资料')?.root, one);
  assert.equal(restart.writable.size, 0);
  const replace = {
    ...allow,
    action: 'replace',
    key: await pick(two),
    version: dir.read(undefined, '资料').version,
    mode: 'read',
    writable: false,
  };
  renameSync(two, two + '-old');
  mkdirSync(two);
  await assert.rejects(request(phone, '/directories', replace), /repository_changed/);
  await request(phone, '/directories', { ...replace, key: await pick(two) });
  assert.deepEqual(
    dir.read(bot.id).items.map((i) => i.path),
    ['其他'],
  );
  await assert.rejects(request(admin, endpoint), /invalid_project_path/);
  await request(phone, '/directories', {
    kind: 'root',
    action: 'remove',
    path: '其他',
    confirmed: true,
    version: dir.read(undefined, '其他').version,
  });
  assert.equal(roots.enabled, false);
  assert.equal(readFileSync(join(one, 'result.md'), 'utf8'), 'saved text');
  assert.equal(dir.read().items.length, 0);
});

test('startup roots respect live write settings, removed startup paths stay removed and manager scope is checked again', async (t) => {
  const { admin, app, dir, root, pair } = await suite(t);
  const phone = (await pair('ios', true)).c;
  const key = (
    await request<{ folder: { key: string } }>(admin, '/repositories', { kind: 'browse', path: root })
  ).folder.key;
  const command = {
    kind: 'root',
    action: 'remove',
    path: 'Data',
    confirmed: true,
    version: dir.read(undefined, 'Data').version,
  };
  await request(admin, '/directories', command);
  await assert.rejects(
    request(phone, '/directories', {
      kind: 'root',
      action: 'add',
      confirmed: true,
      version: dir.read().version,
      key,
      mode: 'read',
      writable: false,
    }),
    /repository_directory_denied/,
  );
  renameSync(root, root + '-moved');
  const restored = serverFolders(root, [], root, app.store.db);
  restored.restore(app.store.db);
  assert.equal(restored.enabled, false);
  assert.equal(restored.writable.size, 0);
});

test('personal server account uses an unruled writable root and respects narrower limits', async t=>{
  const {script,dir,bot,app,sub,save}=await suite(t,true);
  const h=app.harness!;
  const memberId=bot.id;
  h.save({ memberId, accountAccess:true, version:h.read({memberId}).accountAccess!.version },'server');
  const row=dir.read(memberId).items.find(i=>i.path==='Data')!;
  assert.equal(row.mode,'write');
  const edit=(name:string)=>script('alice','directory_files',{path:'Data/Study/'+name,content:'saved'});
  assert.match(await edit('account.txt'),/saved/);
  assert.equal(readFileSync(join(sub,'account.txt'),'utf8'),'saved');
  save('Data/Study','read',memberId);
  assert.match(await edit('blocked.txt'),/denied/);
});

test('read-only directory discovery, disk, metadata and usage respect child rules and links', async t => {
  const {script,save,root,sub,bot}=await suite(t);
  const inspect=(action:string,path='Data',options:Record<string,unknown>={})=>
    script('alice','directory_inspect',{action,path,...options});
  assert.match(await inspect('disk'),/request_required/);
  save('Data','read',bot.id);
  mkdirSync(join(root,'Restricted'));
  writeFileSync(join(root,'Restricted','unreleased.pdf'),'not for this task');
  save('Data/Restricted','none',bot.id);
  symlinkSync('../Restricted',join(sub,'shortcut'));
  linkSync(join(sub,'note.md'),join(sub,'second.md'));
  writeFileSync(join(sub,'article.PDF'),'paper text');
  writeFileSync(join(sub,'.secret'),'hidden');
  const listing=JSON.parse(await script('alice','directory_files',{path:'Data/Study'}));
  const pdf=listing.items.find((i:{name:string})=>i.name==='article.PDF');
  assert.equal(pdf.type,'file');
  assert.equal(pdf.bytes,10);
  assert.ok(pdf.updatedAt>0);
  assert.equal(pdf.mode,'read');
  assert.equal(JSON.parse(await inspect('stat','Data/Study/shortcut')).type,'symlink');
  assert.equal(JSON.parse(await inspect('stat','Data/Study/article.PDF')).bytes,10);
  for(const path of ['Data/Study/shortcut','Data/Study/../Restricted','Data/Restricted','Data/Study/.secret'])
    assert.doesNotMatch(await inspect('usage',path),/totals|unreleased/);
  const disk=JSON.parse(await inspect('disk'));
  assert.ok(disk.totalBytes>disk.availableBytes&&disk.type&&disk.usedBytes>0);
  const result=JSON.parse(await inspect('usage'));
  assert.equal(result.totals.files,2);
  assert.equal(result.totals.directories,1);
  assert.equal(result.skipped.hardLinkDuplicates,1);
  assert.equal(result.skipped.symlinks,1);
  assert.equal(result.complete,false);
  assert.doesNotMatch(JSON.stringify(result),/Restricted|unreleased|secret/);
  assert.equal(result.files[0].logicalBytes,10);
  assert.equal(result.directories[0].path,'Study');
  const filtered=JSON.parse(await inspect('usage','Data',{extensions:['.pdf'],minBytes:7,modifiedAfter:1,depth:0}));
  assert.equal(filtered.totals.logicalBytes,10);
  assert.equal(filtered.directories.length,0);
  assert.equal(filtered.byExtension[0].extension,'pdf');
  assert.match(await inspect('stat','Data',{content:'write'}),/unknown_field/);
  assert.match(await inspect('usage','Data',{top:0}),/invalid/);
  assert.match(await inspect('disk','Data/Restricted'),/denied/);
});
