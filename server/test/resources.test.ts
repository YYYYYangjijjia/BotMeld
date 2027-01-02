import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connected, request } from './connected.ts';
import { resourceTransfer, type TransferPage } from '../src/resources.ts';
import { packed } from '../src/extension-packages.ts';
import { bear, dusk } from '../src/visual-spec.ts';
import { personal, editions, personalKey, persist, publishVisuals } from '../src/visuals.ts';
import { visualWorkshop } from '../src/visual-workshop.ts';

async function setup(t: TestContext, id: string) {
  const root = mkdtempSync(join(tmpdir(), 'migration-'));
  const s = await connected(t, Date.now, [], undefined, { extensions: { root, env: { HOME: root } } });
  t.after(async () => {
    await s.server.close();
    rmSync(root, { recursive: true, force: true });
  });
  s.cmd(id, 'bot', { name: 'Sample' });
  s.cmd(id, 'project', { name: 'Project', projectId: 'p' + id });
  publishVisuals(s.store, []);
  const phone = await s.pair('ios', true);
  const send = (op: string, args = {}) =>
    request<TransferPage>(phone.c, '/extensions', { action: 'resources', op, ...args });
  return { ...s, root, send, phone, id };
}
function fill(s: Awaited<ReturnType<typeof setup>>) {
  const { w, app, id, phone, store } = s;
  const base = w.library!.request({
    action: 'create',
    scope: 'global',
    name: 'math',
    description: 'Test',
    body: 'Do math.',
    files: [
      { path: 'scripts/check.py', text: 'raise Exception("do not run")' },
      { path: 'references/data.md', text: 'source' },
      { path: 'subskills/check/SKILL.md', text: '---\nname: check\ndescription: Review\n---\nRead data.' },
    ],
  });
  assert.equal(base.kind, 'detail');
  w.library!.request({
    action: 'create',
    scope: 'bot',
    ownerId: id,
    name: 'details',
    description: 'Details',
    body: 'Start here.',
    refs: [base.skill.skillId],
  });
  w.library!.request({
    action: 'create',
    scope: 'project',
    ownerId: 'p' + id,
    name: 'project',
    description: 'Project',
    body: 'Project details.',
  });
  w.connections!.registry({
    action: 'importService',
    entry: packed({
      name: 'Mock',
      tools: ['bm_mock'],
      files: [{ path: 'main.js', text: 'throw Error("not activated")' }],
      transport: 'stdio',
    }),
  });
  const item = {
    format: 1,
    type: 'item',
    id: 'pack-lens',
    version: 1,
    label: 'Lens',
    layers: [{ path: 'M0 0L9 9L0 9Z', fill: 'ink' }],
  };
  assert.ok(bear.type === 'shape');
  for (const pack of [
    item,
    { ...bear, shape: { ...bear.shape, item: item.id } },
    dusk,
    {
      type: 'motion',
      id: 'pack-wave',
      label: 'Wave',
      format: 1,
      version: 1,
      target: bear.id,
      motion: { style: 'bob', ms: 1500 },
    },
  ])
    visualWorkshop(w, { action: 'save', pack }, phone.id);
  const desk = personal(store, phone.id);
  desk.themes.push({ pack: { ...dusk, id: 'pack-solo', label: 'Solo' } });
  persist(store, personalKey(phone.id), desk);
  app.monitors.cards.importCard(
    {
      enabled: true,
      version: 1,
      spec: {
        format: 1,
        name: 'Usage',
        layouts: { standard: [{ type: 'metric', query: { source: 'external', field: 'idle', op: 'sum' } }] },
      },
    },
    { id: 'usage' },
  );
}
test('migration across paired instances is atomic, repeatable, scoped and inert', async (t) => {
  const a = await setup(t, 'a'),
    b = await setup(t, 'b');
  fill(a);
  const { bundle } = await a.send('export');
  assert.ok(bundle);
  assert.equal(bundle.entries.length, 10);
  assert.equal((await a.send('export', { ids: ['motion:pack-wave'] })).items.length, 3);
  const skills = (await a.send('export', { category: 'skill' })).items;
  assert.equal(skills.length, 3);
  const child = skills.find((e) => e.name === 'bm-details')!;
  assert.equal((await a.send('export', { ids: ['skill:' + child.id] })).items.length, 2);
  assert.equal((await b.send('inspect', { bundle })).items.length, 10);
  const mapping = { 'bot:a': 'b', 'project:pa': 'pb' };
  await assert.rejects(b.send('import', { bundle }), /resource_mapping_required/);
  assert.equal((await b.send('list')).items.length, 0);
  const corrupt = structuredClone(bundle);
  corrupt.entries[0]!.name = 'changed';
  await assert.rejects(b.send('import', { bundle: corrupt, mapping }), /invalid_extension_package/);
  const result = await b.send('import', { bundle, mapping });
  assert.equal(result.results?.length, 10);
  assert.deepEqual(result.results?.find((e) => e.id === 'card:usage')?.missing, ['external']);
  assert.equal(personal(b.store, b.phone.id).themes.length, 1);
  assert.equal(personal(b.store, 'other').themes.length, 0);
  assert.equal(editions(b.store).length, 4);
  assert.equal(b.store.db.prepare('SELECT 1 FROM connections').get(), undefined);
  assert.equal(
    b.store.db.prepare("SELECT 1 FROM library_current WHERE json_extract(data,'$.enabled')=1").get(),
    undefined,
  );
  const again = (await b.send('import', { bundle, mapping })).results;
  assert.deepEqual(
    again?.map((r) => r.status),
    Array(10).fill('unchanged'),
  );
  const guest = await a.pair('android');
  await assert.rejects(
    request(guest.c, '/extensions', { action: 'resources', op: 'list' }),
    /device_admin_required/,
  );
});
test('conflict policies, private device and scoped Bot export do not share preferences', async (t) => {
  const s = await setup(t, 'a');
  fill(s);
  const changed = { ...dusk, label: 'new theme' };
  assert.equal((await s.send('import', { bundle: changed })).results?.[0]?.status, 'skipped');
  for (const [policy, status] of [
    ['copy', 'created'],
    ['copy', 'unchanged'],
    ['replace', 'updated'],
  ]) {
    assert.equal((await s.send('import', { bundle: changed, policy })).results?.[0]?.status, status);
  }
  const info = resourceTransfer(s.app, { op: 'list' }, undefined, s.l.bot('a'));
  assert.ok(info.items.every((e) => e.scope?.kind !== 'project' && e.scope?.kind !== 'device'));
  const out = JSON.parse(await s.store.fromDevice(s.phone.id,()=>s.script('a','resource_bundle',{ op: 'export', category: 'shape' })));
  assert.equal(out.count, 2);
  assert.ok(existsSync(join(s.w.files.workspace(s.l.bot('a').scope), out.file)));
  assert.equal(
    JSON.parse(await s.store.fromDevice(s.phone.id,()=>s.script('a','resource_bundle',{ op: 'inspect', file: out.file }))).items.length,
    2,
  );
});
