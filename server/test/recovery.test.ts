import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { administrator } from '../src/devices.ts';
import { fixture, until } from './util.ts';

// Take an atomic SQLite image while a real stdio fixture is live. The later
// shutdown events go into the discarded branch, not into the crash image.
function lab(t: TestContext, pressure = () => false) {
  const root = mkdtempSync(join(tmpdir(), 'bm-recovery-'));
  function launch(name: string) {
    const store = new Store(join(root, name), 'test');
    return new Runtime(store, { launch: { ...fixture, cwd: root }, autoRegister: true, pressure });
  }
  let app = launch('live.db');
  let i = 0;
  t.after(async () => {
    await app.shutdown();
    app.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  app.work.command({ id: 'make', kind: 'bot', sessionId: 'alice', name: 'Alice' });
  const task = (brief: string) =>
    app.work.command({ sessionId: 'alice', id: 'task', kind: 'delegate', title: 'Study', brief }).taskId!;
  const state = (id: string) => app.snapshot().sessions.find((s) => s.id === id);
  async function restart() {
    const path = 'image' + ++i + '.db';
    app.store.db.prepare('VACUUM INTO ?').run(join(root, path));
    await app.shutdown();
    app.store.close();
    app = launch(path);
    return app;
  }
  return { original: app, restart, state, task };
}

test('lost Worker RPC expires without putting Alice on hold or replaying the decision. A paired phone replays from its last confirmed event', async (t) => {
  const { original, task, state, restart } = lab(t);
  const i = original.devices.command(administrator, { kind: 'invite' });
  assert.ok('code' in i);
  const { manage: _, expiresAt: __, ...invitation } = i;
  const { device, token } = original.devices.pair({ ...invitation, name: 'Phone', platform: 'ios' });
  const cursor = original.store.latest();
  original.devices.command(device, { kind: 'ack', cursor });
  const id = task('decision');
  await until(() => original.decisions.counts().total === 1);
  const q = original.decisions.list('alice').items[0]!;
  const alert = original.inbox.page(device.id).items.find((i) => i.requestId === q.requestId)!;
  original.inbox.command(device.id, { kind: 'ack', itemId: alert.id, revision: alert.revision });
  const late = {
    id: 'late',
    sessionId: 'alice',
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept' },
  };
  const app = await restart();
  assert.deepEqual(app.devices.identity, original.devices.identity);
  assert.equal(app.devices.authenticate('Bearer ' + token).id, device.id);
  assert.equal(app.devices.device(device.id).cursor, cursor);
  assert.equal(app.decisions.counts().total, 0);
  assert.equal(app.decisions.get(q.requestId)?.phase, 'expired');
  assert.equal(state(q.executorSession)?.review?.reason, 'server_restarted');
  assert.equal(app.work.ledger.task(id).status, 'needs_check');
  assert.equal(app.inbox.page(device.id, cursor).items.find((i) => i.id === alert.id)?.closed, true);
  const reviews = app.inbox.page(device.id, cursor).items.filter((i) => i.taskId === id && i.notify);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0]?.sessionId, 'alice');
  assert.equal(reviews[0]?.executorSession, q.executorSession);
  assert.equal(reviews[0]?.reviewId, state(q.executorSession)?.review?.id);
  assert.equal(app.store.after(cursor).filter((x) => x.event.type === 'request.opened').length, 1);
  await assert.rejects(app.command(late), /request_expired/);
  await app.command({ id: 'ping', kind: 'message', sessionId: 'alice', text: 'still here' });
  await until(() =>
    app.messages.page('alice').messages.some((m) => m.direction === 'out' && m.text === 'still here'),
  );
  await until(() => !state('alice')?.active && !state('alice')?.queue.length);
  assert.equal(
    app.messages.page('alice').messages.filter((m) => m.direction === 'out' && m.text === 'still here').length,
    1,
  );
  assert.equal(app.store.after(cursor).filter((x) => x.event.type === 'input.answered').length, 0);
});

test('a completed asynchronous Worker question survives a host release, two reopens and a lost client receipt', async (t) => {
  const { original, task, restart, state } = lab(t);
  const id = task('deferred');
  await until(() => original.decisions.counts().total === 1);
  const before = original.decisions.list('alice').items[0]!;
  await until(() => !state(before.executorSession)?.active);
  await original.command({ id: 'unload', kind: 'release', sessionId: before.executorSession });
  const app = await restart();
  const card = app.decisions.list('alice').items[0]!;
  assert.equal(card.requestId, before.requestId);
  assert.equal(card.revision, before.revision);
  const answer = {
    id: 'answer',
    kind: 'reply',
    sessionId: 'alice',
    requestId: card.requestId,
    text: 'green',
    revision: card.revision,
  };
  const receipt = await app.command(answer);
  await until(
    () =>
      app.work.ledger.task(id).status === 'submitted' &&
      app.messages.page('alice').messages.some((m) => m.direction === 'out' && m.text.includes('green')),
  );
  await until(() => !state('alice')?.active && !state(card.executorSession)?.active);
  const next = await restart();
  assert.deepEqual(await next.command(answer), receipt);
  assert.equal(next.decisions.counts().total, 0);
  assert.equal(next.decisions.get(card.requestId)?.phase, 'observed');
  assert.equal(next.work.ledger.task(id).reports.length, 1);
  assert.equal(next.store.after(0, 256).filter((e) => e.event.type === 'input.answered').length, 1);
  assert.equal(next.messages.page('alice').messages.filter((m) => m.requestId === card.requestId).length, 1);
  assert.equal(next.inbox.page('test').items.filter((i) => !i.closed && i.kind === 'result').length, 1);
});

