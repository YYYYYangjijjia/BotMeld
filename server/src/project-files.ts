import type { DatabaseSync } from 'node:sqlite';
import { constants, type Stats } from 'node:fs';
import { open, opendir, lstat, type FileHandle } from 'node:fs/promises';
import { thumbnail } from './thumbnail.ts';
import { basename, join } from 'node:path';
import { digest, Fault } from './common.ts';
import {
  directory as pin,
  displayable,
  homeDirectory,
  identity,
  reserved as protectedLocations,
  roots,
  trusted,
  within,
} from './repositories/paths.ts';

const maxBytes = 256 * 1024;
const maxDownload = 32 * 1024 * 1024;
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
type Child = { name: string; folder: boolean; bytes: number; updatedAt: number; revision?: string };
export type FileDetail = { item: Child; thumbnail?: string; resolvedPath?: string };
export type ReadChunk = { offset: number; revision: string };
type Result =
  | { items: Child[]; limited: boolean }
  | { text: string }
  | (ReadChunk & { content: string; bytes: number });
export const fileRevision = (s: Stats) => digest([identity(s), s.size, s.mtimeMs, s.ctimeMs, s.nlink]);

export async function readFileChunk(child: FileHandle, info: Stats, chunk: ReadChunk) {
  if (info.size > maxDownload) throw new Fault('project_file_too_large', 409);
  if (fileRevision(info) !== chunk.revision || chunk.offset >= Math.max(1, info.size))
    throw new Fault('project_file_changed', 409);
  const bytes = Buffer.alloc(Math.min(info.size - chunk.offset, maxBytes));
  const { bytesRead } = await child.read(bytes, 0, bytes.length, chunk.offset);
  if (bytesRead !== bytes.length || fileRevision(await child.stat()) !== chunk.revision)
    throw new Fault('project_file_changed', 409);
  return { ...chunk, bytes: info.size, content: bytes.toString('base64') };
}

// A device can opt into ordinary dotfiles without changing project, Bot or
// Worker grants. Strip only a single leading dot, never traversal segments.
export function deviceNameAllowed(name: string, hidden: boolean) {
  if (displayable(name)) return true;
  if (!hidden || !name.startsWith('.') || !displayable(name.slice(1))) return false;
  return /^\.(?:gitignore|gitattributes|gitkeep|editorconfig|dockerignore|prettierignore|ignore|npmignore|eslintignore|notes|docs|assets|images|work|archive|drafts)$/i.test(name);
}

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
  const protectedPaths = protectedLocations(reserved);
  const denied = (path: string) => protectedPaths.some((base) => within(path, base));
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
  // An explicit client-side write ceiling on a child survives a later HOME grant.
  const readOnly = new Set<string>();
  function restore(store: DatabaseSync) {
    const originalHome = store.prepare("SELECT value FROM meta WHERE key='dir:home'").get()?.value;
    for (const row of db === store ? saved : overrides(store)) {
      const name = String(row.name);
      const prior = folders.get(name);
      if (prior) {
        writable.delete(prior.root);
        readOnly.delete(prior.root);
      }
      folders.delete(name);
      if (row.root === null) continue;
      const root = String(row.root);
      if (
        basename(root) !== name ||
        denied(root) ||
        (originalHome === root
          ? !homeDirectory(root)
          : homeDirectory(root) || reserved.some((p) => within(p, root)))
      )
        continue;
      folders.set(name, { root, identity: String(row.identity) });
      if (row.writable) writable.add(root);
      else readOnly.add(root);
    }
  }
  return {
    folders,
    writable,
    readOnly,
    denied,
    restore,
    ownerOnly(path: string) {
      const folder = folders.get(path.split('/')[0]!);
      return !!folder && homeDirectory(folder.root);
    },
    get enabled() {
      return folders.size > 0;
    },
    async browse(path: string, chunk?: ReadChunk, owner = true, hidden = false): Promise<Result> {
      if (!path && !chunk)
        return {
          items: [...folders.keys()]
            .filter((name) => (owner || !this.ownerOnly(name)) && !denied(folders.get(name)!.root))
            .map((name) => ({ name, folder: true, bytes: 0, updatedAt: 0 })),
          limited: false,
        };
      const [name, ...parts] = path.split('/');
      const folder = folders.get(name!);
      if (
        !folder ||
        parts.includes('') ||
        (!owner && this.ownerOnly(path)) ||
        denied(join(folder.root, ...parts))
      )
        throw new Fault('invalid_project_path', 400);
      // A nested mount keeps its own identity even through the HOME picker.
      const pins = new Map([...folders.values()].map((entry) => [entry.root, entry.identity]));
      const result = await projectFiles(
        folder.root,
        '',
        parts.join('/'),
        folder.identity,
        chunk,
        'projects',
        pins,
        undefined, hidden,
      );
      if ('items' in result)
        result.items = result.items.filter((item) => !denied(join(folder.root, ...parts, item.name)));
      if (folders.get(name!) !== folder) throw new Fault('project_file_changed', 409);
      return result;
    },
  };
}

