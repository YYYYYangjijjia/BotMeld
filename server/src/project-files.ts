import { constants } from 'node:fs';
import { open, opendir, lstat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Fault } from './common.ts';
import { displayable, identity, trusted } from './repositories/paths.ts';

const maxBytes = 256 * 1024;
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const allowed = (name: string) =>
  !!name &&
  !name.startsWith('.') &&
  name !== 'node_modules' &&
  !/[\\/\x00-\x1f]/u.test(name) &&
  !/\.(pem|key|p12|pfx|kdbx)$/i.test(name);
type Child = { name: string; folder: boolean; bytes: number; updatedAt: number };
type Result = { items: Child[]; limited: boolean } | { text: string };

// Linux Server only. Resolve each child relative to an open directory,
// including the generated project path, so renaming an ancestor cannot
// redirect a preview outside the workspace. No caller-selected base path.
export async function projectFiles(
  root: string,
  projectId: string,
  path: string,
  externalId?: string,
): Promise<Result> {
  const parts = path ? path.split('/') : [];
  const visible = (name: string) => allowed(name) && (!externalId || displayable(name));
  if (
    path.length > 1300 ||
    parts.length > 18 ||
    (!externalId && parts[0] === 'reports') ||
    parts.some((n) => !visible(n))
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
    const walk = externalId ? parts : ['projects', projectId, 'workspace', ...parts];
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
        dir = child;
        continue;
      }
      if (!last || !info.isFile() || info.nlink !== 1) throw new Fault('project_file_unavailable', 404);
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
        !visible(row.name) ||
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
