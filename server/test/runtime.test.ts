import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { unlinkSync, mkdtempSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { administrator } from '../src/devices.ts';
import { Store } from '../src/store.ts';
import { fixture, until } from './util.ts';

function create(t: TestContext, maxHosts = 4) {
  let now = 1_000_000,
    pressure = false;
  const clock = () => now;
  const opts = { launch: fixture, clock, maxHosts, pressure: () => pressure };
  const store = new Store(':memory:', workspaceKey(opts), clock);
  const app = new Runtime(store, opts);
  t.after(async () => {
    await app.shutdown();
    store.close();
  });
  const get = (id = 'a') => app.snapshot().sessions.find((s) => s.id === id);
  const events = () => store.after(0, 256);
  const send = (id: string, text: string, sessionId = 'a', role?: string) =>
    app.command({ kind: 'send', sessionId, id, text, role });
  const done = (id: string) =>
    events().some(({ event: e }) => e.type === 'turn.completed' && e.turnId === id);
  const wait = (id: string) => until(() => done(id));
  const tick = async (ms = 0) => {
    now += ms;
    await app.sweep();
  };
  const stress = (low = true) => {
    pressure = low;
  };
  const status = () => app.monitors.page(administrator).concurrency!;
  const resize = (limit: number) => {
    const { revision } = status();
    app.monitors.command(administrator, { kind: 'concurrency', id: 'resize' + revision, revision, limit });
  };
  return { app, store, get, events, send, wait, done, tick, stress, status, resize };
}

test('concurrent duplicate command, immutable ID and late events remain on the original turn', async (t) => {
  const { send, events, get, wait, app } = create(t);
  const requests = await Promise.all(Array.from({ length: 10 }, () => send('first', 'tools')));
  await wait('first');
  assert.deepEqual(requests[0], await send('first', 'tools'));
  await assert.rejects(send('first', 'different'), { code: 'command_id_conflict' });
  await send('second', 'late');
  await until(() => events().some((e) => e.event.type === 'tool.delta' && e.event.text === 'delayed'));
  assert.equal(get()?.active?.turnId, 'second');
  assert.equal(events().filter((e) => e.event.type === 'turn.completed').length, 1);
  assert.equal(events().filter((e) => e.event.type === 'host.ready').length, 1);
  assert.ok(
    events().some(({ event: e }) => e.type === 'tool.delta' && e.text === 'delayed' && e.turnId === 'first'),
  );
  await assert.rejects(app.command({ id: 'old', sessionId: 'a', kind: 'stop', turnId: 'first' }), {
    code: 'stale_turn',
  });
  await app.command({ id: 'steer', sessionId: 'a', kind: 'steer', turnId: 'second', text: 'correction' });
  await wait('second');
  assert.doesNotMatch(JSON.stringify([app.snapshot(), events()]), /PRIVATE|local-|turn-/);
  events().forEach(({ seq, at }, i) => {
    assert.equal(seq, i + 1);
    assert.equal(at, 1_000_000);
  });
});

test('two hosts remain independently controllable, pending questions survive pressure; one decision wins', async (t) => {
  const { app, get, wait, send, tick, stress, events } = create(t);
  await Promise.all([send('A', 'ask'), send('B', 'hold', 'b', 'worker')]);
  await until(() => get()?.active?.questions.length && get('b')?.active?.phase === 'running');
  stress();
  await tick(700_000);
  assert.ok(get('b')?.loaded && get()?.loaded);
  const stop = { kind: 'stop', id: 'stop', sessionId: 'b', turnId: 'B' };
  const result = await app.command(stop);
  assert.equal(result.stop?.model, 'interrupted');
  assert.deepEqual(result, await app.command(stop));
  assert.ok(!get('b')?.loaded && !get('b')?.review);
  const requestId = get()?.active?.questions[0]!.requestId;
  const answers = await Promise.allSettled(
    ['yes', 'no'].map((id, i) =>
      app.command({
        id,
        kind: 'answer',
        sessionId: 'a',
        requestId,
        answer: { answers: { color: [i ? 'green' : 'blue'] } },
      }),
    ),
  );
  assert.deepEqual(
    answers.map((e) => e.status),
    ['fulfilled', 'rejected'],
  );
  await wait('A');
  assert.equal(events().filter((row) => row.event.type === 'input.answered').length, 1);
});

test('explicit queue, cancel, task pause and resume never replay stopped work', async (t) => {
  const { app, send, wait, get, done, events } = create(t);
  await send('one', 'hold');
  await until(() => get()?.active?.phase === 'running');
  await assert.rejects(send('two', 'unexpected'), { code: 'turn_in_progress' });
  const control = (id: string, kind: string, extra = {}) =>
    app.command({ sessionId: 'a', id, kind, ...extra });
  await control('three', 'queue', { text: 'run me' });
  await control('four', 'queue', { text: 'discard me' });
  await control('cancel', 'cancel', { targetId: 'four' });
  await control('pause', 'pause', { turnId: 'one' });
  assert.ok(get()?.paused && !done('three'));
  assert.deepEqual(get()?.queue, ['three']);
  await control('resume', 'resume');
  await wait('three');
  assert.equal(events().filter((e) => e.event.type === 'turn.started').length, 2);
  assert.ok(!done('four'));
  assert.ok(events().some((e) => e.event.type === 'host.ready' && e.event.resumed === true));
});

test('idle thresholds, simultaneous view tracking, release vs send, archive and lazy wake', async (t) => {
  const { app, send, get, wait, tick, events } = create(t);
  const close1 = app.watch('a'),
    close2 = app.watch('a');
  await Promise.all([send('bot', 'hello'), send('worker', 'hi', 'b', 'worker')]);
  await wait('bot');
  await wait('worker');
  close1();
  close1();
  assert.equal(get()?.watchers, 1);
  await tick(59_999);
  assert.ok(get('b')?.loaded);
  await tick(1);
  assert.ok(!get('b')?.loaded);
  await tick(539_999);
  assert.ok(get()?.loaded);
  await Promise.all([tick(1), send('again', 'hi again')]);
  await wait('again');
  assert.ok(events().some((e) => e.event.type === 'host.ready' && e.event.resumed === true));
  close2();
  await tick(119_999);
  assert.ok(get()?.loaded);
  await tick(1);
  assert.ok(!get()?.loaded);
  await send('revive', 'go', 'b');
  await wait('revive');
  await app.command({ id: 'archive', kind: 'archive', sessionId: 'b' });
  assert.ok(get('b')?.archived && !get('b')?.loaded);
  await assert.rejects(send('blocked', 'hello', 'b'), { code: 'archived' });
  await app.command({ id: 'wake', kind: 'wake', sessionId: 'b' });
  assert.ok(!get('b')?.archived && !get('b')?.loaded);
});

test('capacity and memory waits never start a second host before a slot is free', async (t) => {
  const { get, wait, send, tick, stress } = create(t, 1);
  await send('one', 'hello');
  await wait('one');
  await send('two', 'hi', 'b');
  await until(() => get('b')?.waiting === 'capacity');
  await tick();
  await wait('two');
  assert.ok(!get()?.loaded);
  stress();
  await send('three', 'waiting');
  await until(() => get()?.waiting === 'memory');
  await tick();
  assert.equal(get('b')?.loaded, false);
  assert.equal(get()?.loaded, false);
  stress(false);
  await tick();
  await wait('three');
});

test('live resizing preserves running turns, limits cached starts and wakes waiters on exit or growth', async t => {
  const { app, send, get, wait, status, resize, tick, stress } = create(t, 3);
  await send('cache', 'hello', 'b');
  await wait('cache');
  await send('first', 'hold');
  await until(() => get()?.active?.phase === 'running');
  resize(1);
  await send('cached', 'hold', 'b');
  await until(() => get('b')?.waiting === 'capacity');
  assert.equal(status().occupied, 2);
  assert.equal(status().waiting, 1);
  assert.equal(get()?.active?.turnId, 'first');
  assert.ok(get('b')?.loaded && !get('b')?.active);
  resize(2);
  await until(() => get('b')?.active?.phase === 'running');
  resize(1);
  await send('third', 'hold', 'c');
  await until(() => get('c')?.waiting === 'capacity');
  await tick();
  assert.equal(status().occupied, 2);
  await app.command({ id: 'stopA', sessionId: 'a', kind: 'stop', turnId: 'first' });
  assert.equal(get('b')?.active?.turnId, 'cached');
  assert.equal(get('c')?.waiting, 'capacity');
  stress();
  resize(3);
  await until(() => get('c')?.waiting === 'memory');
  assert.equal(status().waiting, 0);
  stress(false);
  resize(1);
  await until(() => get('c')?.waiting === 'capacity');
  await app.command({ id: 'stopB', sessionId: 'b', kind: 'stop', turnId: 'cached' });
  await until(() => get('c')?.active?.phase === 'running');
  assert.equal(status().occupied, 1);
  assert.equal(status().waiting, 0);
});

test('a reduced Worker limit frees the reserved Bot slot without losing queued cached work', async t => {
  const { app, send, get, wait, status, resize, tick } = create(t, 3);
  await send('workerA', 'hold', 'a', 'worker');
  await send('workerB', 'hello', 'b', 'worker');
  await wait('workerB');
  await until(() => get()?.active?.phase === 'running');
  resize(2);
  assert.equal(status().workerLimit, 1);
  await send('workerNext', 'hello', 'b');
  await send('bot', 'hold', 'c');
  await until(() => status().waiting === 2);
  await tick();
  await until(() => get('c')?.active?.phase === 'running');
  assert.equal(get('b')?.loaded, false);
  assert.deepEqual(get('b')?.queue, ['workerNext']);
  assert.equal(status().waiting, 1);
  await app.command({ id: 'stopA', sessionId: 'a', kind: 'stop', turnId: 'workerA' });
  await wait('workerNext');
  assert.equal(status().waiting, 0);
});

test('shrinking only releases excess idle hosts, including watched caches', async t => {
  const { app, send, wait, status, resize, tick } = create(t, 3);
  for (const id of ['a', 'b', 'c']) {
    app.watch(id);
    await send(id, 'hello', id);
    await wait(id);
  }
  resize(2);
  await tick();
  assert.equal(status().occupied, 2);
  resize(1);
  await tick();
  assert.equal(status().occupied, 1);
  assert.ok(app.snapshot().sessions.every(s => s.bound && !s.review));
});

test('a listed background terminal outlives the turn, blocks reclamation and resets the idle clock', async (t) => {
  const { get, wait, send, tick } = create(t);
  await send('one', 'background');
  await wait('one');
  await until(() => get()?.background === 'busy');
  await tick(120_001);
  assert.ok(get()?.loaded);
  assert.equal(get()?.background, 'busy');
  await send('two', 'foreground');
  await wait('two');
  await until(() => get()?.background === undefined);
  assert.equal(get()?.background, undefined);
  await tick(119_999);
  assert.ok(get()?.loaded);
  await tick(1);
  assert.ok(!get()?.loaded);
});

test('a watched but idle host can yield to a new Bot under capacity pressure, keeping its binding', async (t) => {
  const { app, get, wait, send, tick } = create(t, 2);
  await send('first', 'hey');
  await wait('first');
  const unwatch = app.watch('a');
  await send('work', 'approve', 'bob', 'worker');
  await until(() => get('bob')?.active?.questions.length);
  await send('new', 'hello', 'other');
  await until(() => get('other')?.waiting === 'capacity');
  await tick();
  assert.equal(get()?.loaded, false);
  assert.equal(get()?.bound, true);
  await wait('new');
  assert.equal(get('bob')?.active?.questions.length, 1);
  unwatch();
});

for (const scenario of ['leak', 'fail', 'crash-after']) {
  test(`${scenario} requires explicit reconciliation, no repeat of side effects`, async (t) => {
    const { get, send, app, events, wait } = create(t);
    await send('one', scenario);
    if (scenario === 'leak') {
      await until(() => events().some((e) => e.event.type === 'tool.started'));
      const receipt = await app.command({ id: 'stop', kind: 'stop', turnId: 'one', sessionId: 'a' });
      assert.equal(receipt.stop?.localProcesses, 'exited');
      assert.equal(receipt.stop?.effects, 'unknown');
    }
    await until(() => get()?.review && !get()?.loaded);
    const reviewId = get()?.review?.id;
    await assert.rejects(send('blocked', 'hello'), { code: 'review_required' });
    await assert.rejects(app.command({ kind: 'confirm', id: 'bad', sessionId: 'a', reviewId: 'expired' }), {
      code: 'stale_review',
    });
    await app.command({ kind: 'confirm', id: 'check', sessionId: 'a', reviewId });
    assert.equal(get()?.paused, true);
    await app.command({ kind: 'resume', id: 'play', sessionId: 'a' });
    await send('next', 'different');
    await wait('next');
    assert.equal(
      events().filter((e) => e.event.type === 'session.starting' && e.event.turnId === 'one').length,
      1,
    );
    await assert.rejects(send('blocked', 'hello'), { code: 'review_required' });
  });
}

test('persistent binding + durable command receipts + uncertain work after a simulated crash', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'botmeld-db-')),
    path = join(dir, 'state.sqlite');
  const opts = { launch: fixture };
  const scope = workspaceKey(opts);
  let store = new Store(path, scope);
  let app = new Runtime(store, opts);
  t.after(async () => {
    await app.shutdown();
    store.close();
    unlinkSync(path);
    rmdirSync(dir);
  });
  const send = { id: 'one', sessionId: 'a', kind: 'send', text: 'tools' };
  const receipt = await app.command(send);
  await until(() => store.after(0).some((e) => e.event.type === 'turn.completed'));
  assert.throws(() => new Store(path, scope), { code: 'database_in_use' });
  await app.shutdown();
  store.reserve('unanswered', 'b', 'hash');
  store.record(
    {
      id: 'b',
      role: 'bot',
      active: { turnId: 'old', phase: 'running', questions: [] },
      archived: false,
      paused: false,
      queue: [{ id: 'q', text: 'queued' }],
    },
    { type: 'session.starting', turnId: 'old' },
  );
  store.close();
  assert.throws(() => new Store(path, 'another_workspace'), { code: 'different_workspace' });
  store = new Store(path, scope);
  app = new Runtime(store, opts);
  assert.throws(() => store.reserve('unanswered', 'b', 'hash'), { code: 'receipt_uncertain' });
  const b = app.snapshot().sessions.find((s) => s.id === 'b')!;
  assert.ok(b.review && b.paused && !b.loaded);
  assert.deepEqual(b.queue, ['q']);
  assert.deepEqual(await app.command(send), receipt);
  assert.equal(store.after(0).filter((e) => e.event.type === 'turn.started').length, 1);
  assert.ok(!app.snapshot().sessions[0]?.loaded);
  await app.command({ ...send, id: 'next' });
  await until(() =>
    store.after(0).some((e) => e.event.type === 'turn.completed' && e.event.turnId === 'next'),
  );
  assert.equal(
    store.after(0).filter((e) => e.event.type === 'host.ready' && e.event.resumed === true).length,
    1,
  );
  assert.ok(!app.snapshot().sessions.find((s) => s.id === 'b')?.loaded);
});

