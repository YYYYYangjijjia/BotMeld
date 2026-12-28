import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cacheGroups, localItems } from '../src/local-cache.ts';
import { previewStore } from '../electron/preview-cache.ts';
import { Api, type Member } from '../src/api.ts';
import { mobilePlatform } from '../src/mobile.ts';
import type { Platform, PreviewCommand } from '../src/platform.ts';
import {
  cachedPreview,
  localPicture,
  pictureIdentity,
  previewDirectory,
  clearPreviews,
  previewGroups,
  previewLimits,
  previewOrigin,
  previewTag,
  MiB,
  setPreviewLimit,
} from '../src/preview-cache.ts';
import { readProjectFile, readFile, type Stored } from '../src/files.ts';
import { pinchScale, stripGlide, zoomAt } from '../src/photoMotion.ts';

test('picture pinch resists both limits without moving the focal point on rebound', () => {
  assert.deepEqual([0, .3, 1, 2.5, 5, 7, 11].map(pinchScale), [.7, .7, 1, 2.5, 5, 6, 6]);
  assert.ok(pinchScale(.9) > .9 && pinchScale(.9) < 1);
  assert.ok(pinchScale(5.5) < 5.5 && pinchScale(5.5) > 5);
  const focus = { x: 90, y: -90 };
  const overshoot = zoomAt({ x: 0, y: 0, z: 1 }, 6, focus);
  assert.deepEqual(zoomAt(overshoot, 5, focus), zoomAt({ x: 0, y: 0, z: 1 }, 5, focus));
});

test('mouse strip uses release velocity, loses momentum at rest and respects both ends', () => {
  assert.equal(stripGlide(166, 300, 3, -.6, 0).distance, -66);
  assert.equal(stripGlide(166, 300, 3, -.6, 240).distance, 34);
  assert.equal(stripGlide(166, 300, 3, -5, 0).distance, -166);
  assert.equal(stripGlide(166, 300, 3, 5, 0).distance, 134);
});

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

function preferences(t: TestContext) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const device = {
    saved: null as string | null,
    getItem() {
      return this.saved;
    },
    setItem(_key: string, value: string) {
      this.saved = value;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: device });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return device;
}

test('preview capacity defaults to 1 GiB and is a validated preference on this device', async (t) => {
  const device = preferences(t);
  const { api, open } = await fixture(t);
  assert.equal((await previewDirectory(api)).limitMiB, 1024);
  device.saved = '256';
  assert.equal((await previewDirectory(api)).limitMiB, 1024);
  for (const amount of [511, 512.5, NaN, Infinity, 8193]) {
    await assert.rejects(setPreviewLimit(api, amount), /invalid_preview_limit/);
  }
  assert.equal(device.saved, '256');
  await setPreviewLimit(api, 8192);
  const reopened = open();
  const next = new Api({
    previewCache: async (request: PreviewCommand) => ({ ok: true, data: await reopened(request) }),
  } as Platform);
  assert.equal((await previewDirectory(next)).limitMiB, 8192);
  await clearPreviews(next);
  assert.equal((await previewDirectory(next)).limitMiB, 8192);
  device.saved = null;
  assert.equal((await previewDirectory(next)).limitMiB, 1024);
});

test('reducing the local budget evicts only old entries and pending downloads observe the new limit', async (t) => {
  const device = preferences(t);
  const { api } = await fixture(t);
  // Model 544 MiB of previews without allocating file bodies.
  let items = Array.from({ length: 17 }, (_, i) => ({ key: String(i), at: i, size: 32 * MiB }));
  const removed: string[] = [];
  api.platform.previewCache = async (request) => {
    if (request.kind === 'list') return { ok: true, data: { directory: 'test', items } };
    if (request.kind === 'remove') {
      removed.push(...request.keys);
      items = items.filter((item) => !request.keys.includes(item.key));
    }
    if (request.kind === 'write') items.push({ key: request.key, size: request.bytes.length, at: 30 });
    return { ok: true, data: null };
  };
  const started = Promise.withResolvers<void>();
  const done = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const load = cachedPreview(
    api,
    ['new'],
    'new',
    content.length,
    yes,
    async () => {},
    () => {
      started.resolve();
      return done.promise;
    },
  );
  await started.promise;
  await setPreviewLimit(api, 512);
  assert.equal(device.saved, '512');
  assert.deepEqual(removed, ['0']);
  assert.equal((await previewDirectory(api)).used, 512 * MiB);
  done.resolve(content);
  assert.deepEqual(await load, content);
  assert.deepEqual(removed, ['0', '1']);
  assert.ok((await previewDirectory(api)).used <= 512 * MiB);
  await setPreviewLimit(api, 2048);
  assert.deepEqual(removed, ['0', '1']);
});

