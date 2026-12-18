import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { until } from './util.ts';

function project(t: TestContext, options?: Parameters<typeof team>[1]) {
  const suite = team(t, options);
  const { cmd, app } = suite;
  const alice = cmd('admin', 'project', { name: 'Research', projectId: 'sleep' });
  const bob = cmd(alice.sessionId, 'bot', { name: 'Bob', projectId: 'sleep' });
  const carol = cmd(alice.sessionId, 'bot', { name: 'Carol', projectId: 'sleep' });
  const pending = (sid?: string) => app.decisions.list(sid).items;
  const related = (sid: string) => app.decisions.list(sid, undefined, 'related').items;
  const history = (sid: string) => app.decisions.list(sid, undefined, 'history').items;
  return {
    ...suite,
    alice,
    bob,
    carol,
    a: alice.sessionId,
    b: bob.sessionId,
    c: carol.sessionId,
    pending,
    related,
    history,
  };
}
test('Worker → Bob → Alice is one request per call, including approvals, with one shared history and explicit targets', async (t) => {
  const { a, b, c, bob, app, w, l, task, worker, chat, state, replies, pending, related, history } =
    project(t);
  const x = task(a, 'review', 'personal', { ownerId: bob.memberId });
  const y = task(a, 'export', 'decision', { ownerId: bob.memberId });
  await until(() => pending(a).length === 2 && !state(b)?.active && !state(b)?.queue.length);
  const from = worker(x).sessionId;
  assert.deepEqual(related(from)[0]?.path, [from, b, a]);
  assert.equal(pending(b).length, 0);
  assert.equal(related(b).length, 2);
  assert.equal(related(c).length, 0);
  const counts = app.decisions.counts();
  assert.equal(counts.sessions[a], 2);
  assert.equal(counts.sessions[b], undefined);
  assert.equal(counts.projects.sleep, 2);
  assert.equal(counts.total, 2);
  assert.equal(w.desk(bob.memberId!).members.filter((m) => m.role === 'worker' && m.visible).length, 0);
  assert.equal(w.detail(bob.memberId!, x).requests.length, 1);
  assert.equal(app.inbox.page('test').items.filter((i) => !i.closed).length, 2);
  const q = pending(a).find((i) => i.taskId === x)!;
  assert.equal(q.delegatedBy, bob.memberId);
  const r = pending(a).find((i) => i.taskId === y)!;
  if (r.request.kind !== 'approval') assert.fail('expected approval');
  assert.ok(r.request.detail.includes('echo test'));
  await app.command({ kind: 'release', id: 'free-bob', sessionId: b });
  await chat(a, '好的');
  await until(() => replies(a).some((m) => m.text === '好的'));
  assert.equal(state(b)?.loaded, false);
  assert.equal(pending(a).length, 2);
  const approval = {
    kind: 'answer',
    sessionId: a,
    requestId: r.requestId,
    revision: r.revision,
    answer: { decision: 'accept' },
  };
  await assert.rejects(app.command({ ...approval, id: 'wrong', sessionId: c }), /request_expired/);
  await assert.rejects(app.command({ ...approval, id: 'old', revision: 'different' }), /stale_request/);
  await assert.rejects(
    app.command({ kind: 'reply', id: 'not-approval', sessionId: a, requestId: r.requestId, text: '批准' }),
    /explicit_approval_required/,
  );
  const answer = {
    kind: 'reply',
    id: 'answer',
    sessionId: a,
    requestId: q.requestId,
    text: 'exclude and include an audit note',
  };
  const receipt = await app.command(answer);
  assert.deepEqual(await app.command(answer), receipt);
  assert.equal(receipt.received, true);
  assert.equal(receipt.sessionId, a);
  const inChat = app.messages.page(a).messages.filter((m) => m.requestId === q.requestId);
  assert.equal(inChat.length, 1);
  assert.equal(inChat[0]?.phase, 'reply');
  assert.equal(inChat[0]?.text, answer.text);
  assert.equal(inChat[0]?.id, receipt.messageId);
  await assert.rejects(
    app.command({ kind: 'withdraw', id: 'retract', sessionId: a, messageId: receipt.messageId, version: 1 }),
    /decision_recorded/,
  );
  await until(() => l.task(x).status === 'submitted');
  assert.match(w.read(bob.memberId!, x, 1).markdown, /audit note/);
  assert.equal(pending(a).length, 1);
  assert.equal(history(b).find((d) => d.taskId === x)?.viaSession, a);
  assert.ok(!app.messages.page(b).messages.some((m) => m.text.includes('audit note')));
  const first = await app.command({ ...approval, id: 'approval' });
  assert.deepEqual(await app.command({ ...approval, id: 'approval' }), first);
  await until(() => l.task(y).status === 'submitted');
  assert.equal(pending(a).length, 0);
  const approvalHistory = history(a).find((i) => i.requestId === r.requestId)!;
  assert.equal(approvalHistory.phase, 'applied');
  assert.deepEqual(
    approvalHistory.timeline.map((i) => i.phase),
    ['open', 'received', 'submitted', 'applied'],
  );
  assert.equal(approvalHistory.viaSession, a);
  assert.equal(approvalHistory.actor, 'user');
  const results = app.inbox.page('test').items.filter((i) => i.kind === 'result' && !i.closed);
  assert.equal(results.length, 2);
  assert.ok(results.every((i) => i.sessionId === a));
  assert.equal(app.decisions.counts().total, 0);
  assert.equal(state(b)?.loaded, false);
});

