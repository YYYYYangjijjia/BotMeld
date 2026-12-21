import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { Fault, inputText } from '../common.ts';
import { fields } from '../work/model.ts';
import type { WorkService } from '../work/service.ts';

type Identity = { pid: number; startTicks: string };
type Process = Identity & {
  elapsedSeconds: number;
  memoryMiB?: number;
  utilization?: number;
  inactiveSince?: number;
  ancestors?: Identity[];
};
type Metrics = {
  index: number;
  name: string;
  usedMiB: number;
  totalMiB: number;
  utilization: number | null;
  temperatureC?: number;
  powerWatts?: number;
};
export type Sample = {
  kind: 'gpu';
  sampledAt: number;
  bootId?: string;
  disk?: { total: number; available: number };
  cards: (Metrics & { processes?: Process[]; foreign?: boolean })[];
};
export type Binding = Identity & {
  stopping?: boolean;
  completed?: number;
  total?: number;
  host: string;
  bootId: string;
  taskId: string;
  run: number;
  phase?: 'initializing' | 'transition' | 'waiting' | 'computing';
  lastProgressAt?: number;
};
type Allocation = {
  workerPaused?: boolean;
  stopping?: boolean;
  completed?: number;
  total?: number;
  taskId: string;
  run: number;
  number: number;
  title: string;
  owner: string;
  ownerId: string;
  pid: number;
  elapsedSeconds: number;
  startedAt: number;
  memoryMiB?: number;
  utilization?: number;
  phase?: Binding['phase'] | 'stalled';
  lastProgressAt?: number;
};
type PublicCard = Metrics & {
  load: 'busy' | 'idle' | 'allocated' | 'unknown';
  other?: boolean;
  allocations: Allocation[];
};
export type PublicSample = Pick<Sample, 'kind' | 'sampledAt' | 'disk'> & { cards: PublicCard[] };

function invalid(): never {
  throw new Fault('invalid_gpu_sample');
}
function integer(v: unknown, min = 0) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) return invalid();
  return v;
}
function metric(v: unknown, min: number, max: number) {
  if (v === null || v === undefined) return;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return invalid();
  return v;
}
function identity(data: Record<string, unknown>): Identity {
  const startTicks = data.startTicks;
  if (typeof startTicks !== 'string' || !/^[1-9][0-9]{0,19}$/.test(startTicks)) return invalid();
  return { pid: integer(data.pid, 1), startTicks };
}
function processSample(raw: unknown): Process {
  fields(raw, ['pid', 'startTicks', 'elapsedSeconds', 'memoryMiB', 'ancestors', 'utilization']);
  const { ancestors } = raw;
  if (ancestors !== undefined && (!Array.isArray(ancestors) || ancestors.length > 16)) return invalid();
  return {
    ...identity(raw),
    elapsedSeconds: integer(raw.elapsedSeconds),
    utilization: metric(raw.utilization, 0, 100),
    memoryMiB: raw.memoryMiB == null ? undefined : integer(raw.memoryMiB),
    ancestors: ancestors?.map((entry: unknown) => {
      fields(entry, ['pid', 'startTicks']);
      return identity(entry);
    }),
  };
}
export function gpuSample(body: unknown): Sample {
  fields(body, ['sampledAt', 'cards', 'disk', 'bootId']);
  const { bootId, disk } = body;
  const sampledAt = integer(body.sampledAt, 1);
  if (bootId !== undefined && (typeof bootId !== 'string' || !/^[a-f0-9-]{32,36}$/.test(bootId)))
    return invalid();
  if (disk !== undefined) {
    fields(disk, ['total', 'available']);
    if (integer(disk.available) > integer(disk.total, 1)) return invalid();
  }
  if (!Array.isArray(body.cards) || !body.cards.length || body.cards.length > 32) return invalid();
  const seen = new Set<number>();
  const cards = body.cards.map((raw: unknown, ordinal: number) => {
    fields(raw, [
      'index',
      'name',
      'usedMiB',
      'totalMiB',
      'utilization',
      'temperatureC',
      'powerWatts',
      'processes',
      'foreign',
    ]);
    const { processes } = raw;
    const name = inputText(raw.name, 80).trim();
    const index = raw.index === undefined ? ordinal : integer(raw.index);
    const usedMiB = integer(raw.usedMiB);
    const totalMiB = integer(raw.totalMiB, 1);
    if (seen.has(index) || /[\p{C}]/u.test(name) || usedMiB > totalMiB || raw.utilization === undefined)
      return invalid();
    seen.add(index);
    if (processes !== undefined && (!Array.isArray(processes) || processes.length > 128)) return invalid();
    if (raw.foreign !== undefined && typeof raw.foreign !== 'boolean') return invalid();
    const parsed = processes?.map(processSample);
    const pids = new Set<number>();
    for (const p of parsed ?? []) {
      if (pids.has(p.pid) || p.elapsedSeconds > sampledAt / 1000) return invalid();
      pids.add(p.pid);
    }
    return {
      index,
      name,
      usedMiB,
      totalMiB,
      utilization: metric(raw.utilization, 0, 100) ?? null,
      temperatureC: metric(raw.temperatureC, -100, 200),
      powerWatts: metric(raw.powerWatts, 0, 5000),
      processes: parsed,
      foreign: raw.foreign === true,
    };
  });
  return {
    kind: 'gpu',
    sampledAt,
    disk: disk && { total: integer(disk.total), available: integer(disk.available) },
    bootId,
    cards,
  };
}

