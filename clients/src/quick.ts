import { operationId, type Api, type Member } from './api.ts';
import type { Data } from './client.ts';

export function assistant(m: Member) {
  return m.role === 'bot' && !m.quick && !m.direct && !m.archived;
}

export function byRecent(a: Member, b: Member) {
  return (
    Number(!!b.pinned) - Number(!!a.pinned) ||
    (b.recent?.at ?? 0) - (a.recent?.at ?? 0) ||
    (b.recent?.seq ?? 0) - (a.recent?.seq ?? 0)
  );
}

// Server previews only represent exchanges with the human. An empty chat,
// a Worker or an internal activity must never create a mobile contact.
export function recentConversations(members: Member[], showQuick: boolean, onlyQuick = false) {
  return members
    .filter((m) => m.recent && (m.quick ? showQuick && !m.hidden && !m.archived : !onlyQuick && assistant(m)))
    .sort(byRecent);
}

export function hasDraft(data: Data, id: string) {
  return (
    !!data.drafts[id] ||
    !!data.staged[id]?.length ||
    data.outbox.some((i) => i.sessionId === id && i.accepted === undefined)
  );
}

export type QuickAction = 'rename' | 'archive' | 'restore' | 'pin' | 'unpin' | 'hide' | 'show' | 'delete';

export function changeQuick(api: Api, kind: QuickAction, members: Member[], name?: string) {
  const targets = members.map(({ sessionId, quickVersion }) => ({ sessionId, version: quickVersion }));
  return api.call('quick', {
    commandId: operationId(),
    kind,
    targets,
    name,
    confirmed: kind === 'delete' || undefined,
  });
}
