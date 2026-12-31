import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setImmediate as settle } from 'node:timers/promises';
import { builtinOverrides, sampleVisuals } from '../../server/test/visual-fixture.ts';
import { manifestData, type Pack, type Manifest, type FileRef } from '../../server/src/visual-format.ts';
import { VisualSync } from '../src/visualSync.ts';

const scope = { instanceId: 'one', deviceId: 'phone' };
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const indices = new Map<string, FileRef[]>();
const bodies = new Map<string, string>();
function manifest(packs = sampleVisuals): Manifest {
  const files = packs.map((p) => {
    const text = JSON.stringify(p),
      h = hash(text);
    bodies.set(h, text);
    return { id: p.id, version: p.version, hash: h, bytes: Buffer.byteLength(text) };
  });
  const revision = hash(JSON.stringify(manifestData(files)));
  indices.set(revision, files);
  return { format: 1, files, revision, received: false };
}
const old = manifest([sampleVisuals[3]!]),
  next = manifest();
class Cache implements Storage {
  data = new Map<string, string>();
  full = false;
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  clear() {
    this.data.clear();
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full && k.endsWith(':')) throw Error('quota');
    this.data.set(k, v);
  }
}
function device(cache = new Cache()) {
  const state = {
    cache,
    active: [] as Pack[],
    reads: [] as string[],
    indices: [] as string[],
    acks: [] as string[],
    async read(f: FileRef) {
      return bodies.get(f.hash)!;
    },
    async ack(revision: string) {
      return revision;
    },
  };
  const sync = new VisualSync(
    {
      files: async (r) => {
        state.indices.push(r);
        return indices.get(r) ?? [];
      },
      read: (f) => {
        state.reads.push(f.id);
        return state.read(f);
      },
      ack: (r) => {
        state.acks.push(r);
        return state.ack(r);
      },
    },
    (packs) => {
      state.active = packs;
    },
    () => cache,
  );
  sync.bind(scope);
  return { sync, state };
}
test('offline start uses the last complete version, missed revisions reconcile on reconnect and only changed files transfer', async () => {
  const { sync, state } = device();
  sync.update(old, 1);
  await settle();
  sync.pause();
  const d = device(state.cache);
  assert.deepEqual(d.state.active, [sampleVisuals[3]]);
  assert.equal(d.state.reads.length, 0);
  d.sync.update(next, 8);
  d.sync.update(next, 8);
  await settle();
  assert.deepEqual(d.state.active, sampleVisuals);
  d.sync.update(old, 7);
  d.sync.update(next, 9);
  assert.deepEqual(d.state.reads, ['pack-cloud', 'pack-gem', 'pack-drift']);
  assert.deepEqual(d.state.acks, [next.revision]);
  d.sync.update(manifest([]), 10);
  assert.deepEqual(d.state.active, []);
  assert.equal(state.cache.length, 1);
});
test('loss in the middle and process exit keep the previous collection and reuse verified blocks on restart', async () => {
  const { sync, state } = device();
  sync.update(old, 1);
  await settle();
  state.read = async (f) => {
    if (f.id === 'pack-gem') throw Error('offline');
    return bodies.get(f.hash)!;
  };
  sync.update(next, 2);
  await settle();
  assert.deepEqual(state.active, [sampleVisuals[3]]);
  assert.deepEqual(state.acks, [old.revision]);
  sync.pause();
  const d = device(state.cache);
  assert.deepEqual(d.state.active, [sampleVisuals[3]]);
  d.sync.update(next, 3);
  await settle();
  assert.deepEqual(d.state.reads, ['pack-gem', 'pack-drift']);
  assert.deepEqual(d.state.active, sampleVisuals);
  assert.deepEqual(d.state.acks, [next.revision]);
});
test('server unavailable, then missing receipt: retry only the unconfirmed step with backoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, state } = device();
  const read = state.read;
  state.read = async () => {
    throw Error('unavailable');
  };
  sync.update(next, 1);
  await settle();
  assert.equal(state.active.length, 0);
  state.read = read;
  state.ack = async () => {
    throw Error('network');
  };
  t.mock.timers.tick(1499);
  assert.equal(state.reads.length, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(state.active, sampleVisuals);
  assert.equal(state.acks.length, 1);
  state.ack = async (r) => r;
  t.mock.timers.tick(3000);
  await settle();
  t.mock.timers.tick(60000);
  assert.deepEqual(state.acks, [next.revision, next.revision]);
  assert.equal(state.reads.length, 5);
  assert.deepEqual(state.indices, [next.revision]);
});
test('lost acknowledgement survives restart, committed acknowledgements stop retries and eviction repairs locally', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, state } = device();
  state.ack = async () => {
    throw Error('lost');
  };
  sync.update(next, 1);
  await settle();
  sync.pause();
  const d = device(state.cache);
  d.state.ack = state.ack;
  d.sync.update(next, 2);
  await settle();
  assert.deepEqual(d.state.reads, []);
  assert.deepEqual(d.state.indices, []);
  assert.deepEqual(d.state.acks, [next.revision]);
  d.sync.update({ ...next, received: true }, 3);
  t.mock.timers.tick(60000);
  assert.equal(d.state.acks.length, 1);
  d.sync.pause();
  state.cache.removeItem([...state.cache.data.keys()].find((k) => k.endsWith(next.files[0]!.hash))!);
  const repaired = device(state.cache);
  assert.equal(repaired.state.active.length, 0);
  repaired.sync.update({ ...next, received: true }, 4);
  await settle();
  assert.deepEqual(repaired.state.reads, ['pack-cloud']);
  assert.deepEqual(repaired.state.active, sampleVisuals);
  assert.deepEqual(repaired.state.acks, []);
});
test('stale responses after newer revisions, device switches or unpair cannot install or acknowledge', async () => {
  for (const action of ['replace', 'switch', 'forget']) {
    const { sync, state } = device();
    const first = Promise.withResolvers<string>();
    const read = state.read;
    state.read = () => first.promise;
    sync.update(next, 1);
    await settle();
    state.read = read;
    if (action === 'switch') sync.bind({ ...scope, instanceId: 'two' });
    if (action === 'forget') sync.forget();
    if (action === 'replace') sync.update(old, 2);
    first.resolve(bodies.get(next.files[0]!.hash)!);
    await settle();
    assert.deepEqual(state.acks, action === 'replace' ? [old.revision] : []);
    assert.deepEqual(state.active, action === 'replace' ? [sampleVisuals[3]] : []);
    assert.equal(state.cache.length, action === 'replace' ? 2 : 0);
    sync.forget();
    assert.equal(state.cache.length, 0);
  }
});
test('invalid downloads, unknown format, injection and quota failure cannot replace a good version', async () => {
  for (const fault of ['hash', 'format', 'quota', 'injection', 'manifest']) {
    const { sync, state } = device();
    sync.update(old, 1);
    await settle();
    let target = next;
    if (fault === 'format') target = { ...next, format: 2 } as unknown as Manifest;
    if (fault === 'hash') state.read = async () => '{';
    if (fault === 'quota') state.cache.full = true;
    if (fault === 'injection')
      target = manifest([
        { ...sampleVisuals[1]!, layers: [{ path: 'M0 0Z', fill: 'url(#unsafe)' }] } as Pack,
      ]);
    if (fault === 'manifest') target = { ...next, revision: '0'.repeat(64) };
    sync.update(target, 2);
    await settle();
    sync.pause();
    assert.deepEqual(state.active, [sampleVisuals[3]], fault);
    assert.deepEqual(state.acks, [old.revision], fault);
    assert.deepEqual(device(state.cache).state.active, [sampleVisuals[3]], fault);
  }
});

