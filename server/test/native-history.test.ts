import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { dialog } from './dialog.ts';
import { until } from './util.ts';
import type { State } from '../src/store.ts';
import type { Runtime } from '../src/runtime.ts';
import { binding } from '../src/handoff.ts';

// Seed only delivery evidence, without opening an engine or native log.
function archive(app: Runtime, session: string, engine: string, nativeId: string, turns: string[]) {
  const key = binding({ sessionId: session, engine, accountKey: 'private-account', nativeId });
  const db = app.store.db;
  db.prepare(`INSERT INTO managed_threads(key,session,engine,account,native,created,archived,reason)
    VALUES(?,?,?,?,?,100,200,'manual')`).run(key, session, engine, 'private-account', nativeId);
  for (const id of turns) db.prepare('INSERT INTO handoff_inputs VALUES(?,?,?)').run(session, id, key);
  return 'archive_' + key.slice(0, 24);
}
function tools(app: Runtime, state: State) {
  const [index, page] = app.continuity.history.archiveTools(state);
  const signal = new AbortController().signal;
  return {
    list: async (args = {}) => JSON.parse(await index!.run(args, signal)),
    read: async (key: string, args = {}) => JSON.parse(await page!.run({ key, ...args }, signal)),
  };
}
function command(app: Runtime, session: string, turnId: string, exitCode = 0) {
  app.store.transaction(() => app.store.append(session, {
    type: 'tool.completed', turnId, itemId: 'never-expose', tool: 'commandExecution', status: 'completed',
    command: 'private-command', output: 'private-output', exitCode,
  }, 'codex'));
}

test('archives are receipt scoped across engines and paged without private identifiers or raw tools', async t => {
  const { app } = team(t);
  const { state, exchange } = dialog(app, 'alpha');
  exchange('one', '选哪种？', '绿色备选方案');
  exchange('two', '不同引擎的聊天', '保持隔离');
  exchange('three', 'password: sensitive', 'received');
  const first = archive(app, 'alpha', 'codex', 'private-one', ['one', 'three']);
  const second = archive(app, 'alpha', 'claude', 'private-two', ['two']);
  const foreign = archive(app, 'other', 'codex', 'private-other', []);
  for (let i = 0; i < 10; i++) archive(app, 'alpha', 'antigravity', 'private-' + i, []);
  for (let i = 0; i < 13; i++) command(app, 'alpha', 'one', i);
  command(app, 'alpha', 'two', 44);
  state.active = { phase: 'running', turnId: 'now', questions: [] };
  const { list, read } = tools(app, state);
  const page = await list();
  assert.equal(page.items.length, 10);
  const all = [...page.items, ...(await list({ before: page.before })).items];
  assert.equal(new Set(all.map(v => v.key)).size, 12);
  assert.equal(all.find(v => v.key === second).engine, 'claude');
  assert.ok(all.every(v => v.created === 100 && v.archived === 200));
  assert.doesNotMatch(JSON.stringify(all), /private-/);
  const messages = await read(first);
  assert.deepEqual(messages.items.map((r: { text: string }) => r.text), ['选哪种？', '绿色备选方案', 'received']);
  assert.equal((await read(first, { query: '绿色 备选' })).items.length, 1);
  await assert.rejects(read(first, { around: 'two' }), /message_not_found/);
  const steps = await read(first, { activity: true });
  assert.equal(steps.items.length, 12);
  assert.equal(steps.items.at(-1).exitCode, 12);
  assert.doesNotMatch(JSON.stringify(steps), /private-|never-expose/);
  const next = await read(first, { activity: true, beforeSeq: steps.beforeSeq });
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].exitCode, 0);
  await assert.rejects(list({ before: foreign }), /history_unavailable/);
  await assert.rejects(read(foreign), /history_unavailable/);
  await assert.rejects(read(first, { sessionId: 'other' }), /unknown_field/);
  state.active.turnId = 'notice_scheduled';
  await assert.rejects(list(), /history_unavailable/);
});

