import { join } from 'node:path';
import { delay } from '../src/common.ts';
import type { Launch } from '../src/codex/host.ts';
export const fixture: Launch = {
  cwd: import.meta.dirname,
  bin: process.execPath,
  args: [join(import.meta.dirname, 'fixtures', 'peer.mjs')],
  env: {},
};
export async function until(predicate: () => unknown, ms = 3000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error('timed out waiting for condition');
    await delay(5);
  }
}
