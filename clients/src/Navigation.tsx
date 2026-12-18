import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Empty, Row } from './shared.tsx';
import { ArchiveUndo, useQuickActions } from './QuickChats.tsx';
import { assistant, hasDraft, recentConversations } from './quick.ts';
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
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Settings2,
  SquarePen,
  Sun,
  X,
} from 'lucide-react';
import type { Member, Project } from './api.ts';
import { caption, useUI, type HomePage } from './context.ts';
import { MonitorDock } from './Monitors.tsx';
import { UpdateEntry } from './Updates.tsx';
import { Avatar, Badge, Icon, Logo, ProjectIcon, Swatches, Time } from './shared.tsx';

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
          <button type="button" className="link" aria-label="接入已有项目" onClick={connect}>
            接入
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
    (w) => w.role === 'worker' && w.creatorId === m.id && (!w.archived || w.sessionId === current?.sessionId),
  );
  const unread = data.inbox.filter((i) => i.sessionId === m.sessionId && !i.readAt && !i.requestId).length;
  const pending = home.counts.sessions[m.sessionId] ?? 0;
  const own = m.role === 'worker',
    active = current?.sessionId === m.sessionId;
  const draft = data.drafts[m.sessionId]?.text || (data.drafts[m.sessionId]?.paste ? '粘贴的文字' : '');
  const subtitle = draft ? '[草稿] ' + draft : m.recent?.text || caption(m);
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
            <span className="busy-dot" aria-label="工作中" />
          )}
        </span>
        {workers.length > 0 ? (
          <Icon
            label={m.name + ' 的 Worker'}
            aria-expanded={expanded}
            className="fold"
            icon={expanded ? ChevronDown : ChevronRight}
            size={14}
            onClick={() => toggle(!expanded)}
          />
        ) : (
          <Icon className="more" label={m.name + ' 设置'} size={15} icon={MoreHorizontal} onClick={profile} />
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
        <button onClick={() => showProject(p)} title={p.name + ' · 项目工作面板'}>
          <ProjectIcon p={p} />
          <strong className="clip">{p.name}</strong>
          <Badge count={home.counts.projects[p.id]} />
        </button>
        <Icon
          label={p.name + ' 成员'}
          aria-expanded={!collapsed}
          icon={collapsed ? ChevronRight : ChevronDown}
          size={14}
          onClick={() => set(!collapsed)}
        />
        <Icon
          label={'向' + p.name + '添加 Bot'}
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
              共享板
            </button>
          )}
        </div>
      )}
    </div>
  );
}
export function Navigation({ close }: { close: () => void }) {
  const { data, home, open, members, dark, setDark, online } = useUI();
  const globals = members.filter(
    (m) => (m.role === 'bot' || m.direct) && m.scope.kind === 'private' && !m.archived && !m.quick,
  );
  const conversations = recentConversations(members, data.showQuick, true);
  const unread = data.inbox.filter((a) => !a.readAt && !a.requestId).length;
  return (
    <>
      <div className="nav-head">
        <Logo />
        <Icon
          label="搜索对话"
          title="搜索对话 (Ctrl+K)"
          icon={Search}
          onClick={() => open({ kind: 'search' })}
        />
        <Icon className="mobile-only" label="关闭导航" icon={X} onClick={close} />
      </div>
      <div className="shortcuts">
        <div className="row">
          <button className="new-chat" onClick={() => open({ kind: 'create' })}>
            <SquarePen size={16} />
            <span className="clip">新建独立对话</span>
          </button>
          <QuickEye />
          <Icon label="独立对话与归档" icon={History} size={16} onClick={() => open({ kind: 'history' })} />
        </div>
        <ArchiveUndo />
        <button onClick={() => open({ kind: 'inbox' })}>
          <Inbox size={17} />
          收件箱
          <span className="fill" />
          <Badge count={home.counts.total + unread} />
        </button>
        <button onClick={() => open({ kind: 'cache' })}>
          <Paperclip size={17} />
          附件缓存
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
        <Section title="全局助手" label="新建全局助手" add={() => open({ kind: 'newBot' })}>
          {globals.length ? (
            globals.map((m) => <Contact key={m.id} large member={m} />)
          ) : (
            <button className="placeholder" onClick={() => open({ kind: 'newBot' })}>
              <Plus size={14} />
              创建常驻助手
            </button>
          )}
        </Section>
        <Section
          title="项目"
          label="新建项目"
          add={() => open({ kind: 'newProject' })}
          connect={data.account?.manage ? () => open({ kind: 'repositories' }) : undefined}
        >
          {home.projects.length ? (
            home.projects.map((p) => <Team key={p.id} p={p} />)
          ) : (
            <button className="placeholder" onClick={() => open({ kind: 'newProject' })}>
              <Plus size={14} />
              组建项目团队
            </button>
          )}
        </Section>
      </div>
      <MonitorDock />
      <div className="nav-bottom">
        <UpdateEntry compact />
        {!data.account?.persistent && (
          <button className="caution" onClick={() => open({ kind: 'devices' })}>
            本机未启用安全存储
          </button>
        )}
        <div className="row">
          <button className="connection" onClick={() => open({ kind: 'devices' })}>
            <i className={online ? 'ok' : ''} />
            {online ? '已连接' : '连接中'}
          </button>
          <div className="fill" />
          <Swatches />
          <Icon label="切换明暗" icon={dark ? Sun : Moon} size={15} onClick={() => setDark(!dark)} />
          <Icon label="设置" icon={Settings2} size={16} onClick={() => open({ kind: 'settings' })} />
        </div>
      </div>
    </>
  );
}

