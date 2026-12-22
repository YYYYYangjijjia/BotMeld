import { digest, Fault, record } from '../common.ts';
import type { Command } from '../commands.ts';
import type { Active, State, Entry, Store } from '../store.ts';
import type { Answer } from '../codex/events.ts';

export type Question = Active['questions'][number];
type Phase = 'open' | 'received' | 'submitted' | 'observed' | 'applied' | 'expired' | 'uncertain';
export type RequestRecord = Question & {
  executorSession: string;
  binding: string;
  phase: Phase;
  seq: number;
  updatedAt: number;
  commandId?: string;
  viaSession?: string;
  deviceId?: string;
  actor?: 'user' | 'member';
  answer?: Answer;
  reason?: string;
  declinedOperation?: string;
  referral?: { session: string; revision: string; grant: string; until: number; choice?: 'accept' | 'decline' };
  reviewId?: string;
  reviewedAt?: number;
  timeline: { phase: Phase; at: number; seq: number }[];
};
const decode = (r: Record<string, unknown>) => JSON.parse(String(r.data)) as RequestRecord;
export function binding(state: State) {
  const provider = state.active?.provider;
  const session = provider ? state.chatBindings?.[provider] : state.binding;
  return digest([provider ?? 'codex', state.id, session?.accountKey, session?.nativeId]);
}

