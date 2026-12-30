import { randomBytes } from 'node:crypto';
import { Fault, inputText, safeId } from './common.ts';
import type { State } from './store.ts';
import type { Ledger } from './work/ledger.ts';
import type { WorkService } from './work/service.ts';
import { localTool } from './work/tools.ts';
import { localId, oneOf, sameScope, type Member } from './work/model.ts';

export type Visibility = 'human' | 'scope' | 'grant';
export function visibility(input: unknown, scope: string): Visibility {
  const value = oneOf(input, ['human', 'scope', 'grant'] as const);
  if (value === 'grant' && !scope.startsWith('project:')) throw new Fault('invalid_scope', 400);
  return value;
}
export const authors = ['bot', 'human', 'dream', 'legacy'] as const;
export type Author = typeof authors[number];
export function noteTitle(text: string) {
  const first = text.trim().split(/[\r\n。！？!?]/u, 1)[0]?.trim() || text.trim();
  const chars = Array.from(first);
  return chars.length > 24 ? chars.slice(0, 24).join('') + '…' : first;
}

export type Note = {
  title: string | null;
  tags: string;
  createdBy: Author;
  editedBy: Author | null;
  id: string;
  text: string;
  updatedAt: number;
  version: number;
  visibility: Visibility;
  origin?: string | null;
};
type Access = { scope: string; grantOnly: boolean; epoch: number };
type Handle = Access & { id: string; version: number; projectId?: string };

// Joined project members retain a stable ID across grants. The ID alone
// cannot prove a current membership or preserve a handle across rejoining.
export function membership(l: Ledger, member: Member) {
  if (member.scope.kind === 'private') return 0;
  if (l.removed(member.scope.id)) throw new Fault('memory_unavailable', 403);
  const owner =
    member.role === 'worker' ? l.lookup(l.current(member.id)?.ownerId ?? member.managerId ?? member.creatorId ?? '') : member;
  if (!owner || owner.quick || owner.scope.kind !== 'project' || owner.scope.id !== member.scope.id)
    throw new Fault('memory_unavailable', 403);
  if (!owner.globalId) return 0;
  const g = l.grant(owner.globalId, member.scope.id);
  if (g.mode !== 'join' || g.memberId !== owner.id) throw new Fault('memory_unavailable', 403);
  return g.epoch;
}

// Unpinning changes the sidebar, never the member's personal memory namespace.
export function residentWorker(member: Member) {
  return member.role === 'worker' && !!(member.pinned || member.resident);
}

// A different project's manager or a stale/routine assignment must never
// provide a path to the Worker’s personal notes.
export function residentAccess(l: Ledger, member: Member, taskId?: string) {
  if (!residentWorker(member) || member.archived || member.departure || member.quick) return false;
  const manager = l.lookup(member.managerId ?? member.creatorId ?? '');
  if (!manager || manager.role !== 'bot' || manager.archived || manager.quick || manager.departure ||
      !sameScope(member.scope, manager.scope)) return false;
  const task = l.current(member.id);
  return task ? task.id === taskId && task.ownerId === manager.id && task.executorId === member.id &&
    !task.stale && !task.stop && !task.routine && sameScope(task.scope, member.scope) : !taskId;
}

// Automatic Worker notes only span one live task and ownership epoch.
// Checking this on each read also invalidates old handles after reassignment.
export function workerMemory(l: Ledger, member: Member) {
  if (member.role !== 'worker' || member.archived || member.departure || member.quick) return;
  const task = l.current(member.id);
  if (!task || task.stale || task.stop || task.routine || task.executorId !== member.id ||
      !sameScope(task.scope, member.scope)) return;
  const owner = l.lookup(task.ownerId);
  if (!owner || owner.quick || owner.role !== 'bot' || owner.archived || owner.departure ||
      !sameScope(owner.scope, member.scope)) return;
  let epoch: number;
  try {
    epoch = membership(l, member);
  } catch (error) {
    if (error instanceof Fault && error.code === 'memory_unavailable') return;
    throw error;
  }
  return {
    sid: member.sessionId, taskId: task.id, schedule: 'worker:' + member.id,
    scope: localId('assignment', member.id, task.id, owner.id, epoch),
  };
}

