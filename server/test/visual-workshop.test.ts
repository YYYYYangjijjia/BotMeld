import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { bear, dusk } from '../src/visual-spec.ts';
import { visualWorkshop } from '../src/visual-workshop.ts';
import {
  visualManifest,
  visualFiles,
  readVisual,
  publishVisuals,
  studio,
  personalKey,
  persist,
  editions,
  personal,
  acknowledgeVisuals,
} from '../src/visuals.ts';

test('visual packs preview privately, install atomically, follow Workers and preserve explicit choices', async (t) => {
  const { cmd, w, l, script, store } = team(t);
  publishVisuals(store, []);
  cmd('a', 'bot', { name: 'Ada' });
  cmd('b', 'bot', { name: 'B' });
  const child = cmd('a', 'worker', { name: 'Child' });
  const before = l.appearance(l.bot('a'));
  const render = (args: Record<string, unknown>) =>
    store.fromDevice('phone', () => script('a', 'visual_pack', args));
  const draft = JSON.parse(await render({ action: 'preview', pack: bear }));
  assert.equal(draft.applied, false);
  const second = { ...bear, id: 'pack-honey-two', label: '焦糖' };
  assert.equal(JSON.parse(await render({ action: 'preview', pack: second })).applied, false);
  assert.equal(JSON.parse(await render({ action: 'list' })).drafts.length, 2);
  assert.deepEqual(before, l.appearance(l.bot('a')));
  assert.ok(visualManifest(store, 'phone').workshop?.preview);
  assert.equal(visualManifest(store, 'pc').workshop?.preview, undefined);
  assert.throws(() => visualWorkshop(w, { action: 'read', id: bear.id }, 'pc'), /visual_not_found/);
  const initial = studio.revision;
  assert.match(await render({ action: 'apply', pack: bear, memberId: 'b' }), /invalid_target/);
  assert.equal(studio.revision, initial);
  const applied = JSON.parse(await render({ action: 'apply', id: bear.id }));
  assert.equal(applied.pet.kind, bear.id);
  assert.equal(applied.applied, true);
  assert.equal(l.appearance(l.member(child.workerId!)).kind, bear.id);
  assert.ok(studio.pets.kinds.includes(bear.id));
  assert.notEqual(initial, visualManifest(store, 'pc').revision);
  assert.match(await render({ action: 'disable', id: bear.id, version: 1 }), /visual_in_use/);
  assert.match(await render({ action: 'save', pack: { ...bear, label: '过期' } }), /stale_visual/);
  assert.equal(
    JSON.parse(await render({ action: 'save', pack: { ...bear, label: '星糖', version: 2 } })).pack.version,
    2,
  );
  assert.equal(
    JSON.parse(await render({ action: 'restore', id: bear.id, version: 2 })).pack.label,
    bear.label,
  );
  assert.equal(JSON.parse(await render({ action: 'undo' })).pet.kind, before.kind);
  assert.equal(JSON.parse(await render({ action: 'disable', id: bear.id, version: 3 })).disabled, true);
  assert.equal(studio.pets.kinds.includes(bear.id), false);
  assert.match(await render({ action: 'restore', id: bear.id, version: 3 }), /stale_visual/);
  assert.equal(JSON.parse(await render({ action: 'restore', id: bear.id, version: 4 })).disabled, false);
  publishVisuals(store, [second]);
  assert.ok(studio.pets.kinds.includes(bear.id));
  assert.ok(studio.pets.kinds.includes(second.id));
});
test('project members may customize themselves, never their siblings, and Lead may target a member', async (t) => {
  const { cmd, l, script, store } = team(t);
  publishVisuals(store, []);
  cmd('a', 'bot', { name: 'Ada' });
  const lead = cmd('a', 'project', { projectId: 'lab', name: 'Lab' });
  const peer = cmd(lead.sessionId, 'bot', { projectId: 'lab', name: 'Peer' });
  const args = { action: 'apply', pack: bear };
  assert.match(
    await script(peer.sessionId, 'visual_pack', { ...args, memberId: lead.memberId }),
    /coordinator_required/,
  );
  assert.equal(JSON.parse(await script(peer.sessionId, 'visual_pack', args)).applied, true);
  assert.equal(l.member(peer.memberId!).pet?.kind, bear.id);
  assert.equal(
    JSON.parse(
      await script(lead.sessionId, 'visual_pack', {
        action: 'apply',
        pet: { color: '#FDDA77' },
        memberId: peer.memberId,
      }),
    ).applied,
    true,
  );
  assert.equal(l.member(peer.memberId!).pet?.color, '#FDDA77');
});
test('device-only themes are invisible by ID, hash and revision to other devices, with a compatible legacy manifest', async (t) => {
  const { w, store } = team(t);
  publishVisuals(store, []);
  const old = structuredClone(dusk);
  if (old.type !== 'theme') throw Error('missing theme');
  delete old.light.syntax;
  delete old.dark.syntax;
  persist(store, personalKey('phone'), { themes: [{ pack: old }], drafts: [] });
  const apply = { action: 'apply', id: old.id, key: 'first' };
  const send = (args: Record<string, unknown>) => visualWorkshop(w, args, 'phone');
  assert.deepEqual(send(apply), send(apply));
  const choice = visualManifest(store, 'phone').workshop!;
  assert.equal(choice.selection?.theme, dusk.id);
  const revision = choice.catalog!.revision;
  const file = visualFiles(revision, store, 'phone').files[0]!;
  assert.equal(JSON.parse(readVisual(file.id, file.hash, store, 'phone').text).light.code, '#6C3151');
  assert.throws(() => visualFiles(revision, store, 'pc'), /stale_visual/);
  assert.throws(() => readVisual(file.id, file.hash, store, 'pc'), /stale_visual/);
  assert.equal(visualManifest(store, 'pc').workshop?.selection, undefined);
  assert.throws(
    () => send({ action: 'apply', pack: { ...dusk, light: { code: 'url(x)' } } }),
    /invalid_visual_code/,
  );
  assert.throws(
    () =>
      send({
        action: 'save',
        pack: { ...bear, shape: { ...('shape' in bear ? bear.shape : {}), body: '<script>' } },
      }),
    /invalid_visual_shape/,
  );
  assert.equal(visualManifest(store, 'phone').workshop?.catalog?.revision, revision);
  send({ action: 'save', pack: { ...dusk, id: 'pack-shared' }, shared: true });
  const ref = studio.refs[0]!;
  assert.equal(JSON.parse(readVisual(ref.id, ref.hash).text).light.code, undefined);
  assert.ok(visualManifest(store, 'pc').workshop?.catalog);
  send({ action: 'disable', id: old.id, version: 1 });
  send({ action: 'restore', id: old.id, version: 2 });
  assert.throws(() => visualWorkshop(w, { action: 'read', id: old.id }, 'pc'), /visual_not_found/);
  send({ action: 'share', id: old.id, version: 3 });
  assert.equal(readPack(visualWorkshop(w, { action: 'read', id: old.id }, 'pc')).version, 3);
  assert.equal(personal(store, 'phone').themes.length, 0);
  assert.equal(visualManifest(store, 'pc').workshop?.selection, undefined);
});

