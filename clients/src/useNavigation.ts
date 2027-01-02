import { isMobile } from './platform.ts';
import { tr } from './locale.ts';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Home, Issue, Member, Project } from './api.ts';
import { botFor, type Client } from './client.ts';
import { hasMatters, type MatterRef, hasWorkspace, type Audience, type HomePage, type Panel, type PanelRoute } from './context.ts';
import type { useLayout } from './layout.tsx';

type Frame = {
  sid?: string;
  page?: HomePage;
  panel?: PanelRoute;
  audience: Audience;
  replyId?: string;
  replyVersion?: Issue['revision'];
};
const empty: Audience = { team: false, mentions: [] };

function panelFor(member: Member, home: Home, tab?: Panel): PanelRoute {
  // A private Worker owns its file and memory pages. Resolving the manager
  // here would silently open the manager’s notes and message attachments.
  if (member.role === 'worker' && member.scope.kind === 'private' && hasWorkspace(home, member) &&
      (!tab || ['workspace', 'files', 'memory', 'matters', 'web'].includes(tab)))
    return { kind: 'session', id: member.id, tab: tab ?? 'workspace', full: true };
  const bot = botFor(member, home);
  if (!bot) return { kind: 'session', id: member.id, tab: tab ?? 'overview', full: true };
  if (member.scope.kind === 'project' && tab !== 'work')
    return { kind: 'project', id: member.scope.id, tab: tab ?? 'overview', full: true };
  return { kind: 'bot', id: bot.id, tab: tab ?? 'work', full: true };
}

