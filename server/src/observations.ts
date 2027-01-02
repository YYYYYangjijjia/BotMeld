// Only fixed local names and coarse outcomes. Never persist tool arguments,
// responses, exception messages, native IDs or names supplied by extensions.
import type { DatabaseSync } from 'node:sqlite';
import { codeOf, digest } from './common.ts';
import { serverVersion } from './version.ts';
import type { State } from './store.ts';
import type { LocalTool } from './codex/requests.ts';

const tracked = new Set(
  'capability_search skills_list skill_info skill_read skill_materialize skill_manage resource_bundle tool_search tool_info tool_call service_manage memory_index memory_read memory_write profile_read profile_update board_directory board_read board_ack work_list work_read board_post board_subscribe board_incident work_assign work_delegate work_control work_submit work_remind work_routine work_configure_bot work_configure_worker bot_appearance visual_pack matter_track monitor_list monitor_propose monitor_card'.split(
    ' ',
  ),
);
const failures = (e: unknown) => {
  const code = codeOf(e);
  if (/stale|conflict|duplicate/.test(code)) return 'conflict';
  if (/unavailable|disconnect|connection|timeout|offline|transport/.test(code)) return 'connection';
  if (/confirm|approval/.test(code)) return 'confirmation_required';
  if (/intent|source|instruction|turn|indirect/.test(code)) return 'source';
  if (/grant|scope|denied|forbidden|permission|owner|role|access/.test(code)) return 'access';
  if (/invalid|missing|unknown_field|limit|too_large/.test(code)) return 'parameters';
  if (/not_found/.test(code)) return 'not_found';
  return 'unknown';
};
function outcome(tool: string, result: string, action: unknown) {
  if (['work_delegate', 'work_assign', 'work_routine', 'work_remind'].includes(tool)) return 'accepted';
  if (tool === 'tool_call') return 'returned';
  if (result.length > 262144) return 'returned';
  let value;
  try {
    value = JSON.parse(result);
  } catch {
    return 'unknown';
  }
  if (tool === 'visual_pack') {
    if (value?.applied === true) return 'applied';
    if (value?.scheduledOnSource === true) return 'scheduled_on_source';
    if (value?.saved === true) return 'saved';
    if (value?.applied === false && action === 'preview') return 'previewed';
  }
  if (['pending', 'saved', 'applied', 'unchanged', 'failed', 'disabled', 'unknown'].includes(value?.status))
    return String(value.status);
  if (['capability_search', 'skills_list', 'tool_search'].includes(tool)) {
    const list = value?.matches ?? value?.items ?? value?.tools;
    return Array.isArray(list) ? (list.length ? 'matched' : 'no_match') : 'unknown';
  }
  if (['skill_read', 'skill_materialize', 'memory_read', 'profile_read'].includes(tool)) return 'read';
  if (tool === 'skill_manage' && value?.skill && ['create', 'update', 'undo'].includes(String(action)))
    return 'saved';
  if (value?.valid === true) return 'validated';
  return 'returned';
}

export type Phase =
  | 'input'
  | 'result'
  | 'exception'
  | 'assignment'
  | 'notice'
  | 'review'
  | 'routine'
  | 'subscription';
type Snapshot = { registered: string[]; suggested: string[]; duration: number };
export function snapshot(names: Set<string>, suggested: string[], start: number): Snapshot {
  return {
    registered: Array.from(names).filter((n) => tracked.has(n)),
    suggested,
    duration: Math.round(performance.now() - start),
  };
}
export function observe(
  db: DatabaseSync,
  s: State,
  turn: string,
  phase: Phase,
  tool: string,
  result: string,
  ms = 0,
  subject?: unknown,
  inventory?: Snapshot,
) {
  try {
    const entry = {
      version: serverVersion,
      engine: s.active?.provider ?? s.flight?.provider ?? 'codex',
      role: s.role,
      phase,
      tool,
      result,
      ...(inventory && { inventory }),
      ms: Math.round(ms),
      ...(typeof subject === 'string' && { ref: digest(subject).slice(0, 20) }),
    };
    db.prepare("INSERT INTO capability_activity VALUES(?,?,?,'metric',?)").run(
      digest(s.id).slice(0, 16),
      digest([s.id, turn]).slice(0, 16),
      Date.now(),
      JSON.stringify(entry),
    );
    trim(db);
  } catch {
    // A missing statistic must never turn a successful mutation into a retry.
    if (!warned) console.warn('Capability metrics unavailable');
    warned = true;
  }
}
let warned = false;
export function trim(db: DatabaseSync) {
  db.prepare(
    'DELETE FROM capability_activity WHERE rowid<=(SELECT rowid FROM capability_activity ORDER BY rowid DESC LIMIT 1 OFFSET 2000)',
  ).run();
}
export function instrument(db: DatabaseSync, s: State, tools: LocalTool[], phase: () => Phase) {
  for (const t of tools) {
    if (!tracked.has(t.name)) continue;
    const run = t.run;
    t.run = async (args, signal) => {
      const turn = s.active?.turnId;
      if (!turn) return run(args, signal);
      const source = phase(),
        begin = performance.now();
      const ref = args?.skillId ?? args?.toolId ?? args?.memoryId;
      let status = 'unknown';
      try {
        const result = await run(args, signal);
        status = outcome(t.name, result, args?.action);
        return result;
      } catch (error) {
        status = failures(error);
        throw error;
      } finally {
        observe(db, s, turn, source, t.name, status, performance.now() - begin, ref);
      }
    };
  }
}
export function diagnostics(db: DatabaseSync) {
  const rows = db
    .prepare("SELECT turn,items FROM capability_activity WHERE kind='metric' ORDER BY rowid DESC LIMIT 2000")
    .all()
    .reverse();
  const visible = new Map<string, Snapshot>();
  const groups = new Map<
    string,
    { turn: string; tool: string; first: string; last: string; count: number; ms: number; ref?: string }
  >();
  for (const row of rows) {
    const { tool, result, ms, inventory, ...meta } = JSON.parse(String(row.items));
    const turn = String(row.turn);
    if (inventory) visible.set(turn, inventory);
    const key = JSON.stringify([turn, tool, meta.ref]);
    const g = groups.get(key) ?? { turn, tool, ...meta, first: result, last: result, count: 0, ms: 0 };
    g.count++;
    g.ms += ms;
    g.last = result;
    groups.set(key, g);
  }
  const observations = Array.from(groups.values());
  return observations.map((group) => {
    const inv = visible.get(group.turn);
    if (!inv || group.tool !== 'discovery') return group;
    const called = new Set(
      observations
        .filter((item) => item.turn === group.turn)
        .flatMap((item) => [digest(item.tool).slice(0, 20), item.ref]),
    );
    return {
      ...group,
      unregistered: [...tracked].filter((id) => !inv.registered.includes(id)),
      suggested: inv.suggested,
      withoutObservedCall: inv.suggested.filter((id) => !called.has(id)),
    };
  });
}
