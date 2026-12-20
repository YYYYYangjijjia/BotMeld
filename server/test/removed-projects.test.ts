import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { search, workspace } from '../src/workspace.ts';
import { team } from './team.ts';
import { until } from './util.ts';

// Exercise the read and scheduler projections independently of directory management.
function scenario(t: TestContext) {
  let now = Date.parse('2026-01-05T00:00Z');
  const s = team(t, { clock: () => now });
  const projectId = 'papers';
  const { sessionId, memberId } = s.cmd('home', 'project', { projectId, name: 'Papers' });
  const global = s.w.register('global');
  const mark = (change: 'remove' | 'restore') =>
    s.store.transaction(() => {
      if (change === 'remove') s.l.db.prepare('INSERT INTO removed_projects VALUES(?,?)').run(projectId, now);
      else s.l.db.prepare('DELETE FROM removed_projects WHERE project=?').run(projectId);
      s.store.append('server', { type: 'session.repository', projectId, change }, 'user');
    });
  return { ...s, projectId, sessionId, memberId: memberId!, global, mark, advance: () => (now += 60100) };
}

test('removed projects cannot reappear as direct chats, work, search, reminders or unread notifications', async (t) => {
  const { app, w, l, cmd, projectId, sessionId, memberId, chat, replies, global, mark, advance } =
    scenario(t);
  const worker = cmd(sessionId, 'worker', { name: 'Analyst' });
  cmd(global.sessionId, 'access', { projectId, mode: 'view' });
  await chat(sessionId, 'paper-archive-marker');
  await until(() => !!replies(sessionId).length && !l.state(sessionId)?.active);
  const reminder = {
    kind: 'remind',
    sessionId,
    at: Date.parse('2026-01-05T00:01Z'),
    text: 'check results',
  };
  w.board.command({ ...reminder, id: 'first' });
  const cards = (after = 0) => app.inbox.page('phone', after, true);
  const before = cards();
  const message = before.items.find((x) => x.sessionId === sessionId && x.kind === 'message')!;
  assert.equal(message.closed, false);
  assert.ok(search(app, { text: 'paper-archive-marker' }).items.length);
  mark('remove');
  const home = workspace(app);
  assert.equal(l.removedSession(worker.sessionId), true);
  assert.equal(home.projects.length, 0);
  assert.equal(
    home.sessions.some((s) => s.id === sessionId),
    false,
  );
  assert.deepEqual(
    home.members.map((m) => m.id),
    [global.id],
  );
  assert.deepEqual(home.reminders, []);
  assert.deepEqual(search(app, { text: 'paper-archive-marker' }).items, []);
  assert.deepEqual(w.desk(global.id).directory.projects, []);
  assert.throws(() => w.desk(memberId), /project_not_found/);
  assert.throws(() => w.board.page(global.id, projectId), /project_not_found/);
  assert.throws(() => w.board.command({ ...reminder, id: 'again' }), /member_not_found/);
  assert.throws(() => cmd(sessionId, 'worker', { name: 'Another' }), /project_not_found/);
  const hidden = cards(before.cursor);
  assert.ok(hidden.items.some((i) => i.id === message.id && i.closed && !i.notify));
  advance();
  w.board.due();
  mark('restore');
  assert.ok(cards(hidden.cursor).items.some((i) => i.id === message.id && !i.closed));
  assert.equal(w.desk(global.id).directory.projects[0]?.id, projectId);
  assert.ok(workspace(app).members.some((m) => m.id === worker.memberId));
  assert.deepEqual(workspace(app).reminders, []);
  assert.ok(search(app, { text: 'paper-archive-marker' }).items.length);
  assert.deepEqual(l.state(sessionId)?.queue, []);
});

test('paused cross-project routines remain recoverable but cannot run until restoration', (t) => {
  const { w, cmd, projectId, global, mark } = scenario(t);
  const sessionId = global.sessionId;
  cmd(sessionId, 'access', { projectId, mode: 'view' });
  const plan = w.board.command({
    kind: 'routine',
    action: 'create',
    id: 'daily',
    sessionId,
    text: 'daily review',
    time: '09:00',
    timeZone: 'UTC',
    weekdays: [1],
    projectIds: [projectId],
  }).routine!;
  const change = (action: string, revision: number) =>
    w.board.command({
      kind: 'routine',
      id: action,
      action,
      sessionId,
      routineId: plan.id,
      revision,
    });
  change('pause', 1);
  mark('remove');
  w.board.routines.reconcile(sessionId);
  assert.deepEqual(w.desk(global.id).routines, []);
  assert.throws(() => change('run', 2), /stale_routine/);
  assert.throws(() => change('resume', 2), /stale_routine/);
  mark('restore');
  const [saved] = w.desk(global.id).routines;
  assert.equal(saved?.status, 'paused');
  assert.equal(saved?.text, 'daily review');
  assert.equal(change('resume', 2).routine?.status, 'active');
});

test('restoration does not revive an automatic grant whose source was withdrawn while removed', async (t) => {
  const { app, script, global, l, projectId, mark } = scenario(t);
  const sessionId = global.sessionId;
  await script(sessionId, 'project_visit', { action: 'follow', projectId });
  const grant = l.grant(global.id, projectId);
  assert.equal(grant.mode, 'view');
  mark('remove');
  assert.equal(l.grant(global.id, projectId).mode, 'none');
  await app.command({ kind: 'withdraw', sessionId, id: 'withdraw', ...grant.source! });
  mark('restore');
  assert.equal(l.grant(global.id, projectId).mode, 'none');
  assert.ok(l.grant(global.id, projectId).epoch > grant.epoch);
});