// Exercise real HTTP loss independently of the deterministic transport tests.
// Only the ephemeral loopback fixture is stopped. Its SQLite file survives.
test('Server restart between files and before acknowledgement recovers the same revision', async (t) => {
  const { Store } = await import('../../server/src/store.ts');
  const { Runtime, workspaceKey } = await import('../../server/src/runtime.ts');
  const { fixture, until } = await import('../../server/test/util.ts');
  const { listen } = await import('../../server/src/http.ts');
  const { Client } = await import('../../server/scripts/client.ts');
  const { request } = await import('../../server/test/connected.ts');
  const { watchVisuals, visualManifest } = await import('../../server/src/visuals.ts');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'visual-recovery-'));
  const config = join(root, 'collection.json');
  writeFileSync(config, JSON.stringify(sampleVisuals));
  const token = hash(crypto.randomUUID());
  async function start() {
    const opts = { launch: fixture };
    const store = new Store(join(root, 'app.sqlite'), workspaceKey(opts));
    const stop = watchVisuals(store, config);
    const server = await listen(new Runtime(store, opts), { token });
    let closed = false;
    return {
      store,
      client: new Client(server.port, token),
      async close() {
        if (closed) return;
        closed = true;
        stop();
        await server.close();
        store.close();
      },
    };
  }
  let server = await start(),
    lost = 0,
    downloads = 0,
    phase = 0,
    indices = 0;
  const active: Pack[][] = [];
  const cache = new Cache();
  async function offline<T>(run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      lost++;
      throw error;
    }
  }
  const sync = new VisualSync(
    {
      async files(revision) {
        indices++;
        return (await request<{ files: FileRef[] }>(server.client, '/visuals?revision=' + revision)).files;
      },
      async read(f) {
        if (phase === 0 && downloads === 1) await server.close();
        const packet = await offline(() =>
          request<{ text: string }>(server.client, '/visuals?id=' + f.id + '&hash=' + f.hash),
        );
        downloads++;
        return packet.text;
      },
      async ack(revision) {
        if (phase === 1) await server.close();
        return (await offline(() => request<{ revision: string }>(server.client, '/visuals', { revision })))
          .revision;
      },
    },
    (packs) => active.push(packs),
    () => cache,
  );
  t.after(async () => {
    sync.pause();
    await server.close();
    rmSync(root, { recursive: true });
  });
  sync.bind(scope);
  async function connect() {
    const home = await request<{ visuals: ReturnType<typeof visualManifest>; cursor: number }>(
      server.client,
      '/workspace',
    );
    assert.equal(home.visuals.revision, next.revision);
    assert.equal(home.visuals.received, false);
    sync.update(home.visuals, home.cursor);
  }
  await connect();
  await until(() => lost === 1);
  sync.pause();
  assert.equal(active.at(-1)?.length, 0);
  assert.equal(downloads, 1);
  phase++;
  server = await start();
  await connect();
  await until(() => lost === 2);
  sync.pause();
  assert.deepEqual(active.at(-1), sampleVisuals);
  phase++;
  server = await start();
  await connect();
  await until(() => visualManifest(server.store, 'server').received);
  assert.equal(downloads, 4);
  assert.equal(indices, 2);
  assert.equal(active.filter((p) => p.length).length, 1);
});

