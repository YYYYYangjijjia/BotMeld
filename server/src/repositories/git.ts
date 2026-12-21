import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, opendirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { directory, displayable, readSmall, unsafe, validate, withDirectory } from './paths.ts';

type Git = { common: string; local: string; family: string; id: string };
export type GitState = {
  state: 'none' | 'ready' | 'unknown';
  branch?: string;
  head?: string;
  worktree?: boolean;
  changed?: number;
  paths: string[];
};

function line(file: string) {
  return readSmall(file, 4096)
    ?.toString('utf8')
    .replace(/\r?\n$/, '');
}

// A linked worktree is accepted only when its primary checkout is also
// approved and both pointers agree. No arbitrary gitdir or bare repository.
export function locate(path: string, state: string[], approved?: string[], pinnedGit?: string): Git | undefined {
  const dot = join(path, '.git');
  const info = lstatSync(dot, { throwIfNoEntry: false });
  if (!info || info.isDirectory()) {
    if (info) {
      // A sandbox can create an empty .git mount point in a plain folder.
      // Keep previously pinned identities and never follow an untrusted entry.
      const id = directory(dot);
      if (id === pinnedGit || withDirectory(dot, id, root => {
        const dir = opendirSync(root, { bufferSize: 1 });
        try {
          return dir.readSync() !== null;
        } finally {
          dir.closeSync();
        }
      })) return { common: dot, local: dot, family: id, id };
    }
    if (['HEAD', 'objects', 'refs'].every((key) => lstatSync(join(path, key), { throwIfNoEntry: false })))
      throw unsafe();
    return;
  }
  const pointer = line(dot)?.match(/^gitdir: (.+)$/u)?.[1];
  if (!pointer) throw unsafe();
  const local = resolve(path, pointer);
  const group = dirname(local),
    common = dirname(group);
  if (basename(group) !== 'worktrees' || basename(common) !== '.git' || !displayable(basename(local)))
    throw unsafe();
  validate(dirname(common), state, approved);
  const family = directory(common);
  directory(group);
  const id = directory(local);
  if (line(join(local, 'commondir')) !== '../..' || line(join(local, 'gitdir')) !== dot) throw unsafe();
  return { common, local, family, id };
}

function headOf(git: Git) {
  const raw = line(join(git.local, 'HEAD'));
  if (!raw) throw unsafe();
  let head: string | undefined = raw;
  let branch: string | undefined;
  if (raw.startsWith('ref: refs/heads/')) {
    const ref = raw.slice(5);
    branch = raw.slice(16);
    if (!branch || branch.split('/').some((part) => !displayable(part))) throw unsafe();
    const file = join(git.common, ref);
    head = undefined;
    if (lstatSync(dirname(file), { throwIfNoEntry: false })) {
      directory(dirname(file));
      head = line(file);
    }
    if (!head) {
      const refs = readSmall(join(git.common, 'packed-refs'), 4 * 1024 * 1024);
      head = refs
        ?.toString('utf8')
        .split('\n')
        .find((s) => s.slice(41) === ref)
        ?.slice(0, 40);
    }
  }
  if (head !== undefined && !/^[a-f0-9]{40}$/.test(head)) throw unsafe();
  return { head, branch };
}

const execute = promisify(execFile);
export async function inspectGit(path: string, git?: Git): Promise<GitState> {
  if (!git) return { state: 'none', paths: [] };
  const info: GitState = { state: 'unknown', worktree: git.local !== git.common, paths: [] };
  let temp: string | undefined;
  try {
    const { branch, head } = headOf(git);
    info.head = head;
    info.branch = branch;
    const objects = join(git.common, 'objects');
    directory(objects);
    if (lstatSync(join(objects, 'info', 'alternates'), { throwIfNoEntry: false })) throw unsafe();
    const index = readSmall(join(git.local, 'index'), 8 * 1024 * 1024);
    if (head && !index) throw unsafe();

    // Never run Git in the user's repository or load its config. In
    // particular filter.*.clean can execute during a plain git status.
    temp = mkdtempSync(join(tmpdir(), 'botmeld-status-'));
    mkdirSync(join(temp, 'refs'));
    mkdirSync(join(temp, 'info'));
    writeFileSync(join(temp, 'HEAD'), (head ?? 'ref: refs/heads/unborn') + '\n');
    if (index) writeFileSync(join(temp, 'index'), index);
    const excludeDir = join(git.common, 'info');
    if (lstatSync(excludeDir, { throwIfNoEntry: false })) {
      directory(excludeDir);
      const ignore = readSmall(join(excludeDir, 'exclude'));
      if (ignore) writeFileSync(join(temp, 'info', 'exclude'), ignore);
    }
    const { stdout } = await execute(
      '/usr/bin/git',
      [
        '--no-pager',
        '--no-optional-locks',
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'protocol.allow=never',
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--ignore-submodules=all',
        '--untracked-files=normal',
      ],
      {
        cwd: temp,
        timeout: 4000,
        maxBuffer: 512 * 1024,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: temp,
          LANG: 'C',
          GIT_DIR: temp,
          GIT_WORK_TREE: path,
          GIT_OBJECT_DIRECTORY: objects,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_ATTR_NOSYSTEM: '1',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
    );
    const files = stdout
      .split('\0')
      .filter(Boolean)
      .map((row) => row.slice(3));
    const paths = files.filter((file) => file.replace(/\/$/, '').split('/').every(displayable));
    return { ...info, state: 'ready', changed: files.length, paths: paths.slice(0, 12) };
  } catch {
    // Unreadable, unsupported or over-budget metadata never implies "clean".
    return info;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