test('authorized standing answers are resolved at the nearest delegate. They cannot settle a human-only question', async (t) => {
  const { a, b, bob, app, cmd, task, l, w, worker, history, pending } = project(t);
  const rule = { question: 'Sample policy?', answer: 'include' };
  cmd(a, 'preference', rule);
  cmd(b, 'preference', { ...rule, answer: 'exclude' });
  const first = task(a, 'common', 'routine', { ownerId: bob.memberId });
  await until(() => l.task(first).status === 'submitted');
  assert.equal(w.read(bob.memberId!, first, 1).markdown, 'exclude');
  const answered = history(a)[0]!;
  assert.equal(answered.actor, 'member');
  assert.equal(answered.viaSession, b);
  assert.equal(pending().length, 0);
  const second = task(a, 'personal', 'personal', { ownerId: bob.memberId });
  await until(() => pending(a).length === 1);
  const raw = pending(a)[0]!;
  const direct = worker(second).sessionId;
  await app.command({
    id: 'reply',
    kind: 'reply',
    sessionId: direct,
    requestId: raw.requestId,
    text: 'user choice',
  });
  await until(() => l.task(second).status === 'submitted');
  assert.equal(history(a).find((q) => q.requestId === raw.requestId)?.viaSession, direct);
  assert.equal(l.task(second).reportTo.sessionId, a);
  assert.equal(w.read(bob.memberId!, second, 1).markdown, 'user choice');
  const status = w.detail(l.actor(a)!.id, second).outcomes;
  assert.equal(status[0]?.requestId, raw.requestId);
  assert.equal(status[0]?.actor, 'user');
  assert.doesNotMatch(JSON.stringify(status), /user choice|deviceId/);
  assert.equal(w.detail(bob.memberId!, second).outcomes[0]?.phase, status[0]?.phase);
  assert.equal(app.messages.page(a).messages.filter((m) => m.requestId === raw.requestId).length, 0);
  cmd(b, 'preference', { ...rule, answer: null });
  const third = task(a, 'parent', 'routine', { ownerId: bob.memberId });
  await until(() => l.task(third).status === 'submitted');
  assert.equal(w.read(bob.memberId!, third, 1).markdown, 'include');
});

test('two live questions require a target. Direct Bob or direct Worker is independent of avatar, pin and organization', async (t) => {
  const { a, b, app, cmd, task, chat, pending, related, worker } = project(t);
  const other = cmd(a, 'worker', { name: 'Loan' });
  const id = task(b, 'first', 'personal', { workerId: other.memberId });
  task(b, 'second', 'personal');
  await until(() => pending(b).length === 2);
  assert.equal(pending(a).length, 0);
  assert.deepEqual(related(other.sessionId)[0]?.path, [other.sessionId, b]);
  assert.equal(worker(id).creatorId !== worker(id).id, true);
  await assert.rejects(
    app.command({ sessionId: b, id: 'unclear', kind: 'reply', text: 'yes' }),
    /clarification_required/,
  );
  assert.equal(pending().length, 2);
  const q = pending(b)[0]!;
  await app.command({ sessionId: b, id: 'specific', kind: 'reply', requestId: q.requestId, text: 'include' });
  assert.equal(pending(b).length, 1);
  const manual = cmd(a, 'worker', { name: 'Manual' });
  await chat(manual.sessionId, 'dynamic');
  await until(() => pending(manual.sessionId).length === 1);
  assert.equal(pending(a).length, 0);
  assert.deepEqual(pending(manual.sessionId)[0]?.path, [manual.sessionId]);
  assert.equal(app.decisions.counts().projects.sleep, 2);
});

