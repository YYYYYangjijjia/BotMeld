import { CacheSettingsLink } from './LocalPreviews.tsx';
import { tr,locale } from './locale.ts';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Empty, Row } from './shared.tsx';
import { ArchiveUndo, useQuickActions } from './QuickChats.tsx';
import { assistant, hasDraft, recentConversations } from './quick.ts';
import { pageOrder, rowGesture } from './usePhoneSwipe.ts';
import './quick.css';
import {
  Archive,
  Eye,
  EyeOff,
  Folders,
  MessageSquare,
  MessagesSquare,
  Monitor,
  Paperclip,
  Trash2,
  UserRound,
  ChevronDown,
  ChevronRight,
  History,
  Inbox,
  LayoutDashboard,
  Moon,
  PanelLeft,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Settings2,
  SquarePen,
  Sun,
  X,
} from 'lucide-react';
import type { Attention, Member, Project } from './api.ts';
import { caption, useUI, type HomePage } from './context.ts';
import { MonitorDock } from './Monitors.tsx';
import { UpdateEntry } from './Updates.tsx';
import { Avatar, Badge, Icon, Logo, ProjectIcon, Swatches, Time } from './shared.tsx';

// Message notices can represent several unseen messages in the same session.
// Requests have a separate, deduplicated count from the workspace snapshot.
function unseen(items: Attention[], sid?: string) {
  return items.reduce((count, item) => {
    if (item.closed || item.readAt || item.requestId || (sid && sid !== item.sessionId)) return count;
    return count + ('unreadCount' in item && typeof item.unreadCount === 'number' ? item.unreadCount : 1);
  }, 0);
}

