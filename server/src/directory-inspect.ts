// Local Linux metadata only. The caller owns authorization. Keep every walk
// relative to an open parent, never follow a link, and never read file contents.
import { constants, type Stats } from 'node:fs';
import { open, opendir, lstat, readFile, readlink, statfs, type FileHandle } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Fault, type Dict } from './common.ts';
import { displayable, identity, trusted } from './repositories/paths.ts';
import { fields, oneOf } from './work/model.ts';

const integer = (minimum: number, maximum: number, description: string) => ({
  type: 'integer',
  minimum,
  maximum,
  description,
});
const list = (description: string) => ({
  type: 'array',
  maxItems: 32,
  items: { type: 'string' },
  description,
});
const options = {
  depth: integer(
    0,
    18,
    'Return directories down to this depth, default all. Totals still include deeper files.',
  ),
  scanDepth: integer(1, 18, 'Optional traversal cutoff. Direct files are at depth 1.'),
  top: integer(1, 50, 'Top N per ranking, default 20.'),
  sortBy: { type: 'string', enum: ['allocated', 'logical'], description: 'Default allocated bytes.' },
  minBytes: integer(0, Number.MAX_SAFE_INTEGER, 'Inclusive logical size.'),
  maxBytes: integer(0, Number.MAX_SAFE_INTEGER, 'Inclusive logical size.'),
  modifiedAfter: integer(0, Number.MAX_SAFE_INTEGER, 'Inclusive Unix milliseconds.'),
  modifiedBefore: integer(0, Number.MAX_SAFE_INTEGER, 'Exclusive Unix milliseconds.'),
  extensions: list('File suffixes, case insensitive, e.g. ["pdf","png"]. Use "-" for no extension.'),
  exclude: list('Exact names at any level or exact slash-separated relative paths. No globs.'),
  maxEntries: integer(1, 500000, 'Traversal limit, default 100000.'),
  timeoutMs: integer(100, 60000, 'Time budget, default 20000 ms.'),
};
export const inspectSchema = {
  action: {
    type: 'string',
    enum: ['stat', 'disk', 'usage'],
    description: 'stat one entry, disk for a folder, usage for recursive totals and largest files/folders.',
  },
  ...options,
};
const invalid = () => new Fault('invalid_arguments', 400);
const unavailable = () => new Fault('project_file_unavailable', 404);
function parse(a: Dict) {
  const action = oneOf(a.action, ['stat', 'disk', 'usage'] as const);
  fields(a, ['action', 'path', ...(action === 'usage' ? Object.keys(options) : [])]);
  const number = (key: keyof typeof options, fallback: number) => {
    const rule = options[key],
      v = a[key];
    if (v === undefined) return fallback;
    if (
      !('minimum' in rule) ||
      typeof v !== 'number' ||
      !Number.isSafeInteger(v) ||
      v < rule.minimum ||
      v > rule.maximum
    )
      throw invalid();
    return v;
  };
  const strings = (v: unknown): string[] => {
    if (v === undefined) return [];
    if (
      !Array.isArray(v) ||
      v.length > 32 ||
      v.some(
        (s) =>
          typeof s !== 'string' ||
          !s ||
          s.length > 256 ||
          s.split('/').some((p) => !p || p === '.' || p === '..'),
      )
    )
      throw invalid();
    return v;
  };
  const extensions = strings(a.extensions).map((e) => e.replace(/^\./, '').toLowerCase());
  if (extensions.some((e) => !e || e.includes('/'))) throw invalid();
  const min = number('minBytes', 0),
    max = number('maxBytes', Infinity);
  const after = number('modifiedAfter', -Infinity),
    before = number('modifiedBefore', Infinity);
  if (min > max || after >= before) throw invalid();
  return {
    action,
    min,
    max,
    after,
    before,
    extensions,
    exclude: new Set(strings(a.exclude)),
    filtered:
      extensions.length > 0 ||
      a.minBytes !== undefined ||
      a.maxBytes !== undefined ||
      a.modifiedAfter !== undefined ||
      a.modifiedBefore !== undefined,
    sortBy:
      a.sortBy === undefined ? ('allocated' as const) : oneOf(a.sortBy, ['logical', 'allocated'] as const),
    top: number('top', 20),
    depth: number('depth', 18),
    scanDepth: number('scanDepth', 18),
    timeout: number('timeoutMs', 20000),
    maxEntries: number('maxEntries', 100000),
  };
}

