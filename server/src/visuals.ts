import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  byteLimit,
  manifestData,
  size,
  validateCatalog,
  type Pack,
  type Notice,
  type WorkshopNotice,
} from './visual-format.ts';
import { accessories, companions, petCatalog, type Accessory } from './work/companions.ts';
import { digest, Fault, record } from './common.ts';
import type { Store } from './store.ts';

function catalog(input: unknown) {
  validateCatalog(input, petCatalog.kinds, petCatalog.items);
  const shapes: {
    kind: string;
    label: string;
    color: string;
    item: Accessory;
  }[] = [...companions];
  const items: Record<string, string> = { ...accessories };
  const files = input.map((p) => {
    if (p.type === 'shape') {
      const shape = {
        kind: p.target ?? p.id,
        label: p.label,
        color: p.shape.color,
        item: p.shape.item as Accessory,
      };
      if (p.target) shapes[shapes.findIndex((s) => s.kind === p.target)] = shape;
      else shapes.push(shape);
    }
    if (p.type === 'item') items[p.target ?? p.id] = p.label;
    const text = JSON.stringify(p);
    const hash = createHash('sha256').update(text).digest('hex');
    return { id: p.id, version: p.version, bytes: size(text), hash, text };
  });
  const refs = files.map(({ text: _, ...ref }) => ref);
  return {
    shapes,
    items,
    files,
    refs,
    revision: digest(manifestData(refs)),
    pets: {
      kinds: shapes.map((p) => p.kind),
      items: Object.keys(items) as Accessory[],
    },
  };
}

export type Edition = { pack: Pack; prior?: Pack; owner?: string; disabled?: boolean };
export type Personal = Omit<WorkshopNotice, 'catalog'> & {
  themes: Edition[];
  drafts: { pack: Pack; sessionId: string }[];
};
export const personalKey = (device: string) => 'visual_device:' + device;
export const sharedKey = 'visual_shared';
export function stored<T>(store: Store, key: string, fallback: T): T {
  const row = store.db.prepare('SELECT value FROM meta WHERE key=?').get(key);
  return row ? JSON.parse(String(row.value)) : fallback;
}
export function persist(store: Store, key: string, value: unknown) {
  store.db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run(key, JSON.stringify(value));
}
export function editions(store: Store) {
  return stored<Edition[]>(store, sharedKey, []);
}
export function personal(store: Store, device: string) {
  return stored<Personal>(store, personalKey(device), { themes: [], drafts: [] });
}
export const enabled = (list: Edition[]) => list.filter((x) => !x.disabled).map((x) => x.pack);
export function distribution(store: Store) {
  return stored<Pack[]>(store, 'visual_distribution', []);
}