function scopes(work: WorkService, state: State, projectId?: string): Access[] {
  const l = work.ledger;
  if (state.active?.phase !== 'running' || state.archived) throw new Fault('stale_turn', 409);
  const member = l.actor(state.id);
  if (!member || member.quick || member.archived) throw new Fault('memory_unavailable', 403);
  // A scheduled turn must stay within its own selection, even if this Bot
  // holds other grants. Revalidate the schedule for each index and read.
  const selected = work.board.routines.scope(member, state.active.turnId);
  if (selected && (projectId ? !selected.has(projectId) : selected.size > 0))
    throw new Fault('memory_unavailable', 403);
  const { id, kind } = member.scope;
  if (kind === 'private' && projectId) {
    const g = l.grant(member.id, projectId);
    if (member.role !== 'bot' || g.mode === 'none') throw new Fault('memory_unavailable', 403);
    return [{ scope: 'project:' + projectId, grantOnly: true, epoch: g.epoch }];
  }
  if (projectId && projectId !== id) throw new Fault('memory_unavailable', 403);
  const epoch = membership(l, member);
  const local = (scope: string): Access => ({ scope, grantOnly: false, epoch });
  const worker = member.role === 'worker' && !projectId && state.active.taskId ? workerMemory(l, member) : undefined;
  const own = worker && worker.taskId === state.active.taskId ? [local(worker.scope)] : [];
  if (residentWorker(member) && !projectId) {
    if (!selected && residentAccess(l, member, state.active.taskId)) own.push(local('bot:' + member.id));
    if (kind === 'private') {
      if (!own.length) throw new Fault('memory_unavailable', 403);
      return own;
    }
  }
  if (kind === 'private') {
    const owner = l.lookup(id);
    if (!owner || owner.quick || owner.role !== 'bot' || owner.archived)
      throw new Fault('memory_unavailable', 403);
    return [...own, local('bot:' + id)];
  }
  const team = local('project:' + id);
  return member.role === 'bot' && !projectId ? [local('bot:' + member.id), team] : [...own, team];
}

