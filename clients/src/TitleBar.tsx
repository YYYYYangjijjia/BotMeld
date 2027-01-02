import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { PanelLeft, Pin, Search } from 'lucide-react';
import { localMinute, useLocalMinute } from './localMinute.ts';
import { useUI, inboxScope, openTask } from './context.ts';
import { tr } from './locale.ts';
import { assistant } from './quick.ts';
import { Avatar, Icon, Logo } from './shared.tsx';
import { TitlePet } from './TitlePet.tsx';

function WindowPin() {
  const {
    api: { platform },
    say,
  } = useUI();
  const [pinned, setPinned] = useState<boolean>();
  const [changing, setChanging] = useState(false);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 1500);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    let initial = true;
    const off = platform.onWindowPin?.((value) => {
      initial = false;
      setPinned(value);
    });
    void platform.windowPin!('read').then((reply) => {
      if (initial && reply.ok) setPinned(reply.data);
    });
    return () => {
      initial = false;
      off?.();
    };
  }, [platform]);
  return (<>
    <Icon
      className="window-pin"
      label={pinned ? tr('取消 BotMeld 窗口置顶') : tr('将 BotMeld 窗口置顶')}
      aria-pressed={!!pinned}
      aria-busy={changing}
      disabled={changing}
      icon={Pin}
      size={14}
      onClick={async () => {
        setChanging(true);
        setFeedback('');
        try {
          const target = !pinned;
          const reply = await platform.windowPin!(target);
          if (reply.ok) setPinned(reply.data);
          if (!reply.ok || reply.data !== target) {
            say(tr('无法更改窗口置顶状态。'));
            return;
          }
          setFeedback(reply.data ? tr('窗口已置顶') : tr('已取消窗口置顶'));
        } catch {
          say(tr('无法更改窗口置顶状态。'));
        } finally {
          setChanging(false);
        }
      }}
    />
    {feedback && <span className="pin-feedback" role="status">{feedback}</span>}
  </>);
}

const preference = 'botmeld.captionView';

function useActivity() {
  const ui = useUI();
  const { current, online, home, project, members, data, session, go, open, say, memberActivity } = ui;
  const [choice, choose] = useState(() => localStorage.getItem(preference));

  const count = home.counts.total + (data.account?.manage ? (home.protectedServices?.pending ?? 0) : 0);
  const tasks = data.desk?.current ?? data.projectActivity?.current;
  const active = online
    ? members.filter(m => m.role === 'worker' && m.departure !== 'left' && memberActivity(m).order === 1)
    : [];
  const busy = online && (!!session?.active || !!active.length);
  // Follow live work by default. Only persistent views survive an app restart,
  // never a Worker ID. Selecting another item previews it without changing chat.
  const items = [
    ...(count ? ['pending'] : []),
    ...active.map(m => m.sessionId),
    'overview', 'clock',
  ];
  const index = choice ? items.indexOf(choice) : -1;
  const selected = index >= 0 ? index : 0;
  const key = items[selected];
  const now = useLocalMinute(online && key === 'clock');
  function next() {
    const view = items[(selected + 1) % items.length];
    choose(view);
    try {
      if (view === 'overview' || view === 'clock') localStorage.setItem(preference, view);
      else localStorage.removeItem(preference);
    } catch {
      say(tr('无法保存顶栏偏好，本次更改仅在当前窗口生效。'));
    }
  }
  if (!online) return { kind: 'offline', title: tr('连接中'), busy } as const;
  const pending = count ? tr('{0} 项待你确认', count) : '';
  const alert = key !== 'pending' && !!pending;
  const common = { busy, next, alert, activate: undefined };
  function hint(summary: string, action?: string) {
    const switchHint = [
      tr('切换顶栏信息'), active.length && tr('运行中的 Worker · {0}', active.length), alert && pending,
    ].filter(Boolean).join(' · ');
    return [summary, switchHint, action && tr('Ctrl + 单击 · {0}', action)].filter(Boolean).join('\n');
  }
  if (key === 'pending') return {
    ...common, kind: 'pending', title: pending, hint: hint(pending, tr('打开收件箱')),
    activate: () => open({ kind: 'inbox' }),
  } as const;
  if (key === 'clock') {
    const title = localMinute(now);
    return { ...common, kind: 'clock', title, hint: hint(title) } as const;
  }
  const worker = active.find(m => m.sessionId === key);
  if (worker) {
    const task = tasks?.find(t => t.taskId === worker.taskId && t.workerId === worker.id);
    const owner = members.find(m => m.id === (worker.managerId ?? worker.creatorId ?? task?.ownerId));
    const job = task?.backgroundJob;
    const ratio = job?.completed != null && job.total ? job.completed + '/' + job.total : undefined;
    const state = worker.waitingForJob ? tr('后台运行') : tr('运行中');
    const title = task?.title || worker.name;
    const detail = current?.id === worker.id && task;
    const summary = [
      [inboxScope(home, worker.sessionId), owner?.name, state].filter(Boolean).join(' · '),
      worker.name, title !== worker.name ? title : undefined,
      ratio, task?.progress,
    ].filter(Boolean).join(' · ');
    return {
      ...common, kind: 'worker', title, worker, owner: owner?.name,
      hint: hint(summary, detail ? tr('查看任务') : tr('打开工作会话')),
      sub: ratio ?? (worker.waitingForJob ? tr('后台') : tr('运行中')),
      activate: () => detail ? openTask(ui, detail) : go(worker.sessionId),
    } as const;
  }
  const bots = members.filter(
    (m) =>
      assistant(m) &&
      (project ? m.scope.kind === 'project' && m.scope.id === project.id : m.scope.kind === 'private'),
  );
  const title = (project?.name ?? tr('全局助手')) + ' · ' + bots.length + tr(' 位助手');
  return { ...common, kind: 'idle', title, hint: hint(title) } as const;
}

