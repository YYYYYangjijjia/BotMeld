import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { delay, Fault } from '../common.ts';
import type { NativeHistory, NativeIdentity, NativeMessage, NativeThread } from './provider.ts';

// Server-side only. Neither the executable nor its environment comes from a device.
export type PersonalCLI = { bin?: string; home?: string };

export function personalEnv(options: PersonalCLI) {
  const env: NodeJS.ProcessEnv = { HOME: options.home ?? homedir() };
  for (const name of [
    'PATH',
    'LANG',
    'LC_ALL',
    'TERM',
    'TZ',
    'TMPDIR',
    'USER',
    'LOGNAME',
    'XDG_RUNTIME_DIR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'SSL_CERT_DIR',
    'SSL_CERT_FILE',
    ...(!options.home
      ? ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR']
      : []),
  ])
    if (process.env[name]) env[name] = process.env[name];
  return env;
}

// A session may only be selected in a canonical, existing directory. Never resolve
// user-supplied relative IDs as paths or treat a sibling worktree as the project.
export function directory(path: string) {
  try {
    if (isAbsolute(path) && realpathSync(path) === path) {
      const s = lstatSync(path);
      if (s.isDirectory()) return [path, s.dev, s.ino];
    }
  } catch {}
  throw new Fault('native_changed', 409);
}

// Replacing a .git directory or redirecting a linked worktree invalidates
// the native binding even if the path of the checkout itself stayed the same.
export function worktree(cwd: string) {
  const git = join(cwd, '.git');
  const s = lstatSync(git, { throwIfNoEntry: false });
  return [directory(cwd), s?.isDirectory() ? directory(git) : stamp(git)];
}

// Hash only filesystem identity, never credentials, configuration or file bodies.
// A replaced profile or refreshed sign-in needs reauthorization.
export function stamp(path: string, required = false) {
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!file && !required) return null;
  if (!file?.isFile() || file.nlink !== 1n) throw new Fault('native_unverified', 409);
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].map(String);
}

export const nativeId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function bound(key: NativeIdentity, t: NativeThread) {
  if (
    key.engine !== t.engine ||
    key.cwd !== t.cwd ||
    key.id !== t.id ||
    key.account !== t.account ||
    key.profile !== t.profile ||
    (key.fileIdentity && key.fileIdentity !== t.fileIdentity)
  )
    throw new Fault('native_changed', 409);
}

export function page(thread: NativeThread, all: NativeMessage[], before?: string): NativeHistory {
  const end = before === undefined ? all.length : all.findIndex((m) => m.id === before);
  if (end < 0) throw new Fault('native_changed', 409);
  let start = end,
    bytes = 0;
  while (start > 0 && end - start < 50 && bytes < 512 * 1024) bytes += Buffer.byteLength(all[--start]!.text);
  const messages = all
    .slice(start, end)
    .map((m) => (m.text.length <= 128000 ? m : { ...m, text: m.text.slice(0, 128000) + '…' }));
  return { thread, messages, more: start > 0 };
}

export function launchPersonal(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(bin, args, { cwd, env, stdio: 'pipe', shell: false });
  child.stderr.resume(); // CLI errors may contain account information or private file names.
  return child;
}

export async function finish(child: ChildProcessWithoutNullStreams) {
  if (!child.stdin.destroyed) child.stdin.end();
  // Only the private process created above. Never signal a process group or an
  // externally registered PID. An unclean exit cannot prove a turn stopped.
  for (let i = 0; i < 60; i++) {
    if (!child.pid || child.signalCode !== null) return false;
    if (child.exitCode !== null) return true;
    await delay(50);
  }
  child.kill('SIGTERM');
  return false;
}
