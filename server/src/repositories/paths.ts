import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, normalize, resolve, sep } from 'node:path';
import { Fault } from '../common.ts';

export const unsafe = () => new Fault('repository_unavailable', 409);
export const changed = () => new Fault('repository_changed', 409);
export const identity = (s: Stats) => s.dev + ':' + s.ino;
export const trusted = (s: Stats) =>
  s.uid === process.getuid!() && !(s.mode & 0o002) && (!(s.mode & 0o020) || s.gid === process.getgid!());

// Reject symlinks even when they happen to point back inside an approved root.
// Operator settings never make the server's private storage a project.
export function directory(path: string) {
  const item = lstatSync(path, { throwIfNoEntry: false });
  if (!item?.isDirectory() || !trusted(item) || realpathSync(path) !== path) throw unsafe();
  return identity(item);
}
export const within = (file: string, base: string) => file === base || file.startsWith(base + sep);
// File roots may include HOME. Protected subtrees are excluded even when
// they are not hidden, for example operator-managed service backups.
export function reserved(state: string[]) {
  const hidden = (process.env.BOTMELD_FILE_EXCLUDES ?? '').split(delimiter).filter(Boolean);
  if (hidden.some((path) => !isAbsolute(path) || resolve(path) === '/'))
    throw new Fault('repository_configuration', 409);
  return [resolve(import.meta.dirname, '../..'), ...state, ...hidden.map((p) => resolve(p))];
}

export function homeDirectory(path: string) {
  return (
    path === homedir() && path !== '/' && path !== '/root' && path.split('/').slice(1).every(displayable)
  );
}
export function roots(input = process.env.BOTMELD_PROJECT_ROOTS ?? '') {
  const values = new Set(input.split(delimiter).filter(Boolean));
  return [...values].map((value) => {
    const root = resolve(value);
    if (
      !isAbsolute(value) ||
      normalize(value).replace(/\/$/, '') !== root ||
      value.split(sep).includes('..') ||
      root === '/' ||
      within(homedir(), root) ||
      root.split(sep).some((name) => name.startsWith('.')) ||
      /^\/(proc|sys|dev|etc|boot|run|root)(\/|$)/.test(root)
    )
      throw new Fault('repository_configuration', 409);
    return root;
  });
}

export function validate(path: string, state: string[], approved = roots(), personal = false) {
  if (reserved(state).some((base) => within(path, base) || within(base, path))) throw unsafe();
  const root = approved.find((base) => path !== base && within(path, base));
  if (!root && !personal) throw unsafe();
  let current = path;
  while (current !== root) {
    if (!displayable(basename(current))) throw unsafe();
    if (!root) break;
    current = dirname(current);
    directory(current);
  }
  return directory(path);
}
export function displayable(name: string) {
  return (
    !!name &&
    !name.startsWith('.') &&
    !/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) &&
    !/^(?:node_modules|auth|tokens?|credentials?|secrets?|private[-_]keys?|ssh|gnupg|keyrings?|keystores?|passwords?|api[-_]keys?|access[-_]tokens?|refresh[-_]tokens?|oauth[-_]tokens?|service[-_]accounts?|id_(?:rsa|ed25519|ecdsa|dsa))(?:[.-]|$)/i.test(
      name,
    ) &&
    !/\.(?:key|pem|p8|p12|pfx|kdbx?|jks|ppk|keystore|gpg|asc|private|env|sqlite3?|db|bak)$/i.test(name)
  );
}

export function withDirectory<T>(path: string, expected: string, action: (path: string) => T): T {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
  try {
    const stat = fstatSync(fd);
    if (identity(stat) !== expected || !trusted(stat)) throw changed();
    return action('/proc/self/fd/' + fd);
  } finally {
    closeSync(fd);
  }
}

// Metadata/rules are read only at fixed names. Never follow a symlink, wait
// on a FIFO, copy a hard-linked secret, or trust an unbounded file size.
export function readSmall(path: string, limit = 256 * 1024): Buffer | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || !trusted(info) || info.nlink !== 1 || info.size > limit) throw unsafe();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (identity(stat) !== identity(info) || stat.size !== info.size || stat.nlink !== 1) throw changed();
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw changed();
    return bytes;
  } finally {
    closeSync(fd);
  }
}
