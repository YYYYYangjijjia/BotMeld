import { digest, Fault, inputText, safeId } from './common.ts';
import type { Store } from './store.ts';
import { fields, pet, petFields } from './work/model.ts';

function text(x: unknown, limit: number) {
  if (typeof x !== 'string' || x.includes('\0') || x.length > limit) throw new Fault('invalid_preset', 400);
  return x;
}
function role(item: unknown, member = false) {
  fields(
    item,
    member
      ? ['name', 'title', 'instructions', 'pet', 'model', 'effort', 'provider', 'delegation']
      : ['name', 'title', 'instructions'],
  );
  return {
    name: inputText(item.name, member ? 120 : 48).trim(),
    title: text(item.title, 60),
    instructions: text(item.instructions, 4000),
  };
}
function spec(item: unknown) {
  const base = role(item, true);
  const m = item as Record<string, unknown>;
  if (m.provider !== undefined && m.provider !== 'claude' && m.provider !== 'antigravity')
    throw new Fault('invalid_preset', 400);
  return {
    ...base,
    ...(m.delegation !== undefined && { delegation: text(m.delegation, 320) }),
    ...(m.provider && { provider: m.provider as 'claude' | 'antigravity' }),
    pet: pet(m.pet, 'preset'),
    ...(m.model === undefined ? {} : { model: inputText(m.model, 160) }),
    ...(m.effort === undefined ? {} : { effort: inputText(m.effort, 50) }),
  };
}
function template(item: unknown) {
  fields(item, ['name', 'icon', 'color', 'team']);
  if (
    !Array.isArray(item.team) ||
    !item.team.length ||
    item.team.length > 17 ||
    typeof item.color !== 'string' ||
    !/^#[0-9a-f]{6}$/i.test(item.color)
  )
    throw new Fault('invalid_preset', 400);
  return {
    name: inputText(item.name, 48).trim(),
    icon: safeId(item.icon),
    color: item.color,
    team: item.team.map(spec),
  };
}
function portrait(item: unknown) {
  fields(item, ['name', ...petFields]);
  const { name, ...rest } = item;
  return { name: inputText(name, 32).trim(), ...pet(rest, 'preset') };
}
function entries<T extends { name: string }>(row: unknown, parse: (v: unknown) => T) {
  if (!Array.isArray(row) || row.length > 150) throw new Fault('invalid_preset', 400);
  const list = row.map((v) => parse(v));
  if (new Set(list.map((i) => i.name)).size !== list.length) throw new Fault('invalid_preset', 400);
  return list;
}
function library(input: unknown) {
  fields(input, ['roles', 'templates', 'pets']);
  const value = {
    roles: entries(input.roles, role),
    templates: entries(input.templates, template),
    pets: entries(input.pets ?? [], portrait),
  };
  if (Buffer.byteLength(JSON.stringify(value)) > 384 * 1024) throw new Fault('preset_capacity', 413);
  return value;
}
function merge<T extends { name: string }>(all: T[], incoming: T[], max = 48) {
  const byName = new Map(all.map((row) => [row.name, row]));
  for (const row of incoming) {
    for (let count = 1; count <= 151; count++) {
      const suffix = count === 1 ? '' : ' (' + count + ')';
      const name = row.name.slice(0, max - suffix.length).toWellFormed() + suffix;
      const value = { ...row, name };
      const previous = byName.get(name);
      if (!previous) {
        byName.set(name, value);
        break;
      }
      if (digest(previous) === digest(value)) break;
    }
  }
  if (byName.size > 150) throw new Fault('preset_capacity', 413);
  return [...byName.values()];
}

// One private library per single-user instance. Broadcast only a revision.
// A device migration has a durable receipt so offline retries never resurrect a later deletion.
export class PresetLibrary {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS preset_library(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,body TEXT NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS preset_imports(device TEXT PRIMARY KEY,checksum TEXT NOT NULL) STRICT',
    );
  }
  get version() {
    return Number(this.store.db.prepare('SELECT version FROM preset_library WHERE id=1').get()?.version ?? 0);
  }
  read() {
    const r = this.store.db.prepare('SELECT version,body FROM preset_library WHERE id=1').get();
    return {
      version: Number(r?.version ?? 0),
      value: r
        ? (JSON.parse(String(r.body)) as ReturnType<typeof library>)
        : library({ roles: [], templates: [] }),
    };
  }
  save(input: unknown, device: string) {
    fields(input, ['kind', 'version', 'value']);
    const incoming = library(input.value);
    return this.store.transaction(() => {
      const current = this.read();
      const { db } = this.store;
      let value = incoming;
      if (input.kind === 'import') {
        const checksum = digest(incoming);
        const last = db.prepare('SELECT checksum FROM preset_imports WHERE device=?').get(device);
        if (last?.checksum === checksum) return current;
        value = library({
          roles: merge(current.value.roles, incoming.roles),
          templates: merge(current.value.templates, incoming.templates),
          pets: merge(current.value.pets, incoming.pets, 32),
        });
        db.prepare('INSERT OR REPLACE INTO preset_imports VALUES(?,?)').run(device, checksum);
      } else if (input.kind !== 'save' || !Number.isSafeInteger(input.version))
        throw new Fault('invalid_request', 400);
      if (digest(value) === digest(current.value)) return current;
      if (input.kind === 'save' && input.version !== current.version) throw new Fault('stale_presets', 409);
      const version = current.version + 1;
      db.prepare('INSERT OR REPLACE INTO preset_library VALUES(1,?,?)').run(version, JSON.stringify(value));
      this.store.append('server', { type: 'session.presets', version }, 'user');
      return { version, value };
    });
  }
}
