import { tracksMatters } from './work/model.ts';
import { supportsMatters } from './matters.ts';
import { serverVersion } from './version.ts';
import { studio, visualManifest } from './visuals.ts';
import { quoteExcerptLimit } from './commands.ts';
import { visibleMessage as visible } from './messages.ts';
import { Fault, inputText, safeId } from './common.ts';
import type { Runtime } from './runtime.ts';
import type { EngineEvent } from './codex/events.ts';
import { fields, type Member, type Project } from './work/model.ts';
import { fallback } from './work/ledger.ts';

// These reads belong to the paired human's device. Model tools use the
// per-member ledger and never get the user's personal directory or search.
export function workspace(app: Runtime, device = 'server') {
  const l = app.work.ledger;
  const counts = app.decisions.counts();
  const projects = l.db
    .prepare('SELECT data FROM projects WHERE id NOT IN (SELECT project FROM removed_projects) ORDER BY rowid')
    .all()
    .map((r) => JSON.parse(String(r.data)) as Project);
  const preview = l.db.prepare(`SELECT substr(body,1,160) text,first_seq seq,json_extract(detail,'$.at') at,
    json_extract(detail,'$.direction') direction FROM messages m WHERE session=? AND ${visible}
      AND (json_extract(detail,'$.direction')='out' OR json_extract(detail,'$.source')='user')
    ORDER BY first_seq DESC LIMIT 1`);
  const recentAlert = l.db.prepare(`SELECT seq,json_extract(data,'$.timerId') id,json_extract(data,'$.at') at
    FROM notices WHERE recipient=? AND seq>? AND state='recorded' AND json_extract(data,'$.source')='reminder'
    ORDER BY seq DESC LIMIT 1`);
  function latest(m: Member) {
    const message = preview.get(m.sessionId);
    const row = recentAlert.get(m.id, Number(message?.seq ?? 0));
    const alert = row && app.work.board.firedAlert(m.sessionId, String(row.id));
    return row && alert
      ? { at:row.at, seq:row.seq, text:alert.text.slice(0,160), direction:'out', reminder:true }
      : message;
  }
  const members = l.db
    .prepare('SELECT data FROM members WHERE id NOT IN (SELECT id FROM removed_project_members) ORDER BY rowid')
    .all()
    .map((r) => {
      const m = JSON.parse(String(r.data)) as Member;
      return {
        ...l.profile(m, undefined, counts.sessions),
        ...(m.role==='bot' && supportsMatters(m) && {matterTracking:tracksMatters(m)}),
        unreadMark: m.unreadMark,
        nativeAway: app.native?.journal.away(m.sessionId),
        instructions: m.instructions,
        delegation: m.delegation,
        profileVersion: m.profileVersion ?? 1,
        quick: m.quick,
        ...(m.quick ? app.quick.info(m.sessionId, device) : {}),
        recent: m.role === 'bot' || (m.scope.kind === 'private' && m.pinned && !m.archived)
          ? latest(m) : undefined,
      };
    });
  // Direct sessions from before the introduction of managed Bots remain usable.
  const snapshot = app.snapshot();
  const known = new Set(members.map((m) => m.sessionId));
  const direct = snapshot.sessions
    .filter((s) => !known.has(s.id))
    .map((s) => ({
      id: s.id,
      sessionId: s.id,
      role: s.role,
      name: s.id,
      scope: { kind: 'private' as const, id: s.id },
      direct: true,
      archived: s.archived,
      pet: fallback,
      recent: s.role === 'bot' ? preview.get(s.id) : undefined,
    }));
  return {
    ...snapshot,
    protectedServices: app.protection.info(),
    nativeHarness: !!app.harness,
    inboxActions: true,
    openInbox: true,
    timelineReminders: true,
    quoteExcerptLimit,
    chatEngines: app.chatEngines,
    managedEngines: app.chatEngines,
    workerSelection: app.chatEngines,
    workerResidency: true,
    workerWorkspace: true,
    matters: true,
    conversationSearch: true,
    workerMemorySharing: true,
    managedAttachments: app.chatEngines,
    attachmentLimits: app.uploads.limits,
    attachmentThumbnails: true,
    attachmentSave: true,
    nativeSessions: !!app.native,
    conversationPins: true,
    conversationUnread: true,
    repositoryBrowser: true,
    projectDirectories: true,
    projectFolders: Object.fromEntries(projects.flatMap(p=>{
      const folders=app.work.files.repositories.directories.catalog({kind:'project',id:p.id});
      return folders.length ? [[p.id,folders.map(({id,name})=>({id,name}))]] : [];
    })) as Record<string,{id:string; name:string}[]>,
    serverPresets: true,
    presetsVersion: app.presets.version,
    sourceLinks: app.independent.links(),
    quickArchiveDays: app.quick.days(),
    petAccessories: true,
    petItemColors: true,
    petCatalog: studio.pets,
    visuals: visualManifest(app.store,device),
    projects,
    members: [...members.filter((m) => m.departure !== 'left'), ...direct],
    counts,
    speech: true,
    serverVersion,
    memoryTools: true,
    dreamPolicy: true,
    reminderTitles: true,
    reminderHistory: true,
    reminders: app.work.board.scheduled(),
  };
}

