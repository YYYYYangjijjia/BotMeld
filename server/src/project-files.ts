import type { DatabaseSync } from 'node:sqlite';
import { constants, type Stats } from 'node:fs';
import { open, opendir, lstat, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { digest, Fault } from './common.ts';
import { directory as pin, displayable, identity, roots, trusted } from './repositories/paths.ts';

const maxBytes = 256 * 1024;
const maxDownload = 32 * 1024 * 1024;
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
type Child = { name: string; folder: boolean; bytes: number; updatedAt: number; revision?: string };
export type ReadChunk = { offset: number; revision: string };
type Result =
  | { items: Child[]; limited: boolean }
  | { text: string }
  | (ReadChunk & { content: string; bytes: number });
const revision = (s: Stats) => digest([identity(s), s.size, s.mtimeMs, s.ctimeMs, s.nlink]);

// The browser remains manager-only. The agent broker separately checks grants
// against this same set of pinned roots on every call.
export function serverFolders(input: string, reserved: string[], writeRoots = '', db?: DatabaseSync) {
  // A null root suppresses a startup default even if its old disk is gone.
  // Never re-pin a managed path to an unrelated replacement on restart.
  function overrides(store: DatabaseSync) {
    store.exec(`CREATE TABLE IF NOT EXISTS directory_roots(
      name TEXT PRIMARY KEY, root TEXT, identity TEXT, writable INTEGER NOT NULL) STRICT`);
    return store.prepare('SELECT * FROM directory_roots ORDER BY name').all();
  }
  const saved = db ? overrides(db) : [];
  const hidden = new Set(saved.map((r) => r.name));

  const folders = new Map<string, { root: string; identity: string }>();
  for (const root of roots(input)) {
    const name = basename(root);
    if (
      !displayable(name) ||
      folders.has(name) ||
      root
        .split('/')
        .slice(1)
        .some((n) => !displayable(n)) ||
      reserved.some((p) => p === root || p.startsWith(root + '/') || root.startsWith(p + '/'))
    )
      throw new Fault('repository_configuration', 409);
    if (!hidden.has(name)) folders.set(name, { root, identity: pin(root) });
  }
  const writable = new Set(roots(writeRoots).filter((path) => !hidden.has(basename(path))));
  for (const path of writable)
    if (folders.get(basename(path))?.root !== path) throw new Fault('repository_configuration', 409);
  function restore(store: DatabaseSync) {
    for (const row of db === store ? saved : overrides(store)) {
      const name = String(row.name);
      const prior = folders.get(name);
      if (prior) writable.delete(prior.root);
      folders.delete(name);
      if (row.root === null) continue;
      const root = String(row.root);
      if (
        basename(root) !== name ||
        reserved.some((p) => p === root || p.startsWith(root + '/') || root.startsWith(p + '/'))
      )
        continue;
      folders.set(name, { root, identity: String(row.identity) });
      if (row.writable) writable.add(root);
    }
  }
  return {
    folders,
    writable,
    restore,
    get enabled() {
      return folders.size > 0;
    },
    async browse(path: string, chunk?: ReadChunk): Promise<Result> {
      if (!path && !chunk)
        return {
          items: Array.from(folders.keys(), (name) => ({ name, folder: true, bytes: 0, updatedAt: 0 })),
          limited: false,
        };
      const [name, ...parts] = path.split('/');
      const folder = folders.get(name!);
      if (!folder || parts.includes('')) throw new Fault('invalid_project_path', 400);
      const result = await projectFiles(folder.root, '', parts.join('/'), folder.identity, chunk);
      if (folders.get(name!) !== folder) throw new Fault('project_file_changed', 409);
      return result;
    },
  };
}

// Linux Server only. Resolve each child relative to an open directory,
// including the generated project path, so renaming an ancestor cannot
// redirect a preview outside the workspace. No caller-selected base path.
export async function projectFiles(
  root: string,
  projectId: string,
  path: string,
  externalId?: string,
  chunk?: ReadChunk,
  group: 'projects' | 'bots' = 'projects',
): Promise<Result> {
  const parts = path ? path.split('/') : [];
  if (
    path.length > 1300 ||
    parts.length > 18 ||
    (!externalId && parts[0] === 'reports') ||
    parts.some((n) => !displayable(n)) ||
    (chunk &&
      (!path ||
        !Number.isSafeInteger(chunk.offset) ||
        chunk.offset < 0 ||
        !/^[a-f0-9]{64}$/.test(chunk.revision)))
  )
    throw new Fault('invalid_project_path', 400);
  const handles: FileHandle[] = [];
  const entry = (dir: FileHandle, name = '') => join('/proc/self/fd', String(dir.fd), name);
  const owner = process.getuid!();
  try {
    let dir = await open(root, directory);
    handles.push(dir);
    if (externalId) {
      const stat = await dir.stat();
      if (!trusted(stat) || identity(stat) !== externalId) throw new Fault('repository_changed', 409);
    }
    const walk = externalId ? parts : [group, projectId, 'workspace', ...parts];
    for (const [i, name] of walk.entries()) {
      const last = i === walk.length - 1 && parts.length;
      const child = await open(
        entry(dir, name),
        last ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : directory,
      );
      handles.push(child);
      const info = await child.stat();
      if (externalId ? !trusted(info) : info.uid !== owner || info.mode & 0o022)
        throw new Fault('project_file_unavailable', 404);
      if (info.isDirectory()) {
        if (last && chunk) throw new Fault('project_file_changed', 409);
        dir = child;
        continue;
      }
      if (!last || !info.isFile() || info.nlink !== 1) throw new Fault('project_file_unavailable', 404);
      // Open and authorize each chunk independently. A rename or in-place edit
      // must invalidate the reader, including one racing this individual read.
      if (chunk) {
        if (info.size > maxDownload) throw new Fault('project_file_too_large', 409);
        if (revision(info) !== chunk.revision || chunk.offset >= Math.max(1, info.size))
          throw new Fault('project_file_changed', 409);
        const bytes = Buffer.alloc(Math.min(info.size - chunk.offset, maxBytes));
        const { bytesRead } = await child.read(bytes, 0, bytes.length, chunk.offset);
        if (bytesRead !== bytes.length || revision(await child.stat()) !== chunk.revision)
          throw new Fault('project_file_changed', 409);
        return { ...chunk, bytes: info.size, content: bytes.toString('base64') };
      }
      if (info.size > maxBytes) throw new Fault('preview_unsupported', 409);
      const bytes = Buffer.alloc(info.size);
      const read = await child.read(bytes, 0, bytes.length, 0);
      if (read.bytesRead !== info.size || bytes.includes(0)) throw new Fault('preview_unsupported', 409);
      try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch {
        throw new Fault('preview_unsupported', 409);
      }
    }
    const items: Child[] = [];
    const stream = await opendir(entry(dir));
    let scanned = 0,
      limited = false;
    for await (const row of stream) {
      if (++scanned > 1024 || items.length >= 200) {
        limited = true;
        break;
      }
      if (
        !displayable(row.name) ||
        (!externalId && !path && row.name === 'reports') ||
        (!row.isDirectory() && !row.isFile())
      )
        continue;
      const info = await lstat(entry(dir, row.name));
      if (
        (externalId ? !trusted(info) : info.uid !== owner || info.mode & 0o022) ||
        (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))
      )
        continue;
      items.push({
        name: row.name,
        folder: info.isDirectory(),
        bytes: info.size,
        updatedAt: Math.floor(info.mtimeMs),
        revision: info.isFile() ? revision(info) : undefined,
      });
    }
    items.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    return { items, limited };
  } catch (e) {
    if (e instanceof Fault) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (!externalId && code === 'ENOENT' && !path && !parts.length && handles.length <= 3)
      return { items: [], limited: false };
    throw new Fault('project_file_unavailable', 404);
  } finally {
    for (const fd of handles.reverse()) await fd.close();
  }
}
