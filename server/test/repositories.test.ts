import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { until } from './util.ts';
import type { ProjectDirectories } from '../src/repositories/locations.ts';
import { connected, request } from './connected.ts';
import { Repositories, type RepositoryList, type RepositoryPreview } from '../src/repositories/index.ts';

function option(t: TestContext, key: string, value?: string) {
  const before = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  });
}

async function setup(t: TestContext, harness = false) {
  const s = await connected(t, Date.now, [], undefined, harness ? { harness: {} } : undefined);
  t.after(() => s.server.close());
  const base = mkdtempSync(join(tmpdir(), 'bm-repositories-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, 'Lab');
  mkdirSync(repo);
  chmodSync(repo, 0o775);
  option(t, 'BOTMELD_PROJECT_ROOTS', base);
  option(t, 'BOTMELD_PROJECT_WRITE');
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd: repo,
      env: { HOME: base, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' },
      stdio: 'pipe',
    });
  const start = () => {
    git('init', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), 'first\n');
    git('add', 'README.md');
    git('-c', 'user.email=example@example.invalid', '-c', 'user.name=Example', 'commit', '-m', 'Initial');
  };
  const manager = (await s.pair('windows', true)).c;
  const post = <T>(body: unknown) => request<T>(manager, '/repositories', body);
  const list = () => post<RepositoryList>({ kind: 'list' });
  const scan = async (name = 'Lab') => {
    const item = (await list()).items.find((i) => i.name === name)!;
    assert.ok(item);
    return post<RepositoryPreview>({ kind: 'scan', key: item.key });
  };
  const attach = (preview: RepositoryPreview, writable = false) =>
    post<{ projectId: string; sessionId: string }>({
      kind: 'attach',
      token: preview.token,
      confirmed: true,
      writable,
      name: 'Project',
      coordinatorName: 'Alice',
      team: [{ name: 'Bob' }],
    });
  const inspect = (projectId: string) => post<RepositoryPreview>({ kind: 'inspect', projectId });
  const bridge = (p: RepositoryPreview, enable: boolean) =>
    post({ kind: 'bridge', token: p.token, enable, confirmed: true });
  return { ...s, repo, base, start, git, list, post, scan, attach, inspect, bridge };
}

test('only a manager may choose one safe direct child, scan it and confirm on the same device', async (t) => {
  const s = await setup(t);
  const other = await s.pair('windows');
  await assert.rejects(request(other.c, '/repositories', { kind: 'list' }), /device_admin_required/);
  await assert.rejects(s.post({ kind: 'scan', path: '..' }), /unknown_field/);
  await assert.rejects(s.post({ kind: 'scan', key: '../Lab' }), /invalid_id/);
  symlinkSync(s.repo, join(s.base, 'Alias'));
  mkdirSync(join(s.base, '.private'));
  mkdirSync(join(s.base, 'Unsafe'));
  chmodSync(join(s.base, 'Unsafe'), 0o777);
  const list = await s.list();
  assert.deepEqual(
    list.items.map((item) => item.name),
    ['Lab'],
  );
  assert.ok(!JSON.stringify(list).includes(s.base));
  const preview = await s.scan();
  assert.equal(preview.git.state, 'none');
  assert.equal(preview.canWrite, false);
  const submit = { kind: 'attach', token: preview.token, name: 'example', writable: false };
  await assert.rejects(s.post(submit), /repository_confirmation_required/);
  await assert.rejects(
    request(s.admin, '/repositories', { ...submit, confirmed: true }),
    /repository_changed/,
  );
  await assert.rejects(s.attach(preview, true), /repository_read_only/);
  await assert.rejects(s.post({ ...submit, confirmed: true, team: [{}] }), /invalid_text/);
  assert.equal(s.l.db.prepare('SELECT count(*) AS n FROM projects').get()?.n, 0);
  const [a, b] = await Promise.all([s.attach(preview), s.attach(preview)]);
  assert.deepEqual(a, b);
  assert.equal((await s.scan()).existing?.projectId, a.projectId);
  assert.equal(s.l.db.prepare('SELECT count(*) AS n FROM projects').get()?.n, 1);
  const scope = s.l.actor(a.sessionId)!.scope;
  assert.equal(s.w.files.workspace(scope), s.repo);
  assert.equal(s.w.files.writable(scope), false);
  assert.equal(s.w.files.external(scope), true);
  assert.equal(new Repositories(s.w, s.root).resolve(scope)?.path, s.repo);
  assert.deepEqual(readdirSync(s.repo), []);
  await assert.rejects(s.bridge(await s.inspect(a.projectId), true), /repository_read_only/);
  process.env.BOTMELD_PROJECT_WRITE = '1';
  assert.equal(s.w.files.writable(scope), false);
  delete process.env.BOTMELD_PROJECT_ROOTS;
  assert.equal((await s.list()).configured, false);
  assert.throws(() => s.w.files.workspace(scope), /repository_unavailable/);
  process.env.BOTMELD_PROJECT_ROOTS = '/';
  await assert.rejects(s.list(), /repository_configuration/);
});

