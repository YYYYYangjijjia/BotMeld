import { tr } from './locale.ts';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRead, useUI } from './context.ts';
import type { Message, Results } from './api.ts';

export type Monitor = Results['monitors']['items'][number];
export type Proposal = Results['monitors']['proposals'][number];
type Page = Results['monitors'];
export type CustomCard = NonNullable<Page['cards']>[number];
type Sync = { busy: boolean; before: Monitor[] };
const feedbackMs = 2000;
type Preferences = { pins: string[]; collapsed: boolean; height?: number };
export const connectionPinKey = (id: string) => 'connection:' + id;
const MonitorContext = createContext<{
  items: Monitor[];
  cards: CustomCard[];
  services: Results['connections']['services'];
  error?: string;
  ready: boolean;
  manage: boolean;
  concurrency?: Page['concurrency'];
  sync?: Sync;
  refresh: () => void;
  invalidate: () => void;
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
} | null>(null);
const Proposals = createContext<Proposal[]>([]);

function readPrefs(key: string): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(p?.pins) && p.pins.every((id: unknown) => typeof id === 'string'))
      return { pins: p.pins, collapsed: p.collapsed === true, height: Number.isFinite(p.height) ? p.height : undefined };
  } catch {
    // Discard damaged device display preferences, never server settings.
  }
  return { pins: ['host'], collapsed: false };
}