// Count only consecutive measured zero-SM samples on the same boot, GPU and process.
export function trackInactivity(now: Sample, old?: Sample) {
  for (const card of now.cards) {
    const prior =
      old?.bootId && now.bootId === old.bootId && old.sampledAt <= now.sampledAt
        ? old.cards.find((c) => c.index === card.index)?.processes
        : undefined;
    for (const p of card.processes ?? [])
      if (p.utilization === 0) {
        const match = prior?.find((q) => q.pid === p.pid && q.startTicks === p.startTicks);
        p.inactiveSince = match?.inactiveSince ?? now.sampledAt;
      }
  }
}
const stallMs = 10 * 60_000;
function phase(job: Binding, p: Process, now: number): Allocation['phase'] {
  if (p.utilization) return 'computing';
  if (job.phase === 'waiting' || job.phase === 'transition' || job.phase === 'initializing') return job.phase;
  if (job.lastProgressAt && p.inactiveSince && now - Math.max(job.lastProgressAt, p.inactiveSince) >= stallMs)
    return 'stalled';
  return undefined;
}

// Never forward raw processes, GPU UUIDs, SSH names, boot IDs or filesystem locations.
// Resolve against live task state on every read, including cached samples after revocation.
export function projectSample(
  sample: Sample,
  work: WorkService,
  host: string,
  projectId?: string,
  jobs: Binding[] = [],
): PublicSample {
  const lookup = new Map<string, Binding>();
  if (projectId && sample.bootId) {
    for (const b of jobs)
      if (b.host === host && b.bootId === sample.bootId) lookup.set(b.pid + '/' + b.startTicks, b);
  }
  const cards = sample.cards.map(({ processes, foreign, ...card }): PublicCard => {
    const allocations: Allocation[] = [];
    let other = !!foreign;
    for (const p of processes ?? []) {
      const b = [p, ...(p.ancestors ?? [])].map((a) => lookup.get(a.pid + '/' + a.startTicks)).find(Boolean);
      if (!b) {
        other = true;
        continue;
      }
      const t = work.ledger.findTask(b.taskId);
      const owner = t && work.ledger.lookup(t.ownerId);
      if (
        !t ||
        !owner ||
        !work.ledger.visible(owner, t) ||
        t.scope.kind !== 'project' ||
        t.scope.id !== projectId ||
        t.run !== b.run ||
        t.stale ||
        t.status === 'cancelled' ||
        t.status === 'accepted'
      ) {
        other = true;
        continue;
      }
      allocations.push({
        ...(t.status === 'paused' && { workerPaused: true }),
        ...(b.stopping && { stopping: true }),
        ...(b.total && { completed: b.completed, total: b.total }),
        taskId: t.id,
        run: t.run,
        number: t.number,
        title: t.title,
        ownerId: t.ownerId,
        owner: owner.name,
        pid: p.pid,
        elapsedSeconds: p.elapsedSeconds,
        memoryMiB: p.memoryMiB,
        startedAt: sample.sampledAt - p.elapsedSeconds * 1000,
        phase: phase(b, p, sample.sampledAt),
        utilization: p.utilization,
        lastProgressAt: b.lastProgressAt,
      });
    }
    const load = card.utilization
      ? 'busy'
      : foreign || processes?.length || card.usedMiB >= 512
        ? 'allocated'
        : card.utilization === 0 && processes
          ? 'idle'
          : 'unknown';
    return { ...card, load, other: other || undefined, allocations };
  });
  return { kind: 'gpu', sampledAt: sample.sampledAt, disk: sample.disk, cards };
}