const proc = (fd: FileHandle) => '/proc/self/fd/' + fd.fd;
async function mountId(fd: FileHandle) {
  const id = /^mnt_id:\s+(\d+)$/m.exec(await readFile('/proc/self/fdinfo/' + fd.fd, 'utf8'))?.[1];
  if (!id) throw unavailable();
  return id;
}
const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
async function pinned<T>(
  path: string,
  expected: string,
  absolute: string,
  run: (fd: FileHandle, stat: Stats) => Promise<T>,
) {
  const fd = await open(path, dirFlags);
  try {
    const stat = await fd.stat();
    if (!trusted(stat) || identity(stat) !== expected || (await readlink(proc(fd))) !== absolute)
      throw unavailable();
    const result = await run(fd, stat);
    if ((await readlink(proc(fd))) !== absolute) throw new Fault('project_file_changed', 409);
    return result;
  } finally {
    await fd.close();
  }
}
async function volume(fd: FileHandle, id: string) {
  const [info, table] = await Promise.all([statfs(proc(fd)), readFile('/proc/self/mountinfo', 'utf8')]);
  const entries = table
    .trim()
    .split('\n')
    .map((row) => {
      const [mount, attributes] = row.split(' - ');
      const parts = mount!.split(' ');
      return {
        id: parts[0],
        point: parts[4]!.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8))),
        type: attributes?.split(' ')[0],
        readOnly: parts[5]?.split(',').includes('ro'),
      };
    });
  const mount = entries.find((e) => e.id === id);
  if (!mount) throw unavailable();
  const total = info.blocks * info.bsize,
    used = (info.blocks - info.bfree) * info.bsize,
    available = info.bavail * info.bsize;
  return {
    disk: {
      type: mount.type,
      mountId: id,
      readOnly: mount.readOnly,
      totalBytes: total,
      usedBytes: used,
      availableBytes: available,
      usedPercent: used + available > 0 ? Math.round((10000 * used) / (used + available)) / 100 : null,
    },
    mounts: new Set(entries.map((e) => e.point)),
  };
}
const extension = (name: string) => extname(name).slice(1).toLowerCase() || '-';
function metadata(info: Stats, name: string) {
  const type = info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : 'file';
  return {
    type,
    bytes: info.size,
    allocatedBytes: info.blocks * 512,
    updatedAt: Math.floor(info.mtimeMs),
    extension: type === 'file' ? extension(name) : undefined,
    permissions: (info.mode & 0o777).toString(8),
    hardLinks: type === 'file' ? info.nlink : undefined,
  };
}
const empty = () => ({ logicalBytes: 0, allocatedBytes: 0, files: 0, directories: 0 });
type Total = ReturnType<typeof empty>;
type Row = Total & { path: string; updatedAt?: number; partial?: boolean };
function add(to: Total, from: Total) {
  to.logicalBytes += from.logicalBytes;
  to.allocatedBytes += from.allocatedBytes;
  to.files += from.files;
  to.directories += from.directories;
}

