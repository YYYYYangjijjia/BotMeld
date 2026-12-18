import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { until } from './util.ts';

test('global discovery respects legacy blocks and overrides, temporary visits close, lasting reads stop on policy change', async (t) => {
  const { cmd, l, script, w, task } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  for (const id of ['p', 'q', 'r']) cmd('admin', 'project', { name: id, projectId: id });
  const call = (action: string, projectId?: string) =>
    script('alice', 'project_visit', { action, projectId });
  cmd('alice', 'access', { projectId: 'r', mode: 'none' });
  cmd('alice', 'visitPolicy', { projectId: 'q', mode: 'manual' });
  assert.deepEqual(JSON.parse(await call('list')), [{ id: 'p', name: 'p' }]);
  assert.equal(await call('follow', 'r'), 'human_preference');
  await call('visit', 'p');
  await until(() => l.grant('alice', 'p').mode === 'none');
  assert.ok(l.grant('alice', 'p').epoch >= 2);
  await call('follow', 'p');
  assert.equal(l.grant('alice', 'p').mode, 'view');
  assert.throws(() => task('alice', 'write', 'test', { projectId: 'p' }), /delegation_denied/);
  const subscribe = () =>
    script('alice', 'board_subscribe', { key: 'sub', projectId: 'p', mode: 'always', wake: false });
  assert.ok(JSON.parse(await subscribe()).subscriptionId);
  assert.equal(w.board.page('alice', 'p').subscription?.owner, 'agent');
  cmd('alice', 'visitPolicy', { mode: 'manual' });
  assert.equal(l.grant('alice', 'p').mode, 'none');
  assert.throws(() => w.board.page('alice', 'p'), /project_not_found/);
  cmd('alice', 'visitPolicy', { mode: 'visit', projectId: 'p' });
  await call('follow', 'p');
  assert.equal(w.board.page('alice', 'p').subscription, undefined);
  cmd('alice', 'access', { projectId: 'p', mode: 'view' });
  assert.equal(await subscribe(), 'human_preference');
  assert.equal(await call('stop', 'p'), 'human_preference');
  assert.equal(l.grant('alice', 'p').mode, 'view');
  assert.deepEqual(JSON.parse(await call('list')), []);
});

test('an automatic visit needs a live human source and is invalidated when it is withdrawn', async (t) => {
  const { cmd, l, script, app, w } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('admin', 'project', { projectId: 'p', name: 'Paper' });
  assert.throws(() => w.visits(l.bot('alice'), 'other', { action: 'list' }), /not_allowed/);
  await script('alice', 'project_visit', { action: 'follow', projectId: 'p' });
  const ref = l.grant('alice', 'p').source!;
  assert.ok(ref);
  await app.command({ sessionId: 'alice', id: 'revoke', kind: 'withdraw', ...ref });
  assert.equal(l.grant('alice', 'p').mode, 'none');
  assert.equal(w.desk('alice').directory.projects.length, 0);
});

test('coordinator delegation and board contact have separate opt-ins, audit stores no content', async (t) => {
  const { cmd, l, script, w } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const projectId = 'p';
  const p = cmd('admin', 'project', { projectId, name: 'Paper' });
  const visit = (action: string) => script('alice', 'project_visit', { action, projectId });
  const contact = () =>
    script('alice', 'board_post', { key: 'notify', projectId, text: 'brief only', mentions: [p.memberId] });
  await visit('follow');
  assert.equal(await contact(), 'human_preference');
  assert.equal(await visit('delegate'), 'human_preference');
  cmd('alice', 'channels', { projectId, contact: true });
  assert.ok(JSON.parse(await contact()).post);
  assert.equal(w.board.page(p.memberId!, projectId).items[0]?.text, 'brief only');
  assert.equal(w.desk('alice').visits!.projects[0]!.recent[0]?.operation, 'contact');
  assert.equal(await visit('delegate'), 'human_preference');
  cmd('alice', 'channels', { projectId, proxy: true, contact: false });
  assert.equal(await contact(), 'human_preference');
  assert.equal(JSON.parse(await visit('delegate')).mode, 'delegate');
  const grant = l.grant('alice', projectId);
  assert.equal(grant.memberId, undefined);
  const { taskId } = JSON.parse(
    await script('alice', 'work_delegate', { key: 'first', title: 'paper', brief: 'deliver', projectId }),
  );
  assert.equal(l.task(taskId).ownerId, p.memberId);
  await until(() => l.task(taskId).status === 'submitted');
  await until(() => !l.state('alice')?.active && !l.state('alice')?.queue.length);
  await script('alice', 'board_read', { projectId });
  await script('alice', 'work_read', { taskId, reportVersion: 1 });
  const audit = w.desk('alice').visits!.projects[0]!.recent;
  assert.deepEqual(
    audit.slice(0, 2).map((r) => r.operation),
    ['report', 'board'],
  );
  assert.ok(audit.some((r) => r.operation === 'delegate'));
  assert.ok(audit.every((r) => r.at > 0));
  assert.doesNotMatch(JSON.stringify(audit), /brief only|deliver|Report only/);
  cmd('alice', 'channels', { projectId, proxy: false });
  assert.equal(l.grant('alice', projectId).mode, 'none');
  assert.throws(() => w.read('alice', taskId, 1), /task_not_found/);
});

