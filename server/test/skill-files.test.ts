import { Library } from '../src/library.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Dict } from '../src/common.ts';
import { team } from './team.ts';

function setup(t: TestContext) {
  const { l, w, chat, cmd, root } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('bob', 'bot', { name: 'Bob' });
  cmd('bob', 'project', { projectId: 'lab', name: 'Lab' });
  const joined = cmd('bob', 'access', { mode: 'join', projectId: 'lab' });
  const peer = l.bot(joined.memberId!);
  const lib = (w.library = new Library(w, join(root, 'library'), () => true));
  const tools = (id: string, messageId: string) => {
    const state = {
      id,
      role: 'bot' as const,
      active: { phase: 'running' as const, turnId: 'turn', questions: [] },
      paused: false,
      archived: false,
      queue: [],
    };
    const catalog = lib.tools(state, () => ({ messageId, version: 1 }));
    return {
      state,
      run: async (name: string, args: Dict) =>
        JSON.parse(await catalog.find((t) => t.name === name)!.run(args, new AbortController().signal)),
    };
  };
  const owner = tools('alice', 'request'),
    other = tools(peer.sessionId, 'project');
  const manage = (args: Dict) => owner.run('skill_manage', args);
  return { l, w, chat, cmd, lib, manage, owner, peer, other };
}

const markdown = (name: string) =>
  '---\nname: ' +
  name +
  '\ndescription: >-\n  Compare values\n  before reporting.\ncompatibility: Python 3\nmetadata:\n  author: Test\n---\nRead subskills/analysis/SKILL.md and run scripts/validate.py from the package root.';
const files = [
  { path: 'SKILL.md', text: markdown('lab-check') },
  {
    path: 'scripts/validate.py',
    text: "from pathlib import Path\nprint(int(Path('assets/expected.txt').read_text()) + 1)\n",
  },
  { path: 'scripts/check.js', text: 'console.log(42)' },
  { path: 'scripts/check.sh', text: 'echo 42' },
  { path: 'references/example.md', text: 'Output should equal 42.' },
  { path: 'assets/expected.txt', text: '41' },
  { path: 'subskills/analysis/SKILL.md', text: markdown('analysis') },
  ...Array.from({ length: 12 }, (_, i) => ({
    path: 'references/test-' + i + '.md',
    text: 'Synthetic fixture.',
  })),
];

test('A2/A3 a global package is discovered in an existing project and executed only by the caller; updates, stale requests, undo and deactivation preserve versions', async (t) => {
  const { chat, manage, lib, owner, other, peer, l } = setup(t);
  await chat('alice', '把刚才的实验核对流程做成全局 Skill', 'request');
  const list = async () => (await other.run('skills_list', { query: 'lab-check' })).items;
  assert.deepEqual(await list(), []);
  const input = { scope: 'global', files };
  assert.ok((await manage({ action: 'validate', ...input })).valid);
  assert.deepEqual(await list(), []);
  assert.equal(l.db.prepare('SELECT count(*) n FROM library_history').get()?.n, 0);
  const { skillId, version } = (await manage({ action: 'create', ...input })).skill;
  assert.equal((await manage({ action: 'create', ...input })).skill.skillId, skillId);
  assert.equal((await list())[0].skillId, skillId);
  assert.equal((await other.run('skill_info', { skillId })).skill.paths.length, files.length - 1);
  assert.equal(
    (await other.run('skills_list', { query: 'analysis', source: 'managed' })).items.filter(
      (m: Dict) => m.name === 'analysis',
    ).length,
    0,
  );
  const read = (path: string) => other.run('skill_read', { skillId, path });
  for (const provider of [undefined, 'claude', 'antigravity'] as const) {
    l.store.transaction(() => l.putMember({ ...peer, provider }));
    assert.match((await read('subskills/analysis/SKILL.md')).content, /name: analysis/);
    assert.match((await read('SKILL.md')).content, /compatibility: "Python 3"/);
  }
  const stage = async (v: number) => (await other.run('skill_materialize', { skillId, version: v })).path;
  const path = await stage(version);
  assert.equal(await stage(version), path);
  assert.ok(lib.copies.permits(peer.sessionId, 'turn', join(path, 'scripts/validate.py')));
  assert.ok(!lib.copies.permits('alice', 'turn', join(path, 'scripts/validate.py')));
  assert.ok(!lib.copies.permits(peer.sessionId, 'turn', join(path, 'misc.txt')));
  const run = (cwd: string) =>
    execFileSync('python3', ['-B', 'scripts/validate.py'], { cwd, encoding: 'utf8' }).trim();
  assert.equal(run(path), '42');
  assert.equal(
    execFileSync(process.execPath, ['scripts/check.js'], { cwd: path, encoding: 'utf8' }).trim(),
    '42',
  );
  assert.equal(execFileSync('sh', ['scripts/check.sh'], { cwd: path, encoding: 'utf8' }).trim(), '42');
  const update = {
    action: 'update',
    skillId,
    version,
    upsertFiles: [{ path: 'assets/expected.txt', text: '43' }],
    removeFiles: ['references/test-5.md'],
  };
  assert.equal((await manage(update)).skill.version, 2);
  assert.equal((await manage(update)).skill.version, 2);
  await assert.rejects(manage({ ...update, body: 'Stale competing edit.' }), /stale_skill/);
  await assert.rejects(stage(version), /stale_skill/);
  await assert.rejects(read('references/test-5.md'), /skill_not_found/);
  const current = await stage(2);
  assert.notEqual(path, current);
  assert.equal(run(path), '42');
  assert.equal(run(current), '44');
  assert.equal((await manage({ action: 'undo', skillId, version: 2 })).skill.version, 3);
  assert.equal((await read('assets/expected.txt')).content, '41');
  assert.equal(
    (await manage({ action: 'update', skillId, version: 3, enabled: false })).skill.status,
    'disabled',
  );
  await assert.rejects(read('SKILL.md'), /skill_not_found/);
  assert.ok(!existsSync(path) && !existsSync(current));
  assert.equal((await manage({ action: 'update', skillId, version: 4, enabled: true })).skill.version, 5);
  assert.equal(lib.feedback('alice', ['request']).length, 5);
  const active = await stage(5);
  other.state.paused = true;
  await chat('alice', 'done', 'done');
  assert.ok(!existsSync(active));
  assert.equal((await owner.run('skill_info', { skillId })).skill.version, 5);
});

