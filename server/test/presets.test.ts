import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from './connected.ts';
import { PresetLibrary } from '../src/presets.ts';
import { Store } from '../src/store.ts';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const role = { name: 'Reviewer', title: 'Review', instructions: 'Only review the methodology' };
const look = { kind: 'cat', item: 'leaf', color: '#234567', itemColor: '#AABBCC' };
const value = {
  roles: [role],
  pets: [{ name: 'Momo', ...look }, { name: 'Sky', kind: 'pup', color: '#A4D1F4', itemFollow: true }],
  templates: [
    {
      name: 'Paper',
      icon: 'folder',
      color: '#569012',
      team: [{ ...role, name: 'Jade', pet: look, model: 'test', effort: 'high' }],
    },
  ],
};

test('paired devices share role, team and appearance edits without broadcasting their instructions', async (t) => {
  const { app, pair, server } = await connected(t);
  t.after(() => server.close());
  const a = (await pair('windows')).c,
    b = (await pair('android')).c;
  const after = app.store.latest();
  const result = await request(a, '/presets', { kind: 'save', version: 0, value });
  assert.deepEqual(result, { version: 1, value });
  assert.deepEqual(await request(b, '/presets'), result);
  assert.deepEqual(await request(b, '/presets', { kind: 'save', version: 0, value }), result);
  const events = app.store.after(after, 100);
  assert.equal(events.filter((x) => x.event.type === 'session.presets').length, 1);
  assert.ok(!JSON.stringify(events).includes(role.instructions));
  await assert.rejects(
    request(b, '/presets', { kind: 'save', version: 0, value: { ...value, roles: [] } }),
    /stale_presets/,
  );
  await assert.rejects(
    request(b, '/presets', {
      kind: 'save',
      version: 1,
      value: { ...value, pets: [{ ...look, name: 'x', item: 'unknown' }] },
    }),
  );
  await assert.rejects(
    request(b, '/presets', {
      kind: 'save',
      version: 1,
      value: { ...value, templates: [{ ...value.templates[0], privatePath: 'some-path' }] },
    }),
    /unknown_field/,
  );
  await assert.rejects(
    request(b, '/presets', { kind: 'save', version: 1, value: { ...value, roles: [role, role] } }),
    /invalid_preset/,
  );
  assert.deepEqual(await request(b, '/presets'), result);
});

test('migration merges names losslessly and a disconnected device cannot recreate later deletions on retry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-templates-'));
  const path = join(dir, 'settings.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = new Store(path, 'library');
  let lib = new PresetLibrary(db);
  lib.save({ kind: 'save', version: 0, value }, 'a');
  const extra = { ...role, title: 'Style' };
  const packet = { kind: 'import', value: { roles: [extra], templates: value.templates } };
  const merged = lib.save(packet, 'b');
  assert.deepEqual(merged.value.roles, [role, { ...extra, name: 'Reviewer (2)' }]);
  assert.equal(merged.value.templates.length, 1);
  db.close();
  db = new Store(path, 'library');
  try {
    lib = new PresetLibrary(db);
    assert.deepEqual(lib.read(), merged);
    const deleted = lib.save({ kind: 'save', value, version: 2 }, 'a');
    assert.deepEqual(lib.save(packet, 'b'), deleted);
  } finally {
    db.close();
  }
});