test('storage errors leave existing previews intact and distinguish a failed cleanup', async (t) => {
  const device = preferences(t);
  const { api } = await fixture(t);
  let removals = 0;
  api.platform.previewCache = async (request) => {
    if (request.kind === 'list')
      return { ok: true, data: { directory: 'test', items: [{ key: 'old', at: 1, size: 512 * MiB + 1 }] } };
    if (request.kind === 'remove') removals++;
    return { ok: false, error: 'disk_unavailable' };
  };
  const save = device.setItem;
  device.setItem = () => {
    throw Error('unavailable');
  };
  await assert.rejects(setPreviewLimit(api, 512), /preview_limit_save_failed/);
  assert.equal(removals, 0);
  device.setItem = save;
  await assert.rejects(setPreviewLimit(api, 512), /preview_limit_cleanup_failed/);
  assert.equal(removals, 1);
  assert.equal((await previewDirectory(api)).limitMiB, 512);
});

test('small files above the old count cap survive new writes and limit changes', async (t) => {
  preferences(t);
  const { api } = await fixture(t);
  const items = Array.from({ length: 1024 }, (_, i) => ({ key: String(i), at: i, size: 4096 }));
  const removed: string[] = [];
  api.platform.previewCache = async (request) => {
    if (request.kind === 'list') return { ok: true, data: { directory: 'test', items } };
    if (request.kind === 'write') items.push({ key: request.key, at: 2000, size: request.bytes.length });
    if (request.kind === 'remove') removed.push(...request.keys);
    return { ok: true, data: null };
  };
  await cachedPreview(
    api,
    ['item'],
    'file',
    4,
    yes,
    async () => {},
    async () => content,
  );
  await setPreviewLimit(api, 512);
  assert.equal(items.length, 1025);
  assert.deepEqual(removed, []);
});

test('authorized legacy hits gain a source and grouped cleanup preserves other projects', async (t) => {
  const { api } = await fixture(t);
  const member = (id: string, project: string) =>
    ({
      id,
      sessionId: 'session-' + id,
      scope: { kind: 'project', id: project },
      role: 'bot',
    }) as Member;
  const a = member('a', 'first'),
    b = member('b', 'second');
  const worker: Member = { ...a, role: 'worker', id: 'w', sessionId: 'worker-session', managerId: a.id, creatorId: b.id };
  let loads = 0;
  const read = (id: string, source?: Member, allowed = true) =>
    cachedPreview(
      api,
      [id],
      'same.png',
      4,
      yes,
      async () => {
        if (!allowed) throw Error('denied');
      },
      async () => {
        loads++;
        return content;
      },
      { origin: previewOrigin(source) },
    );
  const list = async () => (await previewDirectory(api)).items;
  await read('legacy');
  await assert.rejects(read('legacy', a, false), /denied/);
  assert.equal((await list())[0].bot, undefined);
  await read('legacy', worker);
  await read('legacy', member('c', 'first'));
  await read('second', a);
  await read('other', b);
  await read('uncategorized');
  assert.equal(loads, 4);
  const items = await list();
  const previews = await previewDirectory(api);
  const file = items.find(x => x.session === previewTag(worker.sessionId))!;
  assert.equal(file.bot, previewTag(a.id));
  const chats = { ...previews, items: [{ ...file, key: 'messages', size: 100 }] };
  const scoped = localItems(chats, previews, worker.sessionId);
  assert.deepEqual(scoped.map(i => i.kind), ['history', 'preview']);
  assert.equal(localItems(chats, previews, a.sessionId).length, 1);
  const all = localItems(chats, previews);
  assert.equal(cacheGroups(all,'session').length, 4);
  assert.equal(cacheGroups(all,'file').length, 4);
  assert.equal(cacheGroups(all,'bot').find(g=>g.tag===previewTag(a.id))!.items.length, 3);
  assert.equal(cacheGroups(all,'project').find(g=>g.tag===previewTag('first'))!.history, 100);
  const first = previewGroups(items, 'project').find((g) => g.tag === previewTag('first'))!;
  const bot = previewGroups(items, 'bot').find((g) => g.tag === previewTag(a.id))!;
  assert.equal(bot.keys.length, 2);
  assert.deepEqual(first.keys, bot.keys);
  assert.equal(
    first.size,
    items.filter((x) => x.bot === bot.tag).reduce((n, x) => n + x.size, 0),
  );
  await clearPreviews(api, first.keys);
  assert.equal((await list()).length, 2);
  assert.ok((await list()).some((x) => x.project === previewTag('second')));
  assert.ok((await list()).some((x) => !x.project));
});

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

