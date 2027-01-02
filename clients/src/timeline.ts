import type { Attention, Entry, Timeline, Message, Tool, Member, Ref, Session } from './api.ts';
import { tr, translated } from './locale.ts';

// Fired alerts are timeline events, never engine messages. Use an ID outside
// the message namespace for scroll targets shared by notifications and Inbox.
export type TimerAlert = Attention & { reminder: string; reminderId: string };
export function isTimerAlert(i: Attention): i is TimerAlert {
  return i.kind === 'reminder' && !i.closed && !!i.reminderId && typeof i.reminder === 'string';
}
export const alertTarget = (i: TimerAlert) => 'timer:' + i.reminderId;
export function unreadTimers(items: Attention[], sessionId: string) {
  return items.filter(isTimerAlert).filter(i => i.sessionId === sessionId && !i.readAt)
    .sort((a, b) => a.revision - b.revision);
}
// A session read acknowledges chat, not a delegated task's notification.
// Address notices by their delivery session, which may differ from the owner.
export function sessionNotices(items: Attention[], sessionId: string) {
  return items.filter(i => i.sessionId === sessionId && !i.closed && !i.readAt &&
    !i.requestId && i.kind !== 'message' && !isTimerAlert(i));
}
export function routineIssue(i: Attention) {
  return i.kind === 'reminder' && !i.closed && (i.reason === 'routine_invalid' || i.reason === 'routine_blocked');
}

const states: Record<NonNullable<Message['delivery']>, string> = translated({
  received: '服务器已接收',
  sending: '投递中',
  submitted: '已提交，等待引擎确认',
  delivered: '已送达引擎',
  cancelled: '已取消',
  withdrawn: '已撤回',
  uncertain: '送达待核对',
  superseded: '已更正',
  refused: '未送达',
});
// The last line can reach the screen before the turn ends. Do not flash
// the generic spinner in that interval or hide real work and decisions.
export function finalAnswerShown(active: NonNullable<Session['active']>, page: Timeline) {
  return active.phase === 'running' && !active.questions.length &&
    page.messages.some(m => m.turnId === active.turnId && m.direction === 'out' &&
      m.phase === 'final_answer' && m.status === 'complete') &&
    !page.tools.some(tool => tool.turnId === active.turnId && tool.type === 'tool.started');
}

export function receipt(m: Message, session?: Session) {
  if (m.withdrawn) return tr('已撤回');
  if (m.status === 'partial') return tr('已中止');
  if (m.status === 'streaming') return tr('正在回复');
  if (m.delivery === 'delivered' || m.observedAt) {
    if (m.route === 'steer') return tr('已追加至当前轮次');
    if (m.route === 'followup') return tr('已送达下一轮');
    return states.delivered;
  }
  if (m.route === 'steer' && (m.delivery === 'sending' || m.delivery === 'submitted'))
    return tr('追加中，等待引擎确认');
  const active = session?.active;
  if (m.delivery === 'received' && session?.id === m.sessionId && active &&
      active.turnId !== m.id && !session.paused && !session.review &&
      (active.provider === 'antigravity' || m.attachments?.length))
    return tr('已排队，等待下一轮');
  return m.delivery ? states[m.delivery] : null;
}

// Feedback belongs to the original instruction for authorization, but is presented
// after its Bot's last reply. A silent turn still needs a visible place to act.
export function feedbackAnchors(messages: Message[]) {
  const sources = new Map<string, Message>();
  const replies = new Map<string, Message>();
  for (const m of messages) {
    if (m.withdrawn) continue;
    if (m.direction === 'in' && m.source === 'user') sources.set(m.id, m);
    if (m.direction !== 'out' || m.source !== 'bot') continue;
    for (const ref of m.references) {
      const source = sources.get(ref.messageId);
      if (!ref.valid || !source || source.version !== ref.version || source.sessionId !== m.sessionId) continue;
      if (source.turnId && m.turnId !== source.turnId) continue;
      replies.set(source.id, m);
    }
  }
  const groups = new Map<string, Message[]>();
  for (const source of sources.values()) {
    const id = replies.get(source.id)?.id ?? source.id;
    const group = groups.get(id);
    if (group) group.push(source);
    else groups.set(id, [source]);
  }
  return groups;
}

