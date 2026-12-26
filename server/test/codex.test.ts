import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { CodexSession, inspectCodex } from '../src/codex/session.ts';
import { type EngineEvent, limits, notification } from '../src/codex/events.ts';
import { fixture, until } from './util.ts';

async function open(t: TestContext, nativeId?: string) {
  const events: EngineEvent[] = [];
  const session = await CodexSession.open(fixture, { nativeId }, (event) => events.push(event));
  t.after(async () => {
    await session.close();
  });
  return { session, events };
}

test('Codex recovers a missing compaction item only from the original turn', async t => {
  const { session } = await open(t, 'missing-fold-finish');
  let claims = 0;
  assert.equal((await session.compact(() => { claims++; })).confirmed, true);
  assert.equal(claims, 1);
  const other = await open(t, 'foreign-fold-finish');
  assert.equal((await other.session.compact(() => {})).confirmed, false);
});

test('catalog paginates, hides account identifiers and distinguishes unavailable from exhausted', async () => {
  const info = await inspectCodex(fixture);
  assert.ok(info.signedIn);
  assert.deepEqual(
    info.models.map((m) => m.id),
    ['small', 'large'],
  );
  assert.equal(info.quota?.primary?.remainingPercent, 83);
  assert.equal(info.quota?.secondary?.remainingPercent, 0);
  assert.ok(!JSON.stringify(info).includes('PRIVATE'));
  const missing = await inspectCodex({ ...fixture, env: { MISSING_LIMITS: '1' } });
  assert.equal(missing.quota, null);
  assert.equal(missing.quotaError, 'unsupported_method');
  assert.equal(limits({ primary: { usedPercent: NaN } }), null);
  assert.equal(limits({ primary: { usedPercent: -1 } })?.primary?.remainingPercent, 100);
});

test('launch, resume and protocol failures are explicit', async (t) => {
  await assert.rejects(inspectCodex({ ...fixture, bin: '/does-not-exist/botmeld' }), {
    code: 'engine_launch_failed',
  });
  await assert.rejects(open(t, 'wrong'), { code: 'wrong_thread' });
  await assert.rejects(open(t, 'gone'), { code: 'unsupported_method' });
  const { session, events } = await open(t, 'restored');
  assert.equal(session.threadId, 'restored');
  await assert.rejects(session.send('reject'), { code: 'invalid_params' });
  await assert.rejects(session.send('crash'), { code: 'engine_disconnected' });
  assert.equal(events.at(-1)?.type, 'engine.failed');
  assert.ok(session.stopped);
});

test('event ordering, filtering, usage and attachment to the right turn even before ACK', async (t) => {
  const { session, events } = await open(t);
  const first = await session.send('early');
  assert.equal(session.busy, false);
  const second = await session.send('tools');
  await until(() => !session.busy);
  assert.notEqual(first, second);
  const rows = events.filter((e) => 'turnId' in e && e.turnId === second);
  assert.deepEqual(
    rows.map((e) => e.type),
    [
      'turn.started',
      'tool.started',
      'tool.delta',
      'tool.completed',
      'tool.completed',
      'usage.updated',
      'message.started',
      'message.delta',
      'message.delta',
      'message.completed',
      'turn.completed',
    ],
  );
  assert.ok(
    rows.some(
      (e) =>
        e.type === 'tool.completed' && e.files?.[0]?.path === 'note.md' && e.files[0].movedTo === 'final.md',
    ),
  );
  assert.ok(rows.some((e) => e.type === 'usage.updated' && e.contextTokens === 10));
  assert.ok(events.some((e) => e.type === 'quota.updated' && e.limits?.primary?.remainingPercent === 67));
  assert.equal(rows.flatMap((e) => (e.type === 'message.delta' ? [e.text] : [])).join(''), 'tools');
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|must not leak/);
});

