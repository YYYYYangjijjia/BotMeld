import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Runtime } from '../src/runtime.ts';
import { Store, type State } from '../src/store.ts';
import { SharedClaim } from '../src/codex/shared.ts';
import { until } from './util.ts';

function lab(t: TestContext, mode = '') {
  const root = mkdtempSync(join(tmpdir(), 'bm-delivery-'));
  let now = 5000;
  const clock = () => now;
  const launch = {
    bin: process.execPath,
    cwd: root,
    args: [join(import.meta.dirname, 'fixtures', 'delivery.mjs')],
    env: { MODE: mode },
  };
  const options = { launch, clock, autoSteer: mode.startsWith('lost-steer'), idleMs: { bot: 12 } };
  const file = join(root, 'state.sqlite');
  const open = (path: string) => new Runtime(new Store(path, 'test', clock), options);
  let app = open(file);
  const slot = (id = 'test') => app.snapshot().sessions.find((s) => s.id === id);
  const events = () => app.store.after(0, 256).map((row) => row.event);
  const log = () => readFileSync(join(root, 'attempts'), 'utf8').trim().split('\n');
  const send = (id: string, sessionId = 'test') =>
    app.command({ id, sessionId, kind: 'message', text: 'chat' });
  const done = (id: string) => events().some((e) => e.type === 'turn.completed' && e.turnId === id);
  const tick = async (ms = 0) => {
    now += ms;
    await app.sweep();
  };
  const restart = async (crash = false) => {
    const path = crash ? join(root, 'crash.sqlite') : file;
    if (crash) app.store.db.prepare('VACUUM INTO ?').run(path);
    await app.shutdown();
    app.store.close();
    app = open(path);
  };
  t.after(async () => {
    await app.shutdown();
    app.store.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    get app() {
      return app;
    },
    slot,
    done,
    tick,
    log,
    events,
    send,
    launch,
    restart,
    sent: () => log().filter((s) => s.startsWith('send:')),
    wait: (id: string) => until(() => done(id)),
    mode: (value: string) => {
      launch.env.MODE = value;
    },
  };
}

test('launch failure accepts continuous chat, edits and withdrawal through backoff and restart', async (t) => {
  const f = lab(t);
  f.launch.bin = join(f.launch.cwd, 'not-installed');
  const first = await f.send('first');
  await until(() => f.slot()?.recovery?.status === 'retrying');
  assert.equal(f.slot()?.recovery?.stage, 'launch');
  assert.equal(f.slot()?.recovery?.retries, 0);
  assert.equal(f.slot()?.review, undefined);
  assert.ok(first.received);
  f.launch.bin = process.execPath;
  await Promise.all([f.send('two'), f.send('three')]);
  await f.app.command({
    id: 'edit',
    kind: 'edit',
    sessionId: 'test',
    messageId: 'two',
    version: 1,
    text: 'updated',
  });
  await f.app.command({ id: 'undo', kind: 'withdraw', sessionId: 'test', messageId: 'three', version: 1 });
  await f.send('other', 'another');
  await f.wait('other');
  assert.deepEqual(f.slot()?.queue, ['first', 'edit']);
  assert.deepEqual(f.sent(), ['send:other']);
  await f.restart();
  await f.tick(999);
  assert.equal(f.slot()?.paused, false);
  assert.equal(f.slot()?.recovery?.status, 'retrying');
  await f.tick(1);
  await f.wait('edit');
  assert.deepEqual(f.sent(), ['send:other', 'send:first', 'send:edit']);
  assert.deepEqual(await f.send('first'), first);
  assert.ok(f.events().some((e) => e.type === 'session.recovered' && e.retries === 1));
  assert.equal(f.slot()?.recovery, undefined);
});

test('a held writer is a resumable wait and keeps the same session, account and prompt version', async (t) => {
  const f = lab(t);
  await f.send('first');
  await f.wait('first');
  const original = f.app.store.sessions()[0]!.binding!;
  await f.tick(20);
  assert.equal(f.slot()?.loaded, false);
  f.mode('lock');
  await f.send('ping');
  await until(() => f.slot()?.recovery?.status === 'waiting');
  const r = f.slot()!.recovery!;
  assert.equal(r.category, 'busy');
  assert.equal(r.reason, 'thread_busy');
  assert.equal(r.stage, 'resume');
  assert.equal(r.method, 'thread/resume');
  assert.equal(r.rpcCode, -32600);
  assert.equal(f.slot()?.review, undefined);
  assert.equal(f.slot()?.paused, false);
  assert.equal(f.app.messages.page('test').messages.at(-1)?.delivery, 'received');
  assert.ok(!JSON.stringify(f.events()).includes(original.nativeId));
  await f.send('again');
  f.mode('');
  await f.tick(2001);
  await f.wait('again');
  assert.equal(f.app.store.sessions()[0]?.binding?.nativeId, original.nativeId);
  assert.deepEqual(f.sent(), ['send:first', 'send:ping', 'send:again']);
  assert.equal(f.slot()?.recovery, undefined);
  assert.equal(f.slot()?.queue.length, 0);
});

test('bounded recovery, stale retry IDs, idempotence, pause and repair', async (t) => {
  const f = lab(t, 'overloaded');
  await f.send('first');
  await until(() => !!f.slot()?.recovery);
  const id = f.slot()!.recovery!.id;
  await f.app.command({ kind: 'pause', id: 'pause', sessionId: 'test' });
  await f.tick(99999);
  assert.equal(f.slot()?.recovery?.id, id);
  await f.app.command({ kind: 'resume', id: 'resume', sessionId: 'test' });
  await until(() => f.slot()?.recovery?.retries === 1);
  await f.tick(3000);
  await until(() => f.slot()?.recovery?.retries === 2);
  await f.tick(10000);
  await until(() => f.slot()?.recovery?.status === 'failed');
  const command = { kind: 'retry', id: 'retry', sessionId: 'test', recoveryId: f.slot()!.recovery!.id };
  await f.tick(99999);
  await f.send('next');
  await assert.rejects(f.app.command({ ...command, id: 'stale', recoveryId: id }), /stale_recovery/);
  assert.equal(f.log().filter((k) => k === 'thread/start').length, 4);
  f.mode('');
  const receipts = await Promise.all([f.app.command(command), f.app.command(command)]);
  assert.deepEqual(receipts[0], receipts[1]);
  await f.wait('next');
  assert.deepEqual(f.sent(), ['send:first', 'send:next']);
});

for (const [mode, category] of [
  ['login', 'login'],
  ['quota', 'quota'],
  ['permissions', 'permission'],
  ['config', 'configuration'],
] as const) {
  test(mode + ' needs attention before dispatch, never an execution review or auto-retry', async (t) => {
    const f = lab(t, mode);
    await f.send('first');
    await until(() => f.slot()?.recovery?.status === 'failed');
    assert.equal(f.slot()?.recovery?.category, category);
    assert.equal(f.slot()?.review, undefined);
    assert.equal(f.slot()?.paused, false);
    await f.tick(100000);
    await f.restart();
    assert.equal(f.slot()?.recovery?.status, 'failed');
    assert.equal(f.log().filter((m) => m === 'initialize').length, 1);
    assert.doesNotMatch(JSON.stringify(f.events()), /PRIVATE|bearer|@example/);
    f.mode('');
    await f.app.command({
      kind: 'retry',
      id: 'retry',
      sessionId: 'test',
      recoveryId: f.slot()!.recovery!.id,
    });
    await f.wait('first');
    assert.deepEqual(f.sent(), ['send:first']);
  });
}

for (const mode of ['lost-ack', 'lost-terminal-ack', 'partial', 'running']) {
  test(
    mode + ' restores exactly one receipt and one final response without repeating the turn',
    async (t) => {
      const f = lab(t, mode);
      await f.send('original');
      if (mode === 'running') {
        await until(() => f.app.messages.page('test').messages.some((m) => m.status === 'streaming'));
        await f.restart(true);
      }
      await f.wait('original');
      await until(() => !f.slot()?.loaded);
      const page = f.app.messages.page('test').messages;
      assert.equal(page.length, 2);
      assert.equal(page[0]?.delivery, 'delivered');
      assert.equal(page[1]?.status, 'complete');
      assert.equal(page[1]?.text, 'reply to original');
      assert.equal(f.events().filter((e) => e.type === 'turn.completed').length, 1);
      assert.equal(f.events().filter((e) => e.type === 'turn.started').length, 1);
      assert.equal(
        f.events().filter((e) => e.type === 'input.delivery' && e.delivery === 'delivered').length,
        1,
      );
      assert.doesNotMatch(JSON.stringify([f.slot(), f.events()]), /native_[0-9a-f]{16}/);
      assert.ok(!f.slot()?.review && !f.slot()?.recovery);
      assert.equal(f.app.store.sessions()[0]?.flight, undefined);
      assert.deepEqual(f.sent(), ['send:original']);
    },
  );
}

for (const mode of ['lost-steer', 'lost-steer-unverified']) {
  test(mode + ' checks both inputs after a disconnected turn without replay', async (t) => {
    const f = lab(t, mode);
    await f.send('original');
    await until(() => f.slot()?.active?.phase === 'running');
    await f.send('extra');
    await until(() => !f.slot()?.loaded && !f.slot()?.active && !f.slot()?.recovery);
    const page = f.app.messages.page('test').messages;
    assert.equal(page.find((m) => m.id === 'original')?.delivery, 'delivered');
    const observed = mode === 'lost-steer';
    assert.equal(page.find((m) => m.id === 'extra')?.delivery, observed ? 'delivered' : 'uncertain');
    assert.equal(f.slot()?.review?.reason, observed ? undefined : 'delivery_uncertain');
    assert.equal(f.done('original'), observed);
    assert.deepEqual(f.sent(), ['send:original']);
    assert.deepEqual(
      f.log().filter((line) => line.startsWith('steer:')),
      ['steer:extra'],
    );
    assert.equal(page.filter((m) => m.direction === 'out' && m.status === 'complete').length, 1);
    if (!observed) {
      const review = f.slot()!.review!;
      assert.equal(review.canRecheck, true);
      f.mode('late-steer');
      await f.app.command({ id: 'late', kind: 'recheck', sessionId: 'test', reviewId: review.id });
      await f.wait('original');
      assert.equal(f.slot()?.review, undefined);
      assert.equal(f.app.messages.page('test').messages.find((m) => m.id === 'extra')?.delivery, 'delivered');
      assert.equal(f.log().filter((line) => line.startsWith('steer:')).length, 1);
      assert.deepEqual(f.sent(), ['send:original']);
    }
  });
}

test('unproven delivery stops at review. A later read recovers without issuing a second start', async (t) => {
  const f = lab(t, 'no-record');
  await f.send('unknown');
  await until(() => f.slot()?.review?.canRecheck);
  assert.equal(f.app.messages.page('test').messages[0]?.delivery, 'uncertain');
  const r = f.slot()!.review!;
  await f.send('later');
  const c = { id: 'check', kind: 'recheck', sessionId: 'test', reviewId: r.id };
  await assert.rejects(f.app.command({ ...c, reviewId: 'other' }), /stale_review/);
  await assert.rejects(
    f.app.command({ kind: 'retry', sessionId: 'test', id: 'misuse', recoveryId: r.id }),
    /review_required/,
  );
  await f.restart();
  f.mode('');
  const receipt = await f.app.command({ ...c, id: 'real' });
  await f.wait('later');
  assert.deepEqual(await f.app.command({ ...c, id: 'real' }), receipt);
  assert.deepEqual(f.sent(), ['send:unknown', 'send:later']);
  assert.equal(f.app.messages.page('test').messages[0]?.delivery, 'delivered');
  assert.equal(f.slot()?.paused, false);
  assert.equal(f.slot()?.review, undefined);
});

for (const mode of ['ambiguous-tool', 'interrupted', 'failed']) {
  test(mode + ' reports native evidence and never replays a possible side effect', async (t) => {
    const f = lab(t, mode);
    await f.send('work');
    await until(() => !!f.slot()?.review);
    assert.equal(f.slot()?.review?.reason, mode === 'ambiguous-tool' ? 'delivery_uncertain' : 'turn_' + mode);
    const event = f.events().find((e) => e.type === 'session.checked');
    assert.equal(
      event?.type === 'session.checked' && event.outcome,
      mode === 'ambiguous-tool' ? 'completed' : mode,
    );
    await f.send('later');
    await f.tick(120000);
    assert.deepEqual(f.sent(), ['send:work']);
    assert.deepEqual(f.slot()?.queue, ['later']);
  });
}

for (const action of ['startup', 'automatic', 'manual', 'attempt']) {
  test('restart migrates a provably unsent head, protecting all other pauses: ' + action, async (t) => {
    const f = lab(t);
    await f.send('first');
    await f.wait('first');
    await f.tick(50);
    await f.app.command({ kind: 'pause', sessionId: 'test', id: 'arrange' });
    await f.send('ping');
    const state: State = f.app.store.sessions()[0]!;
    state.paused = false;
    state.active = { turnId: 'ping', phase: 'starting', questions: [] };
    f.app.store.record(state, { type: 'session.starting', turnId: 'ping' });
    if (action !== 'startup') {
      if (action === 'attempt') f.app.store.record(state, { type: 'host.ready', turnId: 'ping' });
      state.paused = true;
      state.active = undefined;
      state.review = { reason: 'engine_rpc_error', turnId: 'ping', id: 'legacy' };
      f.app.store.record(state, { type: 'session.review', review: state.review });
      if (action === 'manual') f.app.store.record(state, { type: 'session.paused' }, 'user');
    }
    await f.restart(true);
    await f.tick(1001);
    if (action === 'automatic' || action === 'startup') {
      await f.wait('ping');
      assert.ok(!f.slot()?.paused && !f.slot()?.review);
      assert.deepEqual(f.sent(), ['send:first', 'send:ping']);
    } else {
      assert.equal(f.slot()?.review?.id, 'legacy');
      assert.deepEqual(f.slot()?.queue, ['ping']);
      assert.deepEqual(f.sent(), ['send:first']);
    }
  });
}

test('shared write authority requires both a fresh native start and its own first client ID', async () => {
  const grant = new SharedClaim('mine');
  const input = (turnId: string, clientId: string) =>
    grant.observe('item/started', {
      turnId,
      item: { type: 'userMessage', clientId },
    });
  assert.equal(input('already-running', 'mine'), undefined);
  grant.observe('turn/started', { turn: { id: 'other' } });
  assert.equal(input('other', 'external'), undefined);
  assert.equal(input('other', 'mine'), undefined);
  grant.observe('turn/started', { turn: { id: 'ours' } });
  assert.equal(input('ours', 'mine'), 'ours');
  assert.ok(await grant.matches('ours'));
  assert.ok(!(await grant.matches('other')));
});
