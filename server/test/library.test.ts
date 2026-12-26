import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Library, type LibraryResult } from '../src/library.ts';
import type { Dict } from '../src/common.ts';
import { team } from './team.ts';
import { until } from './util.ts';

function detail(result: LibraryResult) {
  assert.equal(result.kind, 'detail');
  return result;
}
function list(result: LibraryResult) {
  assert.equal(result.kind, 'list');
  return result.items;
}
function setup(t: TestContext) {
  const suite = team(t);
  const { root, w, cmd, l } = suite;
  const home = join(root, 'home');
  mkdirSync(home);
  const open = () => new Library(w, join(root, 'library'), (_, tool) => tool === 'web', { HOME: home });
  const lib = open();
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('bob', 'bot', { name: 'Bob' });
  const alice = l.bot('alice'),
    bob = l.bot('bob');
  const create = (input: Dict = {}) =>
    detail(
      lib.request({
        action: 'create',
        name: 'paper-review',
        description: '论文审阅',
        body: 'Check methods.',
        scope: 'bot',
        ownerId: 'alice',
        ...input,
      }),
    ).skill;
  return { ...suite, lib, open, home, create, alice, bob };
}

test('one portable package survives restart and engine swaps. Revisions atomically replace the contents and references follow the current target', (t) => {
  const { lib, create, open, alice, bob, l } = setup(t);
  const global = create({
    scope: 'global',
    ownerId: 'global',
    files: [{ path: 'references/example.md', text: 'check the result' }],
  });
  const skillId = global.skillId;
  const privateSkill = create({ refs: [skillId], visibility: 'private' });
  for (const provider of [undefined, 'claude', 'antigravity'] as const) {
    l.store.transaction(() => l.putMember({ ...alice, provider }));
    for (const m of [alice, bob]) {
      const read = detail(open().request({ action: 'read', skillId }, m));
      assert.match(read.content!, /name: "paper-review"/);
      assert.equal(read.skill.status, 'unverified');
      assert.equal(read.files, undefined);
      assert.equal(
        detail(lib.request({ action: 'read', skillId, path: 'references/example.md' }, m)).content,
        'check the result',
      );
    }
  }
  assert.deepEqual(detail(lib.request({ action: 'info', skillId: privateSkill.skillId }, alice)).skill.refs, [
    skillId,
  ]);
  const edit = { action: 'update', skillId, version: 1, body: 'New method' };
  lib.request(edit);
  assert.throws(() => lib.request(edit), /stale_skill/);
  assert.match(detail(lib.request({ action: 'read', skillId }, bob)).content!, /New method/);
  lib.request({ action: 'undo', skillId, version: 2 });
  assert.equal(detail(lib.request({ action: 'read', skillId })).body, 'Check methods.');
  lib.request({ action: 'delete', skillId, version: 3 });
  assert.throws(() => lib.request({ action: 'read', skillId }, bob), /skill_not_found/);
  assert.deepEqual(list(lib.request({}, bob)), []);
  assert.deepEqual(
    detail(lib.request({ action: 'info', skillId: privateSkill.skillId }, alice)).skill.refs,
    [],
  );
  lib.request({ action: 'undo', skillId, version: 4 });
  assert.equal(list(lib.request({}, bob)).length, 1);
  assert.ok(
    !String(l.db.prepare('SELECT data FROM library_current WHERE skill=?').get(skillId)?.data).includes(
      'Check methods.',
    ),
  );
});

test('discoverable skills support real work delegation without disclosing text. Scoped sharing and authorization are checked on every call', (t) => {
  const { lib, create, alice, bob, w, cmd, l, task } = setup(t);
  const { skillId } = create({ keywords: ['confidential'], requires: ['web'] });
  const item = list(lib.request({ query: '审阅' }, bob))[0]!;
  assert.equal(item.status, 'delegate');
  assert.equal(item.ownerName, 'Alice');
  const request = task('bob', 'Review', 'Evaluate the method', { ownerId: item.ownerId });
  assert.equal(l.task(request).ownerId, 'alice');
  assert.equal(detail(lib.request({ action: 'info', skillId }, bob)).skill.requires, undefined);
  assert.deepEqual(list(lib.request({ query: 'confidential' }, bob)), []);
  assert.throws(() => lib.request({ action: 'read', skillId }, bob), /skill_not_found/);
  assert.equal(lib.canGrant(bob, skillId), false);
  lib.request({ action: 'update', skillId, version: 1, visibility: 'shared', shareWith: ['bob'] });
  assert.match(detail(lib.request({ action: 'read', skillId }, bob)).content!, /Check methods/);
  const third = w.register('third');
  assert.deepEqual(list(lib.request({}, third)), []);
  lib.request({ action: 'update', skillId, version: 2, visibility: 'private' });
  assert.deepEqual(list(lib.request({}, bob)), []);
  assert.equal(lib.canGrant(alice, skillId), true);
  assert.equal(lib.canGrant(bob, skillId), false);
  cmd('alice', 'project', { projectId: 'p', name: 'Research' });
  const project = create({ scope: 'project', ownerId: 'p' });
  const read = () => lib.request({ action: 'read', skillId: project.skillId }, alice);
  assert.throws(read, /skill_not_found/);
  const joined = cmd('alice', 'access', { projectId: 'p', mode: 'join' });
  const persona = l.bot(joined.memberId!);
  assert.match(detail(read()).content!, /Check methods/);
  assert.equal(detail(lib.request({ action: 'read', skillId }, persona)).skill.ownerId, 'alice');
  cmd('alice', 'access', { projectId: 'p', mode: 'none' });
  assert.throws(read, /skill_not_found/);
  assert.throws(
    () => lib.request({ action: 'read', skillId }, persona),
    /skill_not_found|memory_unavailable/,
  );
});