test('revocation reroutes an open approval without the global Bot, stale clicks cannot authorize a new grant', async (t) => {
  const { a, app, cmd, task, pending, state } = project(t);
  cmd('global', 'bot', { name: 'Global' });
  const grant = (mode: string) => cmd('global', 'access', { projectId: 'sleep', mode });
  grant('delegate');
  task('global', 'audit', 'decision', { projectId: 'sleep' });
  await until(() => pending('global').length === 1);
  const q = pending('global')[0]!;
  const approval = {
    kind: 'answer',
    sessionId: 'global',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'decline' },
  };
  grant('none');
  assert.equal(pending('global').length, 0);
  assert.equal(pending(a)[0]?.requestId, q.requestId);
  await assert.rejects(app.command({ ...approval, id: 'denied' }), /request_expired/);
  grant('delegate');
  await assert.rejects(app.command({ ...approval, id: 'regrant' }), /stale_request/);
  assert.equal(state(q.executorSession)?.active?.questions.length, 1);
  const latest = pending('global')[0]!;
  await app.command({ ...approval, revision: latest.revision, id: 'reject' });
  assert.equal(pending().length, 0);
});

test('a nonblocking Worker answer after its turn ends retains the original managed assignment', async (t) => {
  const { a, alice, app, w, l, task, pending, state, worker } = project(t);
  const id = task(a, 'later', 'deferred');
  await until(() => l.task(id).status === 'waiting' && !state(worker(id).sessionId)?.active);
  const q = pending(a)[0]!;
  assert.equal(q.via, 'message');
  await app.command({ kind: 'reply', id: 'later', requestId: q.requestId, sessionId: a, text: 'green' });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(l.task(id).run, 1);
  assert.match(w.read(alice.memberId!, id, 1).markdown, /green/);
  assert.equal(pending().length, 0);
});

test('approval TTL expires the original call, late clicks cannot approve a retry, and chat continues', async (t) => {
  let now = 10_000;
  const { a, app, task, control, l, pending, history, state, worker, replies, chat } = project(t, {
    clock: () => now,
    approvalTtlMs: 500,
  });
  const id = task(a, 'export', 'decision');
  await until(() => pending(a).length === 1);
  const q = pending(a)[0]!;
  const answer = {
    sessionId: a,
    kind: 'answer',
    requestId: q.requestId,
    revision: q.revision,
    answer: { decision: 'accept' },
  };
  assert.equal(q.expiresAt, now + 500);
  now += 500;
  assert.equal(pending(a).length, 0);
  await assert.rejects(app.command({ ...answer, id: 'late' }), /request_expired/);
  await app.sweep();
  await until(() => !state(worker(id).sessionId)?.active);
  assert.equal(history(a).find((r) => r.requestId === q.requestId)?.phase, 'expired');
  assert.equal(l.task(id).status, 'needs_check');
  await chat(a, 'unrelated');
  await until(() => replies(a).some((m) => m.text === 'unrelated'));
  const review = state(worker(id).sessionId)?.review;
  if (review)
    await app.command({ id: 'check', sessionId: worker(id).sessionId, kind: 'confirm', reviewId: review.id });
  control(a, id, 'resume');
  await until(() => pending(a).length === 1);
  const next = pending(a)[0]!;
  assert.notEqual(q.requestId, next.requestId);
  assert.notEqual(q.run, next.run);
  await assert.rejects(app.command({ ...answer, id: 'late-again' }), /request_expired/);
  await app.command({ ...answer, id: 'current', requestId: next.requestId, revision: next.revision });
  await until(() => l.task(id).status === 'submitted');
});