export function search(app: Runtime, input: unknown) {
  fields(input, ['text', 'sessionId', 'before']);
  const session = input.sessionId === undefined ? undefined : safeId(input.sessionId);
  const before = input.before;
  if (before !== undefined && (!session || typeof before !== 'number' || !Number.isSafeInteger(before) || before <= 0))
    throw new Fault('invalid_cursor', 400);
  const text = inputText(input.text, 200).trim();
  // A hit identifies one visible version. Never surface a body from a
  // withdrawn, revised or hidden Worker dispatch in a snippet.
  const items = app.store.db
    .prepare(
      `SELECT session sessionId,id messageId,first_seq seq,
    json_extract(detail,'$.at') at, substr(body,max(1,instr(lower(body),lower(?))-24),128) text
    FROM messages m WHERE m.session NOT IN (SELECT session FROM removed_project_members)
    ${session ? 'AND m.session=?' : ''} ${before ? 'AND m.first_seq<?' : ''}
    AND ${visible} AND instr(lower(body),lower(?))>0
    ORDER BY first_seq DESC LIMIT 61`,
    )
    .all(text, ...(session ? [session] : []), ...(before ? [before] : []), text);
  return { items: items.slice(0, 60), cursor: app.store.latest(),
    ...(session && items.length > 60 && {nextBefore: Number(items[59]!.seq)}) };
}