for (const mode of ['ask', 'approve', 'dynamic']) {
  test(`${mode} accepts exactly one validated response, unknown/foreign requests denied`, async (t) => {
    const { session, events } = await open(t);
    await session.send(mode);
    await until(() => events.some((e) => e.type === 'request.opened'));
    const opened = events.find((e) => e.type === 'request.opened')!;
    assert.ok(session.busy);
    const id = opened.requestId;
    assert.equal(events.filter((e) => e.type === 'request.opened').length, 1);
    if (mode === 'approve') {
      assert.throws(() => session.answer(id, { decision: 'cancel' }), { code: 'invalid_decision' });
      session.answer(id, { decision: 'decline' });
    } else {
      assert.throws(() => session.answer(id, { answers: {} }), { code: 'missing_answers' });
      if (mode === 'ask')
        assert.throws(() => session.answer(id, { answers: { color: ['red'] } }), { code: 'invalid_choice' });
      session.answer(id, { answers: mode === 'ask' ? { color: ['green'] } : { answer: ['自定义'] } });
    }
    assert.throws(() => session.answer(id, { decision: 'accept' }), { code: 'request_expired' });
    await until(() => !session.busy);
    assert.ok(
      events.some(
        (e) =>
          e.type === 'message.completed' &&
          e.text === (mode === 'approve' ? 'decline' : mode === 'ask' ? 'green' : '自定义'),
      ),
    );
    assert.equal(events.filter((e) => e.type === 'request.closed').length, 1);
  });
}
test('stop a pending question, keep other host interactive, reject stale controls', async (t) => {
  const [a, b] = await Promise.all([open(t), open(t)]);
  const [first, second] = await Promise.all([a.session.send('hold'), b.session.send('ask')]);
  await until(() => b.events.some((e) => e.type === 'request.opened'));
  await assert.rejects(a.session.send('conflict'), { code: 'turn_in_progress' });
  await assert.rejects(a.session.interrupt(second), { code: 'stale_turn' });
  const result = await b.session.interrupt(second);
  assert.deepEqual(result, { model: 'interrupted', localProcesses: 'exited', effects: 'none' });
  assert.ok(b.events.some((e) => e.type === 'request.closed' && e.reason === 'cancelled'));
  await a.session.steer(first, 'continue');
  await until(() => !a.session.busy);
  await assert.rejects(a.session.steer(first, 'late'), { code: 'stale_turn' });
});

test(
  'a positive terminal receipt is not proof of exit; a surviving owned child is checked separately',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { session, events } = await open(t);
    const id = await session.send('leak');
    await until(() => events.some((e) => e.type === 'tool.started'));
    const pid = Number(
      events.flatMap((e) => (e.type === 'tool.started' ? [e.command] : []))[0]!.split(' ')[1],
    );
    const alive = () => {
      try {
        return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw e;
      }
    };
    assert.ok(alive());
    const result = await session.interrupt(id);
    assert.equal(result.effects, 'unknown');
    assert.equal(result.localProcesses, 'exited');
    assert.equal(alive(), false);
  },
);