test('thumbnails and originals have distinct keys but one budget and one session cleanup', async t => {
  const { api } = await fixture(t);
  const origin = { session: previewTag('my-session') };
  const identity = ['attachment', 'my-session', 'photo-id', 'revision'];
  const small = content.slice(0, 2);
  let encodes = 0;
  const thumbnail = () => cachedPreview(api, identity, 'photo · thumbnail', 'thumbnail', yes,
    async () => {}, async () => { encodes++; return small; }, { origin });
  const original = () => cachedPreview(api, identity, 'photo', content.length, yes,
    async () => {}, async () => content, { origin });
  await thumbnail();
  assert.equal((await previewDirectory(api)).items.length, 1);
  await original();
  assert.deepEqual(await thumbnail(), small);
  assert.deepEqual(await original(), content);
  assert.equal(encodes, 1);
  const dir = await previewDirectory(api);
  const session = localItems(undefined, dir, 'my-session');
  assert.equal(session.length, 2);
  assert.equal(dir.used, session[0].size + session[1].size);
  await clearPreviews(api, session.map(item => item.key));
  assert.equal((await previewDirectory(api)).used, 0);
  await thumbnail();
  assert.equal(encodes, 2);
});

test('sent images read locally by pairing, message and attachment, never partial bytes or a similar file', async t => {
  const { api, account, open } = await fixture(t);
  const item = { id: 'one', name: 'photo.png', sessionId: 'chat', messageId: 'msg', bytes: content.length,
    hash: createHash('sha256').update(content).digest('hex') } as Stored;
  const small = content.slice(0, 1);
  await cachedPreview(api, pictureIdentity('chat', 'msg', item), 'preview', 'thumbnail', yes,
    async () => {}, async () => small, { origin: { session: previewTag('chat') }, sourceHash: item.hash });
  const offsets: number[] = [];
  let interrupted = true;
  api.platform.call = async (_, params) => {
    const offset = Number(params?.offset);
    offsets.push(offset);
    if (interrupted && offset) return { ok: false, error: 'connection_lost' };
    return { ok: true, data: { id: item.id, offset,
      content: Buffer.from(content.slice(offset, offset + 2)).toString('base64') } };
  };
  const disk = open();
  const local = new Api({ previewCache: async q => ({ ok: true, data: await disk(q) }) } as Platform);
  const read = () => localPicture(local, 'chat', 'msg', item, 'original', yes);
  await assert.rejects(readFile(api, item, yes, noop), /connection_lost/);
  assert.equal(await read(), undefined);
  assert.deepEqual(await localPicture(local, 'chat', 'msg', item, 'thumbnail', yes), small);
  interrupted = false;
  await readFile(api, item, yes, noop);
  assert.deepEqual(offsets, [0, 2, 0, 2]);
  assert.deepEqual(await read(), content);
  assert.equal(await localPicture(local, 'chat', 'other', item, 'original', yes), undefined);
  assert.equal(await localPicture(local, 'chat', 'msg', { ...item, id: 'two' }, 'original', yes), undefined);
  assert.equal(await localPicture(local, 'chat', 'msg', { ...item, removed: true }, 'original', yes), undefined);
  account.deviceId = 'other';
  assert.equal(await read(), undefined);
  account.deviceId = 'device';
  const dir = await previewDirectory(api);
  const original = dir.items.find(i => i.name === item.name)!;
  await writeFile(join(dir.directory, original.key), 'interrupted');
  assert.equal(await read(), undefined);
  await clearPreviews(api);
  assert.equal(await localPicture(local, 'chat', 'msg', item, 'thumbnail', yes), undefined);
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
  const uploaded = (cacheOnly = false) => readFile(api, attachment, yes, noop, undefined, cacheOnly);
  await assert.rejects(uploaded(true), /preview_not_cached/);
  assert.equal(chunks, 0);
  await read();
  await uploaded();
  assert.deepEqual(await read(), content);
  assert.deepEqual(await uploaded(true), content);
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
            { key: 'older', at: 1, size: previewLimits.defaultMiB * MiB - 8 },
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

test('owner host previews use the paired POST route and never persist or fall back to a cached copy', async t => {
  const {api} = await fixture(t);
  const entry = {name:'note.txt',bytes:4,revision:'v1',folder:false,updatedAt:0};
  let reads=0;
  api.platform.call = async (route,params) => {
    assert.equal(route,'hostFiles');
    assert.equal(params?.server,'host');
    assert.equal(params?.action,'read');
    reads++;
    return {ok:true, data:{offset:0,revision:entry.revision,bytes:4,content:Buffer.from(content).toString('base64')}};
  };
  const read = (cachedOnly=false)=>readProjectFile(api,{server:'host'},'/note.txt',entry,yes,noop,{cachedOnly});
  assert.deepEqual(await read(),content);
  await assert.rejects(read(true),/preview_not_cached/);
  assert.deepEqual(await read(),content);
  assert.equal(reads,2);
  assert.deepEqual((await previewDirectory(api)).items,[]);
});
