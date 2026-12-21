import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { previewStore } from '../electron/preview-cache.ts';
import { Api } from '../src/api.ts';
import { mobilePlatform } from '../src/mobile.ts';
import type { Platform, PreviewCommand } from '../src/platform.ts';
import { cachedPreview, previewDirectory, clearPreviews, previewLimit } from '../src/preview-cache.ts';
import { readProjectFile, readFile, type Stored } from '../src/files.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'bm-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const account = { instanceId: 'one', deviceId: 'device' };
  const open = () => previewStore(root, () => account);
  const disk = open();
  const previewCache = async (request: PreviewCommand) => ({ ok: true as const, data: await disk(request) });
  const api = new Api({ previewCache } as Platform);
  return { account, open, disk, api };
}
const yes = () => true;
const noop = () => {};
const content = new Uint8Array([0, 10, 11, 255]);
test('preview cache survives reopening, isolates pairings, and never accepts paths or corrupt content', async (t) => {
  const { api, disk, account, open } = await fixture(t);
  let loads = 0;
  const read = () =>
    cachedPreview(
      api,
      ['folder', 'file', 'revision'],
      '实验.png',
      4,
      yes,
      async () => {},
      async () => {
        loads++;
        return content;
      },
    );
  await read();
  const list = await previewDirectory(api);
  assert.equal(list.items[0].name, '实验.png');
  const key = list.items[0].key;
  assert.ok(await open()({ kind: 'read', key }));
  assert.deepEqual(await read(), content);
  assert.equal(loads, 1);
  await assert.rejects(disk({ kind: 'remove', keys: [key, '../escape'] }), /invalid_cache/);
  await assert.rejects(disk({ kind: 'read', key: '../escape' }), /invalid_cache/);
  account.instanceId = 'two';
  assert.equal((await previewDirectory(api)).items.length, 0);
  account.instanceId = 'one';
  await writeFile(join(list.directory, key), 'not complete');
  assert.deepEqual(await read(), content);
  assert.equal(loads, 2);
  await disk({ kind: 'forget' });
  assert.equal((await previewDirectory(api)).items.length, 0);
});

test('recheck project revision and attachment access before rendering a local copy', async (t) => {
  const { api } = await fixture(t);
  const entry = { name: 'notes.pdf', bytes: 4, revision: 'one', folder: false, updatedAt: 0 };
  let available = true,
    chunks = 0;
  const attachment = {
    id: 'original',
    sessionId: 'sess',
    messageId: 'msg',
    bytes: 4,
    name: 'data.zip',
    hash: createHash('sha256').update(content).digest('hex'),
  } as Stored;
  api.platform.call = async (route, params) => ({
    ok: true,
    data:
      route === 'attachments'
        ? { items: available ? [attachment] : [] }
        : params?.offset !== undefined
          ? {
              id: attachment.id,
              revision: entry.revision,
              bytes: 4,
              content: Buffer.from(content).toString('base64'),
              offset: 0,
              count: ++chunks,
            }
          : { items: available ? [entry] : [] },
  });
  const read = () => readProjectFile(api, { projectId: 'work' }, entry.name, entry, yes, noop);
  const uploaded = () => readFile(api, attachment, yes, noop);
  await read();
  await uploaded();
  assert.deepEqual(await read(), content);
  assert.deepEqual(await uploaded(), content);
  assert.equal(chunks, 2);
  available = false;
  await assert.rejects(read(), /project_file_changed/);
  await assert.rejects(uploaded(), /attachment_changed/);
  available = true;
  entry.revision = 'two';
  await read();
  assert.equal(chunks, 3);
  const { items } = await previewDirectory(api);
  await clearPreviews(
    api,
    items.slice(0, 2).map((i) => i.key),
  );
  assert.equal((await previewDirectory(api)).items.length, 1);
  await clearPreviews(api);
  assert.equal((await previewDirectory(api)).used, 0);
});

test('manual clear invalidates an in-flight write and storage failure does not block an online preview', async (t) => {
  const { api } = await fixture(t);
  const started = Promise.withResolvers<void>(),
    done = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const load = cachedPreview(
    api,
    ['one'],
    'one',
    4,
    yes,
    async () => {},
    () => {
      started.resolve();
      return done.promise;
    },
  );
  await started.promise;
  await clearPreviews(api);
  done.resolve(content);
  assert.deepEqual(await load, content);
  assert.equal((await previewDirectory(api)).items.length, 0);
  api.platform.previewCache = async () => ({ ok: false, error: 'disk_unavailable' });
  assert.deepEqual(
    await cachedPreview(
      api,
      ['one'],
      'one',
      4,
      yes,
      async () => {},
      async () => content,
    ),
    content,
  );
});
test('cache evicts the oldest entry to stay within its byte budget', async (t) => {
  const { api } = await fixture(t);
  const removed: string[] = [];
  api.platform.previewCache = async (q) => {
    if (q.kind === 'list')
      return {
        ok: true,
        data: {
          directory: 'test',
          items: [
            { key: 'older', at: 1, size: previewLimit - 8 },
            { key: 'newer', at: 2, size: 8 },
          ],
        },
      };
    if (q.kind === 'remove') removed.push(...q.keys);
    return { ok: true, data: null };
  };
  await cachedPreview(
    api,
    ['one'],
    'one',
    4,
    yes,
    async () => {},
    async () => content,
  );
  assert.deepEqual(removed, ['older']);
});
test('mobile preview bridge transports binary bytes without sending a cache path or touching network routes', async () => {
  let file: string | undefined;
  const platform = mobilePlatform({
    async addListener() {},
    async invoke(q) {
      assert.equal(q.action, 'previewCache');
      assert.equal('path' in q, false);
      if (q.kind === 'write') file = String(q.content);
      return { data: q.kind === 'read' ? file : null };
    },
  });
  const key = 'f'.repeat(64);
  await platform.previewCache!({ kind: 'write', key, bytes: content });
  assert.deepEqual(await platform.previewCache!({ kind: 'read', key }), { ok: true, data: content });
});