test('autonomous membership drains work before handover, rejoining requires a person and preserves the session', async (t) => {
  const { cmd, l, script, w, task, control, worker, app, chat } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const projectId = 'p';
  const p = cmd('admin', 'project', { projectId, name: 'Paper' });
  const visit = (action: string) => script('alice', 'project_visit', { action, projectId });
  const { memberId } = JSON.parse(await visit('join'));
  const local = l.bot(memberId);
  assert.notEqual(local.sessionId, 'alice');
  assert.equal(JSON.parse(await visit('join')).memberId, memberId);
  const id = task(local.sessionId, 'Verify', 'deliver');
  await until(() => l.task(id).status === 'submitted');
  const workerId = worker(id).id;
  assert.equal(JSON.parse(await visit('leave')).departure, 'pending');
  assert.equal(l.grant('alice', projectId).mode, 'none');
  assert.equal(await visit('join'), 'human_preference');
  assert.throws(() => task(local.sessionId, 'More'), /member_leaving/);
  assert.throws(() => task(p.sessionId, 'Most', 'deliver', { ownerId: memberId }), /member_leaving/);
  assert.throws(() => cmd(local.sessionId, 'worker', { name: 'New' }), /member_leaving/);
  control(local.sessionId, id, 'accept');
  await until(() => !l.state(local.sessionId)?.active && !l.state(worker(id).sessionId)?.active);
  await app.sweep();
  assert.equal(l.member(memberId).departure, 'left');
  assert.equal(l.member(workerId).managerId, p.memberId);
  assert.equal(l.member(workerId).creatorId, memberId);
  assert.equal(l.task(id).ownerId, memberId);
  assert.ok(!w.desk(p.memberId!).members.some((m) => m.id === memberId));
  await assert.rejects(chat(local.sessionId, 'More'), /member_left/);
  assert.equal(cmd('alice', 'access', { projectId, mode: 'join' }).memberId, memberId);
  assert.equal(l.member(memberId).sessionId, local.sessionId);
  assert.equal(l.member(memberId).departure, undefined);
});

test('manual limits and policy overrides cap enrollment, and revoke automatic access without deleting a member', async (t) => {
  const { cmd, l, script, w } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const projectId = 'p';
  const p = cmd('admin', 'project', { projectId, name: 'Paper' });
  const join = () => script('alice', 'project_visit', { action: 'join', projectId });
  cmd('alice', 'visitPolicy', { mode: 'visit' });
  assert.equal(await join(), 'human_preference');
  cmd('alice', 'visitPolicy', { projectId, mode: 'collaborate' });
  const { memberId } = JSON.parse(await join());
  cmd('alice', 'visitPolicy', { projectId, mode: 'manual' });
  assert.equal(l.grant('alice', projectId).mode, 'none');
  assert.ok(w.desk(p.memberId!).members.some((m) => m.id === memberId));
  cmd('alice', 'visitPolicy', { projectId, mode: 'collaborate' });
  cmd('alice', 'access', { projectId, mode: 'view' });
  assert.equal(await join(), 'human_preference');
  assert.throws(() => cmd('alice', 'channels', { projectId, contact: true }), /human_preference/);
  cmd('alice', 'access', { projectId, mode: 'none' });
  assert.equal(await join(), 'human_preference');
});

test('manual subscription settings prevail, an old project timer cannot fire after leaving and rejoining', async (t) => {
  const { cmd, l, script, w } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const projectId = 'p';
  cmd('admin', 'project', { projectId, name: 'Paper' });
  const { memberId } = JSON.parse(await script('alice', 'project_visit', { action: 'join', projectId }));
  const sessionId = l.member(memberId).sessionId;
  const reminder = w.board.command({
    id: 'alert',
    sessionId,
    kind: 'remind',
    at: Date.now() + 60000,
    text: 'project update',
  });
  const subscribe = () =>
    script('alice', 'board_subscribe', {
      projectId,
      key: 'once',
      mode: 'once',
      types: ['result'],
      expiresAt: Date.now() + 60000,
    });
  await subscribe();
  assert.equal(w.desk('alice').visits!.projects[0]!.subscription?.active, true);
  w.board.command({ id: 'off', sessionId: 'alice', kind: 'subscribe', projectId, mode: 'off' });
  assert.equal(await subscribe(), 'human_preference');
  w.board.command({ id: 'reset', sessionId: 'alice', kind: 'subscribe', projectId, mode: 'inherit' });
  assert.ok(JSON.parse(await subscribe()).subscriptionId);
  cmd('alice', 'access', { projectId, mode: 'leave' });
  assert.equal(l.member(memberId).departure, 'left');
  cmd('alice', 'access', { projectId, mode: 'join' });
  assert.equal(w.board.notices.timer(reminder.reminderId!)?.status, 'cancelled');
  assert.equal(w.desk('alice').visits!.projects[0]!.subscription, undefined);
});