export type Inspection = {
  root: string;
  pin: string;
  rest: string[];
  allowed: (relative: string) => boolean;
  recheck: () => void;
};
let scanning = false;
export async function inspectDirectory(scope: Inspection, a: Dict, signal: AbortSignal) {
  const config = parse(a);
  const scan = config.action === 'usage';
  if (scan && scanning) throw new Fault('directory_scan_busy', 409);
  if (scan) scanning = true;
  const started = performance.now();
  const cancel = () => {
    if (signal.aborted) throw new Fault('directory_scan_cancelled', 409);
  };
  try {
    cancel();
    const result = await pinned(scope.root, scope.pin, scope.root, async (root, rootInfo) => {
      const id = await mountId(root);
      const { disk, mounts } = await volume(root, id);
      const base = join(scope.root, ...scope.rest);
      async function walk(fd: FileHandle, info: Stats, index: number): Promise<unknown> {
        cancel();
        const name = scope.rest[index];
        if (!name) {
          if (config.action === 'stat') return metadata(info, base);
          if (!scan) return disk;
          return { disk, ...(await usage(fd, info)) };
        }
        const abs = join(scope.root, ...scope.rest.slice(0, index + 1));
        const path = join(proc(fd), name);
        if (mounts.has(abs)) throw unavailable();
        const stat = await lstat(path);
        if (config.action === 'stat' && index === scope.rest.length - 1 && !stat.isDirectory()) {
          if (
            stat.isSymbolicLink()
              ? stat.uid !== process.getuid!()
              : !stat.isFile() || !trusted(stat) || stat.dev !== rootInfo.dev
          )
            throw unavailable();
          return metadata(stat, name);
        }
        if (!stat.isDirectory() || !trusted(stat)) throw unavailable();
        return pinned(path, identity(stat), abs, async (child, current) => {
          if ((await mountId(child)) !== id) throw unavailable();
          return walk(child, current, index + 1);
        });
      }
      async function usage(start: FileHandle, startInfo: Stats) {
        const files: Row[] = [],
          directories: Row[] = [];
        const types = new Map<string, Total>();
        const seen = new Set<string>();
        const metric = config.sortBy === 'allocated' ? 'allocatedBytes' : 'logicalBytes';
        const compare = (a: Row, b: Row) => b[metric] - a[metric] || a.path.localeCompare(b.path);
        function rank(rows: Row[], row: Row) {
          if (rows.length >= config.top && compare(rows.at(-1)!, row) <= 0) return;
          rows.push(row);
          rows.sort(compare);
          if (rows.length > config.top) rows.pop();
        }
        let visited = 0,
          omitted = 0,
          stop: string | undefined;
        const skipped = {
          excluded: 0,
          symlinks: 0,
          hardLinkDuplicates: 0,
          other: 0,
          mounts: 0,
          restricted: 0,
          unavailable: 0,
          depth: 0,
        };
        const skip = (reason: keyof typeof skipped) => {
          skipped[reason]++;
          omitted++;
        };
        async function visit(dir: FileHandle, info: Stats, relative: string, depth: number) {
          const total = empty();
          if (!config.filtered) {
            total.allocatedBytes = info.blocks * 512;
            total.logicalBytes = info.size;
          }
          const before = omitted;
          for await (const row of await opendir(proc(dir))) {
            cancel();
            if (stop) break;
            if (visited >= config.maxEntries) {
              stop = 'entries';
              break;
            }
            if (performance.now() - started >= config.timeout) {
              stop = 'timeout';
              break;
            }
            if (++visited % 128 === 0) {
              await delay(2);
              cancel();
              if (visited % 1024 === 0) scope.recheck();
            }
            const name = row.name,
              rel = relative ? relative + '/' + name : name;
            if (config.exclude.has(name) || config.exclude.has(rel)) {
              skip('excluded');
              continue;
            }
            if (!displayable(name) || name.includes('\uFFFD') || !scope.allowed(rel)) {
              skip('restricted');
              continue;
            }
            const abs = join(base, rel);
            if (mounts.has(abs)) {
              skip('mounts');
              continue;
            }
            const path = join(proc(dir), name);
            try {
              const stat = await lstat(path);
              if (stat.isSymbolicLink()) {
                skip('symlinks');
                continue;
              }
              if (stat.dev !== rootInfo.dev) {
                skip('mounts');
                continue;
              }
              if (!trusted(stat)) {
                skip('restricted');
                continue;
              }
              if (stat.isDirectory()) {
                if (depth + 1 >= config.scanDepth) {
                  skip('depth');
                  continue;
                }
                const sub = await pinned(path, identity(stat), abs, async (child, current) => {
                  if ((await mountId(child)) !== id) {
                    skip('mounts');
                    return;
                  }
                  return visit(child, current, rel, depth + 1);
                });
                if (sub) {
                  total.directories++;
                  add(total, sub);
                }
                continue;
              }
              if (!stat.isFile()) {
                skip('other');
                continue;
              }
              const type = extension(name);
              if (
                stat.size < config.min ||
                stat.size > config.max ||
                stat.mtimeMs < config.after ||
                stat.mtimeMs >= config.before ||
                (config.extensions.length && !config.extensions.includes(type))
              )
                continue;
              if (stat.nlink > 1) {
                const key = identity(stat);
                if (seen.has(key)) {
                  skipped.hardLinkDuplicates++;
                  continue;
                }
                seen.add(key);
              }
              const file = {
                ...empty(),
                logicalBytes: stat.size,
                allocatedBytes: stat.blocks * 512,
                files: 1,
              };
              add(total, file);
              rank(files, { ...file, path: rel, updatedAt: Math.floor(stat.mtimeMs) });
              const bucket = types.size >= 512 && !types.has(type) ? '(other)' : type;
              if (!types.has(bucket)) types.set(bucket, empty());
              add(types.get(bucket)!, file);
            } catch (e) {
              if (e instanceof Fault) throw e;
              if (!(e instanceof Error && 'code' in e)) throw e;
              skip('unavailable');
            }
          }
          if (relative && depth <= config.depth && (!config.filtered || total.files))
            rank(directories, { ...total, path: relative, partial: omitted > before || !!stop });
          return total;
        }
        const totals = await visit(start, startInfo, '', 0);
        const byExtension = Array.from(types, ([extension, v]) => ({ extension, ...v })).sort(
          (a, b) => b[metric] - a[metric],
        );
        const out = {
          totals,
          filtered: config.filtered,
          sortBy: config.sortBy,
          visited,
          skipped,
          stop,
          complete: !stop && !omitted,
          files,
          directories,
          byExtension: byExtension.slice(0, config.top),
          truncated: {
            files: files.length < totals.files,
            directories: directories.length < totals.directories,
            types: byExtension.length > config.top || types.has('(other)'),
          },
        };
        // Keep structured data intact even with unusually long paths.
        while (Buffer.byteLength(JSON.stringify(out)) > 24000) {
          const key = files.length >= directories.length ? 'files' : 'directories';
          if (!out[key].length) {
            out.byExtension.pop();
            out.truncated.types = true;
          } else {
            out[key].pop();
            out.truncated[key] = true;
          }
        }
        return out;
      }
      return walk(root, rootInfo, 0);
    });
    cancel();
    scope.recheck();
    return JSON.stringify(result);
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw unavailable();
  } finally {
    if (scan) scanning = false;
  }
}
