import type { WorkService } from '../work/service.ts';
import type { Member } from '../work/model.ts';
import type { Reading } from './probes.ts';
import type { Source, Row } from './card-format.ts';
import type { PublicSample } from './gpu.ts';
import type { Provider, SpeechPlan } from './accounts.ts';

export type Snapshot = {
  id: string;
  name: string;
  kind: string;
  provider?: Provider;
  settings?: { paused: boolean };
  at?: number;
  expiresAt?: number;
  issue?: string;
  reading?: Exclude<Reading, { kind: 'gpu' }> | PublicSample;
};
const hour = 3_600_000;
const day = 24 * hour;
const projectFields = {
  project: '',
  name: '',
  bots: '',
  workers: '',
  sessions: '',
  active: '',
  pending: '',
};
const mcpFields = {
  service: '',
  name: '',
  state: '',
  checkedAt: 'ms',
  tools: '',
};
const usage = (m: { total: number; available: number }) => (100 * (m.total - m.available)) / m.total;

export function projectVisible(work: WorkService, actor: Member, id: string) {
  if (!work.board.canRead(actor, id)) return false;
  if (actor.scope.kind === 'project') return true;
  const grant = work.ledger.grant(actor.id, id);
  return (
    (!grant.untilTurn || grant.untilTurn === work.ledger.state(actor.sessionId)?.active?.turnId) &&
    (!grant.source || work.messages.sourceCurrent(actor.sessionId, grant.source))
  );
}

function projectRows(work: WorkService, actor?: Member, projectId?: string): Row[] {
  const { db, state } = work.ledger;
  const projects = new Map<string, Row>();
  for (const row of db
    .prepare(
      `SELECT id,json_extract(data,'$.name') name FROM projects
    WHERE id NOT IN (SELECT project FROM removed_projects)`,
    )
    .all()) {
    const id = String(row.id);
    if ((projectId && projectId !== id) || (actor && !projectVisible(work, actor, id))) continue;
    projects.set('project:' + id, {
      project: id,
      name: String(row.name),
      bots: 0,
      workers: 0,
      sessions: 0,
      active: 0,
      pending: 0,
    });
  }
  if (!projects.size) return [];
  for (const row of db
    .prepare(
      `SELECT session,scope,json_extract(data,'$.role') role FROM members
    WHERE scope LIKE 'project:%' AND json_extract(data,'$.archived') IS NOT 1
    AND json_extract(data,'$.departure') IS NULL AND json_extract(data,'$.quick') IS NOT 1`,
    )
    .all()) {
    const item = projects.get(String(row.scope));
    if (!item) continue;
    const key = row.role === 'bot' ? 'bots' : 'workers';
    item[key] = Number(item[key]) + 1;
    item.sessions = Number(item.sessions) + 1;
    if (state(String(row.session))?.active) item.active = Number(item.active) + 1;
  }
  for (const row of db
    .prepare(`SELECT scope,count(*) n FROM tasks WHERE open=1 AND scope LIKE 'project:%' GROUP BY scope`)
    .all()) {
    const item = projects.get(String(row.scope));
    if (item) item.pending = Number(row.n);
  }
  return [...projects.values()];
}