test('plain project still resumes after sandbox mount points appear, but rejects Git changes', async t => {
  const s = await setup(t);
  const { sessionId, projectId } = await s.attach(await s.scan());
  const scope = s.l.actor(sessionId)!.scope;
  const dot = join(s.repo, '.git');
  for (const name of ['.agents', '.codex', '.git']) mkdirSync(join(s.repo, name));
  const reopened = new Repositories(s.w, s.root);
  assert.equal(reopened.resolve(scope)?.path, s.repo);
  assert.equal((await s.inspect(projectId)).git.state, 'none');
  assert.equal((await s.scan()).existing?.projectId, projectId);
  assert.deepEqual(readdirSync(dot), []);
  chmodSync(dot, 0o777);
  assert.throws(() => reopened.resolve(scope), /repository_unavailable/);
  chmodSync(dot, 0o755);
  renameSync(dot, join(s.base, 'Empty'));
  symlinkSync(join(s.base, 'Empty'), dot);
  assert.throws(() => reopened.resolve(scope), /repository_unavailable/);
  unlinkSync(dot);
  s.start();
  assert.throws(() => reopened.resolve(scope), /repository_changed/);
});

test('read-only Git view sees tracked and untracked changes without invoking project scripts or mutating the index', async (t) => {
  const s = await setup(t);
  s.start();
  const index = join(s.repo, '.git', 'index');
  const bytes = readFileSync(index);
  const trap = join(s.base, 'filter-ran');
  s.git('config', 'filter.custom.clean', 'touch ' + trap);
  s.git('config', 'core.fsmonitor', 'touch ' + trap);
  writeFileSync(join(s.repo, '.gitattributes'), '*.md filter=custom\n');
  writeFileSync(join(s.repo, 'README.md'), 'modified\n');
  writeFileSync(join(s.repo, 'report.md'), 'new\n');
  writeFileSync(join(s.repo, '.env'), 'reserved');
  writeFileSync(join(s.repo, 'credentials.json'), 'reserved');
  mkdirSync(join(s.repo, '.agents', 'skills'), { recursive: true });
  const p = await s.scan();
  assert.equal(p.git.state, 'ready');
  assert.equal(p.git.branch, 'main');
  assert.equal(p.git.head?.length, 40);
  assert.equal(p.git.worktree, false);
  assert.equal(p.git.changed, 5);
  assert.deepEqual(p.git.paths, ['README.md', 'report.md']);
  assert.deepEqual(p.files, ['README.md', '.agents/skills']);
  assert.equal(existsSync(trap), false);
  assert.deepEqual(readFileSync(index), bytes);
  assert.equal(existsSync(join(s.repo, '.git', 'index.lock')), false);
  writeFileSync(join(s.repo, 'AGENTS.md'), 'new rules');
  await assert.rejects(s.attach(p), /repository_changed/);
  assert.equal(s.l.db.prepare('SELECT count(*) AS n FROM projects').get()?.n, 0);
});