type Tool = Extract<EngineEvent, { type: 'tool.started' | 'tool.completed' }>;
// A managed dispatch itself is a hidden input. Expose small navigation
// markers on the two relevant conversation timelines, never that prompt.
// Resolve titles, reports and permissions from the viewer's current desk.
function moments(app: Runtime, sid: string, start: number, end: number) {
  const ledger = app.work.ledger;
  const m = ledger.actor(sid);
  type Marker = {
    taskId: string;
    seq: number;
    at: number;
    version: number;
    kind: 'requested' | 'assigned' | 'completed' | 'accepted';
  };
  if (!m || m.quick) return [] as Marker[];
  const worker = m.role === 'worker';
  const rows = ledger.db
    .prepare(
      `SELECT a.task AS taskId,a.seq,a.at,json_extract(a.data,'$.version') AS version,
    json_extract(a.data,'$.kind') AS kind FROM task_activity a JOIN tasks t ON a.task=t.id
    WHERE a.seq>=? AND a.seq<? AND ${
      worker
        ? `t.executor=? AND (kind IN ('completed','accepted')
      OR (kind='assigned' AND json_extract(a.data,'$.workerId')=t.executor))`
        : `json_extract(t.data,'$.origin.botId')=? AND kind='requested'`
    }
    ORDER BY a.seq DESC LIMIT 100`,
    )
    .all(start, end, m.id);
  return (rows as Marker[]).filter((row) => ledger.visible(m, ledger.task(row.taskId))).reverse();
}
export function timeline(app: Runtime, sessionId: string, before: number, limit: number) {
  const page = app.messages.page(sessionId, before, limit, true);
  const matters = app.matters.tags(sessionId,page.messages);
  const results = app.matters.returnedIds(sessionId,page.messages.filter(m=>m.taskId && m.source==='bot').map(m=>m.id));
  const end = before || page.cursor + 1;
  // Use the immutable firing sequence for paging, independent of subsequent
  // reads and inbox cleanup. Never replay a stale body from an event.
  const alerts = app.store.db.prepare(`SELECT e.seq,e.at,t.id FROM events e
    JOIN timers t ON t.id=json_extract(e.payload,'$.id') AND t.status='fired'
    WHERE e.session_id=? AND e.seq>=? AND e.seq<?
    AND json_extract(e.payload,'$.type')='board.reminder'
    AND json_extract(e.payload,'$.status')='fired' AND json_extract(e.payload,'$.mode')='alert'
    ORDER BY e.seq DESC LIMIT 101`).all(sessionId, page.more ? page.after : 0, end);
  if (alerts.length > 100) {
    alerts.pop();
    page.more = true;
    page.after = Number(alerts.at(-1)!.seq);
    page.messages = page.messages.filter(m => m.seq >= page.after);
  }
  const reminders = alerts.reverse().flatMap(row => {
    const alert = app.work.board.firedAlert(sessionId, String(row.id));
    return alert ? [{ ...alert, seq: Number(row.seq), at: Number(row.at) }] : [];
  });
  const since = page.more ? page.after : 0;
  // Include tools with no visible message (e.g. a Worker awaiting approval).
  // Hydrate a bounded recent window, then use the ordinary event stream.
  const rows = app.store.db
    .prepare(
      `SELECT seq,at,payload FROM events WHERE session_id=? AND seq>=? AND seq<?
    AND json_extract(payload,'$.type') IN ('tool.started','tool.completed','tool.delta')
    ORDER BY seq DESC LIMIT 256`,
    )
    .all(sessionId, since, before || page.cursor + 1);
  const limited = rows.length === 256;
  // Image receipts are visible content, even when command deltas filled the activity window.
  if (limited) rows.push(...app.store.db.prepare(`SELECT seq,at,payload FROM events
    WHERE session_id=? AND seq>=? AND seq<? AND source='codex'
    AND json_extract(payload,'$.type')='tool.completed' AND json_extract(payload,'$.tool')='imageGeneration'
    AND json_extract(payload,'$.status')='completed' ORDER BY seq DESC LIMIT 128`)
    .all(sessionId, since, rows.at(-1)!.seq!));
  const tools = new Map<string, Tool & { seq: number; at: number; lastSeq: number }>();
  for (const row of rows.reverse()) {
    const event = JSON.parse(String(row.payload)) as Tool | Extract<EngineEvent, { type: 'tool.delta' }>;
    const k = event.turnId + '_' + event.itemId;
    const old = tools.get(k);
    const seq = Number(row.seq);
    if (event.type === 'tool.delta') {
      if (old) {
        old.output = ((old.output ?? '') + event.text).slice(-4096);
        old.lastSeq = seq;
      }
      continue;
    }
    const output = event.output ?? old?.output;
    tools.set(k, {
      ...old,
      ...event,
      seq: old?.seq ?? seq,
      at: old?.at ?? Number(row.at),
      lastSeq: seq,
      output: output?.slice(-4096),
      truncated: event.truncated || !!(output && output.length > 4096),
    });
  }
  const milestones = moments(app, sessionId, since, before || page.cursor + 1);
  // Classify only Server-created review turns. Never infer approvals from
  // message text or from work_control (which can also accept a report).
  const turns = new Set([...tools.values(), ...page.messages].map(v => v.turnId)
    .filter((id): id is string => !!id?.startsWith('dispatch_')));
  const reviews: Record<string, { number: number; choice?: 'accept' | 'decline' }> = {};
  if (turns.size) {
    const rows = app.store.db.prepare(`SELECT d.id, t.number, json_extract(r.data,'$.referral.choice') choice
      FROM dispatches d JOIN tasks t ON t.id=d.task
      JOIN request_records r ON r.id=json_extract(d.data,'$.requestId')
      WHERE d.session=? AND d.id IN (SELECT value FROM json_each(?))
      AND json_extract(d.data,'$.reason')='command_review'
      AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.session=d.session AND m.turn=d.id
        AND json_extract(m.detail,'$.source')='user')`).all(sessionId, JSON.stringify([...turns]));
    for (const r of rows)
      reviews[String(r.id)] = {number: Number(r.number),
        choice: r.choice === 'accept' || r.choice === 'decline' ? r.choice : undefined};
  }
  return {
    ...page,
    ...(!before && {matterPreview:app.matters.preview(sessionId)}),
    ...(reminders.length && { reminders }),
    // Resolve the exact question at read time. No question body is copied
    // into chat history, model input, notifications or the unread stream.
    messages: page.messages.map(m => {
      const q = m.requestId && !m.withdrawn && m.source === 'user' ? app.decisions.get(m.requestId) : undefined;
      const questions = q?.actor === 'user' && q.request.kind === 'question' &&
        q.commandId === m.id && q.viaSession === sessionId && q.path.includes(sessionId)
        ? q.request.questions.map(item => item.text) : undefined;
      const notice = !m.withdrawn && m.source === 'bot' && m.turnId?.startsWith('notice_')
        ? app.work.board.notices.item(m.turnId) : undefined;
      const scheduled = notice?.sessionId === sessionId && notice.source === 'reminder';
      return { ...m, ...(results.has(m.id) && {matterResult:true}), ...(!m.withdrawn && matters.has(m.id) && {matters:matters.get(m.id)}), ...(questions && { questions }), ...(scheduled && { scheduled: true }) };
    }),
    ...(Object.keys(reviews).length && {reviews}),
    skillChanges:app.work.library?.feedback(sessionId,page.messages.map(m=>m.id)),
    serviceChanges:app.work.connections?.feedback(sessionId,page.messages.map(m=>m.id)),
    botProposals: app.work.proposals.page(sessionId,page.messages) as
      ReturnType<typeof app.work.proposals.page> | undefined,
    memoryProposals: app.notes.page(sessionId, page.messages) as
      ReturnType<typeof app.notes.page> | undefined,
    profileChanges: app.work.preferences.page(sessionId,page.messages) as
      ReturnType<typeof app.work.preferences.page> | undefined,
    tools: [...tools.values()],
    milestones,
    limited: limited || milestones.length === 100,
  };
}
