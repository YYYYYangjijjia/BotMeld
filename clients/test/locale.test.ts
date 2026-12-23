import { test } from 'node:test';
import assert from 'node:assert/strict';
import { english } from '../src/english.ts';
import { setLocale, tr, translated } from '../src/locale.ts';
import { explain } from '../src/errors.ts';

test('labels update at access time, untranslated text and substitutions stay literal', () => {
  const words = translated({ settings: '设置' });
  try {
    assert.equal(words.settings, '设置');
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