test('registered worktrees resolve to their original project and an unapproved gitdir is rejected', async (t) => {
  const s = await setup(t);
  s.start();
  s.git('worktree', 'add', '-b', 'review', join(s.base, 'Review'));
  const a = await s.attach(await s.scan());
  const other = await s.scan('Review');
  assert.equal(other.git.worktree, true);
  assert.equal(other.git.state, 'ready');
  assert.equal(other.git.branch, 'review');
  assert.equal(other.existing?.projectId, a.projectId);
  assert.deepEqual(await s.attach(other), a);
  writeFileSync(join(s.base, 'Review', '.git'), 'gitdir: ' + s.root + '\n');
  await assert.rejects(s.scan('Review'), /repository_unavailable/);
});

test('preview, binding and file explorer recheck identity and deny links, traversal and sensitive files', async (t) => {
  const s = await setup(t);
  const file = join(s.repo, 'guide.md');
  writeFileSync(file, 'public');
  chmodSync(file, 0o664);
  for (const name of ['.env', 'id_rsa', 'credentials.json', 'auth.json', 'secret.key'])
    writeFileSync(join(s.repo, name), 'secret');
  linkSync(join(s.repo, 'id_rsa'), join(s.repo, 'copy.txt'));
  symlinkSync(s.root, join(s.repo, 'link'));
  const p = await s.scan();
  renameSync(s.repo, s.repo + '-old');
  mkdirSync(s.repo);
  await assert.rejects(s.attach(p), /repository_changed/);
  renameSync(s.repo + '-old', s.repo);
  const { projectId, sessionId } = await s.attach(await s.scan());
  const files = (name: string) =>
    request<{ items: { name: string }[]; text: string }>(
      s.admin,
      '/project-files?projectId=' + projectId + '&path=' + encodeURIComponent(name),
    );
  assert.deepEqual(
    (await files('')).items.map((f) => f.name),
    ['guide.md'],
  );
  assert.equal((await files('guide.md')).text, 'public');
  for (const path of ['../guide.md', './guide.md', '.env', 'credentials.json', 'copy.txt', 'link/test.db'])
    await assert.rejects(files(path), /invalid_project_path|project_file_unavailable/);
  const scope = s.l.actor(sessionId)!.scope;
  renameSync(s.repo, s.repo + '-old');
  symlinkSync(s.root, s.repo);
  assert.throws(() => s.w.files.workspace(scope), /repository_unavailable/);
  await assert.rejects(files('test.db'), /repository_unavailable/);
  unlinkSync(s.repo);
  mkdirSync(s.repo);
  assert.throws(() => s.w.files.workspace(scope), /repository_changed/);
});

test('explicit bridge preserves original bytes and unrelated documents, supports removal and rejects concurrent edits', async (t) => {
  const s = await setup(t);
  process.env.BOTMELD_PROJECT_WRITE = '1';
  const original = Buffer.from('\ufeffOriginal\r\nno trailing newline');
  const main = join(s.repo, 'AGENTS.md');
  const extra = join(s.repo, '.botmeld');
  writeFileSync(main, original);
  writeFileSync(join(s.repo, 'CLAUDE.md'), 'keep');
  const { projectId, sessionId } = await s.attach(await s.scan(), true);
  const scope = s.l.actor(sessionId)!.scope;
  assert.equal(s.w.files.writable(scope), true);
  const inspect = () => s.inspect(projectId);
  assert.equal(existsSync(extra), false);
  await s.bridge(await inspect(), true);
  assert.ok(readFileSync(main).subarray(0, original.length).equals(original));
  assert.ok(readFileSync(main, 'utf8').includes('<!-- BotMeld:begin -->\r\n'));
  assert.ok(existsSync(join(extra, 'STATUS.md')));
  assert.match(s.w.files.projectInstructions(scope), /\.botmeld\/AGENTS.md/);
  const now = readFileSync(main);
  await s.bridge(await inspect(), true);
  assert.deepEqual(readFileSync(main), now);
  writeFileSync(join(extra, 'personal.md'), 'keep');
  await s.bridge(await inspect(), false);
  assert.deepEqual(readFileSync(main), original);
  assert.equal(readFileSync(join(s.repo, 'CLAUDE.md'), 'utf8'), 'keep');
  assert.deepEqual(readdirSync(extra), ['personal.md']);
  const before = await inspect();
  writeFileSync(main, 'edited');
  await assert.rejects(s.bridge(before, true), /repository_changed/);
  await s.bridge(await inspect(), true);
  writeFileSync(join(extra, 'STATUS.md'), 'edited manually');
  const conflict = await inspect();
  assert.equal(conflict.bridge, 'conflict');
  await assert.rejects(s.bridge(conflict, false), /bridge_conflict/);
  assert.equal(readFileSync(join(extra, 'STATUS.md'), 'utf8'), 'edited manually');
  assert.doesNotMatch(s.w.files.projectInstructions(scope), /\.botmeld\/AGENTS.md/);
  delete process.env.BOTMELD_PROJECT_WRITE;
  assert.equal(s.w.files.writable(scope), false);
});

