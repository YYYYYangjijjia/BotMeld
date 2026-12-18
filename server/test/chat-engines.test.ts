import { engineFixture } from './chat-fixture.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { limits } from '../src/codex/events.ts';
import { claudeQuota } from '../src/chat-engines.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { workspace } from '../src/workspace.ts';

test('credits are distinct from percentages, reset timestamps and context usage', () => {
  assert.deepEqual(limits({ credits: { unlimited: false, balance: '0.00' }, planType: 'pro' }), {
    primary: null,
    secondary: null,
    plan: 'pro',
    credits: { unlimited: false, balance: '0.00' },
  });
  assert.equal(limits({ credits: { balance: 'SECRET' }, planType: 'bad@example.com' }), null);
  assert.equal(limits({ credits: { unlimited: true } })?.credits?.unlimited, true);
  assert.equal(claudeQuota({ used: 400, size: 500 }), null);
  const usage = claudeQuota({
    unifiedWindows: { five_hour: { utilization: 0, resetsAt: 2000 }, seven_day: { utilization: 0.29 } },
  });
  assert.equal(usage?.primary?.remainingPercent, 100);
  assert.equal(usage?.primary?.resetsAt, 2000);
  assert.equal(usage?.secondary?.remainingPercent, 71);
});

test('managed chats switch providers at idle, preserve distinct bindings, hide reasoning and interrupt only their own turn', async (t) => {
  const { app, l, cmd, chat, replies, state } = team(t, { chatEngines: engineFixture(t) });
  cmd('a', 'bot', { name: 'A' });
  const select = (provider: string, model: string | null) => cmd('a', 'model', { provider, model });
  assert.throws(() => select('claude', 'sonnet'), /native_unsupported/);
  const info = await app.inspect('claude');
  assert.equal(info.plan, 'Pro');
  const google = await app.inspect('antigravity');
  assert.equal(google.plan, 'Test plan');
  assert.equal(google.groups?.[0]?.primary?.remainingPercent, 40);
  assert.throws(() => select('claude', 'gem'), /unknown_model/);
  await chat('a', 'first');
  await until(() => replies('a').length === 1 && !state('a')?.active);
  const codex = l.state('a')!.binding!;
  select('claude', 'sonnet');
  const member = workspace(app).members.find((m) => m.id === 'a');
  assert.ok(member && 'provider' in member && member.provider === 'claude');
  await chat('a', 'hello');
  await chat('a', 'again');
  await until(() => replies('a').length === 3 && !state('a')?.active);
  assert.equal((await app.inspect('claude')).quota?.primary?.remainingPercent, 50);
  const claude = l.state('a')!.chatBindings!.claude!;
  select('antigravity', 'gem');
  await chat('a', 'hold');
  await until(() => state('a')?.active?.phase === 'running');
  const turnId = state('a')!.active!.turnId;
  assert.throws(() => select('codex', null), /not_idle/);
  cmd('b', 'chat', { provider: 'claude', model: 'sonnet', name: 'B' });
  await chat('b', 'separate');
  await until(() => replies('b').length === 1);
  assert.notEqual(l.state('b')!.chatBindings!.claude!.nativeId, claude.nativeId);
  await assert.rejects(
    app.command({ kind: 'stop', sessionId: 'a', id: 'late', turnId: 'gone' }),
    /stale_turn/,
  );
  await app.command({ kind: 'stop', sessionId: 'a', id: 'stop', turnId });
  assert.equal(state('a')?.review, undefined);
  select('claude', 'sonnet');
  await chat('a', 'return');
  await until(() => replies('a').at(-1)?.text === 'Claude' && !state('a')?.active);
  assert.deepEqual(l.state('a')!.chatBindings!.claude, claude);
  select('codex', null);
  await chat('a', 'last');
  await until(() => replies('a').at(-1)?.text === 'last' && !state('a')?.active);
  assert.deepEqual(l.state('a')!.binding, codex);
  assert.doesNotMatch(JSON.stringify([app.snapshot(), app.store.after(0, 100), info]), /PRIVATE/);
});
