import { Resvg } from '@resvg/resvg-js';
import { readFile } from 'node:fs/promises';

// Use the same artwork and contrast backing in Explorer and the Windows tray.
const svg = (await readFile(new URL('../public/mark.svg', import.meta.url), 'utf8'))
  .replace(
    '><path',
    '><rect width="28" height="28" rx="6" fill="#f6f9ff"/><g transform="translate(2 2) scale(.85)"><path',
  )
  .replace('</svg>', '</g></svg>');

export function appIcon(size) {
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());
}
