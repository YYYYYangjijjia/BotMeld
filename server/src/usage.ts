import { Fault } from './common.ts';
import type { Entry, Store } from './store.ts';
import type { Sample, codexReading } from './usage-meter.ts';

const day = 86_400_000;
type Totals = {
  turns: number;
  metered: number;
  resumed: number;
  wakes: number;
  tools: number;
  observations: number;
  fresh: number | null;
  output: number | null;
  reads: number | null;
  writes: number | null;
};
type UsageRow = Totals & {
  memberId: string;
  taskId: string | null;
  member: string;
  role: 'bot' | 'worker';
  project: string | null;
  task: number | null;
  title: string | null;
};

// Only store BotMeld identifiers + counters for managed members, one row per
// logical turn. Do not re-open native histories, sessions or model contexts.
export class UsageLedger {
  private readonly store: Store;
  private readonly clock: () => number;
  private nextCleanup = 0;

  constructor(store: Store, clock: () => number) {
    this.store = store;
    this.clock = clock;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS engine_usage(
        session TEXT NOT NULL,turn TEXT NOT NULL,stamp INTEGER NOT NULL,engine TEXT NOT NULL,
        task TEXT,started INTEGER DEFAULT 0,resumed INTEGER DEFAULT 0,wake INTEGER DEFAULT 0,
        tools INTEGER DEFAULT 0,observations INTEGER DEFAULT 0,marker INTEGER DEFAULT 0,
        fresh INTEGER,output INTEGER,reads INTEGER,writes INTEGER,PRIMARY KEY(session,turn)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_usage_range ON engine_usage(engine,stamp);
      CREATE TABLE IF NOT EXISTS engine_idle(
        session TEXT NOT NULL,turn TEXT NOT NULL,started_at INTEGER NOT NULL,idle_ms INTEGER NOT NULL,
        model_changed INTEGER,compacted INTEGER NOT NULL,outcome TEXT,
        sample_at INTEGER,source TEXT,fresh INTEGER,reads INTEGER,writes INTEGER,
        cache TEXT GENERATED ALWAYS AS (CASE
          WHEN reads>0 THEN 'hit'
          WHEN reads=0 AND (fresh>0 OR writes>0) THEN 'miss'
          ELSE 'unknown' END) VIRTUAL,
        PRIMARY KEY(session,turn)
      ) STRICT;
    `);
    this.cleanup();
  }

  private cleanup() {
    const now = this.clock();
    if (now < this.nextCleanup) return;
    this.store.db.prepare('DELETE FROM engine_usage WHERE stamp<?').run(now - 30 * day);
    this.store.db.prepare('DELETE FROM engine_idle WHERE started_at<?').run(now - 30 * day);
    this.nextCleanup = now + day;
  }

  project({ event: e, sessionId, at, source }: Entry) {
    const db = this.store.db;
    if (e.type === 'host.ready' || e.type === 'turn.started') {
      this.cleanup();
      if (typeof e.turnId !== 'string') return;
      const ready = e.type === 'host.ready';
      const provider = e.type === 'host.ready' ? (e.provider ?? 'codex') : source;
      if (typeof provider !== 'string') return;
      db.prepare(
        `
        INSERT INTO engine_usage(session,turn,stamp,engine,task,started,resumed,wake)
        SELECT session,?,?,?,?,?,?,coalesce((
          SELECT json_extract(detail,'$.phase') IN
            ('report','result','exception','request','board','reminder','subscription','correction')
          FROM messages WHERE client_id=? AND session=members.session),0)
        FROM members WHERE session=? AND json_extract(data,'$.quick') IS NOT 1
        ON CONFLICT(session,turn) DO UPDATE SET
          engine=excluded.engine,started=max(started,excluded.started),
          resumed=CASE WHEN excluded.started=0 THEN excluded.resumed ELSE resumed END,
          task=coalesce(excluded.task,task),wake=excluded.wake
      `,
      ).run(
        e.turnId,
        at,
        provider,
        e.type === 'turn.started' ? (e.taskId ?? null) : null,
        +!ready,
        +(e.type === 'host.ready' && !!e.resumed),
        e.turnId,
        sessionId,
      );
    } else if (e.type === 'turn.completed') {
      db.prepare('UPDATE engine_idle SET outcome=? WHERE session=? AND turn=? AND outcome IS NULL')
        .run(e.reconciled ? 'reconciled' : e.status, sessionId, e.turnId);
    } else if (e.type === 'tool.started') {
      db.prepare('UPDATE engine_usage SET tools=tools+1 WHERE session=? AND turn=?').run(sessionId, e.turnId);
    }
  }

  idle(session: string, at: number, gap: {
    turn: string; idleMs: number; modelChanged: boolean | null; compacted: boolean;
  }) {
    this.store.db.prepare(`
      INSERT INTO engine_idle(session,turn,started_at,idle_ms,model_changed,compacted)
      VALUES(?,?,?,?,?,?) ON CONFLICT(session,turn) DO NOTHING
    `).run(session, gap.turn, at, gap.idleMs, gap.modelChanged === null ? null : +gap.modelChanged, +gap.compacted);
  }

  // Keep the first report even when its cache counter is absent. Later tool
  // calls can hit a newly populated cache and hide a cold start.
  private first(session: string, turn: string, source: 'acp_update' | 'acp_total' | 'codex_last',
    s: { fresh: number | null; reads: number | null; writes?: number | null }) {
    this.store.db.prepare(`
      UPDATE engine_idle SET sample_at=?,source=?,fresh=?,reads=?,writes=?
      WHERE session=? AND turn=? AND sample_at IS NULL AND outcome IS NULL
    `).run(this.clock(), source, s.fresh, s.reads, s.writes ?? null, session, turn);
  }

  codex(sessionId: string, turnId: string, r: NonNullable<ReturnType<typeof codexReading>>) {
    const result = this.store.db
      .prepare(
        `UPDATE engine_usage SET observations=observations+1,
          fresh=CASE WHEN marker=0 THEN ? ELSE fresh+? END,
          reads=CASE WHEN marker=0 THEN ? ELSE reads+? END,
          output=coalesce(output,0)+?,marker=?
        WHERE session=? AND turn=? AND engine='codex' AND marker<?`,
      )
      .run(r.fresh, r.fresh, r.reads, r.reads, r.output, r.marker, sessionId, turnId, r.marker);
    if (result.changes) this.first(sessionId, turnId, 'codex_last', r);
    return !!result.changes;
  }

  update(session: string, turn: string, s: Sample, source?: 'acp_update' | 'acp_total') {
    this.store.db
      .prepare(
        `UPDATE engine_usage SET observations=?,fresh=?,output=?,reads=?,writes=?
      WHERE session=? AND turn=? AND engine IN ('claude','antigravity')`,
      )
      .run(s.observations, s.fresh, s.output, s.reads, s.writes, session, turn);
    if (source) this.first(session, turn, source, s);
  }

  page(provider: string | null, days: number) {
    if (!provider || !['codex', 'claude', 'antigravity'].includes(provider) || ![1, 7, 30].includes(days))
      throw new Fault('invalid_query', 400);
    const since = this.clock() - days * day;
    const from = `FROM engine_usage u JOIN members m ON m.session=u.session
      LEFT JOIN tasks t ON t.id=u.task
      WHERE u.started=1 AND u.engine=? AND u.stamp>=?
        AND json_extract(m.data,'$.departure') IS NULL
        AND m.scope NOT IN (SELECT 'project:'||project FROM removed_projects)
        AND (t.scope IS NULL OR t.scope NOT IN (SELECT 'project:'||project FROM removed_projects))`;
    // Totals cover observed turns. Do not imply a zero for unsupported fields.
    const totals = `count(*) turns,count(u.output) metered,
      coalesce(sum(u.resumed),0) resumed,coalesce(sum(u.wake),0) wakes,
      coalesce(sum(u.tools),0) tools,coalesce(sum(u.observations),0) observations,
      CASE WHEN count(u.fresh)=count(u.output) THEN sum(u.fresh) END fresh,
      CASE WHEN count(u.reads)=count(u.output) THEN sum(u.reads) END reads,
      CASE WHEN count(u.writes)=count(u.output) THEN sum(u.writes) END writes,
      sum(u.output) output`;
    const db = this.store.db;
    const aggregate = (condition: string) =>
      db.prepare('SELECT ' + totals + ' ' + from + condition).get(provider, since) as Totals;
    const rows = db
      .prepare(
        `SELECT * FROM (SELECT ${totals},m.id memberId,t.id taskId,json_extract(m.data,'$.name') member,
      json_extract(m.data,'$.role') role,t.number task,substr(json_extract(t.data,'$.title'),1,96) title,
      (SELECT json_extract(data,'$.name') FROM projects WHERE 'project:'||id=coalesce(t.scope,m.scope)) project
      ${from} GROUP BY u.session,u.task)
      ORDER BY coalesce(fresh,0)+coalesce(reads,0)+coalesce(writes,0)+coalesce(output,0) DESC,
        turns DESC, memberId, taskId LIMIT 51`,
      )
      .all(provider, since) as UsageRow[];
    return {
      total: aggregate(''),
      resumed: aggregate(' AND u.resumed=1'),
      wakes: aggregate(' AND u.wake=1'),
      rows: rows.slice(0, 50),
      truncated: rows.length > 50,
    };
  }
}
