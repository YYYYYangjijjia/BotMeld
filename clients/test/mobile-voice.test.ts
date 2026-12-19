import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendVoice, voiceZone } from '../src/speech.ts';

test('each segment appends once without replacing a manual edit or an existing line break', () => {
  let draft = appendVoice('', '第一段。');
  draft = appendVoice(draft + '（修改）', ' 第二段。');
  draft = appendVoice(draft + '\n', '第三段。');
  assert.equal(draft, '第一段。（修改）\n第二段。\n第三段。');
  assert.equal(appendVoice(draft, '  '), draft);
});

test('voice arcs follow the screen edges, have hysteresis, a neutral gap and a safe bottom', () => {
  assert.equal(voiceZone(0, 65, 'keep'), 'cancel');
  assert.equal(voiceZone(375, 65, 'keep'), 'send');
  assert.equal(voiceZone(375, 10, 'keep'), 'keep');
  assert.equal(voiceZone(240, 68, 'keep'), 'keep');
  assert.equal(voiceZone(240, 68, 'send'), 'send');
  assert.equal(voiceZone(240, 94, 'send'), 'keep');
  for (const zone of ['keep', 'cancel', 'send'] as const) {
    assert.equal(voiceZone(187, 32, zone), 'keep');
    assert.equal(voiceZone(80, 130, zone), 'keep');
    assert.equal(voiceZone(310, 124, zone), 'keep');
    assert.equal(voiceZone(390, 50, zone), 'keep');
  }
});
