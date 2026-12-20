// Only managed sessions have a generation history. The private engine IDs
// never leave SQLite and cannot be used to restore an archived writer.
import { Fault } from './common.ts';
import { binding, type Target } from './handoff.ts';
import type { ChatProvider } from './chat-engines.ts';
import type { State, Store, Entry } from './store.ts';

type Reason = 'manual' | 'context_full' | 'thread_missing' | 'ephemeral_ended';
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
      CREATE TABLE IF NOT EXISTS thread_changes(
        session TEXT NOT NULL, engine TEXT NOT NULL, prior TEXT NOT NULL, reason TEXT NOT NULL, candidate TEXT,
        PRIMARY KEY(session,engine)
      ) STRICT;
    `);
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
      .prepare('SELECT prior,reason,candidate FROM thread_changes WHERE session=? AND engine=?')
      .get(t.sessionId, t.engine);
    if (!r) return;
    const key = binding(t);
    if ((r.candidate ?? r.prior) !== key) throw new Fault('native_changed', 409);
    return { fresh: !r.candidate, reason: r.reason as Reason };
  }
  request(t: Target, reason: Reason) {
    this.remember(t);
    if (this.pending(t)) throw new Fault('not_idle', 409);
    this.store.db
      .prepare('INSERT INTO thread_changes(session,engine,prior,reason) VALUES(?,?,?,?)')
      .run(t.sessionId, t.engine, binding(t), reason);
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
    if (reason === 'thread_missing') this.request(prior, reason);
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
  project({ event: e, seq, at, source }: Entry, state: State) {
    const ready = e.type === 'host.ready';
    const compact =
      e.type === 'tool.completed' &&
      e.tool === 'contextCompaction' &&
      (!e.status || e.status === 'completed');
    if (!ready && !compact && e.type !== 'usage.updated' && e.type !== 'turn.completed') return;
    const t = targetOf(
      state,
      ready
        ? (e.provider as ChatProvider | undefined)
        : source === 'claude' || source === 'antigravity'
          ? source
          : undefined,
    );
    if (!t) return;
    if (ready) this.remember(t, e.resumed ? undefined : at);
    this.store.db
      .prepare(
        `UPDATE managed_threads SET last_at=?,first_seq=coalesce(first_seq,?),last_seq=?,
      compactions=compactions+?,used=coalesce(?,used),capacity=coalesce(?,capacity) WHERE key=? AND archived IS NULL`,
      )
      .run(
        at,
        seq,
        seq,
        Number(compact),
        e.type === 'usage.updated' && e.capacity ? e.contextTokens : null,
        e.type === 'usage.updated' ? (e.capacity ?? null) : null,
        binding(t),
      );
  }
  view(t: Target) {
    const revision = binding(t);
    const status = this.pending(t);
    const recent = this.store.db
      .prepare(
        `SELECT engine,archived,reason,created,last_at lastAt,compactions,used,capacity,
       key=? AS current FROM managed_threads WHERE session=? ORDER BY archived IS NULL DESC,archived DESC LIMIT 9`,
      )
      .all(revision, t.sessionId)
      .map((r) => ({
        current: !!r.current,
        engine: String(r.engine),
        archived: Number(r.archived) || undefined,
        reason: r.reason as Reason | undefined,
        created: Number(r.created) || undefined,
        lastAt: Number(r.lastAt) || undefined,
        compactions: Number(r.compactions),
        used: r.used === null ? undefined : Number(r.used),
        capacity: Number(r.capacity) || undefined,
      }));
    return {
      revision,
      pending: status?.reason,
      cancellable: status?.fresh && status.reason === 'manual',
      recent,
    };
  }
}
