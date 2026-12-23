// Linux process identity and file metadata are resolved at decision time.
// This adapter never executes a probe supplied by a model.
import { lstatSync, readFileSync, realpathSync, readlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from './common.ts';
import { effectiveServices, type Protection } from './protected-services.ts';
import { serviceImpact } from './work/service-impact.ts';

type Operation = Parameters<typeof serviceImpact>[0];
function real(path: string, depth = 0): string {
  if (depth > 80) return path;
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    try {
      return real(resolve(parent, readlinkSync(path)), depth + 1);
    } catch {
      return parent === path ? path : resolve(real(parent, depth + 1), path.slice(parent.length + 1));
    }
  }
}
function info(path: string) {
  try {
    const st = lstatSync(path);
    return [real(path), st.dev, st.ino, st.isFile() ? st.mtimeMs : undefined];
  } catch {
    return [real(path), null];
  }
}
function read(path: string) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
function executable(pid: number) {
  try {
    return readlinkSync('/proc/' + pid + '/exe');
  } catch {
    return '';
  }
}
export function inspectOperation(registry: Protection, input: Operation, owns?: (pid: number) => boolean) {
  const { version, services: all } = registry.read();
  const services = effectiveServices(all);
  const db = registry.db.location();
  const corePaths = db ? [db, db + '-wal', db + '-shm', db + '-journal', dirname(db) + '/protection.json'] : [];
  // Source edits are normal development. Replacing a live deployment or
  // changing the active protection implementation is a separate operation.
  const dir = dirname(fileURLToPath(import.meta.url));
  if (db && db.endsWith('/server.sqlite') && dirname(db) !== '/tmp') corePaths.push(dirname(db));
  for (const key of ['BOTMELD_MONITORS_FILE', 'BOTMELD_JOB_NODES_FILE']) {
    const path = process.env[key];
    if (path?.startsWith('/')) corePaths.push(path);
  }
  if (process.argv[1] === dir + '/main.ts')
    corePaths.push(dir + '/main.ts', dir + '/runtime.ts', dir + '/harness.ts', dir + '/work/decisions.ts');
  corePaths.push(dir + '/protected-services.ts', dir + '/work/service-impact.ts', dir + '/service-host.ts');
  const processes = new Map<number, string>(),
    ownedPids = new Set<number>();
  const evidence: unknown[] = [version, info(input.cwd ?? process.cwd())];
  const command = input.command ?? '';
  let script = input.script;
  const scriptFile = command.match(
    /^\s*(?:(?:\/[\w.-]+)*\/)?(?:python[\d.]*|node|sh|bash)\s+(['"]?)([^\s'";|&]+\.(?:py|sh|[cm]?js))\1(?:\s|$)/,
  );
  if (scriptFile && script === undefined) {
    const file = resolve(input.cwd ?? process.cwd(), scriptFile[2]!);
    try {
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (st) script = st.isFile() && st.size <= 512 * 1024 ? read(file) : '';
    } catch {
      script = ''; // An unreadable script has an unresolved impact.
    }
    evidence.push(info(file), digest([script]));
  }
  if (/\b(?:kill|killall|pkill|signal)\b/.test(command + ' ' + (script ?? ''))) {
    for (const n of new Set((command + ' ' + (script ?? '')).match(/\b\d{1,10}\b/g)?.slice(0, 128))) {
      const pid = Number(n);
      const group = read('/proc/' + pid + '/cgroup')
        .trim()
        .split('/');
      const exe = executable(pid);
      const birth = read('/proc/' + pid + '/stat')
        .split(') ')
        .at(-1)
        ?.split(' ')[19];
      const service = services.find(
        (s) =>
          s.units?.some((u) => group.includes(u) || group.includes(u + '.service')) ||
          (s.executables?.includes(exe) && !/(?:\/node|\/python[\d.]*|\/bash|\/sh)$/.test(exe)),
      );
      if (service) processes.set(pid, service.id);
      else if (owns?.(pid)) ownedPids.add(pid);
      evidence.push([pid, exe, birth, service?.id]);
    }
  }
  const env = { services, corePaths, serverPid: process.pid, processes, ownedPids };
  const op = { ...input, script };
  let impact = serviceImpact(op, env);
  // Resolve existing links as well as lexical paths, retaining the stricter
  // result. Never substitute any of these paths into the executed command.
  const paths = (command.match(/(?:^|[\s"'=<>])(?:\.{0,2}\/)[^\s"';&|<>]+/g) ?? []).slice(0, 128);
  const canonical = (p: string) => {
    const path = resolve(input.cwd ?? process.cwd(), p);
    const dest = real(path);
    if (command.length <= 4096) evidence.push(info(path));
    return path === dest ? p : dest;
  };
  let translated = command;
  for (const part of new Set(paths)) {
    const p = part.replace(/^[\s"'=<>]/, '');
    const target = canonical(p);
    if (p !== target) translated = translated.replaceAll(part, part.slice(0, -p.length) + target);
  }
  const files = input.files?.map((f) => ({
    ...f,
    path: canonical(f.path),
    movedTo: f.movedTo && canonical(f.movedTo),
  }));
  if ((translated !== command || files) && !['service', 'builtin'].includes(impact.kind)) {
    const actual = serviceImpact({ ...op, argv: undefined, command: translated || undefined, files }, env);
    if (actual.kind === 'service' || actual.kind === 'builtin' ||
        (actual.kind === 'destructive' || actual.kind === 'credential') &&
        (impact.kind === 'ordinary' || impact.kind === 'uncertain')) impact = actual;
  }
  const item = services.find((s) => s.id === impact.serviceId);
  if (item) evidence.push([item.id, ...[...(item.configPaths ?? []), ...(item.executables ?? [])].map(info)]);
  const reason = item
    ? '受保护服务 / Protected service · ' +
      item.name +
      ' · ' +
      impact.reason +
      ' · ' +
      (item.instructions ?? item.description ?? '')
    : impact.kind === 'builtin'
      ? '内置强制保护 / Built-in protection · ' + impact.reason
      : impact.kind === 'credential'
        ? '涉及账号凭据 / Credential access'
        : impact.kind === 'destructive'
          ? '可能造成数据损失 / Potential data loss · ' + impact.reason
          : impact.kind === 'uncertain'
            ? '需核实操作目标 / Unverified target · ' + impact.reason
            : '';
  return { ...impact, reason, target: digest([impact, evidence]) };
}