// A report-relative link may omit one leading folder. Require an exact,
// unique directory suffix, never search by basename or follow a symlink.
async function missingPrefix(root: FileHandle, first: string, managed: boolean) {
  const base = join('/proc/self/fd', String(root.fd));
  const before = await root.stat();
  const entries = await opendir(base);
  let seen = 0, folders = 0, prefix: string | undefined;
  for await (const entry of entries) {
    if (++seen > 256) return;
    if (!entry.isDirectory() || !displayable(entry.name) || (managed && entry.name === 'reports') ||
        /^dir_[0-9a-f]{18}$/.test(entry.name)) continue;
    if (++folders > 32) return;
    const parent = await open(join(base, entry.name), directory);
    try {
      if (!trusted(await parent.stat())) continue;
      const child = await lstat(join('/proc/self/fd', String(parent.fd), first)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!child?.isDirectory() || !trusted(child)) continue;
      if (prefix) throw new Fault('project_link_ambiguous', 409);
      prefix = entry.name;
    } finally {
      await parent.close();
    }
  }
  if ((await root.stat()).ctimeMs !== before.ctimeMs) throw new Fault('project_file_changed', 409);
  return prefix;
}

// Linux Server only. Resolve each child relative to an open directory,
// including the generated project path, so renaming an ancestor cannot
// redirect a preview outside the workspace. No caller-selected base path.
export function projectFiles(
  root: string, projectId: string, path: string, externalId?: string, chunk?: ReadChunk,
  group?: 'projects' | 'bots', pins?: ReadonlyMap<string, string>, detail?: undefined, hidden?: boolean,
): Promise<Result>;
export function projectFiles(
  root: string, projectId: string, path: string, externalId: string | undefined, chunk: undefined,
  group: 'projects' | 'bots', pins: ReadonlyMap<string, string> | undefined, detail: 'file' | 'thumbnail' | 'entry', recovery?: 'missing-prefix',
): Promise<FileDetail>;
export async function projectFiles(
  root: string,
  projectId: string,
  path: string,
  externalId?: string,
  chunk?: ReadChunk,
  group: 'projects' | 'bots' = 'projects',
  pins?: ReadonlyMap<string, string>,
  detail?: 'file' | 'thumbnail' | 'entry',
  option: boolean | 'missing-prefix' = false,
): Promise<Result | FileDetail> {
  const hidden = !detail && option === true;
  const recover = detail && detail !== 'entry' && option === 'missing-prefix';
  const parts = path ? path.split('/') : [];
  if (
    (detail && !path) || path.length > 1300 ||
    parts.length > 18 ||
    (!externalId && parts[0] === 'reports') ||
    parts.some((n) => !deviceNameAllowed(n, hidden)) ||
    (chunk &&
      (!path ||
        !Number.isSafeInteger(chunk.offset) ||
        chunk.offset < 0 ||
        !/^[a-f0-9]{64}$/.test(chunk.revision)))
  )
    throw new Fault('invalid_project_path', 400);
  const handles: FileHandle[] = [];
  const entry = (dir: FileHandle, name = '') => join('/proc/self/fd', String(dir.fd), name);
  // Keep the service-created workspace envelope private. Inside it, files made
  // by native shells with umask 002 follow the same rule as linked projects.
  const readable = (info: Stats, depth: number) =>
    externalId || depth >= 3 ? trusted(info) : info.uid === process.getuid!() && !(info.mode & 0o022);
  try {
    let dir = await open(root, directory);
    handles.push(dir);
    if (externalId) {
      const stat = await dir.stat();
      if (!trusted(stat) || identity(stat) !== externalId) throw new Fault('repository_changed', 409);
    }
    const walk = externalId ? parts : [group, projectId, 'workspace', ...parts];
    let resolvedPath: string | undefined;
    for (const [i, name] of walk.entries()) {
      const last = i === walk.length - 1 && parts.length;
      const flags = last ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : directory;
      let child: FileHandle;
      try {
        child = await open(entry(dir, name), flags);
      } catch (error) {
        if (!recover || (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
            i !== walk.length - parts.length || parts.length < 2 || parts.length >= 18) throw error;
        const prefix = await missingPrefix(dir, name, !externalId);
        if (!prefix || prefix.length + 1 + path.length > 1300) throw error;
        const parent = await open(entry(dir, prefix), directory);
        handles.push(parent);
        if (!trusted(await parent.stat())) throw error;
        child = await open(entry(parent, name), flags);
        resolvedPath = prefix + '/' + path;
      }
      handles.push(child);
      const info = await child.stat();
      const expected = pins?.get(join(root, ...walk.slice(0, i + 1)));
      if (expected && (!info.isDirectory() || identity(info) !== expected))
        throw new Fault('repository_changed', 409);
      if (!readable(info, i))
        throw new Fault('project_file_unavailable', 404);
      if (info.isDirectory()) {
        if (last && detail === 'entry') return {item:{name, folder:true, bytes:0, updatedAt:Math.floor(info.mtimeMs), revision:fileRevision(info)}};
        if (last && detail) throw new Fault('project_file_unavailable', 404);
        if (last && chunk) throw new Fault('project_file_changed', 409);
        dir = child;
        continue;
      }
      if (!last || !info.isFile() || info.nlink !== 1) throw new Fault('project_file_unavailable', 404);
      if (detail) {
        const item = { name, folder: false, bytes: info.size, updatedAt: Math.floor(info.mtimeMs), revision: fileRevision(info) };
        const thumb = detail === 'thumbnail' ? await thumbnail(child, name, info.size) : undefined;
        if (fileRevision(await child.stat()) !== item.revision) throw new Fault('project_file_changed', 409);
        return { item, thumbnail: thumb, resolvedPath };
      }
      // Open and authorize each chunk independently. A rename or in-place edit
      // must invalidate the reader, including one racing this individual read.
      if (chunk) return await readFileChunk(child, info, chunk);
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
        !deviceNameAllowed(row.name, hidden) ||
        (!externalId && !path && row.name === 'reports') ||
        (!row.isDirectory() && !row.isFile())
      )
        continue;
      const info = await lstat(entry(dir, row.name));
      const expected = pins?.get(join(root, ...walk, row.name));
      if (expected && (!info.isDirectory() || identity(info) !== expected)) continue;
      if (
        !readable(info, walk.length) ||
        (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))
      )
        continue;
      items.push({
        name: row.name,
        folder: info.isDirectory(),
        bytes: info.size,
        updatedAt: Math.floor(info.mtimeMs),
        revision: info.isFile() || pins ? fileRevision(info) : undefined,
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
