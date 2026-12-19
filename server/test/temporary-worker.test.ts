import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { engineFixture } from './chat-fixture.ts';
import { until } from './util.ts';

const readonly = { harness: { write: false } };

test('a new managed read-only Worker uses transient storage and promotes without losing its logical history', async (t) => {
  const { app, cmd, task, worker, control, state, l, chat, replies } = team(t, readonly);
  cmd('lead', 'bot', { name: 'Lead' });
  const id = task('lead', 'Review section B', 'deliver');
  const sid = worker(id).sessionId;
  const view = () => state(sid)!;
  await until(() => l.task(id).status === 'submitted' && !view().active);
  assert.equal(worker(id).temporary, true);
  assert.equal(view().ephemeral, true);
  const original = view().threads!.revision;
  cmd(sid, 'profile', { pinned: true });
  assert.equal(worker(id).temporary, undefined);
  assert.equal(view().threads!.revision, original);
  control('lead', id, 'accept');
  await chat(sid, 'What was reviewed?');
  await until(() => replies(sid).length && !view().active);
  const changes = replies(sid).at(-1)!.text;
  assert.match(changes, /BotMeld handoff/);
  assert.match(changes, /Review section B/);
  assert.match(changes, /accepted/);
  assert.equal(view().ephemeral, undefined);
  const durable = view().threads!.revision;
  assert.notEqual(durable, original);
  assert.ok(view().threads!.recent.some((row) => row.archived && row.reason === 'ephemeral_ended'));
  cmd(sid, 'profile', { pinned: false });
  await app.command({ kind: 'release', sessionId: sid, id: 'drop' });
  await chat(sid, 'Again');
  await until(() => replies(sid).length === 2 && !view().active);
  assert.equal(view().threads!.revision, durable);
  assert.equal(replies(sid).at(-1)!.text, 'Again');
});

test('writes, named resources, manual Workers and Antigravity keep restorable bindings', async (t) => {
  for (const write of [false, true]) {
    const { cmd, task, worker, state, l } = team(t, { harness: { write }, chatEngines: engineFixture(t) });
    cmd('lead', 'bot', { name: 'Lead' });
    const manual = cmd('lead', 'worker', { name: 'Long term' });
    const cases = [
      task('lead', 'One', 'deliver', { resourceId: 'exclusive' }),
      task('lead', 'Two', 'deliver', { workerId: manual.workerId }),
      task('lead', 'Three', 'deliver', { workerProvider: 'antigravity' }),
    ];
    if (write) cases.push(task('lead', 'Four', 'deliver'));
    for (const id of cases) {
      const sid = worker(id).sessionId;
      await until(() => l.task(id).status === 'submitted' && !state(sid)?.active);
      assert.equal(state(sid)?.ephemeral, undefined);
    }
  }
});

test('Claude temporary thread exits at acceptance and explicit reuse gets a new durable generation', async (t) => {
  const { cmd, task, control, worker, l, state } = team(t, {
    ...readonly,
    chatEngines: engineFixture(t),
  });
  cmd('lead', 'bot', { name: 'Lead' });
  const first = task('lead', 'Review', 'deliver', { workerProvider: 'claude' });
  const sid = worker(first).sessionId;
  const view = () => state(sid)!;
  await until(() => l.task(first).status === 'submitted' && !view().active);
  assert.equal(view().ephemeral, true);
  const original = view().threads!.revision;
  control('lead', first, 'accept');
  await until(() => view().archived && !view().loaded);
  const second = task('lead', 'Follow up', 'deliver', { mode: 'continue', previousTaskId: first });
  await until(() => l.task(second).status === 'submitted' && !view().active);
  assert.notEqual(view().threads!.revision, original);
  assert.equal(worker(first).id, worker(second).id);
  assert.equal(worker(second).temporary, undefined);
  assert.equal(view().ephemeral, undefined);
  assert.ok(view().threads!.recent.some((row) => row.archived && row.reason === 'ephemeral_ended'));
  assert.equal(l.task(first).reports.length, 1);
});

