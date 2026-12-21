import type { TestContext } from 'node:test';
import type { Runtime } from '../src/runtime.ts';
import { digest } from '../src/common.ts';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import sharp from 'sharp';

// Reproduce the old journal format, with no file path or assistant Markdown.
export async function imageReceipts(t: TestContext, app: Runtime, session: string, count: number) {
  const home = mkdtempSync(join(tmpdir(), 'bm-gallery-'));
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
    rmSync(home, { recursive: true, force: true });
  });
  const thread = 'test-thread';
  app.store.db
    .prepare(
      `INSERT INTO managed_threads(key,session,engine,account,native,archived)
    VALUES(?,?,'codex','test',?,1)`,
    )
    .run(thread, session, thread);
  const dir = join(home, 'generated_images', thread);
  mkdirSync(dir, { recursive: true });
  const png = await sharp({ create: { width: 800, height: 480, channels: 3, background: '#264849' } })
    .png()
    .toBuffer();
  return app.store.transaction(() =>
    Array.from({ length: count }, (_, i) => {
      const turnId = 'generated';
      const native = 'exec-test-' + i;
      const itemId = digest([session, turnId, native]).slice(0, 24);
      const file = join(dir, native + '.png');
      writeFileSync(file, png);
      const event = { turnId, itemId, tool: 'imageGeneration' };
      app.store.append(session, { type: 'tool.started', ...event, status: 'inProgress' }, 'codex');
      const receipt = app.store.append(
        session,
        { type: 'tool.completed', ...event, status: 'completed' },
        'codex',
      );
      return { file, png, generated: String(receipt.seq), path: 'image-' + itemId + '.png' };
    }),
  );
}
