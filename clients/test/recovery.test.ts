import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../src/api.ts';
import { explain } from '../src/errors.ts';
import { setLocale } from '../src/locale.ts';
import { recoveryDetails, recoveryNotice, sharedInfo } from '../src/recovery.ts';

const recovery: NonNullable<Session['recovery']> = {
  id: 'recover',
  category: 'busy',
  stage: 'resume',
  reason: 'thread_busy',
  retries: 3,
  method: 'untrusted raw method',
  rpcCode: -32000,
  status: 'waiting',
};
const review = {
  id: 'review',
  reason: 'engine_rpc_error',
  canRecheck: true,
  diagnostic: recovery,
};
const base = { recovery, paused: false, review: undefined };

test('retry, read-only reconciliation and manual confirmation remain separate', () => {
  assert.equal(recoveryNotice({ ...base, recovery: undefined }), undefined);
  for (const status of ['waiting', 'retrying', 'failed'] as const) {
    const notice = recoveryNotice({ ...base, recovery: { ...recovery, status } });
    assert.equal(notice?.action, 'retry');
    assert.ok(!notice?.review);
  }
  assert.equal(recoveryNotice({ ...base, paused: true })?.action, 'resume');
  for (const status of ['running', 'checking'] as const) {
    const notice = recoveryNotice({ ...base, recovery: { ...recovery, status }, review });
    assert.ok(notice && !notice.action && !notice.review);
  }
  const uncertain = recoveryNotice({ ...base, paused: true, review });
  assert.ok(uncertain?.review);
  assert.equal(uncertain.action, 'recheck');
  const legacy = recoveryNotice({
    ...base,
    recovery: undefined,
    review: { id: 'old', reason: 'engine_rpc_error' },
  });
  assert.ok(legacy?.review && !legacy.action);
  assert.doesNotMatch(legacy.message, /engine_rpc_error/);
});

test('recovery labels and shared Codex limits are localized without exposing provider data', () => {
  const unsafe = { ...recovery, reason: 'internal_token_123', method: '/private/path' };
  assert.deepEqual(recoveryDetails(unsafe), {
    stage: '恢复会话',
    reason: undefined,
    retries: 3,
    rpcCode: -32000,
  });
  for (const reason of [
    'engine_rpc_error',
    'stale_recovery',
    'recovery_in_progress',
    unsafe.reason,
    '__proto__',
  ])
    assert.doesNotMatch(explain(reason), /_|RPC/);
  assert.equal(sharedInfo(undefined), undefined);
  try {
    setLocale('en');
    for (const category of [
      'busy',
      'login',
      'quota',
      'permission',
      'missing',
      'configuration',
      'transient',
      'unknown',
    ] as const) {
      const notice = recoveryNotice({ ...base, recovery: { ...unsafe, category, status: 'failed' } })!;
      assert.equal(notice.action, 'retry');
      assert.doesNotMatch(notice.message, /\p{Script=Han}|internal_token|private|RPC/u);
    }
    assert.equal(recoveryDetails(recovery).stage, 'Restoring the chat');
    const shared = sharedInfo({ shared: true, sharedLimited: true, sharedReadOnly: true });
    assert.match(shared!.text, /read-only.*reload/);
  } finally {
    setLocale('zh-CN');
  }
});

test('a known terminal result and the reason are visible before opening technical details', () => {
  const notice = (outcome: 'completed' | 'interrupted' | 'failed') =>
    recoveryNotice({
      paused: true,
      recovery: undefined,
      review: {
        ...review,
        outcome,
        canRecheck: false,
        diagnostic: { ...recovery, stage: 'running', reason: 'quota_exhausted', category: 'quota' },
      },
    })!;
  assert.match(notice('completed').message, /已结束/);
  assert.match(notice('interrupted').message, /已中断/);
  assert.match(notice('failed').message, /额度已用完/);
  assert.equal(notice('failed').action, undefined);
  assert.doesNotMatch(notice('failed').message, /engine_|untrusted/);
});

test('a changed binding does not imply logout or name the wrong engine', () => {
  const login = { ...recovery, status: 'failed', category: 'login' } as const;
  for (const [provider, name] of [['antigravity','Antigravity'], ['claude','Claude Code'], [undefined,'Codex']] as const) {
    const notice = (reason: string) => recoveryNotice({ ...base, recovery: { ...login, reason } }, provider)!.message;
    assert.ok(notice('login_required').includes(name));
    assert.ok(notice('profile_changed').includes(name));
    assert.doesNotMatch(notice('profile_changed'), /登录/);
    try {
      setLocale('en');
      assert.match(notice('profile_changed'), /binding/);
      assert.ok(notice('unidentified_profile').includes(name));
    } finally { setLocale('zh-CN'); }
  }
});