test('idle sweep cannot drop approvals or open asynchronous follow-ups; direct decisions still arrive', async (t) => {
  const { app, task, cmd, l, state, worker } = team(t, { ...readonly, idleMs: { worker: 0 } });
  cmd('lead', 'bot', { name: 'Lead' });
  const x = task('lead', 'Approve', 'decision');
  const y = task('lead', 'Question', 'deferred');
  const a = worker(x).sessionId,
    b = worker(y).sessionId;
  await until(() => state(a)?.active?.questions.length && state(b)?.followups.length && !state(b)?.active);
  await app.sweep();
  const decisions = app.decisions.list('lead').items;
  assert.equal(decisions.length, 2);
  for (const d of decisions) {
    assert.ok(state(d.executorSession)?.ephemeral);
    assert.ok(state(d.executorSession)?.loaded);
    const base = { sessionId: 'lead', id: 'answer' + d.taskId, requestId: d.requestId, revision: d.revision };
    if (d.taskId === x) await app.command({ ...base, kind: 'answer', answer: { decision: 'accept' } });
    else await app.command({ ...base, kind: 'reply', text: 'include' });
  }
  await until(() => [x, y].every((id) => l.task(id).status === 'submitted'));
});

test('an interrupted temporary Worker is never replayed after losing its process', async (t) => {
  const { cmd, task, l, worker, control, state, app } = team(t, readonly);
  cmd('lead', 'bot', { name: 'Lead' });
  const work = task('lead', 'Review', 'research');
  const sid = worker(work).sessionId;
  await until(() => l.task(work).progress);
  const generation = state(sid)!.threads!.revision;
  control('lead', work, 'pause');
  await until(() => l.task(work).status === 'paused');
  assert.equal(state(sid)?.loaded, false);
  assert.equal(l.task(work).run, 1);
  await app.sweep();
  assert.equal(state(sid)?.threads?.revision, generation);
  assert.equal(l.task(work).status, 'paused');
  control('lead', work, 'add', 'deliver');
  control('lead', work, 'resume');
  await until(() => l.task(work).status === 'submitted' && !state(sid)?.active);
  assert.equal(l.task(work).run, 2);
  assert.notEqual(state(sid)?.threads?.revision, generation);
  assert.equal(l.task(work).reports.length, 1);
});

test('lost process after confirmed delivery requires review and never resends', async (t) => {
  const { cmd, task, l, worker, control, state, app } = team(t, readonly);
  cmd('lead', 'bot', { name: 'Lead' });
  const id = task('lead', 'Audit', 'lose-worker-process');
  const sid = worker(id).sessionId;
  await until(() => state(sid)?.review);
  assert.equal(state(sid)?.ephemeral, true);
  assert.equal(state(sid)?.review?.reason, 'delivery_uncertain');
  assert.equal(l.task(id).status, 'needs_check');
  assert.throws(() => control('lead', id, 'resume'), /review_required/);
  await app.sweep();
  assert.equal(l.task(id).run, 1);
  assert.equal(
    app.store
      .after(0, 100)
      .filter(
        (e) => e.sessionId === sid && e.event.type === 'input.delivery' && e.event.delivery === 'sending',
      ).length,
    1,
  );
  assert.equal(state(sid)?.loaded, false);
});

test('the last confirmed generation survives an unacknowledged transient candidate', async (t) => {
  const { app } = team(t);
  const first = { accountKey: 'local', nativeId: 'first', sessionId: 'reviewer', engine: 'claude' };
  const second = { ...first, nativeId: 'second' };
  const third = { ...first, nativeId: 'third' };
  app.threads.stage(first, second, 'ephemeral_ended');
  assert.equal(app.threads.view(second).recent.filter((item) => item.archived).length, 0);
  app.threads.stage(second, third, 'ephemeral_ended');
  assert.equal(app.threads.view(third).recent.filter((item) => item.archived).length, 1);
  assert.throws(
    () => app.threads.stage(third, { ...first, accountKey: 'other' }, 'ephemeral_ended'),
    /native_changed/,
  );
  app.store.transaction(() => app.threads.received(third));
  assert.equal(app.threads.pending(third), undefined);
  assert.equal(app.threads.view(third).recent.filter((item) => item.archived).length, 2);
});
