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
  const privateSkill = create({ name: 'private-review', refs: [skillId], visibility: 'private' });
  for (const provider of [undefined, 'claude', 'antigravity'] as const) {
    l.store.transaction(() => l.putMember({ ...alice, provider }));
    for (const m of [alice, bob]) {
      const read = detail(open().request({ action: 'read', skillId }, m));
      assert.match(read.content!, /name: "bm-paper-review"/);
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
  const project = create({ name: 'project-review', scope: 'project', ownerId: 'p' });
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
  const incompatible = create({ name: 'claude-review', engines: ['claude'] });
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

test('personal methods bind to current input without extra review and produce a durable receipt', async (t) => {
  const { lib, alice, bob, chat, open } = setup(t);
  const source = { ref: { messageId: 'save', version: 1 }, text: '把刚才这个整理流程做成以后能复用的方法', device: 'test' };
  chat('alice', source.text, 'save');
  const tool = () =>
    lib
      .tools(
        liveState(),
        () => source.ref,
      )
      .find((t) => t.name === 'skill_manage')!;
  const signal = new AbortController().signal;
  const args = {
    action: 'create',
    name: 'peer-review',
    description: 'Peer review',
    body: 'Check the evidence.',
  };
  const { skill } = detail(JSON.parse(await tool().run(args, signal)));
  assert.equal(skill.scope, 'bot');
  assert.equal(skill.ownerId, alice.id);
  assert.equal(skill.name, 'peer-review');
  const readPackage = () =>
    detail(open().request({ action: 'read', skillId: skill.skillId }, alice)).content!;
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

test('extension guide is a read-only Bot resource, outside user and Worker grants', async (t) => {
  const { lib, alice } = setup(t);
  const skillId = 'bm-extension-guide';
  assert.equal(list(lib.request({ query: '开发工具' }, alice))[0]?.skillId, skillId);
  assert.throws(() => lib.request({ action: 'read', skillId, path: '../other' }, alice), /skill_not_found/);
  assert.throws(
    () => lib.request({ action: 'update', skillId, version: 1, body: 'override' }),
    /stale_skill/,
  );
  const original = detail(lib.request({action:'read', skillId}));
  const copy = detail(lib.request({action:'update', skillId, version:original.skill.version,body:'Custom.'}));
  assert.notEqual(copy.skill.skillId, skillId);
  assert.equal(copy.skill.origin, 'admin');
  assert.equal(detail(lib.request({action:'read', skillId})).body, original.body);
  assert.equal(lib.canGrant(alice, skillId), false);
});

test('temporary Workers read only execution grants and lose them after reassignment or revocation', async (t) => {
  const { lib, create, task, worker, l } = setup(t);
  const allowed = create({ visibility: 'private' });
  create({ name: 'second-review', scope: 'global', ownerId: 'global' });
  const id = task('alice', 'Review', 'decision');
  const assignee = worker(id);
  await until(() => l.state(assignee.sessionId)?.active?.phase === 'running');
  assert.throws(
    () => lib.request({ action: 'read', skillId: 'bm-extension-guide' }, assignee),
    /skill_not_found/,
  );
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
  const b = create({ name: 'second-review', scope: 'global', ownerId: 'global', refs: [skillId] });
  assert.deepEqual(detail(lib.request({ action: 'info', skillId: b.skillId }, bob)).skill.refs, []);
  const data = JSON.parse(
    String(l.db.prepare('SELECT data FROM library_current WHERE skill=?').get(skillId)?.data),
  );
  writeFileSync(join(root, 'library', data.revision, data.packageName, 'SKILL.md'), 'replacement');
  assert.throws(() => lib.request({ action: 'read', skillId }, alice), /skill_unavailable/);
  assert.deepEqual(list(lib.request({ query: 'replacement' }, alice)), []);
});

test('a source changed during publication cannot authorize a write', async (t) => {
  const { lib, chat } = setup(t);
  const source = { ref: { messageId: 'save', version: 1 }, text: 'Save my review method' };
  chat('alice', source.text, 'save');
  const tool = lib
    .tools(
      liveState(),
      () => ({...source.ref,version:source.ref.version++}),
    )
    .find((t) => t.name === 'skill_manage')!;
  await assert.rejects(
    tool.run(
      { action: 'create', scope:'global', name: 'review', description: 'Peer review', body: 'Check methods.' },
      new AbortController().signal,
    ),
    /stale_turn/,
  );
  assert.deepEqual(list(lib.request({})), []);
});

test('author-selected audience narrows the normal Skill scope and can be revoked', async (t) => {
  const { lib, alice, bob, chat } = setup(t);
  const change = async (id: string, args: Dict) => {
    const text = 'Please update the shared Skill';
    await chat('alice', text, id);
    const tool = lib
      .tools(
        liveState(),
        () => ({ messageId: id, version: 1 }),
      )
      .find((t) => t.name === 'skill_manage')!;
    return detail(JSON.parse(await tool.run(args, new AbortController().signal))).skill;
  };
  const { skillId } = await change('create1', {
    action: 'create',
    scope: 'global',
    audience: { mode: 'self' },
    name: 'demo',
    description: 'Sample',
    body: 'Read this.',
  });
  const read = (m: typeof alice) => detail(lib.request({ action: 'read', skillId }, m)).content;
  assert.match(read(alice)!, /Read this/);
  assert.throws(() => read(bob), /skill_not_found/);
  await change('share1', {
    action: 'update',
    skillId,
    version: 1,
    audience: { mode: 'selected', bots: ['bob'] },
  });
  assert.match(read(bob)!, /Read this/);
  await change('revoke1', { action: 'update', skillId, version: 2, audience: { mode: 'self' } });
  assert.throws(() => read(bob), /skill_not_found/);
});

test('validation reserves no name, technical names are unique and the author is historical', async (t) => {
  const { lib, l, alice, bob, chat, create } = setup(t);
  const args = {
    name: 'review',
    group: 'paper',
    description: 'Review',
    body: 'First version',
    scope: 'global',
    audience: { mode: 'peers' },
  };
  const invoke = async (id: string, args: Dict) => {
    const text = 'Please update the method';
    if (args.action !== 'validate') await chat('alice', text, id);
    const command = lib
      .tools(
        liveState(),
        () => ({ messageId: id, version: 1 }),
      )
      .find((t) => t.name === 'skill_manage')!;
    return JSON.parse(await command.run(args, new AbortController().signal));
  };
  assert.equal((await invoke('validate', { ...args, action: 'validate' })).packageName, 'bm-paper-review');
  assert.equal(list(lib.request({})).length, 0);
  const { skillId } = detail(await invoke('create1', { ...args, action: 'create' })).skill;
  const info = () => detail(lib.request({ action: 'info', skillId })).skill;
  assert.equal(info().author?.name, 'Alice');
  assert.equal(info().author?.at, info().createdAt);
  assert.throws(() => create({ name: 'bm-paper-review' }), /extension_duplicate/);
  const change = { action: 'update', skillId, version: 1, body: 'Next version' };
  await invoke('update1', change);
  await assert.rejects(invoke('update2', change), /stale_skill/);
  assert.equal(info().version, 2);
  assert.equal(info().author?.name, 'Alice');
  l.store.transaction(() => l.putMember({ ...alice, archived: true }));
  assert.match(detail(lib.request({ action: 'read', skillId }, bob)).content!, /Next version/);
  lib.request({ action: 'update', skillId, version: 2, maintainer: 'bob' });
  assert.equal(info().maintainer, 'bob');
  assert.equal(info().author?.name, 'Alice');
  assert.equal(info().editedBy?.origin, 'admin');
});

test('shared Bot skills keep their recipients after retirement, without exposing private or delegate-only skills', (t) => {
  const { lib, l, w, alice, bob, create } = setup(t);
  const third = w.register('third');
  const shared = create({ name: 'shared-review', visibility: 'shared', shareWith: ['bob'] });
  create({ name: 'private-review', visibility: 'private' });
  create({ name: 'delegate-review' });
  l.store.transaction(() => l.putMember({ ...alice, archived: true }));
  assert.deepEqual(
    list(lib.request({}, bob)).map((s) => s.skillId),
    [shared.skillId],
  );
  assert.deepEqual(list(lib.request({}, third)), []);
  assert.match(
    detail(lib.request({ action: 'read', skillId: shared.skillId }, bob)).content!,
    /Check methods/,
  );
  lib.request({ action: 'update', skillId: shared.skillId, version: 1, maintainer: 'bob' });
  assert.equal(detail(lib.request({ action: 'info', skillId: shared.skillId })).skill.maintainer, 'bob');
});

test('built-in method upgrades and rollback cannot replace a user method or start a service',async t=>{
  const {execFileSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const {method,distribution,readDistribution,methodFile}=await import('../src/methods.ts');
  const {lib,alice,root,create}=setup(t);
  const id=create({name:'special-review'}).skillId;
  const old=detail(lib.request({action:'read',skillId:id},alice)).content;
  const folder=join(root,'skills');mkdirSync(folder,{recursive:true});
  const file=join(root,'example.md');
  const cli=fileURLToPath(new URL('../scripts/methods.ts',import.meta.url));
  const run=(op:string)=>execFileSync(process.execPath,[cli,op,root,...(op==='undo'?[]:[file])],{stdio:'pipe'});
  const read=()=>distribution(readDistribution(join(folder,methodFile)));
  const text='---\nname: bm-special-review\ndescription: Review figures\nversion: 1\n---\nCompare both figures.';
  writeFileSync(file,text);
  run('check');
  assert.equal(read().size,distribution([]).size);
  run('install');
  assert.equal(read().get('bm-special-review')?.version,1);
  assert.throws(()=>run('install'));
  writeFileSync(file,text.replace('version: 1','version: 2'));
  run('install');
  assert.equal(read().get('bm-special-review')?.version,2);
  assert.throws(()=>method(text.replace('bm-special-review','../x')));
  assert.throws(()=>distribution([text,text]));
  writeFileSync(file,'damaged');
  assert.throws(()=>run('install'));
  assert.equal(read().get('bm-special-review')?.version,2);
  run('undo');
  assert.equal(read().get('bm-special-review')?.version,1);
  assert.equal(detail(lib.request({action:'read',skillId:id},alice)).content,old);
});

test('independent updates reindex on a running server and keep the last valid edition on corruption',async t=>{
  const {lib,alice,root}=setup(t);
  const path=join(root,'library','builtin-methods.json');
  const file=detail(lib.request({action:'read',skillId:'bm-team'},alice)).content!;
  const current=()=>detail(lib.request({action:'read',skillId:'bm-team'},alice)).skill.version;
  const stop=lib.watchMethods();t.after(stop);
  writeFileSync(path,JSON.stringify([file.replace('version: 1','version: 2')]));
  await until(()=>current()===2,5500);
  writeFileSync(path,'{}');
  await new Promise(resolve=>setTimeout(resolve,2150));
  assert.equal(current(),2);
  writeFileSync(path,'[]');
  await until(()=>current()===1,5500);
});
