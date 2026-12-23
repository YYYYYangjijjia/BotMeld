import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { delay, digest, Fault, record, type Dict } from '../common.ts';

export type Launch = {
  bin: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  // Same non-secret per-thread settings as the managed CLI arguments.
  threadConfig?: Dict;
};

export type NativePolicy = {
  account?: true;
  write: boolean;
  web: boolean;
  network?: boolean;
  memory: boolean;
  subagents: boolean;
  apps: boolean;
  extensions: string[];
};

// Only configured names cross the management API. The id includes a digest of
// the registration so changing an endpoint cannot inherit a previous grant.
export function registrations(home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  let config: Record<string, unknown> = {};
  try {
    config = parse(readFileSync(join(home, 'config.toml'), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Fault('invalid_codex_config');
  }
  const items = [];
  for (const group of ['mcp_servers', 'plugins'] as const) {
    const entries = config[group];
    if (!record(entries)) continue;
    for (const [name, spec] of Object.entries(entries)) {
      if (!/^[a-zA-Z0-9_@-]+$/.test(name)) throw new Fault('unsupported_config_key');
      const enabled = record(spec) && spec.enabled !== false;
      items.push({ group, name, enabled, id: digest([group, name, spec]) });
    }
  }
  return items;
}

// The server and other providers need the workspace identity, not the
// Codex plugin catalog. Resolve it only for a Codex operation or legacy DB.
export function deferredCodex(cwd: string, nativeSubagents = false): Launch {
  return {
    bin: 'codex',
    cwd,
    env: codexEnvironment(),
    get args() { return localCodex(cwd, nativeSubagents).args; },
  };
}

// Preserve the host's login. Never place a token or the Server's environment
// in an engine process. Unmanaged sessions and discovery keep the old limits.
export function codexEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'PATH',
    'LANG',
    'LC_ALL',
    'TERM',
    'TMPDIR',
    'XDG_RUNTIME_DIR',
    'CODEX_HOME',
    'USER',
    'LOGNAME',
    'TZ',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function localCodex(cwd: string, nativeSubagents = false, policy?: NativePolicy): Launch {
  const env = codexEnvironment();
  const settings: Dict = {
    'features.apps': policy?.apps === true,
    'features.memories': policy?.memory === true,
    'features.multi_agent': policy?.subagents ?? nativeSubagents,
    'analytics.enabled': false,
    web_search: policy?.web ? 'live' : 'disabled',
  };
  if (policy)
    Object.assign(settings, {
      'memories.use_memories': policy.memory,
      'memories.generate_memories': false,
      'sandbox_workspace_write.network_access': policy.network === true,
      'sandbox_workspace_write.exclude_slash_tmp': true,
      'sandbox_workspace_write.exclude_tmpdir_env_var': true,
      'sandbox_workspace_write.writable_roots': [],
    });
  for (const ext of registrations()) {
    if (!ext.enabled || !policy?.extensions.includes(ext.id))
      settings[ext.group + '.' + ext.name + '.enabled'] = false;
  }
  return {
    bin: 'codex',
    cwd,
    env,
    ...(policy ? { threadConfig: settings } : {}),
    args: [
      'app-server',
      '--listen',
      'stdio://',
      ...Object.entries(settings).flatMap(([key, value]) => ['-c', key + '=' + JSON.stringify(value)]),
    ],
  };
}

function birth(pid: number): string | null {
  try {
    const info = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = info.slice(info.lastIndexOf(') ') + 2).split(' ');
    if (fields[0] === 'Z' || fields[0] === 'X') return null;
    if (!fields[19]) throw new Fault('invalid_proc_stat');
    return fields[19];
  } catch (e) {
    if (['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
}

// A reboot also restarts this process.
let bootId: string | undefined;

// Track descendants while the parent is still alive. Terminal IDs are *not* OS PIDs.
export class Host {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly descendants = new Map<number, string>();
  private readonly exited: Promise<void>;
  private readonly rootStart: string | null;
  private inspectable = process.platform === 'linux';
  private closing?: Promise<boolean>;

  constructor(launch: Launch) {
    this.child = spawn(launch.bin, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: 'pipe',
      detached: process.platform === 'linux',
      shell: false,
    });
    this.exited = new Promise<void>((resolve) => {
      this.child.once('exit', () => resolve());
      this.child.once('error', () => {
        if (!this.child.pid) resolve();
      });
    });
    try {
      this.rootStart = this.inspectable && this.child.pid ? birth(this.child.pid) : null;
      if (this.child.pid && !this.rootStart) this.inspectable = false;
    } catch {
      this.rootStart = null;
      this.inspectable = false;
    }
  }

  // Read-only identity for matching monitored GPU descendants. Never expose a
  // handle for signalling a process through the monitoring API.
  get processRoot() {
    if (!this.inspectable || !this.rootStart || this.closing || !this.child.pid ||
        this.child.exitCode !== null || this.child.signalCode !== null) return;
    try {
      bootId ??= readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      return { pid: this.child.pid, startTicks: this.rootStart, bootId };
    } catch { return; }
  }

  capture() {
    const pid = this.child.pid;
    if (!this.inspectable || !pid || !this.rootStart) return;
    const todo: [number, string][] = [[pid, this.rootStart]];
    const seen = new Set<number>();
    try {
      while (todo.length) {
        const [parent, started] = todo.pop()!;
        if (seen.has(parent) || birth(parent) !== started) continue;
        seen.add(parent);
        const dir = `/proc/${parent}/task`;
        let tids: string[];
        try {
          tids = readdirSync(dir);
        } catch (e) {
          if (!birth(parent)) continue;
          throw e;
        }
        for (const tid of tids) {
          let children: string;
          try {
            children = readFileSync(`${dir}/${tid}/children`, 'utf8');
          } catch (e) {
            if (['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '')) continue;
            throw e;
          }
          for (const raw of children.trim().split(/\s+/)) {
            const childId = Number(raw);
            if (!childId || seen.has(childId)) continue;
            const childBirth = birth(childId);
            if (!childBirth || birth(parent) !== started) continue;
            // Re-read the kernel's parent link to guard against process ID reuse during discovery.
            let current: string;
            try {
              current = readFileSync(`${dir}/${tid}/children`, 'utf8');
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
              throw e;
            }
            if (!current.split(/\s+/).includes(raw)) continue;
            this.descendants.set(childId, childBirth);
            todo.push([childId, childBirth]);
          }
        }
      }
    } catch {
      this.inspectable = false;
    }
  }

  // A resume-only stdio relay must be a live child of this exact Codex host.
  ownsChild(pid: number) {
    this.capture();
    if (!this.inspectable || this.closing || !this.descendants.has(pid)) return false;
    try {
      return birth(pid) === this.descendants.get(pid);
    } catch {
      return false;
    }
  }

  close(): Promise<boolean> {
    return (this.closing ??= this.stop());
  }

  private async stop(): Promise<boolean> {
    this.capture();
    this.child.stdin.end();
    const live = () => this.child.pid && this.child.exitCode === null && this.child.signalCode === null;
    const wait = async (ms: number) => {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.exited, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
      clearTimeout(timer);
    };
    await wait(700);
    if (live()) {
      this.capture();
      this.child.kill('SIGTERM');
      await wait(700);
    }
    if (live()) {
      this.child.kill('SIGKILL');
      await wait(500);
    }
    // A detached descendant might still hold the parent pipe open.
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    if (live() || !this.inspectable) return false;
    try {
      const survivors = () => [...this.descendants].filter(([pid, start]) => birth(pid) === start);
      const owned = survivors();
      if (!owned.length) return true;
      const helper = spawn('/usr/bin/python3', ['-I', '-S', join(import.meta.dirname, 'owned.py')], {
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 1500,
        env: {},
      });
      const done = new Promise<boolean>((resolve) => {
        helper.on('error', () => resolve(false));
        helper.stdin.on('error', () => resolve(false));
        helper.on('close', (code) => resolve(code === 0));
      });
      helper.stdin.end(JSON.stringify(owned));
      if (!(await done)) return false;
      for (let i = 0; i < 15 && survivors().length; i++) await delay(40);
      return survivors().length === 0;
    } catch {
      return false;
    }
  }
}
