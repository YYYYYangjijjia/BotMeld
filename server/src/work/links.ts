import { Fault, safeId, inputText, type Dict } from '../common.ts';
import { identifiers, sameScope, terminal, type Task, type Member } from './model.ts';
import type { Ledger } from './ledger.ts';

// Edges are immutable. A new task can depend only on already persisted tasks,
// so neither self references nor cycles can be introduced by a later update.
export class TaskLinks {
  readonly ledger: Ledger;
  constructor(l: Ledger) {
    this.ledger = l;
    l.db.exec(`CREATE TABLE IF NOT EXISTS task_links(
      upstream TEXT NOT NULL, downstream TEXT NOT NULL, kind TEXT NOT NULL,
      PRIMARY KEY(upstream,downstream,kind)
    ) STRICT`);
  }
  bind(t: Task, actor: Member, input: Dict, after?: Task) {
    const l = this.ledger;
    const needs = identifiers(input.needs);
    if (needs.length && (input.workerId !== undefined || t.previous))
      throw new Fault('invalid_dependency_worker', 409);
    // A completed prerequisite never makes an explicitly chosen Worker wait.
    if (after && !needs.includes(after.id)) needs.push(after.id);
    const link = (upstream: string, kind: 'needs' | 'parent' | 'continue') => {
      if (upstream === t.id) throw new Fault('invalid_dependency', 409);
      const source = l.require(actor, upstream);
      if (!sameScope(source.scope, t.scope) || source.stale || source.status === 'cancelled')
        throw new Fault('invalid_dependency', 409);
      l.db.prepare('INSERT INTO task_links VALUES(?,?,?)').run(upstream, t.id, kind);
      return source;
    };
    if (input.reason !== undefined) t.reason = inputText(input.reason, 500);
    if (input.parentTaskId !== undefined) {
      const p = link(safeId(input.parentTaskId), 'parent');
      if (p.ownerId !== actor.id || terminal(p)) throw new Fault('invalid_parent', 409);
      t.parentTaskId = p.id;
      const prior = p.chain ?? [...new Set([p.origin.botId, p.ownerId])];
      // The chain only grows when the owner changes. Also bound same-owner
      // descendants, including trees created before the depth limit existed.
      for (let parent = p, depth = 1; parent.parentTaskId; depth++) {
        if (depth >= 31) throw new Fault('delegation_cycle',409);
        parent = l.task(parent.parentTaskId);
      }
      if (prior.length >= 32 || (t.ownerId !== actor.id && prior.includes(t.ownerId)))
        throw new Fault('delegation_cycle', 409);
      t.chain = t.ownerId === actor.id ? prior : [...prior, t.ownerId];
      t.boardRefs = p.boardRefs;
      t.origin = p.origin;
      t.reportTo = p.reportTo;
      l.db
        .prepare(
          `INSERT OR IGNORE INTO task_sources
        SELECT session,message,version,? FROM task_sources WHERE task=?`,
        )
        .run(t.id, p.id);
    }
    if (t.previous?.mode === 'continue') link(t.previous.id, 'continue');
    if (needs.length) {
      t.needs = needs;
      for (const id of needs) link(id, 'needs');
      if (!this.ready(t)) t.status = 'blocked';
    }
    return t.status !== 'blocked';
  }
  ready(t: Task) {
    return (
      !t.stale &&
      (t.needs ?? []).every((id) => {
        const p = this.ledger.task(id);
        return !p.stale && p.status === 'accepted';
      })
    );
  }
  unblocked(id: string) {
    const l = this.ledger;
    return l.db
      .prepare("SELECT downstream FROM task_links WHERE upstream=? AND kind='needs'")
      .all(id)
      .map((r) => l.task(String(r.downstream)))
      .filter((t) => t.status === 'blocked' && this.ready(t));
  }
  invalidate(id: string) {
    const l = this.ledger;
    const rows = l.db
      .prepare(
        `WITH RECURSIVE impacted(id) AS (
        SELECT downstream FROM task_links WHERE upstream=?
        UNION SELECT downstream FROM task_links JOIN impacted ON upstream=impacted.id
      ) SELECT id FROM impacted`,
      )
      .all(id);
    for (const row of rows) {
      const t = l.task(String(row.id));
      if (t.stale || t.status === 'cancelled') continue;
      t.stale = true;
      if (!terminal(t) && !t.stop && t.status !== 'paused') t.status = 'needs_check';
      l.record(t, 'upstream_changed', { upstream: id });
    }
  }
}