test('managed projects keep their private workspace and a non-empty override prevents bridge installation', async (t) => {
  const s = await setup(t);
  const projectId = 'managed';
  s.cmd('home', 'project', { projectId, name: 'Managed' });
  const scope = { kind: 'project', id: projectId } as const;
  const dir = s.w.files.workspace(scope);
  assert.ok(dir.startsWith(s.root + '/projects/'));
  assert.equal(s.w.files.external(scope), false);
  assert.equal(s.w.files.writable(scope), true);
  const p = await s.inspect(projectId);
  assert.equal(p.external, false);
  await s.bridge(p, true);
  assert.ok(existsSync(join(dir, 'AGENTS.md')));
  await s.bridge(await s.inspect(projectId), false);
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(join(dir, 'AGENTS.override.md'), 'priority');
  const blocked = await s.inspect(projectId);
  assert.equal(blocked.bridge, 'conflict');
  await assert.rejects(s.bridge(blocked, true), /bridge_conflict/);
  assert.deepEqual(readdirSync(dir), ['AGENTS.override.md']);
});

type Browse = Extract<import('../src/repositories/index.ts').RepositoryResult, { kind: 'browse' }>;

test('project browser isolates device favorites, enforces shared boundaries and persists nested selections', async (t) => {
  const s = await setup(t);
  const iphone = (await s.pair('ios', true)).c;
  const guest = (await s.pair('ios')).c;
  const browse = (path?: string) => request<Browse>(iphone, '/repositories', { kind: 'browse', path });
  const child = join(s.repo, '子目录 with spaces');
  mkdirSync(child);
  mkdirSync(join(s.repo, '.private'));
  symlinkSync(s.root, join(s.repo, 'alias'));
  await assert.rejects(request(guest, '/repositories', { kind: 'browse' }), /device_admin_required/);
  const first = await browse();
  assert.equal(first.owner, false);
  assert.equal(first.folder?.path, s.base);
  assert.equal(first.folder?.parent, undefined);
  assert.equal(first.folder?.key, undefined);
  assert.deepEqual((await browse(s.repo)).folder?.items, ['子目录 with spaces']);
  const current = (await browse(child)).folder!;
  assert.equal(current.parent, s.repo);
  await request(iphone, '/repositories', { kind: 'favorite', path: child, enabled: true });
  assert.deepEqual((await browse()).favorites, [child]);
  assert.ok((await browse()).recent.includes(child));
  assert.deepEqual((await s.post<Browse>({ kind: 'browse' })).favorites, []);
  for (const path of [
    s.root,
    '/',
    s.base + '2',
    s.base + '/Lab/../Lab',
    join(s.repo, '.private'),
    join(s.repo, 'alias'),
  ])
    await assert.rejects(browse(path), /repository_directory_denied|repository_unavailable/);
  await assert.rejects(browse('Lab'), /repository_absolute_path/);
  const preview = await request<RepositoryPreview>(iphone, '/repositories', {
    kind: 'scan',
    key: current.key,
  });
  const a = await request<{ projectId: string }>(iphone, '/repositories', {
    kind: 'attach',
    token: preview.token,
    confirmed: true,
    name: 'Study',
    writable: false,
  });
  const scope = { kind: 'project' as const, id: a.projectId };
  assert.equal(new Repositories(s.w, s.root).resolve(scope)?.path, child);
  assert.equal(s.w.files.writable(scope), false);
  await assert.rejects(s.attach(await s.scan()), /repository_overlap/);
  delete process.env.BOTMELD_PROJECT_ROOTS;
  assert.throws(() => s.w.files.workspace(scope), /repository_unavailable/);
  assert.deepEqual((await browse()).favorites, []);
});

