import { useRef, useState, type ReactNode } from 'react';
import { AlarmClock, ChevronDown, ChevronRight, Repeat2 } from 'lucide-react';
import type { Desk, Member } from './api.ts';
import { botSchedules, delegatedWorkers, issueText, memberName, requestOrigin, taskStatusLabel, teamBots, useRead, useUI, type PanelRoute } from './context.ts';
import { tr } from './locale.ts';
import { Avatar, Time } from './shared.tsx';
import './phoneBotRail.css';

type Props = {
  bot: Member;
  state?: 'moving' | 'open';
  close: () => void;
  view: (route: PanelRoute) => void;
};

function groupWorkers(bot: Member, members: Member[], desk?: Desk) {
  const tasks = new Map([...(desk?.current ?? []), ...(desk?.history ?? [])].map((t) => [t.taskId, t]));
  const lastActive = new Map<string, number>();
  for (const t of tasks.values()) {
    if (t.workerId && !t.stale)
      lastActive.set(t.workerId, Math.max(lastActive.get(t.workerId) ?? 0, t.updatedAt));
  }
  return members
    .flatMap((m) => {
      if (m.role !== 'worker' || m.archived || (m.managerId ?? m.creatorId) !== bot.id) return [];
      const order =
        m.needsHuman || m.taskStatus === 'needs_check'
          ? 0
          : m.busy || m.waitingForJob || m.taskStatus === 'running'
            ? 1
            : 2;
      if (order === 2 && (m.temporary || m.routineId) && !m.pinned) return [];
      const task = m.taskId ? tasks.get(m.taskId) : undefined;
      const at = Math.max(lastActive.get(m.id) ?? 0, m.recent?.at ?? 0);
      const status =
        order === 0
          ? tr('待检查')
          : order === 1
            ? m.waitingForJob
              ? tr('后台执行')
              : tr('运行中')
            : m.taskStatus === 'paused'
              ? tr('已暂停')
              : tr('空闲');
      return [{ m, order, status, at, task }];
    })
    .sort((a, b) => a.order - b.order || b.at - a.at);
}

function ago(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  return minutes < 1
    ? tr('刚刚')
    : minutes < 60
      ? tr('{0} 分钟前', minutes)
      : minutes < 1440
        ? tr('{0} 小时前', Math.floor(minutes / 60))
        : tr('{0} 天前', Math.floor(minutes / 1440));
}

