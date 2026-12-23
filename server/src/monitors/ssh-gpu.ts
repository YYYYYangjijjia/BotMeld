import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import type { Binding } from './gpu.ts';

// Compare a managed SSH client with the direct child of sshd on this node.
// The two hosts can have different clocks. Compare process ages, allowing for
// connection setup. Neither command line nor a reusable hash leaves its host.
const clients = String.raw`
import hashlib,json,os,shlex,sys
from pathlib import Path

host,nonce,roots=json.load(sys.stdin)
boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
hz=os.sysconf('SC_CLK_TCK')
now=float(Path('/proc/uptime').read_text().split()[0])
found=[]
def stat(p):
    if p.stat().st_uid!=os.getuid(): raise PermissionError()
    return (p/'stat').read_bytes().rsplit(b') ',1)[1].split()

def command(p):
    if (p/'exe').readlink().name!='ssh': return
    with (p/'cmdline').open('rb') as f: raw=f.read(16385)
    if len(raw)>16384: return
    args=raw.decode().rstrip('\0').split('\0')
    # Skip OpenSSH options before the destination. Never interpret a remote shell.
    i=1
    while i<len(args) and args[i].startswith('-'):
        flag=args[i]
        i+=1
        if flag=='--': break
        if len(flag)==2 and flag[1] in 'BbcDEeFIiJLlmOoPpQRSWw': i+=1
    if i>=len(args) or args[i].split('@')[-1]!=host: return
    argv=shlex.split(' '.join(args[i+1:]))
    if argv and argv[0]=='exec': argv.pop(0)
    if argv and argv[0] in ('env','/usr/bin/env'):
        argv.pop(0)
        while argv and '=' in argv[0]: argv.pop(0)
    if not argv or any(a in (';','|','&&','||') for a in argv): return
    return hashlib.sha256(nonce.encode()+('\0'.join(argv)+'\0').encode()).hexdigest()

for idx,(pid,ticks,bootId) in enumerate(roots):
    if bootId!=boot: continue
    queue=[(str(pid),None)]
    seen=set()
    while queue and len(seen)<128:
        child,parent=queue.pop()
        if child in seen: continue
        seen.add(child)
        p=Path('/proc')/child
        try:
            fields=stat(p)
            if parent is None:
                if fields[19].decode()!=ticks: continue
            elif fields[1].decode()!=parent: continue
            if (p/'comm').read_text().strip()=='ssh':
                tag=command(p)
                if tag and stat(p)[19]==fields[19]:
                    found.append([idx,tag,now-int(fields[19])/hz])
                continue
            for file in (p/'task').glob('*/children'):
                try: queue.extend((c,child) for c in file.read_text().split())
                except OSError: continue
        except (OSError,IndexError,ValueError): continue
print(json.dumps(found))
`;

type Launch = [root: number, tag: string, age: number];
export type LaunchMatch = { nonce: string; match: (relays: unknown[]) => (Binding | undefined)[] };

// Several devices or child processes can share one remote controller. If two
// controllers could both be the same local launch, neither gets a task label.
export function matchLaunches(roots: Binding[], rows: Launch[], relays: unknown[], elapsed: number) {
  const controllers = new Map<Launch, number>();
  const candidates = relays.map((relay) => {
    if (
      !Array.isArray(relay) ||
      typeof relay[1] !== 'number' ||
      !Number.isSafeInteger(relay[2]) ||
      relay[2] < 1
    )
      return;
    const matches = rows.filter(
      ([, tag, age]) => tag === relay[0] && relay[1] >= age - 12 && relay[1] <= age + elapsed + 1,
    );
    if (matches.length !== 1) return;
    const launch = matches[0]!;
    const previous = controllers.get(launch);
    controllers.set(launch, previous === undefined || previous === relay[2] ? relay[2] : 0);
    return launch;
  });
  return candidates.map((row) => (row && controllers.get(row) ? roots[row[0]] : undefined));
}

export async function sshLaunches(
  host: string,
  jobs: Binding[],
  signal: AbortSignal,
): Promise<LaunchMatch | undefined> {
  const roots = jobs.filter((j) => j.host === 'local');
  if (!roots.length) return;
  const nonce = randomBytes(16).toString('hex');
  const scan = promisify(execFile)('/usr/bin/python3', ['-I', '-B', '-c', clients], {
    signal,
    timeout: 1500,
    maxBuffer: 65536,
    encoding: 'utf8',
    env: { LANG: 'C' },
  });
  scan.child.stdin!.on('error', () => scan.child.kill());
  scan.child.stdin!.end(JSON.stringify([host, nonce, roots.map((j) => [j.pid, j.startTicks, j.bootId])]));
  // Access to process metadata is optional. Losing it must not hide GPU telemetry.
  const result = await scan.catch(() => undefined);
  signal.throwIfAborted();
  if (!result) return;
  const rows: Launch[] = JSON.parse(result.stdout);
  if (!rows.length) return;
  const sampled = performance.now();
  return {
    nonce,
    match: (relays) => matchLaunches(roots, rows, relays, (performance.now() - sampled) / 1000),
  };
}
