import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { inspectDirectory } from '../src/directory-inspect.ts';
import { directory } from '../src/repositories/paths.ts';

test('top twenty, sparse files, deep totals, filters and bounded traversal', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-usage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let i = 1; i <= 25; i++) {
    const dir = join(root, 'set-' + i);
    mkdirSync(dir);
    const file = join(dir, 'test.dat');
    writeFileSync(file, 'x');
    truncateSync(file, i * 10000);
  }
  const scope = { root, pin: directory(root), rest: [], allowed: () => true, recheck: () => {} };
  const run = async (opts = {}) =>
    JSON.parse(
      await inspectDirectory(
        scope,
        { action: 'usage', sortBy: 'logical', ...opts },
        new AbortController().signal,
      ),
    );
  const result = await run();
  assert.equal(result.complete, true);
  assert.equal(result.totals.files, 25);
  assert.equal(result.totals.directories, 25);
  assert.equal(result.files.length, 20);
  assert.equal(result.directories.length, 20);
  assert.equal(result.files[0].path, 'set-25/test.dat');
  assert.equal(result.directories[19].path, 'set-6');
  assert.ok(result.files[0].allocatedBytes < result.files[0].logicalBytes);
  assert.equal(result.byExtension[0].logicalBytes, 3250000);
  assert.equal(result.truncated.files, true);
  const filtered = await run({
    exclude: ['set-25', 'set-24/test.dat'],
    extensions: ['DAT'],
    minBytes: 220000,
  });
  assert.equal(filtered.totals.files, 2);
  assert.equal(filtered.files[0].logicalBytes, 230000);
  assert.equal(filtered.skipped.excluded, 2);
  const cut = await run({ scanDepth: 1 });
  assert.equal(cut.complete, false);
  assert.equal(cut.skipped.depth, 25);
  const stopped = await run({ maxEntries: 8 });
  assert.equal(stopped.stop, 'entries');
  assert.equal(stopped.complete, false);
  assert.equal(stopped.visited, 8);
  const abort = new AbortController();
  const pending = inspectDirectory(scope, { action: 'usage' }, abort.signal);
  await assert.rejects(run(), /busy/);
  abort.abort();
  await assert.rejects(pending, /cancelled/);
  assert.equal((await run({ modifiedBefore: 1 })).totals.files, 0);
});
