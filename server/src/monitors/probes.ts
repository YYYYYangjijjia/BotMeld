import type { Provider, ServiceReading } from './accounts.ts';
import { execFile } from 'node:child_process';
import { constants, fstatSync, openSync, closeSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, statfs } from 'node:fs/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Resolver } from 'node:dns/promises';
import { isAbsolute, relative } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Fault, inputText, safeId } from '../common.ts';
import { fields } from '../work/model.ts';

export type Target = { id: string; name: string } & (
  | { kind: 'host' }
  | { kind: 'service'; provider: Provider }
  | { kind: 'https'; url: string }
  | { kind: 'gpu'; snapshot?: string }
);
export type GPU = { name: string; usedMiB: number; totalMiB: number; utilization: number | null };
type Usage = { total: number; available: number };
export type Reading =
  | ServiceReading
  | { kind: 'host'; cpu: number; memory: Usage; disk: Usage }
  | { kind: 'https'; status: number; latencyMs: number }
  | { kind: 'gpu'; cards: GPU[]; sampledAt: number };
export type Probe = (target: Target, signal: AbortSignal) => Promise<Reading>;

export function outsideWorkspace(path: unknown, cwd: string) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || path.length > 1024)
    throw new Fault('invalid_monitor_path');
  // Reject symlinks on all components. The operator may preconfigure a
  // snapshot file before the collector first writes it.
  const rel = relative(cwd, path);
  if (rel !== '..' && !rel.startsWith('../')) throw new Fault('monitor_inside_workspace');
  return path;
}

export function protectedJson(path: string): unknown {
  if (realpathSync(path) !== path) throw new Fault('invalid_monitor_path');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const f = fstatSync(fd);
    if (
      !f.isFile() ||
      f.nlink !== 1 ||
      (f.uid !== 0 && f.uid !== process.getuid!()) ||
      f.mode & 0o022 ||
      f.size > 32768
    )
      throw new Fault('invalid_monitor_file');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

// Only an operator can supply destinations. No URL, path, command or secret
// passes from the model, via the paired device, or into a public descriptor.
export function monitorTargets(path: string | undefined, cwd: string): Target[] {
  if (path === undefined) return [];
  try {
    const catalog = protectedJson(outsideWorkspace(path, cwd));
    fields(catalog, ['version', 'targets']);
    if (catalog.version !== 1 || !Array.isArray(catalog.targets) || catalog.targets.length > 32)
      throw new Fault('invalid_monitor_catalog');
    const ids = new Set(['host']);
    const services = new Set<Provider>();
    return catalog.targets.map((target: unknown): Target => {
      fields(target, ['id', 'name', 'kind', 'url', 'snapshot', 'provider']);
      const id = safeId(target.id);
      const name = inputText(target.name, 48).trim();
      if (ids.has(id) || /[\p{C}]/u.test(name)) throw new Fault('invalid_monitor_catalog');
      ids.add(id);
      if (target.kind === 'service') {
        const provider = target.provider;
        if (
          target.url !== undefined ||
          target.snapshot !== undefined ||
          (provider !== 'tikhub' &&
            provider !== 'github' &&
            provider !== 'onedrive' &&
            provider !== 'doubao') ||
          services.has(provider)
        )
          throw new Fault('invalid_monitor_catalog');
        services.add(provider);
        return { id, name, kind: 'service', provider };
      }
      if (target.provider !== undefined) throw new Fault('invalid_monitor_catalog');
      if (target.kind === 'https' && target.snapshot === undefined) {
        const url = new URL(inputText(target.url, 1024));
        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          url.hash ||
          url.search ||
          url.port ||
          !url.hostname.includes('.') ||
          isIP(url.hostname)
        )
          throw new Fault('invalid_monitor_catalog');
        return { id, name, kind: 'https', url: url.href };
      }
      if (target.kind === 'gpu' && target.url === undefined)
        return {
          id,
          name,
          kind: 'gpu',
          snapshot: target.snapshot === undefined ? undefined : outsideWorkspace(target.snapshot, cwd),
        };
      throw new Fault('invalid_monitor_catalog');
    });
  } catch {
    // Startup diagnostics must not print addresses or filesystem paths.
    throw new Fault('invalid_monitor_catalog');
  }
}

async function cpuTicks() {
  const [user, nice, system, idle, io, irq, soft, steal] = (await readFile('/proc/stat', 'utf8'))
    .split('\n', 1)[0]!
    .trim()
    .split(/\s+/)
    .slice(1, 9)
    .map(Number) as number[];
  const busy = user! + nice! + system! + irq! + soft! + steal!;
  return { busy, total: busy + idle! + io! };
}