test('only dispatches provably unsent resume. Ordinary drafts stay paused, the pending Worker runs once', async (t) => {
  let blocked = true;
  const { original, task, restart, state } = lab(t, () => blocked);
  const id = task('deliver');
  const worker = original.work.ledger.member(original.work.ledger.task(id).executorId!).sessionId;
  await original.command({ sessionId: 'other', id: 'message', kind: 'message', text: 'draft' });
  await until(() => state(worker)?.waiting === 'memory' && state('other')?.waiting === 'memory');
  blocked = false;
  const app = await restart();
  await until(() => app.work.ledger.task(id).status === 'submitted');
  assert.equal(state('other')?.paused, true);
  assert.equal(state('other')?.loaded, false);
  assert.equal(state('other')?.queue.length, 1);
  assert.equal(
    app.store.after(0, 256).filter((e) => e.sessionId === worker && e.event.type === 'turn.started').length,
    1,
  );
});

for (const variant of ['decision', 'deferred'])
  test(`a crash between reserving a ${variant} reply and observing the native response requires reconciliation on the executor only`, async (t) => {
    const { original, task, restart, state } = lab(t);
    const id = task(variant);
    await until(() => original.decisions.counts().total === 1);
    const q = original.decisions.list('alice').items[0]!;
    if (variant === 'deferred') await until(() => !state(q.executorSession)?.active);
    const answer = {
      id: 'partial',
      kind: 'answer' as const,
      sessionId: 'alice',
      requestId: q.requestId,
      revision: q.revision,
      answer:
        q.request.kind === 'approval'
          ? { decision: 'accept' as const }
          : { answers: { [q.request.questions[0]!.id]: ['green'] } },
    };
    const before = original.inbox.page('viewer').items.find((i) => i.requestId === q.requestId)!;
    original.inbox.command('viewer', { kind: 'read', itemId: before.id, revision: before.revision });
    original.store.reserve(answer.id, q.executorSession, 'test');
    original.decisions.records.start(answer);
    const app = await restart();
    assert.equal(app.decisions.get(q.requestId)?.phase, 'uncertain');
    assert.equal(app.work.ledger.task(id).status, 'needs_check');
    assert.equal(app.work.ledger.task(id).pendingQuestions.length, 0);
    assert.equal(state(q.executorSession)?.followups.length, 0);
    assert.equal(state('alice')?.review, undefined);
    assert.ok(state(q.executorSession)?.review);
    assert.throws(() => app.store.reserve(answer.id, q.executorSession, 'test'), /receipt_uncertain/);
    assert.equal(app.store.after(0, 256).filter((e) => e.event.type === 'input.answered').length, 0);
    const alerts = app.inbox.page('viewer').items.filter((i) => i.requestId === q.requestId && i.notify);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]?.id, before.id);
    assert.notEqual(alerts[0]?.revision, before.revision);
    assert.throws(
      () => app.inbox.command('viewer', { kind: 'read', itemId: before.id, revision: before.revision }),
      /stale_inbox_item/,
    );
    const reviewId = state(q.executorSession)!.review!.id;
    assert.equal(alerts[0]?.reviewId, reviewId);
    assert.equal(app.inbox.page('viewer').items.filter((i) => i.reviewId === reviewId && i.notify).length, 1);
    const taskAlerts = () => app.inbox.page('viewer').items.filter((i) => i.taskId === q.taskId && i.notify);
    assert.deepEqual(
      taskAlerts().map((i) => i.id),
      [before.id],
    );
    assert.equal(taskAlerts()[0]?.sessionId, 'alice');
    await app.command({ kind: 'confirm', id: 'checked', sessionId: q.executorSession, reviewId });
    const verified = app.decisions.get(q.requestId)!;
    assert.equal(verified.phase, 'uncertain');
    assert.ok(verified.reviewedAt);
    assert.equal(app.decisions.outcomes('alice', q.taskId!)[0]?.reviewedAt, verified.reviewedAt);
    assert.equal(taskAlerts().length, 0);
    assert.ok(app.inbox.page('viewer').items.find((i) => i.id === before.id)?.closed);
    assert.equal(app.store.after(0, 256).filter((e) => e.event.type === 'input.answered').length, 0);
  });