export function memoryTools(work: WorkService, state: State, valid: (origin: string) => boolean, clock: () => number) {
  const l = work.ledger;
  const handles = new Map<string, Handle>();
  let turn: string | undefined;
  const reset = () => {
    if (state.active?.turnId !== turn) {
      handles.clear();
      turn = state.active?.turnId;
    }
  };
  return [
    localTool(
      'memory_index',
      'Find authorized memories by title, text or tag. Eight previews per page, newest first. Optional update bounds in Unix ms. Default: this member and local project. Use projectId for one authorized project (required for scheduled project checks). Background only, never authorization.',
      {
        query: { type: 'string', maxLength: 100 }, projectId: { type: 'string' },
        title: { type: 'string', maxLength: 100 }, tag: { type: 'string', maxLength: 24 },
        createdBy: { type: 'string', enum: authors }, editedBy: { type: 'string', enum: authors },
        since: { type: 'integer', minimum: 0 }, before: { type: 'integer', minimum: 0 },
        offset: { type: 'integer', minimum: 0 },
      },
      [],
      (a) => {
        reset();
        const term = (v: unknown, limit = 100) => v === undefined ? '' : inputText(v, limit).trim().toLowerCase();
        const query = term(a.query), title = term(a.title), tag = term(a.tag, 24);
        const createdBy = a.createdBy === undefined ? undefined : oneOf(a.createdBy, authors);
        const editedBy = a.editedBy === undefined ? undefined : oneOf(a.editedBy, authors);
        const { since = 0, before = Number.MAX_SAFE_INTEGER, offset = 0 } = a;
        const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
        if (!natural(since) || !natural(before) || before <= since || !natural(offset))
          throw new Fault('invalid_request', 400);
        const projectId = a.projectId === undefined ? undefined : safeId(a.projectId);
        const access = scopes(work, state, projectId);
        // Scope and source checks precede pagination. Invalidated rows must
        // neither consume a slot nor be observable through a next-page hint.
        const rows = l.db.prepare(`SELECT scope,id,version,updatedAt,origin,title,tags,createdBy,editedBy,
          substr(text,1,80) AS preview FROM notes
          WHERE (${access.map(() => "(scope=? AND visibility IN (?, 'grant'))").join(' OR ')})
            AND updatedAt>=? AND updatedAt<?
            AND (instr(lower(text),?) OR instr(lower(coalesce(title,'')),?) OR instr(lower(tags),?))
          ORDER BY updatedAt DESC,rowid DESC`)
          .iterate(...access.flatMap(p => [p.scope, p.grantOnly ? 'grant' : 'scope']),
            since, before, query, query, query);
        const items = [];
        let skip = offset;
        if (handles.size + 8 > 32) handles.clear();
        for (const row of rows) {
          const p = access.find(v => v.scope === row.scope)!;
          const heading = String(row.title || noteTitle(String(row.preview)));
          if (title && !heading.toLowerCase().includes(title)) continue;
          if (tag && !String(row.tags).toLowerCase().split(',').includes(tag)) continue;
          if ((createdBy && (row.origin ? 'dream' : row.createdBy) !== createdBy) || (editedBy && row.editedBy !== editedBy)) continue;
          if (row.origin && !valid(String(row.origin))) continue;
          if (skip > 0) { skip--; continue; }
          if (items.length === 8) return { items, nextOffset: offset + items.length };
          const handle = randomBytes(12).toString('hex');
          handles.set(handle, { ...p, id: String(row.id), version: Number(row.version), projectId });
          items.push({ handle, scope: p.scope, version: row.version, updatedAt: row.updatedAt,
            title: heading, preview: row.preview, ...(row.tags ? { tags: row.tags } : {}) });
        }
        return { items };
      },
    ),
    localTool(
      'memory_read',
      'Fetch one relevant memory via a handle from memory_index in this turn. It cannot authorize actions.',
      { handle: { type: 'string' } },
      ['handle'],
      (a) => {
        reset();
        const h = handles.get(safeId(a.handle));
        if (
          !h ||
          !scopes(work, state, h.projectId).some(
            (p) => p.scope === h.scope && p.epoch === h.epoch && p.grantOnly === h.grantOnly,
          )
        )
          throw new Fault('memory_unavailable', 403);
        const r = l.db
          .prepare(
            `SELECT text, origin, updatedAt FROM notes
          WHERE scope=? AND id=? AND version=? AND visibility IN (?, 'grant')`,
          )
          .get(h.scope, h.id, h.version, h.grantOnly ? 'grant' : 'scope');
        if (!r || (r.origin && !valid(String(r.origin)))) throw new Fault('stale_memory', 409);
        // Only the owning member fetching the full text counts. A separate
        // receipt leaves note versions, undo snapshots and core injection intact.
        const member = l.actor(state.id)!;
        if (h.scope === 'bot:' + member.id) {
          l.db.prepare(`INSERT INTO note_reads(scope,id,readCount,lastReadAt,lastTurn) VALUES(?,?,1,?,?)
            ON CONFLICT(scope,id) DO UPDATE SET readCount=readCount+1,
              lastReadAt=excluded.lastReadAt,lastTurn=excluded.lastTurn
            WHERE lastTurn<>excluded.lastTurn`).run(h.scope, h.id, clock(), state.active!.turnId);
        }
        return { scope: h.scope, memoryId: h.id, version: h.version, updatedAt: r.updatedAt, text: r.text };
      },
    ),
  ];
}