test('a rejected start keeps the original input available for an explicit retry or edit', async (t) => {
  const { send, get, wait, events, app } = create(t);
  await send('bad', 'reject');
  await until(() => get()?.recovery?.status === 'failed');
  const s = get()!;
  assert.equal(s.paused, false);
  assert.equal(s.review, undefined);
  assert.deepEqual(s.queue, ['bad']);
  assert.equal(s.recovery?.stage, 'dispatch');
  assert.equal(s.recovery?.category, 'configuration');
  assert.equal(s.recovery?.rpcCode, -32602);
  assert.equal(s.recovery?.method, 'turn/start');
  assert.doesNotMatch(JSON.stringify(events()), /PRIVATE/);
  await app.command({ sessionId: 'a', kind: 'edit', id: 'fixed', messageId: 'bad', version: 1, text: 'ok' });
  await app.command({ sessionId: 'a', kind: 'retry', id: 'manual', recoveryId: s.recovery!.id });
  await wait('fixed');
  assert.equal(get()?.recovery, undefined);
  assert.equal(events().filter((e) => e.event.type === 'turn.started').length, 1);
});

test('an account change is detected before resume', async (t) => {
  const { get, wait, app, send } = create(t);
  await send('first', 'hello');
  await wait('first');
  await app.command({ kind: 'release', id: 'free', sessionId: 'a' });
  fixture.env!.PROFILE = 'changed';
  try {
    await send('second', 'private');
    await until(() => get()?.recovery?.status === 'failed');
    assert.equal(get()?.recovery?.reason, 'profile_changed');
    assert.equal(get()?.recovery?.category, 'login');
    assert.deepEqual(get()?.queue, ['second']);
    assert.ok(!get()?.review && !get()?.paused);
  } finally {
    delete fixture.env!.PROFILE;
  }
});