test('owner can browse outside roots and grant one exact project without sharing siblings', async (t) => {
  const s = await setup(t);
  delete process.env.BOTMELD_PROJECT_ROOTS;
  const iphone = (await s.pair('ios', true)).c;
  const owner = (path?: string) => s.post<Browse>({ kind: 'browse', path });
  assert.equal((await owner('/')).folder?.key, undefined);
  for (const path of ['/etc', '/proc', '/dev', '/root', s.root, join(s.base, '.ssh')])
    await assert.rejects(owner(path), /repository_directory_denied|repository_unavailable/);
  const folder = (await owner(s.repo)).folder!;
  assert.ok(folder.key);
  assert.equal(folder.share, 'add');
  await assert.rejects(
    request(iphone, '/repositories', { kind: 'scan', key: folder.key }),
    /repository_directory_denied/,
  );
  const preview = await s.post<RepositoryPreview>({ kind: 'scan', key: folder.key });
  const a = await s.attach(preview);
  assert.equal(new Repositories(s.w, s.root).resolve({ kind: 'project', id: a.projectId })?.path, s.repo);
  assert.equal((await request<Browse>(iphone, '/repositories', { kind: 'browse' })).folder, undefined);
  await assert.rejects(
    request(iphone, '/repositories', { kind: 'browse', path: s.base }),
    /repository_directory_denied/,
  );
});

test('shared roots require explicit owner confirmation and are rechecked at use and revocation', async (t) => {
  const s = await setup(t);
  delete process.env.BOTMELD_PROJECT_ROOTS;
  const iphone = (await s.pair('ios', true)).c;
  const post = <T>(arg: unknown) => request<T>(iphone, '/repositories', arg);
  const b = (await s.post<Browse>({ kind: 'browse', path: s.base })).folder!;
  const grant = { kind: 'shareRoot', path: s.base, key: b.key, enabled: true, confirmed: true };
  await assert.rejects(s.post({ ...grant, confirmed: false }), /repository_confirmation_required/);
  await s.post(grant);
  await assert.rejects(post(grant), /device_owner_required/);
  assert.deepEqual((await post<Browse>({ kind: 'browse' })).roots, [s.base]);
  const child = (await post<Browse>({ kind: 'browse', path: s.repo })).folder!;
  const p = await post<RepositoryPreview>({ kind: 'scan', key: child.key });
  await s.post({ ...grant, enabled: false });
  await assert.rejects(post({ kind: 'scan', key: child.key }), /repository_unavailable/);
  await assert.rejects(
    post({ kind: 'attach', token: p.token, confirmed: true, name: 'Study', writable: false }),
    /repository_unavailable/,
  );
  await s.post(grant);
  renameSync(s.base, s.base + '-moved');
  try {
    mkdirSync(s.base);
    assert.deepEqual((await post<Browse>({ kind: 'browse' })).roots, []);
    await assert.rejects(s.post(grant), /repository_changed/);
  } finally {
    rmSync(s.base, { recursive: true });
    renameSync(s.base + '-moved', s.base);
  }
});

