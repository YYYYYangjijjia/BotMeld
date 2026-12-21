import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { connected, request } from './connected.ts';
import { DirectoryAccess } from '../src/directory-access.ts';
import { serverFolders } from '../src/project-files.ts';
import { runPython } from '../src/work/job-runner.ts';
import { until } from './util.ts';
import type { Dict } from '../src/common.ts';

const node = { host: 'lab', root: 'disk/Project', projectId: 'study', nodeId: 'gpu' };
const base = { nodeId: node.nodeId, path: 'input' };
const manifest = Array.from({ length: 13 }, (_, i) => ({ name: 'part-' + i + '.bin' }));
const remove = { ...base, mode: 'delete', files: manifest };
const program = readFileSync(new URL('../src/work/file-host.py', import.meta.url), 'utf8');
test('Linux file host (isolated directories only)', { skip: process.platform !== 'linux' }, () => {
  execFileSync('python3', ['-I', '-B', join(import.meta.dirname, 'test-file-host.py')], { timeout: 30000 });
});
async function setup(t: TestContext, projectCommandReviewer = false) {
  let time = Date.now();
  const folders = serverFolders('', []);
  const s = await connected(
    t,
    () => time,
    [],
    undefined,
    { harness: { network: true }, jobs: { nodes: [node] }, projectCommandReviewer },
    folders,
  );
  t.after(() => s.server.close());
  const { app, cmd, root, chat, state, script } = s;
  const folder = join(root, node.root, 'input');
  mkdirSync(folder, { recursive: true });
  for (const f of [...manifest, { name: 'keep.txt' }]) writeFileSync(join(folder, f.name), 'hello');
  const calls: Dict[] = [];
  const hook = { after: (_args: Dict, out: unknown) => out };
  const run = async (host: string, args: Dict, signal: AbortSignal) => {
    assert.equal(host, 'lab');
    calls.push(args);
    const value = await runPython(
      ['/usr/bin/python3', '-I', '-B', '-'],
      program + '\nPath.home = staticmethod(lambda: Path(' + JSON.stringify(root) + '))\n',
      args,
      12000,
      1024 * 1024,
      signal,
    );
    return hook.after(args, value);
  };
  const access = (app.directories = new DirectoryAccess(app, folders, run));
  app.work.jobs!.nodeAccess = () => ({ name: 'Lab', revision: 'a' });
  const sid = cmd('home', 'project', { name: 'Study', projectId: 'study' }).sessionId!;
  const open = async (params: Dict) => {
    await chat(sid, 'Test remote:' + JSON.stringify(params));
    await until(() => !!app.decisions.list().items.length);
    const q = app.decisions.list().items[0]!;
    assert.equal(q.request.kind, 'approval');
    assert.equal(q.automatic, undefined);
    const grant = q.request.directory?.remote;
    assert.ok(grant);
    const body = {
      sessionId: sid,
      kind: 'answer',
      requestId: q.requestId,
      revision: q.revision,
      id: 'allow' + q.requestId,
      answer: { decision: 'accept', remoteId: grant.id },
    };
    return { grant, body };
  };
  const wait = async () => {
    await until(() => !state(sid)?.active, 10000);
    return s.replies(sid).at(-1)?.text;
  };
  const io = (args: Dict) => script(sid, 'remote_files', args);
  return {
    ...s,
    sid,
    calls,
    folder,
    open,
    wait,
    io,
    hook,
    access,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test('exactly one explicit decision, 13 synthetic parts, changed file skipped, no replay', async (t) => {
  const { open, pair, admin, calls, folder, wait, io, access } = await setup(t);
  const guest = (await pair('ios')).c;
  const { grant, body } = await open(remove);
  assert.equal(grant.files?.length, 13);
  assert.equal(grant.path, folder);
  assert.ok(!calls.some((x) => x.action === 'delete'));
  await assert.rejects(request(guest, '/commands', body), /device_admin_required/);
  await assert.rejects(
    request(admin, '/commands', { ...body, id: 'no-id', answer: { decision: 'accept' } }),
    /invalid_decision/,
  );
  await assert.rejects(
    request(admin, '/commands', {
      ...body,
      id: 'swap',
      answer: { decision: 'accept', remoteId: 'different' },
    }),
    /invalid_decision/,
  );
  writeFileSync(join(folder, manifest[0]!.name), 'new');
  await request(admin, '/commands', { ...body, id: 'approved' });
  const text = await wait();
  assert.match(text!, /remote_changed/);
  assert.equal(calls.filter((x) => x.action === 'delete').length, 13);
  assert.ok(existsSync(join(folder, 'keep.txt')));
  assert.equal(readFileSync(join(folder, manifest[0]!.name), 'utf8'), 'new');
  assert.ok(!existsSync(join(folder, manifest[1]!.name)));
  const audit = access.remote.history()[0]!;
  assert.equal(audit.status, 'closed');
  assert.equal(audit.operations.filter((x) => x.result.status === 'deleted').length, 12);
  const final = JSON.parse(await io({ action: 'apply', grantId: grant.id }));
  assert.equal(final.summary.deleted, 12);
  assert.equal(final.summary.deletedBytes, 60);
  assert.equal(final.summary.skipped, 1);
  assert.equal(final.summary.remaining, 0);
  assert.equal(final.summary.observedFreeDelta, final.summary.freeAfter - final.summary.freeBefore);
  assert.equal(calls.filter((x) => x.action === 'delete').length, 13);
  assert.match(await io({ action: 'list', ...base }), /approval_required/);
});
test('grant rechecked after reconnect, expiry, ACL changes and authenticated revocation', async (t) => {
  const { open, wait, admin, pair, io, app, sid, advance, script, cmd } = await setup(t);
  const bot = { ...base, mode: 'write', scope: 'bot', minutes: 5 };
  const manager = (await pair('ios', true)).c;
  const { body, grant } = await open(bot);
  await request(manager, '/commands', body);
  assert.match((await wait())!, /keep.txt/);
  assert.match(await io({ ...bot, action: 'prepare' }), /already_authorized/);
  assert.match(await io({ ...base, path: 'input/result.txt', content: 'ok', action: 'create' }), /revision/);
  assert.match(await io({ ...base, path: '', action: 'list' }).catch((e) => e.message), /invalid_text/);
  assert.match(await io({ ...base, path: 'input/../', action: 'list' }), /remote_unsafe/);
  const other = cmd(sid, 'bot', { projectId: 'study', name: 'Colleague' }).sessionId!;
  assert.match(await script(other, 'remote_files', { ...base, action: 'list' }), /approval_required/);
  await assert.rejects(
    request((await pair('ios')).c, '/directories', { kind: 'revokeRemote', grantId: grant.id }),
    /device_admin_required/,
  );
  await request(manager, '/directories', { kind: 'revokeRemote', grantId: grant.id });
  assert.match(await io({ ...base, action: 'list' }), /approval_required/);
  const next = await open({ ...bot, mode: 'read' });
  await request(admin, '/commands', next.body);
  await wait();
  advance(6 * 60000);
  assert.match(await io({ ...base, action: 'list' }), /approval_required/);
  const stale = await open(bot);
  app.work.jobs!.nodeAccess = () => ({ name: 'Lab', revision: 'b' });
  await assert.rejects(request(admin, '/commands', stale.body), /stale_settings/);
});
test('declined proposal has no grant, lost deletion response is reconciled read-only', async (t) => {
  const { hook, open, admin, wait, io, calls, access } = await setup(t);
  const a = await open(remove);
  await request(admin, '/commands', { ...a.body, answer: { decision: 'decline' } });
  assert.match((await wait())!, /declined/);
  assert.equal(access.remote.history().length, 0);
  const { body, grant } = await open({ ...remove, files: manifest.slice(0, 1) });
  hook.after = (args, r) => (args.action === 'delete' ? undefined : r);
  await request(admin, '/commands', body);
  assert.match((await wait())!, /unconfirmed/);
  assert.match(await io({ action: 'status', grantId: grant.id }), /absent_unconfirmed/);
  await io({ action: 'apply', grantId: grant.id });
  assert.equal(calls.filter((x) => x.action === 'delete').length, 1);
});
test('delegation needs owner opt-in, narrows to current Worker and follows live revocation', async (t) => {
  const { open, admin, wait, io, task, worker, app, l, sid, access, control } = await setup(t);
  const { body, grant } = await open({ ...base, mode: 'write', scope: 'bot', delegate: true });
  await request(admin, '/commands', body);
  await wait();
  const taskId = task(sid, 'research');
  await until(() => l.task(taskId).status === 'running');
  const w = worker(taskId);
  const tool = access.tools(l.state(w.sessionId)!).find((t) => t.name === 'remote_files')!;
  const read = (x: Dict) => tool.run({ ...base, action: 'list', ...x }, new AbortController().signal);
  assert.match(await read({}), /approval_required/);
  const share = { ...base, action: 'share', mode: 'read', grantId: grant.id, taskId };
  assert.match(await io(share), /worker/);
  control(sid, taskId, 'add', 'Continue with the existing evidence');
  await until(() => l.task(taskId).progress === 'examined 2');
  control(sid, taskId, 'add', 'Include a summary');
  await until(() => l.task(taskId).progress === 'examined 3');
  assert.match(await read({}), /keep.txt/);
  assert.match(await read({ action: 'create', path: 'input/out.txt', content: 'no' }), /approval_required/);
  await request(admin, '/directories', { kind: 'revokeRemote', grantId: grant.id });
  assert.match(await read({}), /approval_required/);
  app.work.jobs!.nodeAccess = () => undefined;
  await assert.rejects(read({}), /remote_node_not_linked/);
});

test('a task grant survives an in-flight supplement but not a new run or a changed folder', async (t) => {
  const { task, worker, l, io, sid, access, control, hook, folder } = await setup(t, true);
  const taskId = task(sid, 'audit');
  await until(() => l.task(taskId).progress === 'examined 1');
  const member = worker(taskId);
  const run = (args: Dict) =>
    access.remote.tool(l.state(member.sessionId)!).run(args, new AbortController().signal);
  const list = { ...base, action: 'list' };
  const { grantId } = JSON.parse(await io({ ...base, action: 'share', mode: 'read', taskId }));
  hook.after = (args, result) => {
    if (args.action === 'list') {
      hook.after = (_, next) => next;
      control(sid, taskId, 'add', 'Check the remaining files');
    }
    return result;
  };
  assert.match(await run(list), /keep.txt/);
  await until(() => l.task(taskId).progress === 'examined 2');
  assert.equal(JSON.parse(await run({ action: 'status', grantId })).status, 'authorized');
  assert.match(await run({ ...base, action: 'prepare', mode: 'read' }), /already_authorized/);
  assert.match(await run({ ...list, path: 'input/new', action: 'create', content: 'no' }), /approval_required/);
  renameSync(folder, folder + '.original');
  mkdirSync(folder);
  await assert.rejects(run({ ...base, action: 'probe' }), /remote_changed/);
  control(sid, taskId, 'pause');
  await until(() => l.task(taskId).status === 'paused');
  assert.equal(access.remote.history()[0]!.status, 'expired');
  control(sid, taskId, 'resume');
  await until(() => l.task(taskId).progress === 'examined 4');
  assert.match(await run(list), /approval_required/);
});

test('unapproved drafts stay pinned to their exact version across supplements', async (t) => {
  const { task, worker, l, sid, access, control } = await setup(t);
  const taskId = task(sid, 'audit');
  await until(() => l.task(taskId).progress === 'examined 1');
  const state = l.state(worker(taskId).sessionId)!;
  const prepare = async () =>
    JSON.parse(await access.remote.tool(state).run(
      { ...base, action: 'prepare', mode: 'read' }, new AbortController().signal,
    )).directory_request;
  const old = await prepare();
  control(sid, taskId, 'add', 'Please continue');
  await until(() => l.task(taskId).progress === 'examined 2');
  const next = await prepare();
  assert.notEqual(next.path, old.path);
  assert.throws(() => access.remote.request(state, old.path, old.mode), /remote_plan_expired/);
  assert.equal(access.remote.request(state, next.path, next.mode)?.remote?.assignment?.version, 2);
});

test('owner review reuses the registered project scope, never transfers full power to a Worker', async (t) => {
  const { open, admin, wait, task, worker, l, io, sid, access } = await setup(t, true);
  assert.match(await io({ ...base, action: 'prepare', mode: 'write' }), /already_authorized/);
  assert.match(await io({ ...base, action: 'list' }), /keep.txt/);
  assert.match(
    await io({ action: 'create', nodeId: 'gpu', path: 'input/ready', content: 'run' }),
    /revision/,
  );
  const id = task(sid, 'narrow task');
  await until(() => l.task(id).status === 'running');
  const w = worker(id);
  const tool = access.tools(l.state(w.sessionId)!).find((t) => t.name === 'remote_files')!;
  const use = (args: Dict) =>
    tool.run({ nodeId: 'gpu', action: 'list', ...args }, new AbortController().signal);
  assert.match(await use(base), /approval_required/);
  assert.match(await io({ ...base, action: 'share', mode: 'read', taskId: id }), /worker/);
  const probe = JSON.parse(await io({ ...base, action: 'probe', taskId: id }));
  assert.equal(probe.access, 'write');
  assert.deepEqual(
    probe.worker.grants.map((g: { mode: string }) => g.mode),
    ['read'],
  );
  assert.match(await use(base), /keep.txt/);
  assert.match(await use({}), /approval_required/);
  assert.match(await use({ path: 'input/change', action: 'create', content: 'no' }), /approval_required/);
  const deletion = await open(remove);
  await request(admin, '/commands', { ...deletion.body, answer: { decision: 'decline' } });
  await wait();
  const cap = await open({ ...base, mode: 'read', scope: 'bot', readOnly: true });
  await request(admin, '/commands', cap.body);
  await wait();
  assert.match(await io({ ...base, action: 'list' }), /keep.txt/);
  assert.match(
    await io({ action: 'create', nodeId: 'gpu', path: 'input/changed', content: 'no' }),
    /remote_read_only/,
  );
  assert.match(await io({ ...remove, action: 'prepare' }), /remote_read_only/);
});
test('an owner can link a new SSH folder in chat without giving the project or launcher access', async (t) => {
  const { open, admin, wait, root, io, sid, calls, pair, cmd, script } = await setup(t, true);
  const path = join(root, 'second-disk', 'Project');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'other.txt'), 'sample');
  const target = { nodeId: node.nodeId, path };
  const attach = { ...target, mode: 'read', scope: 'bot', attach: true };
  assert.match(await io({ ...target, action: 'list' }), /remote_path_not_linked/);
  assert.match(await io({ ...attach, action: 'prepare', path: root }), /remote_invalid_scope/);
  assert.match(await io({ ...attach, action: 'prepare', path: join(root, '.ssh') }), /remote_unsafe/);
  const { grant, body } = await open(attach);
  assert.equal(grant.path, path);
  assert.ok(calls.every((c) => c.action === 'probe'));
  await assert.rejects(
    request((await pair('ios', true)).c, '/commands', { ...body, id: 'from-manager' }),
    /device_owner_required/,
  );
  await request(admin, '/commands', body);
  assert.match((await wait())!, /other.txt/);
  assert.match(await io({ action: 'catalog' }), /second-disk/);
  assert.match(
    await io({ ...target, action: 'create', path: join(path, 'new.txt'), content: 'no' }),
    /approval_required/,
  );
  assert.ok(!existsSync(join(path, 'new.txt')));
  assert.match(
    await io({ ...target, action: 'prepare', mode: 'delete', files: [{ name: 'other.txt' }] }),
    /remote_link_scope_required/,
  );
  const other = cmd(sid, 'bot', { projectId: 'study', name: 'Other' }).sessionId!;
  assert.match(await script(other, 'remote_files', { ...target, action: 'list' }), /remote_path_not_linked/);
  await request(admin, '/directories', { kind: 'revokeRemote', grantId: grant.id });
  assert.match(await io({ ...target, action: 'list' }), /remote_path_not_linked/);
  const write = await open({ ...attach, mode: 'write' });
  await request(admin, '/commands', write.body);
  await wait();
  const removal = await open({ ...target, mode: 'delete', files: [{ name: 'other.txt' }] });
  assert.equal(removal.grant.parentGrant, write.grant.id);
  await request(admin, '/directories', { kind: 'revokeRemote', grantId: write.grant.id });
  await assert.rejects(request(admin, '/commands', removal.body), /remote_access_changed/);
  assert.equal(readFileSync(join(path, 'other.txt'), 'utf8'), 'sample');
});

