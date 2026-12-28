// Human-only Linux file management. Never expose this through directory_files,
// project links or the directory grant catalog. Paths travel in a POST body.
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readlinkSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { digest, Fault, type Dict } from './common.ts';
import { administrator, type Peer } from './devices.ts';
import { fileRevision, readFileChunk } from './project-files.ts';
import { identity } from './repositories/paths.ts';
import { fields, oneOf } from './work/model.ts';

export function pairedOwner(peer: Peer) {
  return peer.manage && !!peer.owner && peer.id !== administrator.id;
}

const invalid = () => new Fault('invalid_project_path', 400);
const changed = () => new Fault('project_file_changed', 409);
const denied = () => new Fault('directory_denied', 403);
const limit = 128 * 1024;
const validName = (name: unknown): name is string =>
  typeof name === 'string' &&
  !!name &&
  name !== '.' &&
  name !== '..' &&
  name.isWellFormed() &&
  Buffer.byteLength(name) <= 255 &&
  !/[/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name);

function absolute(path: unknown) {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    Buffer.byteLength(path) >= 4096 ||
    (path !== '/' && !path.slice(1).split('/').every(validName))
  )
    throw invalid();
  return path;
}

// Linux O_PATH pins a target without opening a device, reading a FIFO or
// requiring read access on a search-only ancestor. Node does not export it.
const O_PATH = 0o10000000;
const virtual = (path: string) => /^\/(?:dev|sys|proc)(?:\/|$)/u.test(path);
async function pin(path: string) {
  const handle = await open(path, O_PATH);
  try {
    const fd = '/proc/self/fd/' + handle.fd;
    const real = readlinkSync(fd);
    const stat = await handle.stat();
    if (virtual(real) || !real.startsWith('/') || (!stat.isDirectory() && !stat.isFile())) throw denied();
    return { fd, stat, handle };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function list(dir: string, hidden: boolean, start: number, root: boolean) {
  const entries = await opendir(dir);
  const items: {
    name: string;
    folder: boolean;
    bytes: number;
    updatedAt: number;
    revision: string;
    link: boolean;
  }[] = [];
  const page = (next?: number) => ({
    items: items.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)),
    limited: next !== undefined,
    next,
  });
  let index = 0;
  for await (const row of entries) {
    if (index++ < start) continue;
    if (items.length === 200 || index - start > 1024) return page(index - 1);
    if (!validName(row.name) || (!hidden && row.name.startsWith('.'))) continue;
    if (root && virtual('/' + row.name)) continue;
    const path = join(dir, row.name);
    try {
      const entry = await lstat(path);
      const link = entry.isSymbolicLink();
      const target = link ? await pin(path) : undefined;
      const stat = target?.stat ?? entry;
      if (target) await target.handle.close();
      if (!stat.isDirectory() && !stat.isFile()) continue;
      items.push({
        name: row.name,
        folder: stat.isDirectory(),
        bytes: stat.size,
        updatedAt: Math.floor(stat.mtimeMs),
        revision: fileRevision(stat),
        link,
      });
    } catch (e) {
      if (
        e instanceof Fault ||
        ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')
      )
        continue;
      throw e;
    }
  }
  return page();
}

