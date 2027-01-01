import { effectiveMember, type ModelDefaults } from './model-defaults.ts';
import { defaultPet } from './companions.ts';
import { Fault, safeId } from '../common.ts';
import type { Ref } from '../commands.ts';
import type { State, Store } from '../store.ts';
import {
  localId,
  sameScope,
  oneOf,
  scopeKey,
  type Delivery,
  type Grant,
  type Member,
  type Pet,
  type Project,
  type Scope,
  type Task,
} from './model.ts';

type Row = Record<string, unknown>;
const decode = <T>(row?: Row): T | undefined => (row ? (JSON.parse(String(row.data)) as T) : undefined);
export const fallback: Pet = defaultPet;
export type RuntimeState = (sessionId: string) => State | undefined;

// Keep the canonical task in its owner's scope. Lists in other scopes are
// permission-checked projections, never private copies of a conversation.
export class Ledger {
  readonly store: Store;
  readonly state: RuntimeState;
  onTask?: (t: Task, kind: string) => void;
  pendingCounts?: () => Record<string, number>;
  constructor(store: Store, state: RuntimeState) {
    this.store = store;
    this.state = state;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS members(
        id TEXT PRIMARY KEY, session TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS project_usage ON events(session_id,seq)
        WHERE json_extract(payload,'$.type')='task.project_usage';
      CREATE INDEX IF NOT EXISTS member_departures ON members(id)
        WHERE json_extract(data,'$.departure')='pending';
      CREATE TABLE IF NOT EXISTS deleted_quick(session TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,data TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS removed_projects(project TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
      CREATE VIEW IF NOT EXISTS removed_project_members AS
        SELECT m.id,m.session,p.project FROM members m JOIN removed_projects p ON m.scope='project:'||p.project;
      CREATE TABLE IF NOT EXISTS project_grants(
        bot TEXT NOT NULL, project TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(bot,project)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY,scope TEXT NOT NULL,number INTEGER NOT NULL,executor TEXT,
        open INTEGER NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(scope,number)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS executor_busy ON tasks(executor) WHERE open=1;
      CREATE TABLE IF NOT EXISTS resource_claims(
        scope TEXT NOT NULL,resource TEXT NOT NULL,task TEXT NOT NULL UNIQUE,
        PRIMARY KEY(scope,resource)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_sources(
        session TEXT NOT NULL,message TEXT NOT NULL,version INTEGER NOT NULL,task TEXT NOT NULL,
        PRIMARY KEY(session,message,version,task)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_activity(
        seq INTEGER PRIMARY KEY,task TEXT NOT NULL,at INTEGER NOT NULL,data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS activity_for_task ON task_activity(task,seq);
      CREATE TABLE IF NOT EXISTS dispatches(
        id TEXT PRIMARY KEY,task TEXT NOT NULL,session TEXT NOT NULL,status TEXT NOT NULL,
        turn TEXT, data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_dispatch_state ON dispatches(status);
      CREATE INDEX IF NOT EXISTS by_dispatch_task ON dispatches(task);
      CREATE INDEX IF NOT EXISTS by_dispatch_turn ON dispatches(session,turn);
    `);
  }
  get db() {
    return this.store.db;
  }

  modelDefaults: ModelDefaults = {};
  effective(m: Member) {
    return effectiveMember(m, this.modelDefaults);
  }
  lookup(id: string) {
    return decode<Member>(this.db.prepare('SELECT data FROM members WHERE id=?').get(id));
  }
  actor(sessionId: string) {
    return decode<Member>(this.db.prepare('SELECT data FROM members WHERE session=?').get(sessionId));
  }
  member(id: string) {
    const m = this.lookup(safeId(id));
    if (!m) throw new Fault('member_not_found', 404);
    return m;
  }
  bot(id: string) {
    const m = this.member(id);
    if (m.role !== 'bot' || m.quick) throw new Fault('bot_required', 409);
    return m;
  }
  // Keep identities resolvable for receipts and history while the project is
  // removed. Treating a known member as unknown could auto-register a private Bot.
  removed(projectId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM removed_projects WHERE project=?').get(projectId);
  }
  removedSession(sessionId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM removed_project_members WHERE session=?').get(sessionId);
  }
  removedScope(scope: Scope) {
    return scope.kind === 'project' && this.removed(scope.id);
  }
  project(id: string) {
    const p = decode<Project>(this.db.prepare('SELECT data FROM projects WHERE id=?').get(safeId(id)));
    if (!p || this.removed(id)) throw new Fault('project_not_found', 404);
    return p;
  }
  grant(bot: string, project: string): Grant {
    const grant = decode<Grant>(
      this.db.prepare('SELECT data FROM project_grants WHERE bot=? AND project=?').get(bot, project),
    );
    if (this.removed(project)) return { mode: 'none', epoch: grant?.epoch ?? 0 };
    return grant ?? { mode: 'none', epoch: 0, automatic: true };
  }
  visitPolicy(project?: string) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get('visits:' + (project ?? ''));
    return row ? oneOf(row.value, ['collaborate', 'visit', 'manual'] as const) : undefined;
  }
  visitLimit(project: string) {
    return this.visitPolicy(project) ?? this.visitPolicy() ?? 'collaborate';
  }
  visitsAllowed(project: string) {
    return !this.removed(project) && this.visitLimit(project) !== 'manual';
  }
  // Record only identifiers and the operation, never a report or message.
  usage(
    m: Member,
    project: string,
    operation: 'tasks' | 'report' | 'matters' | 'board' | 'contact' | 'delegate',
    turnId: string,
    taskId?: string,
  ) {
    if (m.scope.kind !== 'private' || m.role !== 'bot') return;
    const g = this.grant(m.id, project);
    if (g.mode === 'none') throw new Fault('project_not_found', 404);
    this.store.transaction(() =>
      this.store.append(m.sessionId, {
        type: 'task.project_usage',
        projectId: project,
        operation,
        turnId,
        taskId,
        epoch: g.epoch,
      }),
    );
  }
  visitSettings(
    m: Member,
    subscription: (project: string) =>
      | {
          owner: string;
          active: boolean;
          expiresAt?: number;
          mode: string;
          types: string[];
          wake: boolean;
        }
      | undefined,
  ) {
    if (m.scope.kind !== 'private') return;
    const recent = this.db
      .prepare(
        `SELECT at,json_extract(payload,'$.projectId') projectId,
      json_extract(payload,'$.operation') operation FROM events WHERE session_id=?
      AND json_extract(payload,'$.type')='task.project_usage' ORDER BY seq DESC LIMIT 40`,
      )
      .all(m.sessionId);
    const projects = this.db
      .prepare('SELECT id FROM projects WHERE id NOT IN (SELECT project FROM removed_projects) ORDER BY rowid')
      .all()
      .map((r) => {
        const id = String(r.id);
        const grant = this.grant(m.id, id);
        return {
          id,
          policy: this.visitPolicy(id),
          automatic: !!grant.automatic,
          temporary: !!grant.untilTurn,
          subscription: grant.mode !== 'none' ? subscription(id) : undefined,
          contact: !!grant.contact,
          proxy: !!grant.proxy,
          localId: grant.memberId,
          departure: grant.memberId ? this.lookup(grant.memberId)?.departure : undefined,
          recent: recent
            .filter((r) => r.projectId === id)
            .slice(0, 4)
            .map((r) => ({ at: Number(r.at), operation: String(r.operation) })),
        };
      });
    return { policy: this.visitPolicy() ?? 'collaborate', projects };
  }
  deleted(sessionId: string) {
    return !!this.db.prepare('SELECT 1 FROM deleted_quick WHERE session=?').get(sessionId);
  }
  putMember(m: Member, newMember = false) {
    if (newMember && this.deleted(m.sessionId)) throw new Fault('quick_not_found', 404);
    if (newMember && (this.lookup(m.id) || this.actor(m.sessionId) || this.state(m.sessionId)))
      throw new Fault('member_conflict', 409);
    if (m.creatorId || m.globalId) m.lastPet = this.appearance(this.member((m.creatorId ?? m.globalId)!));
    this.db
      .prepare(`INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`)
      .run(m.id, m.sessionId, scopeKey(m.scope), JSON.stringify(m));
    this.store.append(m.sessionId, { type: 'session.member', memberId: m.id, role: m.role });
  }
  appearance(m: Member): Pet {
    if (m.pet) return m.pet;
    const source = m.creatorId ?? m.globalId;
    const parent = source && this.lookup(source);
    return parent ? this.appearance(parent) : (m.lastPet ?? fallback);
  }
  profile(m: Member, viewing?: string, counts = this.pendingCounts?.()) {
    m = this.effective(m);
    const state = this.state(m.sessionId);
    const job = m.role === 'worker' ? this.current(m.id) : undefined;
    const pending = counts?.[m.sessionId] ?? 0;
    const needsHuman = !!(pending || (job?.audit?.status !== 'checking' && (state?.review || job?.status === 'needs_check')));
    const archived = state?.archived ?? m.archived;
    return {
      id: m.id,
      sessionId: m.sessionId,
      name: m.name,
      title: m.title,
      provider: m.provider,
      model: m.model,
      effort: m.effort,
      role: m.role,
      scope: m.scope,
      creatorId: m.creatorId,
      managerId: m.managerId,
      departure: m.departure,
      routineId: m.routineId,
      temporary: m.temporary,
      globalId: m.globalId,
      pet: this.appearance(m),
      inherits: !m.pet && !!(m.creatorId || m.globalId),
      tool: m.tool,
      displayTool: m.tool === 'auto' ? (job?.prop ?? 'none') : m.tool,
      pinned: m.pinned,
      resident: m.resident,
      profileVersion: m.profileVersion ?? 1,
      archived,
      needsHuman,
      pending,
      visible: m.role === 'bot' || (!archived && (m.pinned || needsHuman || viewing === m.sessionId)),
      busy: !!(job || state?.active || state?.queue.length),
      taskId: job?.id,
      taskStatus: job?.status,
      ...(job?.status === 'waiting' && job.jobId && !job.pendingQuestions.length && { waitingForJob: true }),
      checkingResult: job?.status === 'needs_check' && job.audit?.status === 'checking',
    };
  }
  roster(b: Member, viewing?: string) {
    const counts = this.pendingCounts?.();
    return this.db
      .prepare(
        "SELECT data FROM members WHERE scope=? AND json_extract(data,'$.departure') IS NOT 'left' ORDER BY rowid",
      )
      .all(scopeKey(b.scope))
      .map((row) => this.profile(decode<Member>(row)!, viewing, counts));
  }
  directory(b: Member) {
    if (this.removedScope(b.scope)) throw new Fault('project_not_found', 404);
    if (b.scope.kind === 'project')
      return {
        bots: this.roster(b)
          .filter((m) => m.role === 'bot' && !m.departure)
          .map(({ id, name, title, provider, model, effort }) => ({ id, name, title, provider:provider ?? 'codex', model, effort })),
        projects: [],
      };
    const bots = this.db
      .prepare(
        "SELECT data FROM members WHERE json_extract(data,'$.role')='bot' AND json_extract(data,'$.quick') IS NOT 1 AND scope LIKE 'private:%'",
      )
      .all()
      .map((row) => {
        const m = this.effective(decode<Member>(row)!);
        return {
          id: m.id, name: m.name, title: m.title, provider: m.provider ?? 'codex', model: m.model, effort: m.effort,
        };
      });
    const projects = this.db
      .prepare(`SELECT project,data FROM project_grants WHERE bot=? AND json_extract(data,'$.mode')<>'none'
        AND project NOT IN (SELECT project FROM removed_projects)`)
      .all(b.id)
      .map((row) => {
        const g = decode<Grant>(row)!;
        return {
          ...this.project(String(row.project)),
          contact:
            !!g.contact &&
            (g.automatic
              ? this.visitLimit(String(row.project)) === 'collaborate' && !g.untilTurn
              : g.mode !== 'view'),
          proxy:
            !!g.proxy && !!g.automatic && g.mode !== 'join' && this.visitLimit(String(row.project)) === 'collaborate',
          mode: g.mode,
          memberId: g.mode === 'join' ? g.memberId : undefined,
        };
      });
    return { bots, projects };
  }
  retiring() {
    return this.db
      .prepare("SELECT data FROM members WHERE json_extract(data,'$.retire')=1")
      .all()
      .map((row) => decode<Member>(row)!);
  }
  stopping() {
    return this.db
      .prepare("SELECT data FROM tasks WHERE open=1 AND json_extract(data,'$.stop') IS NOT NULL")
      .all()
      .map((row) => decode<Task>(row)!);
  }
  findTask(id: string) {
    return decode<Task>(this.db.prepare('SELECT data FROM tasks WHERE id=?').get(id));
  }
  task(id: string) {
    const t = this.findTask(safeId(id));
    if (!t) throw new Fault('task_not_found', 404);
    return t;
  }
  current(executor: string) {
    return decode<Task>(this.db.prepare('SELECT data FROM tasks WHERE executor=? AND open=1').get(executor));
  }
  number(scope: Scope) {
    return Number(
      this.db.prepare('SELECT coalesce(max(number),0)+1 n FROM tasks WHERE scope=?').get(scopeKey(scope))!.n,
    );
  }
  // A named, exclusive resource within one scope. Reconcile even a closed
  // task's executor before replacing the claim. A timeout never releases it.
  claim(t: Task) {
    if (!t.resourceId) return;
    const scope = scopeKey(t.scope);
    const prior = this.db
      .prepare('SELECT task FROM resource_claims WHERE scope=? AND resource=?')
      .get(scope, t.resourceId);
    if (prior) {
      const previous = this.task(String(prior.task));
      const state = previous.executorId ? this.state(this.member(previous.executorId).sessionId) : undefined;
      if (
        !['accepted', 'cancelled'].includes(previous.status) ||
        state?.review ||
        state?.background ||
        state?.active?.taskId === previous.id
      )
        throw new Fault('resource_busy', 409);
    }
    this.db.prepare('INSERT OR REPLACE INTO resource_claims VALUES(?,?,?)').run(scope, t.resourceId, t.id);
  }
  visible(m: Member, t: Task) {
    if (m.departure === 'left' || this.removedScope(t.scope)) return false;
    if (m.role === 'worker') return m.id === t.executorId;
    if (sameScope(m.scope, t.scope)) return true;
    if (m.scope.kind !== 'private') return false;
    if (t.scope.kind === 'private')
      return m.id === t.origin.botId || m.id === t.reportTo.botId || !!t.chain?.includes(m.id);
    return this.grant(m.id, t.scope.id).mode !== 'none';
  }
  reportRecipient(t: Task) {
    const entry = this.bot(t.reportTo.botId);
    return this.visible(entry, t) ? entry : this.bot(t.ownerId);
  }
  require(m: Member, id: string) {
    const t = this.task(id);
    if (!this.visible(m, t)) throw new Fault('task_not_found', 404);
    return t;
  }
  list(b: Member) {
    const rows = this.db
      .prepare(
        `SELECT data FROM tasks WHERE scope=?
      OR (? AND scope LIKE 'private:%' AND (json_extract(data,'$.origin.botId')=? OR
        EXISTS (SELECT 1 FROM json_each(tasks.data,'$.chain') WHERE value=?)))
      OR (? AND scope IN (SELECT 'project:'||project FROM project_grants
        WHERE bot=? AND json_extract(data,'$.mode')<>'none')) ORDER BY seq DESC`,
      )
      .all(
        scopeKey(b.scope),
        Number(b.scope.kind === 'private'),
        b.id,
        b.id,
        Number(b.scope.kind === 'private'),
        b.id,
      );
    return rows.map((row) => decode<Task>(row)!).filter((t) => this.visible(b, t));
  }
  record(t: Task, kind: string, extra: Record<string, unknown> = {}) {
    if (t.stale || t.status === 'accepted' || t.status === 'cancelled') delete t.commandPolicy;
    const owner = this.member(t.ownerId);
    const { at, seq } = this.store.append(owner.sessionId, {
      type: ('task.' + kind) as `task.${string}`,
      taskId: t.id,
      version: t.version,
      run: t.run,
      status: t.status,
      reviewStop: t.reviewStop,
      ...(kind === 'exception' ? { turnId: extra.turnId, reviewId: extra.reviewId } : {}),
    });
    t.updatedAt = at;
    if (!t.createdAt) t.createdAt = at;
    t.seq = seq;
    const open = Number(!['accepted', 'cancelled'].includes(t.status));
    this.db
      .prepare(
        `INSERT INTO tasks VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      executor=excluded.executor,open=excluded.open,seq=excluded.seq,data=excluded.data`,
      )
      .run(t.id, scopeKey(t.scope), t.number, t.executorId ?? null, open, seq, JSON.stringify(t));
    this.db
      .prepare('INSERT INTO task_activity VALUES(?,?,?,?)')
      .run(seq, t.id, at, JSON.stringify({ kind, version: t.version, run: t.run, ...extra }));
    this.onTask?.(t, kind);
    if (t.stale && t.executorId && (kind === 'source_changed' || kind === 'upstream_changed')) {
      const session = this.member(t.executorId).sessionId;
      const active = this.state(session)?.active;
      if (active?.taskId === t.id && active.phase === 'running')
        this.post(t, 'correction', t.executorId, t.ownerId);
    }
    return { seq, at };
  }
  bindSources(t: Task, session: string, refs: Ref[]) {
    for (const r of refs)
      this.db
        .prepare('INSERT OR IGNORE INTO task_sources VALUES(?,?,?,?)')
        .run(session, r.messageId, r.version, t.id);
  }
  activity(t: Task, after: number): Array<{ seq: number; at: number } & Row> {
    return this.db
      .prepare('SELECT * FROM task_activity WHERE task=? AND seq>? ORDER BY seq LIMIT 100')
      .all(t.id, after)
      .map((r) => ({ seq: Number(r.seq), at: Number(r.at), ...decode<Record<string, unknown>>(r)! }));
  }
  post(
    t: Task,
    kind: Delivery['kind'],
    targetId: string,
    senderId: string,
    detail: { requestId?: string; reason?: string } = {},
  ) {
    const m = this.member(targetId);
    if (!this.visible(m, t)) return;
    const accessEpoch =
      t.scope.kind === 'project' && m.scope.kind === 'private'
        ? this.grant(m.id, t.scope.id).epoch
        : undefined;
    const d: Delivery = {
      id: localId('dispatch', t.id, t.run, t.version, kind, targetId, detail.requestId),
      taskId: t.id,
      version: t.version,
      run: t.run,
      sessionId: m.sessionId,
      targetId,
      senderId,
      kind,
      accessEpoch,
      ...detail,
    };
    this.db
      .prepare("INSERT OR IGNORE INTO dispatches(id,task,session,status,data) VALUES(?,?,?,'pending',?)")
      .run(d.id, t.id, d.sessionId, JSON.stringify(d));
    return d;
  }
  delivery(id: string) {
    return decode<Delivery>(this.db.prepare('SELECT data FROM dispatches WHERE id=?').get(id));
  }
  // The journal can already contain a newer instruction while the engine
  // is still acting on the old one. An approval belongs to the input it saw.
  deliveredVersion(d: Delivery, turnId: string) {
    const row = this.db
      .prepare(
        `SELECT max(json_extract(data,'$.version')) version FROM dispatches
      WHERE session=? AND turn=? AND task=? AND status='delivered'
      AND json_extract(data,'$.run')=?`,
      )
      .get(d.sessionId, turnId, d.taskId, d.run);
    return typeof row?.version === 'number' ? row.version : undefined;
  }
  pending() {
    return this.db
      .prepare("SELECT data FROM dispatches WHERE status='pending' ORDER BY rowid")
      .all()
      .map((r) => decode<Delivery>(r)!);
  }
  status(id: string, status: string, turnId?: string) {
    this.db
      .prepare('UPDATE dispatches SET status=?,turn=coalesce(?,turn) WHERE id=?')
      .run(status, turnId ?? null, id);
  }
}
