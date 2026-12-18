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
    assert.doesNotMatch(explain('speech_timeout'), /\p{Script=Han}/u);
    for (const [key, copy] of Object.entries(english)) {
      assert.ok(copy.trim(), key);
      assert.deepEqual(copy.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
      assert.doesNotMatch(copy, /\p{Script=Han}/u);
    }
  } finally {
    setLocale('zh-CN');
  }
  assert.equal(words.settings, '设置');
});