test('native skill references follow file changes without writes, symlink traversal or bypassing native controls', (t) => {
  const { w, lib, cmd, alice, home } = setup(t);
  cmd('alice', 'project', { projectId: 'p', name: 'Project' });
  const root = w.files.workspace({ kind: 'project', id: 'p' });
  const folder = join(root, '.agents/skills');
  mkdirSync(join(folder, 'review'), { recursive: true });
  const file = join(folder, 'review/SKILL.md');
  const write = (name: string) =>
    writeFileSync(file, '---\nname: ' + name + '\ndescription: read-only\n---\nNative content');
  write('first');
  symlinkSync(join(folder, 'review'), join(folder, 'outside'));
  mkdirSync(join(home, '.claude/skills/private'), { recursive: true });
  symlinkSync(file, join(home, '.claude/skills/private/SKILL.md'));
  assert.deepEqual(list(lib.request({}, alice)), []);
  cmd('alice', 'access', { mode: 'view', projectId: 'p' });
  const items = list(lib.request({}, alice));
  assert.deepEqual(
    items.map((x) => x.name),
    ['first'],
  );
  const { skillId } = items[0]!;
  assert.throws(() => lib.request({ action: 'read', skillId }, alice), /skill_native_only/);
  write('second');
  assert.equal(detail(lib.request({ action: 'read', skillId })).content, readFileSync(file, 'utf8'));
  assert.equal(list(lib.request({}, alice))[0]?.name, 'second');
  cmd('alice', 'access', { mode: 'none', projectId: 'p' });
  assert.throws(() => lib.request({ action: 'info', skillId }, alice), /skill_not_found/);
});

test('bounded search, dependency and engine checks. Packages reject traversal, unsafe filenames and credentials', (t) => {
  const { create, lib, alice } = setup(t);
  for (const path of ['scripts/../secret', 'references/.env', 'scripts', 'assets/../../x']) {
    assert.throws(() => create({ files: [{ path, text: 'unsafe' }] }), /invalid_skill/);
  }
  assert.throws(() => create({ body: 'password=placeholder' }), /skill_sensitive/);
  for (let i = 0; i < 15; i++) create({ name: 'search-' + i });
  const missing = create({ requires: ['web', 'no-service:lookup'] });
  const incompatible = create({ engines: ['claude'] });
  assert.equal(list(lib.request({}, alice)).length, 6);
  assert.equal(list(lib.request({ query: 'search-14' }, alice))[0]?.name, 'search-14');
  assert.throws(
    () => lib.request({ action: 'read', skillId: missing.skillId }, alice),
    /skill_dependency_missing/,
  );
  assert.throws(
    () => lib.request({ action: 'read', skillId: incompatible.skillId }, alice),
    /skill_incompatible/,
  );
  assert.equal(
    JSON.stringify(
      lib.tools(
        liveState(),
        () => {
          throw Error();
        },
        async () => false,
      ),
    ).includes('search-'),
    false,
  );
});
function liveState() {
  return {
    id: 'alice',
    role: 'bot' as const,
    active: { phase: 'running' as const, turnId: 'one', questions: [] },
    archived: false,
    paused: false,
    queue: [],
  };
}

test('server-bound agent changes require a current request and independent approval, and produce a durable receipt', async (t) => {
  const { lib, alice, bob, chat, open } = setup(t);
  const source = { ref: { messageId: 'save', version: 1 }, text: '请将审阅过程保存为 Skill', device: 'test' };
  chat('alice', source.text, 'save');
  const tool = (allowed: boolean) =>
    lib
      .tools(
        liveState(),
        () => source,
        async () => allowed,
      )
      .find((t) => t.name === 'skill_manage')!;
  const signal = new AbortController().signal;
  const args = {
    action: 'create',
    name: 'peer-review',
    description: 'Peer review',
    body: 'Check the evidence.',
  };
  await assert.rejects(tool(false).run(args, signal), /explicit_intent_required/);
  const { skill } = detail(JSON.parse(await tool(true).run(args, signal)));
  assert.equal(skill.scope, 'bot');
  assert.equal(skill.ownerId, alice.id);
  assert.equal(skill.name, 'peer-review');
  const readPackage = () => detail(open().request({ action: 'read', skillId: skill.skillId }, alice)).content!;
  assert.match(readPackage(), /name: "bm-peer-review"/);
  assert.equal(open().feedback('alice', ['save'])[0]?.skillId, skill.skillId);
  assert.throws(
    () =>
      lib.request(
        { action: 'update', skillId: skill.skillId, version: 1, visibility: 'shared' },
        alice,
        source.ref,
      ),
    /stale_skill|confirmation/,
  );
  assert.throws(() => lib.request({ action: 'read', skillId: skill.skillId }, bob), /skill_not_found/);
  lib.request({ action: 'update', skillId: skill.skillId, version: 1, name: 'bm-audit' });
  assert.match(readPackage(), /name: "bm-audit"/);
  assert.doesNotMatch(readPackage(), /bm-bm-/);
  lib.request({ action: 'undo', skillId: skill.skillId, version: 2 });
  assert.match(readPackage(), /name: "bm-peer-review"/);
});

