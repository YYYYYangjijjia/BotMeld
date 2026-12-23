import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { Fault, inputText } from '../common.ts';
import { fields } from '../work/model.ts';
import type { WorkService } from '../work/service.ts';
import { sshLaunches, type LaunchMatch } from './ssh-gpu.ts';

type Identity = { pid: number; startTicks: string };
type Process = Identity & {
  elapsedSeconds: number;
  memoryMiB?: number;
  utilization?: number;
  inactiveSince?: number;
  ancestors?: Identity[];
  // A per-sample association, never a control handle for the remote process.
  relay?: Binding;
};
type Account = { name?: string; login?: boolean };
// Public process measurements carry no PID, command line or process ancestry.
type Usage = { username?: string; memoryMiB?: number; elapsedSeconds?: number };
type ProcessReading = Usage & { memoryPercent?: number };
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
  // A local engine process may serve several successive turns.
  localTurns?: Map<number, string>;
  bootId?: string;
  disk?: { total: number; available: number };
  cards: (Metrics & { processes?: Process[]; foreign?: boolean; accounts?: Account[]; unlinked?: Usage[] })[];
};
export type Binding = Identity & {
  stopping?: boolean;
  completed?: number;
  total?: number;
  host: string;
  bootId: string;
  taskId?: string;
  run?: number;
  memberId?: string;
  turnId?: string;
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
type Activity = {
  projectId?: string;
  project?: string;
  owner: string;
  ownerId: string;
  taskId?: string;
  run?: number;
  number?: number;
  title?: string;
};
type CardActivity = Activity & { processes: ProcessReading[] };
type PublicCard = Metrics & {
  load: 'busy' | 'idle' | 'allocated' | 'unknown';
  other?: boolean;
  allocations: Allocation[];
  accounts?: Account[];
  activities?: CardActivity[];
  unlinked?: ProcessReading[];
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
function processSample(raw: unknown, relays?: Map<Process, unknown>): Process {
  fields(raw, [
    'pid',
    'startTicks',
    'elapsedSeconds',
    'memoryMiB',
    'ancestors',
    'utilization',
    ...(relays ? ['relay'] : []),
  ]);
  const { ancestors } = raw;
  if (ancestors !== undefined && (!Array.isArray(ancestors) || ancestors.length > 16)) return invalid();
  const process: Process = {
    ...identity(raw),
    elapsedSeconds: integer(raw.elapsedSeconds),
    utilization: metric(raw.utilization, 0, 100),
    memoryMiB: raw.memoryMiB == null ? undefined : integer(raw.memoryMiB),
    ancestors: ancestors?.map((entry: unknown) => {
      fields(entry, ['pid', 'startTicks']);
      return identity(entry);
    }),
  };
  if (raw.relay !== undefined) relays?.set(process, raw.relay);
  return process;
}
function username(name: unknown) {
  if (name !== undefined && (typeof name !== 'string' || !/^[\p{L}\p{M}\p{N}_.@$+\\-]{1,128}$/u.test(name)))
    return invalid();
  return name;
}
function accounts(raw: unknown) {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length > 128) return invalid();
  const result = new Map<string, Account>();
  for (const entry of raw) {
    fields(entry, ['name', 'login']);
    const name = username(entry.name),
      login = entry.login;
    if (login !== undefined && typeof login !== 'boolean') return invalid();
    const key = name ?? '';
    result.set(key, { name, login: login === true || result.get(key)?.login || undefined });
  }
  return [...result.values()].sort(
    (a, b) => Number(!!b.login) - Number(!!a.login) || (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff'),
  );
}
export function gpuSample(body: unknown, launches?: LaunchMatch): Sample {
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
  const relays = launches ? new Map<Process, unknown>() : undefined;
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
      'accounts',
      'unlinked',
    ]);
    const { processes, unlinked } = raw;
    const name = inputText(raw.name, 80).trim();
    const index = raw.index === undefined ? ordinal : integer(raw.index);
    const usedMiB = integer(raw.usedMiB);
    const totalMiB = integer(raw.totalMiB, 1);
    if (seen.has(index) || /[\p{C}]/u.test(name) || usedMiB > totalMiB || raw.utilization === undefined)
      return invalid();
    seen.add(index);
    if (processes !== undefined && (!Array.isArray(processes) || processes.length > 128)) return invalid();
    if (unlinked !== undefined && (!Array.isArray(unlinked) || unlinked.length > 128)) return invalid();
    if (raw.foreign !== undefined && typeof raw.foreign !== 'boolean') return invalid();
    const parsed = processes?.map((p: unknown) => processSample(p, relays));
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
      accounts: accounts(raw.accounts),
      unlinked: unlinked?.map((row: unknown) => {
        fields(row, ['username', 'memoryMiB', 'elapsedSeconds']);
        const elapsedSeconds = row.elapsedSeconds == null ? undefined : integer(row.elapsedSeconds);
        if (elapsedSeconds !== undefined && elapsedSeconds > sampledAt / 1000) return invalid();
        return {
          username: username(row.username),
          memoryMiB: row.memoryMiB == null ? undefined : integer(row.memoryMiB),
          elapsedSeconds,
        };
      }),
      foreign: raw.foreign === true,
    };
  });
  if (relays?.size && launches) {
    const matches = launches.match([...relays.values()]);
    let i = 0;
    for (const p of relays.keys()) p.relay = matches[i++];
  }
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