test('async question steers only its current turn, even when completed before the steering ACK', async (t) => {
  const { send, get, app, wait, events } = create(t);
  await send('original', 'async-hold');
  await until(() => get()?.active?.questions.length);
  assert.equal(get()?.active?.questions.length, 1);
  const q = get()?.active?.questions[0]!;
  assert.equal(q.via, 'message');
  const answer = {
    id: 'reply',
    kind: 'answer',
    sessionId: 'a',
    requestId: q.requestId,
    answer: { answers: { 0: ['early-steer'] } },
  };
  const receipt = await app.command(answer);
  await wait('original');
  assert.deepEqual(await app.command(answer), receipt);
  assert.equal(receipt.messageId, 'reply');
  const response = app.messages.page('a').messages.find((m) => m.id === receipt.messageId);
  assert.equal(response?.turnId, 'original');
  assert.equal(response?.delivery, 'delivered');
  assert.equal(response?.requestId, q.requestId);
  assert.equal(response?.route, 'steer');
  assert.equal(get()?.followups.length, 0);
  assert.equal(events().filter((e) => e.event.type === 'request.opened').length, 1);
  assert.equal(events().filter((e) => e.event.type === 'turn.started').length, 1);
  assert.ok(
    events().some(({ event: e }) => e.type === 'message.completed' && e.text.includes('early-steer')),
  );
  await assert.rejects(app.command({ ...answer, id: 'second' }), { code: 'request_expired' });
});

