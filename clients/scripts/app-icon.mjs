import { Resvg } from '@resvg/resvg-js';
import { readFile } from 'node:fs/promises';

// Use the same artwork and contrast backing in Explorer and the Windows tray.
const svg = (await readFile(new URL('../public/mark.svg', import.meta.url), 'utf8'))
  .replace('</defs>', '</defs><rect width="32" height="32" rx="7" fill="#f6f9ff"/>');

export function appIcon(size) {
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());
}