test('revoking an in-flight manifest stops before the next file', async (t) => {
  const { open, admin, wait, hook, access, calls } = await setup(t);
  const { grant, body } = await open(remove);
  hook.after = (args, result) => {
    if (args.action === 'delete') access.remote.revoke(grant.id, { id: 'server', manage: true });
    return result;
  };
  await request(admin, '/commands', body);
  assert.match((await wait())!, /revoked/);
  assert.equal(calls.filter((x) => x.action === 'delete').length, 1);
});

test('a task directory request wakes only the assigning Bot and its answer grants exactly that directory', async (t) => {
  const { app, sid, task, cmd, l, w } = await setup(t, true);
  const owner = cmd(sid, 'bot', { name: 'Reviewer', projectId: 'study' });
  for (const mode of ['read', 'write']) {
    const id = task(sid, 'owner approves', 'directory-review:' + mode, { ownerId: owner.memberId });
    await until(() => l.task(id).status === 'submitted', 6000);
    const [q] = app.decisions.records.recent(id);
    assert.equal(q!.actor, 'member');
    assert.equal(q!.viaSession, owner.sessionId);
    assert.equal(q!.phase, 'applied');
    assert.equal(q!.referral?.choice, 'accept');
    assert.equal(l.task(id).version, q!.taskVersion);
    assert.match(w.read(owner.memberId!, id, 1).markdown, /keep\.txt/);
    assert.equal(app.decisions.counts().total, 0);
  }
});