function Group<T>({
  title,
  rows,
  limit,
  render,
  empty,
}: {
  title: string;
  rows: T[];
  limit: number;
  render: (row: T) => ReactNode;
  empty: ReactNode;
}) {
  const [expanded, set] = useState(false);
  const section = useRef<HTMLElement>(null);
  const more = rows.length > limit;
  const label = expanded ? tr('收起') : tr('展开全部');
  function toggle() {
    const group = section.current!,
      scroller = group.parentElement!;
    const top = group.offsetTop;
    if (expanded && scroller.scrollTop > top)
      scroller.scrollTo({
        top,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    set(!expanded);
  }
  return (
    <section ref={section}>
      <header>
        {title} · {rows.length}
        {more && (
          <button aria-expanded={expanded} onClick={toggle}>
            {label}
            <ChevronDown size={12} />
          </button>
        )}
      </header>
      {rows.length ? rows.slice(0, expanded ? undefined : limit).map(render) : empty}
      {more && (
        <button
          className="rail-more"
          aria-expanded={expanded}
          aria-label={title + ' · ' + label}
          onClick={toggle}
        >
          <ChevronDown size={16} />
        </button>
      )}
    </section>
  );
}

function Orbits() {
  return (
    <svg className="rail-orbits" viewBox="0 0 44 34" aria-hidden>
      <g stroke="currentColor" strokeWidth=".8" fill="none">
        <ellipse cx="22" cy="17" rx="20" ry="10" transform="rotate(-23 22 17)" />
        <ellipse cx="22" cy="17" rx="15" ry="6.5" transform="rotate(24 22 17)" />
      </g>
      <circle cx="22" cy="17" r="6.5" opacity=".25" />
      <circle cx="22" cy="17" r="3.2" />
      <circle cx="36" cy="6" r="2.5" />
      <circle cx="5" cy="24" r="2.1" />
      <circle cx="31" cy="25" r="2.4" />
    </svg>
  );
}

function Contents({ bot, state, view }: Omit<Props, 'close'>) {
  const { home, data, api, project, go, open, pending } = useUI();
  const questions = pending.filter(i => i.path.includes(bot.sessionId));
  const cached = data.desk?.botId === bot.id ? data.desk : undefined;
  const fresh = useRead(
    'rail:' + bot.id,
    () => api.call('desk', { botId: bot.id }),
    false,
    state === 'open',
  ).value;
  const desk = fresh && (!cached || fresh.cursor > cached.cursor) ? fresh : cached;
  const workers = groupWorkers(bot, home.members, desk);
  const delegated = delegatedWorkers(bot, home.members, desk);
  const active = workers.filter((w) => w.order < 2).length;
  const timers = botSchedules(bot, home, desk);
  const schedule = () => open(project ? { kind: 'remind' } : { kind: 'routines', member: bot });
  const scope = project
    ? ({ kind: 'project', id: project.id } as const)
    : ({ kind: 'bot', id: bot.id } as const);
  const count = project ? teamBots(home, project).length : workers.length + 1;
  return (
    <>
      <div className="rail-title">
        <Avatar member={bot} size={26} />
        <div className="clip">
          <strong className="clip">{bot.name}</strong>
          <span className="rail-state" data-order={active ? 1 : 2}>
            {active
              ? tr('{0} 个活跃', active)
              : workers.length
                ? tr('{0} 个空闲', workers.length)
                : tr('暂无 Worker')}
          </span>
        </div>
      </div>
      <div className="rail-scroll">
        {!!questions.length && <Group
          title={tr('待处理')}
          rows={questions}
          limit={3}
          empty={null}
          render={issue => {
            const source = requestOrigin(home,issue);
            return (
              <button key={issue.requestId} className="rail-card" data-order="0"
                aria-haspopup="dialog" onClick={() => open({kind:'issue',issue})}>
                <span>
                  <strong>{source.label}</strong>
                  <span className="rail-state">{issue.request.kind === 'approval' ? tr('待审批') : tr('待回复')}</span>
                </span>
                <span className="rail-chain" dir="ltr">{source.chain}</span>
                <span className="clip">{issueText(issue)}</span>
              </button>
            );
          }}
        />}
        <Group
          title="Worker"
          rows={workers}
          limit={3}
          empty={<div className="rail-empty">{tr('暂无运行中或常驻 Worker')}</div>}
          render={({ m, order, at, status, task }) => {
            const job = task?.backgroundJob;
            return (
              <button key={m.id} className="rail-card" data-order={order} onClick={() => go(m.sessionId)}>
                <span>
                  <Avatar member={m} size={21} />
                  <strong className="clip">{m.name}</strong>
                  <span className="rail-state">{status}</span>
                </span>
                <span>
                  <span className="clip">{task?.title || m.title || m.recent?.text || status}</span>
                  {!!at && <small>{ago(at)}</small>}
                </span>
                {job?.completed != null && !!job.total && (
                  <span>
                    <span className="rail-meter">
                      <i style={{ width: Math.min(100, (job.completed / job.total) * 100) + '%' }} />
                    </span>
                    <small>
                      {job.completed}/{job.total}
                    </small>
                  </span>
                )}
              </button>
            );
          }}
        />
        <Group
          title={tr('委派协作')}
          rows={delegated}
          limit={3}
          empty={<div className="rail-empty">{tr('暂无委派协作')}</div>}
          render={task => (
            <button key={task.taskId} className="rail-card"
              onClick={() => open({kind:'task', botId:bot.id, taskId:task.taskId})}>
              <span>
                <strong className="clip">{task.executor!.name}</strong>
                <span className="rail-state">{taskStatusLabel(task)}</span>
              </span>
              <span className="clip">{tr('负责人 · {0}', memberName(home, task.ownerId))}</span>
              <span className="clip">{task.title}</span>
            </button>
          )}
        />
        <Group
          title={tr('定时任务')}
          rows={timers}
          limit={2}
          empty={
            <button className="rail-empty" onClick={schedule}>
              {tr('暂无定时任务 · 点击查看')}
            </button>
          }
          render={(r) => (
            <button
              key={r.id}
              className="rail-card rail-timer"
              data-muted={r.paused || !r.at || undefined}
              onClick={schedule}
            >
              <span>
                {r.repeat ? <Repeat2 size={14} /> : <AlarmClock size={14} />}
                <strong>
                  {r.paused ? tr('已暂停') : r.at ? <Time at={r.at} /> : tr('暂无下次执行时间')}
                </strong>
                <small>{r.repeat ? tr('例行') : tr('提醒')}</small>
              </span>
              <span className="clip">{r.title}</span>
            </button>
          )}
        />
      </div>
      <div className="rail-foot">
        <button
          className="rail-stars"
          onClick={() => view({ ...scope, tab: 'members', teamView: 'live', full: true })}
        >
          <Orbits />
          <span className="clip">
            <strong>{project ? tr('项目协作星图') : tr('工作组星图')}</strong>
            <small>
              <span className="clip">{project?.name ?? bot.name}</span> · {count}
              {tr(' 成员')}
            </small>
          </span>
          <ChevronRight size={14} />
        </button>
        <button onClick={() => view({ kind: 'bot', id: bot.id, tab: 'work', full: true })}>
          {tr('全部工作与文件')}
          <ChevronRight size={14} />
        </button>
      </div>
    </>
  );
}

export function PhoneBotRail(props: Props) {
  const hidden = props.state !== 'open';
  return (
    <>
      <button
        className="bot-dim"
        inert={hidden}
        aria-hidden={hidden}
        aria-label={tr('收起菜单')}
        onClick={props.close}
      />
      <div
        className="bot-rail"
        role="region"
        aria-label={tr('查看 ') + props.bot.name + tr(' 的工作')}
        inert={hidden}
        aria-hidden={hidden}
      >
        {props.state && <Contents {...props} />}
      </div>
    </>
  );
}
