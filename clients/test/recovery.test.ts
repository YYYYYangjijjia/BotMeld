import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Session, Timeline } from '../src/api.ts';
import { explain } from '../src/errors.ts';
import { setLocale } from '../src/locale.ts';
import { recoveryDetails, recoveryNotice, reviewEvidence, runningLabel, sharedInfo, reviewToolStatus } from '../src/recovery.ts';

test('review distinguishes tool receipts, command failures and incomplete actions', () => {
  assert.equal(reviewToolStatus({type:'tool.started'}), '执行结果未确认');
  assert.equal(reviewToolStatus({type:'tool.completed',status:'completed'}), '已完成');
  assert.equal(reviewToolStatus({type:'tool.completed',status:'failed'}), '操作失败');
  assert.equal(reviewToolStatus({type:'tool.completed',status:'completed',exitCode:1}), '操作失败');
  assert.equal(reviewToolStatus({type:'tool.completed',status:'cancelled'}), '已取消');
});

test('review evidence stays on this session and turn, including a specific unconfirmed follow-up', () => {
  const review = { id: 'r', reason: 'unknown', turnId: 'one', outcome: 'failed' as const };
  const input = { sessionId: 'alice', source: 'user', turnId: 'one', id: 'one', text: 'original', at: 43 };
  const timeline = {
    messages: [
      { ...input, sessionId: 'bob', text: 'foreign' },
      { ...input, withdrawn: true, text: 'withdrawn' },
      { ...input, hidden: true, text: 'hidden' },
      { ...input, id: 'more', text: 'second' }, input,
      { ...input, turnId: 'other', text: 'later' },
    ],
    tools: [{ turnId: 'two', type: 'tool.completed' },
      { turnId: 'one', tool: 'contextCompaction', type: 'tool.started' }],
  } as Timeline;
  const evidence = reviewEvidence('alice', review, timeline);
  assert.equal(evidence.excerpt, 'original');
  assert.equal(evidence.at, 43);
  assert.match(evidence.summary, /压缩上下文/);
  assert.equal(reviewEvidence('alice', { ...review, messageId: 'more' }, timeline).excerpt, 'second');
  assert.equal(reviewEvidence('alice', { ...review, messageId: 'gone' }, timeline).input, undefined);
  const session = { active: { turnId: 'two' }, review } as Session;
  assert.equal(runningLabel(session, 'one', true), '本轮失败');
  assert.equal(runningLabel(session, 'two', true), '正在执行');
  assert.equal(runningLabel(session, 'two', false), '结果未确认');
  assert.equal(runningLabel(session, 'old', true), '结果未确认');
});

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
test('Claude verification is separate from login and never retries a sent message', () => {
  for (const verificationOnly of [true, undefined] as const) {
    const notice = recoveryNotice({ paused: true, recovery: undefined, review: {
      id: 'blocked', reason: 'verification_required', outcome: 'failed', provider: 'claude', verificationOnly,
    } })!;
    assert.equal(notice.short, '账号待验证');
    assert.match(notice.message, verificationOnly ? /未调用工具/ : /核对本轮操作/);
    assert.doesNotMatch(notice.message, /登录/);
    assert.equal(notice.action, undefined);
  }
});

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