function readPack(result: ReturnType<typeof visualWorkshop>) {
  assert.ok('pack' in result && result.pack);
  return result.pack;
}

test('two portable characters and themes install with no changes to the distribution', async (t) => {
  const { readFileSync } = await import('node:fs');
  const files = ['pack-honey', 'pack-mint', 'pack-dusk', 'pack-pine'].map((name) =>
    JSON.parse(readFileSync(new URL('../examples/visual-packs/' + name + '.json', import.meta.url), 'utf8')),
  );
  const { cmd, w, l, store } = team(t);
  const dist = JSON.parse(readFileSync(new URL('../../shared/visual-packs.json', import.meta.url), 'utf8'));
  publishVisuals(store, dist);
  cmd('a', 'bot', { name: 'Ada' });
  const send = (args: Record<string, unknown>, device = 'phone') => visualWorkshop(w, args, device);
  for (const pack of files) {
    const apply = { action: 'apply', pack, memberId: 'a', key: pack.id };
    const first = send(apply);
    assert.deepEqual(first, send(apply));
    assert.deepEqual(readPack(send({ action: 'read', id: pack.id })), pack);
    if (pack.type === 'shape') assert.equal(l.appearance(l.bot('a')).kind, pack.id);
    else assert.equal(visualManifest(store, 'phone').workshop?.selection?.theme, pack.id);
  }
  const before = visualManifest(store, 'phone');
  publishVisuals(store, dist);
  assert.deepEqual(visualManifest(store, 'phone'), before);
  assert.throws(() => publishVisuals(store, [...dist, files[2]]), /visual_id_conflict/);
  assert.deepEqual(visualManifest(store, 'phone'), before);
  send({ action: 'save', pack: files[3], shared: false }, 'tablet');
  assert.deepEqual(readPack(send({ action: 'read', id: files[3].id }, 'tablet')), files[3]);
  assert.equal(visualManifest(store, 'tablet').workshop?.selection, undefined);
  assert.equal(l.appearance(l.bot('a')).kind, 'pack-mint');
  send({ action: 'undo', memberId: 'a' });
  assert.equal(l.appearance(l.bot('a')).kind, 'pack-honey');
});
test('shared dependency removal rolls back the entire graph and edits are monotonic', async (t) => {
  const { sampleVisuals } = await import('./visual-fixture.ts');
  const { w, store } = team(t);
  publishVisuals(store, []);
  const send = (args: Record<string, unknown>) => visualWorkshop(w, args, 'phone');
  const [cloud, gem, drift] = sampleVisuals;
  assert.throws(() => send({ action: 'save', pack: cloud }), /invalid_visual_reference/);
  for (const pack of [gem, cloud, drift]) send({ action: 'save', pack });
  const before = studio.revision;
  for (const id of ['pack-gem', 'pack-cloud']) {
    assert.throws(() => send({ action: 'disable', id, version: 1 }), /invalid_visual_reference/);
    assert.equal(studio.revision, before);
    assert.equal(readPack(send({ action: 'read', id })).version, 1);
  }
  for (const id of ['pack-drift', 'pack-cloud', 'pack-gem']) {
    send({ action: 'disable', id, version: 1 });
    assert.throws(() => send({ action: 'restore', id, version: 1 }), /stale_visual/);
  }
  assert.equal(studio.files.length, 0);
});
test('coincident draft names stay in their own chats on one device', async (t) => {
  const { cmd, script, w, store } = team(t);
  publishVisuals(store, []);
  for (const id of ['a', 'b']) {
    cmd(id, 'bot', { name: id });
    const render = (args: Record<string, unknown>) =>
      store.fromDevice('phone', () => script(id, 'visual_pack', args));
    await render({ action: 'preview', pack: { ...bear, label: id } });
    assert.equal(JSON.parse(await render({ action: 'list' })).drafts.length, 1);
  }
  for (const id of ['a', 'b']) {
    assert.deepEqual(
      readPack(visualWorkshop(w, { action: 'read', id: bear.id, draftSession: id }, 'phone')),
      { ...bear, label: id },
    );
  }
});

