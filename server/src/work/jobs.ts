import { inspectOperation } from '../service-host.ts';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { digest, Fault, inputText, record, safeId, type Dict } from '../common.ts';
import { localTool } from './tools.ts';
import { fields, localId, oneOf, positive, remoteKey, sameScope, type Member, type Task } from './model.ts';
import { needsHuman, projectRun } from './approval.ts';
import type { LocalTool } from '../codex/requests.ts';
import type { WorkService } from './service.ts';
import type { Harness } from '../harness.ts';
import {
  experiment,
  linuxRunner,
  type JobNode,
  type Operation,
  type Profile,
  type Runner,
} from './job-runner.ts';

type Phase = 'waiting' | 'initializing' | 'transition' | 'computing';
type Status = 'starting' | 'running' | 'unknown' | 'failed' | 'cancelled' | 'succeeded';
type Observation = {
  status: Status;
  started?: number;
  pid?: number;
  startTicks?: string;
  bootId?: string;
  finished?: number;
  exitCode?: number;
  completed?: number;
  total?: number;
  phase?: Phase;
};
type Job = Observation & {
  id: string;
  taskId: string;
  run: number;
  worker: string;
  owner: string;
  projectId: string;
  hash: string;
  host: string;
  nodeId?: string;
  launchHash?: string;
  stopRequestedAt?: number;
  watch?: { id: string; version: number; completed?: number; phase?: Phase; at?: number };
  reviewId?: string;
  reviewNote?: string;
  afterStop?: string;
  created: number;
  checked?: number;
  lastProgressAt?: number;
  wakeAt?: number;
  boardAfter?: number;
  misses?: number;
  notified?: boolean;
  events: { at: number; status: Status }[];
};
const done = (j: Observation) => ['failed', 'cancelled', 'succeeded'].includes(j.status);
const int = (x: unknown, min = 0): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= min;
const unknown: Observation = { status: 'unknown' };

function observation(x: unknown): Observation {
  if (!record(x) || !int(x.started, 1)) return unknown;
  const data: Observation = { started: x.started, status: 'running' };
  if (x.status !== 'running') {
    if (
      !['failed', 'cancelled', 'succeeded'].includes(String(x.status)) ||
      !int(x.finished, 1) ||
      !int(x.exitCode, -255) ||
      x.exitCode > 255 ||
      (x.status === 'succeeded') !== (x.exitCode === 0 && x.status !== 'cancelled')
    )
      return unknown;
    data.status = x.status as Status;
    data.finished = x.finished;
    data.exitCode = x.exitCode;
  }
  if (
    int(x.pid, 1) &&
    typeof x.bootId === 'string' &&
    /^[\da-f-]{36}$/i.test(x.bootId) &&
    typeof x.startTicks === 'string' &&
    /^\d{1,22}$/.test(x.startTicks)
  ) {
    data.pid = x.pid;
    data.bootId = x.bootId;
    data.startTicks = x.startTicks;
  } else if (!done(data)) return unknown;
  const p = x.progress;
  if (record(p)) {
    if (int(p.completed) && int(p.total, 1) && p.completed <= p.total) {
      data.completed = p.completed;
      data.total = p.total;
    }
    if (
      typeof p.phase === 'string' &&
      ['initializing', 'transition', 'computing', 'waiting'].includes(p.phase)
    )
      data.phase = p.phase as Phase;
  }
  return data;
}