// Identical fixed collector locally and over SSH. Data goes via stdin, never a shell expression.
// Inspect only kernel metadata for NVIDIA compute PIDs and their own-user ancestors.
const collector = String.raw`
import csv,json,os,subprocess,shutil
from pathlib import Path

def query(table,fields):
    out=subprocess.check_output(['/usr/bin/nvidia-smi','--query-'+table+'='+fields,'--format=csv,noheader,nounits'],timeout=4,text=True)
    return csv.reader(out.splitlines(),skipinitialspace=True)

def optional(value):
    try: return float(value)
    except ValueError: return None

cards={}
for row in query('gpu','uuid,index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw'):
    uid,index,name,used,total,util,temp,power=row
    cards[uid]=dict(index=int(index),name=name,usedMiB=int(used),totalMiB=int(total),utilization=optional(util),temperatureC=optional(temp),powerWatts=optional(power),processes=[])

def proc(pid):
    root=Path('/proc')/str(pid)
    if root.stat().st_uid!=os.getuid(): raise PermissionError()
    parts=(root/'stat').read_text().rsplit(') ',1)[1].split()
    return dict(pid=pid,startTicks=parts[19]),int(parts[1])

result={}
try:
    result['bootId']=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    hz=os.sysconf('SC_CLK_TCK')
    uptime=float(Path('/proc/uptime').read_text().split()[0])
    for uid,pid,used in query('compute-apps','gpu_uuid,pid,used_memory'):
        card=cards[uid]
        try: info,parent=proc(int(pid))
        except (OSError,ValueError,IndexError):
            # Do not treat a vanished or foreign process as an idle GPU.
            card['foreign']=True
            continue
        ancestors=[]
        while parent>1 and len(ancestors)<16:
            try: anc,parent=proc(parent)
            except (OSError,ValueError,IndexError): break
            ancestors.append(anc)
        if 'processes' in card:
            card['processes'].append(dict(**info,elapsedSeconds=max(0,int(uptime-int(info['startTicks'])/hz)),memoryMiB=optional(used),ancestors=ancestors))
except (subprocess.SubprocessError,OSError,KeyError,ValueError,IndexError):
    for card in cards.values(): card.pop('processes',None)
# Optional driver-specific per-process SM use. A missing sample is never a zero.
if any(c.get('processes') for c in cards.values()):
    try:
        output=subprocess.check_output(['/usr/bin/nvidia-smi','pmon','-c','1','-s','u'],timeout=3,text=True)
        wanted={(c['index'],p['pid']):p for c in cards.values() for p in c.get('processes',[])}
        for line in output.splitlines():
            cols=line.split()
            if len(cols)<4 or not all(cols[k].isdigit() for k in (0,1,3)): continue
            p=wanted.get((int(cols[0]),int(cols[1])))
            if p and proc(p['pid'])[0]['startTicks']==p['startTicks']:
                p['utilization']=int(cols[3])
    except (subprocess.SubprocessError,OSError,ValueError,IndexError): pass
try:
    disk=shutil.disk_usage(diskPath)
    result['disk']=dict(total=disk.total,available=disk.free)
except OSError: pass
print(json.dumps(dict(**result,cards=list(cards.values()))))
`;

export function collectionCommand(ssh?: string) {
  const py = ['/usr/bin/python3', '-I', '-B', '-'];
  if (!ssh) return { bin: py[0]!, args: py.slice(1) };
  if (!validHost(ssh)) throw new Fault('invalid_monitor_catalog');
  return {
    bin: '/usr/bin/ssh',
    args: [
      '-T',
      '-oBatchMode=yes',
      '-oStrictHostKeyChecking=yes',
      '-oForwardAgent=no',
      '-oClearAllForwardings=yes',
      '-oPermitLocalCommand=no',
      '-oForwardX11=no',
      '-oControlPath=none',
      '-oConnectTimeout=10',
      '--',
      ssh,
      ...py,
    ],
  };
}
export function validHost(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !isIP(value) &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(value) &&
    value !== 'local'
  );
}
export function collectorScript(disk: string) {
  return 'diskPath=' + JSON.stringify(disk) + '\n' + collector;
}
export async function collect(ssh: string | undefined, disk: string, signal: AbortSignal) {
  const { bin, args } = collectionCommand(ssh);
  const result = promisify(execFile)(bin, args, {
    signal,
    timeout: 19_000,
    killSignal: 'SIGKILL',
    maxBuffer: 262144,
    encoding: 'utf8',
    env: { LANG: 'C', PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
  });
  // The child can exit on a failed connection before it reads the script.
  result.child.stdin!.on('error', () => result.child.kill());
  result.child.stdin!.end(collectorScript(disk));
  const { stdout } = await result;
  return gpuSample({ ...JSON.parse(stdout), sampledAt: Date.now() });
}
