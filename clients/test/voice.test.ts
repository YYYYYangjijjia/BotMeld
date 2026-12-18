import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableChord, chord, initialVoice, insertVoice, keywords } from '../src/speech.ts';
test('dictation hotkeys preserve app shortcuts, editing and composition', () => {
  const key = (code: string, mods = {}) => ({
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });
  const ctrl = { ctrlKey: true };
  for (const e of [
    key('Space'),
    key('ControlLeft'),
    key('KeyV', ctrl),
    key('KeyK', ctrl),
    key('KeyI', { ...ctrl, shiftKey: true }),
    key('F4', { altKey: true }),
    key('KeyC', { altKey: true, ...ctrl }),
  ])
    assert.equal(availableChord(e), false);
  const original = key('KeyM', { ...ctrl, shiftKey: true });
  assert.equal(chord(original), initialVoice.shortcut);
  assert.ok(availableChord(original) && availableChord(key('F8')));
  assert.equal(initialVoice.autoSend, false);
  assert.equal(initialVoice.mode, 'hold');
});
test('streaming replaces the selection, dynamic hints omit paths and duplicates', () => {
  assert.equal(insertVoice('leftright', 4, 4, 'middle'), 'leftmiddleright');
  assert.equal(insertVoice('1 old 2', 2, 5, 'new'), '1 new 2');
  assert.deepEqual(
    keywords(['ＢotMeld', 'botmeld', 'a/b', 'C:\\file', '\tword  two', '   ', 'a'.repeat(33)]),
    ['BotMeld', 'word two'],
  );
});
