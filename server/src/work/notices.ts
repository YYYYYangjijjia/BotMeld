import { Fault, inputText, safeId } from '../common.ts';
import { localId, type Member } from './model.ts';
import type { Ledger } from './ledger.ts';
import type { Entry } from '../store.ts';
import type { Ref } from '../commands.ts';

export type Notice = {
  id: string;
  memberId: string;
  sessionId: string;
  native?: { key: string; generation: string; status: string };
  source: 'native' | 'mention' | 'decision' | 'change' | 'subscription' | 'reminder' | 'result' | 'exception';
  projectId?: string;
  post?: Ref;
  taskId?: string;
  version?: number;
  subscription?: string;
  rules?: string[];
  // For a direct mention matching rules are context only. Its delivery never depends on them.
  matchedRules?: string[];
  incidentId?: string;
  incidentAction?: string;
  timerId?: string;
  epoch?: number;
  state: string;
  seq: number;
  at: number;
  updatedAt: number;
  turn?: string;
  readAt?: number;
  response?: { state: 'replied' | 'incomplete'; at: number };
};
export type Timer = {
  id: string;
  memberId: string;
  at: number;
  text: string;
  title?: string;
  expiresAt: number;
  mode: 'alert' | 'followup';
  sessionId: string;
  basedOn: Ref[];
  // Each cross-session change retains its own human source and grant generation.
  managers?: { memberId: string; source: Ref; epoch?: number }[];
  taskId?: string;
  version?: number;
  accessEpoch?: number;
  routineId?: string;
  routineRevision?: number;
  trial?: boolean;
};

// Keep the full instruction separate. A missing title costs no model call.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function scheduleTitle(title: unknown, text: string) {
  if (title !== undefined) return inputText(title, 80).trim().replace(/\s+/gu, ' ');
  const line = text.trim().split(/[\r\n]/u, 1)[0]!.replace(/\s+/gu, ' ');
  let length = 0;
  for (const { index, segment } of graphemes.segment(line)) {
    // A single grapheme can span many UTF-16 units. The generated value
    // must still fit the 80-unit title field on a later edit.
    if (++length > 16 || index + segment.length > 79) return line.slice(0, index).trimEnd() + '…';
  }
  return line;
}

type Row = Record<string, unknown>;
export const value = <T>(r: Row) => JSON.parse(String(r.data)) as T;

