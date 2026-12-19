import { Fault, safeId, record } from './common.ts';
import type { Store, Entry } from './store.ts';
import type { Decisions } from './work/decisions.ts';
import { fields, localId } from './work/model.ts';

type Attention = {
  id: string;
  sessionId: string;
  kind:
    | 'approval'
    | 'question'
    | 'quota'
    | 'review'
    | 'result'
    | 'exception'
    | 'goal'
    | 'device'
    | 'native'
    | 'monitor'
    | 'reminder'
    | 'handoff';
  messageId?: string;
  seq: number;
  at: number;
  revision: number;
  closed: boolean;
  taskId?: string;
  requestId?: string;
  version?: number;
  reviewId?: string;
  executorSession?: string;
  turnId?: string;
  operationId?: string;
  reminderId?: string;
  monitorId?: string;
  native?: { projectId: string; key: string };
  reason?: string;
  readAt?: number;
};
const decode = (row: Record<string, unknown>) => JSON.parse(String(row.data)) as Attention;

// This projection is independent of models, sockets and push providers. Its
// checkpoint commits with the rows, so a crash can only repeat an idempotent
// projection, never a decision, an engine call or an external notification.
export class Inbox {
  readonly store: Store;
  readonly decisions: Decisions;
  constructor(store: Store, decisions: Decisions) {
    this.store = store;
    this.decisions = decisions;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS attention(id TEXT PRIMARY KEY,seq INTEGER NOT NULL,data TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS attention_updates ON attention(seq);
      CREATE TABLE IF NOT EXISTS notification_receipts(
        item TEXT NOT NULL,revision INTEGER NOT NULL,device TEXT NOT NULL,
        PRIMARY KEY(item,revision,device)
      ) STRICT;
      INSERT OR IGNORE INTO meta VALUES('inboxCursor','0');
    `);
  }
  private get(id: string) {
    const row = this.store.db.prepare('SELECT data FROM attention WHERE id=?').get(id);
    if (row) return decode(row);
  }
  private save(a: Attention) {
    this.store.db
      .prepare('INSERT OR REPLACE INTO attention VALUES(?,?,?)')
      .run(a.id, a.seq, JSON.stringify(a));
  }
  private project({ seq, at, event: e, sessionId, source }: Entry) {
    // Quota recovery from one provider never clears another's alert.
    const provider = e.type === 'session.review' && record(e.review) ? e.review.provider :
      e.type === 'session.recovery' ? e.provider : source;
    const quota = (provider === 'claude' || provider === 'antigravity' ? provider : 'codex') + ':quota';
    const open = (key: string, kind: Attention['kind'], info: Partial<Attention> = {}) => {
      const id = localId('attention', key);
      const old = this.get(id);
      if (old && !old.closed && !(kind === 'device' && info.reason !== old.reason)) return;
      this.save({ id, sessionId, seq, at, kind, closed: false, revision: seq, ...info });
    };
    const close = (key: string) => {
      const old = this.get(localId('attention', key));
      if (old && !old.closed) this.save({ ...old, closed: true, seq });
    };
    switch (e.type) {
      case 'inbox.native': {
        const key = 'native:' + e.key;
        close(key);
        if (e.reason !== 'closed')
          open(key, 'native', {
            native: { projectId: String(e.projectId), key: String(e.key) },
            reason: String(e.reason),
          });
        return;
      }
      case 'inbox.monitor': {
        const key = 'monitor:' + e.target;
        close(key);
        if (e.reason !== 'closed')
          open(key, 'monitor', { monitorId: String(e.target), reason: String(e.reason) });
        return;
      }
      case 'session.handoff':
        open('handoff:' + e.messageId, 'handoff', { messageId: String(e.messageId) });
        return;
      case 'input.withdrawn':
      case 'input.edited':
        close('handoff:' + e.messageId);
        return;
      case 'request.opened':
        open('request:' + e.requestId, e.request.kind, { requestId: e.requestId, taskId: e.taskId });
        return;
      case 'session.request': {
        const id = localId('attention', 'request:' + e.requestId);
        const item = this.get(id);
        if (item) {
          const reviewed = typeof e.reviewedAt === 'number';
          const reviewId = typeof e.reviewId === 'string' ? e.reviewId : undefined;
          if (reviewId) close('review:' + reviewId);
          // A lost delivery receipt needs attention even if the user read
          // and acknowledged the original question before answering.
          const alert = (e.phase === 'uncertain' || e.phase === 'open') && item.closed && !reviewed;
          this.save({
            ...item,
            seq,
            sessionId,
            reviewId,
            executorSession: typeof e.executorSession === 'string' ? e.executorSession : undefined,
            closed: reviewed || (e.phase !== 'open' && e.phase !== 'uncertain'),
            ...(alert ? { revision: seq, readAt: undefined, at } : {}),
          });
        }
        return;
      }
      case 'task.access': {
        const rows = this.store.db
          .prepare("SELECT data FROM attention WHERE json_extract(data,'$.closed')=0")
          .all();
        for (const row of rows) {
          const item = decode(row);
          if (item.requestId) {
            if (this.decisions.get(item.requestId)?.projectId === e.projectId) this.save({ ...item, seq });
          } else if (item.taskId) {
            const t = this.decisions.l.findTask(item.taskId);
            if (t?.scope.kind === 'project' && t.scope.id === e.projectId) this.save({ ...item, seq });
          }
        }
        return;
      }
      case 'request.closed':
      case 'input.answered':
        close('request:' + e.requestId);
        return;
      case 'session.review': {
        const r = e.review;
        if (!record(r)) return;
        if (r.reason === 'quota_exhausted' || r.reason === 'rate_limited')
          open(quota, 'quota', { reason: r.reason });
        const turnId = typeof r.turnId === 'string' ? r.turnId : undefined;
        const d = turnId ? this.decisions.l.delivery(turnId) : undefined;
        const taskId =
          d?.sessionId === sessionId && ['brief', 'supplement', 'request'].includes(d.kind)
            ? d.taskId
            : undefined;
        // An interrupted turn can emit its exception just before its review.
        // Only merge alerts for the same execution, never a later assignment.
        if (taskId && this.get(localId('attention', 'exception:' + taskId))?.turnId === turnId)
          close('exception:' + taskId);
        open('review:' + r.id, 'review', {
          reviewId: String(r.id),
          reason: String(r.reason),
          turnId,
          taskId,
          executorSession: sessionId,
        });
        return;
      }
      case 'session.recovery': {
        const r = e.recovery;
        if (!record(r) || r.status !== 'failed') return;
        if (r.category === 'quota') open(quota, 'quota', { reason: String(r.reason) });
        else
          open('recovery:' + sessionId, 'exception', {
            reason: String(r.reason),
            executorSession: sessionId,
          });
        return;
      }
      case 'session.recovered':
      case 'session.retry':
        close('recovery:' + sessionId);
        return;
      case 'session.confirmed':
        close('review:' + e.reviewId);
        return;
      case 'quota.updated': {
        const pools = [e.limits?.primary, e.limits?.secondary].filter((p) => p != null);
        if (pools.some((p) => p.remainingPercent === 0))
          open(quota, 'quota', { reason: 'quota_exhausted' });
        else if (pools.length) close(quota);
        return;
      }
      case 'turn.completed':
      case 'turn.problem':
        if (e.issue === 'quota_exhausted' || e.issue === 'rate_limited')
          open(quota, 'quota', { reason: e.issue });
        return;
      case 'task.completed':
        close('exception:' + e.taskId);
        open('result:' + e.taskId, 'result', { taskId: String(e.taskId), version: Number(e.version) });
        return;
      case 'task.exception':
        // The linked session review (or its original question) is actionable.
        if (typeof e.reviewId === 'string') return;
        open('exception:' + e.taskId, 'exception', {
          taskId: String(e.taskId),
          version: Number(e.version),
          turnId: typeof e.turnId === 'string' ? e.turnId : undefined,
        });
        return;
      case 'task.goal_stopped':
        close('result:' + e.taskId);
        open('goal:' + e.taskId, 'goal', {
          taskId: String(e.taskId),
          version: Number(e.version),
          reason: String(e.reviewStop),
        });
        return;
      case 'task.source_changed':
      case 'task.upstream_changed':
        close('result:' + e.taskId);
        close('goal:' + e.taskId);
        if (e.status !== 'accepted')
          open('exception:' + e.taskId, 'exception', { taskId: String(e.taskId), reason: 'source_changed' });
        return;
      case 'task.accepted':
      case 'task.intervention_status':
      case 'task.control':
      case 'task.started':
        if (e.status !== 'submitted') close('result:' + e.taskId);
        if (['running', 'queued', 'accepted', 'cancelled'].includes(String(e.status))) {
          close('exception:' + e.taskId);
          close('goal:' + e.taskId);
        }
        return;
      case 'board.routine':
        if (e.status === 'invalid') open('routine:' + e.id, 'reminder', { reason: 'routine_invalid' });
        else close('routine:' + e.id);
        if (e.blocked) open('routine-blocked:' + e.id, 'reminder', { reason: 'routine_blocked' });
        else close('routine-blocked:' + e.id);
        return;
      case 'board.reminder':
        if (e.mode === 'alert') {
          if (e.status === 'fired') open('reminder:' + e.id, 'reminder', { reminderId: String(e.id) });
          else close('reminder:' + e.id);
        }
        return;
      case 'device.operation':
        if (['choose', 'permission', 'uncertain', 'attention'].includes(String(e.state)))
          open('operation:' + e.operationId, 'device', {
            operationId: String(e.operationId),
            reason: String(e.state),
          });
        else close('operation:' + e.operationId);
        return;
    }
  }
  private catchUp() {
    const db = this.store.db;
    let cursor = Number(db.prepare("SELECT value FROM meta WHERE key='inboxCursor'").get()!.value);
    const latest = this.store.latest();
    while (cursor < latest) {
      const entries = this.store.after(cursor, 256);
      this.store.transaction(() => {
        for (const entry of entries) this.project(entry);
        cursor = entries.at(-1)!.seq;
        db.prepare("UPDATE meta SET value=? WHERE key='inboxCursor'").run(String(cursor));
      });
    }
  }
  page(device: string, after = 0) {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.store.latest())
      throw new Fault('invalid_cursor', 409);
    this.catchUp();
    const db = this.store.db;
    // One event can invalidate more than a page of links. Keep ties in a
    // single response so advancing the journal cursor never skips a card.
    const rows = db
      .prepare(
        `SELECT data FROM attention WHERE seq>? AND seq<=COALESCE(
      (SELECT seq FROM attention WHERE seq>? ORDER BY seq LIMIT 1 OFFSET 99),?)
      ORDER BY seq,id`,
      )
      .all(after, after, this.store.latest())
      .map(decode);
    const items = rows.map((a) => {
      const request = a.requestId ? this.decisions.get(a.requestId) : undefined;
      const ack = db
        .prepare('SELECT 1 FROM notification_receipts WHERE item=? AND revision=? AND device=?')
        .get(a.id, a.revision, device);
      const reminder =
        a.reminderId && !a.closed
          ? db
              .prepare("SELECT json_extract(data,'$.text') text FROM timers WHERE id=? AND status='fired'")
              .get(a.reminderId)
          : undefined;
      const l = this.decisions.l;
      const task = a.taskId && !a.requestId ? l.findTask(a.taskId) : undefined;
      const destination = request?.sessionId ?? (task ? l.reportRecipient(task).sessionId : a.sessionId);
      return {
        ...a,
        reminder: reminder?.text,
        sessionId: destination,
        requestRevision: request?.revision,
        phase: request?.phase,
        notify:
          !a.closed &&
          a.readAt === undefined &&
          !ack &&
          (!request || request.phase === 'uncertain' || (request.available && !request.automatic)),
        notificationId: localId('notification', a.id, a.revision),
      };
    });
    return { items, after: items.at(-1)?.seq ?? after, cursor: this.store.latest() };
  }
  command(device: string, input: unknown) {
    fields(input, ['kind', 'itemId', 'revision']);
    this.catchUp();
    const a = this.get(safeId(input.itemId));
    if (!a || a.revision !== input.revision) throw new Fault('stale_inbox_item', 409);
    const kind = input.kind;
    if (kind !== 'ack' && kind !== 'read') throw new Fault('invalid_inbox_action', 400);
    return this.store.transaction(() => {
      this.store.db
        .prepare('INSERT OR IGNORE INTO notification_receipts VALUES(?,?,?)')
        .run(a.id, a.revision, device);
      if (kind === 'read' && !a.closed && a.readAt === undefined) {
        const event = this.store.append(
          a.sessionId,
          { type: 'inbox.read', itemId: a.id, revision: a.revision },
          'user',
        );
        a.readAt = event.at;
        a.seq = event.seq;
        this.save(a);
      }
      return { itemId: a.id, revision: a.revision, readAt: a.readAt, closed: a.closed };
    });
  }
}