// Switching between the three already mounted tabs need only update the
// deck. Navigation history reads the current tab even between React renders.
function homeTabs() {
  let page: HomePage = 'messages';
  const listeners = new Set<() => void>();
  return {
    current: () => page,
    select(next: HomePage) {
      if (page === next) return;
      page = next;
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}
export type HomeTabs = ReturnType<typeof homeTabs>;

// Navigation retains only identities and presentation state. Re-resolve members,
// requests and authorization from the latest workspace on every return.
export function useNavigation(
  client: Client,
  home: Home,
  current: Member | undefined,
  panes: ReturnType<typeof useLayout>,
  close: () => void,
  say: (text: string) => void,
) {
  const { phone, narrow } = panes;
  const [atHome, setAtHome] = useState(phone);
  const [tabs] = useState(homeTabs);
  const [route, setRoute] = useState<PanelRoute>();
  const [requested, request] = useState<{ sid: string; tab: Panel }>();
  const [answer, replyTo] = useState<Issue>();
  const [audience, setAudience] = useState<Audience>(empty);
  const [filter, setFilter] = useState<{sid:string; id:string}>();
  const matterId = current && hasMatters(home, current) && filter?.sid === current.sessionId
    ? filter.id : undefined;
  const [jumpTo, target] = useState<string>();
  const history = useRef<Frame[]>([]);
  const fileSerial = useRef(0);
  const member = (id?: string) => home.members.find((m) => m.sessionId === id);
  const valid = (r: PanelRoute) =>
    r.kind === 'project' ? home.projects.some((p) => p.id === r.id) : home.members.some((m) => m.id === r.id);
  const initialTab = requested?.sid === current?.sessionId ? requested?.tab : undefined;
  const panel = route && valid(route) ? route : current && panelFor(current, home, initialTab);
  const focus = () => {
    // On touch screens users often collect several quotes or dictate next.
    // Only a direct tap on the editor should summon the software keyboard.
    if (phone || isMobile(client.api.platform.kind)) return;
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#message')?.focus());
  };
  function remember() {
    if (!phone) return;
    const list = history.current;
    list.push({
      sid: current?.sessionId,
      page: atHome ? tabs.current() : undefined,
      panel: panes.drawer === 'right' ? panel : undefined,
      audience,
      replyId: answer?.requestId,
      replyVersion: answer?.revision,
    });
    if (list.length > 40) list.shift();
  }
  function selectPage(value: HomePage) {
    setFilter(undefined);
    close();
    history.current = [];
    panes.read();
    tabs.select(value);
    setAtHome(true);
  }
  const resetAfterIdle = useEffectEvent(() => selectPage('messages'));
  useEffect(() => {
    if (!phone) return;
    let hiddenAt: number | undefined;
    const resume = () => {
      if (document.hidden) hiddenAt = Date.now();
      else {
        if (hiddenAt && Date.now() - hiddenAt > 15 * 60_000 && !client.hasNotificationTarget()) {
          resetAfterIdle();
        }
        hiddenAt = undefined;
      }
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [client, phone]);
  function view(next: PanelRoute) {
    if (panes.drawer !== 'right' || panel?.kind !== next.kind || panel?.id !== next.id) remember();
    request(undefined);
    setRoute(next);
    panes.reveal();
  }
  function showBot(m: Member, tab: Panel = 'work') {
    const bot = botFor(m, home);
    if (bot) view({ kind: 'bot', id: bot.id, tab, full: tab !== 'work' });
  }
  function showProject(p: Project, tab: Panel = 'overview') {
    view({ kind: 'project', id: p.id, tab, full: true });
  }
  function show(tab: Panel) {
    if (current && tab === 'work' && panel?.kind === 'project' && panel.id === current.scope.id)
      view({ ...panel, tab });
    else if (current) view(panelFor(current, home, tab));
  }
  function go(sid: string, tab?: Panel, created = false) {
    const next = member(sid);
    if (!created && !next) {
      say(tr('成员已变更，请刷新后再试'));
      return;
    }
    setFilter(undefined);
    if (sid !== current?.sessionId || atHome || panes.drawer === 'right') remember();
    close();
    panes.read();
    setAtHome(false);
    target(undefined);
    if (sid !== current?.sessionId) {
      replyTo(undefined);
      setAudience(empty);
    }
    // Desktop project tabs follow other members of that same project.
    const keep = panel?.kind === 'project' && panel.tab!=='matters' && next?.scope.kind === 'project' && panel.id === next.scope.id &&
      (panel.tab !== 'workspace' || hasWorkspace(home, next));
    // A creation receipt can arrive before the workspace's member projection.
    request(created && tab && !next ? { sid, tab } : undefined);
    const nextTab = tab ?? (!phone && panel?.tab === 'web' ? 'web' : undefined);
    setRoute(nextTab && next ? panelFor(next, home, nextTab) : keep ? panel : undefined);
    void client.select(sid, created).catch(client.warn);
    // Only an intentional visit counts. Restoring a selected chat, receiving
    // a remote mark or opening a project panel must leave the flag alone.
    if (!tab && !created && next?.unreadMark) client.clearUnread(next);
    if (tab) panes.reveal();
    else if (!narrow) focus();
  }
  function navigateBack() {
    if (matterId && !panes.drawer && !atHome) { setFilter(undefined); return; }
    if (!phone) {
      panes.read();
      return;
    }
    let prior = history.current.pop();
    while (prior && !prior.page && !member(prior.sid)) prior = history.current.pop();
    if (!prior) {
      if (panes.drawer) panes.read();
      else selectPage('messages');
      return;
    }
    const sid = member(prior.sid)?.sessionId;
    request(undefined);
    if (sid && sid !== current?.sessionId) void client.select(sid).catch(client.warn);
    target(undefined);
    const { replyId, replyVersion } = prior;
    replyTo(
      client
        .snapshot()
        .issues.find(
          (i) => i.requestId === replyId && i.revision === replyVersion && i.available && !i.automatic,
        ),
    );
    setAudience(prior.audience);
    if (prior.page) tabs.select(prior.page);
    setAtHome(!!prior.page);
    if (prior.panel && valid(prior.panel)) {
      setRoute(prior.panel);
      panes.reveal();
    } else {
      setRoute(undefined);
      panes.read();
    }
  }
  useEffect(() => {
    if (phone) return;
    history.current = [];
    setAtHome(false);
  }, [phone]);
  function reply(i?: Issue) {
    close();
    if (i) setFilter(undefined);
    if (i && (!current || !i.path.includes(current.sessionId) || atHome)) go(i.sessionId);
    panes.read();
    replyTo(i);
    focus();
  }
  function jump(sid: string, mid: string) {
    setFilter(undefined);
    if (!member(sid)) return say(tr('来源已不可用'));
    // Reviewing an existing turn must not move focus to the composer or change panels.
    if (sid !== current?.sessionId || !mid.startsWith('review:')) go(sid);
    target(mid);
  }
  const prior = history.current.at(-1);
  return {
    atHome,
    tabs,
    returnsHome: !matterId && (!prior || (!!prior.page && !prior.panel)),
    selectPage: (next: HomePage) => {
      history.current = [];
      tabs.select(next);
    },
    view,
    route: panel,
    setRoute,
    toggleRight: () => {
      if (phone && panes.drawer === 'right') navigateBack();
      else if (phone && current) view(panelFor(current, home));
      else panes.toggleRight();
    },
    bindings: {
      panel: panel?.tab ?? 'overview',
      show,
      matterId,
      fileMatter: (m: Member, source: MatterRef) => {
        view({...panelFor(m,home,'matters'),matterRef:source});
      },
      filterMatter: (m: Member, id?: string) => {
        if (m.sessionId !== current?.sessionId) go(m.sessionId,'matters');
        else if (panes.drawer === 'right') {
          if (phone && history.current.at(-1)?.sid === m.sessionId) history.current.pop();
          panes.read();
        }
        target(undefined);
        replyTo(undefined);
        setFilter(id ? {sid:m.sessionId,id} : undefined);
      },
      showFile: (speaker: Member, path: string) => {
        close();
        view({ ...panelFor(speaker, home, 'files'), linkedFile: { memberId: speaker.id, path, serial: ++fileSerial.current } });
      },
      showProject,
      showBot,
      navigateBack,
      jump,
      jumpTo,
      clearJump: () => target(undefined),
      audience,
      setAudience,
      answer,
      reply,
      focus,
      go,
    },
  };
}
