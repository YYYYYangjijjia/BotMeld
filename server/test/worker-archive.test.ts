import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workTools } from '../src/work/tools.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';
import { until } from './util.ts';

const tool = 'work_archive_worker';
function project({ cmd, store, script }: ReturnType<typeof team>) {
  const { sessionId: lead } = cmd('home', 'project', { projectId: 'lab', name: 'Lab' });
  const a = cmd(lead, 'bot', { projectId: 'lab', name: 'Atlas' });
  const b = cmd(lead, 'bot', { projectId: 'lab', name: 'Sophia' });
  const create = (name: string) => cmd(a.sessionId, 'worker', { name });
  const archive = async (sid: string, workerId: string) =>
    JSON.parse(await script(sid, tool, { key: 'archive', workerId }));
  const events = (session: string) => store.after(0, 256)
    .flatMap(e => e.sessionId === session && e.event.type === 'session.archived' ? [e.event] : []);
  return { lead, a, b, create, archive, events };
}

test('a paused retiring Worker stays visible until explicitly archived, without resuming or deleting history', async t => {
  const s = team(t);
  const { app, l, chat, state, replies, store, w, script } = s;
  const { a, b, lead, create, archive, events } = project(s);
  const { workerId, sessionId } = create('Comparison');
  await chat(sessionId, 'sample');
  await until(() => replies(sessionId).length && !state(sessionId)?.active);
  await app.command({ kind: 'pause', id: 'pause', sessionId });
  store.transaction(() => l.putMember({ ...l.member(workerId!), retire: true, pinned: false }));
  await app.sweep();
  const list = JSON.parse(await script(b.sessionId, 'work_list', {}));
  const [row] = list.workers;
  assert.equal(row.id, workerId);
  assert.equal(row.managerId, a.memberId);
  assert.equal(row.managerName, 'Atlas');
  assert.equal(row.paused, true);
  assert.equal(row.canArchive, false);
  assert.equal(row.archiveBlocker, 'manager_required');
  assert.equal(row.archiveRequiresUserRequest, true);
  const denied = await archive(b.sessionId, workerId!);
  assert.equal(denied.managerName, 'Atlas');
  assert.match(denied.next, /board_post/);
  assert.equal(state(sessionId)?.archived, false);
  assert.ok(!workTools(w, l.member(workerId!), l.state(sessionId)!).some(x => x.name === tool));
  assert.equal((await archive(a.sessionId, workerId!)).archived, true);
  assert.equal((await archive(lead, workerId!)).alreadyArchived, true);
  assert.equal(state(sessionId)?.paused, true);
  assert.equal(state(sessionId)?.loaded, false);
  assert.equal(events(sessionId).length, 1);
  assert.equal(events(sessionId)[0]!.archiveSource, 'bot');
  assert.equal(events(sessionId)[0]!.actorId, a.memberId);
  await app.command({ kind: 'wake', sessionId, id: 'restore' });
  assert.equal(replies(sessionId).length, 1);
  assert.equal((await archive(lead, workerId!)).archived, true);
  assert.equal(events(sessionId).at(-1)!.actorId, l.actor(lead)!.id);
});

test('one live paired-device instruction can delegate one same-project archive across managers', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const { l, app, pair, admin, script, w } = s;
  const { b, create, events } = project(s);
  const { sessionId, workerId } = create('A');
  const second = create('B');
  const args = { workerId, key: 'one', userRequested: true };
  assert.equal(await script(b.sessionId, tool, args), 'human_instruction_required');
  await assert.rejects(app.command({ kind: 'archive', id: 'fake', sessionId, archiveBy: {} }), /unknown_field/);
  const phone = await pair('ios');
  await request(phone.c, '/messages', { id: 'instruction', sessionId: b.sessionId, text: 'hold' });
  await until(() => l.state(b.sessionId)?.active?.phase === 'running' &&
    app.messages.deliveredInputs(b.sessionId, l.state(b.sessionId)!.active!.turnId).some(r => r.messageId === 'instruction'));
  const state = l.state(b.sessionId)!;
  const act = workTools(w, l.bot(b.memberId!), state).find(x => x.name === tool)!;
  const run = (params: object) => act.run({ ...args, ...params }, new AbortController().signal);
  const both = await Promise.all([run({}), run({ key: 'retry' })]);
  assert.ok(both.every(value => JSON.parse(value).archived));
  assert.equal(events(sessionId).length, 1);
  const event = events(sessionId)[0]!;
  assert.equal(event.archiveSource, 'delegated');
  assert.equal(event.actorId, b.memberId);
  assert.deepEqual(event.instruction, { messageId: 'instruction', version: 1 });
  await assert.rejects(run({ workerId: second.workerId, key: 'new' }), /command_id_conflict/);
  await app.command({ kind: 'wake', sessionId, id: 'wake' });
  assert.equal(JSON.parse(await run({})).archived, false);
  await request(admin, '/devices', { kind: 'revoke', deviceId: phone.id });
  await assert.rejects(run({ workerId: second.workerId }), /human_instruction_required/);
  assert.equal(l.member(second.workerId!).archived, false);
});