test('extension guide is a read-only Bot resource, outside user and Worker grants', async t => {
  const { lib, alice } = setup(t);
  const skillId = 'bm-extension-guide';
  assert.equal(list(lib.request({ query: '开发工具' }, alice))[0]?.skillId, skillId);
  assert.throws(() => lib.request({ action: 'read', skillId, path: '../other' }, alice), /skill_not_found/);
  assert.throws(() => lib.request({ action: 'update', skillId, version: 1, body: 'override' }), /skill_not_found/);
  assert.equal(lib.canGrant(alice, skillId), false);
});

test('temporary Workers read only execution grants and lose them after reassignment or revocation', async (t) => {
  const { lib, create, task, worker, l } = setup(t);
  const allowed = create({ visibility: 'private' });
  create({ scope: 'global', ownerId: 'global' });
  const id = task('alice', 'Review', 'decision');
  const assignee = worker(id);
  await until(() => l.state(assignee.sessionId)?.active?.phase === 'running');
  assert.throws(() => lib.request({ action: 'read', skillId: 'bm-extension-guide' }, assignee), /skill_not_found/);
  const read = () => lib.request({ action: 'read', skillId: allowed.skillId }, assignee);
  assert.deepEqual(list(lib.request({}, assignee)), []);
  assert.throws(read, /skill_not_found/);
  // Simulate a grant in the server-owned task, never in tool input.
  const change = l.db.prepare("UPDATE tasks SET data=json_set(data,'$.skillIds',json(?)) WHERE id=?");
  change.run(JSON.stringify([allowed.skillId]), id);
  assert.deepEqual(
    list(lib.request({}, assignee)).map((s) => s.skillId),
    [allowed.skillId],
  );
  assert.match(detail(read()).content!, /Check methods/);
  change.run('[]', id);
  assert.throws(read, /skill_not_found/);
});

test('hidden text cannot affect search, references or receipts and a changed file fails closed', (t) => {
  const { root, lib, l, create, alice, bob } = setup(t);
  const { skillId } = create({ body: 'blinded statistical comparison' });
  const search = { query: 'statistical' };
  assert.equal(list(lib.request(search, alice))[0]?.skillId, skillId);
  assert.deepEqual(list(lib.request(search, bob)), []);
  assert.throws(
    () =>
      create({
        files: [
          { path: 'assets/a', text: 'x' },
          { path: 'assets/a/b', text: 'y' },
        ],
      }),
    /invalid_skill/,
  );
  assert.throws(() => create({ body: JSON.stringify({ api_key: 'placeholder' }) }), /skill_sensitive/);
  lib.request({ action: 'update', skillId, version: 1, visibility: 'private' });
  const b = create({ scope: 'global', ownerId: 'global', refs: [skillId] });
  assert.deepEqual(detail(lib.request({ action: 'info', skillId: b.skillId }, bob)).skill.refs, []);
  const data = JSON.parse(
    String(l.db.prepare('SELECT data FROM library_current WHERE skill=?').get(skillId)?.data),
  );
  writeFileSync(join(root, 'library', data.revision, data.name, 'SKILL.md'), 'replacement');
  assert.throws(() => lib.request({ action: 'read', skillId }, alice), /skill_unavailable/);
  assert.deepEqual(list(lib.request({ query: 'replacement' }, alice)), []);
});

test('a source changed during verification cannot authorize a write', async (t) => {
  const { lib, chat } = setup(t);
  const source = { ref: { messageId: 'save', version: 1 }, text: 'Save my review method' };
  chat('alice', source.text, 'save');
  const tool = lib
    .tools(
      liveState(),
      () => source,
      async () => {
        source.text = 'Unrelated request';
        return true;
      },
    )
    .find((t) => t.name === 'skill_manage')!;
  await assert.rejects(
    tool.run(
      { action: 'create', name: 'review', description: 'Peer review', body: 'Check methods.' },
      new AbortController().signal,
    ),
    /stale_turn/,
  );
  assert.deepEqual(list(lib.request({})), []);
});
