// Only managed sessions have a generation history. The private engine IDs
// never leave SQLite and cannot be used to restore an archived writer.
import {
  cooldown,
  evaluationPoint,
  idleLead,
  idleDefaults,
  type Breakdown,
  type ContextReading,
  minute,
  workerModes,
  type CompactResult,
} from './context-policy.ts';
import { digest, Fault } from './common.ts';
import { binding, type Target } from './handoff.ts';
import type { ChatProvider } from './chat-engines.ts';
import type { State, Store, Entry } from './store.ts';

type Reason = 'checkpoint' | 'manual' | 'context_full' | 'thread_missing' | 'ephemeral_ended';
export function targetOf(state: State, provider?: ChatProvider): Target | undefined {
  const item = provider ? state.chatBindings?.[provider] : state.binding;
  if (!item) return;
  return {
    sessionId: state.id,
    engine: provider ?? 'codex',
    accountKey: item.accountKey,
    nativeId: item.nativeId,
  };
}

export class Threads {
  private store: Store;
  private clock: () => number;
  constructor(store: Store, clock: () => number) {
    this.store = store;
    this.clock = clock;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS managed_threads(
        key TEXT PRIMARY KEY, session TEXT NOT NULL, engine TEXT NOT NULL, account TEXT NOT NULL, native TEXT NOT NULL,
        created INTEGER, last_at INTEGER, first_seq INTEGER, last_seq INTEGER, archived INTEGER, reason TEXT,
        compactions INTEGER NOT NULL DEFAULT 0, used INTEGER, capacity INTEGER,
        UNIQUE(engine,native,session)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS managed_by_session ON managed_threads(session,archived);
      CREATE TABLE IF NOT EXISTS thread_meter(
        key TEXT PRIMARY KEY, turn TEXT NOT NULL, model TEXT, requests INTEGER NOT NULL DEFAULT 0,
        receipt_seq INTEGER, completed_at INTEGER, sample_at INTEGER, last_input INTEGER,
        compact_at INTEGER, baseline INTEGER, baseline_window INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_compactions(
        key TEXT NOT NULL, turn TEXT NOT NULL, item TEXT NOT NULL, at INTEGER NOT NULL,
        requests INTEGER NOT NULL, PRIMARY KEY(key,turn,item)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_context(
        key TEXT PRIMARY KEY, turn TEXT NOT NULL, started INTEGER NOT NULL,
        threshold INTEGER, cache_minutes INTEGER, post_sample INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_maintenance(
        key TEXT NOT NULL, turn TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
        at INTEGER NOT NULL, before INTEGER, after INTEGER, PRIMARY KEY(key,turn)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_reopen(
        key TEXT PRIMARY KEY, profile TEXT NOT NULL, model TEXT, effort TEXT, catalog TEXT NOT NULL,
        local_turn TEXT, native_turn TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_reminders(
        session TEXT NOT NULL, engine TEXT NOT NULL, token TEXT NOT NULL, until_at INTEGER,
        PRIMARY KEY(session,engine)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS thread_changes(
        session TEXT NOT NULL, engine TEXT NOT NULL, prior TEXT NOT NULL, reason TEXT NOT NULL, candidate TEXT,
        PRIMARY KEY(session,engine)
      ) STRICT;
    `);
    if (!store.db.prepare("SELECT 1 FROM pragma_table_info('thread_changes') WHERE name='checkpoint'").get())
      store.db.exec('ALTER TABLE thread_changes ADD COLUMN checkpoint TEXT');
    if (!store.db.prepare("SELECT 1 FROM pragma_table_info('thread_context') WHERE name='breakdown'").get())
      store.db.exec('ALTER TABLE thread_context ADD COLUMN breakdown TEXT');
  }

  private remember(t: Target, created?: number) {
    this.store.db
      .prepare(
        'INSERT OR IGNORE INTO managed_threads(key,session,engine,account,native,created) VALUES(?,?,?,?,?,?)',
      )
      .run(binding(t), t.sessionId, t.engine, t.accountKey, t.nativeId, created ?? null);
  }
  retireWorkspace(state: State) {
    // Older databases and native conversions may not have a generation row yet.
    for (const engine of [undefined, 'claude', 'antigravity'] as const) {
      const prior = targetOf(state, engine);
      if (prior) this.remember(prior);
    }
    this.store.db
      .prepare(
        "UPDATE managed_threads SET archived=?,reason='workspace_changed' WHERE session=? AND archived IS NULL",
      )
      .run(this.clock(), state.id);
    this.store.db.prepare('DELETE FROM thread_changes WHERE session=?').run(state.id);
  }
  pending(t: Target) {
    const r = this.store.db
      .prepare('SELECT prior,reason,candidate,checkpoint FROM thread_changes WHERE session=? AND engine=?')
      .get(t.sessionId, t.engine);
    if (!r) return;
    const key = binding(t);
    if ((r.candidate ?? r.prior) !== key) throw new Fault('native_changed', 409);
    return { fresh: !r.candidate, reason: r.reason as Reason, ...(r.checkpoint && { checkpoint: String(r.checkpoint) }) };
  }
  request(t: Target, reason: Reason, checkpoint?: string) {
    this.remember(t);
    if (this.pending(t)) throw new Fault('not_idle', 409);
    this.store.db
      .prepare('INSERT INTO thread_changes(session,engine,prior,reason,checkpoint) VALUES(?,?,?,?,?)')
      .run(t.sessionId, t.engine, binding(t), reason, checkpoint ?? null);
  }
  cancel(t: Target) {
    const result = this.store.db
      .prepare("DELETE FROM thread_changes WHERE prior=? AND candidate IS NULL AND reason='manual'")
      .run(binding(t));
    if (!result.changes) throw new Fault('native_changed', 409);
  }
  // A candidate becomes authoritative for recovery at dispatch. Keep the
  // previous generation until an input has actually reached the candidate.
  stage(prior: Target, t: Target, reason: Reason) {
    if (prior.accountKey !== t.accountKey || prior.nativeId === t.nativeId)
      throw new Fault('native_changed', 409);
    if (reason === 'ephemeral_ended') {
      const change = this.pending(prior);
      if (!change) this.request(prior, reason);
      else if (!change.fresh) {
        // A transient candidate died before its first receipt. Keep the
        // last confirmed generation and replace only the lost candidate.
        this.remember(t, this.clock());
        this.store.db
          .prepare('UPDATE managed_threads SET archived=?,reason=? WHERE key=?')
          .run(this.clock(), reason, binding(prior));
        this.store.db
          .prepare('UPDATE thread_changes SET candidate=? WHERE candidate=?')
          .run(binding(t), binding(prior));
        return;
      }
    }
    if (reason === 'thread_missing' || reason === 'checkpoint') this.request(prior, reason);
    if (!this.pending(prior)?.fresh) throw new Fault('native_changed', 409);
    this.remember(t, this.clock());
    this.store.db
      .prepare('UPDATE thread_changes SET candidate=? WHERE prior=?')
      .run(binding(t), binding(prior));
  }
  received(t: Target) {
    const key = binding(t);
    const change = this.store.db
      .prepare('SELECT prior,reason FROM thread_changes WHERE candidate=?')
      .get(key);
    if (!change) return;
    this.store.db
      .prepare('UPDATE managed_threads SET archived=?,reason=? WHERE key=?')
      .run(this.clock(), change.reason!, change.prior!);
    this.store.db.prepare('DELETE FROM thread_changes WHERE candidate=?').run(key);
    this.store.append(t.sessionId, { type: 'session.rotated', engine: t.engine, reason: change.reason });
  }
  // A Claude assistant frame gives an input estimate only. Its result.usage
  // can include many model calls. Neither establishes a context window.
  estimate(t: Target, turn: string, input: number | null) {
    this.store.db
      .prepare(
        'UPDATE thread_meter SET last_input=?,sample_at=? WHERE key=? AND turn=? AND completed_at IS NULL',
      )
      .run(input, input === null ? null : this.clock(), binding(t), turn);
  }
  // Only fresh, completed work can open another maintenance window. No
  // wall-clock expiry, host lifecycle event or counter update can rearm it.
  activity(t: Target) {
    const row = this.store.db
      .prepare(
        `
      SELECT m.*,g.used,g.capacity,x.threshold,x.started,x.cache_minutes,
          EXISTS(SELECT 1 FROM thread_compactions c WHERE c.key=m.key AND c.turn=m.turn) OR
          EXISTS(SELECT 1 FROM thread_maintenance a WHERE a.key=m.key AND a.turn=m.turn) compacted
      FROM thread_meter m JOIN managed_threads g USING(key) LEFT JOIN thread_context x USING(key,turn) WHERE m.key=? AND g.archived IS NULL
    `,
      )
      .get(binding(t));
    if (!row) return;
    return {
      turn: String(row.turn),
      requests: Number(row.requests),
      token: digest([binding(t), row.turn, row.requests]),
      started: Number(row.started) || undefined,
      cacheMinutes: Number(row.cache_minutes) || undefined,
      used: Number(row.used) || undefined,
      baseline: Number(row.baseline) || undefined,
      compactAt: row.compact_at === null ? undefined : Number(row.compact_at),
      capacity: Number(row.capacity) || undefined,
      threshold: Number(row.threshold) || undefined,
      // Keep the handoff cost filter independent of idle compaction settings.
      point: row.capacity
        ? (t.engine==='claude' ? evaluationPoint(t.engine, Number(row.capacity), Number(row.threshold)) : 100_000)
        : undefined,
      idleSince: row.completed_at === null ? undefined : Number(row.completed_at),
      workSinceCompaction: row.completed_at !== null && !row.compacted,
      sampleAt: row.sample_at === null ? undefined : Number(row.sample_at),
      lastInput: row.last_input === null ? undefined : Number(row.last_input),
    };
  }
  precompactBlock(t: Target, threshold: number, cooldownMs = cooldown(), a = this.activity(t)) {
    if (!a?.workSinceCompaction) return 'no_new_work';
    if (!a.used || !a.capacity || !Number.isSafeInteger(threshold) || threshold <= 0)
      return 'unknown_context';
    if (a.used < threshold) return 'below_threshold';
    if (a.compactAt === undefined) return;
    if (this.clock() - a.compactAt < cooldownMs) return 'cooldown';
    // Growth is measured in tokens. A different window on the same model
    // does not invalidate that count. A model change resets the baseline.
    const growth = Math.max(8_000, Math.min(32_000, Math.ceil(threshold / 10)));
    if (a.baseline !== undefined && a.used - a.baseline < growth) return 'little_growth';
  }
  // Only use the latest completed input. A rejected maintenance attempt is
  // deliberately not treated as a cheap, newly compacted context.
  reminder(t: Target, policy = idleDefaults) {
    const engine = t.engine;
    if (engine !== 'codex' && engine !== 'claude' && engine !== 'antigravity') return;
    if (!policy[`${engine}Reminder`]) return;
    const a = this.activity(t);
    if (!a?.used || !a.capacity || a.used > a.capacity || !a.workSinceCompaction ||
        a.idleSince === undefined || this.pending(t)) return;
    const estimate = engine === 'antigravity' ? 80_000 : 64_000;
    if (a.used < evaluationPoint(engine, a.capacity, a.threshold, policy) ||
        estimate > Math.min(a.used, a.baseline ?? a.used) * (engine === 'antigravity' ? 0.4 : 0.5)) return;
    const pause = this.store.db.prepare('SELECT token,until_at FROM thread_reminders WHERE session=? AND engine=?')
      .get(t.sessionId, engine);
    const token = digest([a.token, a.used, a.capacity, a.baseline, policy]);
    if (pause?.token === token && pause.until_at === null) return;
    const recent = this.recentCompactions(t, a.requests);
    const frequent = recent >= 2 && !!a.baseline && a.baseline >= 0.9 * a.used;
    // No idle expiry assumption for Codex. Antigravity gets only the
    // long-inactivity rule. Claude's timer follows its selected idle window.
    if (!frequent && engine === 'codex') return;
    const delay = frequent ? (engine === 'claude' ? 60 : 120) :
      engine === 'claude' && policy.claude ? policy.claude : 1440;
    const earliest = Math.max(a.idleSince + delay * minute, Number(pause?.until_at ?? 0));
    return { earliest, token, used: a.used, capacity: a.capacity, estimate, recent, frequent, idleSince: a.idleSince };
  }

  defer(t: Target, token: string, days: 0 | 1 | 7) {
    this.store.db.prepare('INSERT OR REPLACE INTO thread_reminders VALUES(?,?,?,?)')
      .run(t.sessionId, t.engine, token, days ? this.clock() + days * 1440 * minute : null);
  }

  private recentCompactions(t: Target, requests: number) {
    return Number(this.store.db.prepare('SELECT count(*) n FROM thread_compactions WHERE key=? AND requests>?')
      .get(binding(t), Math.max(0, requests - 5))!.n);
  }

  workerCandidate(t: Target, policy = idleDefaults) {
    const engine = t.engine;
    if (engine !== 'claude' && engine !== 'codex' && engine !== 'antigravity') return false;
    const mode = policy[`${engine}Rotation`];
    if (mode === workerModes.off) return false;
    const a = this.activity(t);
    if (!a?.point || !a.used || a.used < a.point || a.idleSince === undefined || !a.workSinceCompaction)
      return false;
    const now = this.clock(),
      day = 1440 * minute;
    const row = this.store.db
      .prepare(
        `SELECT
      EXISTS(SELECT 1 FROM managed_threads WHERE session=? AND reason='checkpoint' AND archived>?) AS rotated
    `,
      )
      .get(t.sessionId, now - day)!;
    const idle = now - a.idleSince;
    if (row.rotated || idle < (t.engine === 'claude' ? 60 : 120) * minute) return false;
    // High-cost handoff scenario: setup + ten rounds of file reads + extra
    // tool outputs. These are input-equivalent budgets, not a billing API.
    const uncertain = t.engine === 'antigravity';
    const reserve = uncertain ? 80_000 : 64_000;
    const retained = a.baseline ?? a.used;
    // The minimum quiet period above limits churn. By default Codex must
    // show repeated, ineffective compactions even after days of inactivity.
    const longIdle = mode === workerModes.frequentOrIdle && idle >= day;
    const frequent = this.recentCompactions(t, a.requests) >= 2 && a.baseline && retained >= 0.9 * a.used;
    if (!longIdle && !frequent) return false;
    return reserve <= Math.min(a.used, retained) * (uncertain ? 0.4 : 0.5);
  }

  // A fresh tool set can change Claude's overhead without changing a
  // single conversation token. Re-evaluate the budget with that reading,
  // leaving the request count, cache clock and compaction history intact.
  checkReading(t: Target, prior: NonNullable<ReturnType<Threads['activity']>>, live: ContextReading) {
    if (t.engine === 'claude' && !live.threshold) return false;
    const key = binding(t);
    // Claude activity is checked against its journal, not the category
    // distribution. ACP only supplies a size for its replayed window.
    if (t.engine !== 'claude' && live.contextTokens !== prior.used) return false;
    if (
      live.capacity === prior.capacity &&
      live.threshold === prior.threshold &&
      live.contextTokens === prior.used
    )
      return true;
    if (this.activity(t)?.token !== prior.token) return false;
    this.store.transaction(() => {
      this.store.db
        .prepare('UPDATE managed_threads SET used=?,capacity=? WHERE key=?')
        .run(live.contextTokens, live.capacity, key);
      this.store.db
        .prepare('UPDATE thread_context SET threshold=?,breakdown=? WHERE key=? AND turn=?')
        .run(live.threshold ?? null, live.breakdown ? JSON.stringify(live.breakdown) : null, key, prior.turn);
    });
    return true;
  }

  due(t: Target, policy = idleDefaults) {
    const a = this.activity(t);
    const engine = t.engine;
    if (engine !== 'claude' && engine !== 'codex' && engine !== 'antigravity') return false;
    if (
      !policy[engine] ||
      !a?.workSinceCompaction ||
      !a.capacity ||
      !a.used ||
      a.used > a.capacity ||
      a.idleSince === undefined ||
      a.sampleAt === undefined ||
      a.started === undefined ||
      (engine === 'claude' && !a.threshold)
    )
      return false;
    // Only explicit 1h writes carry a known TTL. Never override evidence of a
    // short/mixed cache. For missing evidence, count inactivity from completion.
    if (a.cacheMinutes !== undefined && a.cacheMinutes !== 60) return false;
    const ttl = policy[engine] * minute;
    const now = this.clock();
    const remaining = (a.cacheMinutes === 60 ? a.started : a.idleSince) + ttl - now;
    const point = evaluationPoint(engine, a.capacity, a.threshold, policy);
    return (
      remaining <= idleLead &&
      remaining > minute &&
      now - a.idleSince >= 3 * minute &&
      !this.precompactBlock(t, point, cooldown(ttl), a)
    );
  }

  // Persist the claim before the first paid operation. An ambiguous failure,
  // including a server crash, never makes the same turn eligible again.
  claim(t: Target, token: string, mode: 'manual' | 'auto',policy=idleDefaults) {
    const a = this.activity(t);
    if (!a?.workSinceCompaction || token !== a.token || (mode === 'auto' && !this.due(t,policy)))
      throw new Fault('not_idle', 409);
    const key = binding(t);
    const row = this.store.db
      .prepare(
        `
      INSERT INTO thread_maintenance(key,turn,mode,status,at,before)
      SELECT key,turn,?,'unconfirmed',?,used FROM thread_meter JOIN managed_threads USING(key)
      WHERE key=? AND archived IS NULL RETURNING turn
    `,
      )
      .get(mode, this.clock(), key);
    if (!row) throw new Fault('native_changed', 409);
    return String(row.turn);
  }

  finish(t: Target, turn: string, result: CompactResult) {
    const db = this.store.db,
      key = binding(t),
      r = result.reading;
    const changed = db
      .prepare(
        `UPDATE thread_maintenance SET status=?,after=?
      WHERE key=? AND turn=? AND status='unconfirmed'`,
      )
      .run(result.confirmed ? 'confirmed' : 'unknown', r?.contextTokens ?? null, key, turn);
    if (!changed.changes) return;
    const current = db
      .prepare(
        `UPDATE thread_meter SET baseline=?,baseline_window=?,compact_at=?,sample_at=?,last_input=NULL
      WHERE key=? AND turn=?`,
      )
      .run(r?.contextTokens ?? null, r?.capacity ?? null, this.clock(), r ? this.clock() : null, key, turn);
    if (!current.changes) return;
    db.prepare(
      'UPDATE managed_threads SET used=?,capacity=?,compactions=compactions+? WHERE key=? AND archived IS NULL',
    ).run(r?.contextTokens ?? null, r?.capacity ?? null, Number(result.confirmed), key);
    db.prepare('UPDATE thread_context SET threshold=?,cache_minutes=NULL,breakdown=? WHERE key=? AND turn=?').run(
      r?.threshold ?? null, r?.breakdown ? JSON.stringify(r.breakdown) : null,
      key,
      turn,
    );
  }

  project({ event: e, seq, at, source }: Entry, state: State) {
    const ready = e.type === 'host.ready';
    const compact =
      e.type === 'tool.completed' &&
      e.tool === 'contextCompaction' &&
      (!e.status || e.status === 'completed');
    const receipt = e.type === 'input.delivery' && e.delivery === 'delivered' && e.evidence === 'native_item';
    if (
      !ready &&
      !compact &&
      !receipt &&
      e.type !== 'turn.started' &&
      e.type !== 'usage.updated' &&
      e.type !== 'turn.completed'
    )
      return;
    const t = targetOf(
      state,
      ready
        ? (e.provider as ChatProvider | undefined)
        : source === 'claude' || source === 'antigravity'
          ? source
          : undefined,
    );
    if (!t) return;
    const db = this.store.db,
      key = binding(t);
    if (ready) {
      this.remember(t, e.resumed ? undefined : at);
      db.prepare(
        'UPDATE managed_threads SET first_seq=coalesce(first_seq,?),last_seq=? WHERE key=? AND archived IS NULL',
      ).run(seq, seq, key);
      return;
    }
    const turn = e.turnId;
    if (typeof turn !== 'string' || !turn) return;
    if (e.type === 'turn.started' || receipt) {
      if (state.active?.turnId !== turn) return;
      const model =
        source === 'claude' || source === 'antigravity'
          ? state.chatBindings?.[source]?.model
          : state.binding?.model;
      // Capture the previous completed request on this exact binding before
      // clearing it. A host reopen or an extra receipt in a turn is not a gap.
      const prior = t.engine === 'antigravity' || t.engine === 'codex'
        ? db.prepare(`
            SELECT m.completed_at,m.model,
              EXISTS(SELECT 1 FROM thread_maintenance a WHERE a.key=m.key AND a.turn=m.turn) OR
              EXISTS(SELECT 1 FROM thread_compactions c WHERE c.key=m.key AND c.turn=m.turn) compacted
            FROM thread_meter m JOIN managed_threads g USING(key)
            WHERE m.key=? AND m.turn<>? AND m.completed_at<=? AND g.archived IS NULL
          `).get(key, turn, at)
        : undefined;
      const started = db
        .prepare(
          `
        INSERT INTO thread_meter(key,turn,model) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET turn=excluded.turn,model=excluded.model,receipt_seq=NULL,
          baseline=CASE WHEN model=excluded.model THEN baseline END,
          baseline_window=CASE WHEN model=excluded.model THEN baseline_window END,
          completed_at=NULL,sample_at=NULL,last_input=NULL WHERE turn<>excluded.turn
      `,
        )
        .run(key, turn, model ?? null);
      if (started.changes)
        db.prepare('INSERT OR REPLACE INTO thread_context(key,turn,started) VALUES(?,?,?)').run(
          key,
          turn,
          at,
        );
      if (started.changes)
        db.prepare('UPDATE managed_threads SET used=NULL,capacity=NULL WHERE key=? AND archived IS NULL').run(
          key,
        );
      // Messages.observed emits exactly one native receipt per message version,
      // including steers. Multiple model calls still belong to that one request.
      if (receipt)
        db.prepare(
          `
        UPDATE thread_meter SET requests=requests+1,receipt_seq=?
        WHERE key=? AND (receipt_seq IS NULL OR receipt_seq<?) AND completed_at IS NULL
      `,
        ).run(seq, key, seq);
      if (started.changes && prior) return {
        turn,
        idleMs: at - Number(prior.completed_at),
        compacted: !!prior.compacted,
        modelChanged: model && prior.model ? model !== prior.model : null,
      };
      return;
    }
    if (compact) {
      if (!e.itemId) return;
      const inserted = db
        .prepare(
          `
        INSERT OR IGNORE INTO thread_compactions(key,turn,item,at,requests)
        SELECT key,turn,?,?,requests FROM thread_meter WHERE key=? AND turn=?
      `,
        )
        .run(e.itemId, at, key, turn);
      if (!inserted.changes) return;
      const marker = db
        .prepare('SELECT post_sample FROM thread_context WHERE key=? AND turn=?')
        .get(key, turn);
      if (marker?.post_sample) {
        // Codex can emit its post-fold snapshot BEFORE item/completed.
        db.prepare('UPDATE thread_context SET post_sample=NULL WHERE key=?').run(key);
        db.prepare('UPDATE managed_threads SET last_seq=?,compactions=compactions+1 WHERE key=?').run(
          seq,
          key,
        );
        db.prepare(
          `UPDATE thread_meter SET compact_at=?,baseline=g.used,baseline_window=g.capacity
          FROM managed_threads g WHERE g.key=thread_meter.key AND g.key=?`,
        ).run(at, key);
        return;
      }
      db.prepare(
        `UPDATE thread_meter SET sample_at=NULL,last_input=NULL,compact_at=?,
        baseline=NULL,baseline_window=NULL WHERE key=?`,
      ).run(at, key);
      db.prepare(
        `UPDATE managed_threads SET last_seq=?,compactions=compactions+1,used=NULL,capacity=NULL
        WHERE key=? AND archived IS NULL`,
      ).run(seq, key);
    } else if (e.type === 'usage.updated') {
      // If no post-compaction reading arrives until a later request, treat
      // that first reading as the baseline too. Never assume a drop to zero.
      db.prepare(
        'UPDATE thread_context SET threshold=?,cache_minutes=?,post_sample=?,breakdown=? WHERE key=? AND turn=?',
      ).run(e.threshold ?? null, e.cacheMinutes ?? null, e.postCompact ? 1 : null,
        e.breakdown ? JSON.stringify(e.breakdown) : null,key, turn);
      const baseline = e.capacity ? e.contextTokens : null;
      const updated = db
        .prepare(
          `
        UPDATE thread_meter SET sample_at=?,
          baseline=CASE WHEN compact_at IS NOT NULL THEN coalesce(baseline,?) END,
          baseline_window=CASE WHEN compact_at IS NOT NULL THEN coalesce(baseline_window,?) END
        WHERE key=? AND turn=?
      `,
        )
        .run(at, baseline, e.capacity ?? null, key, turn);
      if (updated.changes)
        db.prepare(
          'UPDATE managed_threads SET last_seq=?,used=?,capacity=? WHERE key=? AND archived IS NULL',
        ).run(seq, e.contextTokens, e.capacity ?? null, key);
    } else if (e.type === 'turn.completed' && e.status === 'completed' && !e.reconciled) {
      // A journal reconciliation establishes an outcome, not when the
      // original request finished. Never start a cache timer on recovery.
      const completed = db
        .prepare(
          `
        UPDATE thread_meter SET completed_at=? WHERE key=? AND turn=?
          AND receipt_seq IS NOT NULL AND completed_at IS NULL
      `,
        )
        .run(at, key, turn);
      if (completed.changes)
        db.prepare('UPDATE managed_threads SET last_at=?,last_seq=? WHERE key=? AND archived IS NULL').run(
          at,
          seq,
          key,
        );
    }
  }
  view(t: Target) {
    const revision = binding(t);
    const status = this.pending(t);
    const activity = this.activity(t);
    const recent = this.store.db
      .prepare(
        `SELECT engine,archived,reason,created,last_at lastAt,compactions,used,capacity,
       (SELECT model FROM thread_meter m WHERE m.key=g.key) measured_model,
       (SELECT threshold FROM thread_context x WHERE x.key=g.key) threshold,
       (SELECT breakdown FROM thread_context x WHERE x.key=g.key) breakdown,
       (SELECT count(*) FROM thread_compactions c WHERE c.key=g.key) native_count,
       (SELECT count(*) FROM thread_maintenance a WHERE a.key=g.key AND a.mode='manual' AND a.status='confirmed') manual,
       (SELECT count(*) FROM thread_maintenance a WHERE a.key=g.key AND a.mode='auto' AND a.status='confirmed') auto,
       (SELECT status FROM thread_maintenance a JOIN thread_meter m USING(key,turn) WHERE a.key=g.key) outcome,
       key=? AS current FROM managed_threads g WHERE session=? ORDER BY archived IS NULL DESC,archived DESC LIMIT 9`,
      )
      .all(revision, t.sessionId)
      .map((r) => ({
        current: !!r.current,
        measuredModel: typeof r.measured_model === 'string' ? r.measured_model : undefined,
        engine: String(r.engine),
        archived: Number(r.archived) || undefined,
        reason: r.reason as Reason | undefined,
        created: Number(r.created) || undefined,
        lastAt: Number(r.lastAt) || undefined,
        compactions: Number(r.compactions),
        nativeCount: Number(r.native_count),
        manual: Number(r.manual),
        auto: Number(r.auto),
        threshold: Number(r.threshold) || undefined,
        breakdown: r.breakdown && r.used ? JSON.parse(String(r.breakdown)) as Breakdown : undefined,
        unknown: r.outcome === 'unknown' || r.outcome === 'unconfirmed',
        used: r.used === null ? undefined : Number(r.used),
        capacity: Number(r.capacity) || undefined,
      }));
    // The maintenance row holds both measurements for one operation. Its
    // timestamp is submission time. compact_at is the completion timestamp
    // only while no later native fold or maintenance attempt supersedes it.
    const last = recent.some(r => r.current && r.compactions) && this.store.db.prepare(`
      SELECT a.before, a.after, m.compact_at AS finished
      FROM thread_meter m JOIN thread_maintenance a USING(key)
      WHERE m.key=? AND a.rowid=(
        SELECT rowid FROM thread_maintenance WHERE key=m.key ORDER BY at DESC,rowid DESC LIMIT 1
      ) AND a.status='confirmed' AND a.before IS NOT NULL AND a.after IS NOT NULL
        AND m.compact_at>=a.at
        AND NOT EXISTS(SELECT 1 FROM thread_compactions c WHERE c.key=m.key AND c.at>=a.at)
    `).get(revision);
    return {
      revision,
      lastCompaction: last ? {
        at: Number(last.finished), before: Number(last.before), after: Number(last.after),
      } : undefined,
      compactToken: activity?.workSinceCompaction ? activity.token : undefined,
      pending: status?.reason,
      cancellable: status?.fresh && status.reason === 'manual',
      recent,
    };
  }
}