// One status read per connected, visible window. It never changes the
// transport's chat readiness or sends a probe request directly to a service.
export function MonitorProvider({ children }: { children: ReactNode }) {
  const { api, online, data, say, home, phone, showOffline } = useUI();
  const key = 'monitors:' + data.account?.instanceId + ':' + data.account?.deviceId;
  const [prefs, change] = useState(() => readPrefs(key));
  // The navigation drawer and the message rail share one read. Only IDs persist.
  const showServices = !showOffline && home.connections && data.account?.manage &&
    prefs.pins.some(id => id.startsWith(connectionPinKey('')));
  const { value: connections } = useRead(
    'connection-pins:' + data.connectionRevision, () => api.call('connections'), false, !!showServices,
  );
  function setPrefs(p: Preferences) {
    change(p);
    try {
      localStorage.setItem(key, JSON.stringify(p));
    } catch {
      say(tr('本次已生效，无法保存此设备的显示偏好'));
    }
  }
  const [page, update] = useState<Page & { checked: number }>();
  const [error, fail] = useState<string>();
  const [epoch, reload] = useState(0);
  const [sync, setSync] = useState<Sync>();
  const readNow = useRef<(() => void) | undefined>(undefined);
  // Overview and details share one server snapshot, including any read in flight.
  function refresh() {
    if (sync || !readNow.current) return;
    setSync({ busy: true, before: page?.items ?? [] });
    readNow.current();
  }
  useEffect(() => {
    if (!sync || sync.busy) return;
    const timer = window.setTimeout(() => setSync(undefined), feedbackMs);
    return () => window.clearTimeout(timer);
  }, [sync]);
  const [visible, show] = useState(() => !document.hidden);
  useEffect(() => {
    const onChange = () => show(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  useEffect(() => {
    if (!online || !visible) {
      setSync(undefined);
      if (!phone) fail(tr('正在同步'));
      return;
    }
    let cancelled = false,
      reading = false,
      timer = 0;
    async function fetchStatus() {
      if (reading) return;
      reading = true;
      window.clearTimeout(timer);
      const start = performance.now();
      try {
        const next = await api.call('monitors', home.serviceMonitors ? {services: '1'} : undefined);
        if (cancelled) return;
        if (next?.version !== 1 || !Array.isArray(next.items) || !Array.isArray(next.proposals))
          throw Error('monitor_version');
        const elapsed = performance.now() - start;
        let poll = 15_000;
        let expiry = 15_000;
        for (const m of next.items) {
          if (!m.settings || m.settings.paused) continue;
          if (m.checking || m.nextAt === undefined) poll = Math.min(poll, 1000);
          else poll = Math.min(poll, m.nextAt - next.now + 1000);
          if (m.reading && m.expiresAt !== undefined)
            expiry = Math.min(expiry, m.expiresAt - next.now - elapsed);
        }
        update((previous) => {
          // A routine measurement need not rerender every private message.
          const proposals =
            previous && JSON.stringify(previous.proposals) === JSON.stringify(next.proposals)
              ? previous.proposals
              : next.proposals;
          return { ...next, proposals, checked: start };
        });
        fail(undefined);
        timer = window.setTimeout(fetchStatus, Math.max(900, Math.min(poll, expiry)));
      } catch (e) {
        if (cancelled) return;
        const old = e instanceof Error && ['not_found', 'monitor_version'].includes(e.message);
        fail(old ? tr('服务器暂不支持监控，请更新 Server') : tr('暂时无法读取监控'));
        timer = window.setTimeout(fetchStatus, old ? 60_000 : 15_000);
      } finally {
        reading = false;
        if (!cancelled) setSync(s => s?.busy ? { ...s, busy: false } : s);
      }
    }
    readNow.current = fetchStatus;
    void fetchStatus();
    return () => {
      readNow.current = undefined;
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, online, visible, phone, data.monitorRevision, home.serviceMonitors, epoch]);
  // Expire each target independently even while the next read is in flight.
  // Anchor to server time so a skewed device clock cannot revive stale data.
  useEffect(() => {
    if (!page || !online || !visible) return;
    const deadlines = page.items.flatMap((m) =>
      m.reading && m.expiresAt !== undefined ? [m.expiresAt] : [],
    );
    for(const card of page.cards??[]) if(card.expiresAt!==undefined) deadlines.push(card.expiresAt);
    if (!deadlines.length) return;
    const now = () => page.now + performance.now() - page.checked;
    const timer = window.setTimeout(
      () =>
        update((old) =>
          old !== page
            ? old
            : {
                ...page,
                cards:page.cards?.map(c=>c.expiresAt!==undefined&&c.expiresAt<=now()?{...c,
                  expiresAt:undefined,hash:'stale',layouts:{standard:[{type:'status',issue:'stale'}]},
                }:c),
                items: page.items.map((m) =>
                  m.reading && m.expiresAt !== undefined && m.expiresAt <= now()
                    ? { ...m, reading: undefined, issue: 'stale' as const }
                    : m,
                ),
              },
        ),
      Math.max(1, Math.min(...deadlines) - now() + 1),
    );
    return () => window.clearTimeout(timer);
  }, [page, online, visible]);
  const problem = showOffline ? tr('连接中断') : !phone && !visible ? tr('等待重新连接') : error;
  const items = !problem ? page?.items : page?.items.map((item) => ({ ...item, reading: undefined }));
  return (
    <MonitorContext
      value={{
        items: items ?? [],
        cards: page?.cards ?? [],
        services: showServices && connections
          ? connections.services.filter(s => prefs.pins.includes(connectionPinKey(s.serviceId))) : [],
        ready: !!page,
        error: problem,
        manage: page?.manage === true,
        concurrency: page?.concurrency,
        prefs,
        setPrefs,
        sync,
        refresh,
        // A settings write always needs a fresh read, even during manual feedback.
        invalidate: () => reload(n => n + 1),
      }}
    >
      <Proposals value={problem ? [] : (page?.proposals ?? [])}>{children}</Proposals>
    </MonitorContext>
  );
}
export function useMonitors() {
  const state = useContext(MonitorContext);
  if (!state) throw Error('no_monitor_provider');
  return state;
}
export function useProposals(m: Message) {
  return useContext(Proposals).filter(
    (p) => p.sessionId === m.sessionId && p.ref.messageId === m.id && p.ref.version === m.version,
  );
}
