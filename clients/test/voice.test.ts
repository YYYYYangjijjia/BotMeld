import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DirectSpeech } from '../src/directSpeech.ts';
import { voiceRoute, availableChord, chord, initialVoice, insertVoice, keywords } from '../src/speech.ts';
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

test('direct uses Server capability and device privilege, without overriding a local preference', () => {
  const manager = { manage:true, syncAvailable:true };
  const standard = { manage:false };
  assert.equal(voiceRoute(undefined,manager,true),'synced');
  assert.equal(voiceRoute('relay',manager,true),'relay');
  assert.equal(voiceRoute('synced',standard,true),'relay');
  assert.equal(voiceRoute('local',standard,true),'local');
  assert.equal(voiceRoute(undefined,{manage:true},true),'relay');
  assert.equal(voiceRoute('local',manager,false),'relay');
});
test('an interrupted or incomplete direct transcript never becomes a final message', () => {
  const d = new DirectSpeech({delay:'medium',keywords:[]});
  d.receive({type:'session.created'});
  d.receive({type:'conversation.item.input_audio_transcription.partial',item_id:'1',partial_transcript:'draft'});
  d.finish();
  assert.deepEqual(d.receive({type:'session.closed'}),{kind:'error',error:'speech_incomplete'});
  assert.deepEqual(d.receive({type:'error',error:{code:'authentication_error', message:'private'}}),
    {kind:'error',error:'speech_auth'});
});
