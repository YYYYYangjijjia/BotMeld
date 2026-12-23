import { Fault, inputText, safeId, type Dict } from '../common.ts';
import type { Incident, Rule } from './coordination.ts';
import type { Ledger } from './ledger.ts';
import { oneOf, positive, type Member } from './model.ts';
import { value, type Notice, type Notices } from './notices.ts';

// Keep routing details out of shared replies. An incident never carries a
// command, a permission grant or authority to restart its associated task.
type Candidate = { memberId: string; ruleId?: string; expiresAt?: number };
type Entry = { incident: Incident; backups: Candidate[]; transition: number };
const priority = { high: 2, normal: 1, low: 0 };
function specificity(r: Rule) {
  return [
    r.author,
    r.tags?.length,
    r.needs?.length,
    r.importance,
    r.urgency,
    r.condition,
    r.types.length,
  ].filter(Boolean).length;
}
function rank(a: Rule, b: Rule) {
  return (
    priority[b.priority ?? 'normal'] - priority[a.priority ?? 'normal'] ||
    specificity(b) - specificity(a) ||
    a.types.length - b.types.length ||
    a.memberId.localeCompare(b.memberId) ||
    a.id.localeCompare(b.id)
  );
}
const titleOf = (text: string) => text.trim().slice(0, 240);

export class Incidents {
  private readonly l: Ledger;
  private readonly clock: () => number;
  private readonly notices?: Notices;
  availableRule?: (project: string, ruleId: string, memberId: string, eventId: string) => boolean;
  onFallback?: (project: string, ruleId: string, memberId: string, eventId: string) => void;

