import { closeSync, constants, fstatSync, openSync, opendirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { digest, Fault, type Dict } from '../common.ts';
import type { Peer } from '../devices.ts';
import { fields } from '../work/model.ts';
import {
  changed,
  directory,
  displayable,
  identity,
  homeDirectory,
  reserved,
  roots,
  trusted,
  within,
} from './paths.ts';

export type Location = { path: string; identity: string; personal?: boolean };
const unavailable = () => new Fault('repository_directory_denied', 403);
const system = /^\/(boot|dev|etc|proc|root|run|sys|var\/(lib|run|log|spool|backups))(\/|$)/;
const keyOf = (p: Location) => digest([p.path, p.identity]);

function absolute(input: unknown) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.length > 2048)
    throw new Fault('repository_absolute_path', 400);
  const parts = input.split('/').filter(Boolean);
  if (parts.length > 64 || !parts.every(displayable)) throw unavailable();
  return '/' + parts.join('/');
}

// Server locations only. Open each segment against its parent descriptor so a
// renamed directory or symlink cannot redirect the listing. No file data here.
function visit<T>(path: string, read: (fdPath: string, id: string, owned: boolean) => T) {
  const flags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;
  let fd = openSync('/', flags);
  try {
    for (const name of path.split('/').filter(Boolean)) {
      const next = openSync('/proc/self/fd/' + fd + '/' + name, flags);
      closeSync(fd);
      fd = next;
    }
    const stat = fstatSync(fd);
    return read('/proc/self/fd/' + fd, identity(stat), trusted(stat));
  } finally {
    closeSync(fd);
  }
}

export class RepositoryBrowser {
  private readonly db: DatabaseSync;
  private readonly state: string[];
  private readonly picks = new Map<string, Location>();

  constructor(db: DatabaseSync, state: string[]) {
    this.db = db;
    this.state = state;
    db.exec(`
      CREATE TABLE IF NOT EXISTS repository_roots(path TEXT PRIMARY KEY, identity TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS repository_places(device TEXT, path TEXT, favorite INTEGER NOT NULL DEFAULT 0,
        visited INTEGER NOT NULL, PRIMARY KEY(device,path)) STRICT;
      CREATE TABLE IF NOT EXISTS repository_selections(project TEXT PRIMARY KEY) STRICT;
    `);
  }

  // Existing operating-environment restrictions still control their projects.
  // Additional shared roots are pinned and do not change the file or agent grants.
  shared() {
    const paths = roots().filter((path) => {
      try {
        directory(path);
        return !system.test(path) && !reserved(this.state).some((base) => within(path, base));
      } catch {
        return false;
      }
    });
    for (const row of this.db.prepare('SELECT path,identity FROM repository_roots ORDER BY path').all()) {
      const path = String(row.path);
      try {
        if (!paths.includes(path) && directory(path) === row.identity) paths.push(path);
      } catch {
        /* An offline or replaced mount cannot authorize another directory. */
      }
    }
    return paths;
  }

  selected(project: string) {
    return !!this.db.prepare('SELECT 1 FROM repository_selections WHERE project=?').get(project);
  }

  remember(p: Location) {
    const key = keyOf(p);
    this.picks.delete(key);
    if (this.picks.size >= 4096) this.picks.delete(this.picks.keys().next().value!);
    this.picks.set(key, p);
    return key;
  }

  pick(key: string, peer: Peer, files = false) {
    const item = this.picks.get(key);
    if (!item) throw changed();
    if (item.personal && !peer.owner) throw unavailable();
    // v0.3.17 uses the same picker for files and projects. The HOME key
    // cannot be spent on project previews or native workspaces.
    if (homeDirectory(item.path) && (!files || !peer.owner)) throw unavailable();
    return item;
  }

  // A project preview key is not itself permission to share files. Recheck
  // the current device, shared locations and directory identity at commit.
  fileLocation(key: string, peer: Peer) {
    if (!peer.manage) throw unavailable();
    const { path, identity: pin } = this.pick(key, peer, true);
    const shared = this.shared();
    if (
      !this.allowed(path, peer, shared) ||
      (!this.selectable(path) && !(peer.owner && homeDirectory(path))) ||
      (!peer.owner && !shared.some((base) => path !== base && within(path, base)))
    )
      throw unavailable();
    if (directory(path) !== pin) throw changed();
    return { root: path, identity: pin };
  }

  private allowed(path: string, peer: Peer, shared: string[]) {
    return (
      !system.test(path) &&
      !reserved(this.state).some((base) => within(path, base)) &&
      (peer.owner || shared.some((base) => within(path, base)))
    );
  }

  private selectable(path: string) {
    return (
      path !== '/' && !within(homedir(), path) && !reserved(this.state).some((base) => within(base, path))
    );
  }

