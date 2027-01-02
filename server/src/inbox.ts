import { Fault, safeId, record } from './common.ts';
import type { Store, Entry } from './store.ts';
import type { Capabilities } from './capabilities.ts';
import { allowsNotification, type NotificationSettings } from './devices.ts';
import type { Board } from './work/board.ts';
import type { Decisions } from './work/decisions.ts';
import { fields, localId } from './work/model.ts';

type Attention = {
  id: string;
  sessionId: string;
  kind:
    | 'message'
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
  unreadCount?: number;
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
// Reading a notification cannot settle a question, a failed delivery or a review.
function needsAction(a: Attention) {
  return !!a.requestId || !!a.reviewId || a.kind === 'review' || a.kind === 'exception' ||
    a.kind === 'approval' || a.kind === 'question' ||
    (a.kind === 'native' && (a.reason === 'approval' || a.reason === 'uncertain'));
}

// This projection is independent of models, sockets and push providers. Its
// checkpoint commits with the rows, so a crash can only repeat an idempotent
// projection, never a decision, an engine call or an external notification.
export class Inbox {
  readonly store: Store;
  readonly decisions: Decisions;
  private readonly start: number;
  private readonly registry: Capabilities;
  private readonly board: Board;
  constructor(store: Store, decisions: Decisions, registry: Capabilities, board: Board) {
    this.board = board;
    this.registry = registry;
    this.store = store;
    this.decisions = decisions;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS attention(id TEXT PRIMARY KEY,seq INTEGER NOT NULL,data TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS attention_updates ON attention(seq);
      CREATE INDEX IF NOT EXISTS attention_open ON attention(seq,id) WHERE json_extract(data,'$.closed')=0;
      CREATE TABLE IF NOT EXISTS notification_receipts(
        item TEXT NOT NULL,revision INTEGER NOT NULL,device TEXT NOT NULL,
        PRIMARY KEY(item,revision,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS notification_claims(
        item TEXT NOT NULL,revision INTEGER NOT NULL,device TEXT NOT NULL,
        PRIMARY KEY(item,revision,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS unread_messages(
        session TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(session,seq)
      ) STRICT;
      INSERT OR IGNORE INTO meta VALUES('inboxCursor','0');
    `);
    // Existing installations must not surface old replies as newly unread.
    store.db
      .prepare("INSERT OR IGNORE INTO meta VALUES('messageNotificationsStart',?)")
      .run(String(store.latest()));
    this.start = Number(
      store.db.prepare("SELECT value FROM meta WHERE key='messageNotificationsStart'").get()!.value,
    );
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
    const provider =
      e.type === 'session.review' && record(e.review)
        ? e.review.provider
        : e.type === 'session.recovery'
          ? e.provider
          : source;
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
      case 'message.completed': {
        if (seq <= this.start || !e.messageId || !e.text || e.phase === 'commentary') return;
        const actor = this.decisions.l.actor(sessionId);
        if (actor?.role !== 'bot' || actor.departure || actor.hidden || actor.archived) return;
        // One badge per conversation. Only final, public Bot output counts.
        // The response body stays in the versioned message store.
        const id = localId('message', sessionId);
        const last = this.get(id);
        this.store.db.prepare('INSERT INTO unread_messages VALUES(?,?)').run(sessionId, seq);
        this.save({
          id,
          sessionId,
          seq,
          at,
          kind: 'message',
          revision: seq,
          messageId: e.messageId,
          unreadCount: (last?.unreadCount ?? 0) + 1,
          closed: false,
        });
        return;
      }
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
      case 'session.repository':
        if (e.change !== 'remove' && e.change !== 'restore') return;
        // Reissue affected cards at this cursor without consuming unread receipts.
        this.store.db.prepare(`UPDATE attention SET seq=?, data=json_set(data,'$.seq',?)
          WHERE json_extract(data,'$.sessionId') IN (SELECT session FROM members WHERE scope=?)
          OR json_extract(data,'$.taskId') IN (SELECT id FROM tasks WHERE scope=?)`)
          .run(seq, seq, 'project:' + e.projectId, 'project:' + e.projectId);
        return;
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
        if (pools.some((p) => p.remainingPercent === 0)) open(quota, 'quota', { reason: 'quota_exhausted' });
        else if (pools.length) close(quota);
        return;
      }
      case 'turn.completed':
      case 'turn.problem':
        if (e.issue === 'quota_exhausted' || e.issue === 'rate_limited')
          open(quota, 'quota', { reason: e.issue });
        return;
      case 'task.checking':
        this.store.db.prepare(`UPDATE attention SET seq=?, data=json_set(data,'$.seq',?)
          WHERE json_extract(data,'$.taskId')=?`).run(seq,seq,String(e.taskId));
        return;
      case 'task.check_blocked': {
        const task = this.decisions.l.findTask(String(e.taskId));
        const review = task?.executorId && this.decisions.l.state(this.decisions.l.member(task.executorId).sessionId)?.review;
        if (review && task && this.decisions.records.recent(task.id).some(q =>
            q.reviewId === review.id && q.phase === 'uncertain')) return;
        if (review) close('review:' + review.id);
        open('exception:' + e.taskId, 'exception', { taskId:String(e.taskId), version:Number(e.version) });
        return;
      }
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
        if (e.renamed) return;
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
  page(device: string, after = 0, messages = false, open = false) {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.store.latest())
      throw new Fault('invalid_cursor', 409);
    this.catchUp();
    const db = this.store.db;
    // One event can invalidate more than a page of links. Keep ties in a
    // single response so advancing the journal cursor never skips a card.
    // Full snapshots do not need tombstones. Keep them for incremental
    // consumers and older clients, and apply both predicates before paging.
    const filter = (open ? "AND json_extract(data,'$.closed')=0 " : '') +
      (messages ? '' : "AND id NOT GLOB 'message_*'");
    const rows = db
      .prepare(
        `SELECT data FROM attention WHERE seq>? ${filter} AND seq<=COALESCE(
      (SELECT seq FROM attention WHERE seq>? ${filter} ORDER BY seq LIMIT 1 OFFSET 99),?)
      ORDER BY seq,id`,
      )
      .all(after, after, this.store.latest())
      .map(decode);
    const settings = this.registry.deliverySettings(device);
    const items = rows.map((a) => this.item(a, device, settings));
    return { items, after: items.at(-1)?.seq ?? after, cursor: this.store.latest() };
  }
  private attempted(id: string, revision: number, device: string) {
    return this.store.db
      .prepare(
        `SELECT 1 FROM notification_receipts WHERE item=? AND revision=? AND device=?
            UNION ALL SELECT 1 FROM notification_claims WHERE item=? AND revision=? AND device=? LIMIT 1`,
      )
      .get(id, revision, device, id, revision, device);
  }
  private item(a: Attention, device: string, settings: NotificationSettings | null) {
    const request = a.requestId ? this.decisions.get(a.requestId) : undefined;
    const ack = this.attempted(a.id, a.revision, device);
    const reminder =
      a.reminderId && !a.closed
        ? this.board.firedAlert(a.sessionId, a.reminderId)
        : undefined;
    const l = this.decisions.l;
    const task = a.taskId && !a.requestId ? l.findTask(a.taskId) : undefined;
    const destination = request?.sessionId ?? (task ? l.reportRecipient(task).sessionId : a.sessionId);
    const recipient = l.actor(destination);
    const botId = recipient?.role === 'bot' ? recipient.id : undefined;
    const hidden = !!((a.reminderId && !reminder) || (recipient && l.removedScope(recipient.scope)) || (task && l.removedScope(task.scope)));
    const allowed = allowsNotification(settings, botId);
    // The owner still reviews the final allowed report. If it falls short,
    // the owner's explicit question has its own actionable item.
    const handledByBot = a.kind === 'result' || a.kind === 'goal' || !!request?.automatic ||
      (task?.status === 'needs_check' && task.audit?.status === 'checking' && (a.kind === 'review' || a.kind === 'exception'));
    return {
      ...a,
      closed: a.closed || hidden || handledByBot,
      needsAction: needsAction(a),
      projectId: a.native?.projectId ?? (task?.scope.kind === 'project' ? task.scope.id : undefined),
      botId,
      ...(task && !hidden && !a.closed && { taskNumber:task.number, taskOwnerId:task.ownerId }),
      reminder: hidden ? undefined : reminder?.text,
      reminderTitle: hidden ? undefined : reminder?.title,
      sessionId: destination,
      requestRevision: request?.revision,
      phase: request?.phase,
      notify:
        allowed &&
        !handledByBot &&
        !hidden &&
        !recipient?.departure &&
        !recipient?.hidden &&
        !a.closed &&
        a.readAt === undefined &&
        !ack &&
        (!request || request.phase === 'uncertain' || (request.available && !request.automatic)),
      notificationId: localId('notification', a.id, a.revision),
    };
  }
  private readSession(session: string, through: unknown) {
    if (
      typeof through !== 'number' ||
      !Number.isSafeInteger(through) ||
      through < 0 ||
      through > this.store.latest()
    )
      throw new Fault('invalid_cursor', 409);
    return this.store.transaction(() => {
      const card = this.get(localId('message', session));
      if (!card || card.closed) return { read: 0 };
      const result = this.store.db
        .prepare('DELETE FROM unread_messages WHERE session=? AND seq<=?')
        .run(session, through);
      const read = Number(result.changes);
      if (!read) return { read: 0 };
      const unreadCount = (card.unreadCount ?? 0) - read;
      const event = this.store.append(
        session,
        { type: 'inbox.read', itemId: card.id, revision: card.revision, through },
        'user',
      );
      this.save({
        ...card,
        seq: event.seq,
        unreadCount,
        closed: !unreadCount,
        readAt: unreadCount ? undefined : event.at,
      });
      return { read };
    });
  }
  command(device: string, input: unknown) {
    this.catchUp();
    if (record(input) && (input.kind === 'readMany' || input.kind === 'clearProcessed')) {
      fields(input, ['kind', 'items']);
      const items = input.items;
      if (!Array.isArray(items) || items.length > 100) throw new Fault('invalid_inbox_action', 400);
      const clear = input.kind === 'clearProcessed';
      return this.store.transaction(() => {
        const changed: string[] = [];
        for (const ref of items) {
          fields(ref, ['itemId', 'revision']);
          const a = this.get(safeId(ref.itemId));
          if (!a || a.closed || a.revision !== ref.revision || needsAction(a) ||
              clear !== (a.readAt !== undefined)) continue;
          if (a.kind === 'message') {
            if (clear) continue;
            this.readSession(a.sessionId, a.revision);
          } else {
            const event = this.store.append(a.sessionId,
              { type: 'inbox.read', itemId: a.id, revision: a.revision, cleared: clear }, 'user');
            this.save({ ...a, seq: event.seq, readAt: a.readAt ?? event.at, closed: clear });
          }
          changed.push(a.id);
        }
        return { changed };
      });
    }
    if (record(input) && input.kind === 'readSession') {
      fields(input, ['kind', 'sessionId', 'through']);
      return this.readSession(safeId(input.sessionId), input.through);
    }
    fields(input, ['kind', 'itemId', 'revision']);
    const a = this.get(safeId(input.itemId));
    if (input.kind === 'claim') {
      // Check again after any concurrent decision, shared read or preferences
      // change. Only a delivery attempt is claimed here. ACK means OS delivery.
      return this.store.transaction(() => {
        if (
          !a ||
          a.revision !== input.revision ||
          !this.registry.devices.active(device) ||
          !this.item(a, device, this.registry.deliverySettings(device)).notify
        )
          return { claimed: false };
        const result = this.store.db
          .prepare('INSERT OR IGNORE INTO notification_claims VALUES(?,?,?)')
          .run(a.id, a.revision, device);
        return { claimed: result.changes === 1 };
      });
    }
    const kind = input.kind;
    const revision = input.revision;
    // An OS callback can arrive after another reply replaced a conversation
    // badge. Only acknowledge that exact already-claimed, earlier delivery.
    if (
      !a ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      (revision !== a.revision && !(kind === 'ack' && this.attempted(a.id, revision, device)))
    )
      throw new Fault('stale_inbox_item', 409);
    if (kind !== 'ack' && kind !== 'read') throw new Fault('invalid_inbox_action', 400);
    return this.store.transaction(() => {
      if (kind === 'read' && a.kind === 'message') {
        this.readSession(a.sessionId, a.revision);
        return this.get(a.id)!;
      }
      if (kind === 'ack') {
        this.store.db
          .prepare('DELETE FROM notification_claims WHERE item=? AND revision=? AND device=?')
          .run(a.id, revision, device);
        this.store.db
          .prepare('INSERT OR IGNORE INTO notification_receipts VALUES(?,?,?)')
          .run(a.id, revision, device);
        if (revision !== a.revision) return { itemId: a.id, revision, closed: true };
      }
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
