import { ComputeLinks } from './Compute.tsx';
import { tr, translated, locale } from './locale.ts';
import {ProjectFiles} from './ProjectFiles.tsx';
import { WorkMatters } from './Matters.tsx';
import { WorkerWorkspace } from './WorkerWorkspace.tsx';
import { Memory } from './Memory.tsx';
import { BrowserPane } from './BrowserPane.tsx';
import { Relationships } from './Relationships.tsx';
import { useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import type { PanelRoute } from './context.ts';
import type { usePanelHistory } from './usePanelHistory.ts';
import {
  ArrowLeft,
  ArrowRight,
  BellPlus,
  ChevronUp,
  ChevronRight,
  Crown,
  FileText,
  Globe,
  History,
  Maximize2,
  Minimize2,
  Network,
  Pin,
  Plus,
  Settings2,
  SquareStack,
  SquareTerminal,
  UserPlus,
  UsersRound,
  Workflow,
  X,
} from 'lucide-react';
import { providerName, type Member, type Task } from './api.ts';
import { botSchedules, delegatedWorkers, workerRows, caption, hasMatters, hasWorkerNotes, hasWorkspace, memberName, openTask, projectTabs, taskStatusLabel, teamBots, teamViewFor, type Panel, useUI } from './context.ts';
import { TextChevron, Avatar, Badge, Empty, Icon, ProjectIcon, Row, Time } from './shared.tsx';
import { IssueRow } from './Questions.tsx';
import { useProjectBots } from './directoryOrder.ts';
import { BoardPanel } from './Board.tsx';
import { ReportView } from './Work.tsx';
import { AttachmentShelf } from './Attachments.tsx';

const tabs: Record<Panel, string> = translated({
  overview: '总览',
  work: '工作',
  workspace: '工作区',
  matters: '事项',
  board: '共享板',
  members: '成员',
  files: '文件',
  memory: '记忆',
  web: '网页',
});
function Page({
  visible,
  children,
  offsets,
  detail = '',
}: {
  visible: boolean;
  children: ReactNode;
  offsets: Map<string, number>;
  detail?: string;
}) {
  const { data, bot, project, current, panel, panelPreview, phone } = useUI();
  const el = useRef<HTMLDivElement>(null);
  const key = (project ? 'project:' + project.id : 'session:' + current?.id) + ':' + panel + detail;
  const shared = project && (panel === 'members' || panel === 'memory' || data.projectActivity);
  const pending = !!bot && !data.desk && !shared && !panelPreview;
  // Keep the viewport in place when only the selected member changes.
  useLayoutEffect(() => {
    if (visible && !pending && el.current) el.current.scrollTop = offsets.get(key) ?? 0;
  }, [visible, pending, offsets, key]);
  // Move the few section blocks below a changed list. Never measure every
  // task in a long history, or replay an entrance for an unchanged refresh.
  const positions = useRef(new Map<Element, number>());
  useLayoutEffect(() => {
    const page = el.current;
    if (!visible || phone || !page?.clientHeight || (panel !== 'overview' && panel !== 'work') ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) {
      positions.current.clear();
      return;
    }
    const next = new Map(Array.from(page.children, node => [node, (node as HTMLElement).offsetTop]));
    for (const [node, top] of next) {
      const prior = positions.current.get(node);
      if (prior === undefined || prior === top) continue;
      const dy = Math.max(-64, Math.min(64, prior - top));
      node.animate([{ translate: '0 ' + dy + 'px', opacity: .65 }, { translate: '0 0', opacity: 1 }],
        { duration: 180, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
    positions.current = next;
  }, [visible, phone, panel, data.desk, data.projectActivity, panelPreview]);
  return (
    <div
      ref={el}
      className="panel-body scroll"
      hidden={!visible}
      onScroll={(e) => {
        if (visible && !pending && e.currentTarget.clientHeight) offsets.set(key, e.currentTarget.scrollTop);
      }}
    >
      {children}
    </div>
  );
}
function Group({ name, action, children }: { name: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="group">
      <div className="section-title">
        <h3>{name}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Job({ t }: { t: Task }) {
  const ui = useUI(),
    { home } = ui;
  const executor = home.members.find((m) => m.id === t.executor?.id);
  const project = t.scope.kind === 'project' && home.projects.find((p) => p.id === t.scope.id);
  return (
    <Row
      className="job"
      lead={executor ? <Avatar member={executor} size={29} /> : <Workflow size={17} />}
      titleText={t.title}
      detail={
        <>
          {t.engine && <>{providerName(t.engine.provider)} · </>}
          {project ? project.name + ' · ' : ''}T-{t.number} ·{' '}
          {t.executor?.name ?? memberName(home, t.ownerId)} · <Time at={t.updatedAt} />
        </>
      }
      tail={<span key={t.status} className={'job-status ' + t.status}>{t.stale ? tr('依据变更') : t.dispatchIssue ? tr('等待引擎重试') : taskStatusLabel(t)}</span>}
      onClick={() => openTask(ui, t)}
    />
  );
}
function FileRow({ t, read }: { t: Task; read: () => void }) {
  return t.report ? (
    <Row
      icon={FileText}
      aria-description={t.report.name}
      titleText={t.title + '.md'}
      detail={
        <>
          T-{t.number} · v{t.report.version} · <Time at={t.updatedAt} />
        </>
      }
      onClick={read}
    />
  ) : null;
}
function Pending() {
  const { pending, project, bot, current, open } = useUI();
  const relevant = pending.filter((i) =>
    project ? i.projectId === project.id : i.path.includes((bot ?? current)!.sessionId),
  );
  if (!relevant.length) return null;
  return (
    <Group
      name={
        <>
          {tr("待处理")} <small>{relevant.length}</small>
        </>
      }
      action={
        <button className="link" onClick={() => open({ kind: 'inbox' })}>
          {tr("收件箱")}
        </button>
      }
    >
      {relevant.map((i) => (
        <IssueRow key={i.requestId} issue={i} />
      ))}
    </Group>
  );
}
function Roster() {
  const { home, data, project, go, open, show, directory } = useUI();
  const bots = useProjectBots(project);
  if (!project) return null;
  return (
    <Group
      name={tr("项目成员")}
      action={
        <button className="link" onClick={() => show('members')}>
          {tr("全部")} <TextChevron size={13} />
        </button>
      }
    >
      <div className="mini-team team-roster scroll" ref={directory?.roster} data-order-group={'team:' + project.id}>
        {bots.map((m) => (
          <button
            key={m.id}
            data-roster-id={m.id}
            onClick={() => go(m.sessionId)}
            aria-current={m.sessionId === data.selected}
            aria-description={[tr('与 ') + m.name + tr(' 聊天'), project.coordinatorId === m.id && tr('协调者'), m.title]
              .filter(Boolean).join(' · ')}
          >
            <Avatar member={m} size={37} />
            <span className="clip">{m.name}</span>
            {project.coordinatorId === m.id && (
              <Crown className="roster-lead" size={13} strokeWidth={2.2}
                role="img" aria-label={tr('项目协调者')} />
            )}
            <Badge count={home.counts.sessions[m.sessionId]} />
          </button>
        ))}
        <Icon label={tr("添加成员")} icon={Plus} onClick={() => open({ kind: 'newBot', project })} />
      </div>
    </Group>
  );
}
function ScheduleEntry() {
  const { phone, bot, home, data, open, panelPreview } = useUI();
  if (phone || !bot || bot.quick || bot.direct || bot.archived) return null;
  const plans = botSchedules(bot, home, data.desk);
  const next = plans[0];
  const count = plans.length + (!data.desk ? panelPreview?.routineCount ?? 0 : 0);
  return <Row className="schedule-entry" aria-haspopup="dialog" icon={BellPlus} titleText={tr('定时任务')}
    detail={<>{bot.name} · {count}{tr(' 项计划')}{next && <> · {!next.paused && next.at ? <Time at={next.at}/> :
      next.paused ? tr('已暂停') : tr('暂无下次执行时间')} · {next.title}</>}</>}
    onClick={() => open(bot.scope.kind === 'private' ? {kind:'routines',member:bot} : {kind:'remind',member:bot})}/>;
}

function Overview({ read }: { read: (t: Task) => void }) {
  const ui = useUI();
  const { home, project, bot, current, show, open, data, tasks, memberActivity } = ui;
  const delegated = bot ? delegatedWorkers(bot, home.members, data.desk, memberActivity) : [];
  const currentTasks = (data.desk ?? data.projectActivity ?? ui.panelPreview)?.current ?? [];
  const files = tasks.filter((t) => t.report).slice(0, 3);
  const active = tasks.toSorted((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  const taskLink = (
    <button className="link" onClick={() => show('work')}>
      {tr("任务看板")} <TextChevron size={13} />
    </button>
  );
  return (
    <>
      <Roster />
      {bot && !bot.quick && <Group name={tr('委派协作') + ' · ' + delegated.length}>
        {!delegated.length ? <Empty>{tr('暂无委派协作')}</Empty> :
        <div className="activity-list">
          {delegated.map(t => (
            <button key={t.taskId} onClick={() => open({kind:'task', botId:bot.id, taskId:t.taskId})}>
              <span>
                <b className="clip">{t.executor!.name} · {memberActivity(undefined, t).status}</b>
                <small>{tr('负责人 · {0}', memberName(home, t.ownerId))}</small>
              </span>
              <span>{t.title}</span>
            </button>
          ))}
        </div>}
      </Group>}
      {project && <ComputeLinks />}
      {project && home.nativeSessions && data.account?.manage && (
        <Row aria-haspopup="dialog" icon={SquareTerminal} titleText={tr('外部会话')} detail={tr('查阅或继续原生会话')}
          onClick={() => open({ kind: 'native', projectId: project.id })} />
      )}
      <Pending />
      {current?.quick && (
        <Row aria-haspopup="dialog"
          titleText={tr("管理独立对话")}
          icon={Settings2}
          onClick={() => open({ kind: 'quick', sessionId: current.sessionId })}
        />
      )}
      {bot && !bot.quick && (
        <Group
          name={
            <>
              {tr("进行中")} <small>{currentTasks.length}</small>
            </>
          }
          action={taskLink}
        >
          {currentTasks.slice(0, 3).map((t) => (
            <Job t={t} key={t.taskId} />
          ))}
          {!currentTasks.length && (
            <Row aria-haspopup="dialog"
              icon={Workflow}
              titleText={tr("派发工作")}
              detail={tr('交给 ') + bot.name + tr(' 跟进')}
              onClick={() => open({ kind: 'delegate', bot })}
            />
          )}
        </Group>
      )}
      {files.length > 0 && (
        <Group
          name={project ? tr('项目成果') : tr('最近成果')}
          action={
            <button className="link" onClick={() => show('files')}>
              {tr("全部")} <TextChevron size={13} />
            </button>
          }
        >
          {files.map((t) => (
            <FileRow t={t} read={() => read(t)} key={t.taskId} />
          ))}
        </Group>
      )}
      {active.length > 0 && (
        <Group name={tr("最近动态")} action={<History size={15} />}>
          <div className="activity-list">
            {active.map((t) => (
              <button key={t.taskId} onClick={() => openTask(ui, t)}>
                <span>
                  <b className="clip">
                    {t.executor?.name ?? memberName(home, t.ownerId)} · {taskStatusLabel(t)}
                  </b>
                  <Time at={t.updatedAt} />
                </span>
                <span key={t.updatedAt}>{t.progress || t.report?.summary || t.title}</span>
              </button>
            ))}
          </div>
        </Group>
      )}
      {project && bot && (
        <Row
          lead={<Avatar member={bot} size={27} />}
          titleText={tr('查看 ') + bot.name + tr(' 的工作')}
          onClick={() => ui.showBot(bot)}
        />
      )}
    </>
  );
}

function Seat({ m }: { m: Member }) {
  const { data, go, open, showBot, memberActivity } = useUI();
  const activity = memberActivity(m);
  return (
    <div className={'seat' + (data.selected === m.sessionId ? ' active' : '')}>
      <button
        aria-description={tr('打开 ') + m.name + tr(' 的会话')}
        onClick={() => go(m.sessionId)}
        onContextMenu={(e) => {
          e.preventDefault();
          open({ kind: 'profile', member: m });
        }}
      >
        {m.pinned && <Pin className="pinned" size={12} />}
        <Avatar member={m} activityOrder={activity.order} size={m.role === 'worker' ? 43 : 48} />
        <strong className="clip">{m.name}</strong>
        <small className="clip">
          {m.role === 'worker' && m.creatorId && !m.title
            ? [providerName(m.provider),m.model].filter(Boolean).join(' · ')
            : caption(m)}
        </small>
        <small
          className={
            activity.order === 0 ? 'caution' : activity.order === 1 ? 'live' : ''
          }
        >
          {activity.status}
        </small>
      </button>
      {m.role === 'bot' && (
        <button className="link seat-work" onClick={() => showBot(m)}>
          {tr("查看工作")}
        </button>
      )}
      <Icon
        label={tr('编辑 ') + m.name}
        icon={Settings2}
        size={13}
        onClick={() => open({ kind: 'profile', member: m })}
      />
    </div>
  );
}
function isTemporary(m: Member) {
  return !!(m.temporary || m.routineId) && !m.pinned;
}

function MemberDrawer({ roster }: { roster: Member[] }) {
  const [filter, setFilter] = useState<'all' | 'current' | 'archived'>('all');
  // Reuse can clear the temporary flag. Archive status takes precedence,
  // so a retired temporary Worker and a retired regular Worker appear together.
  const all = roster.filter(m => m.archived || isTemporary(m)).reverse();
  if (!all.length) return null;
  const archived = all.filter(m => m.archived);
  const current = all.filter(m => !m.archived);
  const mixed = current.length > 0 && archived.length > 0;
  const name = mixed ? tr('临时 Worker 与归档') : current.length ? tr('临时 Worker') : tr('已归档');
  const selected = mixed ? filter : 'all';
  const groups = { all, current, archived };
  return (
    <details className="more-options member-drawer" onTransitionEnd={e => {
      if (e.target === e.currentTarget && e.propertyName === 'height' && e.currentTarget.open)
        e.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }} onToggle={e => {
      const drawer = e.currentTarget;
      if (!drawer.open) return;
      const grid = drawer.querySelector('.seat-scroll');
      if (grid) grid.scrollTop = 0;
      drawer.scrollIntoView({ block: 'nearest' });
    }}>
      <summary><ChevronRight size={14} />{name} · {all.length}</summary>
      {mixed && (
        <div className="segments">
          {([['all', tr('全部')], ['current', tr('未归档')], ['archived', tr('已归档')]] as const).map(([key, label]) => (
            <button key={key} aria-pressed={selected === key} onClick={() => setFilter(key)}>
              {label} <small>{groups[key].length}</small>
            </button>
          ))}
        </div>
      )}
      <div key={selected} className="seats seat-scroll scroll" tabIndex={0} aria-label={name}>
        {groups[selected].map(m => <Seat key={m.id} m={m} />)}
      </div>
    </details>
  );
}

function useRoster() {
  const { project, home, data, panelPreview } = useUI();
  // Resolve identities from the current home snapshot, even on a cached desk.
  if (project) return home.members.filter(m => m.scope.kind === 'project' && m.scope.id === project.id);
  return data.desk?.members ?? (panelPreview ? home.members.filter(m => panelPreview.memberIds.has(m.id)) : []);
}
function People({ mode, setMode }: {
  mode: NonNullable<PanelRoute['teamView']>;
  setMode: (mode: NonNullable<PanelRoute['teamView']>) => void;
}) {
  const { bot, project, open, panel } = useUI();
  const roster = useRoster();
  const members = roster.filter(m => !isTemporary(m));
  const bots = members.filter((m) => m.role === 'bot' && !m.archived);
  const coordinator = bots.find((m) => m.id === project?.coordinatorId) ?? bot;
  if (!bot) return null;
  return (
    <>
      <div className="section-title">
        <h3>{project ? tr('项目团队') : bot.name + tr(' 的工作组')}</h3>
        <div className="row">
          {project && (
            <button className="link" onClick={() => open({ kind: 'newBot', project })}>
              <UserPlus size={14} />
              Bot
            </button>
          )}
          <button className="link" onClick={() => open({ kind: 'newWorker', bot })}>
            <Plus size={14} />
            Worker
          </button>
        </div>
      </div>
      <div className="segments team-views">
        <button aria-pressed={mode === 'live'} onClick={() => setMode('live')}>
          <Network size={14} />
          {tr('协作')}
        </button>
        <button aria-pressed={mode === 'seats'} onClick={() => setMode('seats')}>
          <UsersRound size={14} />
          {tr("工位")}
        </button>
        <button aria-pressed={mode === 'org'} onClick={() => setMode('org')}>
          {tr("组织结构")}
        </button>
      </div>
      {mode === 'seats' && (
        <div className="seats">
          {members
            .filter((m) => !m.archived)
            .map((m) => (
              <Seat key={m.id} m={m} />
            ))}
        </div>
      )}
      {mode !== 'seats' && panel === 'members' && coordinator && (
        <Relationships key={mode} stars={mode === 'live'} leader={coordinator} group={members} />
      )}
      <MemberDrawer roster={roster} />
    </>
  );
}
function WorkList({ half, expand, children }: { half: boolean; expand: () => void; children?: ReactNode }) {
  const { phone, data, bot, project, home, open, showProject, go, panelPreview, memberActivity } = useUI();
  const rows = data.desk ?? data.projectActivity ?? panelPreview;
  const [scope, choose] = useState('all');
  const desk = data.desk;
  const roster = useRoster();
  const workers = !project && bot && !half ? workerRows(roster.filter(m => !isTemporary(m)), memberActivity, desk) : [];
  const projects = desk?.directory.projects.filter(d => d.mode !== 'none') ?? panelPreview?.projects ?? [];
  const relatedProjects =
    !bot || project
      ? []
      : home.projects.filter((p) =>
          bot.scope.kind === 'project'
            ? bot.scope.id === p.id
            : projects.some((d) => d.id === p.id),
        );
  const count =
    home.reminders.filter((r) => r.sessionId === bot?.sessionId).length +
    (desk?.routines?.filter((r) => r.status === 'active' || r.status === 'paused').length ?? panelPreview?.routineCount ?? 0);
  const matches = (t: Task) =>
    scope === 'all' || (scope === 'private' && t.scope.kind === 'private') || scope === t.scope.id;
  const current = rows?.current.filter(matches) ?? [],
    history = rows?.history.filter(matches) ?? [];
  return (
    <>
      {bot?.scope.kind === 'project' &&
        relatedProjects.map((p) => (
          <Row key={p.id} lead={<ProjectIcon p={p} />} titleText={p.name} onClick={() => showProject(p)} />
        ))}
      <Pending />
      {!project && bot && !bot.quick && <ComputeLinks />}
      {!project && <ScheduleEntry />}
      {children}
      {!!projects.length && (
        <select aria-label={tr("工作范围")} value={scope} onChange={(e) => choose(e.target.value)}>
          <option value="all">{tr("全部工作")}</option>
          <option value="private">{tr("私下委派及助手协作")}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      <Group
        name={(project ? tr('全队进行中 · ') : tr('进行中 · ')) + current.length}
        action={
          bot && (
            <button
              className="link"
              aria-label={tr('交给 ') + bot.name + tr(' 派工')}
              onClick={() => open({ kind: 'delegate', bot })}
            >
              <Plus size={15} />
              {tr("派工")}
            </button>
          )
        }
      >
        {current.map((t) => (
          <Job key={t.taskId} t={t} />
        ))}
        {!current.length && <Empty>{tr("暂时没有进行中的任务")}</Empty>}
      </Group>
      {half && (
        <button className="item all-work" onClick={expand}>
          {tr("全部工作与 Worker")} <ChevronUp size={16} />
        </button>
      )}
      {!half && !!history.length && (
        <Group name={tr('历史任务 · ') + history.length}>
          {history.map((t) => (
            <Job key={t.taskId} t={t} />
          ))}
        </Group>
      )}
      {!project && bot && !half && (
        <>
          <Group
            name={(locale()==='en'?tr('工作者'):'Worker')+' · ' + workers.length}
            action={
              <button className="link" onClick={() => open({ kind: 'newWorker', bot })}>
                {tr("添加")}
              </button>
            }
          >
            {workers.map(({m, order, status}) => (
              <Row
                key={m.id}
                lead={<Avatar member={m} activityOrder={order} size={29} />}
                titleText={m.name}
                tail={<small>{status}</small>}
                onClick={() => go(m.sessionId)}
              />
            ))}
          </Group>
          {bot.scope.kind === 'private' && (
            <Group name={tr("相关项目")}>
              {relatedProjects.map((p) => (
                <Row
                  key={p.id}
                  lead={<ProjectIcon p={p} />}
                  titleText={p.name}
                  onClick={() => showProject(p)}
                />
              ))}
              <Row aria-haspopup="dialog"
                icon={SquareStack}
                titleText={tr("跨项目协作")}
                onClick={() => open({ kind: 'access', member: bot })}
              />
              {phone && <Row aria-haspopup="dialog"
                icon={BellPlus}
                titleText={tr("定时任务")}
                detail={count + tr(' 项计划')}
                onClick={() => open({ kind: 'routines', member: bot })}
              />}
            </Group>
          )}
        </>
      )}
    </>
  );
}
function Grip({ full, change, hide }: { full: boolean; change: (full: boolean) => void; hide: () => void }) {
  const drag = useRef<{ panel: HTMLElement; y: number; top: number }>(undefined);
  const moved = useRef(false);
  function end() {
    const panel = drag.current?.panel;
    panel?.style.removeProperty('transition');
    panel?.style.removeProperty('top');
    panel?.style.removeProperty('translate');
    drag.current = undefined;
  }
  useLayoutEffect(() => end, []);
  return (
    <button
      className="grip"
      aria-label={full ? tr('缩小工作面板') : tr('展开工作面板')}
      onPointerDown={(e) => {
        const panel = e.currentTarget.closest('aside');
        if (!panel || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        moved.current = false;
        drag.current = { panel, y: e.clientY, top: panel.offsetTop };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start || !e.isPrimary) return;
        const distance = e.clientY - start.y;
        if (Math.abs(distance) < 6 && !moved.current) return;
        moved.current = true;
        start.panel.style.transition = 'none';
        // Below half height, slide the whole panel without compressing it.
        const slide = !full && distance > 0;
        start.panel.style.top = slide ? '' : Math.max(0, start.top + distance) + 'px';
        start.panel.style.translate = slide ? '0 ' + distance + 'px' : '';
      }}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onPointerUp={(e) => {
        if (!drag.current) return;
        const distance = e.clientY - drag.current.y;
        if (Math.abs(distance) >= 32) {
          moved.current = true;
          if (distance > 0 && !full) hide();
          else change(distance < 0);
        }
        end();
      }}
      onClick={(e) => {
        if (!moved.current || !e.detail) change(!full);
      }}
    >
      <i />
    </button>
  );
}
function Attachments() {
  const { home, project, current, bot } = useUI();
  const [member, pick] = useState('');
  if (current?.role === 'worker' && home.workerResidency && current.pinned)
    return <AttachmentShelf key={current.sessionId} sid={current.sessionId} />;
  if (!project) return current?.role === 'bot' ? <AttachmentShelf key={current.sessionId} sid={current.sessionId} /> : null;
  const team = teamBots(home, project);
  const actor = team.find((m) => m.id === member) ?? bot ?? team[0];
  if (!actor) return null;
  return (
    <>
      <div className="row attachment-source">
        <Avatar member={actor} size={24} />
        <select aria-label={tr("查看成员的对话附件")} value={actor.id} onChange={(e) => pick(e.target.value)}>
          {team.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      <AttachmentShelf key={actor.sessionId} sid={actor.sessionId} />
    </>
  );
}
export function Inspector({
  offsets,
  panelVisible,
  history,
  route,
  visit,
  hide,
  expanded,
  expand,
  narrow,
  phone,
  full,
  setFull,
  fallback,
}: {
  offsets: Map<string, number>;
  panelVisible: boolean;
  history: ReturnType<typeof usePanelHistory>;
  route: PanelRoute;
  visit: (page: Pick<PanelRoute, 'tab' | 'report' | 'directory' | 'teamView' | 'boardView'>) => void;
  hide: () => void;
  expanded: boolean;
  expand: () => void;
  narrow: boolean;
  phone: boolean;
  full: boolean;
  setFull: (value: boolean) => void;
  fallback: ReactNode;
}) {
  const { panel, show, project, bot, current, open, api, data, linkedFile, tasks, home } = useUI();
  const file = route.report;
  const workspace = current && hasWorkspace(home, current);
  const personal = workspace && current.role === 'worker' && !project;
  let options: readonly Panel[];
  if (personal)
    options = hasWorkerNotes(home, current) ? ['workspace', 'files', 'memory'] : ['workspace', 'files'];
  else if (!bot) options = ['overview', 'files'];
  else if (project) options = workspace ? [...projectTabs, 'workspace'] : projectTabs;
  else options = workspace ? ['work', 'workspace', 'members', 'files', 'memory'] : ['work', 'members', 'files', 'memory'];
  const matters = current && hasMatters(home,current);
  const topics = matters && panelVisible && <WorkMatters key={JSON.stringify([current.id,route.matterRef])}
    member={current} source={route.matterRef}/>;
  const available = !!api.platform.browser;
  const web = available && panel === 'web';
  const tab = panel==='matters' && matters ? personal ? 'workspace' : 'work'
    : web || options.includes(panel) ? panel : options[0];
  const previous = useRef(options[0]);
  useLayoutEffect(() => {
    if (!web) previous.current = tab;
  }, [tab, web]);
  const half = phone && !full && !!bot && !project;
  const strip = useRef<HTMLDivElement>(null);
  const language = locale();
  useLayoutEffect(() => {
    const row = strip.current;
    if (!phone || !row || half || web) return;
    const edges = () => {
      row.toggleAttribute('data-before', row.scrollLeft > 1);
      row.toggleAttribute('data-after', row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    const center = (smooth: boolean) => {
      const active = row.querySelector<HTMLElement>('[aria-pressed=true]');
      if (!active || !row.clientWidth) return;
      const selected = active.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      row.scrollBy({
        left: selected.left - bounds.left + (selected.width - bounds.width) / 2,
        behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
      });
      edges();
    };
    center(true);
    let width = row.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === row.clientWidth) return;
      width = row.clientWidth;
      center(false);
    });
    observer.observe(row);
    row.addEventListener('scroll', edges, { passive:true });
    return () => {
      observer.disconnect();
      row.removeEventListener('scroll', edges);
      row.removeAttribute('data-before');
      row.removeAttribute('data-after');
    };
  }, [phone, half, web, tab, language]);
  const reports = tasks.filter((t) => t.report);
  const read = (t: Task) => visit({ tab: 'files', report: { taskId: t.taskId, version: t.report!.version } });
  const controls = (
    <>
        {!narrow && (
          <Icon
            label={expanded ? tr('还原右栏') : tr('展开右栏')}
            size={15}
            icon={expanded ? Minimize2 : Maximize2}
            onClick={expand}
          />
        )}
        {(!phone || half) && <Icon label={tr("关闭右栏")} size={16} icon={X} onClick={hide} />}
    </>
  );
  return (
    <>
      {phone && bot && !project && <Grip full={full} change={setFull} hide={hide} />}
      {!web && (
        <div className="panel-top">
          <header className="panel-caption">
            {phone && !half && <Icon label={tr("返回")} icon={ArrowLeft} onClick={hide} />}
            {project ? <ProjectIcon p={project} /> : bot && <Avatar member={bot} size={28} />}
            <strong className="clip">
              {tab === 'workspace' ? current?.name : project ? project.name : bot ? bot.name + tr(' 的工作') : current?.name}
            </strong>
            <span className="fill" />
            {!phone && <>
              <Icon className="panel-travel" label={tr('工作栏后退')} icon={ArrowLeft} size={15}
                disabled={!history.back} onClick={history.back} />
              <Icon className="panel-travel" label={tr('工作栏前进')} icon={ArrowRight} size={15}
                disabled={!history.forward} onClick={history.forward} />
            </>}
            {available && (
              <Icon label={tr('打开网页')} icon={Globe}
                onClick={() => show('web')} />
            )}
            {project ? (
              <Icon label={tr("项目设置")} icon={Settings2} onClick={() => open({ kind: 'project', project })} />
            ) : (
              bot && (
                <Icon
                  label={bot.name + tr(' 的成员设置')}
                  icon={Settings2}
                  onClick={() => open({ kind: 'profile', member: bot })}
                />
              )
            )}
            {controls}
          </header>
          <header className="panel-head" hidden={half}>
            <div className="tabs scroll" data-page-tabs ref={strip} role="group" aria-label={tr("工作栏页面")}>
              {options.map(p => {
                const label = !project && p === 'members' ? (locale()==='en'?tr('工作者'):'Worker') : tabs[p];
                return <button key={p} aria-pressed={tab === p} onClick={() => show(p)}
                  data-tab-label={phone ? label : undefined}>{label}</button>;
              })}
            </div>
          </header>
        </div>
      )}
      {web && <BrowserPane controls={controls} close={history.resume ?? (() => show(previous.current))} />}
      {(!web && fallback) || (
        <>
          {panelVisible && workspace && tab === 'workspace' && (
            <Page offsets={offsets} visible detail={':' + current.id}>
              {personal && topics}
              <WorkerWorkspace key={current.id} member={current} />
            </Page>
          )}
          {panelVisible && personal && tab === 'memory' && (
            <Page offsets={offsets} visible>
              <Memory worker={{ botId: current.id }} />
            </Page>
          )}
          <Page offsets={offsets} visible={tab === 'overview'}>
            <Overview read={read} />
          </Page>
          {bot && (
            <>
              <Page offsets={offsets} visible={tab === 'work'}>
                <WorkList half={half} expand={() => setFull(true)}>{tab==='work' && topics}</WorkList>
              </Page>
              <Page offsets={offsets} visible={tab === 'members'}>
                <People mode={teamViewFor(route)} setMode={teamView => visit({ tab: 'members', teamView })} />
              </Page>
              {tab === 'memory' && (
                <Page offsets={offsets} visible>
                  <Memory />
                </Page>
              )}
            </>
          )}
          <Page offsets={offsets} visible={tab === 'files'}
            detail={file ? ':' + file.taskId + ':' + file.version : ''}>
            {bot && file && !linkedFile && reports.some((t) => t.taskId === file.taskId) ? (
              <>
                <button className="link" onClick={() => show('files')}>
                  <ArrowLeft size={15} />
                  {tr("全部成果")}
                </button>
                <ReportView key={file.taskId + file.version} {...file} botId={bot.id} projectId={project?.id} />
              </>
            ) : (tab === 'files' || (web && previous.current === 'files')) && (
              <ProjectFiles key={[project?.id ?? current?.sessionId, data.scopeVersion, data.directoryRevision, linkedFile?.memberId, linkedFile?.serial].join(':')}
                projectId={project?.id} directory={route.directory} browse={directory => visit({ tab: 'files', directory })}>
                <Attachments />
                {bot && (
                  <Group name={tr("成果文件")}>
                    {reports.map((t) => (
                      <FileRow key={t.taskId} t={t} read={() => read(t)} />
                    ))}
                    {!reports.length && <Empty>{tr("Worker 提交的报告会出现在这里。")}</Empty>}
                  </Group>
                )}
              </ProjectFiles>
            )}
          </Page>
          {project && (
            <div className="board-panel" hidden={tab !== 'board'}>
              <BoardPanel offsets={offsets} section={route.boardView ?? 'posts'}
                view={boardView => visit({ tab: 'board', boardView })} />
            </div>
          )}
        </>
      )}
    </>
  );
}