// Native reverse RPC IDs exist only in the live adapter. Durable records
// retain their local identity, operation and evidence, never a replayable RPC.
export class RequestRecords {
  readonly store: Store;
  private readonly destination: (q: RequestRecord) => string;
  constructor(store: Store, destination: (q: RequestRecord) => string) {
    this.store = store;
    this.destination = destination;
    store.db.exec(`CREATE TABLE IF NOT EXISTS request_records(
      id TEXT PRIMARY KEY,session TEXT NOT NULL,turn TEXT NOT NULL,phase TEXT NOT NULL,
      seq INTEGER NOT NULL,data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS request_turn ON request_records(session,turn);
    CREATE INDEX IF NOT EXISTS request_phase ON request_records(phase,seq);
    CREATE INDEX IF NOT EXISTS request_updates ON request_records(seq);
    CREATE INDEX IF NOT EXISTS requests_for_task ON request_records(json_extract(data,'$.taskId'),seq);
    CREATE TABLE IF NOT EXISTS routine_rules(
      member TEXT NOT NULL,question TEXT NOT NULL,answer TEXT NOT NULL,
      PRIMARY KEY(member,question)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS request_replies(
      id TEXT PRIMARY KEY,hash TEXT NOT NULL,request TEXT NOT NULL,revision TEXT NOT NULL
    ) STRICT;`);
  }
  get db() {
    return this.store.db;
  }
  get(id: string) {
    const row = this.db.prepare('SELECT data FROM request_records WHERE id=?').get(id);
    return row ? decode(row) : undefined;
  }
  interrupted(sessionId: string) {
    // Execution is serialized per session. A deferred question may already
    // have left the active turn when its answer was reserved.
    const row = this.db
      .prepare(
        `SELECT r.data FROM request_records r
      JOIN commands c ON c.id=json_extract(r.data,'$.commandId')
      WHERE r.session=? AND c.session_id=r.session AND c.outcome IS NULL
      AND r.phase IN ('received','submitted','uncertain') ORDER BY r.seq DESC LIMIT 1`,
      )
      .get(sessionId);
    return row ? decode(row) : undefined;
  }
  unresolved() {
    return this.db
      .prepare("SELECT data FROM request_records WHERE phase='open' ORDER BY seq")
      .all()
      .map(decode);
  }
  history(after: number) {
    return this.db
      .prepare('SELECT data FROM request_records WHERE seq>? ORDER BY seq LIMIT 101')
      .all(after)
      .map(decode);
  }
  directoryGrants(session: string, turn: string) {
    return this.db.prepare("SELECT data FROM request_records WHERE session=? AND turn=? AND phase='applied' AND json_extract(data,'$.answer.decision')='accept' AND json_type(data,'$.request.directory')='object'").all(session,turn).map(decode);
  }
  declined(q: RequestRecord, key: string) {
    // A received answer may still fail on the wire. Only definite responses count.
    return !!this.db.prepare(`SELECT 1 FROM request_records WHERE session=? AND turn=?
      AND phase IN ('submitted','applied','observed') AND json_extract(data,'$.answer.decision')='decline'
      AND json_extract(data,'$.declinedOperation')=? LIMIT 1`).get(q.executorSession, q.turnId, key);
  }
  recent(taskId: string) {
    return this.db
      .prepare(
        `SELECT data FROM request_records WHERE json_extract(data,'$.taskId')=?
      AND phase<>'open' ORDER BY seq DESC LIMIT 12`,
      )
      .all(taskId)
      .map(decode);
  }
  private save(q: RequestRecord, phase: Phase, reason?: string) {
    const event = this.store.append(this.destination(q), {
      type: 'session.request',
      requestId: q.requestId,
      executorSession: q.executorSession,
      phase,
      taskId: q.taskId,
      taskVersion: q.taskVersion,
      turnId: q.turnId,
      reason,
      reviewId: q.reviewId,
      reviewedAt: q.reviewedAt,
      viaSession: q.viaSession,
      deviceId: q.deviceId,
      actor: q.actor,
    });
    q.seq = event.seq;
    q.updatedAt = event.at;
    q.phase = phase;
    q.reason = reason;
    if (q.timeline.at(-1)?.phase !== phase) q.timeline.push({ phase, seq: event.seq, at: event.at });
    this.db
      .prepare(
        `INSERT INTO request_records VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      phase=excluded.phase,seq=excluded.seq,data=excluded.data`,
      )
      .run(q.requestId, q.executorSession, q.turnId, phase, q.seq, JSON.stringify(q));
  }
  // Upgrade an existing Phase 1 follow-up without restoring a native RPC.
  observe(state: State, question: Question, at: number) {
    if (this.get(question.requestId)) return;
    const q: RequestRecord = {
      ...question,
      at: question.at ?? at,
      binding: binding(state),
      executorSession: state.id,
      phase: 'open',
      seq: 0,
      updatedAt: at,
      timeline: [],
    };
    this.save(q, 'open');
  }
  start(c: Extract<Command, { kind: 'answer' }>, declinedOperation?: string) {
    return this.store.transaction(() => {
      const q = this.get(c.requestId);
      if (!q || q.phase !== 'open') throw new Fault('request_expired', 409);
      q.commandId = c.id;
      q.actor = c.id.startsWith('rule_') ? 'member' : 'user';
      q.viaSession = c.sessionId;
      q.deviceId = this.store.sourceDevice(c.id);
      q.answer = c.answer;
      q.declinedOperation = declinedOperation;
      this.save(q, 'received');
      return { seq: q.seq, at: q.updatedAt, received: true as const };
    });
  }
  ambiguous(id: string, reason: string) {
    this.store.transaction(() => {
      const q = this.get(id);
      if (q?.phase === 'received') this.save(q, 'uncertain', reason);
    });
  }
  expire(id: string) {
    this.store.transaction(() => {
      const q = this.get(id);
      if (q?.phase === 'open') this.save(q, 'expired', 'request_expired');
    });
  }
  refused(id: string) {
    this.store.transaction(() => {
      const q = this.get(id);
      if (q?.phase !== 'received' || q.via !== 'message') return;
      // A negative RPC receipt, unlike a timeout, proves no reply was
      // delivered. Recheck current access before displaying the question.
      delete q.commandId;
      delete q.answer;
      delete q.actor;
      delete q.viaSession;
      delete q.deviceId;
      this.save(q, 'open', 'delivery_refused');
    });
  }
  // A rule that lost authority before delivery must stop hiding the card.
  // Never submit a second answer to an uncertain or already handled call.
  refer(q: RequestRecord, referral: NonNullable<RequestRecord['referral']>) {
    q.referral = referral;
    this.save(q, 'open', referral.choice ? 'owner_decided' : 'owner_review');
  }
  manual(id: string) {
    this.store.transaction(() => {
      const q = this.get(id);
      if (q?.phase === 'open' && (q.via === 'botmeld_consult' || q.request.kind === 'approval') && q.reason !== 'manual_required')
        this.save(q, 'open', 'manual_required');
    });
  }
  project({ event: e, at, sessionId }: Entry, state: State) {
    if (e.type === 'request.opened') {
      const q = state.active?.questions.find((q) => q.requestId === e.requestId);
      if (q) this.observe(state, q, at);
      return;
    }
    if (e.type === 'request.closed') {
      const q = this.get(e.requestId);
      if (!q || q.executorSession !== sessionId || q.turnId !== e.turnId) return;
      if (e.reason === 'answered') {
        if (q.phase === 'received') this.save(q, q.request.kind==='approval' && (q.request.directory || q.request.job) ? 'applied' : 'submitted', e.reason);
      } else if (q.phase === 'received' && q.request.kind === 'approval' && q.request.job && e.reason === 'resolved') {
        this.save(q, 'expired', 'job_not_started');
      } else if (q.phase === 'open') this.save(q, 'expired', e.reason);
      else if (q.phase === 'received') this.save(q, 'uncertain', e.reason);
      return;
    }
    if (
      e.type === 'input.delivery' &&
      (e.delivery === 'delivered' || e.delivery === 'uncertain') &&
      typeof e.messageId === 'string'
    ) {
      const raw = this.db
        .prepare(
          "SELECT data FROM request_records WHERE session=? AND phase IN ('received','submitted') AND json_extract(data,'$.commandId')=?",
        )
        .get(sessionId, e.messageId);
      if (raw) this.save(decode(raw), e.delivery === 'delivered' ? 'observed' : 'uncertain');
      return;
    }
    if (e.type === 'turn.completed' && e.status === 'interrupted') {
      const rows = this.db
        .prepare("SELECT data FROM request_records WHERE session=? AND turn=? AND phase='submitted'")
        .all(sessionId, e.turnId);
      for (const row of rows) {
        const q = decode(row);
        if (q.answer && 'decision' in q.answer && q.answer.decision === 'cancel')
          this.save(q, 'observed', 'turn_interrupted');
      }
      return;
    }
    if (e.type === 'session.review') {
      if (!record(e.review) || typeof e.review.id !== 'string' || typeof e.review.turnId !== 'string') return;
      for (const r of this.db
        .prepare(
          `SELECT data FROM request_records WHERE session=? AND phase IN ('received','submitted','uncertain')
            AND (turn=? OR id=? OR (json_extract(data,'$.via')='message' AND json_extract(data,'$.commandId')=?))`,
        )
        .all(
          sessionId,
          e.review.turnId,
          typeof e.requestId === 'string' ? e.requestId : null,
          e.review.turnId,
        )) {
        const q = decode(r);
        if (q.reviewedAt !== undefined) continue;
        q.reviewId = e.review.id;
        this.save(q, 'uncertain', 'engine_interrupted');
      }
      return;
    }
    if (e.type === 'session.confirmed' && typeof e.reviewId === 'string') {
      const rows = this.db
        .prepare(
          `SELECT data FROM request_records WHERE session=? AND phase='uncertain'
        AND json_extract(data,'$.reviewId')=?`,
        )
        .all(sessionId, e.reviewId);
      for (const row of rows) {
        const q = decode(row);
        // A human reconciliation closes the alert. It is not new
        // evidence about the external operation.
        q.reviewedAt = at;
        this.save(q, 'uncertain', q.reason);
      }
      return;
    }
    if (e.type !== 'tool.completed') return;
    const rows = this.db
      .prepare(
        `SELECT data FROM request_records WHERE session=? AND turn=? AND
      phase IN ('submitted','received') AND json_extract(data,'$.itemId')=?`,
      )
      .all(sessionId, e.turnId, e.itemId);
    for (const r of rows) {
      const q = decode(r);
      const request = q.request;
      const operationMatches =
        request.kind === 'approval' &&
        !request.nested &&
        (request.operation === 'command'
          ? e.tool === 'commandExecution' &&
            request.command === e.command &&
            (!request.cwd || request.cwd === e.cwd)
          : e.tool === 'fileChange' &&
            !!request.files?.length &&
            digest(request.files) === digest(e.files ?? []));
      if (
        e.status === 'completed' &&
        (e.exitCode === undefined || e.exitCode === 0) &&
        q.answer &&
        ('answers' in q.answer || (q.answer.decision === 'accept' && operationMatches))
      )
        this.save(q, 'applied', 'native_item_completed');
      else if (
        e.status === 'completed' &&
        q.answer &&
        'decision' in q.answer &&
        q.answer.decision === 'accept' &&
        !operationMatches
      )
        this.save(
          q,
          'observed',
          request.kind === 'approval' && request.nested ? 'parent_item_completed' : 'unverified_target',
        );
      else this.save(q, 'observed', e.status);
    }
  }
}