test('server folder picker returns bounded pages and rejects stale paths after an owner is demoted', async (t) => {
  const s = await setup(t);
  delete process.env.BOTMELD_PROJECT_ROOTS;
  for (let i = 0; i < 251; i++) mkdirSync(join(s.base, 'set' + i));
  const first = (await s.post<Browse>({ kind: 'browse', path: s.base })).folder!;
  assert.equal(first.items.length, 250);
  assert.equal(first.next, 250);
  const second = (await s.post<Browse>({ kind: 'browse', path: s.base, offset: first.next })).folder!;
  assert.equal(new Set([...first.items, ...second.items]).size, 252);
  const { c, id } = await s.pair('windows', true);
  const browse = await request<Browse>(c, '/repositories', { kind: 'browse', path: s.repo });
  const preview = await request<RepositoryPreview>(c, '/repositories', { kind: 'scan', key: browse.folder!.key });
  const device = s.app.devices.device(id);
  await request(s.admin, '/devices', { kind: 'permission', deviceId: id, revision: device.permissionRevision, level: 'manager' });
  await assert.rejects(request(c, '/repositories', { kind: 'attach', token: preview.token,
    confirmed: true, writable: false, name: 'Study' }), /repository_unavailable/);
  assert.deepEqual((await request<Browse>(c, '/repositories', { kind: 'browse' })).recent, []);
});

async function managed(t: TestContext) {
  const s = await setup(t, true);
  process.env.BOTMELD_PROJECT_WRITE = '1';
  const projectId = 'existing';
  const { sessionId } = s.cmd('home', 'project', { projectId, name: 'Research' });
  const scope = s.l.actor(sessionId)!.scope;
  const locations = () =>
    s.post<ReturnType<ProjectDirectories['locations']>>({ kind: 'locations', projectId });
  const change = async (kind: string, data: Record<string, unknown> = {}) =>
    s.post({ kind, projectId, confirmed: true, revision: (await locations()).revision, ...data });
  const bind = async (role: string, name: string, writable = false) =>
    change('bind', { role, token: (await s.scan(name)).token, writable });
  const idle = async (sid = sessionId) =>
    until(() => !!s.l.state(sid)?.binding && !s.l.state(sid)!.active && !s.l.state(sid)!.queue.length);
  return { ...s, projectId, sessionId, scope, locations, change, bind, idle };
}

test('late primary binding releases all idle writers and preserves team, old files and logical chat', async (t) => {
  const s = await managed(t);
  const worker = s.cmd(s.sessionId, 'worker', { name: 'Analyst' }).sessionId;
  const old = s.w.files.workspace(s.scope);
  writeFileSync(join(old, 'keep.md'), 'managed');
  await s.chat(s.sessionId, 'first');
  await s.chat(worker, 'second');
  await s.idle();
  await s.idle(worker);
  const original = s.l.state(s.sessionId)!.binding!.nativeId;
  const state = s.l.state(s.sessionId)!;
  const sample = { nativeId: 'chat-old', accountKey: 'test', model: 'model' };
  state.chatBindings = { claude: sample, antigravity: { ...sample, nativeId: 'agy-old' } };
  await s.bind('main', 'Lab');
  assert.equal(s.w.files.workspace(s.scope), s.repo);
  for (const id of [s.sessionId, worker]) {
    assert.equal(s.l.state(id)!.binding, undefined);
    assert.equal(s.store.sessions().find((v) => v.id === id)!.binding, undefined);
    assert.equal(s.l.state(id)!.chatBindings, undefined);
  }
  assert.equal(
    s.l.db.prepare("SELECT count(*) n FROM managed_threads WHERE reason='workspace_changed'").get()?.n,
    4,
  );
  assert.equal(readFileSync(join(old, 'keep.md'), 'utf8'), 'managed');
  assert.equal(s.w.files.writable(s.scope), false);
  await s.chat(s.sessionId, 'continue');
  await s.idle();
  assert.notEqual(s.l.state(s.sessionId)!.binding!.nativeId, original);
  assert.equal(s.replies(s.sessionId).length, 2);
  const current = s.l.state(s.sessionId)!.binding!.nativeId;
  await s.change('permission', { writable: true });
  assert.equal(s.w.files.writable(s.scope), true);
  await s.chat(s.sessionId, 'continue again');
  await s.idle();
  assert.equal(s.l.state(s.sessionId)!.binding!.nativeId, current);
  assert.equal(s.app.harness!.effective(s.l.actor(s.sessionId)!).write, true);
  await s.change('permission', { writable: false });
  assert.equal(s.app.harness!.effective(s.l.actor(s.sessionId)!).write, false);
  mkdirSync(join(s.base, 'Next'));
  await s.bind('main', 'Next');
  assert.equal(s.w.files.workspace(s.scope), join(s.base, 'Next'));
  assert.equal(s.l.actor(worker)?.scope.id, s.projectId);
  assert.deepEqual(readdirSync(s.repo), []);
});