test('answering a completed asynchronous question never steers unrelated new work', async (t) => {
  const { send, get, app, wait, events } = create(t);
  await app.command({ id: 'old', sessionId: 'a', kind: 'send', text: 'async-end', taskId: 'paper' });
  await wait('old');
  const requestId = get()?.followups[0]!.requestId;
  await send('doing', 'hold');
  await until(() => get()?.active?.phase === 'running');
  const answer = {
    id: 'followup',
    kind: 'answer',
    sessionId: 'a',
    requestId,
    answer: { answers: { 0: ['new choice'] } },
  };
  const reply = await app.command(answer);
  assert.equal(reply.turnId, 'followup');
  assert.deepEqual(get()?.queue, ['followup']);
  assert.equal(get()?.active?.turnId, 'doing');
  await app.command({ id: 'continue', kind: 'steer', sessionId: 'a', turnId: 'doing', text: 'finish' });
  await wait('followup');
  const m = app.messages.page('a').messages.find((m) => m.id === 'followup');
  assert.equal(m?.version, 1);
  assert.equal(m?.requestId, requestId);
  assert.equal(m?.taskId, 'paper');
  assert.equal(m?.turnId, 'followup');
  assert.equal(m?.delivery, 'delivered');
  assert.equal(m?.route, 'start');
  assert.equal(get()?.followups.length, 0);
  assert.ok(
    events().some(
      ({ event: e }) =>
        e.type === 'message.completed' && e.turnId === 'followup' && e.text.includes('new choice'),
    ),
  );
});

