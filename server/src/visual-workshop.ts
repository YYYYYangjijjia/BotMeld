import { digest, Fault, record, safeId, type Dict } from './common.ts';
import { VisualIssue, isPackId, validateCatalog, validatePack, type Pack } from './visual-format.ts';
import { visualSpec } from './visual-spec.ts';
import {
  distribution,
  editions,
  enabled,
  invalidateVisualDevice,
  personal,
  personalKey,
  persist,
  publishVisuals,
  sharedKey,
  stored,
  studio,
  visualTransaction,
} from './visuals.ts';
import { petCatalog } from './work/companions.ts';
import { botPet, fields, localId, sameScope, type Member, type Pet } from './work/model.ts';
import type { WorkService } from './work/service.ts';

export const visualActions = [
  'spec',
  'list',
  'read',
  'preview',
  'save',
  'apply',
  'disable',
  'restore',
  'undo',
];
type Actor = { member: Member; turnId: string };
const summary = (p: Pack) => ({ id: p.id, type: p.type, version: p.version, label: p.label });
function checked(value: unknown) {
  try {
    validatePack(value);
    return value;
  } catch (e) {
    if (e instanceof VisualIssue) throw new Fault(e.code, 400);
    if (!record(value) || !isPackId(value.id)) throw new Fault('invalid_visual_id', 400);
    if (value.format !== 1 || !Number.isSafeInteger(value.version) || Number(value.version) < 1)
      throw new Fault('invalid_visual_version', 400);
    throw new Fault(
      value.type === 'theme'
        ? 'invalid_visual_contrast'
        : value.type === 'shape'
          ? 'invalid_visual_shape'
          : 'invalid_visual_layers',
      400,
    );
  }
}

