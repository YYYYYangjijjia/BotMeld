import { DatabaseSync } from 'node:sqlite';
import { Fault } from './common.ts';
import type { Ref, Role } from './commands.ts';
import type { EngineEvent } from './codex/events.ts';
import type { ChatBinding, ChatProvider } from './chat-engines.ts';
import type { StopResult } from './codex/session.ts';
import type { Diagnostic, Recovery } from './recovery.ts';

export type Review = {
  provider?: ChatProvider;
  at?: number;
  messageId?: string;
  taskId?: string;
  id: string;
  reason: string;
  turnId?: string;
  stop?: StopResult;
  diagnostic?: Diagnostic;
  canRecheck?: boolean;
  verificationOnly?: true;
  outcome?: 'completed' | 'failed' | 'interrupted';
};
export type Active = {
  provider?: ChatProvider;
  turnId: string;
  silent?: true;
  phase: 'starting' | 'running' | 'stopping';
  taskId?: string;
  questions: (Extract<EngineEvent, { type: 'request.opened' }> & {
    taskId?: string;
    taskVersion?: number;
    run?: number;
    at?: number;
    expiresAt?: number;
  })[];
};
export type Work = {
  id: string;
  text?: string;
  ref?: Ref;
  automatic?: boolean;
  taskId?: string;
  managed?: boolean;
  // A quota continuation keeps the original input version, not its native attempt.
  resumeOf?: string;
};
export type State = {
  id: string;
  role: Role;
  paused: boolean;
  archived: boolean;
  chatBindings?: Partial<Record<ChatProvider, ChatBinding>>;
  binding?: { ephemeral?: true; nativeId: string; accountKey: string; model: string; toolNames?: string[]; scopedMemory?: true; profileHash?: string };
  active?: Active;
  followups?: Active['questions'];
  background?: 'busy' | 'unknown';
  queue: Work[];
  review?: Review;
  recovery?: Recovery;
  // Private correlation persisted in the same transaction as the first
  // sending event. Never expose the provider's session or turn identifiers.
  flight?: {
    handoff?: string;
    folders?: { target: string; snapshot: string };
    profileHash?: string;
    core?: string;
    discovery?: {summary:string;known:string[];suggested:string[]};
    turnId: string;
    bindingKey: string;
    provider?: ChatProvider;
    nativeTurnId?: string;
    taskId?: string;
    shared?: boolean;
    silent?: boolean;
    wasPaused?: boolean;
    reviewId?: string;
  };
};
export type Receipt = {
  id: string;
  sessionId: string;
  turnId?: string;
  stop?: StopResult;
  messageId?: string;
  version?: number;
  taskVersion?: number;
  seq?: number;
  at?: number;
  received?: true;
};
type Outcome = { value: Receipt } | { error: string; status: number };
export type JournalEvent =
  | (EngineEvent & {
      messageId?: string;
      version?: number;
      references?: Ref[];
      taskId?: string;
      senderId?: string;
    })
  | {
      type:
        | `session.${string}`
        | `input.${string}`
        | `host.${string}`
        | `task.${string}`
        | `attachment.${string}`
        | `board.${string}`
        | `device.${string}`
        | `inbox.${string}`;
      [key: string]: unknown;
    };
export type Source = ChatProvider | 'server' | 'codex' | 'user';
export type Entry = { seq: number; at: number; sessionId: string; source: Source; event: JournalEvent };

// One process owns the file. A second process must not take over live bindings.
export class Store {
  readonly db: DatabaseSync;
  // A synchronous projection may add related work events in the same commit.
  projectWork?: (entry: Entry, state: State) => void;
  private changed = false;
  private admittingDevice?: string;
  private readonly clock: () => number;
  private readonly listeners = new Set<() => void>();