  constructor(l: Ledger, clock: () => number, notices?: Notices) {
    this.l = l;
    this.clock = clock;
    this.notices = notices;
    l.db.exec(`
      CREATE TABLE IF NOT EXISTS board_incidents(
        project TEXT NOT NULL, id TEXT NOT NULL, updated INTEGER NOT NULL,
        state TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(project,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS incident_updates ON board_incidents(project,updated DESC);
    `);
  }
  private entry(project: string, id: string): Entry | undefined {
    const row = this.l.db
      .prepare('SELECT data FROM board_incidents WHERE project=? AND id=?')
      .get(project, id);
    return row ? JSON.parse(String(row.data)) : undefined;
  }
  get(project: string, id?: string) {
    return id ? this.entry(project, id)?.incident : undefined;
  }
  list(project: string): Incident[] {
    return this.l.db
      .prepare(
        "SELECT data FROM board_incidents WHERE project=? ORDER BY state='resolved',updated DESC,id LIMIT 100",
      )
      .all(project)
      .map((row) => (JSON.parse(String(row.data)) as Entry).incident);
  }
  private save(e: Entry, memberId: string, action: string, note?: string) {
    const i = e.incident;
    i.version++;
    if (action !== 'assist' && action !== 'update') e.transition = i.version;
    i.updatedAt = this.clock();
    if (note) i.note = note;
    i.history.push({ at: i.updatedAt, memberId, action, ...(note && { note }) });
    if (i.history.length > 32) i.history.shift();
    this.l.db
      .prepare('INSERT OR REPLACE INTO board_incidents VALUES(?,?,?,?,?)')
      .run(i.projectId, i.id, i.updatedAt, i.state, JSON.stringify(e));
    return i;
  }
  private eligible(project: string, id: string) {
    const m = this.l.lookup(id);
    return (
      m?.scope.kind === 'project' && m.scope.id === project && m.role === 'bot' && !m.departure && !m.archived
    );
  }
  open(
    project: string,
    id: string,
    title: string,
    reporterId: string,
    rules: Rule[],
    taskId?: string,
  ): Incident {
    return this.l.store.transaction(() => {
      const existing = this.get(project, id);
      if (existing) return existing;
      const ready = rules.filter(
        (r) => r.wake && r.projectId === project && this.eligible(project, r.memberId),
      );
      const leads = ready.filter((r) => r.role === 'lead').sort(rank);
      const leadId = leads.shift()?.memberId;
      const helpers = [
        ...new Set(ready.filter((r) => r.role === 'assist' && r.memberId !== leadId).map((r) => r.memberId)),
      ];
      const backups: Candidate[] = [...leads, ...ready.filter((r) => r.role === 'backup').sort(rank)].map(
        (r) => ({ memberId: r.memberId, ruleId: r.id, expiresAt: r.expiresAt }),
      );
      const coordinator = this.l.project(project).coordinatorId;
      backups.push({ memberId: coordinator });
      const at = this.clock();
      const incident: Incident = {
        id,
        projectId: project,
        title: titleOf(title),
        version: 0,
        at,
        updatedAt: at,
        reporterId,
        taskId,
        leadId,
        helpers,
        state: 'open',
        history: [],
      };
      // A sole backup is useful even when all primary candidates are unavailable.
      const e = { incident, backups, transition: 0 };
      if (!leadId && backups.length > 1) incident.leadId = this.next(e)?.memberId;
      if (incident.leadId) incident.helpers = helpers.filter((h) => h !== incident.leadId);
      return this.save(e, reporterId, 'open');
    });
  }
  redact(project: string, id: string, text?: string, taskId?: string) {
    this.l.store.transaction(() => {
      const e = this.entry(project, id);
      if (!e) return;
      if (text === undefined || e.incident.taskId !== taskId) {
        // A previous recovery must never be applied to a different assignment,
        // even if the replacement reaches the same state before delivery.
        if (this.notices) {
          const rows = this.l.db
            .prepare(
              `
            SELECT data FROM notices WHERE project=? AND state NOT IN ('superseded','applied')
              AND json_extract(data,'$.incidentId')=? AND json_extract(data,'$.incidentAction') IS NOT NULL
          `,
            )
            .all(project, id);
          for (const row of rows) this.notices.update(value<Notice>(row), 'superseded');
        }
        if (text === undefined) {
          this.l.db.prepare('DELETE FROM board_incidents WHERE project=? AND id=?').run(project, id);
          return;
        }
        e.incident.taskId = taskId;
        e.incident.state = 'open';
        delete e.incident.note;
      }
      e.incident.title = titleOf(text);
      this.save(e, 'user', 'edit');
    });
  }
  private next(e: Entry) {
    const { projectId, leadId, id } = e.incident;
    return e.backups.find(
      (b) =>
        b.memberId !== leadId &&
        this.eligible(projectId, b.memberId) &&
        (b.expiresAt === undefined || b.expiresAt > this.clock()) &&
        (!b.ruleId || !this.availableRule || this.availableRule(projectId, b.ruleId, b.memberId, id)),
    );
  }
  fallback(project: string, id: string) {
    const e = this.entry(project, id);
    if (e && e.incident.state !== 'resolved') return this.next(e)?.memberId;
  }
  private promote(e: Entry) {
    const target = this.next(e);
    this.assign(e, target?.memberId);
    // Inspecting the queue never consumes a one-shot standby rule. Only
    // commit consumption in the same transaction as its actual promotion.
    if (target?.ruleId)
      this.onFallback?.(e.incident.projectId, target.ruleId, target.memberId, e.incident.id);
  }
  private assign(e: Entry, target?: string) {
    const i = e.incident;
    // A released owner must not be cycled back in on the next fallback.
    e.backups = e.backups.filter((b) => b.memberId !== i.leadId);
    i.leadId = target;
    i.helpers = i.helpers.filter((h) => h !== target);
    if (i.state !== 'restored') i.state = 'open';
  }
  reconcile(project?: string): Incident[] {
    // A long job, idle engine or silent agent is not proof of departure.
    return this.l.store.transaction(() => {
      const rows = this.l.db
        .prepare(
          "SELECT data FROM board_incidents WHERE state<>'resolved'" + (project ? ' AND project=?' : ''),
        )
        .all(...(project ? [project] : []));
      const changed: Incident[] = [];
      for (const row of rows) {
        const e = JSON.parse(String(row.data)) as Entry;
        const { projectId, leadId } = e.incident;
        if (!leadId || this.l.removed(projectId) || this.eligible(projectId, leadId)) continue;
        this.promote(e);
        changed.push(this.save(e, leadId, 'fallback'));
      }
      return changed;
    });
  }
  command(project: string, m: Member, c: Dict, human: boolean): Incident {
    const action = oneOf(c.action, [
      'claim',
      'assist',
      'transfer',
      'release',
      'update',
      'restore',
      'resolve',
    ] as const);
    const version = positive(c.version);
    const note = c.note === undefined || c.note === '' ? undefined : inputText(c.note, 2000);
    return this.l.store.transaction(() => {
      const e = this.entry(project, safeId(c.eventId));
      if (!e || m.scope.kind !== 'project' || m.scope.id !== project || m.departure)
        throw new Fault('incident_not_found', 404);
      const i = e.incident;
      // Joining and posting progress never invalidate a pending claim or
      // recovery. A real transition, e.g. transfer, still fences off stale actions.
      if (i.state === 'resolved' || version > i.version || (version < e.transition && action !== 'assist'))
        return i;
      const owns = i.leadId === m.id;
      switch (action) {
        case 'claim':
          if (i.leadId && !owns && !human) return i;
          if (!this.eligible(project, m.id)) throw new Fault('bot_required', 409);
          if (owns && i.state !== 'open') return i;
          if (!owns) this.assign(e, m.id);
          if (i.state === 'open') i.state = 'handling';
          break;
        case 'assist':
          if (owns || i.helpers.includes(m.id)) return i;
          i.helpers.push(m.id);
          break;
        case 'transfer': {
          if (i.leadId && !owns && !human) return i;
          const targetId = safeId(c.targetId);
          if (!this.eligible(project, targetId)) throw new Fault('member_not_found', 404);
          if (i.leadId === targetId) return i;
          this.assign(e, targetId);
          break;
        }
        case 'release':
          if (i.helpers.includes(m.id)) i.helpers = i.helpers.filter((h) => h !== m.id);
          else if (owns || (human && i.leadId)) this.promote(e);
          else return i;
          break;
        case 'update':
          if (!note) return i;
          break;
        case 'restore':
          if (i.state === 'restored') return i;
          i.state = 'restored';
          break;
        case 'resolve': {
          const task = i.taskId ? this.l.findTask(i.taskId) : undefined;
          if (
            !human &&
            !owns &&
            i.reporterId !== m.id &&
            !i.helpers.includes(m.id) &&
            i.leadId &&
            m.id !== task?.ownerId &&
            m.id !== task?.executorId
          )
            return i;
          i.state = 'resolved';
          break;
        }
      }
      return this.save(e, human ? 'user' : m.id, action, note);
    });
  }
}
