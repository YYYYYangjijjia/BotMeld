import { useRef, type ReactNode } from 'react';
import { Context, type PanelRoute, type Sheet, useRead, useUI } from './context.ts';
import { Inspector } from './Inspector.tsx';
import { Loading } from './shared.tsx';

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
export function PanelScope({ route, setRoute, visible, open, children, ...controls }: Props) {
  const ui = useUI();
  const offsets = useRef(new Map<string, number>());
  const { home, data, client, api } = ui;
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
  if (!current) return null;
  const desk = cached ?? (bot?.id === ui.bot?.id ? undefined : remote.value);
  const scoped =
    desk && route.kind === 'bot'
      ? {
          ...desk,
          current: desk.current.filter((t) => t.related),
          history: desk.history.filter((t) => t.related),
          members: desk.members.filter(
            (m) => m.id === bot!.id || (m.role === 'worker' && (m.managerId ?? m.creatorId) === bot!.id),
          ),
        }
      : desk;
  const session = home.sessions.find((s) => s.id === current.sessionId);
  // Only share project rows inside this inspector. The chat and every action
  // still use the selected member and the freshly authorized desk.
  const shared = sameProject && data.projectActivity?.projectId === project.id ? data.projectActivity : undefined;
  const activeBoard = sameProject ? data.board ?? shared?.board : board.value;
  const changeTab = (tab: PanelRoute['tab']) => setRoute({ ...route, tab, full: true, linkedFile: undefined });
  const error = route.tab === 'board' ? board : remote;
  return (
    <Context
      value={{
        ...ui,
        project,
        current,
        bot,
        session,
        open,
        panel: route.tab,
        linkedFile: route.linkedFile,
        show: changeTab,
        data: { ...data, desk: scoped, board: activeBoard, projectActivity: shared },
        tasks: shared?.tasks ?? [...(scoped?.current ?? []), ...(scoped?.history ?? [])],
      }}
    >
      <Inspector
        key={route.kind + ':' + route.id}
        {...controls}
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
