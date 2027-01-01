import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { bear, dusk } from '../src/visual-spec.ts';
import { visualWorkshop } from '../src/visual-workshop.ts';
import { visualManifest, visualFiles, readVisual, publishVisuals, studio } from '../src/visuals.ts';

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
  assert.equal(JSON.parse(await render({ action: 'restore', id: bear.id, version: 3 })).disabled, false);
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
  const apply = { action: 'apply', pack: dusk, key: 'first' };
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
    /invalid_visual_contrast/,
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
});
