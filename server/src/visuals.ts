import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  byteLimit,
  contrast,
  luminance,
  type Colors,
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

export type Edition = {
  pack: Pack;
  sourceId?: string;
  sourceVersion?: number;
  prior?: Pack;
  owner?: string;
  disabled?: boolean;
};
export type Personal = Omit<WorkshopNotice, 'catalog'> & {
  themes: Edition[];
  drafts: { pack: Pack; sessionId: string; sourceId?: string; sourceVersion?: number }[];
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

// 0.9/0.10 reject code and glow. 0.11 accepts them, but still rejects
// low contrast and any unknown field. Only project the wire representations.
// Stored originals, including prior revisions, are never rewritten.
function compatibleColors(c: Colors, dark: boolean, workshop: boolean): Colors {
  const { accent, paper, ground, soft, user } = c;
  const surfaces = [paper, ground, soft, user];
  const valid =
    (dark ? luminance(accent) >= 0.25 : luminance(accent) <= 0.18) &&
    surfaces.every((s) => (dark ? luminance(s) <= 0.11 : luminance(s) >= 0.55) && contrast(s, accent) >= 3);
  if (!valid)
    return dark
      ? { accent: '#EBA4BF', paper: '#201D21', ground: '#161517', soft: '#422D36', user: '#38242F' }
      : { accent: '#8C3C60', paper: '#FFF9FB', ground: '#F3EBEF', soft: '#F7E7EF', user: '#F6DEEA' };
  const keys = ['accent', 'paper', 'ground', 'soft', 'user'];
  if (workshop) {
    keys.push('glow');
    if (c.code && surfaces.every((s) => contrast(s, c.code!) >= 4.5)) keys.push('code');
  }
  return Object.fromEntries(Object.entries(c).filter(([k]) => keys.includes(k))) as Colors;
}
function compatiblePack(p: Pack, workshop = false): Pack {
  if (p.type !== 'theme') return p;
  const { base: _, ...core } = p;
  return {
    ...core,
    light: compatibleColors(p.light, false, workshop),
    dark: compatibleColors(p.dark, true, workshop),
  };
}
function previousView(view: typeof studio) {
  return catalog(view.files.map((f) => compatiblePack(JSON.parse(f.text), true)));
}
export let studio = catalog([]);
let full = studio,
  previousClient = studio;
let devices = new Map<
  string,
  { store: Store; view: typeof studio; prior: typeof studio; notice: WorkshopNotice }
>();
export function invalidateVisualDevice(device: string) {
  devices.delete(device);
}
export function visualTransaction<T>(store: Store, fn: () => T): T {
  const before = { studio, full, previousClient, devices };
  try {
    return store.transaction(fn);
  } catch (e) {
    ({ studio, full, previousClient, devices } = before);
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
  const compatible = catalog(merged.map((p) => compatiblePack(p)));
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
    previousClient = previousView(full);
    devices = new Map();
  });
}
export function watchVisuals(
  store: Store,
  path = fileURLToPath(new URL('../../shared/visual-packs.json', import.meta.url)),
) {
  // A damaged or missing replacement must not erase the last good catalog on restart.
  const previous = store.db.prepare("SELECT value FROM meta WHERE key='visual_collection'").get()?.value;
  studio = full = previousClient = catalog([]);
  devices.clear();
  if (typeof previous === 'string') {
    try {
      const active = JSON.parse(previous);
      full = catalog(active);
      studio = catalog(full.files.map((f) => compatiblePack(JSON.parse(f.text))));
      previousClient = previousView(full);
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
  const prior = extra.length ? previousView(view) : previousClient;
  const entry = { store, view, prior, notice: { selection, preview } };
  devices.set(device, entry);
  return entry;
}
export function visualManifest(store: Store, device: string): Notice {
  const { view, prior, notice } = deviceCatalog(store, device);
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
      ...(prior.revision !== studio.revision && {
        catalog: { format: 1, revision: prior.revision, received: last === prior.revision },
      }),
      ...(view.revision !== prior.revision && {
        extended: { format: 1, revision: view.revision, received: last === view.revision },
      }),
    },
  };
}
export function visualFiles(revision: string | null, store?: Store, device?: string) {
  if (revision === studio.revision) return { files: studio.refs };
  if (store && device) {
    const { view, prior } = deviceCatalog(store, device);
    for (const v of [view, prior]) if (v.revision === revision) return { files: v.refs };
  }
  throw new Fault('stale_visual', 409);
}
export function readVisual(id: string | null, hash: string | null, store?: Store, device?: string) {
  const matches = (f: (typeof studio.files)[number]) => f.id === id && f.hash === hash;
  const current = store && device ? deviceCatalog(store, device) : undefined;
  const file =
    studio.files.find(matches) ?? current?.view.files.find(matches) ?? current?.prior.files.find(matches);
  if (!file) throw new Fault('stale_visual', 409);
  return { text: file.text };
}
export function acknowledgeVisuals(store: Store, device: string, input: unknown) {
  if (
    !record(input) ||
    Object.keys(input).length !== 1 ||
    (input.revision !== studio.revision &&
      input.revision !== deviceCatalog(store, device).view.revision &&
      input.revision !== deviceCatalog(store, device).prior.revision)
  )
    throw new Fault('stale_visual', 409);
  store.db
    .prepare(
      'INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value!=excluded.value',
    )
    .run(receipt(device), input.revision);
  return { revision: input.revision };
}
