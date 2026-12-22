import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Member, Session } from '../src/api.ts';
import { currentThread, windowUsage, changeLabel, type NativeThread } from '../src/nativeContext.ts';
import { setLocale } from '../src/locale.ts';

test('native window follows the active member and binding, including a real zero', () => {
  const thread = {
    current: true,
    engine: 'claude',
    used: 0,
    capacity: 1_000_000,
    measuredModel: 'opus',
  } as NativeThread;
  const other = { ...thread, current: false, used: 900_000 };
  const threads = { recent: [other, thread] } as NonNullable<Session['threads']>;
  const session = { id: 'one', model: 'opus', threads } as Session;
  for (const role of ['bot', 'worker']) {
    const m = { sessionId: 'one', provider: 'claude', model: 'opus', role } as Member;
    const read = (override: Partial<Member> = {}, online = true) =>
      currentThread({ ...m, ...override }, session, online);
    assert.equal(read(), thread);
    assert.equal(windowUsage(read()).short, '0 / 1M');
    assert.equal(windowUsage(read()).label, '0%');
    for (const changes of [
      { sessionId: 'two' },
      { provider: undefined },
      { provider: 'antigravity' as const },
      { model: 'sonnet' },
      { quick: true },
      { direct: true },
    ])
      assert.equal(read(changes), undefined);
    assert.equal(read({}, false), undefined);
    assert.equal(
      currentThread(m, { ...session, threads: { ...threads, pending: 'manual' } }, true),
      undefined,
    );
    assert.equal(currentThread(m, { ...session, threads: { ...threads, recent: [other] } }, true), undefined);
  }
  assert.equal(windowUsage({ ...thread, used: undefined }).label, '—');
  assert.equal(windowUsage({ ...thread, unknown: true }).short, '— / 1M');
  assert.equal(windowUsage({ ...thread, used: 880000 }).near, false);
  assert.equal(windowUsage({ ...thread, used: 880000, threshold: 967000 }).near, true);
  assert.equal(windowUsage({ ...thread, used: 30081 }).hint, '上下文已用 30,081 / 1,000,000 tokens（3%）');
});

test('compaction displays measured changes in either direction and does not divide by zero', () => {
  assert.equal(changeLabel(516898, 30081), '减少 94%');
  assert.equal(changeLabel(2172, 2622), '增加 21%');
  assert.equal(changeLabel(0, 10), '增加 10 tokens');
  assert.equal(changeLabel(9812, 9812), '无变化');
  setLocale('en');
  try {
    assert.equal(changeLabel(516898, 30081), 'Down 94%');
    assert.equal(windowUsage().short, '— / —');
  } finally {
    setLocale('zh-CN');
  }
});
