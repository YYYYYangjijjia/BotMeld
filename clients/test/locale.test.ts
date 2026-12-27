import { test } from 'node:test';
import assert from 'node:assert/strict';
import { english } from '../src/english.ts';
import { setLocale, tr, translated } from '../src/locale.ts';
import { currency, searchMetrics, speechQuota, summary } from '../src/serviceHealth.ts';
import { explain } from '../src/errors.ts';

test('labels update at access time, untranslated text and substitutions stay literal', () => {
  const words = translated({ settings: '设置' });
  try {
    assert.equal(words.settings, '设置');
    assert.equal(summary({kind:'service',provider:'doubao',state:'busy'}),'检查已推迟');
    setLocale('en');
    assert.equal(words.settings, 'Settings');
    assert.equal(tr('向{0}添加 Bot', '我的{0}$&'), 'Add Bot to 我的{0}$&');
    assert.equal(tr('记忆整理'), 'Memory review');
    assert.equal(tr('独立对话'), 'Solo');
    assert.equal(tr('新建独立对话'), 'New Solo chat');
    assert.equal(tr('检索独立对话'), 'Search Solo chats');
    assert.match(tr('独立复核 · 新建隔离会话'), /Independent review/);
    assert.equal(tr('{0} 条待核对', 2), '2 to review');
    for (const code of ['speech_timeout', 'stale_memory', 'dream_busy', 'memory_unavailable'])
      assert.doesNotMatch(explain(code), /\p{Script=Han}/u);
    for (const [key, copy] of Object.entries(english)) {
      assert.doesNotMatch(copy, /independent chats?\b/i, key);
      assert.ok(copy.trim(), key);
      assert.deepEqual(copy.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
      assert.doesNotMatch(copy, /\p{Script=Han}/u);
    }
  } finally {
    setLocale('zh-CN');
  }
  assert.equal(words.settings, '设置');
});

test('Doubao speech cards distinguish a nearly empty pack from unknown allowance and cash', () => {
  const service = {kind:'service',provider:'doubao',state:'verified',billing:{state:'verified',available:88}} as const;
  const pack = {state:'verified', totalHours:20, usedHours:19.999} as const;
  assert.equal(summary(service), '识别会话可用');
  assert.equal(summary({...service, speechPack:{state:'denied'}}), '识别会话可用');
  assert.equal(summary({...service, speechPack:pack}), '剩余不足 1 分钟');
  assert.equal(summary({...service, speechPack:{...pack, usedHours:20}}), '语音包已用完');
  try {
    setLocale('en');
    assert.equal(summary({...service, speechPack:pack}), '<1 min left');
    assert.equal(summary({...service, speechPack:{...pack, usedHours:1.73}}), '18h 16m left');
    assert.equal(summary({...service, speechPack:pack, state:'disabled'}), 'Not enabled');
  } finally {
    setLocale('zh-CN');
  }
});

test('monitor tiles use symbols only and details keep currency codes and fractional credits', () => {
  assert.equal(summary({kind:'service',provider:'tikhub',state:'verified',account:{balance:1.081,freeCredit:.006}}),'$1.081');
  assert.equal(currency(.006,'USD'),'USD $0.006');
  assert.equal(currency(0,'CNY'),'CNY ¥0.00');
  assert.equal(currency(10,'CNY',true),'¥10');
  const pack = {state:'verified',totalHours:30,usedHours:19,free:{totalHours:20,usedHours:18}} as const;
  assert.equal(speechQuota(pack)?.left,2);
  assert.equal(speechQuota(pack)?.level,'warn');
  assert.equal(speechQuota(pack)?.additional,9);
  assert.equal(speechQuota({...pack,free:{totalHours:20,usedHours:19.5}})?.level,'low');
  assert.equal(speechQuota({...pack,usedHours:21,free:{totalHours:20,usedHours:20}})?.left,9);
});

test('Doubao Search displays local API usage separately from cached and merged calls', () => {
  const stats = { month: '2026-12', requests: 0, succeeded: 0, averageMs: 0, cached: 0, merged: 0 };
  assert.deepEqual(searchMetrics(stats), { count: '本月 0 次', rate: '—', time: '—' });
  const search = { ...stats, requests: 4, succeeded: 3, averageMs: 2100, cached: 8, merged: 2 };
  try {
    setLocale('en');
    assert.deepEqual(searchMetrics(search), { count: '4 this month', rate: '75.0%', time: '2.1 s' });
    assert.equal(summary({ kind: 'service', provider: 'doubao-search', state: 'verified', search }), '4 this month');
    assert.equal(summary({ kind: 'service', provider: 'doubao-search', state: 'disabled' }), 'Not enabled');
    assert.doesNotMatch(explain('invalid_search'), /\p{Script=Han}/u);
    assert.doesNotMatch(explain('mcp_quota'), /\p{Script=Han}/u);
  } finally {
    setLocale('zh-CN');
  }
});
