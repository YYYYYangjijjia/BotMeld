import { operationId, type Api, type Member, type Project } from './api.ts';
import type { Data } from './client.ts';
import { locale, tr } from './locale.ts';

// Existing servers recognize these two values when enabling automatic titles.
// Keep them off the UI while the first message is still being delivered.
export const initialChatName = () => locale() === 'en' ? 'Independent chat' : '独立对话';
export function chatTitle(m: Member) {
  return m.quick && !m.recent && (m.name === 'Independent chat' || m.name === '独立对话')
    ? tr('独立对话')
    : m.name;
}

export function assistant(m: Member) {
  return m.role === 'bot' && !m.quick && !m.direct && !m.archived;
}

type Rank = Pick<Member, 'recent' | 'pinned'>;

function byActivity(a: Rank, b: Rank) {
  return (
    (b.recent?.at ?? 0) - (a.recent?.at ?? 0) ||
    (b.recent?.seq ?? 0) - (a.recent?.seq ?? 0)
  );
}

export function byRecent(a: Rank, b: Rank) {
  return Number(!!b.pinned) - Number(!!a.pinned) || byActivity(a, b);
}

// Rank the project by its coordinator's pin and the latest human exchange
// anywhere on the team. A teammate's pin only sorts the nested list.
export function mobileConversations(members: Member[], projects: Project[], showQuick: boolean) {
  const leads = new Map(projects.map(p => [p.id, p.coordinatorId]));
  const globals = new Map<string, Member>();
  const heads = new Map<string, Member>();
  for (const m of members) {
    if (assistant(m) && m.scope.kind === 'private') globals.set(m.id, m);
    if (assistant(m) && m.scope.kind === 'project' && leads.get(m.scope.id) === m.id)
      heads.set(m.scope.id, m);
  }
  const groups = new Map<Member, Rank & { member: Member; others: Member[] }>();
  for (const m of members) {
    const owner = m.role === 'worker' && !m.archived && m.pinned && m.scope.kind === 'private'
      ? globals.get(m.managerId ?? m.creatorId ?? '') : undefined;
    if (!owner && (m.quick ? !showQuick || m.hidden || m.archived : !assistant(m))) continue;
    const member = owner || (!m.quick && m.scope.kind === 'project' && heads.get(m.scope.id)) || m;
    let group = groups.get(member);
    if (!group) {
      group = { member, pinned: member.pinned, others: [] };
      groups.set(member, group);
    }
    if (m !== member) group.others.push(m);
    if (m.recent && (!group.recent || byActivity(m, group) < 0)) group.recent = m.recent;
  }
  // A desktop mark can also point to a Bot without a recent exchange.
  const rows = [...groups.values()].filter(row =>
    (row.member.scope.kind === 'private' && row.others.length) ||
    row.recent || row.member.unreadMark || row.others.some(m => m.unreadMark)).sort(byRecent);
  // Dedicated windows keep their relative positions as messages arrive.
  for (const row of rows) if (row.member.scope.kind === 'project') row.others.sort(byRecent);
  return rows;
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