test('withdrawal, cancellation and a changed operation invalidate only matching approvals', async (t) => {
  const { a, app, task, pending, chat, control, history, state, worker, l } = project(t);
  const input = await chat(a, 'source');
  const one = task(a, 'old', 'decision', { basedOn: [{ messageId: input.id, version: 1 }] });
  const two = task(a, 'edit', 'decision');
  const three = task(a, 'cancel', 'decision');
  const four = task(a, 'current', 'decision');
  await until(() => pending().length === 4);
  const qs = pending();
  await app.command({ kind: 'withdraw', id: 'remove', sessionId: a, messageId: input.id, version: 1 });
  control(a, two, 'add', 'Only export aggregates');
  control(a, three, 'cancel');
  assert.deepEqual(
    pending().map((q) => q.taskId),
    [four],
  );
  for (const q of qs.filter((i) => i.taskId !== four)) {
    await assert.rejects(
      app.command({
        kind: 'answer',
        id: 'late' + q.requestId,
        sessionId: a,
        requestId: q.requestId,
        revision: q.revision,
        answer: { decision: 'accept' },
      }),
      /request_expired/,
    );
  }
  await until(() => [one, two, three].every((id) => !state(worker(id).sessionId)?.active));
  assert.equal(l.task(one).stale, true);
  assert.equal(l.task(two).status, 'needs_check');
  assert.equal(l.task(three).status, 'cancelled');
  assert.equal(history(a).filter((r) => r.phase === 'expired').length, 3);
  assert.equal(l.task(four).status, 'waiting');
});
test('three levels follow the actual assignment, never a dependency. A busy delegate and a busy origin do not gate a card', async (t) => {
  const { a, b, c, bob, carol, task, l, pending, app, chat, worker, control, state, w } = project(t);
  const upstream = task(c, 'unrelated', 'deliver');
  await until(() => l.task(upstream).status === 'submitted');
  control(c, upstream, 'accept');
  const parent = task(a, 'study', 'research', { ownerId: bob.memberId });
  await until(() => l.task(parent).status === 'running' && !state(b)?.active && !state(c)?.active);
  await chat(a, 'hold', 'busy-origin');
  await chat(b, 'hold', 'busy-middle');
  await until(() => [a, b].every((s) => state(s)?.active?.phase === 'running'));
  const child = task(b, 'audit', 'personal', {
    ownerId: carol.memberId,
    parentTaskId: parent,
    needs: [upstream],
  });
  assert.throws(
    () => task(c, 'loop', 'personal', { ownerId: bob.memberId, parentTaskId: child }),
    /delegation_cycle/,
  );
  await until(() => pending(a).length === 1);
  const q = pending(a)[0]!;
  assert.deepEqual(q.path, [worker(child).sessionId, c, b, a]);
  assert.equal(q.parentTaskId, parent);
  assert.equal(q.delegatedBy, carol.memberId);
  assert.equal(l.task(child).delegatedBy, bob.memberId);
  assert.equal(app.decisions.counts().projects.sleep, 1);
  await app.command({
    id: 'reply',
    kind: 'reply',
    sessionId: a,
    text: 'approved sample size',
    requestId: q.requestId,
  });
  await until(() => l.task(child).status === 'submitted');
  assert.equal(w.read(carol.memberId!, child, 1).markdown, 'approved sample size');
  assert.equal(state(a)?.active?.turnId, 'busy-origin');
  assert.equal(state(b)?.active?.turnId, 'busy-middle');
  assert.equal(l.task(child).reportTo.sessionId, a);
});