test('additional directories use scoped tools, live per-folder write controls and Worker inheritance without shell write', async (t) => {
  const s = await managed(t);
  await s.bind('main', 'Lab');
  const worker = s.cmd(s.sessionId, 'worker', { name: 'Analyst' }).sessionId;
  const name = 'Experiments';
  const path = join(s.base, name);
  mkdirSync(path);
  mkdirSync(join(s.base, 'Papers'));
  writeFileSync(join(path, 'note.md'), 'first');
  await s.bind('extra', name, true);
  await s.bind('extra', 'Papers');
  const { extras } = await s.locations();
  assert.equal(extras.length, 2);
  const { id } = extras[0]!;
  const run = (sid: string, args: Record<string, unknown>) => s.script(sid, 'directory_files', args);
  assert.match(await run(s.sessionId, {}), /Experiments/);
  assert.match(await run(worker, { path: id + '/note.md' }), /first/);
  assert.match(await s.script(worker, 'directory_inspect', { path: id, action: 'usage' }), /note.md/);
  assert.match(await run(worker, { path: id + '/worker.md', content: 'hello' }), /saved/);
  assert.equal(readFileSync(join(path, 'worker.md'), 'utf8'), 'hello');
  assert.match(await run(s.sessionId, { path: extras[1]!.id + '/deny.md', content: 'x' }), /denied/);
  assert.equal(s.app.harness!.effective(s.l.actor(worker)!).write, false);
  const file = '/project-files?projectId=' + s.projectId + '&folder=' + id + '&path=worker.md';
  assert.equal((await request<{ text: string }>(s.admin, file)).text, 'hello');
  const other = s.cmd('home', 'project', { projectId: 'other', name: 'Other' });
  await assert.rejects(request(s.admin, file.replace(s.projectId, 'other')), /restricted/);
  assert.throws(
    () => s.w.files.repositories.directories.extra(s.l.actor(other.sessionId)!.scope, id),
    /restricted/,
  );
  await s.change('extra', { action: 'read', id });
  assert.match(await run(worker, { path: id + '/denied.md', content: 'x' }), /denied/);
  await s.change('extra', { action: 'remove', id });
  assert.equal((await s.locations()).extras.length, 1);
  await assert.rejects(request(s.admin, file), /restricted/);
  assert.match(await run(worker, { path: id + '/worker.md' }), /restricted|denied/);
  assert.equal(readFileSync(join(path, 'worker.md'), 'utf8'), 'hello');
});

