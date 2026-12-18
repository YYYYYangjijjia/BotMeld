import { digest, Fault, inputText, safeId } from './common.ts';
import type { Store } from './store.ts';

export type Target = { sessionId: string; engine: string; accountKey: string; nativeId: string };
type Fact =
  | { key: string; kind: 'withdrawn' }
  | {
      key: string;
      kind: 'goal' | 'constraint' | 'decision' | 'task' | 'question' | 'result';
      summary: string;
      replaces?: string;
    }
  | { key: string; kind: 'artifact'; fileId: string; version: string };
export type Change =
  | (Fact & { seq: number })
  | {
      key: 'history';
      kind: 'conversation';
      seq: number;
      history: ReturnType<import('./history.ts').History['recent']>;
    };
type Delivery =
  | { status: 'ready'; id: string; after: number; through: number; changes: Change[] }
  | { status: 'check'; id: string }
  | { status: 'current'; through: number };

export function binding(t: Target) {
  return digest([
    safeId(t.sessionId),
    safeId(t.engine),
    inputText(t.accountKey, 256),
    inputText(t.nativeId, 512),
  ]);
}

export class Handoffs {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS handoff(
        target TEXT PRIMARY KEY,cursor INTEGER NOT NULL,pending TEXT,until_seq INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS acknowledgments(
        target TEXT NOT NULL,batch TEXT NOT NULL,through INTEGER NOT NULL,PRIMARY KEY(target,batch)
      ) STRICT;
    `);
  }

  publish(sessionId: string, fact: Fact) {
    const state = this.store.sessions().find((s) => s.id === sessionId);
    if (!state) throw new Fault('session_not_found', 404);
    const key = safeId(fact.key);
    let curated: Fact;
    const kind = fact.kind;
    switch (kind) {
      case 'withdrawn':
        curated = { key, kind };
        break;
      case 'artifact':
        curated = { key, kind, fileId: safeId(fact.fileId), version: safeId(fact.version) };
        break;
      case 'goal':
      case 'constraint':
      case 'decision':
      case 'task':
      case 'question':
      case 'result':
        curated = {
          key,
          kind,
          summary: inputText(fact.summary, 320),
          replaces: fact.replaces === undefined ? undefined : safeId(fact.replaces),
        };
        break;
      default:
        throw new Fault('invalid_fact', 400);
    }
    this.store.record(state, { type: 'session.fact', fact: curated }, 'server', false);
  }

  cursor(t: Target) {
    return Number(
      this.store.db.prepare('SELECT cursor FROM handoff WHERE target=?').get(binding(t))?.cursor ?? 0,
    );
  }

  prepare(t: Target, canRead: (fact: Fact) => boolean): Delivery {
    const target = binding(t);
    const db = this.store.db;
    const previous = db.prepare('SELECT pending,cursor FROM handoff WHERE target=?').get(target);
    if (previous?.pending) return { status: 'check', id: String(previous.pending) };
    const after = Number(previous?.cursor ?? 0);
    // Resolve revisions and withdrawals *before* paginating or applying permissions.
    // A revoked or superseded report must never fall back to its older version.
    const rows = db
      .prepare(
        `
      SELECT seq, fact FROM (
        SELECT seq,json_extract(payload,'$.fact') AS fact,
        row_number() OVER (PARTITION BY json_extract(payload,'$.fact.key') ORDER BY seq DESC) AS pos
        FROM events WHERE session_id=? AND seq>? AND json_extract(payload,'$.type')='session.fact'
      ) WHERE pos=1 ORDER BY seq LIMIT 24
    `,
      )
      .all(t.sessionId, after);
    if (!rows.length) return { status: 'current', through: after };
    const through = Number(rows.at(-1)!.seq);
    const changes: Change[] = [];
    for (const row of rows) {
      const fact = JSON.parse(String(row.fact)) as Fact;
      if (canRead(fact)) changes.push({ ...fact, seq: Number(row.seq) });
    }
    return this.stage(t, through, changes);
  }

  // Runtime projects current revisions directly from the work ledger. Never
  // persist a second copy of their text or a reusable prompt.
  stage(t: Target, through: number, changes: Change[]): Extract<Delivery, { status: 'ready' }> {
    const target = binding(t);
    const db = this.store.db;
    const after = this.cursor(t);
    const id = digest([target, after, through, changes]);
    db.prepare(
      `INSERT INTO handoff VALUES(?,?,?,?)
      ON CONFLICT(target) DO UPDATE SET pending=excluded.pending,until_seq=excluded.until_seq`,
    ).run(target, after, id, through);
    return { status: 'ready', id, after, through, changes };
  }

  // A missing receipt is not evidence of failure. Only a verified negative
  // allows preparation again, including a fresh access check.
  settle(t: Target, id: string, result: 'received' | 'not_received') {
    const target = binding(t);
    const db = this.store.db;
    return this.store.transaction(() => {
      const prior = db
        .prepare('SELECT through FROM acknowledgments WHERE target=? AND batch=?')
        .get(target, id);
      if (prior) return Number(prior.through);
      const row = db.prepare('SELECT * FROM handoff WHERE target=? AND pending=?').get(target, id);
      if (!row) throw new Fault('wrong_batch', 409);
      let through = Number(row.cursor);
      if (result === 'received') {
        through = Number(row.until_seq);
        db.prepare('INSERT INTO acknowledgments VALUES(?,?,?)').run(target, id, through);
      } else if (result !== 'not_received') throw new Fault('invalid_receipt', 400);
      db.prepare('UPDATE handoff SET cursor=?,pending=NULL,until_seq=NULL WHERE target=?').run(
        through,
        target,
      );
      return through;
    });
  }
}