test('global access follows current grants, protects unrelated private Workers and reports the current manager', async t => {
  const s = team(t);
  const { w, cmd, l, script, store } = s;
  const { create, archive, b } = project(s);
  w.register('global');
  w.register('other');
  const other = cmd('other', 'worker', { name: 'Private' });
  const target = create('Study');
  const list = () => script('global', 'work_list', { projectId: 'lab' });
  const grant = (mode: string) => cmd('global', 'access', { projectId: 'lab', mode });
  assert.equal(await list(), 'worker_not_found');
  grant('view');
  assert.equal(JSON.parse(await list()).workers[0].archiveBlocker, 'read_only');
  assert.equal((await archive('global', target.workerId!)).archived, false);
  grant('delegate');
  store.transaction(() => l.putMember({ ...l.member(target.workerId!), managerId: b.memberId }));
  const row = JSON.parse(await list()).workers[0];
  assert.equal(row.managerName, 'Sophia');
  assert.equal(row.canArchive, true);
  assert.equal(await script('global', tool, { key: 'other', workerId: other.workerId }), 'worker_not_found');
  assert.equal((await archive('global', target.workerId!)).archived, true);
  grant('none');
  assert.equal(await script('global', tool, { key: 'retry', workerId: target.workerId }), 'worker_not_found');
});

test('archive never stops a live assignment and reports other outstanding work', async t => {
  const s = team(t);
  const { a, create, archive, events } = project(s);
  const { l, w, app, task, worker, store } = s;
  const id = task(a.sessionId, 'Lab experiment');
  const running = worker(id);
  assert.equal((await archive(a.sessionId, running.id)).archiveBlocker, 'open_task');
  assert.equal(l.current(running.id)?.id, id);
  assert.equal(l.task(id).stop, undefined);
  const target = create('Idle');
  await app.command({ kind: 'archive', id: 'manual', sessionId: target.sessionId });
  assert.equal(events(target.sessionId)[0]?.archiveSource, 'client');
  await app.command({ kind: 'wake', id: 'wake', sessionId: target.sessionId });
  const member = l.member(target.workerId!);
  const state = l.state(target.sessionId)!;
  state.background = 'unknown';
  assert.equal(w.archives.blocker(member), 'background_job');
  state.background = undefined;
  store.db.prepare('INSERT INTO work_jobs VALUES(?,?,?,?,?)')
    .run('job', 'prior', 'job', 1, JSON.stringify({ worker: member.id }));
  assert.equal(w.archives.blocker(member), 'background_job');
  store.db.prepare("DELETE FROM work_jobs WHERE id='job'").run();
  state.review = { id: 'pending', reason: 'check' };
  assert.equal(w.archives.blocker(member), 'review_required');
  state.review = undefined;
  store.db.prepare('INSERT INTO request_records VALUES(?,?,?,?,?,?)')
    .run('request', target.sessionId, 'turn', 'open', 1, '{}');
  assert.equal(w.archives.blocker(member), 'pending_request');
  store.db.prepare("UPDATE request_records SET phase='expired' WHERE id='request'").run();
  assert.equal(w.archives.blocker(member), undefined);
});

test('archive rechecks grants in the Worker control lane before committing', async t => {
  const s = team(t);
  const { w, cmd, chat, l } = s;
  const { create } = project(s);
  const worker = create('Private results');
  const bot = w.register('global');
  cmd('global', 'access', { projectId: 'lab', mode: 'delegate' });
  await chat('global', 'hold');
  await until(() => l.state('global')?.active?.phase === 'running');
  const act = workTools(w, bot, l.state('global')!).find(x => x.name === tool)!;
  const pending = act.run({ key: 'once', workerId: worker.workerId }, new AbortController().signal);
  cmd('global', 'access', { projectId: 'lab', mode: 'none' });
  cmd('global', 'access', { projectId: 'lab', mode: 'delegate' });
  await assert.rejects(pending, /worker_changed/);
  assert.equal(l.member(worker.workerId!).archived, false);
});

test('automatic retirement and paging keep unarchived Workers ahead of history', async t => {
  const s = team(t);
  const { a, create, events } = project(s);
  const { l, app, script, store } = s;
  const old = create('Old');
  await app.command({ kind: 'archive', id: 'manual', sessionId: old.sessionId });
  await app.command({ kind: 'wake', id: 'wake', sessionId: old.sessionId });
  store.transaction(() => l.putMember({ ...l.member(old.workerId!), pinned: false, retire: true }));
  await app.sweep();
  await until(() => l.member(old.workerId!).archived);
  assert.equal(events(old.sessionId).at(-1)?.archiveSource, 'automatic');
  for (let n = 0; n < 24; n++) create('New ' + n);
  const first = JSON.parse(await script(a.sessionId, 'work_list', {}));
  assert.equal(first.nextWorkerOffset, 24);
  assert.ok(first.workers.every((w: { archived: boolean }) => !w.archived));
  const last = JSON.parse(await script(a.sessionId, 'work_list', { offset: first.nextWorkerOffset }));
  assert.equal(last.workers[0].id, old.workerId);
  assert.equal(last.nextWorkerOffset, undefined);
});