test('an ordinary Bot edits built-in inkrose as a shared copy, only its source selects it', async (t) => {
  const { cmd, script, w, store } = team(t);
  publishVisuals(store, []);
  cmd('a', 'bot', { name: 'Ada' });
  const call = async (args: Record<string, unknown>) =>
    JSON.parse(await store.fromDevice('phone', () => script('a', 'visual_pack', args)));
  const id = 'pack-base-inkrose';
  const original = (await call({ action: 'read', id })).pack;
  const pack = structuredClone(original);
  pack.light.syntax = { string: '#99FFDD' };
  pack.dark.syntax = { string: '#99FFDD' };
  const result = await call({ action: 'apply', pack });
  assert.ok(result.scheduledOnSource && result.shared && result.saved);
  assert.notEqual(result.pack.id, id);
  assert.equal(result.source.catalog, 'pending');
  assert.equal(result.warnings[0].field, 'light.syntax.string');
  assert.deepEqual((await call({ action: 'read', id })).pack, original);
  assert.equal(editions(store)[0]?.sourceId, id);
  assert.equal((await call({ action: 'apply', pack })).pack.id, result.pack.id);
  assert.equal(editions(store).length, 1);
  const notice = visualManifest(store, 'phone').workshop!;
  assert.equal(notice.selection?.theme, result.pack.id);
  assert.equal(visualManifest(store, 'pc').workshop?.selection, undefined);
  const revision = notice.extended!.revision;
  const file = visualFiles(revision, store, 'pc').files[0]!;
  const extended = JSON.parse(readVisual(file.id, file.hash, store, 'pc').text);
  assert.equal(extended.dark.syntax.string, '#99FFDD');
  assert.equal(extended.base, 'inkrose');
  assert.equal(extended.target, undefined);
  assert.equal(JSON.parse(studio.files[0]!.text).dark.syntax, undefined);
  acknowledgeVisuals(store, 'phone', { revision });
  const status = (await call({ action: 'list' })).source;
  assert.equal(status.catalog, 'installed');
  assert.equal(status.currentSelection, 'device-local');
  assert.equal((await call({ action: 'undo', theme: true })).scheduledOnSource, true);
  assert.equal(visualManifest(store, 'phone').workshop?.selection?.theme, 'undo');
  assert.throws(
    () => visualWorkshop(w, { action: 'apply', id, device: 'phone' }, 'unknown'),
    /visual_device_required/,
  );
  assert.equal(visualManifest(store, 'unknown').workshop?.selection, undefined);
  assert.throws(
    () =>
      visualWorkshop(
        w,
        { action: 'save', pack: { ...pack, dark: { ...pack.dark, syntax: { script: 'url(x)' } } } },
        'pc',
      ),
    /invalid_visual_syntax/,
  );
});

test('bundled shape edits create a separate resource while draft variants remain editable', (t) => {
  const { cmd, w, store, l } = team(t);
  cmd('a', 'bot', { name: 'Ada' });
  publishVisuals(store, [bear]);
  const send = (args: Record<string, unknown>) => visualWorkshop(w, args, 'phone');
  for (const color of ['#66EEDD', '#80DDBB']) {
    const result = send({
      action: 'preview',
      pack: { ...bear, shape: { ...('shape' in bear ? bear.shape : {}), color } },
    });
    assert.ok('draft' in result && result.draft);
  }
  assert.equal(editions(store).length, 0);
  const { drafts } = personal(store, 'phone');
  assert.equal(drafts.length, 2);
  const choice = drafts[1]!.pack;
  assert.ok(choice.type === 'shape');
  send({ action: 'apply', pack: { ...choice, shape: { ...choice.shape, item: 'bloom' } }, memberId: 'a' });
  assert.equal(l.appearance(l.bot('a')).kind, choice.id);
  assert.equal(editions(store)[0]?.sourceId, bear.id);
  assert.deepEqual(readPack(send({ action: 'read', id: bear.id })), bear);
  assert.equal(personal(store, 'phone').drafts.length, 1);
});