function attribution(work: WorkService, b: Binding, projectId?: string) {
  const ledger = work.ledger;
  const task = b.taskId ? ledger.findTask(b.taskId) : undefined;
  if (
    b.taskId &&
    (!task || task.run !== b.run || task.stale || task.status === 'cancelled' || task.status === 'accepted')
  )
    return;
  const id = task?.ownerId ?? b.memberId;
  const owner = id && ledger.lookup(id);
  if (!owner || owner.archived || owner.departure === 'left') return;
  const scope = task?.scope ?? owner.scope;
  if (projectId && (scope.kind !== 'project' || scope.id !== projectId)) return;
  if (task ? !ledger.visible(owner, task) : ledger.removedScope(scope)) return;
  const project = scope.kind === 'project' ? ledger.project(scope.id) : undefined;
  const activity: Activity = {
    projectId: project?.id,
    project: project?.name,
    owner: owner.name,
    ownerId: owner.id,
    taskId: task?.id,
    run: task?.run,
    number: task?.number,
    title: task?.title,
  };
  return { task, activity };
}

// Never forward raw processes, GPU UUIDs, SSH aliases, boot IDs or filesystem locations.
// Resolve against live task state on every read, including cached samples after revocation.
export function projectSample(
  sample: Sample,
  work: WorkService,
  host: string,
  projectId?: string,
  jobs: Binding[] = [],
  overview = false,
): PublicSample {
  const lookup = new Map<string, Binding>();
  const details = !!projectId || overview;
  const resolved = new Map<Binding, ReturnType<typeof attribution>>();
  if (details && sample.bootId) {
    for (const b of jobs) {
      if (b.host !== host || b.bootId !== sample.bootId) continue;
      if (b.turnId && sample.localTurns?.get(b.pid) !== b.turnId) continue;
      lookup.set(b.pid + '/' + b.startTicks, b);
    }
  }
  const cards = sample.cards.map(({ processes, foreign, accounts, unlinked, ...card }): PublicCard => {
    const allocations: Allocation[] = [];
    const activities = new Map<string, CardActivity>();
    const login = accounts?.find((a) => a.login)?.name;
    const usage = ({ memoryMiB, elapsedSeconds }: Usage, username?: string): ProcessReading => ({
      username,
      memoryMiB,
      elapsedSeconds,
      memoryPercent: memoryMiB === undefined ? undefined : (memoryMiB / card.totalMiB) * 100,
    });
    const standalone = overview ? (unlinked?.map((p) => usage(p, p.username)) ?? []) : [];
    let other = !!foreign || !!unlinked?.length;
    for (const p of processes ?? []) {
      const linked = p.relay;
      const b =
        [p, ...(p.ancestors ?? [])].map((a) => lookup.get(a.pid + '/' + a.startTicks)).find(Boolean) ??
        (details && sample.bootId && linked
          ? jobs.find(
              (j) =>
                j.host === 'local' &&
                j.bootId === linked.bootId &&
                j.pid === linked.pid &&
                j.startTicks === linked.startTicks &&
                j.turnId === linked.turnId &&
                j.memberId === linked.memberId &&
                j.taskId === linked.taskId &&
                j.run === linked.run,
            )
          : undefined);
      if (b && !resolved.has(b)) resolved.set(b, attribution(work, b, projectId));
      const entry = b && resolved.get(b);
      if (!b || !entry) {
        other = true;
        if (overview) standalone.push(usage(p, login));
        continue;
      }
      const { task: t, activity } = entry;
      // One task can have multiple processes and span several GPUs. Do not
      // append rows to the attribution cached across cards.
      const key = t?.id ?? activity.ownerId;
      const group: CardActivity = activities.get(key) ?? { ...activity, processes: [] };
      group.processes.push(usage(p, login));
      activities.set(key, group);
      // Overview and SSH correlations carry summaries only, never process IDs.
      if (!projectId || !t || b.host !== host) continue;
      allocations.push({
        ...(t.status === 'paused' && { workerPaused: true }),
        ...(b.stopping && { stopping: true }),
        ...(b.total && { completed: b.completed, total: b.total }),
        taskId: t.id,
        run: t.run,
        number: t.number,
        title: t.title,
        ownerId: t.ownerId,
        owner: activity.owner,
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
      : foreign || processes?.length || accounts?.length || unlinked?.length || card.usedMiB >= 512
        ? 'allocated'
        : card.utilization === 0 && processes
          ? 'idle'
          : 'unknown';
    return {
      ...card,
      load,
      other: other || undefined,
      allocations,
      ...(details && { accounts, activities: [...activities.values()] }),
      ...(standalone.length && { unlinked: standalone }),
    };
  });
  return { kind: 'gpu', sampledAt: sample.sampledAt, disk: sample.disk, cards };
}

// Identical fixed collector locally and over SSH. Data goes via stdin, never a shell expression.
// Other users contribute just their name, device memory and elapsed time.
const collector = String.raw`
import csv,json,os,subprocess,shutil,pwd,hashlib,unicodedata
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
    cards[uid]=dict(index=int(index),name=name,usedMiB=int(used),totalMiB=int(total),utilization=optional(util),temperatureC=optional(temp),powerWatts=optional(power),processes=[],accounts=[],unlinked=[])

# Cache lookups for this sample, not across accounts or node reboots.
users={}
def account(pid):
    with (Path('/proc')/pid/'status').open('rb') as f:
        uid=int(next(line for line in f if line.startswith(b'Uid:')).split()[2])
    if uid not in users:
        item=dict(login=uid==os.geteuid())
        try:
            name=pwd.getpwuid(uid).pw_name
            if 0<len(name)<=128 and all(c.isalnum() or unicodedata.category(c).startswith('M') or c in '_.@$+\\-' for c in name):
                item['name']=name
        except (KeyError,OSError,OverflowError): pass
        users[uid]=item
    return users[uid]

def relay(info,parent):
    if not nonce or parent<=1: return
    try:
        if (Path('/proc')/str(parent)/'comm').read_text().strip() not in ('sshd','sshd-session'): return
        with (Path('/proc')/str(info['pid'])/'cmdline').open('rb') as f:
            args=f.read(16385)
        if not args or len(args)>16384 or proc(info['pid'])!=(info,parent): return
        return [hashlib.sha256(nonce.encode()+args).hexdigest(),uptime-int(info['startTicks'])/hz,info['pid']]
    except (OSError,ValueError,IndexError): return

def elapsed(ticks):
    return max(0,int(uptime-int(ticks)/hz))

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
        if not pid.isascii() or not pid.isdigit() or int(pid)<1:
            card['foreign']=True
            continue
        try: user=account(pid)
        except (OSError,StopIteration,ValueError,IndexError): user={}
        if user not in card['accounts']: card['accounts'].append(user)
        info=None
        if user.get('login'):
            try: info,parent=proc(int(pid))
            except (OSError,ValueError,IndexError): pass
        if info is None:
            # Never inspect this process's command or follow its parent chain.
            # Driver memory and kernel start time can be available independently.
            row=dict(memoryMiB=optional(used))
            if 'name' in user: row['username']=user['name']
            try:
                ticks=(Path('/proc')/pid/'stat').read_bytes().rsplit(b') ',1)[1].split()[19]
                row['elapsedSeconds']=elapsed(ticks)
            except (OSError,ValueError,IndexError): pass
            card['unlinked'].append(row)
            card['foreign']=True
            continue
        ancestors=[]
        link=relay(info,parent)
        while parent>1 and len(ancestors)<16:
            try: anc,parent=proc(parent)
            except (OSError,ValueError,IndexError): break
            ancestors.append(anc)
            if not link: link=relay(anc,parent)
        if 'processes' in card:
            item=dict(**info,elapsedSeconds=elapsed(info['startTicks']),memoryMiB=optional(used),ancestors=ancestors)
            if link: item['relay']=link
            card['processes'].append(item)
except (subprocess.SubprocessError,OSError,KeyError,ValueError,IndexError):
    for card in cards.values():
        card.pop('processes',None)
        card.pop('accounts',None)
        card.pop('unlinked',None)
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
export function collectorScript(disk: string, nonce = '') {
  return 'diskPath=' + JSON.stringify(disk) + '\nnonce=' + JSON.stringify(nonce) + '\n' + collector;
}
export async function collect(ssh: string | undefined, disk: string, signal: AbortSignal, jobs?: Binding[]) {
  const { bin, args } = collectionCommand(ssh);
  const launches = ssh && jobs?.length ? await sshLaunches(ssh, jobs, signal) : undefined;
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
  result.child.stdin!.end(collectorScript(disk, launches?.nonce));
  const { stdout } = await result;
  return gpuSample({ ...JSON.parse(stdout), sampledAt: Date.now() }, launches);
}
