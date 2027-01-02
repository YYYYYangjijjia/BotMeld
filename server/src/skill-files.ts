import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, opendirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { digest, Fault, inputText, record, type Dict } from './common.ts';
import { restricted } from './history.ts';
import { checkSpace } from './material-copies.ts';
import { directory, displayable, identity, readSmall, withDirectory } from './repositories/paths.ts';
import type { Store } from './store.ts';
import { fields } from './work/model.ts';

export type SkillFile = { path: string; text: string };
const invalid = () => new Fault('invalid_skill', 400);
const limit = () => new Fault('skill_package_too_large', 400);
const maxFiles = 64,
  maxTotal = 256 * 1024,
  maxFile = 96_000;
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function clean(value: unknown, max: number) {
  const text = inputText(value, max);
  if (
    restricted.test(text) ||
    /(?:password|api[-_ ]?key|token|secret|口令|密钥)["']\s*[:=：]\s*["']?\S/i.test(text) ||
    /(?:[a-z]{2,20}:\/\/[^\s/]+:[^\s/]+@|(?:AKIA|ASIA)[A-Z0-9]{16}|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(text)
  )
    throw new Fault('skill_sensitive', 400);
  return text;
}

// YAML is inert data. Reject alias expansion and never turn allowed-tools into grants.
export function parseEntry(source: string, folder?: string) {
  const found = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(clean(source, 48_000));
  const fail = () => new Fault('invalid_skill_frontmatter', 400);
  if (!found || found[1]!.length > 16_000) throw fail();
  let meta: unknown;
  try {
    meta = parse(found[1]!, { schema: 'failsafe', maxAliasCount: 0, logLevel: 'error' });
  } catch {
    throw fail();
  }
  if (!record(meta)) throw fail();
  const name = clean(meta.name, 64);
  if (!namePattern.test(name) || (folder && folder !== name)) throw fail();
  const description = clean(meta.description, 1024).replace(/\s+/g, ' ').trim();
  const body = clean(found[2], 32000);
  // Preserve the portable, descriptive fields even when renaming into bm-*.
  const extra: Dict = {};
  for (const key of ['license', 'compatibility']) {
    if (meta[key] !== undefined) extra[key] = clean(meta[key], key === 'license' ? 1024 : 500);
  }
  if (meta.metadata !== undefined) {
    if (!record(meta.metadata) || Object.values(meta.metadata).some((v) => typeof v !== 'string'))
      throw fail();
    extra.metadata = meta.metadata;
  }
  return { name, description, body, extra };
}

export function front(name: string, description: string, extra?: Dict) {
  const fields = Object.entries(extra ?? {})
    .map(([key, value]) => key + ': ' + JSON.stringify(value) + '\n')
    .join('');
  return (
    '---\nname: ' +
    JSON.stringify(name) +
    '\ndescription: ' +
    JSON.stringify(description) +
    '\n' +
    fields +
    '---\n'
  );
}

function partsOf(path: string, wrapped = false) {
  const parts = clean(path, wrapped ? 245 : 180).split('/');
  if (parts.length > (wrapped ? 9 : 8) || parts.some((p) => !displayable(p))) throw invalid();
  return parts;
}

function entries(value: unknown) {
  if (!Array.isArray(value)) throw invalid();
  if (value.length > maxFiles + 1) throw limit();
  const files = new Map<string, string>();
  for (const file of value) {
    fields(file, ['path', 'text']);
    const path = clean(file.path, 180);
    if (files.has(path)) throw invalid();
    if (typeof file.text !== 'string' || Buffer.byteLength(file.text) > maxFile) throw limit();
    files.set(path, file.text.trim() ? clean(file.text, maxFile) : file.text);
  }
  return files;
}

// Validate the complete resulting tree even when the caller only edits one file.
export function attachments(input: Dict, old: SkillFile[] = []) {
  const files = entries(input.files ?? old);
  if (input.removeFiles !== undefined) {
    if (!Array.isArray(input.removeFiles) || input.removeFiles.length > maxFiles) throw invalid();
    for (const path of input.removeFiles) if (!files.delete(clean(path, 180))) throw invalid();
  }
  if (input.upsertFiles !== undefined)
    for (const [path, text] of entries(input.upsertFiles)) files.set(path, text);
  if (files.size > maxFiles) throw limit();
  const seen = new Set<string>();
  let size = 0;
  const dirs = ['references', 'assets', 'scripts'];
  return Array.from(files, ([path, text]) => {
    const parts = partsOf(path);
    if (parts[0] === 'subskills') {
      const child = parts[1];
      if (!child || child.length > 64 || !namePattern.test(child)) throw invalid();
      if (parts.length === 3 && parts[2] === 'SKILL.md') parseEntry(text, child);
      else if (
        parts.length < 4 ||
        !dirs.includes(parts[2]!) ||
        !files.has('subskills/' + child + '/SKILL.md')
      )
        throw invalid();
    } else if (
      !/^(?:(?:LICENSE|README)(?:\.md|\.txt)?|requirements\.txt|package\.json|agents\/openai\.yaml)$/.test(
        path,
      ) &&
      (parts.length < 2 || !dirs.includes(parts[0]!))
    )
      throw invalid();
    const key = path.toLowerCase();
    if (seen.has(key) || [...seen].some((p) => p.startsWith(key + '/') || key.startsWith(p + '/')))
      throw invalid();
    seen.add(key);
    if ((size += Buffer.byteLength(text)) > maxTotal) throw limit();
    return { path, text };
  });
}

// Resolve each level relative to a pinned, open parent. Never follow a link introduced during a walk.
export function descend<T>(
  fd: string,
  parts: string[],
  fn: (path: string) => T,
  create = false,
): T | undefined {
  if (!parts.length) return fn(fd);
  const child = join(fd, parts[0]!);
  if (create && !lstatSync(child, { throwIfNoEntry: false })) mkdirSync(child, { mode: 0o700 });
  const stat = lstatSync(child, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return;
  return withDirectory(child, identity(stat), (next) => descend(next, parts.slice(1), fn, create));
}

function directoryFiles(workspace: string, path: string) {
  const files: SkillFile[] = [];
  let count = 0,
    bytes = 0;
  function walk(dir: string, prefix: string) {
    const handle = opendirSync(dir);
    try {
      for (let entry; (entry = handle.readSync()); ) {
        const name = entry.name;
        if (++count > maxFiles * 8 + 1) throw limit();
        const full = prefix + name;
        partsOf(full);
        if (entry.isDirectory()) {
          if (
            !descend(dir, [name], (child) => {
              walk(child, full + '/');
              return true;
            })
          )
            throw invalid();
        } else {
          if (files.length > maxFiles || !entry.isFile()) throw invalid();
          const raw = readSmall(join(dir, name), maxFile);
          if (!raw || (bytes += raw.length) > maxTotal + maxFile) throw limit();
          let text;
          try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
          } catch {
            throw new Fault('skill_not_utf8', 400);
          }
          files.push({ path: full, text });
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  withDirectory(workspace, directory(workspace), (dir) => {
    if (
      !descend(dir, partsOf(path), (child) => {
        walk(child, '');
        return true;
      })
    )
      throw invalid();
  });
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

// Fields mode (body without header), or one complete standard package.
export function packageInput(input: Dict, workspace: () => string): Dict {
  if (input.files === undefined && input.directory === undefined) return input;
  const { directory: path, ...other } = input;
  if (path !== undefined && input.files !== undefined) throw invalid();
  const files = entries(path === undefined ? input.files : directoryFiles(workspace(), clean(path, 180)));
  const root = files.get('SKILL.md');
  if (root === undefined) {
    if (path !== undefined) throw new Fault('invalid_skill_frontmatter', 400);
    return input;
  }
  if (input.body !== undefined) throw invalid();
  files.delete('SKILL.md');
  const main = parseEntry(root, typeof path === 'string' ? path.split('/').at(-1) : undefined);
  return { ...main, ...other, files: Array.from(files, ([path, text]) => ({ path, text })) };
}

export function writeTree(dir: string, files: SkillFile[], temporary = false) {
  for (const { path, text } of files) {
    const parts = partsOf(path, true);
    const name = parts.pop()!;
    if (
      !descend(
        dir,
        parts,
        (fd) => {
          writeFileSync(join(fd, name), text, {
            flag: 'wx',
            mode: temporary ? 0o400 : 0o600,
            flush: !temporary,
          });
          return true;
        },
        true,
      )
    )
      throw invalid();
  }
}

// A work copy has a random path, never a native auto-discovery folder. One
// immutable version per turn. Recheck access on every use and revoke on exit.
// Keep only the recovery manifest, not another copy of the content, in SQLite.
type Copy = { folder: string; pin: string; name: string; identity: string; hashes: Record<string, string> };
function verified(dir: string, path: string, hash: string) {
  const parts = partsOf(path, true);
  const name = parts.pop()!;
  return descend(dir, parts, (fd) => {
    const bytes = readSmall(join(fd, name), 160000);
    if (!bytes || digest(bytes.toString('utf8')) !== hash) return;
    return true;
  });
}
export class SkillCopies {
  private readonly store: Store;
  private readonly active = new Map<
    string,
    { copy: Copy; session: string; turn: string; live: () => boolean }
  >();
  constructor(store: Store) {
    this.store = store;
    store.db.exec('CREATE TABLE IF NOT EXISTS skill_copies(name TEXT PRIMARY KEY, data TEXT) STRICT');
    for (const { data } of store.db.prepare('SELECT data FROM skill_copies').all())
      this.release(JSON.parse(String(data)));
    store.subscribe(() => {
      for (const [key, entry] of this.active) {
        if (entry.live()) continue;
        this.active.delete(key);
        this.release(entry.copy);
      }
    });
  }
  private release(copy: Copy) {
    try {
      const { folder, pin, name, hashes } = copy;
      if (!/^\.botmeld-skill-[a-f0-9]{32}$/.test(name) || directory(folder) !== pin) throw invalid();
      withDirectory(folder, pin, (base) => {
        const path = join(base, name);
        if (!lstatSync(path, { throwIfNoEntry: false })) return;
        withDirectory(path, copy.identity, (dir) => {
          const dirs = new Set<string>();
          for (const [path, hash] of Object.entries(hashes)) {
            const parts = partsOf(path, true),
              name = parts.pop()!;
            while (parts.length) {
              dirs.add(parts.join('/'));
              parts.pop();
            }
            descend(dir, partsOf(path, true).slice(0, -1), (fd) => {
              if (!lstatSync(join(fd, name), { throwIfNoEntry: false })) return;
              if (!verified(fd, name, hash)) throw invalid();
              unlinkSync(join(fd, name));
            });
          }
          for (const path of [...dirs].sort((a, b) => b.length - a.length)) {
            const parts = partsOf(path, true),
              name = parts.pop()!;
            descend(dir, parts, (fd) => {
              if (lstatSync(join(fd, name), { throwIfNoEntry: false })) rmdirSync(join(fd, name));
            });
          }
        });
        rmdirSync(path);
      });
      this.store.db.prepare('DELETE FROM skill_copies WHERE name=?').run(name);
    } catch {
      // Never remove engine-created output, a changed directory or a link.
      console.warn('BotMeld retained a changed Skill work copy for review');
    }
  }
  permits(session: string, turn: string | undefined, path: string) {
    for (const entry of this.active.values()) {
      const c = entry.copy;
      const root = join(c.folder, c.name);
      if (entry.session !== session || entry.turn !== turn || !path.startsWith(root + '/')) continue;
      const relative = path.slice(root.length + 1);
      if (!Object.hasOwn(c.hashes, relative) || !entry.live()) return false;
      try {
        return (
          directory(c.folder) === c.pin &&
          withDirectory(root, c.identity, (dir) => !!verified(dir, relative, c.hashes[relative]!))
        );
      } catch {
        return false;
      }
    }
    return false;
  }
  open(
    folder: string,
    session: string,
    turn: string,
    id: string,
    version: number,
    name: string,
    files: SkillFile[],
    live: () => boolean,
  ) {
    const key = digest([folder, session, turn, id, version]);
    const active = this.active.get(key);
    if (active) {
      const previous = active.copy;
      const root = join(folder, previous.name);
      if (
        !active.live() ||
        directory(folder) !== previous.pin ||
        !withDirectory(root, previous.identity, (dir) =>
          Object.entries(previous.hashes).every(([path, hash]) => verified(dir, path, hash)),
        )
      )
        throw new Fault('skill_unavailable', 409);
      return join(root, name);
    }
    checkSpace(
      folder,
      files.reduce((n, f) => n + Buffer.byteLength(f.text), 0),
    );
    const pin = directory(folder),
      nonce = '.botmeld-skill-' + randomBytes(16).toString('hex');
    const tree = files.map((f) => ({ path: name + '/' + f.path, text: f.text }));
    let copy: Copy | undefined;
    try {
      withDirectory(folder, pin, (base) => {
        const root = join(base, nonce);
        mkdirSync(root, { mode: 0o700 });
        const stamp = identity(lstatSync(root));
        copy = {
          folder,
          pin,
          name: nonce,
          identity: stamp,
          hashes: Object.fromEntries(tree.map((f) => [f.path, digest(f.text)])),
        };
        this.store.db.prepare('INSERT INTO skill_copies VALUES(?,?)').run(nonce, JSON.stringify(copy));
        withDirectory(root, stamp, (dir) => writeTree(dir, tree, true));
      });
      if (!copy || !live()) throw new Fault('stale_turn', 409);
      this.active.set(key, { copy, session, turn, live });
      return join(folder, nonce, name);
    } catch (e) {
      if (copy) this.release(copy);
      throw e;
    }
  }
}
