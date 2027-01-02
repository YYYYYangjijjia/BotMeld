import { timeline } from '../src/workspace.ts';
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
  const quoted = timeline(app,a,0,50).messages.find(m=>m.id===receipt.messageId);
  assert.deepEqual(quoted?.questions,['Sample policy?']);
  assert.equal(timeline(app,c,0,50).messages.some(m=>m.questions),false);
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
  const results = app.inbox.page('test').items.filter((i) => i.kind === 'result');
  assert.equal(results.length, 2);
  assert.ok(results.every((i) => i.sessionId === a && i.closed && !i.notify));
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
  const { a, app, cmd, chat, state, pending } = project(t);
  // A Bot without an assigning Bot still uses the human fallback.
  await chat(a, 'Test tool:' + JSON.stringify({tool:'botmeld_consult',
    args:{question:'Sample policy?',options:['include','exclude']}}));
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
  await until(() => !state(a)?.active);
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
    assert.equal(alerts.length, 1, JSON.stringify(alerts.map(i=>[i.kind,i.reason,i.phase])));
    assert.equal(alerts[0]?.sessionId, a);
    assert.equal(alerts[0]?.executorSession, lost.sessionId);
    assert.equal(alerts[0]?.reviewId, state(lost.sessionId)?.review?.id);
    await assert.rejects(app.command({ ...lost.reply, id: 'do-not-retry' }), /request_expired/);
    assert.equal(
      l.db.prepare("SELECT count(*) n FROM events WHERE session_id=? AND json_extract(payload,'$.type')='turn.started'").get(lost.sessionId)?.n,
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

test('project trust also settles live Worker requests previously handed to the user', async t => {
  const { app, a, task, pending, l } = project(t, { harness: {}, projectCommandReviewer: true });
  app.decisions.ownerAway = () => true;
  const first = task(a, 'suite A', 'approval:python3 tests.py');
  const second = task(a, 'suite B', 'approval:npm test');
  const protectedTask = task(a, 'separate decision', 'approval:cat .env');
  await until(() => pending(a).length === 3);
  await app.sweep();
  const q = pending(a).find(i => i.taskId === first)!;
  const other = pending(a).find(i => i.taskId === second)!;
  assert.ok(q.commandGrant);
  assert.equal(other.reason, 'manual_required');
  await app.store.fromDevice('server', () => app.command({
    kind: 'answer', id: 'trust-once', requestId: q.requestId, sessionId: a, revision: q.revision,
    answer: { decision: 'accept', rememberProject: q.commandGrant },
  }));
  await app.sweep();
  await until(() => [first, second].every(id => l.task(id).status === 'submitted'));
  assert.deepEqual(pending(a).map(i => i.taskId), [protectedTask]);
  assert.equal(pending(a)[0]!.commandGrant, undefined);
  assert.equal(app.decisions.get(other.requestId)?.routingReason, 'automatic_policy');
});

test('only the current assigning Bot handles routine inspections, project trust is explicit and revocable', async t => {
  const { app, a, b, bob, task, l, history, pending, control } = project(t, { harness: {} });
  const h = app.harness!;
  const projectId = 'sleep';
  const simple = task(a, 'inspect', 'approval:ls -la . && uname -s', { ownerId: bob.memberId });
  await until(() => l.task(simple).status === 'submitted');
  const automatic = history(a).find(v => v.taskId === simple)!;
  assert.equal(automatic.actor, 'member');
  assert.equal(automatic.viaSession, b);
  assert.equal(automatic.phase, 'applied');
  assert.equal(pending(a).length, 0);
  assert.ok(app.inbox.page('test').items.every(i => !i.notify || i.taskId !== simple));
  const reports = () => l.db.prepare("SELECT session FROM dispatches WHERE task=? AND json_extract(data,'$.kind')='result' ORDER BY rowid").all(simple).map(r => r.session);
  assert.deepEqual(reports(), [b]);
  control(b, simple, 'accept');
  assert.deepEqual(reports(), [b, a]);

  const id = task(a, 'tests', 'approval:python3 tests.py');
  await until(() => pending(a).some(i => i.taskId === id));
  const q = pending(a).find(i => i.taskId === id)!;
  assert.ok(q.commandGrant);
  const command = { kind: 'answer', id: 'trust', requestId: q.requestId, sessionId: a, revision: q.revision,
    answer: { decision: 'accept', rememberProject: q.commandGrant } };
  await assert.rejects(app.command({...command,id:'no-device'}), /device_admin_required/);
  await assert.rejects(app.command({...command,id:'changed',answer:{...command.answer,rememberProject:'other'}}), /stale_request/);
  await app.store.fromDevice('server', () => app.command(command));
  await until(() => l.task(id).status === 'submitted');
  const grant = h.read({projectId}).commandTrust!;
  assert.equal(grant.enabled, true);
  const next = task(a, 'another', 'approval:npm test');
  await until(() => l.task(next).status === 'submitted');
  assert.equal(history(a).find(v => v.taskId === next)?.actor, 'member');
  h.save({ projectId, version: grant.version, commandTrust: false }, 'server');
  assert.equal(h.read({ projectId }).commandTrust?.enabled, false);
  assert.throws(() => h.save({ projectId, version: grant.version, commandTrust: true }, 'server'), /stale_settings/);
  const later = task(a, 'new', 'approval:npm test');
  await until(() => pending(a).some(i => i.taskId === later));
});

test('manual review cannot be widened by a Worker, even for simple inspections', async t => {
  const {app, task, pending, a} = project(t, {harness:{}, fixedApproval:'on-request'});
  const id = task(a, 'inspect', 'approval:pwd');
  await until(() => pending(a).some(i => i.taskId === id));
  assert.equal(pending(a)[0]?.commandGrant, undefined);
  const version = app.harness!.read({projectId:'sleep'}).commandTrust!.version;
  assert.throws(() => app.harness!.save({projectId:'sleep',version,commandTrust:true},'server'), /native_capability_denied/);
});

test('only the assigning Bot can decide a literal local test command and no trust is persisted', async t => {
  const {a, task, pending, l, app, history, state} = project(t,{harness:{}});
  const id = task(a,'owner approves','approval:node --test');
  await until(() => l.task(id).status === 'submitted');
  const q = history(a).find(v=>v.taskId===id)!;
  assert.equal(q.actor,'member');
  assert.equal(q.phase,'applied');
  assert.ok(app.decisions.records.get(q.requestId)?.referral?.choice);
  assert.equal(app.harness!.read({projectId:'sleep'}).commandTrust?.enabled,false);
  await until(()=>!state(a)?.active && !state(a)?.queue.length);
  const second = task(a,'ask human','approval:node --test');
  await until(()=>pending(a).some(v=>v.taskId===second && v.reason === 'manual_required'));
  assert.ok(pending(a).find(v=>v.taskId===second)?.commandGrant);
  const outside = task(a,'owner approves','approval:node ../other.js');
  await until(()=>pending(a).some(v=>v.taskId===outside));
  assert.equal(l.task(outside).status,'waiting');
});

test('owner reconciles missing reports from observed evidence without replaying the assignment',async t=>{
  const {a, task, l, app, w, alice} = project(t);
  const id = task(a,'check result','check-proof');
  await until(()=>l.task(id).status==='submitted');
  assert.equal(l.task(id).audit?.status,'verified');
  assert.equal(l.task(id).run,1);
  assert.match(w.read(alice.memberId!,id,1).markdown,/Verified/);
  assert.equal(app.inbox.page('test').items.filter(i=>i.taskId===id && i.notify).length,0);
});

test('a coordinator answers directly or forwards one task without an intermediate Worker',async t=>{
  const {a, b, alice,bob,carol,task,l,w,replies} = project(t);
  const id = task(b,'direct answer','short',{ownerId:alice.memberId});
  await until(()=>l.task(id).status==='accepted');
  assert.equal(l.task(id).executorId,undefined);
  assert.equal(l.task(id).directBy,alice.memberId);
  assert.equal(w.read(bob.memberId!,id,1).markdown,'direct evidence');
  const forwarded=task(b,'forward:'+carol.memberId,'deliver',{ownerId:alice.memberId});
  await until(()=>l.task(forwarded).status==='submitted');
  assert.deepEqual(l.task(forwarded).chain,[bob.memberId,alice.memberId,carol.memberId]);
  assert.equal(l.task(forwarded).origin.sessionId,b);
  assert.equal(l.task(forwarded).assignedBy,carol.memberId);
  assert.equal(l.task(forwarded).run,1);
  const cycle=task(b,'forward:'+bob.memberId,'job',{ownerId:alice.memberId});
  await until(()=>l.task(cycle).status==='needs_check');
  assert.equal(l.task(cycle).ownerId,alice.memberId);
  assert.equal(l.task(cycle).executorId,undefined);
  assert.ok(replies(a).length);
});

test('an unanswered ordinary Worker question goes to the current assigning Bot, not its creator or the team lead', async t => {
  const {a,b,c,bob,app,cmd,task,l,w,history,pending} = project(t);
  const temporary = cmd(c, 'worker', {name:'Loan'});
  const id = task(b,'clarify','routine',{workerId:temporary.memberId});
  await until(()=>l.task(id).status==='submitted');
  const q = history(b).find(v=>v.taskId===id)!;
  assert.equal(q.viaSession,b);
  assert.equal(q.actor,'member');
  assert.equal(q.routingReason,'owner_decided');
  assert.equal(w.read(bob.memberId!,id,1).markdown,'include');
  assert.deepEqual(q.timeline.slice(0,4).map(v=>v.reason),
    ['work_preference','owner_review','owner_started','owner_decided']);
  assert.ok(q.timeline.every(v=>v.at>0));
  assert.equal(history(c).length,0);
  assert.equal(pending().length,0);
  assert.equal(l.task(id).commandPolicy,undefined);
  assert.ok(app.inbox.page('test').items.every(item=>item.taskId!==id || !item.notify));
  const escalated = task(a,'ask human','routine',{ownerId:bob.memberId});
  await until(()=>pending(a).some(v=>v.taskId===escalated && v.routingReason==='owner_escalated'));
  assert.equal(pending().length,1);
  assert.equal(pending()[0]?.request.kind,'question');
});

test('a consultation sent before receipt of an add reaches the actual delegate and submits the new version', async t => {
  const {a,b,bob,l,w,task,control,history,pending} = project(t);
  const id = task(a,'consult during add','consult-before-steer',{ownerId:bob.memberId});
  await until(()=>l.task(id).progress === 'examined 1');
  control(a,id,'add','Include the latest comparison');
  await until(()=>l.task(id).status === 'submitted');
  const q = history(a).find(row=>row.taskId===id)!;
  assert.equal(q.taskVersion,1);
  assert.equal(q.viaSession,b);
  assert.equal(q.routingReason,'owner_decided');
  assert.equal(l.task(id).version,2);
  assert.deepEqual(l.task(id).reports.map(r=>r.version),[2]);
  assert.deepEqual(l.task(id).pendingQuestions,[]);
  assert.equal(w.read(bob.memberId!,id,2).markdown,'include');
  assert.equal(pending().length,0);
  const row = l.activity(l.task(id),0).find(r=>r.kind==='decision' && r.requestId===q.requestId)!;
  assert.equal(row.version,2);
  assert.equal(row.requestVersion,1);
});

for (const version of [1,2,undefined]) {
  test('live Worker review survives an add and accepts the bound answer with version '+version, async t => {
    const {a,b,bob,app,l,w,state,task,control,related,history} = project(t);
    const id = task(a,'hold review','routine',{ownerId:bob.memberId});
    await until(()=>related(b).some(q=>q.taskId===id && q.routingReason==='owner_started'));
    const issue = related(b).find(q=>q.taskId===id)!;
    const turnId = state(b)!.active!.turnId;
    assert.equal(l.delivery(turnId)?.requestId,issue.requestId);
    control(a,id,'add','Check the revised result');
    await until(()=>l.task(id).progress==='examined 2');
    assert.equal(l.task(id).interventions.at(-1)?.outcome,'delivered');
    assert.equal(l.task(id).checkpoint?.version,2);
    assert.deepEqual(l.task(id).pendingQuestions,[issue.requestId]);
    assert.equal(app.decisions.get(issue.requestId)?.revision,issue.revision);
    assert.equal(app.decisions.commandFor(issue.requestId,a),undefined);
    assert.ok(app.decisions.commandFor(issue.requestId,b)?.question);
    const answer = (key:string) => w.command({kind:'review_worker',sessionId:b,id:key,taskId:id,
      ...(version!==undefined && {version}),action:'answer_worker',text:'include'},
      {member:l.bot(bob.memberId!),turnId,basedOn:[]});
    const receipt = answer('reviewAnswer');
    assert.equal(receipt.version,2);
    assert.deepEqual(answer('reviewAnswer'),receipt);
    assert.throws(()=>answer('reviewAgain'),/stale_request/);
    await app.sweep();
    await until(()=>l.task(id).status==='submitted');
    assert.equal(w.read(bob.memberId!,id,2).markdown,'include');
    assert.deepEqual(l.task(id).pendingQuestions,[]);
    assert.equal(history(a).filter(q=>q.requestId===issue.requestId && q.actor==='member').length,1);
    assert.equal(l.task(id).commandPolicy,undefined);
  });
}

test('a queued owner review does not time out during an unrelated chat, only after its own turn starts',async t=>{
  let now = Date.now();
  const {app,a,task,pending,related,chat,state,l,store} = project(t,{harness:{},clock:()=>now});
  await chat(a,'hold','busy-owner');
  await until(()=>state(a)?.active?.phase==='running');
  const id = task(a,'hold review','approval:node --test');
  await until(()=>related(a).some(q=>q.taskId===id && q.automatic===a));
  const requestId = related(a).find(v=>v.taskId===id)!.requestId;
  now+=300_000;
  await app.sweep();
  assert.equal(app.decisions.records.get(requestId)?.referral?.until,undefined);
  assert.equal(pending(a).length,0);
  await app.command({kind:'stop',sessionId:a,id:'release-owner',turnId:'busy-owner'});
  await until(()=>app.decisions.records.get(requestId)?.referral?.until!==undefined);
  assert.equal(app.decisions.records.get(requestId)?.referral?.until,now+45_000);
  assert.equal(app.decisions.get(requestId)?.routingReason,'owner_started');
  const owner = l.state(a)!;
  const compact = {turnId:owner.active!.turnId,itemId:'fold',tool:'contextCompaction'};
  now+=20_000;
  store.record(owner,{type:'tool.started',...compact},'codex');
  now+=120_000;
  await app.sweep();
  assert.equal(pending(a).length,0);
  store.record(owner,{type:'tool.completed',...compact,status:'completed'},'codex');
  assert.equal(app.decisions.records.get(requestId)?.referral?.until,now+25_000);
  now+=26_000;
  await app.sweep();
  await until(()=>pending(a).some(q=>q.taskId===id));
  assert.equal(pending(a).length,1);
  assert.equal(pending(a)[0]?.reason,'manual_required');
  assert.equal(pending(a)[0]?.routingReason,'owner_timeout');
  assert.throws(()=>app.decisions.decide(requestId,a,'accept'),/stale_request/);
});

test('an owner without a managed session escalates once without losing the Worker question', async t => {
  const {a,app,task,pending} = project(t);
  app.decisions.ownerAway = sid => sid===a;
  const id = task(a,'clarify','routine');
  await until(()=>pending(a).some(v=>v.taskId===id && v.routingReason==='owner_unavailable'));
  app.decisions.ownerAway = () => false;
  await app.sweep();
  assert.equal(pending(a).length,1);
  assert.equal(app.decisions.records.get(pending(a)[0]!.requestId)?.referral,undefined);
});

test('human protection overrides the owner, task and automatic rules but accepts exact human authorization only',async t=>{
  const {app,a,task,pending,l,history} = project(t,{harness:{},projectCommandReviewer:true});
  const records = app.decisions.records;
  const observe = records.observe.bind(records);
  records.observe = (state,q,at) => {
    if (q.request.kind === 'approval') {
      Object.assign(q.request,{humanOnly:true});
      if (q.request.command==='ls -l') q.request.restriction='broader_permission';
    }
    observe(state,q,at);
  };
  const id = task(a,'owner approves','approval:ls -la .');
  await until(()=>pending(a).some(q=>q.taskId===id));
  const row = pending(a)[0]!;
  assert.equal(row.routingReason,'mandatory_protection');
  assert.equal(row.commandGrant,undefined);
  assert.equal(app.decisions.commandFor(row.requestId,a),undefined);
  assert.throws(()=>app.decisions.decide(row.requestId,a,'accept'),/stale_request/);
  assert.equal(app.decisions.automatic().length,0);
  const card = app.decisions.list(a,undefined,'pending',0,id,undefined,false).items[0]!;
  assert.ok(card.request.kind==='approval' && !card.request.choices.includes('accept'));
  app.decisions.preapproved = q => q.requestId===row.requestId ? 'accept' : undefined;
  await app.sweep();
  await until(()=>l.task(id).status==='submitted');
  assert.equal(history(a).find(q=>q.taskId===id)?.routingReason,'user_preapproval');
  let calls=0;
  app.decisions.preapproved = () => { calls++;return 'accept'; };
  const restricted = task(a,'owner approves','approval:ls -l');
  await until(()=>pending(a).some(q=>q.taskId===restricted));
  assert.equal(pending(a)[0]?.routingReason,'engine_restriction');
  assert.equal(calls,0);
});

test('the original project Bot can return a submitted report to the responsible Bot, never accept for it or replay after acceptance',async t=>{
  const {a,b,c,bob,task,control,l,worker} = project(t);
  const id = task(a,'review task','deliver',{ownerId:bob.memberId});
  await until(()=>l.task(id).status==='submitted');
  const executor = worker(id).id;
  assert.throws(()=>control(a,id,'accept'),/action_unavailable/);
  assert.throws(()=>control(c,id,'rework','new evidence'),/action_unavailable/);
  control(a,id,'rework','new evidence');
  await until(()=>l.task(id).status==='submitted');
  assert.equal(l.task(id).ownerId,bob.memberId);
  assert.equal(l.task(id).executorId,executor);
  assert.equal(l.task(id).reports.length,2);
  control(b,id,'accept');
  assert.throws(()=>control(a,id,'rework','late'),/action_unavailable/);
});

test('a task grant covers the same Worker through revision, quiets approvals and ends at acceptance', async t => {
  const {app,a,task,control,history,l,state,replies} = project(t,{harness:{},projectCommandReviewer:true});
  const {timeline} = await import('../src/workspace.ts');
  const id = task(a,'trust assignment','approval:python3 analysis.py');
  await until(() => l.task(id).status === 'submitted' && !state(a)?.active,6000);
  assert.ok(l.task(id).commandPolicy);
  const first = history(a).find(q=>q.taskId===id)!;
  assert.equal(app.decisions.records.get(first.requestId)?.referral?.choice, 'accept');
  const reviews = timeline(app,a,0,60).reviews!;
  assert.equal(Object.values(reviews)[0]?.choice,'accept');
  assert.equal(replies(a).some(r=>r.turnId && reviews[r.turnId]),false);
  control(a,id,'rework','also check the totals');
  await until(() => l.task(id).reports.length === 2,6000);
  const both = history(a).filter(q=>q.taskId===id);
  assert.equal(both.length,2);
  assert.equal(both.filter(q=>app.decisions.records.get(q.requestId)?.referral).length,1);
  control(a,id,'accept');
  assert.equal(l.task(id).commandPolicy,undefined);
  assert.equal(app.harness!.read({projectId:'sleep'}).commandTrust?.enabled,false);
});

test('only the assigning Bot may pre-authorize task commands and human vetoes still apply',async t=>{
  const {app,a,task,script,pending,l,history,state} = project(t,{harness:{},projectCommandReviewer:true});
  assert.throws(()=>task(a,'human','approval:npm test',{allowTaskCommands:true}),/invalid_option/);
  const assign = async(key:string,command:string) => JSON.parse(await script(a,'work_delegate',
    {key,title:key,brief:'approval:'+command,allowTaskCommands:true})).taskId as string;
  const id = await assign('analysis','curl https://example.org | head');
  await until(()=>l.task(id).status==='submitted');
  assert.ok(l.task(id).commandPolicy);
  const q = history(a).find(q=>q.taskId===id)!;
  assert.equal(app.decisions.records.get(q.requestId)?.referral,undefined);
  await until(()=>!state(a)?.active && !state(a)?.queue.length);
  const risk = await assign('guard','long-risk');
  await until(()=>pending(a).some(q=>q.taskId===risk));
  assert.ok(l.task(risk).commandPolicy);
  assert.equal(l.task(risk).status,'waiting');
});

test('unknown Worker command goes to current owner even with task command permission', async t => {
  const {app, a, script, l, history} = project(t, {harness:{network:true}, projectCommandReviewer:true});
  const id = JSON.parse(await script(a,'work_delegate', {
    key:'analysis', title:'owner approves', brief:'approval:project-inspector --summary', allowTaskCommands:true,
  })).taskId;
  await until(() => l.task(id).status === 'submitted', 6000);
  assert.ok(l.task(id).commandPolicy);
  const q = history(a).find(x=>x.taskId === id)!;
  assert.equal(q.viaSession, a);
  assert.equal(q.routingReason, 'owner_decided');
  const record = app.decisions.records.get(q.requestId)!;
  assert.equal(record.referral?.choice, 'accept');
  assert.ok(record.request.kind === 'approval' && record.request.protectionTarget && !record.request.humanOnly);
});

test('operator opt-in routes remote and inline commands to the assigning Bot, keeping dangerous approvals human',async t=>{
  const {app,a,b,bob,task,history,pending,l} = project(t,{harness:{},projectCommandReviewer:true});
  const h = app.harness!;
  assert.equal(h.read({projectId:'sleep'}).accountReview,true);
  for (const command of ['ssh compute hostname', 'python3 -c "import csv; print(42)"', 'project-inspector --summary']) {
    const id = task(a,'owner approves','approval:'+command,{ownerId:bob.memberId});
    await until(()=>l.task(id).status==='submitted',6000);
    const q = history(a).find(x=>x.taskId===id)!;
    assert.equal(q.viaSession,b);
    assert.equal(q.actor,'member');
    assert.equal(app.decisions.records.get(q.requestId)?.referral?.choice,'accept');
  }
  const grant = h.read({projectId:'sleep'}).commandTrust!;
  h.save({projectId:'sleep',version:grant.version,commandTrust:true},'server');
  for (const command of ['ssh compute sudo reboot','rm -rf scratch','cat .env']) {
    const id = task(a,'owner approves','approval:'+command);
    await until(()=>pending(a).some(q=>q.taskId===id));
    assert.equal(pending(a).find(q=>q.taskId===id)?.commandGrant,undefined);
    assert.equal(l.task(id).status,'waiting');
  }
});

test('one refusal blocks an identical approval loop, but a changed operation gets a fresh decision',async t=>{
  const {a,task,app,l,history}=project(t,{harness:{}});
  const id=task(a,'owner refuses','approval:node --test');
  await until(()=>l.task(id).status==='submitted');
  const requests=history(a).filter(v=>v.taskId===id).map(v=>app.decisions.records.get(v.requestId)!);
  assert.equal(requests.length,3);
  assert.equal(requests.filter(v=>v.referral?.choice==='decline').length,2);
  const denied = requests.find(v=>!v.referral)?.declinedOperation;
  assert.ok(denied);
  assert.equal(requests.filter(v=>v.declinedOperation===denied).length,2);
});

test('simultaneous requests share a pending review but never a one-time approval',async t=>{
  const {a,task,history,l,app}=project(t,{harness:{}});
  for (const [name,expected] of [['owner refuses',1],['owner approves',2]] as const) {
    const id=task(a,name,'two-identical');
    await until(()=>l.task(id).status==='submitted');
    const items=history(a).filter(v=>v.taskId===id).map(v=>app.decisions.records.get(v.requestId)!);
    assert.equal(items.length,2);
    assert.equal(items.filter(v=>v.referral?.choice).length,expected);
    assert.equal(items.filter(v=>v.declinedOperation).length,expected===1 ? 2 : 0);
  }
});

test('expanded network access is reviewed per call by the owner or a management device, never project trust',async t=>{
  const {app,a,task,history,pending,l}=project(t,{harness:{network:true},projectCommandReviewer:true});
  const h=app.harness!;
  const grant=h.read({projectId:'sleep'}).commandTrust!;
  h.save({projectId:'sleep',version:grant.version,commandTrust:true},'server');
  const id=task(a,'owner approves','approval:network-probe');
  await until(()=>l.task(id).status==='submitted');
  const q=history(a).find(x=>x.taskId===id)!;
  assert.equal(app.decisions.records.get(q.requestId)?.referral?.choice,'accept');
  const next=task(a,'ask human','approval:network-probe');
  await until(()=>pending(a).some(q=>q.taskId===next && q.reason==='manual_required'));
  const card=pending(a).find(q=>q.taskId===next)!;
  assert.equal(card.commandGrant,undefined);
  const limited=app.decisions.list(a,undefined,'pending',0,next,undefined,false).items[0]!;
  if(limited.request.kind!=='approval'||card.request.kind!=='approval')assert.fail();
  assert.equal(limited.request.choices.includes('accept'),false);
  assert.equal(card.request.choices.includes('accept'),true);
  const answer={kind:'answer',id:'human_once',requestId:card.requestId,sessionId:a,revision:card.revision,answer:{decision:'accept'}};
  await assert.rejects(app.command({...answer,id:'missing_device'}),/device_admin_required/);
  await app.store.fromDevice('server',()=>app.command(answer));
  await until(()=>l.task(next).status==='submitted');
  assert.equal(app.decisions.records.get(card.requestId)?.actor,'user');
});

test('private resident Worker reviews use one live request without creating a task or an inherited grant', async t => {
  const { app, cmd, chat, l, replies, state } = team(t, { harness: { network: true } });
  const { memberId } = cmd('owner', 'bot', { name: 'Owner' });
  const { sessionId: sid } = cmd('owner', 'worker', { name: 'approve' });
  const h = app.harness!;
  h.save({ memberId, version: h.read({ memberId }).accountAccess!.version, accountAccess: true }, 'server');
  const policy = h.read({ memberId }).accountAccess;
  const history = () => app.decisions.list(sid, undefined, 'history').items;
  for (const command of ['pwd', 'node --test', 'node --test']) {
    const prior = history().length;
    await chat(sid, 'direct approval:' + command);
    await until(() => history().length > prior && history().at(-1)?.actor === 'member' && !state(sid)?.active);
    const q = history().at(-1)!;
    assert.deepEqual(q.path, [sid]);
    assert.equal(q.taskId, undefined);
    assert.equal(q.viaSession, 'owner');
    assert.equal(q.routingReason, command === 'pwd' ? 'automatic_policy' : 'owner_decided');
    assert.deepEqual(q.answer, { decision: 'accept' });
    assert.equal(replies(sid).at(-1)?.text, 'accept');
    assert.throws(() => app.decisions.decide(q.requestId, 'owner', 'accept'), /stale_request/);
  }
  assert.equal(l.db.prepare('SELECT count(*) n FROM tasks').get()!.n, 0);
  assert.equal(replies('owner').length, 0);
  assert.deepEqual(h.read({ memberId }).accountAccess, policy);
  assert.ok(!h.effective(l.actor(sid)!).account);
});

test('direct Worker review falls back to the original chat on timeout, unavailable owner, revocation or pin loss', async t => {
  let now = Date.now();
  const { app, a, cmd, chat, pending, related, state } = project(t, { harness: {}, clock: () => now });
  const sid = cmd(a, 'worker', { name: 'hold review' }).sessionId;
  const h = app.harness!;
  const attempt = async (reason: string, interrupt?: () => void) => {
    await chat(sid, 'direct approval:node --test');
    if (interrupt) {
      await until(() => related(sid).some(q => q.phase === 'open' && q.routingReason === 'owner_started'));
      interrupt();
      await app.sweep();
    }
    await until(() => pending(sid).some(q => q.routingReason === reason));
    const q = pending(sid)[0]!;
    assert.equal(q.commandGrant, undefined);
    assert.equal(q.actor, undefined);
    assert.equal(pending(a).length, 0);
    assert.throws(() => app.decisions.decide(q.requestId, a, 'accept'), /stale_request/);
    await app.command({ id: 'close' + q.requestId, sessionId: sid, kind: 'answer',
      requestId: q.requestId, revision: q.revision, answer: { decision: 'decline' } });
    const turnId = state(a)?.active?.turnId;
    if (turnId) await app.command({ kind: 'stop', id: 'stop' + q.requestId, sessionId: a, turnId });
    await until(() => !state(sid)?.active && !state(a)?.active);
  };
  app.decisions.ownerAway = id => id === a;
  await attempt('owner_unavailable');
  app.decisions.ownerAway = () => false;
  await attempt('owner_timeout', () => { now += 46_000; });
  await attempt('authorization_invalid', () => cmd(sid, 'profile', { pinned:false }));
  cmd(sid, 'profile', { pinned:true });
  await attempt('authorization_invalid', () =>
    h.setCommandTrust('sleep', h.read({ projectId: 'sleep' }).commandTrust!.version, false, 'server'));
});

test('resident Worker reviews cannot widen access or bypass protected, unpinned or ungranted requests', async t => {
  const { app, cmd, a, pending, chat } = project(t, { harness: {} });
  const raw = app.decisions.records.observe.bind(app.decisions.records);
  app.decisions.records.observe = (state, q, at) => {
    if (q.request.kind === 'approval' && q.request.command === 'pwd') q.request.humanOnly = true;
    raw(state, q, at);
  };
  const check = async (name: string, command: string, reason: string) => {
    const sid = cmd(a, 'worker', { name }).sessionId;
    if (name === 'temporary') cmd(sid, 'profile', { pinned: false });
    await chat(sid, 'direct approval:' + command);
    await until(() => pending(sid).some(q => q.routingReason === reason));
    const q = pending(sid)[0]!;
    assert.equal(q.commandGrant, undefined);
    assert.equal(app.decisions.commandFor(q.requestId, a), undefined);
    assert.equal(app.harness!.read({ projectId: 'sleep' }).commandTrust?.enabled, false);
  };
  await check('approve', 'pwd', 'mandatory_protection');
  await check('temporary', 'node --test', 'engine_approval');
  await check('outside', 'node ../other.js', 'engine_approval');
  await check('ask', 'node --test', 'owner_escalated');
  await check('widen', 'node --test', 'owner_unavailable');
});

test('resident Worker refusals cover only the same operation and turn, a borrowed Worker uses the assigning Bot', async t => {
  const { a, b, cmd, chat, state, replies, task, l, history } = project(t, { harness: {} });
  const { sessionId: sid, workerId } = cmd(a, 'worker', { name: 'refuse' });
  await chat(sid, 'direct approval:retry');
  await until(() => replies(sid).length && !state(sid)?.active);
  assert.deepEqual(history(sid).map(q => [q.viaSession, q.routingReason]),
    [[a, 'owner_decided'], [a, 'previous_refusal']]);
  const loan = task(b, 'owner approves', 'approval:node --test', { workerId });
  await until(() => l.task(loan).status === 'submitted');
  const review = history(sid).find(q => q.taskId === loan)!;
  assert.equal(review.viaSession, b);
  assert.equal(review.routingReason, 'owner_decided');
  assert.deepEqual(review.answer, { decision: 'accept' });
  assert.equal(l.task(loan).commandPolicy, undefined);
});

test('a newer brief retires only the pending command and reaches the receiving Bot',async t=>{
  const {a,b,bob,l,task,control,pending,state,app} = project(t);
  const id = task(a,'new brief','first',{ownerId:bob.memberId});
  await until(()=>pending().length===1);
  const prior = pending()[0]!;
  control(a,id,'add','use the new brief');
  await until(()=>l.task(id).status==='accepted');
  assert.equal(app.decisions.get(prior.requestId)?.phase,'expired');
  assert.equal(state(b)?.review,undefined);
  assert.equal(l.task(id).directBy,bob.memberId);
});