test('A10 project imports a standard directory without following links, granting access, or starting its script', async (t) => {
  const { w, peer, other, chat, owner, lib } = setup(t);
  const dir = w.files.workspace(peer.scope),
    root = join(dir, 'lab-check');
  for (const f of files) {
    const path = join(root, f.path);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, f.text);
  }
  writeFileSync(join(root, 'scripts/run.sh'), 'touch marker');
  await chat(peer.sessionId, '把实验核对流程装到本项目', 'project');
  const input = { scope: 'project', directory: 'lab-check' };
  const command = (extra: Dict) => other.run('skill_manage', { ...input, action: 'create', ...extra });
  await assert.rejects(command({ directory: '../lab-check' }), /invalid_skill/);
  assert.ok((await command({ action: 'validate' })).valid);
  const { skill } = await command({});
  assert.equal(skill.scope, 'project');
  assert.equal(skill.ownerId, 'lab');
  assert.ok(!existsSync(join(root, 'marker')) && !existsSync(join(dir, 'marker')));
  await assert.rejects(owner.run('skill_read', { skillId: skill.skillId }), /skill_not_found/);
  await assert.rejects(owner.run('skill_materialize', { skillId: skill.skillId }), /skill_not_found/);
  const item = Array.from(lib.portable())[0]!;
  assert.equal(item.data.files.length, files.length);
  assert.equal(item.data.extra?.compatibility, 'Python 3');
  symlinkSync(join(root, 'SKILL.md'), join(root, 'references/no.md'));
  await assert.rejects(command({ action: 'validate' }), /invalid_skill/);
  assert.match(readFileSync(join(root, 'SKILL.md'), 'utf8'), /name: lab-check/);
});

test('broken files, unsafe content, missing references and dependency cycles leave the last valid package active', async (t) => {
  const { chat, manage, owner } = setup(t);
  await chat('alice', '保存核对和分析两个方法', 'request');
  const base = { action: 'create', name: 'test', description: 'test', body: 'Compare values.' };
  const { skillId } = (await manage(base)).skill;
  const dep = (await manage({ ...base, name: 'analysis', refs: [skillId] })).skill;
  const update = { action: 'update', skillId, version: 1 };
  await assert.rejects(manage({ ...update, refs: [dep.skillId] }), /skill_dependency_cycle/);
  await assert.rejects(manage({ ...update, refs: ['missing'] }), /skill_dependency_missing/);
  for (const bad of [
    { path: 'subskills/wrong/SKILL.md', text: markdown('analysis') },
    { path: 'subskills/analysis/subskills/nested/SKILL.md', text: markdown('nested') },
    { path: 'scripts/r.sh', text: 'password=placeholder' },
    { path: 'scripts/../README', text: 'Check.' },
    { path: 'assets/example', text: 'a'.repeat(96001) },
  ])
    await assert.rejects(
      manage({ ...update, upsertFiles: [bad] }),
      /invalid_skill|skill_sensitive|skill_package_too_large/,
    );
  await assert.rejects(manage({ ...update, body: markdown('test') }), /invalid_skill_frontmatter/);
  assert.equal((await owner.run('skill_info', { skillId })).skill.version, 1);
  assert.equal((await manage({ ...update, body: base.body })).skill.version, 1);
  const source = await owner.run('skill_read', { skillId: 'bm-team' });
  const copy = await manage({
    action: 'update',
    skillId: 'bm-team',
    version: source.skill.version,
    body: 'Prepare a comparison.',
  });
  assert.notEqual(copy.skill.skillId, 'bm-team');
  assert.equal(copy.skill.origin, 'bot');
  assert.equal((await owner.run('skill_read', { skillId: 'bm-team' })).content, source.content);
});

test('portable custom methods retain their children, scripts, and unambiguous built-in references', async (t) => {
  const { chat, manage, lib } = setup(t);
  await chat('alice', '保存实验核对方法供全局复用', 'request');
  const same = await manage({
    action: 'create',
    scope: 'global',
    name: 'team',
    description: 'Custom',
    body: 'Custom team.',
  });
  await manage({ action: 'create', scope: 'global', files, refs: [same.skill.skillId, 'bm-team'] });
  const portable = Array.from(lib.portable()).map((e) => e.data);
  const main = portable.find((s) => s.name === 'bm-lab-check')!;
  assert.deepEqual(main.references, ['bm-team', 'builtin:bm-team']);
  const receiver = setup(t).lib;
  assert.throws(
    () => receiver.importPackage({ ...main, references: ['builtin:bm-absent'] }),
    /skill_dependency_missing/,
  );
  const custom = receiver.importPackage(portable.find((s) => s.name === 'bm-team')!);
  const skillId = receiver.importPackage(main);
  const read = receiver.request({ action: 'read', skillId });
  assert.ok(read.kind === 'detail');
  assert.equal(read.skill.origin, 'import');
  assert.equal(read.skill.status, 'disabled');
  assert.deepEqual(read.skill.refs, [custom, 'bm-team']);
  assert.deepEqual(read.files, files.slice(1));
  assert.match(read.content!, /compatibility: "Python 3"/);
});