  private places(peer: Peer, shared: string[]) {
    const rows = this.db
      .prepare('SELECT path,favorite FROM repository_places WHERE device=? ORDER BY visited DESC,rowid DESC')
      .all(peer.id)
      .filter((r) => this.allowed(String(r.path), peer, shared));
    return {
      favorites: rows.filter((r) => r.favorite).map((r) => String(r.path)),
      recent: rows.slice(0, 6).map((r) => String(r.path)),
    };
  }

  browse(c: Dict, peer: Peer) {
    fields(c, ['kind', 'path', 'offset']);
    const shared = this.shared();
    const offset = c.offset ?? 0;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
      throw new Fault('invalid_repository', 400);
    const places = this.places(peer, shared);
    const start = shared[0] ?? (peer.owner ? homedir() : undefined);
    const base = { kind: 'browse' as const, roots: shared, owner: !!peer.owner, ...places };
    if (c.path === undefined && !start) return { ...base, folder: undefined };
    const path = absolute(c.path === undefined ? start : c.path);
    if (!this.allowed(path, peer, shared)) throw unavailable();
    const parent = dirname(path);
    const personal = !shared.some((root) => path !== root && within(path, root));
    const folder = visit(path, (fd, id, owned) => {
      const items: string[] = [];
      const dir = opendirSync(fd);
      let cursor = 0;
      let next: number | undefined;
      try {
        for (let entry; (entry = dir.readSync()); ) {
          if (cursor++ < offset) continue;
          if (items.length >= 250 || cursor - offset > 2048) {
            next = cursor - 1 <= 100000 ? cursor - 1 : undefined;
            break;
          }
          if (
            entry.isDirectory() &&
            displayable(entry.name) &&
            this.allowed(join(path, entry.name), peer, shared)
          )
            items.push(entry.name);
        }
      } finally {
        dir.closeSync();
      }
      const location = { path, identity: id, personal };
      const normal = this.selectable(path);
      const key =
        owned && ((normal && (!personal || peer.owner)) || (peer.owner && homeDirectory(path)))
          ? this.remember(location)
          : undefined;
      const existing =
        key &&
        this.db.prepare('SELECT project FROM project_repositories WHERE path=? AND identity=?').get(path, id);
      return {
        path,
        key,
        items: items.sort((a, b) => a.localeCompare(b)),
        offset,
        next,
        existing: !!existing,
        parent: path !== parent && this.allowed(parent, peer, shared) ? parent : undefined,
        share:
          normal && peer.owner && !roots().includes(path) && key
            ? shared.includes(path)
              ? 'remove'
              : 'add'
            : undefined,
      };
    });
    if (!offset) {
      this.db
        .prepare(
          `INSERT INTO repository_places(device,path,visited) VALUES(?,?,?)
        ON CONFLICT(device,path) DO UPDATE SET visited=excluded.visited`,
        )
        .run(peer.id, path, Date.now());
      this.db
        .prepare(
          `DELETE FROM repository_places WHERE device=? AND favorite=0 AND path NOT IN
        (SELECT path FROM repository_places WHERE device=? ORDER BY visited DESC,rowid DESC LIMIT 6)`,
        )
        .run(peer.id, peer.id);
    }
    return { ...base, folder };
  }

  update(c: Dict, peer: Peer) {
    const path = absolute(c.path);
    if (!this.allowed(path, peer, this.shared())) throw unavailable();
    if (c.kind === 'favorite') {
      fields(c, ['kind', 'path', 'enabled']);
      if (typeof c.enabled !== 'boolean') throw new Fault('invalid_repository', 400);
      const favorites = this.places(peer, this.shared()).favorites;
      if (c.enabled && !favorites.includes(path) && favorites.length >= 32)
        throw new Fault('repository_favorites_full', 409);
      const updated = this.db
        .prepare('UPDATE repository_places SET favorite=? WHERE device=? AND path=?')
        .run(Number(c.enabled), peer.id, path);
      if (!updated.changes) throw changed();
      return;
    }
    fields(c, ['kind', 'path', 'key', 'confirmed', 'enabled']);
    if (!peer.owner) throw new Fault('device_owner_required', 403);
    if (c.confirmed !== true || typeof c.enabled !== 'boolean')
      throw new Fault('repository_confirmation_required', 400);
    if (!this.selectable(path) || roots().includes(path)) throw unavailable();
    const id = directory(path);
    if (keyOf({ path, identity: id }) !== c.key) throw changed();
    if (c.enabled) {
      if (this.shared().length >= 64) throw new Fault('repository_roots_full', 409);
      this.db.prepare('INSERT OR REPLACE INTO repository_roots VALUES(?,?)').run(path, id);
    } else {
      this.db.prepare('DELETE FROM repository_roots WHERE path=? AND identity=?').run(path, id);
    }
  }
}