test('management checks, simultaneous edits, preview expiry, offline roots, bridge and busy state', async (t) => {
  const s = await managed(t);
  await s.bind('main', 'Lab', true);
  const projectId = s.projectId;
  const rev = (await s.locations()).revision;
  const permission = { kind: 'permission', projectId, revision: rev, confirmed: true, writable: false };
  await assert.rejects(
    request((await s.pair('ios')).c, '/repositories', permission),
    /device_admin_required/,
  );
  await assert.rejects(s.post({ ...permission, confirmed: false }), /confirmation_required/);
  const results = await Promise.allSettled([s.post(permission), s.post(permission)]);
  assert.equal(results.filter((v) => v.status === 'fulfilled').length, 1);
  await assert.rejects(s.post(permission), /repository_changed/);
  delete process.env.BOTMELD_PROJECT_WRITE;
  await assert.rejects(s.change('permission', { writable: true }), /read_only/);
  process.env.BOTMELD_PROJECT_WRITE = '1';
  await s.change('permission', { writable: true });
  await s.bridge(await s.inspect(projectId), true);
  mkdirSync(join(s.base, 'Other'));
  await assert.rejects(s.bind('main', 'Other'), /bridge_active/);
  await s.bridge(await s.inspect(projectId), false);
  await s.chat(s.sessionId, 'done');
  await s.idle();
  const state = s.l.state(s.sessionId)!;
  state.queue.push({ id: 'pending', text: 'pending' });
  await assert.rejects(s.bind('main', 'Other'), /project_busy/);
  await assert.rejects(s.change('remove'), /project_busy/);
  await assert.rejects(s.change('permission', { writable: false }), /project_busy/);
  state.queue.pop();
  await s.bind('extra', 'Other');
  await assert.rejects(s.bind('extra', 'Other'), /repository_conflict/);
  const old = (await s.locations()).extras[0]!;
  renameSync(old.path, old.path + '-moved');
  mkdirSync(old.path);
  assert.equal((await s.locations()).extras[0]!.available, false);
  await assert.rejects(s.change('extra', { id: old.id, action: 'write' }), /repository_changed/);
  assert.throws(() => s.w.files.repositories.directories.extra(s.scope, old.id), /repository_changed/);
});

test('remove and restore through paired clients without deleting files or changing member identities', async (t) => {
  const s = await managed(t);
  await s.bind('main', 'Lab');
  writeFileSync(join(s.repo, 'keep.txt'), 'keep');
  await s.chat(s.sessionId, 'hello');
  await s.idle();
  await s.change('remove');
  const phone = (await s.pair('ios', true)).c;
  const removed = await request<ReturnType<ProjectDirectories['removed']>>(phone, '/repositories', {
    kind: 'removed',
  });
  const item = removed.items[0]!;
  assert.equal(item.projectId, s.projectId);
  assert.equal(s.state(s.sessionId), undefined);
  await assert.rejects(s.chat(s.sessionId, 'late'), /project_not_found/);
  await assert.rejects(s.scan(), /repository_removed/);
  const restore = { kind: 'restore', projectId: item.projectId, confirmed: true, revision: item.revision };
  await request(phone, '/repositories', restore);
  await assert.rejects(request(phone, '/repositories', restore), /repository_changed/);
  assert.equal(s.w.files.workspace(s.scope), s.repo);
  assert.equal(s.replies(s.sessionId).length, 1);
  assert.equal(readFileSync(join(s.repo, 'keep.txt'), 'utf8'), 'keep');
  await s.chat(s.sessionId, 'back');
  await s.idle();
  assert.equal(s.replies(s.sessionId).length, 2);
});

test('only a project-specific confirmation can rebind a moved checkout and stale bridge tickets fail', async (t) => {
  const s = await managed(t);
  s.start();
  await s.bind('main', 'Lab', true);
  const initial = await s.inspect(s.projectId);
  renameSync(s.repo, join(s.base, 'Moved'));
  assert.equal((await s.locations()).main.available, false);
  const key = (await s.list()).items.find((i) => i.name === 'Moved')!.key;
  const p = await s.post<RepositoryPreview>({ kind: 'scan', key, replace: s.projectId });
  await assert.rejects(s.attach(p), /repository_changed/);
  await s.change('bind', { role: 'main', token: p.token, writable: true });
  assert.equal(s.w.files.workspace(s.scope), join(s.base, 'Moved'));
  await assert.rejects(s.bridge(initial, true), /repository_unavailable|repository_changed/);
  assert.equal(existsSync(join(s.base, 'Moved', 'AGENTS.md')), false);
});