// These are projections of the existing samples. Never serialize a monitor
// descriptor, account identity, arbitrary MCP result or command into the layout.
export class CardData {
  private readonly work: WorkService;
  private readonly clock: () => number;
  private readonly history = new Map<string, Source[]>();
  constructor(work: WorkService, clock: () => number) {
    this.work = work;
    this.clock = clock;
    work.ledger.db.exec(`CREATE TABLE IF NOT EXISTS monitor_hourly(
      id TEXT NOT NULL, hour INTEGER NOT NULL, period TEXT NOT NULL, at INTEGER NOT NULL, payable REAL NOT NULL,
      PRIMARY KEY(id,hour)) STRICT;`);
  }
  clear(id: string) {
    this.history.delete(id);
    this.work.ledger.db.prepare('DELETE FROM monitor_hourly WHERE id=?').run(id);
  }
  // Keep the latest observation in each hour, so later readings on the same
  // day cannot erase the comparable value for an earlier hour.
  // No balance subtraction (credits, refunds and
  // top-ups cannot establish spend), and never infer across billing periods.
  recordBill(id: string, plan: SpeechPlan) {
    if (plan.payable === undefined) return;
    const n = Math.floor(plan.checkedAt / hour);
    const { db } = this.work.ledger;
    db.prepare('INSERT OR REPLACE INTO monitor_hourly VALUES(?,?,?,?,?)').run(
      id,
      n,
      plan.month,
      plan.checkedAt,
      plan.payable,
    );
    db.prepare('DELETE FROM monitor_hourly WHERE id=? AND hour<?').run(id, n - 8 * 24);
  }
  record(s: Snapshot) {
    if (!s.reading) return;
    if (s.reading.kind === 'service' && s.reading.speechPlan) this.recordBill(s.id, s.reading.speechPlan);
    const source = this.external(s, true);
    if (source.status !== 'ok') return;
    const samples = this.history.get(s.id) ?? [];
    if (samples.at(-1)?.sampledAt === source.sampledAt) return;
    samples.push(source);
    if (samples.length > 32) samples.shift();
    this.history.set(s.id, samples);
  }
  recent(s: Source | undefined, manage: boolean) {
    if (!s || (s.kind === 'service' && !manage)) return [];
    return this.history.get(s.id) ?? [];
  }
  internal(id: string, manage: boolean, actor?: Member, projectId?: string): Source | undefined {
    const sampledAt = this.clock();
    const common = { id, sampledAt, expiresAt: sampledAt + 30_000 };
    if (id === '$projects') {
      const rows = projectRows(this.work, actor, projectId);
      return {
        ...common,
        kind: 'projects',
        name: 'Projects',
        fields: projectFields,
        status: 'ok',
        rows,
      };
    }
    if (id === '$mcp') {
      const allowed = manage || actor?.role === 'bot';
      const rows = allowed ? this.work.connections?.monitorRows(actor, projectId) : undefined;
      return {
        ...common,
        kind: 'mcp',
        name: 'MCP',
        fields: mcpFields,
        status: !allowed ? 'restricted' : rows ? 'ok' : 'unavailable',
        rows: rows ?? [],
      };
    }
  }
  external(m: Snapshot, manage: boolean): Source {
    const r = m.reading;
    const s: Source = {
      id: m.id,
      name: m.name,
      kind: m.kind,
      sampledAt: r?.kind === 'gpu' ? r.sampledAt : m.at,
      expiresAt: m.expiresAt,
      status: !m.settings
        ? 'missing'
        : m.settings.paused
          ? 'paused'
          : m.issue === 'stale'
            ? 'stale'
            : !r
              ? 'unavailable'
              : 'ok',
      fields: {},
      rows: [],
    };
    if (m.kind === 'host') {
      s.fields = {
        cpu: '%',
        memory: '%',
        disk: '%',
        freeMemory: 'bytes',
        freeDisk: 'bytes',
      };
      if (r?.kind === 'host')
        s.rows = [
          {
            cpu: r.cpu,
            memory: usage(r.memory),
            disk: usage(r.disk),
            freeMemory: r.memory.available,
            freeDisk: r.disk.available,
          },
        ];
    } else if (m.kind === 'gpu') {
      s.fields = {
        index: '',
        load: '',
        idle: '',
        mine: '',
        utilization: '%',
        usedMiB: 'MiB',
        totalMiB: 'MiB',
        temperatureC: '°C',
        powerWatts: 'W',
      };
      if (r?.kind === 'gpu')
        s.rows = r.cards.map((c) => ({
          index: c.index,
          load: c.load,
          idle: c.load === 'unknown' ? undefined : Number(c.load === 'idle'),
          // Unknown UID or snapshot without ownership must not become zero.
          mine:
            c.load === 'idle'
              ? 0
              : c.accounts?.some((a) => a.login)
                ? 1
                : c.accounts?.length && c.accounts.every((a) => a.name)
                  ? 0
                  : undefined,
          utilization: c.utilization ?? undefined,
          usedMiB: c.usedMiB,
          totalMiB: c.totalMiB,
          temperatureC: c.temperatureC,
          powerWatts: c.powerWatts,
        }));
    } else if (m.kind === 'https') {
      s.fields = { status: '', latencyMs: 'ms' };
      if (r?.kind === 'https') s.rows = [{ status: r.status, latencyMs: r.latencyMs }];
    } else if (m.kind === 'service') {
      const unit = m.provider === 'tikhub' ? 'USD' : 'CNY';
      s.fields = { state: '' };
      if (m.provider === 'tikhub' || m.provider === 'doubao' || m.provider === 'doubao-search')
        Object.assign(s.fields, { balance: unit, spend7d: unit });
      if (m.provider === 'doubao') s.fields.monthSpend = unit;
      if (m.provider === 'doubao-search')
        Object.assign(s.fields, {
          requests: '',
          succeeded: '',
          averageMs: 'ms',
        });
      if (m.provider === 'onedrive')
        Object.assign(s.fields, {
          availableBytes: 'bytes',
          totalBytes: 'bytes',
        });
      if (r?.kind === 'service') {
        const row: Row = { state: r.state };
        if (manage) {
          const plan = r.speechPlan;
          row.balance =
            r.account?.balance ?? (r.billing?.state === 'verified' ? r.billing.available : undefined);
          row.monthSpend = plan?.payable;
          if (plan?.payable !== undefined) {
            const before = this.work.ledger.db
              .prepare(
                `SELECT payable FROM monitor_hourly
              WHERE id=? AND period=? AND abs(at-?)<=? ORDER BY abs(at-?) LIMIT 1`,
              )
              .get(m.id, plan.month, plan.checkedAt - 7 * day, hour, plan.checkedAt - 7 * day);
            if (before && plan.payable >= Number(before.payable))
              row.spend7d = plan.payable - Number(before.payable);
          }
          row.requests = r.search?.requests;
          row.succeeded = r.search?.succeeded;
          row.averageMs = r.search?.averageMs;
          row.availableBytes = r.availableBytes;
          row.totalBytes = r.totalBytes;
        } else s.restricted = true;
        s.rows = [row];
      }
    }
    return s;
  }
}