test('rotation exposes archived public conversation, withdraw removes the original and derived reply', async t => {
  const { app, cmd, chat, script, state } = team(t);
  cmd('a', 'bot', { name: 'Alice' });
  await chat('a', 'sapphire', 'first');
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  await app.command({ sessionId: 'a', kind: 'rotate', id: 'move', revision: state('a')!.threads!.revision });
  await chat('a', 'switch now', 'next');
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  const { items } = JSON.parse(await script('a', 'native_history_list', {}));
  assert.equal(items.length, 1);
  const key = items[0].key;
  const hit = JSON.parse(await script('a', 'native_history_read', { key, query: 'sapphire' }));
  assert.equal(hit.items.length, 2);
  await app.command({ sessionId: 'a', id: 'remove', kind: 'withdraw', messageId: 'first', version: 1 });
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  assert.deepEqual(JSON.parse(await script('a', 'native_history_read', { key })).items, []);
});

test('a Worker sees only this task on a reused thread, including after a checkpoint changes the run', async t => {
  const { app, cmd, worker, task, l } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const taskId = task('alice', 'study', 'foreground-command');
  const w = worker(taskId);
  const sid = w.sessionId;
  await until(() => l.task(taskId).status === 'running');
  const state = l.state(sid)!;
  const d = l.delivery(state.active!.turnId)!;
  const add = (id: string, task: string, version = d.version) => {
    l.db.prepare("INSERT INTO dispatches VALUES(?,?,?,'delivered',?,?)")
      .run(id, task, sid, id, JSON.stringify({ ...d, id, taskId: task, run: d.run - 1, version }));
    const prior: State = { ...state, active: { ...state.active!, turnId: id, taskId: task } };
    app.messages.output(prior, id, { type: 'message.completed', itemId: id, turnId: id, text: id });
    command(app, sid, id, id === 'mine' ? 1 : id === 'foreign' ? 2 : 3);
  };
  add('mine', taskId);
  add('foreign', 'another-task');
  add('old-version', taskId, d.version - 1);
  const key = archive(app, sid, 'codex', 'mixed', ['mine', 'foreign', 'old-version']);
  const other = archive(app, sid, 'claude', 'unrelated', []);
  const { list, read } = tools(app, state);
  assert.deepEqual((await list()).items.map((v: { key: string }) => v.key), [key]);
  assert.deepEqual((await read(key)).items.map((v: { text: string }) => v.text), ['mine']);
  assert.deepEqual((await read(key, { activity: true })).items.map((v: { exitCode: number }) => v.exitCode), [1, 3]);
  await assert.rejects(read(other), /history_unavailable/);
  l.db.prepare("UPDATE tasks SET data=json_set(data,'$.stale',1) WHERE id=?").run(taskId);
  await assert.rejects(read(key), /stale_execution/);
});

test('joined archive access is revalidated after revocation and private sessions stay isolated', async t => {
  const { app, cmd, l } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('admin', 'project', { projectId: 'p', name: 'P' });
  const joined = cmd('alice', 'access', { projectId: 'p', mode: 'join' });
  const session = l.member(joined.memberId!).sessionId;
  const state: State = { id: session, role: 'bot', archived: false, paused: false, queue: [],
    active: { turnId: 'now', phase: 'running', questions: [] } };
  const key = archive(app, session, 'claude', 'joined', []);
  const { list, read } = tools(app, state);
  assert.equal((await list()).items[0].key, key);
  assert.deepEqual((await read(key)).items, []);
  cmd('alice', 'access', { projectId: 'p', mode: 'none' });
  await assert.rejects(read(key), /memory_unavailable|history_unavailable/);
  await assert.rejects(list(), /memory_unavailable|history_unavailable/);
  await assert.rejects(tools(app, { ...state, id: 'alice' }).read(key), /history_unavailable/);
});