// Device identity is derived from the delivered message, never tool arguments.
export function visualWorkshop(work: WorkService, a: Dict, source: Actor | string) {
  fields(a, [
    'action',
    'pack',
    'memberId',
    'pet',
    'id',
    'version',
    'shared',
    'theme',
    'key',
    'draft',
    'draftSession',
  ]);
  const l = work.ledger,
    store = l.store;
  const action = String(a.action);
  if (!visualActions.includes(action)) throw new Fault('invalid_visual_action', 400);
  for (const flag of [a.shared, a.theme, a.draft])
    if (flag !== undefined && typeof flag !== 'boolean') throw new Fault('invalid_option', 400);
  const actor = typeof source === 'string' ? undefined : l.bot(source.member.id);
  if (actor && (actor.archived || actor.departure || l.removedScope(actor.scope)))
    throw new Fault('invalid_target', 403);
  if (action === 'spec')
    return {
      ...visualSpec,
      items: studio.items,
      shapes: studio.pets.kinds,
      memberId: actor?.id,
      projectLead: actor?.scope.kind === 'project' && work.canConfigure(actor),
    };
  const turn = typeof source === 'string' ? undefined : source.turnId;
  const ref = actor && turn ? work.directInstruction(actor, turn) : undefined;
  const device =
    typeof source === 'string' ? source : ref && work.messages.device(source.member.sessionId, ref);
  const session = actor?.sessionId;
  const shared = editions(store),
    released = distribution(store);
  const desk = device ? personal(store, device) : { themes: [], drafts: [] };
  const all = [...shared, ...desk.themes];
  const draftSession = actor ? session : a.draftSession;
  const drafts = desk.drafts.filter((d) => !draftSession || d.sessionId === draftSession);
  if (action === 'list')
    return {
      installed: all.map((e) => ({
        ...summary(e.pack),
        disabled: !!e.disabled,
        previous: !!e.prior,
        shared: shared.includes(e),
      })),
      drafts: drafts.map((d) => ({ ...summary(d.pack), ...(!actor && { sessionId: d.sessionId }) })),
      bundled: released.map(summary),
    };
  const incoming = a.pack === undefined ? undefined : checked(a.pack);
  const id = incoming?.id ?? a.id;
  if (id !== undefined && (!isPackId(id) || (a.id !== undefined && id !== a.id)))
    throw new Fault('invalid_visual_id', 400);
  const existing = all.find((e) => e.pack.id === id);
  const bundled = released.find((p) => p.id === id);
  const staged = a.draft === false ? undefined : drafts.find((d) => d.pack.id === id);
  if (action === 'read' && a.draftSession && !staged) throw new Fault('stale_visual', 409);
  let pack = incoming ?? staged?.pack ?? existing?.pack ?? bundled;
  if (action === 'read') {
    if (!pack || incoming) throw new Fault('visual_not_found', 404);
    return { pack, draft: !!staged, disabled: existing?.disabled };
  }
  const origin = actor?.id ?? device;
  const request = digest([a, origin, turn]);
  const key = localId('tool', 'visual', origin, turn, a.key === undefined ? request : safeId(a.key));
  return visualTransaction(store, () => {
    const saved = store.reserve(key, session ?? 'server', request);
    if (saved) return saved;
    if (a.draftSession && (!staged || (incoming && digest(incoming)!==digest(staged.pack))))
      throw new Fault('stale_visual',409);
    function finish(result: Dict) {
      const receipt = { id: key, sessionId: session ?? 'server', ...result };
      store.finish(key, { value: receipt });
      return receipt;
    }
    function updateDevice() {
      if (!device) throw new Fault('visual_device_required', 409);
      persist(store, personalKey(device), desk);
      invalidateVisualDevice(device);
      // No draft content, device identity or private theme name in the event stream.
      store.append('server', { type: 'session.visuals', revision: studio.revision });
    }
    const selected = () => {
      if (actor && turn) return work.visualTarget(actor, turn, a.memberId ?? actor.id);
      const m = l.bot(safeId(a.memberId));
      if (m.archived || m.departure || l.removedScope(m.scope)) throw new Fault('invalid_target', 403);
      return m;
    };
    const applyPet = (value?: unknown) => {
      const target = selected(),
        undoKey = 'visual_undo:' + target.id;
      const previous = l.appearance(target);
      const last = stored<{ before?: Pet; after?: Pet } | null>(store, undoKey, null);
      if (action === 'undo' && (!last || digest([last.after]) !== digest([target.pet])))
        throw new Fault('stale_visual', 409);
      const next = action === 'undo' ? last?.before : botPet(value, previous);
      if (next) botPet(next);
      if (digest([next]) !== digest([target.pet])) {
        persist(store, undoKey, { before: target.pet, after: next });
        target.pet = next;
        l.putMember(target);
        l.store.append(target.sessionId, {
          type: 'session.appearanceConfigured',
          actor: actor?.id ?? 'user',
          previous,
          pet: l.appearance(target),
        });
      }
      return { memberId: target.id, pet: l.appearance(target), applied: true };
    };
    if (action === 'undo') {
      if (!a.theme) return finish(applyPet());
      desk.selection = { key, theme: 'undo' };
      updateDevice();
      return finish({ scheduledOnSource: true });
    }
    if (!pack) {
      if (action === 'apply' && a.pet !== undefined && id === undefined) return finish(applyPet(a.pet));
      throw new Fault('visual_not_found', 404);
    }
    if (a.pet !== undefined) throw new Fault('invalid_appearance', 400);
    if (
      a.version !== undefined &&
      a.version !== (staged?.pack.version ?? existing?.pack.version ?? bundled?.version)
    )
      throw new Fault('stale_visual', 409);
    const editing = action === 'disable' || action === 'restore';
    const isPrivate = existing
      ? desk.themes.includes(existing)
      : !bundled && pack.type === 'theme' && !a.shared;
    const list = isPrivate ? desk.themes : shared;
    if (action === 'preview') {
      validateChange([...studio.files.filter((f) => f.id !== id).map((f) => JSON.parse(f.text)), pack]);
      desk.drafts = desk.drafts.filter((d) => d.pack.id !== id || d.sessionId !== (session ?? 'server'));
      desk.drafts.push({ pack, sessionId: session ?? 'server' });
      desk.drafts = desk.drafts.slice(-8);
      desk.preview = { key, sessionId: session ?? 'server' };
      updateDevice();
      return finish({ draft: summary(pack), applied: false });
    }
    const changed = !existing || digest(existing.pack) !== digest(pack);
    if (editing || incoming || staged) {
      if (bundled || (pack.target !== undefined && pack.type !== 'motion'))
        throw new Fault('visual_id_conflict', 409);
      if ((editing || changed) && existing?.owner && actor && existing.owner !== actor.id) {
        const owner = l.lookup(existing.owner);
        if (
          !work.canConfigure(actor) ||
          actor.scope.kind !== 'project' ||
          !owner ||
          !sameScope(owner.scope, actor.scope)
        )
          throw new Fault('visual_id_conflict', 409);
      }
      if (existing && existing.pack.type !== pack.type) throw new Fault('visual_id_conflict', 409);
      if (editing) {
        if (!existing || incoming || a.version !== existing.pack.version)
          throw new Fault('stale_visual', 409);
        if (action === 'disable') {
          if (inUse(work, existing.pack.id)) throw new Fault('visual_in_use', 409);
          if (!existing.disabled) existing.pack = { ...existing.pack, version: existing.pack.version + 1 };
          existing.disabled = true;
        } else if (existing.disabled) {
          existing.disabled = false;
          existing.pack = { ...existing.pack, version: existing.pack.version + 1 };
        } else if (existing.prior) {
          const prior = existing.pack;
          existing.pack = { ...existing.prior, version: prior.version + 1 };
          existing.prior = prior;
        } else throw new Fault('visual_history_empty', 409);
        pack = existing.pack;
      } else if (changed) {
        if (existing && existing.pack.version + 1 !== pack.version) throw new Fault('stale_visual', 409);
        if (pack.type === 'motion') {
          const target = pack.target;
          const parent = shared.find((e) => e.pack.id === target && e.pack.type === 'shape');
          if (!parent || (actor && parent.owner !== actor.id))
            throw new Fault('invalid_visual_reference', 409);
        }
        if (existing) {
          existing.prior = existing.pack;
          existing.pack = pack;
        } else list.push({ owner: actor?.id ?? (staged && l.actor(staged.sessionId)?.id), pack });
      }
      if (!isPrivate) {
        persist(store, sharedKey, shared);
        try {
          publishVisuals(store, released);
        } catch (e) {
          if (e instanceof VisualIssue || (e instanceof Error && e.message === 'invalid_visual_pack'))
            throw new Fault('invalid_visual_reference', 409);
          throw e;
        }
      }
      if (isPrivate) validateChange([...released, ...enabled(shared), ...enabled(desk.themes)]);
      if (staged) {
        desk.drafts = desk.drafts.filter((d) => d !== staged);
        if (!desk.drafts.some((d) => d.sessionId === desk.preview?.sessionId)) delete desk.preview;
      }
      if (isPrivate || staged) updateDevice();
      store.append(session ?? 'server', {
        type: 'session.visualEdit',
        action,
        revision: studio.revision,
        ...(!isPrivate && { packId: id, version: pack.version }),
      });
    }
    if (action === 'apply' && existing?.disabled) throw new Fault('visual_disabled', 409);
    const result = {
      pack: summary(pack),
      saved: true,
      shared: !isPrivate,
      disabled: !!existing?.disabled,
      revision: studio.revision,
    };
    if (action !== 'apply') return finish(result);
    if (pack.type === 'theme') {
      desk.selection = { key, theme: pack.target ?? pack.id };
      updateDevice();
      return finish({ ...result, scheduledOnSource: true });
    }
    if (pack.type === 'motion') return finish({ ...result, applied: true });
    const pet =
      pack.type === 'shape'
        ? { kind: pack.target ?? pack.id, color: pack.shape.color, item: pack.shape.item }
        : { item: pack.target ?? pack.id };
    return finish({ ...result, ...applyPet(pet) });
  });
}
function validateChange(items: unknown[]) {
  try {
    validateCatalog(items, petCatalog.kinds, petCatalog.items);
  } catch {
    throw new Fault('invalid_visual_reference', 409);
  }
}
function inUse(work: WorkService, id: string) {
  const db = work.ledger.db;
  if (
    db
      .prepare(
        "SELECT 1 FROM members WHERE json_extract(data,'$.pet.kind')=? OR json_extract(data,'$.pet.item')=? LIMIT 1",
      )
      .get(id, id)
  )
    return true;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='preset_library'").get())
    return false;
  return !!db
    .prepare(
      "SELECT 1 FROM preset_library,json_tree(preset_library.body) j WHERE j.key IN ('kind','item') AND j.value=? LIMIT 1",
    )
    .get(id);
}
