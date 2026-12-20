import { useEffect, useRef, useState } from 'react';
import { operationId, type NativeCommand, type NativePage, type NativeRow } from './api.ts';
import { useUI } from './context.ts';
import { code, explain, networkProblem } from './errors.ts';
import { draftPrefix, inProgress, lostBinding, reconcile, type NativeEdit } from './native-state.ts';

const unavailable = new Set([
  'native_not_found',
  'native_denied',
  'native_unverified',
  'native_unavailable',
  'native_model_changed',
]);

// Native writes are deliberately outside the chat outbox. Only this view
// polls for a live turn. Never resubmit after losing a reply.
export function useNative(
  projectId: string,
  key: string,
  unlinked: () => void,
  seed?: NativeRow,
  editing = false,
) {
  const ui = useUI();
  const { client, api, online, data } = ui;
  // An unlinked candidate has no readable history or status endpoint.
  const [page, set] = useState<NativePage | undefined>(() =>
    seed && (!seed.linked || seed.managed) ? { items: [seed] } : undefined,
  );
  const [error, fail] = useState<string>();
  const [busy, lock] = useState(false);
  const [loading, loadingState] = useState(false);
  const gate = useRef<number | undefined>(undefined);
  const serial = useRef(0);
  const current = useRef<NativePage>(page);
  // A live user submission may precede the corresponding native history item.
  // Keep only the local turn's text while it is running.
  const liveInput = useRef<{ commandId: string; text: string } | undefined>(undefined);
  const prefix = draftPrefix(projectId, key);
  const row = page?.items[0];
  function usable() {
    const now = client.snapshot();
    return (
      now.status === 'ready' &&
      now.account === data.account &&
      now.scopeVersion === data.scopeVersion &&
      now.account?.manage &&
      now.home?.nativeSessions &&
      now.home.projects.some((p) => p.id === projectId)
    );
  }
  const call = (cmd: NativeCommand) => api.call('native', cmd);
  function clearDrafts() {
    for (const id of Object.keys(client.snapshot().nativeDrafts)) {
      if (id.startsWith(prefix)) client.nativeDraft(id);
    }
  }
  function store(next: NativePage) {
    const entry = next.items[0];
    if (!entry || entry.key !== key) throw Error('native_not_found');
    const previous = current.current;
    const updated =
      entry.linked && entry.features.read && !entry.managed && !lostBinding(entry)
        ? { ...previous, ...next }
        : { items: next.items };
    current.current = updated;
    set(updated);
    if (!inProgress(entry.run)) liveInput.current = undefined;
    if (!entry.linked || entry.managed) clearDrafts();
    else
      for (const [id, draft] of Object.entries(client.snapshot().nativeDrafts)) {
        if (!id.startsWith(prefix) || !draft.pending) continue;
        if (entry.run?.commandId === draft.pending && inProgress(entry.run)) {
          liveInput.current = { commandId: draft.pending, text: draft.text };
        }
        const checked = reconcile(draft, updated);
        if (checked !== draft) client.nativeDraft(id, checked);
      }
    return entry;
  }
  function problem(e: unknown) {
    if (unavailable.has(code(e))) {
      current.current = undefined;
      set(undefined);
    }
    fail(explain(e));
  }
  async function load(mode: 'refresh' | 'poll' | 'older' | 'history' = 'refresh') {
    if (!usable() || gate.current) return;
    const id = ++serial.current;
    const valid = () => id === serial.current && usable();
    const previous = current.current;
    const before = mode === 'older' ? previous?.messages?.[0]?.id : undefined;
    if (mode !== 'poll') loadingState(true);
    try {
      let observed = previous?.items[0] ?? seed;
      if (mode === 'refresh' && observed && (!observed.linked || observed.managed)) {
        const list = await call({ kind: 'list', projectId });
        if (!valid()) return;
        observed = store({ items: list.items.filter((item) => item.key === key) });
      } else if (mode === 'refresh' || mode === 'poll') {
        const status = await call({ kind: 'status', projectId, key });
        if (!valid()) return;
        observed = store(status);
      }
      // A borrowed turn can finish with the old scan still marked busy.
      // Fetch its tail once even if the other app is still connected.
      const ended =
        mode === 'poll' &&
        !inProgress(observed?.run) &&
        (inProgress(previous?.items[0]?.run) || observed?.state !== 'busy');
      if (
        observed?.linked &&
        !observed.managed &&
        observed.features.read &&
        !lostBinding(observed) &&
        (mode !== 'poll' || ended)
      ) {
        const next = await call({ kind: 'read', projectId, key, before }).catch(async (error) => {
          // A failed first page may invalidate the binding. Only the server's
          // fresh status can authorize abandoning an unresolved turn.
          if (before || !valid() || !['native_changed', 'native_not_found'].includes(code(error)))
            throw error;
          const status = await call({ kind: 'status', projectId, key });
          const entry = status.items[0];
          if (
            entry &&
            !entry.features.read &&
            ['native_changed', 'native_not_found'].includes(entry.reason ?? '')
          )
            return status;
          throw error;
        });
        if (!valid()) return;
        if (before && next.messages && previous?.messages && next.items[0]?.linked) {
          const ids = new Set(previous.messages.map((m) => m.id));
          next.messages = [...next.messages.filter((m) => !ids.has(m.id)), ...previous.messages];
        }
        store(next);
      }
      fail(undefined);
    } catch (e) {
      if (valid()) problem(e);
    } finally {
      if (id === serial.current) loadingState(false);
    }
  }
  useEffect(() => {
    if (online && !current.current) void load();
    if (!online) {
      lock(false);
      loadingState(false);
    }
    return () => {
      serial.current++;
      gate.current = undefined;
      current.current = undefined;
    };
  }, [key, projectId, online, data.scopeVersion]);
  useEffect(() => {
    if (editing || !online || busy || loading || error || !row) return;
    const active = inProgress(row.run);
    if (!active && !(row.state === 'busy' && row.features.observe && row.linked && !row.managed)) return;
    const timer = setTimeout(() => void load('poll'), active ? 300 : 1600);
    return () => clearTimeout(timer);
  }, [page, busy, loading, online, error, editing]);

  async function change(edit: NativeEdit, slot?: string, active?: () => boolean) {
    if (gate.current) return;
    if (!row || !usable() || row.version !== current.current?.items[0]?.version) {
      fail(explain('native_changed'));
      return;
    }
    const id = ++serial.current;
    const commandId = operationId();
    const draft = slot && client.snapshot().nativeDrafts[slot];
    if (
      edit.kind === 'send' &&
      (!draft || draft.pending || draft.text !== edit.text || draft.source !== edit.source)
    ) {
      fail(explain('native_changed'));
      return;
    }
    gate.current = id;
    lock(true);
    fail(undefined);
    loadingState(false);
    let history = false;
    let dispatched = false;
    try {
      if (slot && draft) {
        client.nativeDraft(slot, { ...draft, pending: commandId });
        // Keep the exact receipt id across an app restart before sending.
        const saved = await client.persist();
        if (saved === false && data.account?.persistent) throw Error('invalid_drafts');
      }
      if (
        id !== serial.current ||
        !usable() ||
        (slot && client.snapshot().nativeDrafts[slot]?.pending !== commandId)
      )
        throw Error('native_changed');
      dispatched = true;
      const next = await call({ ...edit, commandId, projectId, key, version: row.version });
      if (id !== serial.current || !usable()) return;
      if (edit.kind === 'unlink') {
        clearDrafts();
        unlinked();
      } else if (
        (edit.kind === 'convert' && next.convertedSession) ||
        (edit.kind === 'claim' && row.managed)
      ) {
        const sid = next.convertedSession ?? row.managed!.sessionId;
        clearDrafts();
        // A completed handover may arrive after Back or Escape. Only the
        // still-visible confirmation may navigate the underlying workspace.
        if (active?.()) ui.go(sid, undefined, true);
        else unlinked();
      } else {
        const updated = store(next);
        history =
          updated.linked &&
          !updated.managed &&
          updated.features.read &&
          !inProgress(updated.run) &&
          ['link', 'review', 'interrupt', 'send', 'approval', 'release', 'claim'].includes(edit.kind);
      }
      client.schedule(0);
    } catch (e) {
      if (
        slot &&
        draft &&
        (!dispatched || !networkProblem(e)) &&
        client.snapshot().nativeDrafts[slot]?.pending === commandId
      )
        client.nativeDraft(slot, draft);
      if (id !== serial.current) return;
      problem(e);
    } finally {
      if (gate.current === id) gate.current = undefined;
      if (id === serial.current) {
        lock(false);
        if (history) void load('history');
      }
    }
  }
  const submitted =
    row?.run?.received && row.run.commandId === liveInput.current?.commandId
      ? liveInput.current.text
      : undefined;
  return { row, page, submitted, busy, loading, error, load, change };
}