test('a remote approval without delegated power stays human; expiry releases only the blocked call', async (t) => {
  const { app, sid, task, l, advance, worker, state } = await setup(t);
  const id = task(sid, 'owner approves', 'directory-review:read');
  await until(() => app.decisions.counts().total === 1);
  const [card] = app.decisions.list().items;
  assert.equal(card!.automatic, undefined);
  advance(901_000);
  await app.sweep();
  await until(() => l.task(id).status === 'submitted');
  assert.equal(app.decisions.records.get(card!.requestId)?.phase, 'expired');
  assert.equal(state(worker(id).sessionId)?.review, undefined);
  assert.equal(app.directories!.remote.history().length, 0);
});

test('a delegable directory permits an owner decision on the same folder but not a write upgrade', async (t) => {
  const { app, open, wait, admin, sid, task, l } = await setup(t);
  const { body } = await open({ ...base, mode: 'read', scope: 'bot', delegate: true });
  await request(admin, '/commands', body);
  await wait();
  const id = task(sid, 'owner approves', 'directory-review:read');
  await until(() => l.task(id).status === 'submitted', 6000);
  assert.equal(app.decisions.records.recent(id)[0]!.actor, 'member');
  const second = task(sid, 'owner approves', 'directory-review:write');
  await until(() => app.decisions.list().items.some((x) => x.taskId === second));
  assert.equal(app.decisions.records.recent(second).length, 0);
});
