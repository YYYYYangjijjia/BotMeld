import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectCodex, redeemCodexReset } from '../src/codex/session.ts';
import { resetCredits } from '../src/codex/reset-credits.ts';
import { connected, request } from './connected.ts';
import { fixture } from './util.ts';

const first = { id: 'PRIVATE-A', status: 'available', resetType: 'codexRateLimits',
  title: 'Offer A', description: 'One reset', grantedAt: 1600000000, expiresAt: null };
const second = { ...first, id: 'PRIVATE-B', title: 'Offer B', expiresAt: 4102444800 };
const credits = JSON.stringify({ availableCount: 2, credits: [first, second] });
const attempt = 'b'.repeat(32);

test('reset card details are optional, sorted by expiry, and never contain backend IDs', () => {
  const read = (credits: unknown) => resetCredits({ type: 'chatgpt', email: 'PRIVATE' },
    { rateLimitResetCredits: { availableCount: 3, credits } }).summary;
  assert.deepEqual(read(null), { resetCredits: 3 });
  const s = read([first, second, { ...first, status: 'redeeming' }, { ...first, expiresAt: 10 }]);
  assert.equal(s.resetCreditsPartial, true);
  assert.deepEqual(s.resetCards?.map(c => c.title), ['Offer B', 'Offer A']);
  assert.equal(s.resetCards?.[0]?.expiresAt, 4102444800000);
  assert.equal(s.resetCards?.[1]?.expiresAt, null);
  assert.equal(s.resetCards?.[1]?.grantedAt, 1600000000000);
  assert.equal(s.resetCards?.[1]?.description, 'One reset');
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE/);
  assert.equal(read([{ ...first, resetType: 'unknown' }]).resetCards?.[0]?.selection, undefined);
  assert.equal(read([{ ...first, id: '' }]).resetCards?.[0]?.selection, undefined);
  const sameDates = [first, { ...first, id: 'PRIVATE-B' }];
  const keys = (rows: unknown[]) => read(rows).resetCards?.map(card => card.selection);
  assert.deepEqual(keys(sameDates), keys(sameDates.toReversed()));
  const byAccount = (accountId: string) => resetCredits({ type: 'chatgpt' },
    { accountId, rateLimitResetCredits: { availableCount: 1, credits: [first] } }).summary.resetCards?.[0]?.selection;
  assert.ok(byAccount('profile1'));
  assert.notEqual(byAccount('profile1'), byAccount('profile2'));
  assert.equal(byAccount(''), undefined);
});

test('only the selected mock card is sent, only after a fresh match and a management permission check', async t => {
  const env = { RESET_CREDITS: credits, RESET_OUTCOME: 'reset', RESET_TRACE: '', PROFILE: 'PRIVATE' };
  const launch = { ...fixture, env };
  const s = await connected(t, Date.now, [], undefined, { launch });
  t.after(() => s.server.close());
  env.RESET_TRACE = join(s.root, 'fake-reset.log');
  const guest = (await s.pair('windows')).c;
  const manager = (await s.pair('windows', true)).c;
  type Snapshot = Awaited<ReturnType<typeof inspectCodex>>;
  const info = await request<Snapshot>(manager, '/engine');
  const selection = info.resetCards?.[0]?.selection;
  assert.ok(selection);
  assert.doesNotMatch(JSON.stringify(info), /PRIVATE/);
  const limited = await request<Snapshot>(guest, '/engine');
  assert.equal(limited.resetCards?.[0]?.title, second.title);
  assert.equal(limited.resetCards?.[0]?.selection, undefined);
  const body = { selection, id: attempt };
  const send = () => request(manager, '/engine/reset', body);
  await assert.rejects(request(guest, '/engine/reset', body), /device_admin_required/);
  await assert.rejects(request(manager, '/engine/reset', { id: attempt }), /invalid_query/);
  await assert.rejects(redeemCodexReset(launch, selection, attempt, () => { throw Error('revoked'); }), /revoked/);
  env.PROFILE = 'CHANGED';
  assert.deepEqual(await send(), { outcome: 'selectionChanged' });
  env.PROFILE = 'PRIVATE';
  env.RESET_CREDITS = JSON.stringify({ availableCount: 1, credits: [first] });
  assert.deepEqual(await send(), { outcome: 'selectionChanged' });
  assert.ok(!existsSync(env.RESET_TRACE));
  env.RESET_CREDITS = credits;
  const pending = s.app.redeemReset(body, () => {});
  await assert.rejects(s.app.redeemReset(body, () => {}), /server_busy/);
  assert.deepEqual(await pending, { outcome: 'reset' });
  env.RESET_OUTCOME = 'disconnect';
  const different = info.resetCards?.[1]?.selection;
  assert.deepEqual(await request(manager, '/engine/reset', { selection: different, id: 'a'.repeat(32) }),
    { outcome: 'unconfirmed' });
  assert.deepEqual(readFileSync(env.RESET_TRACE, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [
    { creditId: second.id, idempotencyKey: attempt }, { creditId: first.id, idempotencyKey: 'a'.repeat(32) },
  ]);
});

test('provider rejection, unsupported and unknown results are never reported as a successful reset', async () => {
  const env = { RESET_CREDITS: credits, RESET_OUTCOME: '' };
  const launch = { ...fixture, env };
  const info = await inspectCodex(launch);
  const selection = info.resetCards?.[0]?.selection;
  assert.ok(selection);
  for (const [native, expected] of [['', 'unsupported'], ['noCredit', 'noCredit'],
    ['nothingToReset', 'nothingToReset'], ['alreadyRedeemed', 'alreadyRedeemed'], ['future', 'unconfirmed']] as const) {
    env.RESET_OUTCOME = native;
    assert.equal(await redeemCodexReset(launch, selection, attempt, () => {}), expected);
  }
});