async function chunk(fd: string, revision: unknown, offset: unknown) {
  if (typeof revision !== 'string' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    throw invalid();
  const file = await open(fd, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    return await readFileChunk(file, await file.stat(), { revision, offset });
  } finally {
    await file.close();
  }
}

function writeBytes(fd: number, bytes: Buffer) {
  let n = 0;
  while (n < bytes.length) {
    const count = writeSync(fd, bytes, n, bytes.length - n, n);
    if (!count) throw new Fault('project_file_unavailable', 409);
    n += count;
  }
  ftruncateSync(fd, bytes.length);
  fsyncSync(fd);
}

// Editing the open file preserves ownership, ACLs and hard links. In
// particular, a writable parent must not allow replacement of a read-only file.
function edit(path: string, revision: string, content: Buffer) {
  // Pin before requesting write access. A concurrently substituted FIFO,
  // symlink or device must never be opened for I/O.
  const pin = openSync(path, O_PATH | constants.O_NOFOLLOW);
  let fd: number;
  try {
    const target = fstatSync(pin);
    if (!target.isFile() || fileRevision(target) !== revision) throw changed();
    fd = openSync('/proc/self/fd/' + pin, constants.O_RDWR | constants.O_NONBLOCK);
  } finally {
    closeSync(pin);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || fileRevision(info) !== revision) throw changed();
    if (info.size > limit) throw new Fault('preview_unsupported', 409);
    const before = Buffer.alloc(info.size);
    if (readSync(fd, before, 0, before.length, 0) !== before.length || fileRevision(fstatSync(fd)) !== revision)
      throw changed();
    if (before.includes(0) || !Buffer.from(before.toString()).equals(before))
      throw new Fault('preview_unsupported', 409);
    try {
      writeBytes(fd, content);
    } catch (error) {
      writeBytes(fd, before);
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

function change(parent: string, name: string, data: Dict) {
  const action = oneOf(data.action, ['mkdir', 'create', 'edit', 'rename', 'remove'] as const);
  const path = join(parent, name);
  if (action === 'mkdir' || action === 'create') {
    if (data.revision !== undefined) throw changed();
    if (action === 'mkdir') return mkdirSync(path, { mode: 0o700 });
  } else {
    const info = lstatSync(path);
    if ((!info.isDirectory() && !info.isFile()) || fileRevision(info) !== data.revision) throw changed();
    if (action === 'remove') {
      if (data.confirmed !== true) throw denied();
      return info.isDirectory() ? rmdirSync(path) : unlinkSync(path);
    }
    if (!info.isFile()) throw invalid();
    if (action === 'rename') {
      if (!validName(data.name)) throw invalid();
      const target = join(parent, data.name);
      linkSync(path, target);
      try {
        unlinkSync(path);
      } catch (error) {
        if (identity(lstatSync(target)) === identity(info)) unlinkSync(target);
        throw error;
      }
      return;
    }
  }
  if (
    typeof data.content !== 'string' ||
    data.content.includes('\0') ||
    !data.content.isWellFormed() ||
    Buffer.byteLength(data.content) > limit
  )
    throw new Fault('invalid_text', 400);
  const bytes = Buffer.from(data.content);
  if (action === 'edit') return edit(path, String(data.revision), bytes);
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeBytes(fd, bytes);
  } catch (error) {
    if (identity(lstatSync(path)) === identity(fstatSync(fd))) unlinkSync(path);
    throw error;
  } finally {
    closeSync(fd);
  }
}

export async function hostFiles(data: Dict, recheck: () => Peer) {
  const authorize = () => {
    if (!pairedOwner(recheck())) throw new Fault('device_owner_required', 403);
  };
  authorize();
  fields(data, [
    'server',
    'action',
    'path',
    'hidden',
    'start',
    'offset',
    'revision',
    'parent',
    'content',
    'name',
    'confirmed',
  ]);
  const path = absolute(data.path);
  if (virtual(path)) throw denied();
  const browse = data.action === 'list';
  const read = data.action === 'read';
  if (path === '/' && !browse) throw invalid();
  try {
    const { fd, stat, handle } = await pin(browse || read ? path : dirname(path));
    try {
      if (read) {
        if (!stat.isFile()) throw invalid();
        const page = await chunk(fd, data.revision, data.offset);
        authorize();
        return page;
      }
      if (!stat.isDirectory()) throw invalid();
      const parent = digest([identity(stat), stat.birthtimeMs]);
      if (browse) {
        const start = data.start ?? 0;
        if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) throw invalid();
        const page = await list(fd, data.hidden === true, start, path === '/');
        authorize();
        return { ...page, parent };
      }
      if (parent !== data.parent) throw changed();
      authorize();
      change(fd, basename(path), data);
      return { ok: true };
    } finally {
      await handle.close();
    }
  } catch (e) {
    if (e instanceof Fault) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw denied();
    if (code === 'EEXIST') throw changed();
    if (code === 'ENOTEMPTY') throw new Fault('folder_not_empty', 409);
    throw new Fault('project_file_unavailable', 404);
  }
}