test('full overrides install atomically, resume offline and roll back without changing saved IDs', async (t) => {
  const { activateVisuals, visualFor } = await import('../src/visualStore.ts');
  t.after(() => activateVisuals([]));
  const { sync, state } = device();
  const all = builtinOverrides();
  const version = manifest(all);
  sync.update(version, 1);
  await settle();
  assert.deepEqual(state.acks, [version.revision]);
  assert.equal(state.reads.length, 70);
  const restart = device(state.cache);
  activateVisuals(restart.state.active);
  for (const pack of all) assert.equal(visualFor(pack.type, pack.target!)?.id, pack.id);
  assert.equal(visualFor('shape', 'pack-art-cat'), undefined);
  const update = manifest(
    all.map((p) => (p.target === 'cat' && p.type === 'shape' ? { ...p, version: 2 } : p)),
  );
  restart.sync.update(update, 2);
  await settle();
  assert.deepEqual(restart.state.reads, ['pack-art-cat']);
  restart.sync.update(manifest([]), 3);
  await settle();
  activateVisuals(restart.state.active);
  for (const pack of all) assert.equal(visualFor(pack.type, pack.target!), undefined);
});

test('shipped studio resumes after mid-transfer loss, retries only its receipt and works offline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packs = JSON.parse(
    readFileSync(new URL('../../shared/visual-packs.json', import.meta.url), 'utf8'),
  ) as Pack[];
  assert.equal(packs.filter((p) => p.type === 'shape').length, 5);
  assert.equal(packs.filter((p) => p.type === 'item').length, 6);
  const target = manifest(packs);
  const { sync, state } = device();
  sync.update(old, 1);
  await settle();
  const read = state.read;
  state.read = async (f) => {
    if (f.id === target.files[5]!.id) throw Error('disconnected');
    return read(f);
  };
  sync.update(target, 2);
  await settle();
  assert.deepEqual(state.active, [sampleVisuals[3]]);
  sync.pause();
  const resumed = device(state.cache);
  resumed.state.ack = async () => {
    throw Error('receipt lost');
  };
  resumed.sync.update(target, 3);
  await settle();
  assert.deepEqual(resumed.state.active, packs);
  assert.deepEqual(
    resumed.state.reads,
    target.files.slice(5).map((f) => f.id),
  );
  resumed.state.ack = async (revision) => revision;
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(resumed.state.acks, [target.revision, target.revision]);
  assert.equal(resumed.state.reads.length, target.files.length - 5);
  assert.deepEqual(device(state.cache).state.active, packs);
});

test('a synced studio downloads only the new tapir and keeps it offline', async () => {
  const packs = JSON.parse(
    readFileSync(new URL('../../shared/visual-packs.json', import.meta.url), 'utf8'),
  ) as Pack[];
  const previous = packs.filter((p) => p.id !== 'pack-tapir');
  const { sync, state } = device();
  sync.update(manifest(previous), 1);
  await settle();
  assert.deepEqual(state.active, previous);
  state.reads.length = 0;
  const update = manifest(packs);
  sync.update(update, 2);
  await settle();
  assert.deepEqual(state.reads, ['pack-tapir']);
  assert.deepEqual(state.active, packs);
  assert.equal(state.acks.at(-1), update.revision);
  assert.deepEqual(device(state.cache).state.active, packs);
});