function QuickEye() {
  const { data, client } = useUI();
  return (
    <Icon
      label={data.showQuick ? '隐藏独立对话' : '显示独立对话'}
      title={data.showQuick ? '在本机隐藏最近的独立对话' : '在本机显示最近的独立对话'}
      icon={data.showQuick ? Eye : EyeOff}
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
        {hasDraft(data, m.sessionId) && <small className="accent">草稿</small>}
        {m.archivePending && <small>待归档</small>}
        {m.busy && <span className="busy-dot" aria-label="工作中" />}
        <Badge count={home.counts.sessions[m.sessionId]} />
      </button>
      <Icon label={m.name + ' · 管理独立对话'} icon={MoreHorizontal} size={16} onClick={menu} />
    </div>
  );
}

function MobileContact({ member: m }: { member: Member }) {
  const { home, go, open, data } = useUI();
  const { update, busy } = useQuickActions();
  const sid = m.sessionId;
  const unread = data.inbox.filter((i) => i.sessionId === sid && !i.readAt && !i.requestId).length;
  const draft = data.drafts[sid];
  const preview = hasDraft(data, sid)
    ? '[草稿] ' + (draft?.text || draft?.paste || '未发内容')
    : m.recent?.text;
  const project = m.scope.kind === 'project' && home.projects.find((p) => p.id === m.scope.id);
  const [revealed, reveal] = useState(false);
  const touch = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> }>(undefined);
  const ignoreClick = useRef(false);
  const cancel = () => {
    clearTimeout(touch.current?.timer);
    touch.current = undefined;
  };
  useEffect(() => cancel, []);
  const menu = () => {
    cancel();
    ignoreClick.current = true;
    open({ kind: 'quick', sessionId: sid });
    reveal(false);
  };
  return (
    <div className={'mobile-contact' + (revealed ? ' revealed' : '')}>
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
            {m.archivePending ? '取消归档' : '归档'}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              update('delete', [m]);
              reveal(false);
            }}
          >
            <Trash2 size={17} />
            删除
          </button>
        </div>
      )}
      <button
        className="mobile-record"
        onClick={(e) => {
          if (ignoreClick.current && e.detail) return;
          if (revealed) reveal(false);
          else go(sid);
        }}
        onContextMenu={(e) => {
          if (!m.quick) return;
          e.preventDefault();
          if (!ignoreClick.current) menu();
        }}
        onPointerDown={(e) => {
          if (!m.quick || !e.isPrimary) return;
          ignoreClick.current = false;
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: setTimeout(menu, 450) };
        }}
        onPointerMove={(e) => {
          const start = touch.current;
          if (!start || e.pointerId !== start.id) return;
          const dx = start.x - e.clientX;
          const dy = start.y - e.clientY;
          if (Math.max(Math.abs(dx), Math.abs(dy)) <= 8) return;
          clearTimeout(start.timer);
          ignoreClick.current = true;
          if (Math.abs(dy) > Math.abs(dx)) {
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
          if (dx > node.clientWidth * 0.55 && !m.archivePending) {
            update('archive', [m]);
            reveal(false);
          } else if (Math.abs(dx) > 30) reveal(dx > 0);
        }}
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
          <Avatar member={m} size={43} />
        )}
        <span className="nav-info">
          <span className="nav-title">
            <strong className="clip">{m.name}</strong>
            {m.pinned && <Pin size={13} className="accent" />}
            {project && <small className="clip">{project.name}</small>}
            {m.archivePending && <small>待归档</small>}
            <Time at={m.recent?.at} short />
          </span>
          <span className="preview">
            <small className={'clip fill' + (hasDraft(data, sid) ? ' accent' : '')}>{preview}</small>
            <Badge count={unread} unread />
            <Badge count={home.counts.sessions[sid]} />
          </span>
        </span>
      </button>
    </div>
  );
}

