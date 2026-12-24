import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronRight, PanelLeft, Pin, PinOff, Search } from 'lucide-react';
import { useUI } from './context.ts';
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
  return (
    <Icon
      className="window-pin"
      label={pinned ? tr('取消置顶') : tr('窗口置顶')}
      aria-pressed={!!pinned}
      disabled={pinned === undefined}
      icon={pinned ? PinOff : Pin}
      size={14}
      onClick={async () => {
        const reply = await platform.windowPin!('toggle');
        if (reply.ok) setPinned(reply.data);
        else say(tr('无法更改窗口置顶状态。'));
      }}
    />
  );
}

function useActivity() {
  const { current, online, home, project, members, data, session } = useUI();
  const count = home.counts.total + (data.account?.manage ? (home.protectedServices?.pending ?? 0) : 0);
  const tasks = data.desk?.current ?? data.projectActivity?.current;
  const active = online
    ? members.filter((m) => {
        if (m.role !== 'worker' || m.archived || m.departure === 'left') return false;
        if (!m.taskStatus)
          return home.sessions.some((s) => s.id === m.sessionId && s.active?.phase === 'running');
        if (m.waitingForJob) {
          const job = tasks?.find((t) => t.taskId === m.taskId && t.workerId === m.id)?.backgroundJob;
          return job?.status === 'running' && !job.wakeAt && !job.stopRequestedAt;
        }
        return m.taskStatus === 'running';
      })
    : [];
  const busy = online && (!!session?.active || !!active.length);
  if (!online) return { kind: 'offline', title: tr('连接中'), busy } as const;
  if (count) return { kind: 'pending', title: tr('{0} 项待你确认', count), busy } as const;
  if (active.length) {
    // Show the next destination, so one click always opens the pictured Worker.
    const worker = active[(active.indexOf(current!) + 1) % active.length]!;
    const task = tasks?.find((t) => t.taskId === worker.taskId && t.workerId === worker.id);
    const owner = members.find((m) => m.id === (worker.managerId ?? worker.creatorId));
    const job = task?.backgroundJob;
    const progress = job?.completed != null && job.total ? job.completed + '/' + job.total : task?.progress;
    const state = worker.waitingForJob ? tr('后台运行') : tr('运行中');
    const title = [owner?.name, task?.title || worker.name].filter(Boolean).join(' · ');
    const hint = [tr('前往 {0} 的工作会话', worker.name), title, state, progress].filter(Boolean).join(' · ');
    return { kind: 'worker', title, worker, hint, state, progress, busy } as const;
  }
  const bots = members.filter(
    (m) =>
      assistant(m) &&
      (project ? m.scope.kind === 'project' && m.scope.id === project.id : m.scope.kind === 'private'),
  );
  const title = (project?.name ?? tr('全局助手')) + ' · ' + bots.length + tr(' 位助手');
  return { kind: 'idle', title, busy } as const;
}

export function TitleBar({ collapsed, tight, toggleLeft }: { collapsed: boolean; tight: boolean; toggleLeft(): void }) {
  const { open, go, current, titlePet } = useUI();
  const activity = useActivity();
  const island = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={bar}
      className="title-bar"
      data-collapsed={collapsed || undefined}
      data-tight={collapsed && tight || undefined}
      style={{ '--aura': current?.pet.color } as CSSProperties}
    >
      <div className="bar-axis">
        {collapsed && (
          <div className="bar-relay">
            <Icon label={tr('切换导航')} icon={PanelLeft} size={15} onClick={toggleLeft} />
            <Logo markSize={19} wordHeight={13.5} />
            <Icon
              label={tr('搜索对话')}
              title={tr('搜索对话 (Ctrl+K)')}
              icon={Search}
              size={15}
              onClick={() => open({ kind: 'search' })}
            />
          </div>
        )}
        <div className="bar-center">
          <div ref={island} className="bar-island" data-kind={activity.kind}>
            {activity.kind === 'worker' ? (
              <button
                type="button"
                data-hint={activity.hint}
                aria-label={activity.hint}
                onClick={() => go(activity.worker.sessionId)}
              >
                <Avatar size={16} member={activity.worker} mood="working" />
                <span className="clip">{activity.title}</span>
                <small>{activity.state}</small>
                {activity.progress && <small className="clip">{activity.progress}</small>}
              </button>
            ) : activity.kind === 'pending' ? (
              <button
                type="button"
                onClick={() => open({ kind: 'inbox' })}
                data-hint={activity.title}
                aria-label={activity.title}
              >
                <i />
                <span className="clip">{activity.title}</span>
                <ChevronRight size={12} />
              </button>
            ) : (
              <span
                role="status"
                data-hint={activity.title}
                aria-label={activity.kind === 'idle' ? tr('已连接') + ' · ' + activity.title : activity.title}
              >
                <i />
                <span className="clip">{activity.title}</span>
              </span>
            )}
          </div>
          <div className="bar-fiber" data-busy={activity.busy || undefined} />
        </div>
      </div>
      <WindowPin />
      {titlePet?.enabled && <TitlePet bar={bar} island={island} />}
    </div>
  );
}
