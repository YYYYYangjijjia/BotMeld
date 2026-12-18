import type { Entry, Timeline, Message, Tool, Member } from './api.ts';

export function projectEvents(page: Timeline, entries: Entry[], member: Member): Timeline {
  const messages = [...page.messages],
    tools = [...page.tools];
  let cursor = page.cursor;
  for (const entry of entries) {
    const { event: e, seq, at } = entry;
    if (seq <= cursor) continue;
    cursor = seq;
    if (entry.sessionId !== member.sessionId) continue;
    if (e.type === 'message.started' || e.type === 'message.delta' || e.type === 'message.completed') {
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
      if (index >= 0 && messages[index].version !== e.version) messages.splice(index, 1);
      messages.forEach((m, i) => {
        if (m.references.some((ref) => ref.messageId === e.messageId))
          messages[i] = {
            ...m,
            references: m.references.map((r) => (r.messageId === e.messageId ? { ...r, valid: false } : r)),
          };
      });
    }
  }
  return { ...page, cursor, messages, tools };
}

// The before cursor stays on the oldest loaded page while a live update
// replaces just the tail. A revision can move a message between pages.
export function mergePages(older: Timeline, newer: Timeline): Timeline {
  const known = new Set(newer.messages.map((m) => m.id));
  const seen = new Set(newer.tools.map((t) => t.turnId + '_' + t.itemId));
  const markers = new Set(newer.milestones.map((m) => m.seq));
  return {
    ...newer,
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