test('an interrupted async question closes exactly once in replay, without expiring older followups', async (t) => {
  const { app, send, get, events, wait } = create(t);
  await send('old', 'async-end');
  await wait('old');
  const saved = get()?.followups[0]!.requestId;
  await send('new', 'async-hold');
  await until(() => get()?.active?.questions.length);
  const cancelled = get()?.active!.questions[0]!.requestId;
  await app.command({ id: 'stop', kind: 'stop', sessionId: 'a', turnId: 'new' });
  assert.equal(
    events().filter(
      ({ event: e }) => e.type === 'request.closed' && e.requestId === cancelled && e.reason === 'cancelled',
    ).length,
    1,
  );
  assert.deepEqual(
    get()?.followups.map((q) => q.requestId),
    [saved],
  );
});

test('an async followup survives release and prevents Worker archival until handled', async (t) => {
  const { app, send, get, wait } = create(t);
  await send('work', 'async-end', 'a', 'worker');
  await wait('work');
  const requestId = get()?.followups[0]!.requestId;
  await app.command({ id: 'free', kind: 'release', sessionId: 'a' });
  await assert.rejects(app.command({ id: 'early', kind: 'archive', sessionId: 'a' }), { code: 'not_idle' });
  await app.command({
    id: 'answer',
    kind: 'answer',
    sessionId: 'a',
    requestId,
    answer: { answers: { 0: ['blue'] } },
  });
  await wait('answer');
  await app.command({ id: 'ok', kind: 'archive', sessionId: 'a' });
  assert.equal(get()?.archived, true);
});