async function host(cwd: string, signal: AbortSignal): Promise<Reading> {
  const before = await cpuTicks();
  await wait(240, undefined, { signal });
  const [after, mem, fs] = await Promise.all([cpuTicks(), readFile('/proc/meminfo', 'utf8'), statfs(cwd)]);
  const cpu = Math.round((100 * (after.busy - before.busy)) / (after.total - before.total));
  const memory = {
    total: Number(/^MemTotal:\s+(\d+)\s+kB$/m.exec(mem)?.[1]) * 1024,
    available: Number(/^MemAvailable:\s+(\d+)\s+kB$/m.exec(mem)?.[1]) * 1024,
  };
  const disk = { total: fs.blocks * fs.bsize, available: fs.bavail * fs.bsize };
  if (
    !(cpu >= 0 && cpu <= 100) ||
    ![memory, disk].every((m) => m.total > 0 && m.available >= 0 && m.available <= m.total)
  )
    throw new Fault('host_unavailable');
  return { kind: 'host', cpu, memory, disk };
}

// Intentionally IPv4-only. Resolve once and connect to that exact checked
// address with the original Host header and TLS server name. No redirects.
const excluded = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['168.63.129.16', 32],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  excluded.addSubnet(network, bits);
export function publicAddress(ip: string) {
  return isIP(ip) === 4 && !excluded.check(ip);
}

async function website(address: string, signal: AbortSignal): Promise<Reading> {
  const url = new URL(address);
  const start = performance.now();
  const dns = new Resolver({ timeout: 2400, tries: 1 });
  const cancel = () => dns.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const ips = await dns.resolve4(url.hostname).finally(() => signal.removeEventListener('abort', cancel));
  signal.throwIfAborted();
  if (!ips.length || !ips.every(publicAddress)) throw new Fault('unsafe_monitor_address');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: ips[0],
        servername: url.hostname,
        headers: { host: url.hostname },
        path: url.pathname,
        signal,
        method: 'HEAD',
        agent: false,
        rejectUnauthorized: true,
        maxHeaderSize: 16384,
      },
      (response) => {
        response.destroy();
        if (!response.statusCode) return reject(new Fault('no_http_status'));
        resolve({
          kind: 'https',
          status: response.statusCode,
          latencyMs: Math.round(performance.now() - start),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

export function gpuSample(body: unknown): Extract<Reading, { kind: 'gpu' }> {
  fields(body, ['sampledAt', 'cards']);
  if (
    typeof body.sampledAt !== 'number' ||
    !Number.isSafeInteger(body.sampledAt) ||
    body.sampledAt <= 0 ||
    !Array.isArray(body.cards) ||
    !body.cards.length ||
    body.cards.length > 32
  )
    throw new Fault('invalid_gpu_sample');
  const cards = body.cards.map((raw: unknown) => {
    fields(raw, ['name', 'usedMiB', 'totalMiB', 'utilization']);
    const { usedMiB, totalMiB, utilization } = raw;
    const name = inputText(raw.name, 80).trim();
    if (
      /[\p{C}]/u.test(name) ||
      typeof usedMiB !== 'number' ||
      !Number.isSafeInteger(usedMiB) ||
      usedMiB < 0 ||
      typeof totalMiB !== 'number' ||
      !Number.isSafeInteger(totalMiB) ||
      totalMiB <= 0 ||
      usedMiB > totalMiB ||
      !(utilization === null || (typeof utilization === 'number' && utilization >= 0 && utilization <= 100))
    )
      throw new Fault('invalid_gpu_sample');
    return { name, usedMiB, totalMiB, utilization };
  });
  return { kind: 'gpu', sampledAt: body.sampledAt, cards };
}

export function probes(cwd: string): Probe {
  return async (target, signal) => {
    signal.throwIfAborted();
    if (target.kind === 'service') throw new Fault('unsupported_service');
    if (target.kind === 'host') return host(cwd, signal);
    if (target.kind === 'https') return website(target.url, signal);
    if (target.snapshot) return gpuSample(protectedJson(target.snapshot));
    const { stdout } = await promisify(execFile)(
      '/usr/bin/nvidia-smi',
      ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'],
      { signal, timeout: 4000, maxBuffer: 16384, env: { LANG: 'C' } },
    );
    const cards = stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [name, used, total, load] = line.split(/,\s*/);
        return {
          name,
          usedMiB: Number(used),
          totalMiB: Number(total),
          utilization: load === '[N/A]' ? null : Number(load),
        };
      });
    return gpuSample({ sampledAt: Date.now(), cards });
  };
}