const pages = {
  messages: { name: '消息', icon: MessagesSquare },
  projects: { name: '项目', icon: Folders },
  me: { name: '我的', icon: UserRound },
};

export function MobileHome({ page, selectPage }: { page: HomePage; selectPage: (p: HomePage) => void }) {
  const { members, home, data, open, go, showProject } = useUI();
  const [directory, setDirectory] = useState(false);
  const recent = recentConversations(members, data.showQuick);
  const unread = data.inbox.filter((i) => !i.readAt && !i.requestId).length;
  return (
    <div className="mobile-home">
      <header className="row">
        <h1 className="fill">{pages[page].name}</h1>
        {page === 'messages' && <QuickEye />}
        {page !== 'me' && <Icon label="搜索" icon={Search} onClick={() => open({ kind: 'search' })} />}
        {page === 'messages' && (
          <Icon
            label="找人或新建全局助手"
            icon={Plus}
            aria-expanded={directory}
            onClick={() => setDirectory(!directory)}
          />
        )}
        {page === 'projects' && (
          <Icon label="新建项目" icon={Plus} onClick={() => open({ kind: 'newProject' })} />
        )}
      </header>
      <div key={page} className="scroll">
        {page === 'messages' &&
          (directory ? (
            <>
              <Row icon={Plus} titleText="新建全局助手" onClick={() => open({ kind: 'newBot' })} />
              {members.filter(assistant).map((m) => (
                <Row
                  key={m.sessionId}
                  lead={<Avatar member={m} />}
                  titleText={m.name}
                  detail={
                    m.scope.kind === 'project'
                      ? home.projects.find((p) => p.id === m.scope.id)?.name
                      : '全局助手'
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
                icon={Inbox}
                titleText="收件箱"
                tail={
                  <>
                    <Badge count={unread} unread />
                    <Badge count={home.counts.total} />
                  </>
                }
                onClick={() => open({ kind: 'inbox' })}
              />
              {recent.map((m) => (
                <MobileContact key={m.sessionId} member={m} />
              ))}
              {!recent.length && <Empty>点右上角的加号找助手，或从右下角开始独立对话。</Empty>}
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
                  lead={<ProjectIcon p={p} size={22} />}
                  titleText={p.name}
                  detail={bots.length + ' 位助手' + (manager ? ' · 协调者 ' + manager.name : '')}
                  tail={
                    <>
                      <Badge count={home.counts.projects[p.id]} />
                      <ChevronRight size={16} />
                    </>
                  }
                  onClick={() => showProject(p)}
                />
              );
            })}
            {!home.projects.length && (
              <Row icon={Plus} titleText="创建第一个项目" onClick={() => open({ kind: 'newProject' })} />
            )}
          </>
        )}
        {page === 'me' && (
          <>
            <Row icon={History} titleText="独立对话与归档" onClick={() => open({ kind: 'history' })} />
            <Row icon={Paperclip} titleText="附件缓存" onClick={() => open({ kind: 'cache' })} />
            <Row
              icon={Monitor}
              titleText="服务器与设备"
              detail={data.account?.name}
              onClick={() => open({ kind: 'devices' })}
            />
            <Row icon={Settings2} titleText="设置" onClick={() => open({ kind: 'settings' })} />
          </>
        )}
      </div>
      {page === 'messages' && !directory && (
        <Icon
          className="mobile-new"
          label="新建独立对话"
          icon={SquarePen}
          size={21}
          onClick={() => open({ kind: 'create' })}
        />
      )}
      {page === 'messages' && <ArchiveUndo />}
      <div role="navigation" aria-label="主页面" className="mobile-tabs">
        {(Object.keys(pages) as HomePage[]).map((id) => {
          const { name, icon: Glyph } = pages[id];
          return (
            <button
              key={id}
              aria-current={id === page ? 'page' : undefined}
              onClick={() => {
                setDirectory(false);
                selectPage(id);
              }}
            >
              <Glyph size={21} />
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
