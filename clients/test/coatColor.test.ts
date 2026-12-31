import assert from 'node:assert/strict';
import test from 'node:test';
import { toHex, toHSV } from '../src/coatColor.ts';
import { companions } from '../../server/src/work/companions.ts';

test('the wheel preserves original coat colours, greys and the hue seam', () => {
  for (const color of [...companions.map(p=>p.color),'#000000','#FFFFFF','#121212','#FF0001','#FF0100']) {
    assert.equal(toHex(toHSV(color)),color);
  }
  for (const [i,hex] of ['#FF0000','#FFFF00','#00FF00','#00FFFF','#0000FF','#FF00FF','#FF0000'].entries()) {
    assert.equal(toHex({h:i*60,s:1,v:1}),hex);
  }
});
