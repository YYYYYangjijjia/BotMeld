import { MatterIcon } from './MatterIcon.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlarmClock, BookOpen, ChevronDown, ChevronRight, FolderOpen, Repeat2, RotateCcw, Settings2 } from 'lucide-react';
import type { Desk, Member } from './api.ts';
import { hasMatters, hasWorkerNotes, openTask, status, taskStatusLabel, useAction, workerPriority, delegatedStatus, delegatedWorkers, issueText, memberName, requestOrigin, scheduleDetail, teamBots, useRead, useUI, type PanelRoute } from './context.ts';
import { tr } from './locale.ts';
import { Avatar, Empty, Loading, Row, Time } from './shared.tsx';
import { useSchedules } from './ScheduleList.tsx';
import './phoneBotRail.css';

type Props = {
  bot: Member;
  state?: 'moving' | 'open';
  close: (closed?:()=>void) => void;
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
      const task = m.taskId ? tasks.get(m.taskId) : undefined;
      const order = workerPriority(m,task);
      if (order === 2 && (m.temporary || m.routineId) && !m.pinned) return [];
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

export function WorkerList({member, delegated}: {member: Member; delegated: boolean}) {
  const {home, api, go, open} = useUI();
  const {value: desk, error, retry} = useRead('workers:' + member.id,
    () => api.call('desk', {botId:member.id}), true);
  if (!desk) return <Loading error={error} retry={retry}/>;
  if (delegated) {
    const rows = delegatedWorkers(member, home.members, desk);
    return rows.length ? <section>{rows.map(task =>
      <Row key={task.taskId} titleText={task.executor!.name + ' · ' + delegatedStatus(task,home.members.find(m=>m.id===task.executor!.id))}
        detail={tr('负责人 · {0}',memberName(home,task.ownerId)) + ' · ' + task.title}
        onClick={() => open({kind:'task', botId:member.id, taskId:task.taskId})}/>
    )}</section> : <Empty>{tr('暂无委派协作')}</Empty>;
  }
  const workers = groupWorkers(member,home.members,desk);
  return workers.length ? <section>{workers.map(({m, status, task}) =>
    <Row key={m.id} lead={<Avatar member={m}/>} titleText={m.name + ' · ' + status}
      detail={task?.title || m.title || m.recent?.text} onClick={() => go(m.sessionId)}/>
  )}</section> : <Empty>{tr('暂无运行中或常驻 Worker')}</Empty>;
}

const previewCount = 3;
const expandedCount = 10;
// Budget only the three previews, never collapse pending decisions. Reserve
// the expand affordance only for lists with more rows than their preview.
function previewLayout(height: number, counts: number[], minimum=43) {
  const limits = counts.map(() => previewCount);
  function budget() {
    const rows = counts.reduce((n,count,i) => n+Math.max(1,Math.min(count,limits[i])),0);
    // Compact headings, row gaps and bottom controls match phoneBotRail.css.
    const fixed = counts.length*28 + counts.filter((count,i)=>count>limits[i]).length*25;
    return Math.floor((height-fixed)/rows)-3;
  }
  let size = budget();
  for (let n=previewCount; size<minimum && n>1; n--) {
    for (let i=limits.length-1;i>=0 && size<minimum;i--) {
      if (counts[i]<n) continue;
      limits[i]--;
      size=budget();
    }
  }
  return {limits, size: Math.max(minimum,size)};
}
function Group<T>({
  title,
  rows,
  viewAll,
  limit = previewCount,
  total = rows.length,
  topics,
  render,
  empty,
}: {
  title: string;
  rows: T[];
  viewAll?: () => void;
  limit?: number;
  total?: number;
  topics?: boolean;
  render: (row: T) => ReactNode;
  empty: ReactNode;
}) {
  const [expanded, set] = useState(false);
  const section = useRef<HTMLElement>(null);
  const more = rows.length > limit;
  const label = expanded ? tr('收起') : !viewAll ? tr('展开全部')
    : total > expandedCount ? tr('展开至 {0} 条', expandedCount)
    : tr('展开其余 {0} 条', total - limit);
  function toggle() {
    const group = section.current!,
      scroller = group.parentElement!;
    const top = group.offsetTop;
    // Keep the sticky heading under the finger. Shrinking the section
    // mid-scroll otherwise cancels WebKit's smooth scroll at the new end.
    if (expanded && scroller.scrollTop > top) scroller.scrollTop = top;
    set(!expanded);
  }
  return (
    <section ref={section} className={topics ? 'rail-topics' : undefined} data-preview={viewAll && !(expanded && more) || undefined}>
      <header>
        {viewAll && more ? (
          <button className="rail-toggle-group" disabled={!expanded} aria-expanded={expanded} aria-label={title+' · '+label} onClick={toggle}>
            <span>{title} · {total}</span>
            <svg width="24" height="9" viewBox="0 0 24 9" fill="none" aria-hidden>
              <path d="M2 2 L12 7 L22 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        ) : <span>{title} · {total}</span>}
        {viewAll ? (
          <button className="rail-all" aria-haspopup="dialog" aria-label={tr('查看全部') + ' · ' + title} onClick={viewAll}>
            {tr('查看全部')}<ChevronRight size={13}/>
          </button>
        ) : more && (
          <button aria-expanded={expanded} onClick={toggle}>
            {label}
            <ChevronDown size={12} />
          </button>
        )}
      </header>
      {rows.length ? rows.slice(0, expanded ? (viewAll ? expandedCount : undefined) : limit).map(render) : empty}
      {more && (
        <button
          className={viewAll ? 'rail-more' : 'rail-more compact'}
          aria-expanded={expanded}
          aria-label={title + ' · ' + label}
          onClick={toggle}
        >
          {viewAll && !expanded && label}<ChevronDown size={16} />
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

function Pending({ member }: { member: Member }) {
  const { home, pending, open } = useUI();
  const rows = pending.filter(i => i.path.includes(member.sessionId));
  if (!rows.length) return null;
  return <Group title={tr('待处理')} rows={rows} empty={null} render={issue => {
    const source = requestOrigin(home, issue);
    return (
      <button key={issue.requestId} className="rail-card" data-order="0"
        aria-haspopup="dialog" onClick={() => open({kind:'issue', issue})}>
        <span>
          <strong>{source.label}</strong>
          <span className="rail-state">{issue.request.kind === 'approval' ? tr('待审批') : tr('待回复')}</span>
        </span>
        <span className="rail-chain" dir="ltr">{source.chain}</span>
        <span className="clip">{issueText(issue)}</span>
      </button>
    );
  }}/>;
}

function MatterPreview({member,close}:{member:Member;close:Props['close']}) {
  const {home,data,filterMatter,matterId,open}=useUI();
  const all=()=>open({kind:'matterList',member});
  if (!hasMatters(home,member)) return null;
  const preview=data.timeline?.matterPreview;
  if (member.matterTracking===false || !preview?.total) return <button className="rail-topic-heading"
    aria-haspopup="dialog" aria-label={tr('查看全部')+' · '+tr('跟进事项')} onClick={all}>
    {tr('跟进事项')}<span>{member.matterTracking===false ? tr('未开启跟进') : tr('查看全部')}</span><ChevronRight size={13}/>
  </button>;
  return <Group topics title={tr('跟进事项')} rows={preview.items} total={preview.total}
    viewAll={all} empty={null} render={item=>
      <button key={item.id} className="rail-topic" aria-pressed={matterId===item.id}
        onClick={()=>close(()=>filterMatter(member,item.id))}>
        <MatterIcon size={15} strokeWidth={1.9} aria-hidden/><strong className="clip">{item.title}</strong><ChevronRight size={14}/>
      </button>}/>;
}

// Keep the same gesture surface and compositor layers. A Worker never asks
// for a Bot desk of its own, or inherits the manager’s delegation controls.
function WorkerContents({ bot: worker, state, close }: Props) {
  const ui = useUI();
  const { home, api, open, session, go, show, tasks, online } = ui;
  const { busy, run } = useAction();
  const manager = home.members.find(m => m.id === (worker.managerId ?? worker.creatorId));
  const related = tasks.filter(t => (t.executor?.id ?? t.workerId) === worker.id)
    .sort((a, b) => Number(b.taskId === worker.taskId) - Number(a.taskId === worker.taskId) || b.updatedAt - a.updatedAt);
  const files = useRead('rail-files:' + worker.id, () => api.call('workspaceFiles', {memberId: worker.id}),
    'workspace', state === 'open');
  return (
    <>
      <div className="rail-title">
        <Avatar member={worker} size={26}/>
        <div className="clip">
          <strong className="clip">{worker.name}</strong>
          <span className="rail-state" data-order={workerPriority(worker)}>{status(worker, session)}</span>
        </div>
        <button className="rail-workspace" aria-label={tr('成员设置')}
          onClick={() => open({kind:'profile', member:worker})}><Settings2 size={17}/></button>
      </div>
      <div className="rail-scroll">
        <Pending member={worker}/>
        <MatterPreview member={worker} close={close}/>
        <section>
          <header><span>{tr('工作区')}</span></header>
          <button className="rail-card rail-link" onClick={() => show('workspace')}>
            <span><FolderOpen size={16}/><strong>{tr('工作资料')}</strong><ChevronRight size={14}/></span>
            {files.value?.items.slice(0,3).map((f, i) =>
              <span key={i}><span className="clip">{f.name}</span><small>{ago(f.at)}</small></span>)}
          </button>
          {hasWorkerNotes(home, worker) && (
            <button className="rail-card rail-link" aria-haspopup="dialog"
              onClick={() => open({kind:'residentNotes', botId:worker.id})}>
              <span><BookOpen size={16}/><strong>{tr('成员记忆')}</strong><ChevronRight size={14}/></span>
            </button>
          )}
        </section>
        <Group title={tr('相关任务')} rows={related}
          empty={<div className="rail-empty">{tr('暂无相关任务')}</div>}
          render={task => (
            <button key={task.taskId} className="rail-card" aria-haspopup="dialog"
              onClick={() => openTask(ui, task)}>
              <span><strong className="clip">T-{task.number} · {task.title}</strong></span>
              <span><span className="clip">{taskStatusLabel(task)}</span><small>{ago(task.updatedAt)}</small></span>
            </button>
          )}/>
      </div>
      <div className="rail-foot">
        {manager && (
          <button className="rail-stars" onClick={() => go(manager.sessionId)}>
            <Avatar member={manager} size={28}/>
            <span className="clip"><small>{tr('负责人')}</small><strong>{manager.name}</strong></span>
            <ChevronRight size={14}/>
          </button>
        )}
        {worker.archived && (
          <button disabled={busy || !online} onClick={() =>
            void run(() => api.post('command', { sessionId: worker.sessionId, kind: 'wake' }), tr('已唤醒'))}>
            <RotateCcw size={15}/>{tr('唤醒 Worker')}
          </button>
        )}
      </div>
    </>
  );
}

function Contents({ bot, state, view, close }: Props) {
  const { home, data, api, project, go, open } = useUI();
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
  const {rows:timers} = useSchedules(bot, desk, true, state==='open');
  const scroll = useRef<HTMLDivElement>(null);
  const [height,measure] = useState(0);
  useLayoutEffect(()=>{
    const node = scroll.current!;
    const update = () => measure(node.clientHeight - 5);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  // Keep three subjects visible. When all four groups compete for space,
  // use single-line task previews; expanded cards always show full details.
  const counts=[workers.length,delegated.length,timers.length];
  const available=height || Infinity;
  const topics=hasMatters(home,bot);
  const n=topics && bot.matterTracking!==false ? data.timeline?.matterPreview?.total ?? 0 : 0;
  const compact=n>0 && available < 28+39*Math.min(n,3)+(n>3?25:0)+
    counts.reduce((sum,k)=>sum+28+46*Math.max(1,Math.min(k,2))+(k>2?25:0),0);
  const reserved=topics ? 28+(compact?32:39)*Math.min(n,3)+(n>3?25:0) : 0;
  const {limits,size} = previewLayout(available-reserved,counts,compact?29:43);
  const schedule = () => open({kind:'scheduleList', member:bot});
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
      <div ref={scroll} className="rail-scroll" data-compact={compact || undefined} data-dense={size<78 || undefined}
        style={size<78 ? {'--preview-height':Math.min(size,56)+'px'} as React.CSSProperties : undefined}>
        <Pending member={bot} />
        <MatterPreview member={bot} close={close}/>
        <Group
          title="Worker"
          rows={workers}
          limit={limits[0]}
          viewAll={() => open({kind:'workerList', member:bot, delegated:false})}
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
          limit={limits[1]}
          viewAll={() => open({kind:'workerList', member:bot, delegated:true})}
          empty={<div className="rail-empty">{tr('暂无委派协作')}</div>}
          render={task => (
            <button key={task.taskId} className="rail-card"
              data-order={workerPriority(home.members.find(m=>m.id===task.executor!.id),task)}
              onClick={() => open({kind:'task', botId:bot.id, taskId:task.taskId})}>
              <span>
                <strong className="clip">{task.executor!.name}</strong>
                <span className="rail-state">{delegatedStatus(task,home.members.find(m=>m.id===task.executor!.id))}</span>
              </span>
              <span className="rail-assignment">
                <span className="clip">{tr('负责人 · {0}', memberName(home, task.ownerId))}</span>
                <span className="clip">{task.title}</span>
              </span>
            </button>
          )}
        />
        <Group
          title={tr('定时任务')}
          rows={timers}
          limit={limits[2]}
          viewAll={schedule}
          empty={
            <button className="rail-empty" onClick={schedule}>
              {tr('暂无定时任务 · 点击查看')}
            </button>
          }
          render={(r) => (
            <button
              key={r.id}
              className="rail-card rail-timer"
              data-muted={r.paused || r.ended || !r.at || undefined}
              onClick={() => open(scheduleDetail(bot, r))}
            >
              <span>
                {r.repeat ? <Repeat2 size={14} /> : <AlarmClock size={14} />}
                <strong>
                  {r.paused ? tr('已暂停') : r.at ? <Time at={r.at} /> : tr('暂无下次执行时间')}
                </strong>
                <small>{r.ended === 'expired' ? tr('已过期') : r.ended ? tr('已完成') : r.repeat ? tr('例行') : tr('提醒')}</small>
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
  // Prepare a non-interactive preview after navigation, without requesting
  // a desk or timer history. Never build the first list on a drag frame.
  const [ready,prepare] = useState(false);
  useEffect(()=>{
    if (window.botmeld?.kind !== 'android') return;
    if (props.state) { prepare(false); return; }
    const id = window.setTimeout(()=>prepare(true),340);
    return ()=>clearTimeout(id);
  },[props.state]);
  return (
    <>
      <button
        className="bot-dim"
        inert={hidden}
        aria-hidden={hidden}
        aria-label={tr('收起菜单')}
        onClick={()=>props.close()}
      />
      <div
        className="bot-rail"
        role="region"
        aria-label={tr('查看 ') + props.bot.name + tr(' 的工作')}
        inert={hidden}
        aria-hidden={hidden}
      >
        {(props.state || ready) && (props.bot.role === 'worker'
          ? <WorkerContents {...props} /> : <Contents {...props} />)}
      </div>
    </>
  );
}