test('pause from Alice then reassign by Bob: a new execution needs a new human approval even with the same operation', async (t) => {
  const { a, b, c, bob, cmd, task, control, worker, state, l, pending, history, app } = project(t);
  const id = task(a, 'run', 'decision', { ownerId: bob.memberId });
  await until(() => pending(a).length === 1);
  const old = pending(a)[0]!;
  const original = worker(id);
  assert.throws(() => cmd(b, 'reassign', { taskId: id, version: 1 }), /pause_before_reassign/);
  assert.throws(() => control(c, id, 'pause'), /action_unavailable/);
  control(a, id, 'pause');
  await until(() => l.task(id).status === 'paused' && !state(original.sessionId)?.active);
  assert.throws(() => cmd(b, 'reassign', { taskId: id, version: 2, workerId: original.id }), /same_executor/);
  const newWorker = cmd(c, 'worker', { name: 'Replacement' });
  const changed = cmd(b, 'reassign', { taskId: id, version: 2, workerId: newWorker.memberId });
  assert.equal(changed.version, 3);
  await until(() => pending(a).length === 1);
  const current = pending(a)[0]!;
  assert.equal(current.taskId, id);
  assert.equal(current.run, 2);
  assert.deepEqual(current.path, [newWorker.sessionId, b, a]);
  assert.equal(history(a).find((q) => q.requestId === old.requestId)?.phase, 'expired');
  assert.equal(pending(c).length, 0);
  const approval = {
    kind: 'answer',
    answer: { decision: 'accept' },
    requestId: old.requestId,
    revision: old.revision,
  };
  await assert.rejects(app.command({ ...approval, sessionId: a, id: 'late' }), /request_expired/);
  await assert.rejects(
    app.command({
      ...approval,
      sessionId: original.sessionId,
      id: 'wrong',
      requestId: current.requestId,
      revision: current.revision,
    }),
    /request_expired/,
  );
  await app.command({
    ...approval,
    id: 'ok',
    sessionId: a,
    requestId: current.requestId,
    revision: current.revision,
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(l.task(id).run, 2);
  assert.equal(l.task(id).executorId, newWorker.memberId);
  assert.equal(l.task(id).reportTo.sessionId, a);
});

test('the delegated Bot can ask the original requester for clarification before a Worker exists', async (t) => {
  const { a, b, bob, pending, app, cmd, task, l } = project(t);
  const id = task(a, 'ask before assigning', 'deliver', { ownerId: bob.memberId });
  await until(() => pending(a).length === 1);
  const q = pending(a)[0]!;
  assert.deepEqual(q.path, [b, a]);
  assert.equal(q.taskId, id);
  assert.equal(l.task(id).executorId, undefined);
  assert.throws(() => cmd(b, 'assign', { taskId: id, version: 1 }), /answer_required/);
  await app.command({
    kind: 'reply',
    sessionId: a,
    id: 'answer',
    requestId: q.requestId,
    text: 'only the table',
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(l.task(id).pendingQuestions.length, 0);
  assert.equal(l.task(id).run, 1);
  assert.equal(l.task(id).origin.sessionId, a);
});

test('two callbacks on one parent item stay independent. The parent cannot certify a nested decision', async (t) => {
  const { a, alice, bob, carol, app, w, l, task, pending, history, worker } = project(t);
  const id = task(a, 'two requests', 'nested', { ownerId: bob.memberId });
  await until(() => pending(a).length === 2);
  const [left, right] = pending(a);
  assert.ok(left && right && left.request.kind === 'approval' && right.request.kind === 'approval');
  assert.notEqual(left.requestId, right.requestId);
  assert.equal(left.itemId, right.itemId);
  assert.ok(left.request.nested && right.request.nested);
  assert.doesNotMatch(JSON.stringify(pending(a)), /private-left|private-right/);
  assert.equal(app.decisions.counts().projects.sleep, 2);
  await app.command({
    kind: 'answer',
    id: 'right',
    requestId: right.requestId,
    revision: right.revision,
    sessionId: worker(id).sessionId,
    answer: { decision: 'decline' },
  });
  assert.deepEqual(
    pending(a).map((q) => q.requestId),
    [left.requestId],
  );
  assert.equal(l.task(id).status, 'waiting');
  await app.command({
    kind: 'answer',
    id: 'left',
    requestId: left.requestId,
    revision: left.revision,
    sessionId: a,
    answer: { decision: 'accept' },
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(w.read(alice.memberId!, id, 1).markdown, 'accept decline');
  assert.deepEqual(
    history(a).map((q) => q.phase),
    ['observed', 'observed'],
  );
  assert.equal(app.decisions.get(left.requestId)?.reason, 'parent_item_completed');
  assert.equal(
    w.detail(alice.memberId!, id).outcomes.find((i) => i.requestId === right.requestId)?.decision,
    'decline',
  );
  assert.deepEqual(w.detail(carol.memberId!, id).outcomes, []);
});

test('a reused native item ID with a different command does not prove execution of the approved action', async (t) => {
  const { a, app, l, task, pending } = project(t);
  const id = task(a, 'verify', 'mismatch');
  await until(() => pending(a).length === 1);
  const card = pending(a)[0]!;
  await app.command({
    kind: 'answer',
    id: 'test',
    sessionId: a,
    requestId: card.requestId,
    revision: card.revision,
    answer: { decision: 'accept' },
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(app.decisions.get(card.requestId)?.phase, 'observed');
  assert.equal(app.decisions.get(card.requestId)?.reason, 'unverified_target');
});

test('a nonblocking native hint cannot interrupt its parent or authorize a different binding', async (t) => {
  let now = 5000;
  const { a, app, l, chat, pending, state } = project(t, { clock: () => now });
  await chat(a, 'optional');
  await until(() => pending(a).length === 1);
  const q = pending(a)[0]!;
  now += 6000;
  await app.sweep();
  assert.equal(state(a)?.active?.turnId, q.turnId);
  assert.equal(pending(a)[0]?.available, true);
  const answer = {
    kind: 'answer',
    sessionId: a,
    requestId: q.requestId,
    revision: q.revision,
    answer: { answers: { color: ['green'] } },
  };
  const binding = l.state(a)!.binding!;
  const original = binding.nativeId;
  binding.nativeId = 'different-thread';
  assert.equal(app.decisions.counts().total, 0);
  await assert.rejects(app.command({ ...answer, id: 'wrong-thread' }), /request_expired/);
  binding.nativeId = original;
  await app.command({ ...answer, id: 'right-thread' });
  await until(() => !state(a)?.active);
});

test('revoking a standing preference during dispatch falls back to the same human card without a retry loop', async (t) => {
  const { a, app, cmd, l, task, pending } = project(t);
  const id = task(a, 'routine', 'routine');
  await until(() => pending().length === 1);
  const card = pending(a)[0]!;
  const change = (answer: string | null) => cmd(a, 'preference', { question: 'Sample policy?', answer });
  change('exclude');
  assert.equal(app.decisions.automatic().length, 1);
  // Between scheduling and the Worker's serialized request handler.
  queueMicrotask(() => change(null));
  await until(() => app.decisions.get(card.requestId)?.reason === 'manual_required');
  change('include');
  await app.sweep();
  assert.equal(app.decisions.automatic().length, 0);
  assert.equal(pending(a)[0]?.requestId, card.requestId);
  assert.equal(app.inbox.page('viewer').items.filter((i) => i.notify).length, 1);
  await app.command({
    kind: 'reply',
    sessionId: a,
    id: 'direct-choice',
    requestId: card.requestId,
    text: 'exclude',
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(app.decisions.get(card.requestId)?.actor, 'user');
});

test('an approval can only adopt a new task version after the engine actually received its new instruction', async (t) => {
  const { a, app, l, task, control, pending, history } = project(t);
  const before = task(a, 'first', 'approval-before-steer');
  const after = task(a, 'second', 'approval-after-steer');
  await until(() => l.task(before).progress && l.task(after).progress);
  for (const id of [before, after]) control(a, id, 'add', 'Limit the operation to anonymized data');
  await until(() => history(a).length === 2);
  const old = history(a).find((q) => q.taskId === before)!;
  const current = history(a).find((q) => q.taskId === after)!;
  assert.equal(old.taskVersion, 1);
  assert.equal(current.taskVersion, 2);
  assert.deepEqual(
    pending(a).map((q) => q.taskId),
    [after],
  );
  await assert.rejects(
    app.command({
      id: 'wrong-version',
      sessionId: a,
      kind: 'answer',
      requestId: old.requestId,
      revision: old.revision,
      answer: { decision: 'accept' },
    }),
    /request_expired/,
  );
  await app.command({
    id: 'valid',
    sessionId: a,
    kind: 'answer',
    requestId: current.requestId,
    revision: current.revision,
    answer: { decision: 'decline' },
  });
  await until(() => app.decisions.get(old.requestId)?.phase === 'expired');
  assert.equal(app.decisions.get(old.requestId)?.answer, undefined);
  assert.deepEqual(app.decisions.get(current.requestId)?.answer, { decision: 'decline' });
});

test('a refused asynchronous answer continues once under its original assignment. An ambiguous receipt stops only its lane', async (t) => {
  const { a, bob, app, l, task, pending, state, w, replies, chat } = project(t);
  const create = async (name: string) => {
    const id = task(a, name, 'async-running', { ownerId: bob.memberId });
    await until(() => pending(a).some((i) => i.taskId === id));
    const card = pending(a).find((i) => i.taskId === id)!;
    const reply = {
      kind: 'reply',
      sessionId: a,
      id: 'reply-' + name,
      requestId: card.requestId,
      revision: card.revision,
      text: name,
    };
    return { id, reply, card, sessionId: card.executorSession };
  };
  for (const name of ['rejected-answer', 'completion-first-rejected-answer']) {
    const refused = await create(name);
    const receipt = await app.command(refused.reply);
    assert.equal(receipt.turnId, refused.reply.id);
    assert.deepEqual(await app.command(refused.reply), receipt);
    await until(() => l.task(refused.id).status === 'submitted');
    assert.equal(l.task(refused.id).run, 1);
    assert.match(w.read(bob.memberId!, refused.id, 1).markdown, /rejected-answer/);
    assert.equal(app.decisions.get(refused.card.requestId)?.phase, 'observed');
    assert.equal(state(refused.sessionId)?.followups.length, 0);
    assert.ok(!app.decisions.get(refused.card.requestId)?.timeline.some((x) => x.phase === 'uncertain'));
  }
  for (const name of [
    'lost-answer',
    'completion-first-lost-answer',
    'ack-only',
    'completion-first-ack-only',
  ]) {
    const lost = await create(name);
    if (name === 'ack-only') await app.command(lost.reply);
    else await assert.rejects(app.command(lost.reply));
    await until(() => !state(lost.sessionId)?.loaded && state(lost.sessionId)?.review);
    assert.equal(state(lost.sessionId)?.followups.length, 0);
    assert.equal(l.task(lost.id).pendingQuestions.length, 0);
    assert.equal(l.task(lost.id).status, 'needs_check');
    assert.equal(app.decisions.get(lost.card.requestId)?.phase, 'uncertain');
    assert.equal(pending(a).length, 0);
    if (name === 'ack-only') assert.ok((await app.command(lost.reply)).received);
    else await assert.rejects(app.command(lost.reply));
    const alerts = app.inbox.page('viewer').items.filter((i) => i.taskId === lost.id && i.notify);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]?.sessionId, a);
    assert.equal(alerts[0]?.executorSession, lost.sessionId);
    assert.equal(alerts[0]?.reviewId, state(lost.sessionId)?.review?.id);
    await assert.rejects(app.command({ ...lost.reply, id: 'do-not-retry' }), /request_expired/);
    assert.equal(
      app.store.after(0, 256).filter((e) => e.sessionId === lost.sessionId && e.event.type === 'turn.started')
        .length,
      1,
    );
  }
  await chat(a, 'still available');
  await until(() => replies(a).some((m) => m.text === 'still available'));
  assert.equal(state(a)?.review, undefined);
});

test('revocation during a refused reply returns the same question to the authorized delegate without reusing the private answer', async (t) => {
  const { a, app, l, task, cmd, pending, state } = project(t);
  cmd('global', 'bot', { name: 'Global' });
  const grant = (mode: string) => cmd('global', 'access', { projectId: 'sleep', mode });
  grant('delegate');
  const id = task('global', 'review', 'async-running', { projectId: 'sleep' });
  await until(() => pending('global').length === 1);
  const q = pending('global')[0]!;
  const old = app.inbox.page('viewer').items.find((i) => i.requestId === q.requestId)!;
  app.inbox.command('viewer', { kind: 'read', itemId: old.id, revision: old.revision });
  const attempt = app.command({
    id: 'during',
    kind: 'reply',
    sessionId: 'global',
    requestId: q.requestId,
    revision: q.revision,
    text: 'revoke-while-sending',
  });
  await until(() => app.decisions.get(q.requestId)?.phase === 'received');
  grant('none');
  await assert.rejects(attempt, /invalid_params/);
  await until(() => pending(a).length === 1 && !state(q.executorSession)?.active);
  const fresh = pending(a)[0]!;
  assert.equal(fresh.requestId, q.requestId);
  assert.notEqual(fresh.revision, q.revision);
  assert.equal(fresh.answer, undefined);
  assert.equal(pending('global').length, 0);
  const alerts = app.inbox.page('viewer').items.filter((i) => i.requestId === q.requestId && i.notify);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.sessionId, a);
  assert.notEqual(alerts[0]?.revision, old.revision);
  await app.command({
    id: 'fresh',
    kind: 'reply',
    sessionId: a,
    requestId: q.requestId,
    revision: fresh.revision,
    text: 'new-answer',
  });
  await until(() => l.task(id).status === 'submitted');
  assert.equal(app.decisions.get(q.requestId)?.phase, 'observed');
  assert.equal(l.task(id).reports.length, 1);
});