test('approval choices follow the actual server offer, secret questions never enter events', async (t) => {
  const { session, events } = await open(t);
  await session.send('secret');
  await until(() => !session.busy);
  assert.ok(!events.some((e) => e.type === 'request.opened'));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
  for (const mode of ['file', 'cancel', 'anonymous', 'expanded', 'other-kind']) {
    events.length = 0;
    await session.send(mode);
    await until(() => events.some((e) => e.type === 'request.opened'));
    const ask = events.find((e) => e.type === 'request.opened')!;
    assert.equal(ask.request.kind, 'approval');
    if (mode === 'cancel') {
      assert.deepEqual(ask.request.choices, ['accept', 'cancel']);
      assert.throws(() => session.answer(ask.requestId, { decision: 'decline' }), {
        code: 'invalid_decision',
      });
    } else if (mode === 'expanded') {
      assert.equal(ask.request.reviewScope,'network');
      assert.deepEqual(ask.request.choices,['accept','cancel']);
      assert.match(ask.request.detail,/Network access/);
      session.answer(ask.requestId, {decision:'accept'});
      await until(()=>!session.busy);
      continue;
    } else {
      assert.equal(ask.request.operation, mode === 'file' ? 'file' : 'command');
      assert.equal(
        ask.request.restriction,
        mode === 'anonymous'
          ? 'missing_target'
          : mode === 'other-kind'
            ? 'unsupported_operation'
            : 'broader_permission',
      );
      assert.ok(!ask.request.choices.includes('accept'));
      assert.throws(() => session.answer(ask.requestId, { decision: 'accept' }), {
        code: 'invalid_decision',
      });
    }
    session.answer(ask.requestId, { decision: 'cancel' });
    await until(() => !session.busy);
  }
});
test('only oversized tool descriptions are classified, without exposing the input or error', () => {
  for (const [path, issue] of [
    ['input[254].tools[0].tools[0].description', 'tool_description_too_long'],
    ['input[2].tools[1].description', 'tool_description_too_long'],
    ['input[2].content[0].text', 'unknown'],
  ]) {
    const error = { message: "Error running remote compact task: Invalid '" + path + "': string too long. PRIVATE" };
    assert.deepEqual(notification('turn/completed', { turn: { id: 'one', status: 'failed', error } }),
      { type: 'turn.completed', turnId: 'one', status: 'failed', issue });
  }
});
test('error classes are structured and tool snapshots flag truncation', () => {
  const base = { turnId: 'one', willRetry: true };
  for (const [codexErrorInfo, expected] of [
    ['rateLimitExceeded', 'rate_limited'],
    ['usageLimitExceeded', 'quota_exhausted'],
    ['contextWindowExceeded', 'context_full'],
    [{ httpConnectionFailed: { httpStatusCode: 429 } }, 'rate_limited'],
    [{ responseStreamDisconnected: {} }, 'disconnected'],
    ['unauthorized', 'login_required'],
    ['new', 'unknown'],
  ] as const) {
    const event = notification('error', { ...base, error: { codexErrorInfo, message: 'PRIVATE' } });
    assert.deepEqual(event, { type: 'turn.problem', turnId: 'one', retrying: true, issue: expected });
  }
  const tool = notification('item/completed', {
    ...base,
    item: { id: 'cmd', type: 'commandExecution', aggregatedOutput: 'x'.repeat(100000) },
  });
  assert.equal(tool?.type, 'tool.completed');
  assert.equal(tool.output?.length, 65536);
  assert.ok(tool.truncated);
});

test('a network decision cannot silently authorize unrelated permissions',async()=>{
  const {parseRequest}=await import('../src/codex/requests.ts');
  const base={itemId:'request',command:'echo example',availableDecisions:['accept','decline']};
  for(const extra of [{network:{enabled:true,other:true}},{network:{enabled:true},fileSystem:{write:['/']}}]){
    const req=parseRequest('item/commandExecution/requestApproval',{...base,additionalPermissions:extra});
    assert.ok(req?.kind==='approval');
    assert.equal(req.restriction,'broader_permission');
    assert.ok(!req.choices.includes('accept'));
  }
});

test('available resets summarize the earliest known future expiry without exposing identifiers', async () => {
  const read = (availableCount: number, credits: unknown) =>
    inspectCodex({ ...fixture, env: { RESET_CREDITS: JSON.stringify({ availableCount, credits }) } });
  const later = Math.floor(Date.now() / 1000) + 86400;
  const valid = { status: 'available', expiresAt: later, id: 'PRIVATE' };
  const rows = [valid, { ...valid, expiresAt: later - 30 }, { ...valid, expiresAt: null },
    { ...valid, status: 'redeemed', expiresAt: later - 60 }, { ...valid, expiresAt: 1 },
    { ...valid, expiresAt: later * 1000 }, { ...valid, status: 'redeeming', expiresAt: later - 65 }];
  const info = await read(3, rows);
  assert.equal(info.resetCredits, 3);
  assert.equal(info.resetCreditsExpireAt, (later - 30) * 1000);
  assert.equal(info.resetCreditsPartial, undefined);
  assert.ok(!JSON.stringify(info).includes('PRIVATE'));
  assert.equal((await read(5, rows)).resetCreditsPartial, true);
  assert.equal((await read(1, null)).resetCreditsExpireAt, undefined);
  assert.equal((await read(0, rows)).resetCreditsExpireAt, undefined);
});