// One durable row per cause and recipient. Queue markers and replay events
// contain only identifiers, so an old cursor cannot retrieve a withdrawn body.
export class Notices {
  readonly l: Ledger;
  constructor(l: Ledger) {
    this.l = l;
    l.db.exec(`
      CREATE TABLE IF NOT EXISTS notices(
        id TEXT PRIMARY KEY,recipient TEXT NOT NULL,project TEXT,source TEXT NOT NULL,
        state TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS notice_target ON notices(recipient,seq);
      CREATE INDEX IF NOT EXISTS notice_pending ON notices(state);
      CREATE INDEX IF NOT EXISTS notice_source ON notices(source);
      CREATE TABLE IF NOT EXISTS timers(
        id TEXT PRIMARY KEY,member TEXT NOT NULL,due INTEGER NOT NULL,status TEXT NOT NULL,data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS timers_due ON timers(status,due);
    `);
  }
  item(id: string) {
    const row = this.l.db.prepare('SELECT data FROM notices WHERE id=?').get(id);
    return row ? value<Notice>(row) : undefined;
  }
  deliver(
    m: Member,
    sourceKey: string,
    item: Pick<
      Notice,
      | 'source'
      | 'native'
      | 'projectId'
      | 'post'
      | 'taskId'
      | 'version'
      | 'subscription'
      | 'rules'
      | 'incidentId'
      | 'incidentAction'
      | 'timerId'
    >,
    state = 'pending',
  ) {
    const id = localId('notice', sourceKey, m.id);
    if (this.item(id)) return id;
    const epoch =
      item.projectId && m.scope.kind === 'private' ? this.l.grant(m.id, item.projectId).epoch : undefined;
    const n: Notice = {
      id,
      memberId: m.id,
      sessionId: m.sessionId,
      epoch,
      ...item,
      seq: 0,
      at: 0,
      updatedAt: 0,
      state,
    };
    this.save(n, sourceKey);
    return id;
  }
  private save(n: Notice, sourceKey: string) {
    const { seq, at } = this.l.store.append(n.sessionId, {
      type: 'board.receipt',
      id: n.id,
      source: n.source,
      post: n.post,
      taskId: n.taskId,
      memberId: n.memberId,
      state: n.state,
      projectId: n.projectId,
    });
    n.seq = seq;
    n.at ||= at;
    n.updatedAt = at;
    this.l.db
      .prepare(
        `INSERT INTO notices VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        state=excluded.state,seq=excluded.seq,data=excluded.data`,
      )
      .run(n.id, n.memberId, n.projectId ?? null, sourceKey, n.state, seq, JSON.stringify(n));
  }
  update(n: Notice, state: string, turn?: string) {
    if (n.state === state || ['superseded', 'applied'].includes(n.state)) return;
    if (n.state === 'delivered' && state !== 'applied' && state !== 'superseded') return;
    n.state = state;
    if (turn) n.turn = turn;
    this.save(n, '');
  }
  attachRules(id: string, ids: string[]) {
    const n = this.item(id);
    if (!n) return;
    n.matchedRules = ids;
    this.l.db.prepare('UPDATE notices SET data=? WHERE id=?').run(JSON.stringify(n), n.id);
  }
  markRead(n: Notice, at: number) {
    // A deliberate silent read leaves board_ack available for later application.
    n.readAt = at;
    this.l.db.prepare('UPDATE notices SET data=? WHERE id=?').run(JSON.stringify(n), n.id);
  }
  finishResponse(n: Notice, replied: boolean, at: number) {
    // Project turn.completed in its transaction. Keep delivery time, cursor
    // and subscription state intact. A response is not another delivery.
    n.response = { state: replied ? 'replied' : 'incomplete', at };
    this.l.db.prepare('UPDATE notices SET data=? WHERE id=?').run(JSON.stringify(n), n.id);
  }
  forSource(source: string) {
    return this.l.db
      .prepare('SELECT data FROM notices WHERE source=?')
      .all(source)
      .map(value<Notice>);
  }
  pending() {
    return this.l.db
      .prepare("SELECT data FROM notices WHERE state='pending' ORDER BY seq")
      .all()
      .map(value<Notice>);
  }
  list(m: Member, after: number) {
    return this.l.db
      .prepare('SELECT data FROM notices WHERE recipient=? AND seq>? ORDER BY seq LIMIT 100')
      .all(m.id, after)
      .map(value<Notice>);
  }
  project({ event: e, sessionId }: Entry) {
    if (e.type !== 'input.accepted' && e.type !== 'input.delivery') return;
    if (typeof e.messageId !== 'string' || !e.messageId.startsWith('notice_')) return;
    const n = this.item(e.messageId);
    if (!n || n.sessionId !== sessionId) return;
    this.update(
      n,
      e.type === 'input.accepted' ? 'queued' : String(e.delivery),
      typeof e.turnId === 'string' ? e.turnId : undefined,
    );
    return n;
  }
  timer(id: string) {
    const row = this.l.db.prepare('SELECT status,data FROM timers WHERE id=?').get(safeId(id));
    if (row) return { status: String(row.status), ...value<Timer>(row) };
  }
  set(timer: Timer) {
    this.l.db
      .prepare("INSERT INTO timers VALUES(?,?,?,'scheduled',?)")
      .run(timer.id, timer.memberId, timer.at, JSON.stringify(timer));
    this.l.store.append(timer.sessionId, {
      type: 'board.reminder',
      at: timer.at,
      id: timer.id,
      status: 'scheduled',
    });
  }
  cancel(id: string, m: Member) {
    const timer = this.timer(id);
    if (!timer || timer.memberId !== m.id) throw new Fault('reminder_not_found', 404);
    this.setState(timer, 'cancelled');
    for (const n of this.forSource(id)) this.update(n, 'superseded');
  }
  setState(timer: Timer, status: string) {
    this.l.db.prepare('UPDATE timers SET status=? WHERE id=?').run(status, timer.id);
    this.l.store.append(timer.sessionId, {
      type: 'board.reminder',
      at: timer.at,
      id: timer.id,
      status,
      mode: timer.mode,
    });
  }
  fire(timer: Timer, m: Member) {
    this.setState(timer, 'fired');
    this.deliver(
      m,
      timer.id,
      { source: 'reminder', timerId: timer.id, taskId: timer.taskId, version: timer.version },
      timer.mode === 'alert' ? 'recorded' : 'pending',
    );
  }
  due(now: number) {
    return this.l.db
      .prepare("SELECT data FROM timers WHERE status='scheduled' AND due<=? ORDER BY due LIMIT 100")
      .all(now)
      .map(value<Timer>);
  }
}