function Section({
  title,
  label,
  add,
  connect,
  children,
}: {
  title: string;
  label: string;
  add: () => void;
  connect?: () => void;
  children: ReactNode;
}) {
  return (
    <section className="nav-group">
      <div className="label">
        <span className="fill">{title}</span>
        {connect && (
          <button type="button" className="link" aria-label={tr("接入已有项目")} onClick={connect}>
            {tr("接入")}
          </button>
        )}
        <Icon label={label} icon={Plus} size={15} onClick={add} />
      </div>
      {children}
    </section>
  );
}
function Contact({ member: m, large = false }: { member: Member; large?: boolean }) {
  const { go, members, current, open, data, home } = useUI();
  const [expanded, toggle] = useState(false);
  const workers = members.filter(
    (w) => w.role === 'worker' && (!(w.routineId || w.temporary) || w.pinned || w.sessionId === current?.sessionId) && (w.managerId ?? w.creatorId) === m.id && (!w.archived || w.sessionId === current?.sessionId),
  );
  const unread = unseen(data.inbox, m.sessionId);
  const pending = home.counts.sessions[m.sessionId] ?? 0;
  const own = m.role === 'worker',
    active = current?.sessionId === m.sessionId;
  const draft = data.drafts[m.sessionId]?.text || (data.drafts[m.sessionId]?.paste ? tr('粘贴的文字') : '');
  const subtitle = draft ? tr('[草稿] ') + draft : m.recent?.text || caption(m);
  const profile = () => open({ kind: 'profile', member: m });
  return (
    <>
      <div
        className={`contact${large ? ' global' : ''}${active ? ' selected' : ''}${own ? ' child' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          profile();
        }}
      >
        <button
          className="identity"
          aria-current={active ? 'page' : undefined}
          onClick={() => go(m.sessionId)}
          title={m.name + ' · ' + caption(m)}
        >
          <Avatar member={m} size={large ? 36 : own ? 23 : 28} />
          <span className="nav-info">
            <span className="nav-title">
              <span className="clip">{m.name}</span>
              {large ? (
                <Time at={m.recent?.at} short />
              ) : own ? (
                m.pinned && <Pin size={12} />
              ) : (
                <small className="clip">{caption(m)}</small>
              )}
            </span>
            {large && (
              <span className="preview">
                <small className={'clip' + (draft ? ' accent' : '')}>{subtitle}</small>
              </span>
            )}
          </span>
        </button>
        <span className="count">
          <Badge count={pending || unread} unread={!pending} />
          {!pending && !unread && m.busy && (!m.taskStatus || m.taskStatus === 'running') && (
            <span className="busy-dot" aria-label={tr("工作中")} />
          )}
        </span>
        {workers.length > 0 ? (
          <Icon
            label={m.name + tr(' 的 Worker')}
            aria-expanded={expanded}
            className="fold"
            icon={expanded ? ChevronDown : ChevronRight}
            size={14}
            onClick={() => toggle(!expanded)}
          />
        ) : (
          <Icon className="more" label={m.name + tr(' 设置')} size={15} icon={MoreHorizontal} onClick={profile} />
        )}
      </div>
      {workers
        .filter((w) => expanded || w.pinned || w.sessionId === current?.sessionId)
        .map((w) => (
          <Contact key={w.id} member={w} />
        ))}
    </>
  );
}
function Team({ p }: { p: Project }) {
  const { open, home, members, showProject, current } = useUI();
  const [collapsed, set] = useState(false);
  const bots = members.filter(
    (m) => m.role === 'bot' && m.scope.kind === 'project' && m.scope.id === p.id && !m.archived,
  );
  const manager = bots.find((m) => m.id === p.coordinatorId);
  const active = current?.scope.kind === 'project' && current.scope.id === p.id;

  return (
    <div className={'team' + (active ? ' current' : '')}>
      <div className="project-title">
        <button onClick={() => showProject(p)} title={p.name + tr(' · 项目工作面板')}>
          <ProjectIcon p={p} />
          <strong className="clip">{p.name}</strong>
          <Badge count={home.counts.projects[p.id]} />
        </button>
        <Icon
          label={p.name + tr(' 成员')}
          aria-expanded={!collapsed}
          icon={collapsed ? ChevronRight : ChevronDown}
          size={14}
          onClick={() => set(!collapsed)}
        />
        <Icon
          label={tr('向{0}添加 Bot',p.name)}
          icon={Plus}
          size={15}
          onClick={() => open({ kind: 'newBot', project: p })}
        />
      </div>
      {!collapsed && (
        <div className="project-list">
          {bots.map((m) => (
            <Contact key={m.id} member={m} />
          ))}
          {manager && (
            <button className="board-shortcut" onClick={() => showProject(p, 'board')}>
              <LayoutDashboard size={15} />
              {tr("共享板")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
export function Navigation({ close, collapse }: { close: () => void; collapse?: () => void }) {
  const { data, home, open, members, dark, setDark, online } = useUI();
  const globals = members.filter(
    (m) => (m.role === 'bot' || m.direct) && m.scope.kind === 'private' && !m.archived && !m.quick,
  );
  const conversations = recentConversations(members, data.showQuick, true);
  const unread = unseen(data.inbox);
  const pendingCount = home.counts.total + (data.account?.manage ? home.protectedServices?.pending ?? 0 : 0);
  return (
    <>
      <div className="nav-head">
        <Logo />
        <Icon
          label={tr("搜索对话")}
          title={tr("搜索对话 (Ctrl+K)")}
          icon={Search}
          onClick={() => open({ kind: 'search' })}
        />
        {collapse && <Icon className="fold-nav" label={tr('切换导航')} icon={PanelLeft} onClick={collapse} />}
        <Icon className="mobile-only" label={tr("关闭导航")} icon={X} onClick={close} />
      </div>
      <div className="shortcuts">
        <div className="row">
          <button className="new-chat" aria-label={tr("新建独立对话")} onClick={() => open({ kind: 'create' })}>
            <SquarePen size={16} />
            <span className="clip" title={tr("新建独立对话")}>{locale()==='en' ? tr('快速对话') : tr("新建独立对话")}</span>
          </button>
          <QuickEye />
          <Icon label={tr("独立对话与归档")} icon={History} size={16} onClick={() => open({ kind: 'history' })} />
        </div>
        <ArchiveUndo />
        <button onClick={() => open({ kind: 'inbox' })}>
          <Inbox size={17} />
          {tr("收件箱")}
          <span className="fill" />
          <Badge count={pendingCount + unread} />
        </button>
        <button onClick={() => open({ kind: 'cache' })}>
          <Paperclip size={17} />
          {tr("附件缓存")}
        </button>
      </div>
      <div className="directory scroll">
        {conversations.length > 0 && (
          <div className="quick-shortlist">
            {conversations.slice(0, 5).map((m) => (
              <QuickRow key={m.sessionId} member={m} />
            ))}
          </div>
        )}
        <Section title={tr("全局助手")} label={tr("新建全局助手")} add={() => open({ kind: 'newBot' })}>
          {globals.length ? (
            globals.map((m) => <Contact key={m.id} large member={m} />)
          ) : (
            <button className="placeholder" onClick={() => open({ kind: 'newBot' })}>
              <Plus size={14} />
              {tr("创建常驻助手")}
            </button>
          )}
        </Section>
        <Section
          title={tr("项目")}
          label={tr("新建项目")}
          add={() => open({ kind: 'newProject' })}
          connect={data.account?.manage ? () => open({ kind: 'repositories' }) : undefined}
        >
          {home.projects.length ? (
            home.projects.map((p) => <Team key={p.id} p={p} />)
          ) : (
            <button className="placeholder" onClick={() => open({ kind: 'newProject' })}>
              <Plus size={14} />
              {tr("组建项目团队")}
            </button>
          )}
        </Section>
      </div>
      <MonitorDock />
      <div className="nav-bottom">
        <UpdateEntry compact />
        {!data.account?.persistent && (
          <button className="caution" onClick={() => open({ kind: 'devices' })}>
            {tr("本机未启用安全存储")}
          </button>
        )}
        <div className="row">
          <button className="connection" onClick={() => open({ kind: 'devices' })}>
            <i className={online ? 'ok' : ''} />
            {online ? tr('已连接') : tr('连接中')}
          </button>
          <div className="fill" />
          <Swatches />
          <Icon label={tr("切换明暗")} icon={dark ? Sun : Moon} size={15} onClick={() => setDark(!dark)} />
          <Icon label={tr("设置")} icon={Settings2} size={16} onClick={() => open({ kind: 'settings' })} />
        </div>
      </div>
    </>
  );
}

function QuickEye({ mobile = false }: { mobile?: boolean }) {
  const { data, client } = useUI();
  const Glyph = data.showQuick ? Eye : EyeOff;
  if (mobile)
    return (
      <button
        className="quick-visibility"
        aria-pressed={data.showQuick}
        aria-label={data.showQuick ? tr('隐藏独立对话') : tr('显示独立对话')}
        onClick={() => client.setShowQuick(!data.showQuick)}
      >
        <Glyph size={16} />
        <span className="clip">{data.showQuick ? tr('独立对话') : tr('已隐藏')}</span>
      </button>
    );
  return (
    <Icon
      label={data.showQuick ? tr('隐藏独立对话') : tr('显示独立对话')}
      title={data.showQuick ? tr('在本机隐藏最近的独立对话') : tr('在本机显示最近的独立对话')}
      icon={Glyph}
      size={17}
      onClick={() => client.setShowQuick(!data.showQuick)}
    />
  );
}

function QuickRow({ member: m }: { member: Member }) {
  const { current, open, go, home, data } = useUI();
  const menu = () => open({ kind: 'quick', sessionId: m.sessionId });
  return (
    <div
      className={'quick-preview row' + (current?.sessionId === m.sessionId ? ' selected' : '')}
      onContextMenu={(e) => {
        e.preventDefault();
        menu();
      }}
    >
      <button className="fill" title={m.name} onClick={() => go(m.sessionId)}>
        {m.pinned ? <Pin className="accent" size={15} /> : <MessageSquare size={15} />}
        <span className="clip">{m.name}</span>
        {hasDraft(data, m.sessionId) && <small className="accent">{tr("草稿")}</small>}
        {m.archivePending && <small>{tr("待归档")}</small>}
        {m.busy && <span className="busy-dot" aria-label={tr("工作中")} />}
        <Badge count={unseen(data.inbox, m.sessionId)} unread />
        <Badge count={home.counts.sessions[m.sessionId]} />
      </button>
      <Icon label={m.name + tr(' · 管理独立对话')} icon={MoreHorizontal} size={16} onClick={menu} />
    </div>
  );
}

function MobileContact({ member: m, group, nested }: {
  member: Member;
  group?: { others: Member[]; expanded: boolean; toggle: () => void };
  nested?: boolean;
}) {
  const { home, go, open, data } = useUI();
  const { update, busy } = useQuickActions();
  const sid = m.sessionId;
  const folded = group && !group.expanded ? group.others : [];
  const unread = unseen(data.inbox, sid);
  const pending = home.counts.sessions[sid] ?? 0;
  const teamUnread = folded.reduce((sum, v) => sum + unseen(data.inbox, v.sessionId), 0);
  const teamPending = folded.reduce((sum, v) => sum + (home.counts.sessions[v.sessionId] ?? 0), 0);
  const count = group?.others.length ?? 0;
  const teamLabel = count === 1 ? tr('1 位项目成员') : tr('{0} 位项目成员', count);
  const collapseLabel = count === 1 ? tr('收起其余 1 位成员') : tr('收起其余 {0} 位成员', count);
  const draft = data.drafts[sid];
  const preview = hasDraft(data, sid)
    ? tr('[草稿] ') + (draft?.text || draft?.paste || tr('未发内容'))
    : m.recent?.text ?? (nested ? tr('暂无消息') : '');
  const project = m.scope.kind === 'project' && home.projects.find((p) => p.id === m.scope.id);
  const [revealed, reveal] = useState(false);
  const touch = useRef<{ id: number; x: number; y: number; row: boolean; timer: ReturnType<typeof setTimeout> }>(undefined);
  const ignoreClick = useRef(false);
  const cancel = () => {
    clearTimeout(touch.current?.timer);
    touch.current = undefined;
  };
  useEffect(() => cancel, []);
  const menu = () => {
    cancel();
    ignoreClick.current = true;
    open({ kind: m.quick ? 'quick' : 'contact', sessionId: sid });
    reveal(false);
  };
  return (
    <div className={'mobile-contact' + (nested ? ' nested' : group ? ' project-head' : '') + (revealed ? ' revealed' : '')}>
      {m.quick && (
        <div className="swipe-buttons" inert={!revealed}>
          <button
            disabled={busy}
            onClick={() => {
              update(m.archivePending ? 'restore' : 'archive', [m]);
              reveal(false);
            }}
          >
            <Archive size={17} />
            {m.archivePending ? tr('取消归档') : tr('归档')}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              update('delete', [m]);
              reveal(false);
            }}
          >
            <Trash2 size={17} />
            {tr("删除")}
          </button>
        </div>
      )}
      <button
        className="mobile-record"
        data-quick={m.quick || undefined}
        onTouchEnd={(e) => {
          // After a long press, the synthetic click can land on the newly opened sheet.
          if (ignoreClick.current && e.cancelable) e.preventDefault();
        }}
        onClick={(e) => {
          if (ignoreClick.current && e.detail) return;
          if (revealed) reveal(false);
          else go(sid);
        }}
        onContextMenu={(e) => {
          if (!m.quick && !home.conversationPins) return;
          e.preventDefault();
          if (!ignoreClick.current) menu();
        }}
        onPointerDown={(e) => {
          if ((!m.quick && !home.conversationPins) || !e.isPrimary) return;
          ignoreClick.current = false;
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY,
            row: !!m.quick && rowGesture(e.currentTarget, e.clientX), timer: setTimeout(menu, 450) };
        }}
        onPointerMove={(e) => {
          const start = touch.current;
          if (!start || e.pointerId !== start.id) return;
          const dx = start.x - e.clientX;
          const dy = start.y - e.clientY;
          if (Math.max(Math.abs(dx), Math.abs(dy)) <= 8) return;
          clearTimeout(start.timer);
          ignoreClick.current = true;
          if (!start.row || Math.abs(dy) > Math.abs(dx)) {
            cancel();
            return;
          }
          const node = e.currentTarget;
          node.style.transition = 'none';
          node.style.transform =
            'translateX(' +
            Math.min(0, Math.max(-node.clientWidth * 0.65, (revealed ? -136 : 0) - dx)) +
            'px)';
        }}
        onPointerUp={(e) => {
          const start = touch.current;
          const node = e.currentTarget;
          node.style.removeProperty('transition');
          node.style.removeProperty('transform');
          if (!start || e.pointerId !== start.id) return;
          const dx = start.x - e.clientX;
          cancel();
          if (!start.row) return;
          if (e.pointerType === 'mouse' && dx > node.clientWidth * 0.55 && !m.archivePending) {
            update('archive', [m]);
            reveal(false);
          } else if (Math.abs(dx) > 30) reveal(dx > 0);
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={(e) => {
          cancel();
          e.currentTarget.style.removeProperty('transition');
          e.currentTarget.style.removeProperty('transform');
        }}
      >
        {m.quick ? (
          <span className="mobile-icon">
            <MessageSquare size={20} />
          </span>
        ) : (
          <Avatar member={m} size={nested ? 34 : 43} />
        )}
        <span className="nav-info">
          <span className="nav-title">
            <strong className="clip">{m.name}</strong>
            {m.pinned && <Pin size={13} className="accent" />}
            {nested ? m.title && <small className="clip">{m.title}</small> :
              project && <small className="clip scope-tag">{project.name}</small>}
            {m.quick && <small className="clip scope-tag">{tr('独立对话')}</small>}
            {m.archivePending && <small>{tr("待归档")}</small>}
            <Time at={m.recent?.at} short />
          </span>
          <span className="preview">
            <small className={'clip fill' + (hasDraft(data, sid) ? ' accent' : '')}>{preview}</small>
            <Badge count={pending} />
            <Badge count={unread} unread />
          </span>
        </span>
      </button>
      {project && group && (
        <button type="button" className="project-fold" aria-expanded={group.expanded}
          aria-label={group.expanded ? tr('收起 {0} 的对话', project.name) : tr('展开 {0} 的对话', project.name)}
          aria-description={[
            teamLabel,
            teamPending > 0 && teamPending + tr(' 项待处理'),
            teamUnread > 0 && teamUnread + tr(' 条新消息'),
          ].filter(Boolean).join(' · ')}
          onClick={event => {
            event.stopPropagation();
            group.toggle();
          }}>
          <span className="team-stack">
            {group.others.slice(0, 3).map(v => <Avatar key={v.id} member={v} size={18} mood="idle" />)}
          </span>
          <span className="clip fill">{group.expanded ? collapseLabel : teamLabel}</span>
          {teamPending > 0 && <span className="team-hint pending">
            {teamPending > 9 ? '9+' : teamPending}<span>{teamUnread ? tr(' 待办') : tr(' 项待处理')}</span>
          </span>}
          {teamUnread > 0 && <span className="team-hint unread">
            {teamUnread > 9 ? '9+' : teamUnread}<span>{teamPending ? tr(' 未读') : tr(' 条新消息')}</span>
          </span>}
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

const pages = {
  messages: { get name(){return tr('消息');}, icon: MessagesSquare },
  projects: { get name(){return tr('项目');}, icon: Folders },
  me: { get name(){return tr('我的');}, icon: UserRound },
};

export function MobileHome({ page, selectPage }: {
  page: HomePage; selectPage: (p: HomePage) => void;
}) {
  const { members, home, data, open, go, showProject, online } = useUI();
  const [directory, setDirectory] = useState(false);
  const positions = useRef(new Map<string, number>());
  const deck = useRef<HTMLDivElement>(null);
  const view = page === 'messages' && directory ? 'directory' : page;
  const navigate = (id: HomePage) => {
    setDirectory(false);
    selectPage(id);
  };
  useLayoutEffect(() => {
    if (page !== 'messages') setDirectory(false);
  }, [page]);
  useLayoutEffect(() => {
    const list = deck.current!.querySelector<HTMLElement>('.mobile-page:not([inert]) > .scroll');
    if (list) list.scrollTop = positions.current.get(view) ?? 0;
  }, [view]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const recent = recentConversations(members, data.showQuick);
  // Keep the position of the highest ranked contact, even when that is a
  // pinned team member. Opening the head always opens the coordinator.
  const leads = new Map(home.projects.map(p => [p.id, p.coordinatorId]));
  const groups = new Map<string, Member[]>();
  const rows = recent.flatMap(m => {
    if (m.quick || m.scope.kind !== 'project') return [{ member: m, others: [] as Member[] }];
    const id = m.scope.id;
    const others = groups.get(id);
    const lead = members.find(v => v.id === leads.get(id) && assistant(v) && v.scope.kind === 'project' && v.scope.id === id);
    if (!lead) return [{ member: m, others: [] as Member[] }];
    if (others) {
      if (m.id !== lead.id) others.push(m);
      return [];
    }
    const children = m.id === lead.id ? [] : [m];
    groups.set(id, children);
    return [{ member: lead, others: children }];
  });
  // A recent project can expose its whole Bot roster inside the fold. An
  // empty conversation alone must never add a project to the recent list.
  for (const m of members) {
    if (!m.recent && assistant(m) && m.scope.kind === 'project' && m.id !== leads.get(m.scope.id))
      groups.get(m.scope.id)?.push(m);
  }
  const unread = unseen(data.inbox);
  const pendingCount = home.counts.total + (data.account?.manage ? home.protectedServices?.pending ?? 0 : 0);
  return (
    <div className="mobile-home" data-page={view}>
      <div className="mobile-deck" ref={deck}>
        {pageOrder.map(id => {
          const key = id === 'messages' && directory ? 'directory' : id;
          return (
            <div className="mobile-page" key={id} inert={id !== page} aria-hidden={id !== page} data-view={key}>
              {renderHeader(id)}
              <div className="scroll" key={key} onScroll={e => positions.current.set(key, e.currentTarget.scrollTop)}>
                {renderPage(id)}
              </div>
              {id === 'messages' && !directory && (
                <Icon className="mobile-new" label={tr('新建独立对话')} icon={SquarePen}
                  size={21} onClick={() => open({kind:'create'})}/>
              )}
              {id === 'messages' && <ArchiveUndo />}
            </div>
          );
        })}
      </div>
      <div role="navigation" aria-label={tr('主页面')} className="mobile-tabs">
        <span aria-hidden="true" className="mobile-tab-slider" />
        {pageOrder.map((id) => {
          const { name, icon: Glyph } = pages[id];
          return (
            <button
              key={id}
              aria-label={name}
              aria-description={id === 'messages' && unread + pendingCount > 0
                ? unread + tr(' 条未读') + ' · ' + pendingCount + tr(' 项待处理') : undefined}
              aria-current={id === page ? 'page' : undefined}
              onClick={() => navigate(id)}
            >
              <span className="tab-mark">
                <Glyph size={21} />
                {id === 'messages' && page !== 'messages' && (
                  <Badge count={pendingCount + unread} unread={!pendingCount} />
                )}
              </span>
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );

  function renderHeader(page: HomePage) {
    return (
      <header className="row">
        <h1>{pages[page].name}</h1>
        {page === 'messages' && !directory && <QuickEye mobile />}
        <span className="fill" />
        {page === 'projects' && data.account?.manage && (
          <button
            className="link"
            aria-label={tr('接入已有项目')}
            onClick={() => open({ kind: 'repositories' })}
          >
            {tr('接入')}
          </button>
        )}
        {page !== 'me' && <Icon label={tr('搜索')} icon={Search} onClick={() => open({ kind: 'search' })} />}
        {page === 'messages' && (
          <Icon
            label={tr('找人或新建全局助手')}
            icon={directory ? X : Plus}
            aria-expanded={directory}
            onClick={() => setDirectory(!directory)}
          />
        )}
        {page === 'projects' && (
          <Icon label={tr('新建项目')} icon={Plus} onClick={() => open({ kind: 'newProject' })} />
        )}
      </header>
    );
  }

  function renderPage(page: HomePage) {
    return (
      <>
        {page === 'messages' &&
          (directory ? (
            <>
              <Row icon={Plus} titleText={tr('新建全局助手')} onClick={() => open({ kind: 'newBot' })} />
              {members.filter(assistant).map((m) => (
                <Row
                  key={m.sessionId}
                  lead={<Avatar member={m} />}
                  titleText={m.name}
                  detail={
                    m.scope.kind === 'project'
                      ? home.projects.find((p) => p.id === m.scope.id)?.name
                      : tr('全局助手')
                  }
                  onClick={() => {
                    setDirectory(false);
                    go(m.sessionId);
                  }}
                />
              ))}
            </>
          ) : (
            <>
              <Row
                className={'mobile-inbox' + (pendingCount ? ' pending' : '')}
                lead={
                  <span className="inbox-mark">
                    <Inbox size={19} />
                  </span>
                }
                titleText={tr('收件箱')}
                detail={
                  pendingCount
                    ? pendingCount + tr(' 项待处理')
                    : unread
                      ? unread + tr(' 条未读')
                      : tr('没有待处理的消息')
                }
                tail={
                  <>
                    <Badge count={unread} unread />
                    <Badge count={pendingCount} />
                    <ChevronRight size={15} />
                  </>
                }
                onClick={() => open({ kind: 'inbox' })}
              />
              {rows.map(({ member, others }) => {
                const id = member.scope.id;
                const group = others.length ? {
                  others, expanded: expanded.has(id),
                  toggle: () => setExpanded(prev => {
                    const next = new Set(prev);
                    if (!next.delete(id)) next.add(id);
                    return next;
                  }),
                } : undefined;
                return (
                  <Fragment key={member.sessionId}>
                    <MobileContact member={member} group={group} />
                    {group?.expanded && others.map(m => <MobileContact key={m.sessionId} member={m} nested />)}
                  </Fragment>
                );
              })}
              {!recent.length && <Empty>{tr('点右上角的加号找助手，或从右下角开始独立对话。')}</Empty>}
            </>
          ))}
        {page === 'projects' && (
          <>
            {home.projects.map((p) => {
              const bots = members.filter(
                (m) => assistant(m) && m.scope.kind === 'project' && m.scope.id === p.id,
              );
              const manager = bots.find((m) => m.id === p.coordinatorId);
              return (
                <Row
                  key={p.id}
                  className="project-card"
                  lead={
                    <span className="mobile-icon">
                      <ProjectIcon p={p} size={22} />
                    </span>
                  }
                  titleText={p.name}
                  detail={bots.length + tr(' 位助手') + (manager ? tr(' · 协调者 ') + manager.name : '')}
                  tail={
                    <>
                      <span className="team-stack">
                        {bots
                          .sort((a, b) => Number(b === manager) - Number(a === manager))
                          .slice(0, 3)
                          .map((m) => (
                            <Avatar key={m.id} member={m} size={27} />
                          ))}
                      </span>
                      <Badge count={home.counts.projects[p.id]} />
                      <ChevronRight size={16} />
                    </>
                  }
                  onClick={() => showProject(p)}
                />
              );
            })}
            {!home.projects.length && (
              <Row
                icon={Plus}
                titleText={tr('创建第一个项目')}
                onClick={() => open({ kind: 'newProject' })}
              />
            )}
          </>
        )}
        {page === 'me' && (
          <>
            <div className="mobile-account">
              <Logo />
              <button className="connection" onClick={() => open({ kind: 'devices' })}>
                <i className={online ? 'ok' : ''} />
                {online ? tr('已连接') : tr('连接中')}
              </button>
            </div>
            <div className="mobile-options">
              <Row
                icon={History}
                titleText={tr('独立对话与归档')}
                onClick={() => open({ kind: 'history' })}
              />
              <CacheSettingsLink />
              <Row
                icon={LayoutDashboard}
                titleText={tr('状态概览')}
                onClick={() => open({ kind: 'monitors' })}
              />
            </div>
            <div className="mobile-options">
              <Row
                icon={Monitor}
                titleText={tr('服务器与设备')}
                detail={data.account?.name}
                onClick={() => open({ kind: 'devices' })}
              />
              <Row icon={Settings2} titleText={tr('设置')} onClick={() => open({ kind: 'settings' })} />
            </div>
            <Swatches layout="mobile" />
          </>
        )}
      </>
    );
  }
}
