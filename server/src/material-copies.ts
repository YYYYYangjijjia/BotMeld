import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, fstatSync, lstatSync, openSync, readSync, statfsSync, unlinkSync, writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { extname, join, relative } from 'node:path';
import { Fault } from './common.ts';
import { directory, withDirectory } from './repositories/paths.ts';
import type { Store } from './store.ts';

type Source = { id: string; bytes: number; file: string; hash: string; stamp: string | null };
type Copy = { folder: string; parent: string; name: string; identity: string };
type Grant = Copy & {
  session: string; turn: string; id: string; stamp: string; authorize: () => void;
};
const identity = (s: BigIntStats) => [s.dev, s.ino].join('-');
const stamp = (s: BigIntStats) => [s.dev, s.ino, s.ctimeNs].join('-');

export function checkSpace(dir: string, size: number) {
  const fs = statfsSync(dir);
  if (fs.bavail * fs.bsize - size < Math.max(15 * 1024 ** 3, fs.blocks * fs.bsize / 5))
    throw new Fault('storage_low', 507);
}

// Source is an already verified descriptor. Destination is a generated name
// relative to a pinned directory, never a model-provided path or filename.
export function copyBytes(fd: number, dest: string, source: Source, track?: (id: string) => void) {
  const out = openSync(dest, 'wx', track ? 0o400 : 0o600);
  const id = identity(fstatSync(out, { bigint: true }));
  try {
    track?.(id);
    const buf = Buffer.allocUnsafe(Math.min(source.bytes, 256 * 1024));
    const hash = createHash('sha256');
    for (let offset = 0; offset < source.bytes;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, source.bytes - offset), offset);
      if (!n) throw new Fault('attachment_changed', 409);
      hash.update(buf.subarray(0, n));
      writeFileSync(out, buf.subarray(0, n));
      offset += n;
    }
    const final = fstatSync(out, { bigint: true });
    if (hash.digest('hex') !== source.hash || stamp(fstatSync(fd, { bigint: true })) !== source.stamp ||
        final.nlink !== 1n || Number(final.size) !== source.bytes ||
        stamp(final) !== stamp(lstatSync(dest, { bigint: true })))
      throw new Fault('attachment_changed', 409);
    return stamp(final);
  } catch (error) {
    const file = lstatSync(dest, { bigint: true, throwIfNoEntry: false });
    if (file?.isFile() && identity(file) === id && file.nlink === 1n) unlinkSync(dest);
    throw error;
  } finally {
    closeSync(out);
  }
}

// One private copy per (session, turn, original). The journal exists only for
// crash cleanup, never authorizes an engine, and never appears in the feed.
export class MaterialCopies {
  private readonly store: Store;
  private readonly root: string;
  private readonly active = new Map<string, Grant>();
  constructor(store: Store, root: string) {
    this.store = store;
    this.root = root;
    store.db.exec('CREATE TABLE IF NOT EXISTS attachment_copies(folder TEXT,parent TEXT,name TEXT PRIMARY KEY,identity TEXT) STRICT');
    for (const row of store.db.prepare('SELECT * FROM attachment_copies').all() as Copy[]) this.release(row);
    // Revalidate after committed changes, including task revision, transfer,
    // cancellation, human withdrawal, permission changes and engine exit.
    store.subscribe(() => {
      for (const [path, grant] of this.active) {
        try {
          grant.authorize();
        } catch {
          this.active.delete(path);
          this.release(grant);
        }
      }
    });
  }

  busy(id: string) {
    return [...this.active.values()].some((g) => g.id === id);
  }

  private release(copy: Copy) {
    const { folder, parent, name } = copy;
    try {
      if (!/^(bots|projects)\/[a-zA-Z0-9_-]{1,100}\/workspace$/.test(relative(this.root, folder)) ||
          !/^\.botmeld-input-[a-f0-9]{40}(\.[a-z0-9]{1,12})?$/.test(name) || directory(folder) !== parent)
        throw new Fault('attachment_changed', 409);
      withDirectory(folder, parent, (dir) => {
        const path = join(dir, name);
        const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (!s) return;
        if (!s.isFile() || identity(s) !== copy.identity || s.nlink !== 1n ||
            Number(s.uid) !== process.getuid!() || s.mode & 0o077n)
          throw new Fault('attachment_changed', 409);
        unlinkSync(path);
      });
      this.store.db.prepare('DELETE FROM attachment_copies WHERE name=?').run(name);
    } catch {
      // Retain the journal entry for administrative review. Never follow a
      // replacement link or fail a user command which has already committed.
      console.warn('BotMeld could not safely remove an attachment copy');
    }
  }

  permits(session: string, turn: string | undefined, path: string) {
    const g = this.active.get(path);
    if (!g || g.session !== session || g.turn !== turn) return false;
    try {
      g.authorize();
      if (directory(g.folder) !== g.parent) return false;
      const st = lstatSync(path, { bigint: true });
      return st.isFile() && st.nlink === 1n && stamp(st) === g.stamp;
    } catch {
      return false;
    }
  }

  open(fd: number, source: Source, folder: string, session: string, turn: string, authorize: () => void) {
    for (const [path, g] of this.active) {
      if (g.session !== session || g.turn !== turn || source.id !== g.id) continue;
      if (!this.permits(session, turn, path)) throw new Fault('attachment_changed', 409);
      return path;
    }
    const parent = directory(folder);
    checkSpace(folder, source.bytes);
    const name = '.botmeld-input-' + randomBytes(20).toString('hex') + extname(source.file);
    const path = join(folder, name);
    let copy: Copy | undefined;
    try {
      const stamp = withDirectory(folder, parent, (dir) =>
        copyBytes(fd, join(dir, name), source, (id) => {
          copy = { folder, parent, name, identity: id };
          this.store.db.prepare('INSERT INTO attachment_copies VALUES(?,?,?,?)').run(folder, parent, name, id);
        }));
      authorize();
      if (!copy || directory(folder) !== parent) throw new Fault('attachment_changed', 409);
      this.active.set(path, { ...copy, turn, session, id: source.id, stamp, authorize });
      return path;
    } catch (error) {
      if (copy) this.release(copy);
      throw error;
    }
  }
}
