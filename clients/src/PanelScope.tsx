import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Board } from './api.ts';
import { Context, type PanelRoute, type Sheet, useRead, useUI } from './context.ts';
import { Inspector } from './Inspector.tsx';
import { Loading } from './shared.tsx';
import { usePanelHistory } from './usePanelHistory.ts';

type Props = {
  route: PanelRoute;
  setRoute: (next: PanelRoute) => void;
  visible: boolean;
  narrow: boolean;
  phone: boolean;
  expanded: boolean;
  expand: () => void;
  hide: () => void;
  open: (s: Sheet) => void;
  children?: ReactNode;
};

// The chat keeps its own model, timeline, draft, subscriptions and attachments.
// Scope only the inspector and dialogs opened from it to the requested desk.
export function PanelScope({ route: requested, setRoute, visible, open, children, ...controls }: Props) {
  const ui = useUI();
  const offsets = useRef(new Map<string, number>());
  const { home, data, client, api } = ui;
  const access = JSON.stringify([data.account?.instanceId, data.account?.deviceId, data.scopeVersion, data.directoryRevision]);
  const route = requested.directory && requested.directoryScope !== access
    ? { ...requested, directory: undefined, directoryScope: undefined } : requested;
  const project = route.kind === 'project' ? home.projects.find((p) => p.id === route.id) : undefined;
  const sameProject = project && ui.project?.id === project.id;
  const member = home.members.find((m) => m.id === (project?.coordinatorId ?? route.id));
  const current = sameProject ? ui.current : member;
  const bot = route.kind === 'session' ? undefined : sameProject ? ui.bot : member;
  const cached = data.desk && data.desk.botId === bot?.id ? data.desk : undefined;
  const remote = useRead(
    'desk:' + bot?.id,
    () => api.call('desk', { botId: bot!.id }),
    true,
    visible && !!bot && bot.id !== ui.bot?.id,
  );
  const board = useRead(
    'board:' + project?.id + ':' + current?.id,
    () => client.loadBoard(current!),
    true,
    visible && !!project && !sameProject && !!current && (route.tab === 'board' || route.tab === 'members'),
  );
  const desk = cached ?? (bot?.id === ui.bot?.id ? undefined : remote.value);
  const scoped = useMemo(() =>
    desk && route.kind === 'bot'
      ? {
          ...desk,
          current: desk.current.filter((t) => t.related),
          history: desk.history.filter((t) => t.related),
          members: desk.members.filter(
            (m) => m.id === bot!.id || (m.role === 'worker' && (m.managerId ?? m.creatorId) === bot!.id),
          ),
        }
      : desk, [desk, route.kind, bot?.id]);
  const key = route.kind + ':' + route.id;
  // Keep bounded, device-local display rows. Discard every entry together on
  // reconnect, member removal or authorization change, including late reads.
  type Snapshot = NonNullable<typeof ui.panelPreview> & { board?: Board };
  const recent = useMemo(() => new Map<string, Snapshot>(),
    [data.scopeVersion, data.account?.deviceId, data.account?.instanceId]);
  const liveBoard = project ? (sameProject ? data.board : board.value) : undefined;
  const eligible = !controls.phone && !!bot && current?.departure !== 'left' && bot.departure !== 'left';
  useLayoutEffect(() => {
    if (!eligible || !scoped) return;
    const previous = recent.get(key);
    recent.delete(key);
    recent.set(key, {
      current: scoped.current, history: scoped.history,
      board: liveBoard?.rules ? { ...liveBoard, subscription: undefined } : previous?.board,
      memberIds: new Set(project ? [] : scoped.members.map(m => m.id)),
      projects: scoped.directory.projects.filter(p => p.mode !== 'none').map(({ id, name }) => ({ id, name })),
      routineCount: scoped.routines?.filter(r => r.status === 'active' || r.status === 'paused').length ?? 0,
    });
    if (recent.size > 12) recent.delete(recent.keys().next().value!);
  }, [eligible, recent, key, scoped, liveBoard, project]);
  const projectId = project?.id ?? (member?.scope.kind === 'project' ? member.scope.id : undefined);
  const scope = projectId ? 'project:' + projectId : key;
  const history = usePanelHistory(controls.phone ? '' : access + scope, route, setRoute);
  if (!current) return null;
  const session = home.sessions.find((s) => s.id === current.sessionId);
  // Only share project rows inside this inspector. The chat and every action
  // still use the selected member and the freshly authorized desk.
  const shared = sameProject && data.projectActivity?.projectId === project.id ? data.projectActivity : undefined;
  const saved = eligible ? recent.get(key) : undefined;
  const panelPreview = scoped || shared ? undefined : saved;
  const activeBoard = liveBoard ?? shared?.board ?? saved?.board;
  const rows = scoped ?? shared ?? panelPreview;
  const base = { kind: route.kind, id: route.id, teamView: route.teamView, boardView: route.boardView, full: true };
  const changeTab = (tab: PanelRoute['tab']) => {
    if (project && tab === 'members' && route.tab !== tab) setRoute({ ...base, tab, teamView: undefined });
    else setRoute(tab === 'web' ? { ...route, tab } : { ...base, tab });
  };
  const error = route.tab === 'board' ? board : remote;
  return (
    <Context
      value={{
        ...ui,
        directory: visible && route.tab === 'overview' ? ui.directory : undefined,
        project,
        current,
        bot,
        session,
        open,
        panel: route.tab,
        linkedFile: route.linkedFile,
        show: changeTab,
        panelPreview,
        data: { ...data, desk: scoped, board: activeBoard, projectActivity: shared },
        tasks: shared?.tasks ?? [...(rows?.current ?? []), ...(rows?.history ?? [])],
      }}
    >
      <Inspector
        key={key}
        {...controls}
        history={history}
        route={route}
        visit={page => setRoute({ ...base, ...page, directoryScope: page.directory ? access : undefined })}
        offsets={offsets.current}
        full={route.full}
        setFull={(full) => setRoute({ ...route, full, tab: full ? route.tab : 'work' })}
        fallback={
          error.error && !cached && !sameProject ? <Loading error={error.error} retry={error.retry} /> : null
        }
      />
      {children}
    </Context>
  );
}