// Format 1 clients before 0.11 reject extra fields. Keep their manifest byte-compatible.
function legacy(p: Pack): Pack {
  if (p.type !== 'theme') return p;
  const colors = ({ code, glow, ...base }: typeof p.light) => base;
  return { ...p, light: colors(p.light), dark: colors(p.dark) };
}
export let studio = catalog([]);
let full = studio;
let devices = new Map<string, { store: Store; view: typeof studio; notice: WorkshopNotice }>();
export function invalidateVisualDevice(device: string) {
  devices.delete(device);
}
export function visualTransaction<T>(store: Store, fn: () => T): T {
  const before = { studio, full, devices };
  try {
    return store.transaction(fn);
  } catch (e) {
    ({ studio, full, devices } = before);
    throw e;
  }
}
export function publishVisuals(store: Store, input: unknown) {
  validateCatalog(input, petCatalog.kinds, petCatalog.items);
  const custom = editions(store);
  const merged = [...input, ...enabled(custom)];
  // Disabled IDs must also remain available for later restoration. A replacement
  // from disk must not invalidate a private view on an offline device.
  const reserved = new Set(input.map((p) => p.id));
  for (const e of custom) {
    if (reserved.has(e.pack.id)) throw new Fault('visual_id_conflict', 409);
    reserved.add(e.pack.id);
  }
  for (const row of store.db.prepare("SELECT value FROM meta WHERE key GLOB 'visual_device:*'").all()) {
    const { themes }: Personal = JSON.parse(String(row.value));
    if (themes.some((e) => reserved.has(e.pack.id))) throw new Fault('visual_id_conflict', 409);
    if (themes.length) validateCatalog([...merged, ...enabled(themes)], petCatalog.kinds, petCatalog.items);
  }
  const next = catalog(merged);
  const compatible = catalog(merged.map(legacy));
  const old = store.db.prepare("SELECT value FROM meta WHERE key='visual_revision'").get()?.value;
  visualTransaction(store, () => {
    if (old !== next.revision && (old || next.files.length)) {
      store.db
        .prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('visual_revision',?)")
        .run(next.revision);
      persist(store, 'visual_collection', merged);
      store.append('server', { type: 'session.visuals', revision: next.revision });
    }
    persist(store, 'visual_distribution', input);
    studio = compatible;
    full = next;
    devices = new Map();
  });
}
export function watchVisuals(
  store: Store,
  path = fileURLToPath(new URL('../../shared/visual-packs.json', import.meta.url)),
) {
  // A damaged or missing replacement must not erase the last good catalog on restart.
  const previous = store.db.prepare("SELECT value FROM meta WHERE key='visual_collection'").get()?.value;
  studio = full = catalog([]);
  devices.clear();
  if (typeof previous === 'string') {
    try {
      const active = JSON.parse(previous);
      full = catalog(active);
      studio = catalog(active.map(legacy));
    } catch {
      console.warn('Stored visual catalog is invalid. Using the built-in collection.');
    }
  }
  // Record the first observation synchronously. watchFile can take its initial
  // snapshot after a write which happened immediately after startup.
  let stamp = '';
  const load = () => {
    try {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd, { bigint: true });
        const current = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
        if (current === stamp) return;
        if (!st.isFile() || st.size > byteLimit * 2) throw Error('visual_size');
        publishVisuals(store, JSON.parse(readFileSync(fd, 'utf8')));
        stamp = current;
      } finally {
        closeSync(fd);
      }
    } catch {
      if (stamp === 'invalid') return;
      stamp = 'invalid';
      console.warn('Visual catalog unavailable or invalid. Retaining the last valid collection.');
    }
  };
  load();
  const timer = setInterval(load, 4000).unref();
  return () => clearInterval(timer);
}
const receipt = (device: string) => 'visual_receipt:' + device;
function deviceCatalog(store: Store, device: string) {
  const cached = devices.get(device);
  if (cached?.store === store) return cached;
  const { themes, selection, preview } = personal(store, device);
  const extra = enabled(themes);
  const view = extra.length ? catalog([...full.files.map((f) => JSON.parse(f.text)), ...extra]) : full;
  const entry = { store, view, notice: { selection, preview } };
  devices.set(device, entry);
  return entry;
}
export function visualManifest(store: Store, device: string): Notice {
  const { view, notice } = deviceCatalog(store, device);
  const last = store.db.prepare('SELECT value FROM meta WHERE key=?').get(receipt(device))?.value;
  const received =
    (!studio.refs.length && !store.db.prepare("SELECT 1 FROM meta WHERE key='visual_revision'").get()) ||
    last === studio.revision;
  return {
    format: 1,
    revision: studio.revision,
    received,
    workshop: {
      ...notice,
      ...(view.revision !== studio.revision && {
        catalog: { format: 1, revision: view.revision, received: last === view.revision },
      }),
    },
  };
}
export function visualFiles(revision: string | null, store?: Store, device?: string) {
  if (revision === studio.revision) return { files: studio.refs };
  const current = store && device && deviceCatalog(store, device).view;
  if (!current || revision !== current.revision) throw new Fault('stale_visual', 409);
  return { files: current.refs };
}
export function readVisual(id: string | null, hash: string | null, store?: Store, device?: string) {
  const matches = (f: (typeof studio.files)[number]) => f.id === id && f.hash === hash;
  const file =
    studio.files.find(matches) ?? (store && device && deviceCatalog(store, device).view.files.find(matches));
  if (!file) throw new Fault('stale_visual', 409);
  return { text: file.text };
}
export function acknowledgeVisuals(store: Store, device: string, input: unknown) {
  if (
    !record(input) ||
    Object.keys(input).length !== 1 ||
    (input.revision !== studio.revision && input.revision !== deviceCatalog(store, device).view.revision)
  )
    throw new Fault('stale_visual', 409);
  store.db
    .prepare(
      'INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value!=excluded.value',
    )
    .run(receipt(device), input.revision);
  return { revision: input.revision };
}