test('abrupt process exit during a question blocks autonomous restart and expires the old decision', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'botmeld-restart-'));
  const file = join(dir, 'test.sqlite');
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'crash.ts'), file], {
    stdio: 'ignore',
    env: {},
    timeout: 7000,
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 31);
  const opts = { launch: fixture };
  const store = new Store(file, workspaceKey(opts)),
    app = new Runtime(store, opts);
  t.after(async () => {
    await app.shutdown();
    store.close();
    unlinkSync(file);
    rmdirSync(dir);
  });
  const restored = app.snapshot().sessions[0]!;
  assert.equal(restored.review?.reason, 'server_restarted');
  assert.equal(restored.review.turnId, 'first');
  assert.ok(!restored.loaded && restored.paused);
  assert.deepEqual(restored.queue, ['queued']);
  const ask = store
    .after(0)
    .map((e) => e.event)
    .find((e) => e.type === 'request.opened')!;
  assert.equal(
    store
      .after(0)
      .filter(
        ({ event: e }) =>
          e.type === 'request.closed' && e.requestId === ask.requestId && e.reason === 'cancelled',
      ).length,
    1,
  );
  await app.command({ kind: 'send', id: 'first', sessionId: 'a', text: 'ask' });
  await app.sweep();
  assert.equal(store.after(0).filter((r) => r.event.type === 'turn.started').length, 1);
  await app.command({ kind: 'confirm', id: 'checked', sessionId: 'a', reviewId: restored.review.id });
  await assert.rejects(
    app.command({
      kind: 'answer',
      id: 'tooLate',
      sessionId: 'a',
      requestId: ask.requestId,
      answer: { answers: { color: ['green'] } },
    }),
    { code: 'request_expired' },
  );
  await app.command({ kind: 'resume', sessionId: 'a', id: 'resume' });
  await until(() =>
    store.after(0).some((r) => r.event.type === 'turn.completed' && r.event.turnId === 'queued'),
  );
  assert.equal(
    store.after(0).filter((r) => r.event.type === 'turn.started' && r.event.turnId === 'first').length,
    1,
  );
});

test('exhausted quota is visible without needing another model turn', async (t) => {
  const { get, send, events } = create(t);
  await send('task', 'quota');
  await until(() => get()?.recovery);
  // Allow the original turn/start RPC to resolve after turn/completed.
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(get()?.recovery?.reason, 'quota_exhausted');
  assert.equal(get()?.recovery?.status, 'failed');
  assert.equal(get()?.review, undefined);
  assert.equal(get()?.paused, false);
  assert.equal(get()?.queue.length, 1);
  assert.doesNotMatch(JSON.stringify(events()), /PRIVATE/);
  assert.equal(events().filter((e) => e.event.type === 'turn.started').length, 1);
});
