import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { appIcon } from './app-icon.mjs';

// Use the shared mark, inset within the adaptive icon mask and splash screen.
assert.equal(process.cwd(), join(process.env.BM_RUN, 'work/clients'));
const res = join(process.env.BM_RUN, 'tmp/android/app/src/main/res');
const svg = (await readFile('public/mark.svg', 'utf8')).replace('0 0 32 32', '-5 -5 42 42');
for (const [density, scale] of Object.entries({mdpi:1, hdpi:1.5, xhdpi:2, xxhdpi:3, xxxhdpi:4})) {
  const dir = join(res, 'mipmap-' + density);
  const legacy = appIcon(48 * scale);
  for (const name of ['ic_launcher.png','ic_launcher_round.png']) await writeFile(join(dir,name), legacy);
  const foreground = new Resvg(svg, {fitTo:{mode:'width',value:108*scale}}).render().asPng();
  await writeFile(join(dir,'ic_launcher_foreground.png'), foreground);
}
