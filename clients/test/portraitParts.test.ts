import assert from 'node:assert/strict';
import test from 'node:test';
import { artwork, expression } from '../src/portraitParts.ts';

function tones(svg: string) {
  return Array.from(svg.matchAll(/hsl\(([\d.]+),([\d.]+)%,([\d.]+)%\)/g), m => m.slice(1).map(Number));
}

test('tassel colors rotate together while the white face and gold stay fixed', () => {
  for (const orb of [false, true]) {
    const original = artwork('tassel', '#f3f1fa', orb)!;
    assert.ok(original.back.includes('#CF8398'));
    const mint = artwork('tassel', '#69BDAE', orb)!;
    const [ear] = tones(mint.back);
    const [tip] = tones(mint.front);
    assert.ok(Math.abs(ear[0] - 260) < 2 && Math.abs(tip[0] - ear[0]) < 4);
    assert.ok(ear[2] + 10 < tip[2]);
    assert.match(mint.front, /radialGradient id="tuft".*stop-color="#69BDAE".*stop-opacity="0"/);
    assert.equal(mint.front.match(/url\(#tuft\)/g)?.length, 2);
    assert.equal(mint.faceColor, original.faceColor);
    assert.equal(mint.front.includes('#FFDE87'), !orb);
    for (const grey of ['#ffffff', '#000000', '#808081']) {
      const parts = artwork('tassel', grey, orb)!;
      const muted = tones(parts.back + parts.front);
      assert.ok(muted.length && muted.every(([, saturation]) => saturation < 10));
    }
  }
});

test('mint wing bear keeps adjacent hues, wing cat keeps a contrasting accent', () => {
  const bear = tones(artwork('wingbear', '#69BDAE', false)!.back)[0];
  const cat = tones(artwork('wingcat', '#69BDAE', false)!.back)[0];
  assert.ok(Math.abs(bear[0] - 169) < 12);
  assert.ok(Math.abs(cat[0] - 108) < 6);
});

test('asking mouths have a warm gradient and tongue independent of the usual smile', () => {
  for (const kind of ['ghost', 'mochi', 'tassel', 'wingbear', 'wingcat', 'mooncat', 'whale', 'axolotl'] as const) {
    const mouth = expression(kind, 'asking');
    assert.match(mouth, /linearGradient id="mouth".*#79253B.*#DA6977/);
    assert.ok(mouth.includes('url(#mouth)') && mouth.includes('#F79AA4'));
    assert.ok(!expression(kind, 'idle').includes('url(#mouth)'));
  }
});

test('moonbell cats keep pink inner ears in both original and black coats and wear the bell behind the Worker face', () => {
  for (const color of ['#F1EAF5', '#464754', '#000000']) {
    const bot = artwork('mooncat', color, false)!;
    const worker = artwork('mooncat', color, true)!;
    assert.ok(bot.back.includes('#F5ADC0') && worker.back.includes('#F5ADC0'));
    assert.ok(!bot.back.includes('tailbell') && worker.back.includes('tailbell'));
    assert.ok(bot.front.includes('#FFCF62') && !worker.front.includes('#FFCF62'));
    assert.ok(worker.back.includes('#FFCF62'));
  }
});

test('axolotl frill highlights follow the coat without mixing CSS strings as hex colors', () => {
  for (const orb of [false, true]) {
    for (const color of ['#B389DE', '#69BDAE', '#ffffff', '#000000']) {
      const { back } = artwork('axolotl', color, orb)!;
      assert.doesNotMatch(back, /NaN/);
      const [base, highlight] = tones(back);
      assert.ok(highlight[2] > base[2]);
    }
  }
});