export type JobOptions = { profiles?: Profile[]; runner?: Runner; nodes?: JobNode[] };
export class BackgroundJobs {
  protection?: import('../protected-services.ts').Protection;
  private readonly work: WorkService;
  private readonly clock: () => number;
  private readonly schedule: () => void;
  private readonly runner: Runner;
  private readonly profiles: Profile[];
  private readonly defaults: JobNode[];
  registeredNodes?: () => JobNode[];
  nodeAccess?: (node: JobNode) => { name: string; revision: string } | undefined;
  private readonly harness?: Harness;
  private readonly busy = new Map<string, Promise<void>>();
  private closing = false;
  constructor(
    work: WorkService,
    clock: () => number,
    schedule: () => void,
    harness?: Harness,
    options: JobOptions = {},
  ) {
    this.work = work;
    this.clock = clock;
    this.schedule = schedule;
    this.harness = harness;
    this.runner = options.runner ?? linuxRunner();
    this.profiles = options.profiles ?? [];
    this.defaults = options.nodes ?? [];
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS work_jobs(id TEXT PRIMARY KEY,task TEXT,op TEXT,pending INTEGER,data TEXT,UNIQUE(task,op)); CREATE INDEX IF NOT EXISTS jobs_pending ON work_jobs(pending)',
    );
  }
  private get db() {
    return this.work.ledger.db;
  }
  private get(id?: string): Job | undefined {
    if (!id) return;
    const row = this.db.prepare('SELECT data FROM work_jobs WHERE id=?').get(id);
    if (row) return JSON.parse(String(row.data));
  }
  // Reserve capacity while a launch is under review. A later wait or
  // unreviewed launch cannot consume the slot promised by the approval.
  private atCapacity() {
    const row = this.db.prepare(
      `SELECT (SELECT count(*) FROM work_jobs WHERE pending=1) +
              (SELECT count(*) FROM request_records WHERE phase IN ('open','received')
               AND json_type(data,'$.request.job')='object') AS slots`,
    ).get()!;
    return Number(row.slots) >= 16;
  }
  private active(): Job[] {
    return this.db
      .prepare('SELECT data FROM work_jobs WHERE pending=1')
      .all()
      .map((row) => JSON.parse(String(row.data)));
  }
  pendingForWorker(workerId: string) {
    return !!this.db.prepare("SELECT 1 FROM work_jobs WHERE pending=1 AND json_extract(data,'$.worker')=?").get(workerId);
  }
  pending(t?: Task) {
    return (
      !!t?.jobId &&
      !!this.db.prepare('SELECT 1 FROM work_jobs WHERE task=? AND id=? AND pending=1').get(t.id, t.jobId)
    );
  }
  // Defaults and Bot registrations both require a live node grant.
  // Resolve at use time, including the recheck before starting an assigned job.
  private get nodes() {
    const registered = this.registeredNodes?.() ?? [];
    if (!registered.length) return this.defaults;
    return [...this.defaults.filter(n => !registered.some(r =>
      r.nodeId === n.nodeId && r.projectId === n.projectId)), ...registered];
  }
  rootInUse(host: string, project: string, root: string) {
    return [...this.defaults, ...(this.registeredNodes?.() ?? [])].some(n =>
      n.host === host && n.projectId !== project &&
      (n.root === root || n.root.startsWith(root + '/') || root.startsWith(n.root + '/')));
  }
  // File authorizations and job launch rights are checked separately.
  hasFileRoot(project: string) {
    return this.nodes.some((n) => n.projectId === project);
  }
  nodeRoots(nodeId: string, host: string, overrides: {key: string; root?: string | null}[] = []) {
    // Monitor pages already read this node's config. Avoid re-reading every
    // other monitor for every row in a polling response.
    const roots = new Map(this.defaults.filter(n => n.nodeId === nodeId && n.host === host)
      .map(n => [n.projectId, n.root]));
    for (const w of overrides) {
      if (w.root === null) roots.delete(w.key);
      else if (w.root) roots.set(w.key, w.root);
    }
    return [...roots].flatMap(([projectId, root]) => this.work.ledger.removed(projectId) ? [] : [{projectId, root}]);
  }
  fileNodes(project: string) {
    return this.nodes.flatMap((node) => {
      const grant = node.projectId === project && this.nodeAccess?.(node);
      return grant ? [{ ...node, name: grant.name, version: digest([node, grant.revision]) }] : [];
    });
  }
  available(owner: Member) {
    if (
      owner.role !== 'bot' ||
      owner.quick ||
      !this.harness?.allowsJob(owner, owner) ||
      !this.harness.effective(owner).network
    )
      return [];
    return this.nodes.flatMap((n) => {
      if (n.projectId !== remoteKey(owner.scope)) return [];
      const grant = this.nodeAccess?.(n);
      return grant ? [{ nodeId: n.nodeId, name: grant.name, root: n.root }] : [];
    });
  }
  authorize(t: Task, owner: Member, input: unknown) {
    if (
      !record(input) ||
      owner.id !== t.ownerId ||
      !sameScope(owner.scope, t.scope) ||
      t.routine ||
      !this.available(owner).some((x) => x.nodeId === input.nodeId)
    )
      throw new Fault('job_forbidden', 403);
    const node = this.nodes.find((n) => n.projectId === remoteKey(t.scope) && n.nodeId === input.nodeId)!;
    t.experiment = experiment(input, node, this.nodeAccess!(node)!.revision);
  }
  private authorizedNode(t: Task, worker: Member) {
    const spec = t.experiment;
    const node = this.nodes.find((n) => n.projectId === remoteKey(t.scope) && n.nodeId === spec?.nodeId);
    const grant = node && this.nodeAccess?.(node);
    const owner = this.work.ledger.member(t.ownerId);
    if (
      !spec ||
      !node ||
      !grant ||
      digest([node, grant.revision]) !== spec.grant ||
      !this.harness?.allowsJob(worker, owner) ||
      !this.harness.effective(worker).network ||
      !this.harness.effective(owner).network ||
      !sameScope(owner.scope, t.scope)
    )
      return;
    return node;
  }
  // Commit the stop intent in the work-command transaction. Only a sweep after
  // commit can contact the host. The client never supplies a host or PID.
  requestStop(t: Task, jobId: string, afterStop?: string) {
    const j = this.get(t.jobId);
    if (!j || j.id !== jobId || j.wakeAt || done(j) || !this.pending(t) || !this.valid(j))
      throw new Fault('job_unavailable', 409);
    if (j.stopRequestedAt) return;
    j.stopRequestedAt = this.clock();
    j.afterStop = afterStop;
    delete j.reviewNote;
    delete j.watch;
    delete j.reviewId;
    j.checked = undefined;
    this.save(j);
    this.work.ledger.record(t, 'job_stop_requested', { jobId: j.id });
  }
  // An owner can ask for one follow-up, never an automatic stop. The condition
  // lives on the job so the same supervisor can be observed across restarts.
  watch(t: Task, id: string, c: Dict) {
    const j = this.get(t.jobId);
    if (!j || j.id !== c.jobId || done(j) || j.wakeAt || j.stopRequestedAt || !this.valid(j))
      throw new Fault('job_unavailable', 409);
    delete j.reviewId;
    j.reviewNote =
      c.action === 'watch' && c.reviewNote !== undefined ? inputText(c.reviewNote, 600) : undefined;
    if (c.action === 'keep') {
      delete j.watch;
    } else {
      if (
        c.action !== 'watch' ||
        [c.completed, c.phase, c.seconds].filter((v) => v !== undefined).length !== 1
      )
        throw new Fault('invalid_condition', 400);
      const watch: NonNullable<Job['watch']> = { id, version: t.version };
      if (c.completed !== undefined) watch.completed = positive(c.completed);
      if (c.phase !== undefined)
        watch.phase = oneOf(c.phase, ['waiting', 'initializing', 'transition', 'computing'] as const);
      if (c.seconds !== undefined) {
        if (!int(c.seconds, 30) || c.seconds > 86400) throw new Fault('invalid_wait', 400);
        watch.at = this.clock() + c.seconds * 1000;
      }
      j.watch = watch;
    }
    this.save(j);
    this.work.ledger.record(t, j.watch ? 'job_watch' : 'job_keep', { jobId: j.id });
  }
  // Facts for deciding whether to interrupt. A count is not proof that
  // outputs were saved. A local supervisor cannot attest to a remote child.
  feedback(t: Task) {
    const job = this.summary(t);
    const pending = this.pending(t);
    const live = job && this.get(job.id);
    return {
      taskId: t.id,
      version: t.version,
      taskStatus: t.status,
      // A reminder for the assigning Bot. Never interpret a note as a stop condition.
      reviewNote: live?.reviewNote,
      job,
      pending,
      progress: t.progress,
      checkpoint: t.checkpoint,
      supervision: !job
        ? 'none'
        : job.wakeAt
          ? 'timer'
          : job.host === 'local' && !job.nodeId
            ? 'local'
            : 'remote',
      state: !job
        ? 'none'
        : done(job)
          ? 'exited'
          : job.wakeAt
            ? 'timer'
            : job.stopRequestedAt
              ? 'stop_requested'
              : job.status,
      options: job?.canStop ? ['keep', 'watch', 'stop'] : ['status'],
    };
  }
  private conflict(t: Task) {
    const j = this.get(t.jobId)!;
    const canNotify = !j.wakeAt && !done(j) && !j.stopRequestedAt && !j.watch && !!this.valid(j);
    if (canNotify) {
      const l = this.work.ledger;
      l.store.transaction(() => {
        // At most one owner notification for this job and instruction version.
        const requestId = localId('switch', j.id, t.version);
        l.post(t, 'exception', j.owner, j.worker, { reason: 'job_conflict', requestId });
      });
      this.schedule();
    }
    return { ...this.feedback(t), launched: false, outcome: 'existing_job', finishTurn: true };
  }
  reviewPending(t: Task, reason: string, id?: string) {
    const j = this.get(t.jobId);
    if (!id || !j || done(j) || j.stopRequestedAt || !this.valid(j)) return false;
    return reason === 'job_conflict'
      ? !j.watch && id === localId('switch', j.id, t.version)
      : j.reviewId === id;
  }
  resume(t: Task) {
    if (!this.pending(t)) return false;
    const j = this.get(t.jobId)!;
    if (!j.wakeAt && !done(j)) {
      j.checked = undefined;
      this.save(j);
    }
    return true;
  }
  summary(t: Task) {
    const job = this.get(t.jobId);
    if (!job || job.taskId !== t.id || job.worker !== t.executorId || t.stale) return;
    const {
      id,
      status,
      host,
      pid,
      started,
      finished,
      exitCode,
      completed,
      total,
      phase,
      created,
      lastProgressAt,
      wakeAt,
      events,
    } = job;
    return {
      id,
      status,
      host: job.nodeId ?? host,
      nodeId: job.nodeId,
      checked: job.checked,
      watch: job.watch,
      afterStop: job.afterStop,
      stopRequestedAt: job.stopRequestedAt,
      canStop: !job.wakeAt && !done(job) && !job.stopRequestedAt && !!this.valid(job),
      pid,
      started,
      finished,
      exitCode,
      completed,
      total,
      phase,
      created,
      lastProgressAt,
      wakeAt,
      events,
    };
  }
  bindings(projectId?: string) {
    return this.active().flatMap((j) => {
      if (
        (projectId !== undefined && j.projectId !== projectId) ||
        j.status !== 'running' ||
        !j.pid ||
        !j.startTicks ||
        !j.bootId ||
        !j.checked ||
        this.clock() - j.checked > 60_000 ||
        !this.valid(j)
      )
        return [];
      return [
        {
          taskId: j.taskId,
          run: j.run,
          host: j.host,
          pid: j.pid,
          startTicks: j.startTicks,
          bootId: j.bootId,
          stopping: !!j.stopRequestedAt,
          completed: j.completed,
          total: j.total,
          phase: j.phase,
          lastProgressAt: j.lastProgressAt,
        },
      ];
    });
  }
  private valid(j: Job) {
    const l = this.work.ledger,
      t = l.findTask(j.taskId);
    const owner = l.lookup(j.owner),
      worker = l.lookup(j.worker);
    if (
      !t ||
      t.stale ||
      t.jobId !== j.id ||
      t.run !== j.run ||
      remoteKey(t.scope) !== j.projectId ||
      t.executorId !== j.worker ||
      t.ownerId !== j.owner ||
      !worker ||
      !owner ||
      t.status === 'cancelled' ||
      t.status === 'accepted' ||
      !l.visible(worker, t) ||
      !l.visible(owner, t)
    )
      return;
    return t;
  }
  private scriptPlan(m: Member, t: Task, command: string) {
    const owner = this.work.ledger.member(t.ownerId);
    const policy = this.harness?.jobPolicy(m, owner);
    const cwd = this.work.files.workspace(t.scope);
    if (
      !policy ||
      t.assignedBy !== owner.id ||
      t.experiment ||
      t.routine ||
      t.stop ||
      !projectRun(cwd, command)
    )
      return;
    const [bin, script, ...rest] = command.trim().split(/ +/);
    // One-shot permission is for one inspectable script, never a shell,
    // an inline expression or a package manager's indirect entry point.
    if (
      !script ||
      rest.length ||
      !['python', 'python3', 'node'].includes(bin!) ||
      !/\.(?:py|[cm]?js)$/.test(script)
    )
      return;
    try {
      const fd = openSync(
        resolve(cwd, script),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || st.size > 2 * 1024 * 1024) return;
        const bytes = readFileSync(fd);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const impact=this.protection && inspectOperation(this.protection,{command,cwd,script:bytes.toString()});
        const sensitive = !this.harness?.effective(owner).account &&
          (needsHuman(command) || needsHuman(bytes.toString()));
        return { cwd, sha256, sensitive,impact };
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      if (e instanceof Error && 'code' in e) throw new Fault('job_script_unavailable', 409);
      throw e;
    }
  }
  // Resolve the exact target before showing a decision. Recompute on acceptance
  // to detect a replaced task, script, grant or prior run. An acknowledged rerun
  // uses a fresh operation key and cannot silently reuse a past approval.
  private plan(m: Member, t: Task, a: Dict) {
    if (
      a.action !== 'start' ||
      a.seconds !== undefined ||
      a.boardAfter !== undefined ||
      [a.command, a.profileId, a.delegated].filter((x) => x !== undefined).length !== 1
    )
      throw new Fault('invalid_job', 400);
    const owner = this.work.ledger.member(t.ownerId);
    let host = 'local',
      nodeId: string | undefined,
      command: string,
      launch: NonNullable<Operation['launch']>;
    let hit: ReturnType<typeof inspectOperation> | undefined;
    let needsReview = false,
      sensitive = false;
    if (a.delegated !== undefined) {
      const spec = t.experiment,
        node = this.authorizedNode(t, m);
      if (a.delegated !== true || !node || !spec) throw new Fault('job_forbidden', 403);
      host = node.host;
      nodeId = node.nodeId;
      launch = {
        rootDir: node.root,
        cwd: spec.cwd,
        script: spec.script,
        args: spec.args,
        python: spec.python,
      };
      command = 'Delegated experiment · ' + nodeId + ' · ' + spec.script;
      sensitive = needsHuman([spec.script, ...spec.args].join(' '));
    } else {
      if (t.experiment || t.scope.kind !== 'project') throw new Fault('job_forbidden', 403);
      if (a.command !== undefined) {
        command = inputText(a.command, 1024);
        const script = this.scriptPlan(m, t, command);
        const trusted = this.harness?.allowsJob(m, owner, command);
        if (!script && !trusted) throw new Fault('job_forbidden', 403);
        hit = script?.impact;
        sensitive = !!script?.sensitive;
        needsReview = !trusted || sensitive;
        launch = {
          cwd: script?.cwd ?? this.work.files.workspace(t.scope),
          argv: command.trim().split(/ +/),
          ...(script && { scriptHash: script.sha256 }),
        };
      } else {
        const profile = this.profiles.find((p) => p.projectId === t.scope.id && p.id === a.profileId);
        if (!profile || !this.harness?.allowsJob(m, owner)) throw new Fault('job_forbidden', 403);
        host = profile.host;
        launch = { cwd: profile.cwd, argv: profile.argv };
        // Operator profiles can include private arguments. Refer to their stable ID.
        command = 'Registered profile · ' + profile.name + ' (' + profile.id + ')';
        sensitive = needsHuman(profile.argv.join(' '));
      }
    }
    if (!hit && this.protection && 'argv' in launch)
      hit = inspectOperation(this.protection, { argv: launch.argv, command: launch.argv.join(' '), cwd: launch.cwd });
    if (hit && hit.kind !== 'ordinary') {
      needsReview = true;
      if (hit.kind !== 'uncertain') sensitive = true;
    }
    const launchHash = digest([host, 'argv' in launch ? { cwd: launch.cwd, argv: launch.argv } : launch]);
    const row = this.db
      .prepare(
        "SELECT data FROM work_jobs WHERE task=? AND json_extract(data,'$.launchHash')=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(t.id, launchHash);
    const last: Job | undefined = row && JSON.parse(String(row.data));
    if ((last && !done(last)) || (nodeId && t.experiment?.consumed && t.experiment.consumed !== last?.id))
      throw new Fault('job_unconfirmed', 409);
    const policy = this.harness?.jobPolicy(m, owner);
    const repeat = last && {
      id: last.id,
      status: last.status,
      finished: last.finished,
      exitCode: last.exitCode,
    };
    const pin = digest([
      t.id,
      t.version,
      t.run,
      m.id,
      t.ownerId,
      policy?.version,
      host,
      launch,
      t.experiment?.grant,
      hit?.target,
      repeat,
    ]);
    const job =
      needsReview || last
        ? { pin, policy: policy?.version ?? '', reviewable: !!policy?.reviewable && !sensitive, repeat }
        : undefined;
    return { host, nodeId, command, launch, launchHash, job,hit };
  }
  tools(m: Member, current: () => string): LocalTool[] {
    if (m.role !== 'worker' || (m.scope.kind === 'private' && !this.work.ledger.current(m.id)?.experiment)) return [];
    const personal = m.scope.kind === 'private';
    const tool = localTool(
      'work_job',
      personal ? 'Check status first. Start only the assigned remote experiment with delegated=true, taskId, version, key and next. End on finishTurn without work_submit. Your owner can watch or stop this job. Never poll.' :
      'Check status first. existing_job means no second launch. Your owner handles batch changes via work_job. Start the assigned experiment with delegated=true, a fixed profile, or command such as python3 reports/audit.py. A single project script can request one-time review from your assigning Bot even when profiles is empty. No board post needed. wait is a timer only. Use a stable key. On finishTurn end immediately WITHOUT work_submit. Never poll. Reuse a key only for retries. A justified rerun after exit needs a new key and fresh review.',
      {
        action: { type: 'string', enum: personal ? ['list', 'start', 'status'] : ['list', 'start', 'wait', 'status'] },
        taskId: { type: 'string' },
        version: { type: 'integer' },
        key: { type: 'string' },
        delegated: {
          type: 'boolean',
          description: 'Start the assigned experiment. A rerun after exit requires fresh review. No command, profile or other arguments.',
        },
        ...(!personal && {
          profileId: { type: 'string' },
          boardAfter: {
            type: 'integer',
            minimum: 0,
            description: 'Optional board_read cursor. Wake on a new project post or timeout.',
          },
          command: { type: 'string' },
          seconds: { type: 'integer', minimum: 30, maximum: 86400 },
        }),
        next: { type: 'string', description: 'What to verify after waking.' },
      },
      ['action'],
      (args) => this.invoke(m, current(), args),
    );
    tool.reviewJob = (args) => {
      if (args.action !== 'start') return;
      fields(args, ['action', 'taskId', 'version', 'key', 'next', 'command', 'profileId', 'delegated']);
      const turn = current(),
        t = this.work.execution(m, turn),
        l = this.work.ledger;
      const key = safeId(args.key);
      inputText(args.next, 600);
      if (
        t.id !== args.taskId ||
        t.version !== args.version ||
        l.deliveredVersion(l.delivery(turn)!, turn) !== t.version
      )
        throw new Fault('stale_execution', 409);
      if (this.db.prepare('SELECT 1 FROM work_jobs WHERE task=? AND op=?').get(t.id, key)) return;
      if (this.pending(t)) return; // invoke returns status without requesting script approval
      if (
        t.status !== 'running' ||
        t.routine ||
        t.stop ||
        this.closing ||
        this.atCapacity() ||
        t.pendingQuestions.length ||
        this.work.draining ||
        t.parkAt ||
        !l.visible(m, t) ||
        !l.visible(l.member(t.ownerId), t)
      )
        throw new Fault('job_unavailable', 409);
      const plan = this.plan(m, t, args);
      if (!plan.job) return;
      const { job } = plan;
      const last = job.repeat;
      const original = { ...args };
      return {
        request: {
          kind: 'approval',
          operation: 'command',
          command: plan.command,
          cwd: plan.launch.cwd,
          job,
          choices: ['decline', 'accept'],
          ...(plan.hit && !['ordinary', 'uncertain'].includes(plan.hit.kind) && { humanOnly: true as const }),
          detail: (plan.hit?.reason??'') + (last
            ? '上次作业已结束（' +
              last.status +
              '，退出码 ' +
              last.exitCode +
              '）。批准后将重新运行一次，可能重复写入结果。 / Run this job again once. Outputs may be overwritten.'
            : '仅批准本次后台作业，以服务器账号运行。 / Run once as the server account.'),
        },
        accept: (id) => this.invoke(m, turn, original, { id, pin: job.pin }),
      };
    };
    return [tool];
  }
  private invoke(m: Member, turn: string, a: Dict, reviewed?: { id: string; pin: string }) {
    const l = this.work.ledger,
      t = this.work.execution(m, turn);
    if (
      t.routine ||
      !sameScope(m.scope, t.scope) ||
      (t.scope.kind === 'private' && (!t.experiment || a.action === 'wait')) ||
      !l.visible(m, t) ||
      !l.visible(l.member(t.ownerId), t)
    )
      throw new Fault('job_forbidden', 403);
    const profiles = this.profiles.filter((p) => p.projectId === remoteKey(t.scope));
    if (a.action === 'list' || a.action === 'status')
      return {
        profiles: (this.harness?.allowsJob(m, l.member(t.ownerId)) ? profiles : []).map(
          ({ id, name, host }) => ({ id, name, host }),
        ),
        ...(!t.experiment &&
          this.harness?.jobPolicy(m, l.member(t.ownerId)) && {
            localScript:
              'Even without profiles, start with command="python3 path/to/script.py" or "node path/to/script.js" to request one-time review. No inline commands, flags or shell. A board post cannot grant permission.',
          }),
        job: this.summary(t),
        experiment: t.experiment && {
          nodeId: t.experiment.nodeId,
          script: t.experiment.script,
          launched: !!t.experiment.consumed,
          available: !!this.authorizedNode(t, m),
        },
        maintenance: this.work.draining,
      };
    if (
      t.id !== a.taskId ||
      t.version !== a.version ||
      l.deliveredVersion(l.delivery(turn)!, turn) !== t.version
    )
      throw new Fault('stale_execution', 409);
    const key = safeId(a.key);
    const keyParts = [a.action, a.profileId, a.command, a.seconds, a.boardAfter, a.next];
    const hash = digest(a.delegated === undefined ? keyParts : [...keyParts, a.delegated]);
    const prior = this.db.prepare('SELECT data FROM work_jobs WHERE task=? AND op=?').get(t.id, key);
    if (prior) {
      const job = JSON.parse(String(prior.data)) as Job;
      if (job.hash !== hash || job.worker !== m.id || job.id !== t.jobId)
        throw new Fault('job_key_conflict', 409);
      return { job: this.summary(t), finishTurn: this.pending(t) };
    }
    if (this.pending(t)) return this.conflict(t);
    if (
      this.closing ||
      this.work.draining ||
      t.parkAt ||
      (reviewed
        ? t.pendingQuestions.length !== 1 || t.pendingQuestions[0] !== reviewed.id
        : t.pendingQuestions.length) ||
      (!reviewed && this.atCapacity()) ||
      t.status !== (reviewed ? 'waiting' : 'running')
    )
      throw new Fault('job_unavailable', 409);
    const next = inputText(a.next, 600);
    const now = this.clock();
    let host = 'local',
      launch: Operation['launch'],
      wakeAt: number | undefined;
    const boardAfter = a.boardAfter;
    if (
      boardAfter !== undefined &&
      (a.action !== 'wait' || !int(boardAfter) || boardAfter > l.store.latest())
    )
      throw new Fault('invalid_cursor', 409);
    let nodeId: string | undefined;
    let launchHash: string | undefined;
    if (a.action === 'wait') {
      if (
        a.delegated !== undefined ||
        a.command !== undefined ||
        a.profileId !== undefined ||
        !int(a.seconds, 30) ||
        a.seconds > 86400
      )
        throw new Fault('invalid_wait', 400);
      wakeAt = now + a.seconds * 1000;
    } else {
      const plan = this.plan(m, t, a);
      if (reviewed ? plan.job?.pin !== reviewed.pin : !!plan.job)
        throw new Fault(reviewed ? 'job_approval_changed' : 'job_approval_required', 409);
      ({ host, launch, nodeId, launchHash } = plan);
    }
    const id = 'job_' + randomBytes(16).toString('hex');
    const status = wakeAt ? 'running' : 'starting';
    const job: Job = {
      id,
      taskId: t.id,
      worker: m.id,
      owner: t.ownerId,
      projectId: remoteKey(t.scope),
      hash,
      host,
      nodeId,
      launchHash,
      run: t.run,
      status,
      created: now,
      wakeAt,
      boardAfter,
      events: [{ at: now, status }],
    };
    // Reserve before any external operation. A crash here can lose an attempt, never replay it.
    l.store.transaction(() => {
      this.db.prepare('INSERT INTO work_jobs VALUES(?,?,?,1,?)').run(id, t.id, key, JSON.stringify(job));
      t.jobId = id;
      if (nodeId && t.experiment) t.experiment.consumed = id;
      t.checkpoint = {
        at: now,
        version: t.version,
        run: t.run,
        progress: t.progress ?? '',
        next,
        reason: 'job',
      };
      l.record(t, 'job_reserved', { jobId: id });
    });
    if (!wakeAt) this.probe(job, 'start', launch);
    return { job: this.summary(t), finishTurn: true };
  }

  get inFlight() {
    return this.busy.size;
  }
  get count() {
    return this.active().length;
  }
  private save(j: Job, pending = true) {
    this.db
      .prepare('UPDATE work_jobs SET data=?,pending=? WHERE id=?')
      .run(JSON.stringify(j), Number(pending), j.id);
  }
  private probe(j: Job, action: Operation['action'], launch?: Operation['launch']) {
    if (this.busy.has(j.id)) return;
    const expected =
      j.pid && j.bootId && j.startTicks
        ? { pid: j.pid, bootId: j.bootId, startTicks: j.startTicks }
        : undefined;
    const op = { id: j.id, host: j.host, action, launch, expected };
    const result = Promise.resolve()
      .then(() => {
        const task = this.valid(j);
        if (
          action === 'start' &&
          (!task ||
            task.stop ||
            task.status === 'paused' ||
            this.get(j.id)?.stopRequestedAt ||
            (j.nodeId && !this.authorizedNode(task, this.work.ledger.member(j.worker))))
        )
          return { status: 'cancelled', started: j.created, finished: this.clock(), exitCode: -1 };
        return this.runner(op);
      })
      .catch(() => undefined)
      .then((raw) => {
        let data = observation(raw);
        if (j.pid && (data.pid !== j.pid || data.bootId !== j.bootId || data.startTicks !== j.startTicks))
          data = unknown;
        this.observe(j, data);
      })
      .finally(() => this.busy.delete(j.id));
    this.busy.set(j.id, result);
  }
  private observe(j: Job, data: Observation) {
    // Preserve stop and review decisions committed during a host RPC.
    const latest = this.get(j.id);
    if (latest) j = latest;
    const now = this.clock(),
      previous = j.status;
    if (previous !== data.status) j.events = [...j.events.slice(-15), { at: now, status: data.status }];
    const progress =
      (data.completed !== undefined && j.completed !== data.completed) ||
      (data.phase !== undefined && j.phase !== data.phase);
    if (progress) j.lastProgressAt = now;
    j.misses = data.status === 'unknown' ? (j.misses ?? 0) + 1 : 0;
    Object.assign(j, data, { checked: now });
    const l = this.work.ledger;
    l.store.transaction(() => {
      const t = this.valid(j);
      const watch = j.watch;
      if (!t || done(j) || (watch && t.version !== watch.version)) {
        delete j.watch;
        delete j.reviewNote;
        delete j.reviewId;
      } else if (
        watch &&
        t &&
        t.status === 'waiting' &&
        !t.pendingQuestions.length &&
        !t.stop &&
        ((watch.at !== undefined && now >= watch.at) ||
          (watch.completed !== undefined &&
            data.completed !== undefined &&
            data.completed >= watch.completed) ||
          (watch.phase !== undefined && data.phase === watch.phase))
      ) {
        delete j.watch;
        j.reviewId = watch.id;
        l.post(t, 'exception', j.owner, j.worker, { reason: 'job_checkpoint', requestId: watch.id });
      }
      if (t?.status === 'waiting' && !t.pendingQuestions.length && !j.notified && (j.misses ?? 0) >= 6) {
        j.notified = true;
        this.work.board.jobIssue(t,j.id,'unknown');
        l.post(t, 'exception', t.ownerId, j.worker, { reason: 'job_unknown', requestId: j.id });
      }
      if(t && previous!==j.status && j.status==='failed' && !j.stopRequestedAt)
        this.work.board.jobIssue(t,j.id,'failed');
      this.save(j, !!t || !done(j));
      if (t && (previous !== j.status || progress))
        l.record(t, 'job_status', { jobId: j.id, status: j.status });
    });
    this.wake(j);
  }
  private wake(j: Job) {
    if (!done(j) || this.closing || this.work.draining) return;
    const l = this.work.ledger,
      t = this.valid(j);
    if (!t || t.status !== 'waiting' || t.pendingQuestions.length || t.stop) return;
    const s = l.state(l.member(j.worker).sessionId);
    if (
      !s ||
      s.active ||
      s.review ||
      s.recovery ||
      s.paused ||
      s.background ||
      s.queue.length ||
      s.followups?.length
    )
      return;
    l.store.transaction(() => {
      this.save(j, false);
      t.status = 'queued';
      t.run++;
      t.continueFrom = 'job';
      l.record(t, 'job_finished', { jobId: j.id, status: j.status });
      l.post(t, 'brief', j.worker, j.owner);
    });
    this.schedule();
  }
  tick() {
    if (this.closing) return;
    const now = this.clock();
    for (const j of this.active().sort((a, b) => (a.checked ?? 0) - (b.checked ?? 0))) {
      if (this.busy.has(j.id)) continue;
      const valid = this.valid(j);
      if (done(j)) {
        if (valid) this.wake(j);
        else this.save(j, false);
      } else if (j.wakeAt) {
        const changed =
          valid &&
          j.boardAfter !== undefined &&
          this.db
            .prepare(
              `SELECT 1 FROM board_posts WHERE project=? AND live=1 AND seq>?
              AND json_extract(data,'$.receiptOnly') IS NOT 1 LIMIT 1`,
            )
            .get(j.projectId, j.boardAfter);
        if (!valid || changed || now >= j.wakeAt)
          this.observe(j, { status: valid ? 'succeeded' : 'cancelled', finished: now });
      } else if (
        !this.work.draining &&
        this.busy.size < 3 &&
        (!j.checked ||
          now - j.checked >=
            (j.stopRequestedAt || !valid
              ? (j.misses ?? 0) >= 6
                ? 60000
                : 5000
              : (j.misses ?? 0) >= 6
                ? 300_000
                : j.status === 'unknown'
                  ? 30000
                  : 15000))
      ) {
        // If the launch reply was lost, first pin the supervisor receipt.
        this.probe(
          j,
          (!valid || j.stopRequestedAt) && j.pid && j.bootId && j.startTicks ? 'cancel' : 'status',
        );
      }
    }
  }
  async close() {
    this.closing = true;
    await Promise.all(this.busy.values());
  }
}