// The stream can overtake both the HTTP receipt and the next history page.
// Project only visible human inputs. Internal wakeups share the event name.
function inputMessage({ event: e, sessionId, source, seq, at }: Entry, old?: Message): Message | undefined {
  if (
    (e.type !== 'input.accepted' &&
      e.type !== 'input.reply' &&
      e.type !== 'input.edited' &&
      e.type !== 'input.withdrawn') ||
    source !== 'user' ||
    e.hidden ||
    typeof e.messageId !== 'string' ||
    typeof e.text !== 'string' ||
    typeof e.version !== 'number'
  )
    return;
  const reply = e.type === 'input.reply';
  const steer = e.mode === 'steer';
  const withdrawn = e.type === 'input.withdrawn';
  return {
    id: e.messageId,
    sessionId,
    seq: old?.seq ?? seq,
    at: old?.at ?? at,
    lastSeq: seq,
    updatedAt: at,
    version: e.version,
    senderId: 'user',
    direction: 'in',
    source: 'user',
    sourceDevice: typeof e.sourceDevice === 'string' ? e.sourceDevice : undefined,
    taskId: typeof e.taskId === 'string' ? e.taskId : undefined,
    taskVersion: typeof e.taskVersion === 'number' ? e.taskVersion : undefined,
    requestId: typeof e.requestId === 'string' ? e.requestId : undefined,
    phase: reply ? 'reply' : e.mode === 'intervention' ? 'intervention' : 'input',
    turnId: typeof e.turnId === 'string' ? e.turnId : undefined,
    route: steer ? 'steer' : undefined,
    delivery: reply ? undefined : steer ? 'sending' : e.delivery === 'withdrawn' ? 'withdrawn' : 'received',
    withdrawn: withdrawn || undefined,
    needsNotice: e.needsNotice === true || undefined,
    references: Array.isArray(e.references) ? e.references.map((r: Ref) => ({ ...r, valid: true })) : [],
    attachments: withdrawn
      ? undefined
      : (old?.attachments ?? (Array.isArray(e.attachments) ? e.attachments : undefined)),
    text: withdrawn ? '' : e.text,
  };
}

export function projectEvents(
  page: Timeline,
  entries: Entry[],
  member: Pick<Member, 'sessionId' | 'role'>,
): Timeline {
  const messages = [...page.messages],
    tools = [...page.tools];
  let reminders = page.reminders;
  let proposals = page.botProposals;
  let memory = page.memoryProposals;
  let cursor = page.cursor;
  for (const entry of entries) {
    const { event: e, seq, at } = entry;
    if (seq <= cursor) continue;
    cursor = seq;
    if (entry.sessionId !== member.sessionId) continue;
    if (memory && e.type === 'session.memory' && e.proposalId &&
        (e.status === 'dismissed' || e.status === 'saved' || e.status === 'undone')) {
      const status = e.status;
      memory = memory.map(p => p.id === e.proposalId ? { ...p, status, text: '', previous: undefined,
        current: (p.self || p.current !== undefined) && status === 'saved' } : p);
    }
    if (proposals && e.type === 'session.botProposalResolved' && e.status === 'dismissed') {
      proposals = proposals.map(p => p.id !== e.proposalId ? p : {
        ...p, status:'dismissed', resolvedAt:at,
        ...(e.withdrawnByAuthor === true && {withdrawnByAuthor:true}),
        ...(typeof e.supersededBy === 'string' && {supersededBy:e.supersededBy}),
      });
    }
    if (reminders && e.type === 'board.reminder' && e.status !== 'fired')
      reminders = reminders.filter(r => r.timerId !== e.id);
    if (e.type === 'input.accepted' || e.type === 'input.reply') {
      const m = inputMessage(entry);
      if (m && !messages.some((old) => old.id === m.id)) messages.push(m);
    } else if (e.type === 'input.delivery') {
      const i = messages.findIndex((m) => m.id === e.messageId && m.version === e.version);
      const old = messages[i];
      if (!old || old.direction !== 'in' || old.lastSeq >= seq) continue;
      const delivery = e.delivery as Message['delivery'];
      messages[i] = {
        ...old,
        delivery,
        route: e.route === 'start' || e.route === 'steer' || e.route === 'followup' ? e.route : undefined,
        turnId: typeof e.turnId === 'string' ? e.turnId : undefined,
        deliveredAt: delivery === 'delivered' ? (old.deliveredAt ?? at) : old.deliveredAt,
        observedAt: e.evidence === 'native_item' ? at : old.observedAt,
        updatedAt: at,
        lastSeq: seq,
      };
    } else if (e.type === 'session.partial') {
      const i = messages.findIndex((m) => m.id === e.messageId && m.turnId === e.turnId);
      const old = messages[i];
      if (old?.status === 'streaming' && old.lastSeq < seq)
        messages[i] = { ...old, status: 'partial', updatedAt: at, lastSeq: seq };
    } else if (e.type === 'message.started' || e.type === 'message.delta' || e.type === 'message.completed') {
      const id = e.messageId;
      if (!id) continue;
      const index = messages.findIndex((m) => m.id === id);
      const old = messages[index];
      if (old?.status === 'complete' || (old && old.lastSeq >= seq)) continue;
      const m: Message = {
        id,
        sessionId: entry.sessionId,
        version: e.version ?? 1,
        direction: 'out',
        senderId: e.senderId ?? entry.sessionId,
        source: member.role,
        taskId: e.taskId,
        turnId: e.turnId,
        itemId: e.itemId,
        seq: old?.seq ?? seq,
        at: old?.at ?? at,
        lastSeq: seq,
        updatedAt: at,
        phase: e.phase ?? old?.phase ?? null,
        references: old?.references ?? e.references?.map((r) => ({ ...r, valid: true })) ?? [],
        status: e.type === 'message.completed' ? 'complete' : 'streaming',
        text: e.type === 'message.delta' ? (old?.text ?? '') + e.text : e.text,
      };
      if (index < 0) messages.push(m);
      else messages[index] = m;
    } else if (e.type === 'tool.started' || e.type === 'tool.completed' || e.type === 'tool.delta') {
      const index = tools.findIndex((t) => t.itemId === e.itemId && t.turnId === e.turnId);
      const old = tools[index];
      if (e.type === 'tool.delta') {
        if (old) tools[index] = { ...old, output: ((old.output ?? '') + e.text).slice(-4096), lastSeq: seq };
      } else {
        const step: Tool = {
          ...old,
          ...e,
          at: old?.at ?? at,
          seq: old?.seq ?? seq,
          lastSeq: seq,
          output: e.output ?? old?.output,
        };
        if (index < 0) tools.push(step);
        else tools[index] = step;
      }
    } else if (e.type === 'attachment.removed') {
      const i = messages.findIndex((m) => m.id === e.messageId);
      if (i >= 0)
        messages[i] = {
          ...messages[i],
          attachments: messages[i].attachments?.map((f) =>
            f.id === e.attachmentId ? { ...f, removed: true } : f,
          ),
        };
    } else if (
      (e.type === 'input.withdrawn' || e.type === 'input.edited') &&
      typeof e.messageId === 'string'
    ) {
      const index = messages.findIndex((m) => m.id === e.messageId);
      const old = messages[index];
      if (old && typeof e.version === 'number' && e.version > old.version) {
        const updated = inputMessage(entry, old);
        if (updated) messages[index] = updated;
        else messages.splice(index, 1);
      }
      messages.forEach((m, i) => {
        if (m.references.some((ref) => ref.messageId === e.messageId))
          messages[i] = {
            ...m,
            references: m.references.map((r) => r.messageId === e.messageId
              ? { messageId: r.messageId, version: r.version, valid: false } : r),
          };
      });
    }
  }
  return { ...page, cursor, messages, tools, ...(reminders && {reminders}), ...(proposals && {botProposals:proposals}), ...(memory && {memoryProposals:memory}) };
}

