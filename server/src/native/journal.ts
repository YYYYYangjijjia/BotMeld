import { digest, Fault } from '../common.ts';
import type { Store } from '../store.ts';
import type { NativeThread } from './provider.ts';
import type { NativeRun } from './contracts.ts';

export type Link = {
  key: string;
  projectId: string;
  thread: NativeThread;
  origin?: { target: string; pin: string; name: string };
  epoch: number;
  writable: boolean;
  allowedBots: string[];
  following: boolean;
  followers: string[];
  controller?: string;
  reviewed?: string;
  invalid?: string;
  authority?: string;
  revision?: string;
  readerRevision?: string;
  grants?: Record<string, string>;
  watches?: Record<string, string>;
  generation?: string;
};

export function sameBinding(a: NativeThread, b: NativeThread) {
  return (
    a.id === b.id &&
    a.engine === b.engine &&
    a.cwd === b.cwd &&
    a.account === b.account &&
    a.profile === b.profile &&
    (!a.fileIdentity || a.fileIdentity === b.fileIdentity)
  );
}
export const bindingKey = (projectId: string, t: Pick<NativeThread, 'engine' | 'id'>) =>
  digest([projectId, t.engine, t.id]);
export const version = (link: Link) =>
  digest([
    link.key,
    link.revision,
    link.epoch,
    link.thread.version,
    link.thread.externalTurn,
    link.thread.account,
    link.thread.profile,
    link.invalid,
    ...(link.origin ? [link.origin] : []),
    ...(link.thread.readLocation ? [link.thread.readLocation.pin] : []),
  ]);

// The engine owns all transcript data. Durable rows carry only references,
// grants, operation fingerprints and delivery / control receipts.
export class NativeJournal {
  private readonly store: Store;
  // A native provider may derive a title from the first user message. Keep
  // display strings out of the persistent link and handover records.
  private readonly titles = new Map<string, string>();
  private decode(data: string): Link {
    const link = JSON.parse(data) as Link;
    link.thread.title = this.titles.get(link.key) ?? link.thread.engine;
    return link;
  }
  constructor(store: Store) {
    this.store = store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS native_links (
        key TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS native_receipts (
        id TEXT PRIMARY KEY, key TEXT NOT NULL, data TEXT NOT NULL, done INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS native_receipts_by_key ON native_receipts(key);
      CREATE TABLE IF NOT EXISTS native_commands (
        id TEXT PRIMARY KEY, hash TEXT NOT NULL, result TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS native_handover (
        session TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, project TEXT NOT NULL, identity TEXT NOT NULL
      ) STRICT;
    `);
    store.transaction(() => {
      for (const { key, data } of this.db
        .prepare('SELECT key,data FROM native_receipts WHERE done=0')
        .all()) {
        const run = JSON.parse(String(data)) as NativeRun;
        run.phase = run.phase === 'opening' ? 'rejected' : 'uncertain';
        run.endedAt = Date.now();
        run.reason = 'native_interrupted_unknown';
        this.saveReceipt(String(key), run, true);
      }
    });
  }
  private get db() {
    return this.store.db;
  }
  get(key: string): Link | undefined {
    const row = this.db.prepare('SELECT data FROM native_links WHERE key=?').get(key);
    if (row) return this.decode(String(row.data));
  }
  list(projectId?: string): Link[] {
    return this.db
      .prepare('SELECT data FROM native_links WHERE ? IS NULL OR project=?')
      .all(projectId ?? null, projectId ?? null)
      .map((r) => this.decode(String(r.data)));
  }
  put(l: Link) {
    this.titles.set(l.key, l.thread.title);
    this.db
      .prepare('INSERT OR REPLACE INTO native_links VALUES(?,?,?)')
      .run(l.key, l.projectId, JSON.stringify({ ...l, thread: { ...l.thread, title: undefined } }));
  }
  drop(key: string) {
    this.titles.delete(key);
    this.db.prepare('DELETE FROM native_links WHERE key=?').run(key);
  }
  away(session: string) {
    const row = this.db.prepare('SELECT key,project FROM native_handover WHERE session=?').get(session);
    return row ? { key: String(row.key), projectId: String(row.project) } : undefined;
  }
  handoff(session: string) {
    const row = this.db.prepare('SELECT identity FROM native_handover WHERE session=?').get(session);
    return row ? (JSON.parse(String(row.identity)) as NativeThread) : undefined;
  }
  transfer(session: string, key: string, project: string, identity?: NativeThread) {
    if (identity)
      this.db
        .prepare('INSERT INTO native_handover VALUES(?,?,?,?)')
        .run(session, key, project, JSON.stringify({ ...identity, title: undefined }));
    else this.db.prepare('DELETE FROM native_handover WHERE session=? AND key=?').run(session, key);
    this.store.append(session, { type: 'session.nativeControl', key, external: !!identity }, 'user');
  }
  boundary(sid: string) {
    return Number(
      this.db
        .prepare(
          "SELECT max(seq) AS seq FROM events WHERE session_id=? AND json_extract(payload,'$.type') IN ('session.nativeControl','session.starting')",
        )
        .get(sid)?.seq ?? 0,
    );
  }
  receipts(key: string, limit = 16): NativeRun[] {
    return this.db
      .prepare('SELECT data FROM native_receipts WHERE key=? ORDER BY rowid DESC LIMIT ?')
      .all(this.get(key)?.generation ?? key, limit)
      .map((r) => JSON.parse(String(r.data)));
  }
  write(key: string, run: NativeRun, done = false) {
    this.saveReceipt(this.get(key)?.generation ?? key, run, done);
  }
  private saveReceipt(key: string, run: NativeRun, done: boolean) {
    const { text, tools, approval, ...receipt } = run;
    this.db
      .prepare(
        `INSERT INTO native_receipts VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,done=excluded.done`,
      )
      .run(run.id, key, JSON.stringify(receipt), done ? 1 : 0);
  }
  replay(id: string, hash: string) {
    const row = this.db.prepare('SELECT * FROM native_commands WHERE id=?').get(id);
    if (!row) return;
    if (row.hash !== hash) throw new Fault('native_conflict', 409);
    return { convertedSession: row.result ? String(row.result) : undefined };
  }
  commit(id: string, hash: string, key: string, result?: string) {
    this.db.prepare('INSERT INTO native_commands VALUES(?,?,?)').run(id, hash, result ?? null);
    this.touch(key);
  }
  touch(key: string) {
    this.store.append('server', { type: 'session.native', key });
  }
}
