import { routineIssue, isTimerAlert } from './timeline.ts';
import { Reveal } from './Reveal.tsx';
import { CacheSettingsLink } from './LocalPreviews.tsx';
import { tr,locale } from './locale.ts';
import { Component, createRef, Fragment, useMemo, useSyncExternalStore, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Empty, Row } from './shared.tsx';
import { ArchiveUndo, useQuickActions } from './QuickChats.tsx';
import { assistant, hasDraft, mobileConversations, recentConversations } from './quick.ts';
import { type Overview, onPhoneBackground, pageOrder, rowGesture, useHomeRefresh } from './usePhoneSwipe.ts';
import './quick.css';
import {PocketPet} from './PocketPet.tsx';
import {
  Archive,
  Eye,
  EyeOff,
  Folders,
  MessageSquare,
  MessagesSquare,
  Smartphone,
  Paperclip,
  Trash2,
  UserRound,
  ChevronDown,
  ChevronRight,
  History,
  Inbox,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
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
import { MonitorDock, MonitorSummary } from './Monitors.tsx';
import { ordered, useDirectoryDrag, useProjectBots } from './directoryOrder.ts';
import { MessageRail } from './MessageRail.tsx';
import { UpdateEntry, useUpdateStatus } from './Updates.tsx';
import { Avatar, Badge, Icon, Logo, ProjectIcon, Swatches, Time } from './shared.tsx';

// Message notices can represent several unseen messages in the same session.
// Requests have a separate, deduplicated count from the workspace snapshot.
function unseen(items: Attention[], sid?: string) {
  return items.reduce((count, item) => {
    if (item.closed || item.readAt || item.requestId || (sid && sid !== item.sessionId)) return count;
    return count + ('unreadCount' in item && typeof item.unreadCount === 'number' ? item.unreadCount : 1);
  }, 0);
}

// A manual mark is a floor of one for this conversation, never an inbox item.
function conversationUnread(items: Attention[], m: Member) {
  return unseen(items, m.sessionId) || Number(!!m.unreadMark);
}

function extraMarks(items: Attention[], members: Member[]) {
  return members.filter(m => m.unreadMark && assistant(m) && !unseen(items, m.sessionId)).length;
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
function recentPreview(m: Member, inbox: Attention[]) {
  const recent = m.recent;
  let issue: Attention | undefined;
  let count = 0;
  for (const i of inbox) {
    if (i.sessionId !== m.sessionId || i.readAt || i.closed) continue;
    if (isTimerAlert(i)) count++;
    if (routineIssue(i) && i.at >= (recent?.at ?? 0) && (!issue || i.revision > issue.revision)) issue = i;
  }
  if (issue) return {
    at: issue.at, prefix: tr('[定时任务异常] '), caution: true,
    text: issue.reason === 'routine_blocked' ? tr('本次周期任务未执行') : tr('周期任务已停止'),
  };
  return {
    at: recent?.at, text: recent?.text, caution: false,
    prefix: recent?.reminder ? count >= 2 ? tr('[{0} 条提醒] ', count) : tr('[提醒] ') : '',
  };
}

function Contact({ member: m, large = false, coordinator = false }: {
  member: Member; large?: boolean; coordinator?: boolean;
}) {
  const { go, members, current, open, data, home, phone, memberActivity } = useUI();
  const [expanded, toggle] = useState(false);
  const workers = members.filter(
    (w) => w.role === 'worker' && (!(w.routineId || w.temporary) || w.pinned || w.sessionId === current?.sessionId) && (w.managerId ?? w.creatorId) === m.id && (!w.archived || w.sessionId === current?.sessionId),
  );
  const staysVisible = (w: Member) => !!w.pinned || w.sessionId === current?.sessionId;
  const canFold = workers.some(w => !staysVisible(w));
  const unread = conversationUnread(data.inbox, m);
  const hold = useRef<{ x: number; y: number; at: number }>(undefined);
  const menuShown = useRef(false);
  const pending = home.counts.sessions[m.sessionId] ?? 0;
  const { order } = memberActivity(m);
  const own = m.role === 'worker',
    active = current?.sessionId === m.sessionId;
  const projectBot = !phone && !own && m.scope.kind === 'project';
  const draft = data.drafts[m.sessionId]?.text || (data.drafts[m.sessionId]?.paste ? tr('粘贴的文字') : '');
  const recent = recentPreview(m, data.inbox);
  const subtitle = draft ? tr('[草稿] ') + draft : recent.text || caption(m);
  const reminderPrefix = !draft && recent.prefix && (
    <span className={recent.caution ? 'schedule-warning' : 'accent'}>{recent.prefix}</span>
  );
  const profile = () => open({ kind: 'profile', member: m });
  return (
    <>
      <div
        className={`contact${large ? ' global' : ''}${active ? ' selected' : ''}${own ? ' child' : ''}${projectBot ? ' project-bot' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          profile();
        }}
      >
        <button
          className="identity"
          aria-current={active ? 'page' : undefined}
          onPointerDown={e => {
            menuShown.current = false;
            hold.current = e.isPrimary && e.button === 0 && assistant(m) && !m.departure
              ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : undefined;
          }}
          onPointerMove={e => {
            const press = hold.current;
            if (press && Math.hypot(press.x - e.clientX, press.y - e.clientY) >= 5) hold.current = undefined;
          }}
          onPointerCancel={() => { hold.current = undefined; }}
          onPointerUp={e => {
            // The directory owns hold-and-drag. Wait for a stationary release
            // before opening the menu so a slow start never interrupts a sort.
            const press = hold.current;
            hold.current = undefined;
            if (!press || e.timeStamp - press.at < 450 || Math.hypot(press.x - e.clientX, press.y - e.clientY) >= 5) return;
            menuShown.current = true;
            open({ kind: 'contact', sessionId: m.sessionId });
          }}
          onClick={e => {
            if (!menuShown.current || !e.detail) go(m.sessionId);
          }}
          aria-description={m.name + ' · ' + caption(m)}
        >
          <Avatar member={m} activityOrder={order} size={large ? 36 : own ? 23 : projectBot ? 24 : 28} />
          <span className="nav-info">
            <span className="nav-title">
              <span className="clip">{m.name}</span>
              {large ? (
                <Time at={draft ? m.recent?.at : recent.at} short />
              ) : own ? (
                m.pinned && <Pin size={12} />
              ) : (
                <small className="clip">{projectBot && reminderPrefix ? <>{reminderPrefix}{subtitle}</> : caption(m)}</small>
              )}
            </span>
            {large && (
              <span className="preview">
                <small className={'clip' + (draft ? ' accent' : '')}>
                  {reminderPrefix}
                  {subtitle}
                </small>
              </span>
            )}
          </span>
        </button>
        <span className="count">
          <Badge count={pending || unread} unread={!pending} />
          {!pending && !unread && order === 1 && (
            <span className="busy-dot" aria-label={tr("工作中")} />
          )}
          {projectBot && coordinator && <small className="nav-lead" data-hint={tr('项目协调者')}>
            <LockKeyhole size={12} aria-hidden="true" />{tr('协调')}
          </small>}
        </span>
        {canFold ? (
          <Icon
            label={m.name + tr(' 的 Worker')}
            aria-expanded={expanded}
            className="fold"
            icon={ChevronRight}
            size={14}
            onClick={() => toggle(!expanded)}
          />
        ) : (
          <Icon className="more" label={m.name + tr(' 设置')} size={15} icon={MoreHorizontal} onClick={profile} />
        )}
      </div>
      {workers.map(w => (
        <Reveal key={w.id} open={expanded || staysVisible(w)}>
          <Contact member={w} />
        </Reveal>
      ))}
    </>
  );
}
function Team({ p }: { p: Project }) {
  const { open, home, showProject, current, directory } = useUI();
  const [collapsed, set] = useState(false);
  const bots = useProjectBots(p);
  const manager = bots.find((m) => m.id === p.coordinatorId);
  const active = current?.scope.kind === 'project' && current.scope.id === p.id;

  return (
    <div className={'team' + (active ? ' current' : '')} data-order-group="projects" data-order-id={directory && p.id}>
      <div className="project-title">
        <button onClick={() => showProject(p)} aria-description={p.name + tr(' · 项目工作面板')}>
          <ProjectIcon p={p} />
          <strong className="clip">{p.name}</strong>
          <Badge count={home.counts.projects[p.id]} />
        </button>
        <Icon
          label={p.name + tr(' 成员')}
          aria-expanded={!collapsed}
          icon={ChevronRight}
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
      <Reveal open={!collapsed} className="project-list">{() => (<>
          {bots.map((m) => (
            <div key={m.id} data-order-group={'team:' + p.id} data-order-id={directory && m !== manager ? m.id : undefined}>
              <Contact member={m} coordinator={m === manager} />
            </div>
          ))}
          {manager && (
            <button className="board-shortcut" onClick={() => showProject(p, 'board')}>
              <LayoutDashboard size={15} />
              {tr("共享板")}
            </button>
          )}
      </>)}</Reveal>
    </div>
  );
}
export function Navigation({ close, collapse, caption }: { close: () => void; collapse?: () => void; caption: boolean }) {
  const { data, home, open, members, dark, setDark, online, directory } = useUI();
  const drag = useDirectoryDrag();
  const globals = members.filter(
    (m) => (m.role === 'bot' || m.direct) && m.scope.kind === 'private' && !m.archived && !m.quick,
  );
  const conversations = recentConversations(members, data.showQuick, true);
  const unread = unseen(data.inbox);
  const pendingCount = home.counts.total + (data.account?.manage ? home.protectedServices?.pending ?? 0 : 0);
  return (
    <>
      {!caption && <div className="nav-head">
        <Logo />
        <Icon
          label={tr("搜索对话")}
          title={tr("搜索对话 (Ctrl+K)")}
          icon={Search}
          onClick={() => open({ kind: 'search' })}
        />
        {collapse && <Icon className="fold-nav" label={tr('切换导航')} icon={PanelLeft} onClick={collapse} />}
        <Icon className="mobile-only" label={tr("关闭导航")} icon={X} onClick={close} />
      </div>}
      <div className="shortcuts">
        <div className="row">
          <button className="new-chat" aria-label={tr("新建独立对话")} onClick={() => open({ kind: 'create' })}>
            <SquarePen size={16} />
            <span className="clip" data-hint={tr("新建独立对话")}>{locale()==='en' ? tr('快速对话') : tr("新建独立对话")}</span>
          </button>
          <QuickEye />
          <Icon label={tr("独立对话与归档")} icon={History} size={16} onClick={() => open({ kind: 'history' })} />
        </div>
        <ArchiveUndo />
        <button onClick={() => open({ kind: 'inbox' })}>
          <Inbox size={17} />
          {tr("收件箱")}
          <span className="fill" />
          <Badge count={pendingCount + unread} unread={!pendingCount} />
        </button>
        <button onClick={() => open({ kind: 'cache' })}>
          <Paperclip size={17} />
          {tr("附件缓存")}
        </button>
      </div>
      <div className="directory scroll" {...drag}>
        {conversations.length > 0 && (
          <div className="quick-shortlist">
            {conversations.slice(0, 5).map((m) => (
              <QuickRow key={m.sessionId} member={m} />
            ))}
          </div>
        )}
        <Section title={tr("全局助手")} label={tr("新建全局助手")} add={() => open({ kind: 'newBot' })}>
          {globals.length ? (
            ordered(globals, directory?.store.orders.globals).map((m) => (
              <div key={m.id} data-order-group="globals" data-order-id={directory && m.id}>
                <Contact large member={m} />
              </div>
            ))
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
            ordered(home.projects, directory?.store.orders.projects).map((p) => <Team key={p.id} p={p} />)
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
      <button className="fill" aria-description={m.name} onClick={() => go(m.sessionId)}>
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

// A one-line preview has the same natural width throughout a swipe.
// Keep native ellipsis and the live flex layout. Only measure again on
// content change, font resize or after a skipped row becomes visible.
const previewWidths = new WeakMap<Element, {height:number; width:number}>();
let previewObserver: ResizeObserver | undefined;
function observePreview(text: HTMLElement) {
  previewObserver ??= new ResizeObserver(entries => {
    const overflow = entries.map(({target, contentRect: {width, height}}) => {
      if (!height) { previewWidths.delete(target); return false; }
      let cached = previewWidths.get(target);
      if (cached?.height !== height) {
        const range = document.createRange();
        range.selectNodeContents(target);
        cached = {height, width: range.getBoundingClientRect().width};
        previewWidths.set(target, cached);
      }
      return cached.width > width + .5;
    });
    entries.forEach(({target}, i) => target.toggleAttribute('data-overflow', overflow[i]));
  });
  const observer = previewObserver;
  observer.observe(text);
  return () => { observer.unobserve(text); previewWidths.delete(text); };
}

function MobileContact({ member: m, group, nested, afterPins }: {
  member: Member;
  group?: { others: Member[]; expanded: boolean; toggle: () => void };
  nested?: boolean;
  afterPins?: boolean;
}) {
  const { home, go, open, data, memberActivity } = useUI();
  const { update, busy } = useQuickActions();
  const sid = m.sessionId;
  const folded = group && !group.expanded ? group.others : [];
  const unread = conversationUnread(data.inbox, m);
  const pending = home.counts.sessions[sid] ?? 0;
  const teamUnread = folded.reduce((sum, v) => sum + conversationUnread(data.inbox, v), 0);
  const teamPending = folded.reduce((sum, v) => sum + (home.counts.sessions[v.sessionId] ?? 0), 0);
  const count = group?.others.length ?? 0;
  const residents = m.scope.kind === 'private' && !!group;
  const teamLabel = residents ? tr('常驻 Worker · {0}', count) : count === 1 ? tr('1 位项目成员') : tr('{0} 位项目成员', count);
  const collapseLabel = residents ? tr('收起常驻 Worker') : count === 1 ? tr('收起其余 1 位成员') : tr('收起其余 {0} 位成员', count);
  const draft = data.drafts[sid];
  const recent = recentPreview(m, data.inbox);
  const prefix = hasDraft(data, sid) ? '' : recent.prefix;
  const preview = hasDraft(data, sid)
    ? tr('[草稿] ') + (draft?.text || draft?.paste || tr('未发内容'))
    : recent.text ?? (nested ? tr('暂无消息') : '');
  const project = m.scope.kind === 'project' && home.projects.find((p) => p.id === m.scope.id);
  const [revealed, reveal] = useState(false);
  const touch = useRef<{ id: number; x: number; y: number; row: boolean; timer?: ReturnType<typeof setTimeout>; unsubscribe: () => void }>(undefined);
  const ignoreClick = useRef(false);
  const record = useRef<HTMLButtonElement>(null);
  const summary = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const text = summary.current!;
    if (window.botmeld?.kind === 'android') return observePreview(text);
    const measure = () => text.toggleAttribute('data-overflow', text.scrollWidth > text.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [preview, prefix]);
  const cancel = () => {
    record.current?.parentElement?.removeAttribute('data-pressing');
    clearTimeout(touch.current?.timer);
    touch.current?.unsubscribe();
    touch.current = undefined;
  };
  useEffect(() => cancel, []);
  useLayoutEffect(() => {
    // React's delegated touchend may be passive. Suppress the release click
    // on the original row even when the sheet now covers the finger.
    const node = record.current!;
    const release = (event: TouchEvent) => {
      if (ignoreClick.current && event.cancelable) event.preventDefault();
    };
    node.addEventListener('touchend', release, { passive: false });
    return () => node.removeEventListener('touchend', release);
  }, []);
  const menu = () => {
    cancel();
    ignoreClick.current = true;
    if (document.hidden) return;
    if (m.role === 'worker') open({ kind:'profile', member:m });
    else open({ kind: m.quick ? 'quick' : 'contact', sessionId: sid });
    reveal(false);
  };
  return (
    <div className={'mobile-contact' + (nested ? ' nested' : group ? ' project-head' : '') + (revealed ? ' revealed' : '')}
      data-after-pins={afterPins || undefined}>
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
        ref={record}
        data-quick={m.quick || undefined}
        onClick={(e) => {
          if (ignoreClick.current && e.detail) return;
          if (revealed) return reveal(false);
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
            e.currentTarget.animate([{backgroundColor:'var(--soft)'}, {}], {duration:80, easing:'ease-out'});
          go(sid);
        }}
        onContextMenu={(e) => {
          if (!m.quick && !home.conversationPins && !assistant(m)) return;
          e.preventDefault();
          if (!ignoreClick.current) menu();
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          ignoreClick.current = false;
          if (e.button !== 0) return;
          cancel();
          const node = e.currentTarget;
          node.setPointerCapture(e.pointerId);
          if (e.pointerType !== 'mouse') node.parentElement!.setAttribute('data-pressing', m.quick ? 'quick' : 'row');
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY,
            row: !!m.quick && rowGesture(node, e.clientX),
            timer: m.quick || home.conversationPins || assistant(m) ? setTimeout(menu, 450) : undefined,
            unsubscribe: onPhoneBackground(() => {
              ignoreClick.current = true;
              cancel();
              node.style.removeProperty('transition');
              node.style.removeProperty('transform');
            }),
          };
        }}
        onPointerMove={(e) => {
          const start = touch.current;
          if (!start || e.pointerId !== start.id) return;
          const dx = start.x - e.clientX;
          const dy = start.y - e.clientY;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
          e.currentTarget.parentElement!.removeAttribute('data-pressing');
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
          <Avatar member={m} activityOrder={m.role === 'worker' ? memberActivity(m).order : undefined} size={nested ? 34 : 43} />
        )}
        <span className="nav-info">
          <span className="nav-title">
            <strong className="clip">{m.name}</strong>
            {m.pinned && <Pin size={13} className="accent" />}
            {nested ? m.title && <small className="clip">{m.title}</small> :
              project && <small className="clip scope-tag project-tag">
                <span className="clip">{project.name}</span><Folders size={13} aria-hidden />
              </small>}
            {m.quick && <small className="clip scope-tag">{tr('独立对话')}</small>}
            {m.archivePending && <small>{tr("待归档")}</small>}
            <Time at={hasDraft(data, sid) ? m.recent?.at : recent.at} short />
          </span>
          <span className="preview">
            <small ref={summary} className={'clip fill' + (hasDraft(data, sid) ? ' accent' : '')}>
              {prefix && <span className={recent.caution ? 'schedule-warning' : 'accent'}>{prefix}</span>}
              {preview}
            </small>
            <Badge count={pending} />
            <Badge count={unread} unread />
          </span>
        </span>
      </button>
      {group && (
        <button type="button" className="project-fold" aria-expanded={group.expanded}
          aria-label={group.expanded ? tr('收起 {0} 的对话', project ? project.name : m.name)
            : tr('展开 {0} 的对话', project ? project.name : m.name)}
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

function MobileAccount() {
  const { data, home, showOffline, open } = useUI();
  const online = !showOffline;
  const { account } = data;
  const status = online ? tr('已连接') : tr('连接中');
  const quick = home.members.filter(m => m.quick && (m.recent || hasDraft(data, m.sessionId))).length;
  const language = locale() === 'en' ? 'English' : '中文';
  return (
    <>
      <div className="mobile-account">
        <button type="button" className="account-device" onClick={() => open({ kind: 'devices' })}
          aria-label={tr('服务器与设备')} aria-description={[account?.name, status].filter(Boolean).join(' · ')}>
          <span className="account-identity">
            <Logo markSize={25} wordHeight={16.5} />
            <small><Smartphone size={12} /><span className="clip">{account?.name || tr('本机')}</span></small>
            {!account?.persistent && <small className="caution">{tr('本机未启用安全存储')}</small>}
          </span>
          <span className="account-link"><i className={online ? 'ok' : ''} />{status}<ChevronRight size={13} /></span>
        </button>
        <MonitorSummary />
      </div>
      <div className="mobile-options">
        <Row icon={History} titleText={tr('独立对话与归档')} aria-label={tr('独立对话与归档')}
          detail={String(quick)} onClick={() => open({ kind: 'history' })} />
        <CacheSettingsLink summary />
        {window.botmeld?.kind==='android' && <UpdateEntry />}
        <Row icon={Settings2} titleText={tr('设置')} aria-label={tr('设置')}
          detail={language} onClick={() => open({ kind: 'settings' })} />
      </div>
      <Swatches layout="mobile" />
    </>
  );
}

// Keep the visible neighbours stable when a recent reply promotes a row.
// The list is keyed by session, so surviving nodes retain their identity.
class MessageRows extends Component<{order: string; children: ReactNode}> {
  private rows = createRef<HTMLDivElement>();
  getSnapshotBeforeUpdate(prev: Readonly<this['props']>) {
    const rows = this.rows.current!;
    const list = rows.parentElement!;
    if (prev.order === this.props.order || list.scrollTop <= 0) return null;
    const top = list.getBoundingClientRect().top;
    const anchors: {row: Element; y: number}[] = [];
    for (const row of rows.children) {
      const box = row.getBoundingClientRect();
      if (box.bottom > top) anchors.push({row, y:box.top});
      if (anchors.length === 3) break;
    }
    return anchors;
  }
  componentDidUpdate(_prev: unknown, _state: unknown, anchors: {row: Element; y: number}[] | null) {
    if (!anchors) return;
    const rows = this.rows.current!;
    const shifts = anchors.filter(a => rows.contains(a.row))
      .map(a => a.row.getBoundingClientRect().top - a.y).sort((a,b) => a-b);
    if (shifts.length) rows.parentElement!.scrollTop += shifts[Math.floor(shifts.length / 2)];
  }
  render() { return <div className="message-rows" ref={this.rows}>{this.props.children}</div>; }
}

export function MobileHome({ tabs, selectPage, overview, active, petPaused }: {
  petPaused:boolean;
  tabs: import('./useNavigation.ts').HomeTabs; selectPage: (p: HomePage) => void;
  overview: RefObject<Overview>; active: boolean;
}) {
  const page = useSyncExternalStore(tabs.subscribe, tabs.current);
  const ui = useUI();
  const { members, home, data, open, go, showProject, client } = ui;
  const update = useUpdateStatus();
  const hasUpdate = update?.next && ['available','downloading','ready'].includes(update.phase);
  const [directory, setDirectory] = useState(false);
  const positions = useRef(new Map<string, number>());
  const deck = useRef<HTMLDivElement>(null);
  const {titlePet} = ui;
  const view = page === 'messages' && directory ? 'directory' : page;
  useHomeRefresh(deck, view, client);
  const navigate = (id: HomePage) => {
    setDirectory(false);
    selectPage(id);
  };
  useLayoutEffect(() => {
    if (page !== 'messages') setDirectory(false);
  }, [page]);
  useLayoutEffect(() => {
    const list = deck.current!.querySelector<HTMLElement>('.mobile-page:not([inert]) > .scroll');
    // All three lists stay mounted. Only the directory replaces a list.
    const saved = positions.current.get(view);
    if (list && saved !== undefined && (view === 'messages' || view === 'directory')) list.scrollTop = saved;
  }, [view]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const foldKey = JSON.stringify(['workerFold', data.account?.instanceId, data.account?.deviceId]);
  const [openWorkers, setOpenWorkers] = useState(() => {
    const saved = localStorage.getItem(foldKey);
    return new Set<string>(saved ? saved.split(',') : []);
  });
  const rows = useMemo(() => mobileConversations(members, home.projects, data.showQuick), [members,home.projects,data.showQuick]);
  const unread = unseen(data.inbox);
  const messageUnread = unread + extraMarks(data.inbox, members);
  const pendingCount = home.counts.total + (data.account?.manage ? home.protectedServices?.pending ?? 0 : 0);
  // A tab change only moves the viewport. Keep the actual lists and their
  // callbacks until data, locale, or local expansion state changes.
  const contents = useMemo(() => pageOrder.map(renderPage), [ui, directory, expanded, openWorkers]);
  const headers = useMemo(() => pageOrder.map(renderHeader), [ui, directory]);
  return (
    <div className="mobile-home" data-page={view}>
      <div className="mobile-deck" ref={deck}>
        {pageOrder.map((id, index) => {
          const key = id === 'messages' && directory ? 'directory' : id;
          return (
            <div className="mobile-page" key={id} inert={id !== page} aria-hidden={id !== page} data-view={key}>
              {(key === 'messages' || key === 'projects') && (
                <span className="pull-indicator" role="status">
                  <LoaderCircle size={18} aria-hidden />
                  <span>{tr('正在刷新')}</span>
                </span>
              )}
              {headers[index]}
              {key === 'messages' && <MessageRail overview={overview} active={active && page === 'messages'} />}
              <div className="scroll" key={key} onScroll={e => positions.current.set(key, e.currentTarget.scrollTop)}>
                {contents[index]}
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
      {!directory && titlePet?.enabled && titlePet.pocket &&
        <PocketPet deck={deck} size={titlePet.pocket.size} tilt={titlePet.pocket.tilt} paused={!active || petPaused || !!data.suspended}/>}
      <div role="navigation" aria-label={tr('主页面')} className="mobile-tabs">
        <span aria-hidden="true" className="mobile-tab-slider" />
        {pageOrder.map((id) => {
          const { name, icon: Glyph } = pages[id];
          return (
            <button
              key={id}
              aria-label={name}
              aria-description={id === 'messages' && messageUnread + pendingCount > 0
                ? messageUnread + tr(' 条未读') + ' · ' + pendingCount + tr(' 项待处理')
                : id==='me' && hasUpdate ? tr('有新版本 {0}',update.next!) : undefined}
              aria-current={id === page ? 'page' : undefined}
              onClick={() => navigate(id)}
            >
              <span className="tab-mark">
                <Glyph size={21} />
                {id==='me' && hasUpdate && <span aria-hidden="true" className="update-dot" />}
                {id === 'messages' && (
                  <Badge count={pendingCount + messageUnread} unread={!pendingCount} />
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
            className="link project-connect"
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
              <MessageRows order={rows.map(r => r.member.sessionId).join(",")}>
                {rows.map(({ member, others }, index) => {
                  const resident = member.scope.kind === 'private';
                  const id = resident ? member.id : member.scope.id;
                  const shown = resident ? openWorkers : expanded;
                  const group = others.length ? {
                    others, expanded: shown.has(id),
                    toggle: () => {
                      const next = new Set(shown);
                      if (!next.delete(id)) next.add(id);
                      if (resident) {
                        localStorage.setItem(foldKey, [...next].join(','));
                        setOpenWorkers(next);
                      } else setExpanded(next);
                    },
                  } : undefined;
                  return (
                    <Fragment key={member.sessionId}>
                      <MobileContact member={member} group={group} afterPins={!member.pinned && rows[index - 1]?.pinned} />
                      {group?.expanded && others.map(m => <MobileContact key={m.sessionId} member={m} nested />)}
                    </Fragment>
                  );
                })}
                {!rows.length && <Empty>{tr('点右上角的加号找助手，或从右下角开始独立对话。')}</Empty>}
              </MessageRows>
            </>
          ))}
        {page === 'projects' && (
          <>
            {home.projects.map(p => (
              <ProjectCard key={p.id} project={p} onOpen={() => showProject(p)} />
            ))}
            {!home.projects.length && (
              <div className="project-empty">
                <Folders size={32} aria-hidden />
                <strong>{tr('创建第一个项目')}</strong>
                <button className="primary" onClick={() => open({ kind: 'newProject' })}>
                  <Plus size={16} />{tr('新建项目')}
                </button>
                {data.account?.manage && <button className="link" onClick={() => open({ kind: 'repositories' })}>
                  {tr('接入已有项目')}
                </button>}
              </div>
            )}
          </>
        )}
        {page === 'me' && <MobileAccount />}
      </>
    );
  }
}

function ProjectCard({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const { home, members, data, memberActivity } = useUI();
  const team = members.filter(m => !m.archived && m.scope.kind === 'project' && m.scope.id === project.id);
  const bots = team.filter(assistant);
  const lead = bots.find(m => m.id === project.coordinatorId);
  const portraits = lead ? [lead, ...bots.filter(m => m !== lead)] : bots;
  const latest = team.reduce((at, m) => Math.max(at, m.recent?.at ?? 0), 0);
  const pending = home.counts.projects[project.id] ?? 0;
  const running = team.filter(m => m.role === 'worker' && memberActivity(m).order === 1).length;
  const sessions = new Set(team.map(m => m.sessionId));
  const unread = unseen(data.inbox.filter(item => sessions.has(item.sessionId))) + extraMarks(data.inbox, bots);
  const state = pending ? 'pending' : running ? 'running' : unread ? 'unread' : 'idle';
  const label = pending ? pending + tr(' 项待处理') : running ? tr('{0} 项运行中', running)
    : unread ? unread + tr(' 条未读') : bots.length + tr(' 位助手');
  return (
    <button className="project-card" onClick={onOpen}>
      <span className="project-heading">
        <span className="mobile-icon" style={{color: project.color}}><ProjectIcon p={project} size={20} /></span>
        <strong className="clip">{project.name}</strong>
        <Time at={latest} short />
        <Badge count={pending} />
        <ChevronRight size={15} aria-hidden />
      </span>
      <span className="project-summary">
        <span className="team-stack" aria-hidden>
          {portraits.slice(0, 4).map(m => <Avatar key={m.id} member={m} size={24} />)}
          {bots.length > 4 && <span className="stack-extra">+{bots.length - 4}</span>}
        </span>
        {lead && <span className="clip" aria-label={tr('协调者') + ' ' + lead.name}>{lead.name}</span>}
        <span className="project-pulse" data-state={state}>{label}</span>
      </span>
    </button>
  );
}
