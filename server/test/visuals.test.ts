import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '../scripts/client.ts';
import { Store } from '../src/store.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { listen } from '../src/http.ts';
import { botPet } from '../src/work/model.ts';
import { fixture, until } from './util.ts';
import { sampleVisuals as packs, builtinOverrides } from './visual-fixture.ts';
import { studio, publishVisuals, visualFiles, visualManifest, watchVisuals } from '../src/visuals.ts';
import { petCatalog } from '../src/work/companions.ts';
const opts = { launch: fixture };
test('visual distribution authenticates downloads and isolates idempotent receipts without event loops', async (t) => {
  const store = new Store(':memory:', workspaceKey(opts)),
    token = randomBytes(32).toString('hex');
  const app = new Runtime(store, opts);
  const server = await listen(app, { token });
  t.after(async () => {
    await server.close();
    publishVisuals(store, []);
    store.close();
  });
  const { headers, root } = new Client(server.port, token);
  publishVisuals(store, packs);
  const cursor = store.latest();
  publishVisuals(store, packs);
  const workspace = async () =>
    (await (await fetch(root + '/workspace', { headers })).json()) as {
      visuals: ReturnType<typeof visualManifest>;
      petCatalog: { kinds: string[] };
    };
  const { visuals, petCatalog } = await workspace();
  assert.equal(visuals.received, false);
  assert.ok(!('files' in visuals));
  const index = root + '/visuals?revision=' + visuals.revision;
  const { files } = (await (await fetch(index, { headers })).json()) as ReturnType<typeof visualFiles>;
  assert.equal(files.length, 4);
  assert.ok(petCatalog.kinds.includes('pack-cloud'));
  assert.equal(botPet({ kind: 'pack-cloud', item: 'pack-gem' }).color, '#85CBDF');
  for (const f of files) {
    const url = root + '/visuals?id=' + f.id + '&hash=' + f.hash;
    assert.equal((await fetch(url)).status, 401);
    const { text } = (await (await fetch(url, { headers })).json()) as {
      text: string;
    };
    assert.equal(Buffer.byteLength(text), f.bytes);
    assert.equal(createHash('sha256').update(text).digest('hex'), f.hash);
    assert.deepEqual(
      JSON.parse(text),
      packs.find((p) => p.id === f.id),
    );
    assert.equal((await fetch(url + '0', { headers })).status, 409);
  }
  const send = async (revision: string) =>
    (
      await fetch(root + '/visuals', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision }),
      })
    ).status;
  assert.equal(await send(visuals.revision), 200);
  assert.equal(await send(visuals.revision), 200);
  assert.equal((await workspace()).visuals.received, true);
  assert.equal(visualManifest(store, 'other').received, false);
  assert.equal(store.latest(), cursor);
  publishVisuals(store, []);
  assert.equal(store.latest(), cursor + 1);
  assert.equal(await send(visuals.revision), 409);
  assert.equal((await fetch(index, { headers })).status, 409);
  assert.throws(() => botPet({ kind: 'cat', item: 'pack-gem' }));
  const value = {
    roles: [],
    templates: [],
    pets: [{ name: 'Custom', kind: 'cat', color: '#123456', item: 'pack-gem' }],
  };
  assert.deepEqual(app.presets.save({ kind: 'save', version: 0, value }, 'server').value, value);
  assert.equal((await workspace()).visuals.received, false);
  assert.throws(() => botPet({ kind: 'pack-cloud' }));
});
test('hot reload and restart retain the last valid collection across invalid writes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'visual-')),
    path = join(dir, 'studio.json');
  const store = new Store(':memory:', workspaceKey(opts));
  writeFileSync(path, '[]');
  let stop = watchVisuals(store, path);
  t.after(() => {
    stop();
    publishVisuals(store, []);
    store.close();
    unlinkSync(path);
    rmdirSync(dir);
  });
  writeFileSync(path, JSON.stringify(packs));
  await until(() => store.latest() > 0, 10000);
  stop();
  writeFileSync(path, '[');
  stop = watchVisuals(store, path);
  assert.equal(visualFiles(visualManifest(store, 'other').revision).files.length, 4);
  for (const bad of [
    [...packs, packs[0]],
    packs.slice(0, 1),
    [packs[2]],
    [{ ...packs[1], layers: [{ path: 'M0 0Z" onload="', fill: 'cream' }] }],
    [{ ...packs[2], target: 'cat', motion: { ms: 5, style: 'bob' } }],
    [{ ...packs[3], format: 2 }],
    [{ ...packs[3], url: 'bad' }],
    [
      {
        ...packs[3],
        light: {
          accent: '#FFFFFF',
          paper: '#FFFFFF',
          ground: '#FFFFFF',
          user: 'invalid-color',
          soft: '#FFFFFF',
        },
      },
    ],
  ]) {
    assert.throws(() => publishVisuals(store, bad), /invalid_visual_pack/);
    assert.equal(visualFiles(visualManifest(store, 'other').revision).files.length, 4);
  }
  assert.equal(store.latest(), 1);
});

test('all built-ins can be replaced together without adding aliases or changing saved IDs', (t) => {
  const store = new Store(':memory:', workspaceKey(opts));
  t.after(() => {
    publishVisuals(store, []);
    store.close();
  });
  const full = builtinOverrides();
  publishVisuals(store, full);
  assert.equal(studio.refs.length, 70);
  assert.deepEqual(studio.pets, petCatalog);
  for (const kind of petCatalog.kinds) {
    assert.equal(botPet({ kind }).color, '#85CBDF');
    assert.equal(studio.shapes.find((s) => s.kind === kind)?.label, '新' + kind);
  }
  assert.throws(() => botPet({ kind: 'pack-art-cat' }));
  assert.equal(studio.items.leaf, '新leaf');
  const revision = studio.revision;
  for (const invalid of [
    { ...packs[0], target: 'ghost' },
    { ...packs[1], target: 'none' },
    { ...packs[1], target: 'cat' },
    { ...packs[3], target: 'absent' },
    { ...packs[3], target: null },
    { ...packs[1], workerLayers: [{ path: '<script>', fill: 'coat' }] },
    { ...packs[2], target: 'pack-art-ghost' },
  ]) {
    assert.throws(() => publishVisuals(store, [...full, invalid]), /invalid_visual_pack/);
    assert.equal(studio.revision, revision);
  }
  publishVisuals(store, []);
  assert.deepEqual(studio.pets, petCatalog);
  assert.equal(botPet({ kind: 'cat' }).color, '#EF915E');
});

test('invalid paints, transforms and expression metadata cannot replace the active studio', (t) => {
  const store = new Store(':memory:', workspaceKey(opts));
  t.after(() => {
    publishVisuals(store, []);
    store.close();
  });
  const first = packs[0]!;
  assert(first.type === 'shape');
  const layer = { path: 'M12 12L17 18', fill: 'none', stroke: 'edge' };
  publishVisuals(store, packs);
  const revision = studio.revision;
  for (const partial of [
    { mounts: { 'pack-gem': [0, 0, 100] } },
    { mounts: { nonexistent: [0, 0, 1] } },
    ...[
      { stroke: 'url(example)' },
      { when: ['unknown'] },
      { follow: 2 },
      { width: -1 },
      { opacity: '1' },
      { blink: 'x' },
      { onclick: 'x' },
    ].map((fields) => ({ expression: [{ ...layer, ...fields }] })),
  ]) {
    assert.throws(
      () => publishVisuals(store, [{ ...first, shape: { ...first.shape, ...partial } }, ...packs.slice(1)]),
      /invalid_visual_pack/,
    );
    assert.equal(studio.revision, revision);
  }
});