// The before cursor stays on the oldest loaded page while a live update
// replaces just the tail. A revision can move a message between pages.
export function mergePages(older: Timeline, newer: Timeline): Timeline {
  const known = new Set(newer.messages.map((m) => m.id));
  const seen = new Set(newer.tools.map((t) => t.turnId + '_' + t.itemId));
  const markers = new Set(newer.milestones.map((m) => m.seq));
  return {
    ...newer,
    ...((older.reminders || newer.reminders) && {reminders: [
      ...(older.reminders ?? []).filter(r => newer.more && r.seq < newer.after),
      ...(newer.reminders ?? []),
    ]}),
    ...((older.reviews || newer.reviews) && {reviews: {...older.reviews, ...newer.reviews}}),
    botProposals: [
      ...(older.botProposals ?? []).filter(p => !known.has(p.messageId)),
      ...(newer.botProposals ?? []),
    ],
    skillChanges:[...(older.skillChanges??[]).filter(c=>!known.has(c.messageId)),...(newer.skillChanges??[])],
    serviceChanges:[...(older.serviceChanges??[]).filter(c=>!known.has(c.messageId)),...(newer.serviceChanges??[])],
    ...((older.memoryProposals || newer.memoryProposals) && { memoryProposals: [
      ...(older.memoryProposals ?? []).filter(p => !known.has(p.messageId)),
      ...(newer.memoryProposals ?? []),
    ] }),
    profileChanges: [
      ...(older.profileChanges ?? []).filter(c=>!known.has(c.messageId)),
      ...(newer.profileChanges ?? []),
    ],
    after: older.after,
    more: older.more,
    limited: older.limited || newer.limited,
    milestones: [...older.milestones.filter((m) => !markers.has(m.seq)), ...newer.milestones].sort(
      (a, b) => a.seq - b.seq,
    ),
    messages: [...older.messages.filter((m) => !known.has(m.id)), ...newer.messages].sort(
      (a, b) => a.seq - b.seq,
    ),
    tools: [...older.tools.filter((t) => !seen.has(t.turnId + '_' + t.itemId)), ...newer.tools].sort(
      (a, b) => a.seq - b.seq,
    ),
  };
}