export function TitleBar({ collapsed, toggleLeft }: { collapsed: boolean; toggleLeft(): void }) {
  const { open, current, titlePet } = useUI();
  const activity = useActivity();
  const island = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const search = <Icon label={tr('搜索对话')} title={tr('搜索对话 (Ctrl+K)')} icon={Search}
    onClick={() => open({ kind: 'search' })} />;
  return (
    <div
      ref={bar}
      className="title-bar"
      style={{ '--aura': current?.pet.color } as CSSProperties}
    >
      <div className="bar-drag" aria-hidden="true" />
      <div className="bar-axis">
        <div className="bar-center">
          <div ref={island} className="bar-island" data-kind={activity.kind}>
            {activity.kind === 'offline' ? (
              <span role="status"><i /><span>{activity.title}</span></span>
            ) : (
              <button
                type="button"
                className="bar-main"
                aria-label={tr('切换顶栏信息')}
                aria-description={activity.hint}
                data-alert={activity.alert || undefined}
                onClick={e => e.ctrlKey && activity.activate ? activity.activate() : activity.next()}
              >
                {activity.kind === 'worker' ? (
                  <>
                    <Avatar size={16} member={activity.worker} mood="working" />
                    {activity.owner && <strong className="clip">{activity.owner}</strong>}
                    <span className="clip">{activity.title}</span>
                    <small>{activity.sub}</small>
                  </>
                ) : (
                  <>
                    <i />
                    <span className="clip">{activity.title}</span>
                  </>
                )}
              </button>
            )}
          </div>
          <div className="bar-fiber" data-busy={activity.busy || undefined} />
        </div>
      </div>
      <WindowPin />
      {titlePet?.enabled && <TitlePet bar={bar} island={island} />}
      <div className="bar-corner">
        <div className="corner-open nav-head" inert={collapsed} aria-hidden={collapsed}>
          <Logo />
          {search}
        </div>
        <button type="button" className="icon fold-nav" aria-label={tr('切换导航')}
          aria-expanded={!collapsed} onClick={toggleLeft}>
          <PanelLeft size={17} aria-hidden>
            <path className="fold-fill" d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4Z"
              fill="currentColor" stroke="none" />
          </PanelLeft>
        </button>
        <div className={'corner-compact' + (collapsed ? ' bar-relay' : '')} inert={!collapsed} aria-hidden={!collapsed}>
          <Logo markSize={19} wordHeight={13.5} />
          {search}
        </div>
      </div>
    </div>
  );
}
