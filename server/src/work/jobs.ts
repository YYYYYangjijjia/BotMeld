import { randomBytes } from 'node:crypto';
import { digest, Fault, inputText, record, safeId, type Dict } from '../common.ts';
import { localTool } from './tools.ts';
import type { Member, Task } from './model.ts';
import type { WorkService } from './service.ts';
import type { Harness } from '../harness.ts';
import { linuxRunner, type Operation, type Profile, type Runner } from './job-runner.ts';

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

export type JobOptions = { profiles?: Profile[]; runner?: Runner };
export class BackgroundJobs {
  private readonly work: WorkService;
  private readonly clock: () => number;
  private readonly schedule: () => void;
  private readonly runner: Runner;
  private readonly profiles: Profile[];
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
  private active(): Job[] {
    return this.db
      .prepare('SELECT data FROM work_jobs WHERE pending=1')
      .all()
      .map((row) => JSON.parse(String(row.data)));
  }
  pending(t?: Task) {
    return (
      !!t?.jobId &&
      !!this.db.prepare('SELECT 1 FROM work_jobs WHERE task=? AND id=? AND pending=1').get(t.id, t.jobId)
    );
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
    };
  }
  bindings(projectId: string) {
    return this.active().flatMap((j) => {
      if (
        j.projectId !== projectId ||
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
      t.scope.id !== j.projectId ||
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
  tools(m: Member, current: () => string) {
    if (m.role !== 'worker' || m.scope.kind !== 'project') return [];
    return [
      localTool(
        'work_job',
        'List approved jobs, start one fixed profile or a trusted local script, or wait once (seconds). Use a stable key per operation. On finishTurn end immediately WITHOUT work_submit. The same Worker wakes with the result. Never poll or duplicate a launch.',
        {
          action: { type: 'string', enum: ['list', 'start', 'wait', 'status'] },
          taskId: { type: 'string' },
          version: { type: 'integer' },
          key: { type: 'string' },
          profileId: { type: 'string' },
          boardAfter: {
            type: 'integer',
            minimum: 0,
            description: 'Optional board_read cursor. Wake on a new project post or timeout.',
          },
          command: { type: 'string' },
          seconds: { type: 'integer', minimum: 30, maximum: 86400 },
          next: { type: 'string', description: 'What to verify after waking.' },
        },
        ['action'],
        (args) => this.invoke(m, current(), args),
      ),
    ];
  }
  private invoke(m: Member, turn: string, a: Dict) {
    const l = this.work.ledger,
      t = this.work.execution(m, turn);
    if (
      t.routine ||
      t.scope.kind !== 'project' ||
      m.scope.kind !== 'project' ||
      t.scope.id !== m.scope.id ||
      !l.visible(m, t) ||
      !l.visible(l.member(t.ownerId), t)
    )
      throw new Fault('job_forbidden', 403);
    const profiles = this.profiles.filter((p) => p.projectId === t.scope.id);
    if (a.action === 'list' || a.action === 'status')
      return {
        profiles: (this.harness?.allowsJob(m, l.member(t.ownerId)) ? profiles : []).map(
          ({ id, name, host }) => ({ id, name, host }),
        ),
        job: this.summary(t),
        maintenance: this.work.draining,
      };
    if (
      t.id !== a.taskId ||
      t.version !== a.version ||
      l.deliveredVersion(l.delivery(turn)!, turn) !== t.version
    )
      throw new Fault('stale_execution', 409);
    const key = safeId(a.key);
    const hash = digest([a.action, a.profileId, a.command, a.seconds, a.boardAfter, a.next]);
    const prior = this.db.prepare('SELECT data FROM work_jobs WHERE task=? AND op=?').get(t.id, key);
    if (prior) {
      const job = JSON.parse(String(prior.data)) as Job;
      if (job.hash !== hash || job.worker !== m.id || job.id !== t.jobId)
        throw new Fault('job_key_conflict', 409);
      return { job: this.summary(t), finishTurn: this.pending(t) };
    }
    if (
      this.closing ||
      this.work.draining ||
      t.parkAt ||
      t.pendingQuestions.length ||
      this.pending(t) ||
      this.active().length >= 16 ||
      t.status !== 'running'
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
    if (a.action === 'wait') {
      if (a.command !== undefined || a.profileId !== undefined || !int(a.seconds, 30) || a.seconds > 86400)
        throw new Fault('invalid_wait', 400);
      wakeAt = now + a.seconds * 1000;
    } else if (
      a.action === 'start' &&
      a.seconds === undefined &&
      (a.profileId === undefined) !== (a.command === undefined)
    ) {
      const command = a.command === undefined ? undefined : inputText(a.command, 1024);
      if (!this.harness?.allowsJob(m, l.member(t.ownerId), command)) throw new Fault('job_forbidden', 403);
      if (command) launch = { cwd: this.work.files.workspace(t.scope), argv: command.trim().split(/ +/) };
      else {
        const profile = profiles.find((p) => p.id === a.profileId);
        if (!profile) throw new Fault('job_forbidden', 403);
        host = profile.host;
        launch = { cwd: profile.cwd, argv: profile.argv };
      }
    } else throw new Fault('invalid_job', 400);
    const id = 'job_' + randomBytes(16).toString('hex');
    const status = wakeAt ? 'running' : 'starting';
    const job: Job = {
      id,
      taskId: t.id,
      worker: m.id,
      owner: t.ownerId,
      projectId: t.scope.id,
      hash,
      host,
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
    const op = { id: j.id, host: j.host, action, launch };
    const result = Promise.resolve()
      .then(() => {
        if (action === 'start' && !this.valid(j))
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
      if (t?.status === 'waiting' && !t.pendingQuestions.length && !j.notified && (j.misses ?? 0) >= 6) {
        j.notified = true;
        l.post(t, 'exception', t.ownerId, j.worker, { reason: 'job_unknown', requestId: j.id });
      }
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
            .prepare('SELECT 1 FROM board_posts WHERE project=? AND live=1 AND seq>? LIMIT 1')
            .get(j.projectId, j.boardAfter);
        if (!valid || changed || now >= j.wakeAt)
          this.observe(j, { status: valid ? 'succeeded' : 'cancelled', finished: now });
      } else if (
        !this.work.draining &&
        this.busy.size < 3 &&
        (!j.checked ||
          now - j.checked >=
            ((j.misses ?? 0) >= 6 ? 300_000 : !valid ? 5000 : j.status === 'unknown' ? 30000 : 15000))
      ) {
        this.probe(j, valid ? 'status' : 'cancel');
      }
    }
  }
  async close() {
    this.closing = true;
    await Promise.all(this.busy.values());
  }
}