  constructor(path: string, scope: string, clock: () => number = Date.now, legacyScope?: string | (() => string)) {
    this.clock = clock;
    const db = (this.db = new DatabaseSync(path, {
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
    }));
    try {
      db.exec(`
        PRAGMA locking_mode=EXCLUSIVE;
        PRAGMA synchronous=FULL;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,state TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS commands(
          id TEXT PRIMARY KEY,session_id TEXT NOT NULL,digest TEXT NOT NULL,outcome TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS command_devices(id TEXT PRIMARY KEY,device TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS events(
          seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
          session_id TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS by_session ON events(session_id,seq);
        COMMIT;
      `);
      db.prepare("INSERT OR IGNORE INTO meta VALUES('scope',?)").run(scope);
      // Migrate only the exact old binding. Never adopt a different account home or workspace.
      const saved = db.prepare("SELECT value FROM meta WHERE key='scope'").get()?.value;
      if (saved !== scope) {
        const previous = typeof legacyScope === 'function' ? legacyScope() : legacyScope;
        if (!previous || previous !== saved) throw new Fault('different_workspace', 409);
        db.prepare("UPDATE meta SET value=? WHERE key='scope' AND value=?").run(scope, previous);
      }
    } catch (e) {
      db.close();
      if ((e as { errcode?: number }).errcode === 5) throw new Fault('database_in_use', 409);
      throw e;
    }
  }

  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    let result: T;
    try {
      result = fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.changed = false;
      this.db.exec('ROLLBACK');
      throw e;
    }
    if (this.changed) {
      this.changed = false;
      for (const wake of this.listeners) wake();
    }
    return result;
  }

  append(sessionId: string, event: JournalEvent, source: Source = 'server'): Entry {
    if (!this.db.isTransaction) throw new Fault('transaction_required');
    const at = this.clock();
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO events(at,session_id,source,payload) VALUES(?,?,?,?)')
      .run(at, sessionId, source, JSON.stringify(event));
    this.changed = true;
    return { seq: Number(lastInsertRowid), at, sessionId, event, source };
  }

  sessions(): State[] {
    return this.db
      .prepare('SELECT state FROM sessions ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(String(row.state)) as State);
  }

  interruptedCommands() {
    const sessions = this.db.prepare('SELECT DISTINCT session_id FROM commands WHERE outcome IS NULL').all();
    return new Set(sessions.map((row) => String(row.session_id)));
  }
  finishInterrupted() {
    this.db
      .prepare('UPDATE commands SET outcome=? WHERE outcome IS NULL')
      .run(JSON.stringify({ error: 'receipt_uncertain', status: 409 }));
  }

  // Authentication is scoped to synchronous admission. Later asynchronous
  // steps retrieve the immutable device identity by command ID.
  fromDevice<T>(id: string, fn: () => T): T {
    const prev = this.admittingDevice;
    this.admittingDevice = id;
    try {
      return fn();
    } finally {
      this.admittingDevice = prev;
    }
  }
  sourceDevice(id: string) {
    const row = this.db.prepare('SELECT device FROM command_devices WHERE id=?').get(id);
    return row ? String(row.device) : undefined;
  }
  reserve(id: string, sessionId: string, hash: string): Receipt | undefined {
    const row = this.db.prepare('SELECT digest,outcome FROM commands WHERE id=?').get(id);
    if (!row) {
      this.transaction(() => {
        this.db.prepare('INSERT INTO commands(id,session_id,digest) VALUES(?,?,?)').run(id, sessionId, hash);
        if (this.admittingDevice)
          this.db.prepare('INSERT INTO command_devices VALUES(?,?)').run(id, this.admittingDevice);
      });
      return;
    }
    if (row.digest !== hash) throw new Fault('command_id_conflict', 409);
    if (!row.outcome) throw new Fault('command_in_progress', 409);
    const result = JSON.parse(String(row.outcome)) as Outcome;
    if ('error' in result) throw new Fault(result.error, result.status);
    return result.value;
  }
  finish(id: string, outcome: Outcome) {
    this.db
      .prepare('UPDATE commands SET outcome=? WHERE id=? AND outcome IS NULL')
      .run(JSON.stringify(outcome), id);
  }

  // State and its visible event cross the same durable boundary.
  record(
    state: State,
    event: JournalEvent,
    source: Source = 'server',
    update = true,
    receipt?: Receipt,
    project?: (seq: number, at: number) => void,
  ) {
    this.transaction(() => {
      if (update)
        this.db
          .prepare(
            'INSERT INTO sessions(id,state) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state',
          )
          .run(state.id, JSON.stringify(state));
      const entry = this.append(state.id, event, source);
      project?.(entry.seq, entry.at);
      this.projectWork?.(entry, state);
      if (receipt) this.finish(receipt.id, { value: receipt });
    });
  }

  latest(): number {
    return Number(this.db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM events').get()!.seq);
  }
  after(cursor: number, count = 100): Entry[] {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.latest())
      throw new Fault('invalid_cursor', 409);
    if (!Number.isSafeInteger(count) || count <= 0 || count > 256) throw new Fault('invalid_limit', 400);
    const rows: Entry[] = [];
    let size = 0;
    for (const row of this.db
      .prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?')
      .iterate(cursor, count)) {
      const payload = String(row.payload);
      size += Buffer.byteLength(payload);
      if (rows.length && size > 512 * 1024) break;
      rows.push({
        seq: Number(row.seq),
        at: Number(row.at),
        sessionId: String(row.session_id),
        source: row.source as Source,
        event: JSON.parse(payload),
      });
    }
    return rows;
  }
  subscribe(wake: () => void) {
    this.listeners.add(wake);
    return () => {
      this.listeners.delete(wake);
    };
  }
  close() {
    this.listeners.clear();
    this.db.close();
  }
}
