import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { byteLimit, manifestData, size, validateCatalog, type Notice } from './visual-format.ts';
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

// A process has one read-only distribution, just like the bundled companions.
// Device receipts belong to the workspace, never to the distribution.
export let studio = catalog([]);
export function publishVisuals(store: Store, input: unknown) {
  const next = catalog(input);
  const old = store.db.prepare("SELECT value FROM meta WHERE key='visual_revision'").get()?.value;
  if (old !== next.revision && (old || next.files.length)) {
    store.transaction(() => {
      store.db
        .prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('visual_revision',?)")
        .run(next.revision);
      store.db
        .prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('visual_collection',?)")
        .run(JSON.stringify(input));
      store.append('server', {
        type: 'session.visuals',
        revision: next.revision,
      });
    });
  }
  studio = next;
}
export function watchVisuals(
  store: Store,
  path = fileURLToPath(new URL('../../shared/visual-packs.json', import.meta.url)),
) {
  // A damaged or missing replacement must not erase the last good catalog on restart.
  const previous = store.db.prepare("SELECT value FROM meta WHERE key='visual_collection'").get()?.value;
  studio = catalog([]);
  if (typeof previous === 'string') {
    try {
      studio = catalog(JSON.parse(previous));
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
export function visualManifest(store: Store, device: string): Notice {
  const received =
    (!studio.refs.length && !store.db.prepare("SELECT 1 FROM meta WHERE key='visual_revision'").get()) ||
    store.db.prepare('SELECT value FROM meta WHERE key=?').get(receipt(device))?.value === studio.revision;
  return { format: 1, revision: studio.revision, received };
}
export function visualFiles(revision: string | null) {
  if (revision !== studio.revision) throw new Fault('stale_visual', 409);
  return { files: studio.refs };
}
export function readVisual(id: string | null, hash: string | null) {
  const file = studio.files.find((f) => f.id === id && f.hash === hash);
  if (!file) throw new Fault('stale_visual', 409);
  return { text: file.text };
}
export function acknowledgeVisuals(store: Store, device: string, input: unknown) {
  if (!record(input) || Object.keys(input).length !== 1 || input.revision !== studio.revision)
    throw new Fault('stale_visual', 409);
  store.db
    .prepare(
      'INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value!=excluded.value',
    )
    .run(receipt(device), studio.revision);
  return { revision: studio.revision };
}
