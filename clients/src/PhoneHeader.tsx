import { sessionNotices } from './timeline.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, Ellipsis, HardDrive, Search, Settings2 } from 'lucide-react';
import { providerName, type Member } from './api.ts';
import { caption, hasConversationRail, requestOrigin, useUI } from './context.ts';
import { Avatar, EngineIcon, Icon } from './shared.tsx';
import { tr } from './locale.ts';
import { chatTitle } from './quick.ts';
import { backdrop, sheetPortal, useLocalSheet } from './sheet.ts';
import { remaining, selectedModel } from './quota.ts';

export function Balance({ provider, pct, model, usageOnly }: {
  provider: Member['provider']; pct?: number; model?: string; usageOnly?: boolean;
}) {
  const { open } = useUI();
  const label = providerName(provider);
  const name = pct == null ? tr('额度未知') : !pct ? tr('额度已耗尽') : pct + '%';
  return (
    <button className={usageOnly ? 'rail-balance' : 'phone-balance'}
      aria-label={usageOnly ? tr('查看 {0} 额度', label) : tr('查看 {0} 模型与额度', label)}
      aria-description={[label, model, name].filter(Boolean).join(' · ')}
      data-level={pct == null ? 'unknown' : pct < 10 ? 'low' : pct <= 30 ? 'watch' : 'normal'}
      onClick={() => open(usageOnly ? { kind: 'engine', usageOnly, provider } : { kind: 'engine' })}>
      <span>
        <svg viewBox="0 0 28 28" aria-hidden>
          <circle cx="14" cy="14" r="12" stroke="var(--line2)" />
          {pct != null && <circle cx="14" cy="14" r="12" pathLength={100} stroke="currentColor"
            strokeDasharray={pct + ' 100'} transform="rotate(-90 14 14)" />}
        </svg>
        <EngineIcon provider={provider} size={14} />
      </span>
      {pct == null ? '—' : pct + '%'}
    </button>
  );
}

export function PhoneHeader({ m, route, controls }: {
  m: Member; route: ReactNode; controls: ReactNode;
}) {
  const { home, open, openRail, session, pending, memberActivity, data, client, online, showOffline, navigateBack } = useUI();
  const rail = hasConversationRail(home, m);
  const activity = memberActivity(m);
  const bot = m.role === 'bot' && rail;
  const menu = useRef<HTMLDialogElement>(null);
  const [visible, show] = useState(false);
  const dismiss = useLocalSheet(menu, visible);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const engine = m.provider ? data.engines?.[m.provider] : data.engine;
  const model = m.model ?? session?.model;
  const modelName = selectedModel(engine, model)?.name ?? model;
  const exhausted = session?.recovery?.category === 'quota';
  const active = !!session?.active;
  const pct = !showOffline ? remaining(engine, model) : undefined;
  useEffect(() => {
    if (!online || (active && engine)) return;
    // Recheck on return to the foreground and after a turn. The client
    // coalesces these with the initial load and with the model sheet.
    const check = () => {
      if (!document.hidden) void client.inspect(m.provider, 60_000).catch(() => {
        // The model sheet also has a manual retry.
      });
    };
    check();
    const interval = setInterval(check, 5 * 60_000);
    return () => clearInterval(interval);
  }, [online, client, m.provider, active, !!engine]);
  const questions = pending.filter(i => i.path.includes(m.sessionId));
  const approvals = questions.filter(i => i.request.kind === 'approval');
  const issue = approvals[0] ?? questions[0];
  const notices = sessionNotices(data.inbox, m.sessionId).length;
  const working = data.desk?.current.some(t => t.ownerId === m.id && t.status === 'running');
  const profile = () => open({ kind: 'profile', member: m });
  const settings = () => m.quick ? open({ kind: 'quick', sessionId: m.sessionId }) : profile();
  const hold = () => {
    cancel();
    if (!held.current) {
      held.current = true;
      profile();
    }
  };
  const streaming = data.timeline?.messages.at(-1)?.status === 'streaming';
  const mood = showOffline || session?.paused || m.archived || pct === 0 || exhausted ? 'paused' :
    issue || activity.order === 0 ? 'asking' : streaming ? 'done' : activity.order === 1 ? 'working' : 'idle';
  return (
    <header className={'chat-head conversation-head phone-head' + (bot ? ' pet-head' : '')}>
      <div className="head-tools">
        <Icon label={tr('返回')} icon={ChevronLeft} size={25} onClick={navigateBack} />
        {rail && issue && <button className="phone-attention"
          aria-description={requestOrigin(home, issue).chain}
          onClick={() => questions.length > 1 ? openRail() : open({kind:'issue', issue})}>
          {approvals.length && approvals.length !== questions.length ? tr('待处理 {0}',questions.length)
            : approvals.length ? tr('待审批 {0}', approvals.length) : tr('待回复 {0}', questions.length)}
        </button>}
        {!(rail && issue) && notices > 0 && <button className="phone-attention"
          aria-haspopup="dialog" onClick={() => open({kind:'inbox', sessionId:m.sessionId})}>
          {tr('提醒 {0}', notices)}
        </button>}
      </div>
      <div className="identity">
        <h1 className="chat-name">
          <button className="who" aria-description={caption(m) + ' · ' + activity.status}
            aria-label={rail ? tr('查看 ') + m.name + tr(' 的工作') : tr('管理 ') + chatTitle(m)}
            onPointerDown={e => {
              cancel(); held.current = false;
              if (rail && e.button === 0) timer.current = setTimeout(hold, 480);
            }}
            onContextMenu={e => { if (rail) { e.preventDefault(); hold(); } }}
            onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
            onClick={e => {
              if (!held.current || !e.detail) rail ? openRail() : settings();
              held.current = false;
            }}>
            {!m.quick && <Avatar member={m} size={bot ? 44 : 27} mood={mood}
              prop={bot && working && mood === 'idle' ? 'book' : undefined} />}
            <span className="clip phone-name">{chatTitle(m)}</span>
          </button>
        </h1>
        {bot && route && <div className="route-line">{route}</div>}
        {m.role === 'worker' && <small className="clip">{activity.status}</small>}
      </div>
      <div className="head-tools">
        <Balance provider={m.provider} model={modelName} pct={!showOffline && exhausted ? 0 : pct} />
        <Icon label={tr('更多会话操作')} icon={Ellipsis} size={22}
          onClick={() => show(true)} />
      </div>
      {visible && sheetPortal(<dialog onClose={() => show(false)} className="sheet phone-options" data-tier="sm" ref={menu} aria-label={tr('更多会话操作')}
        onKeyDown={e => e.stopPropagation()}
        onClick={e => { if (backdrop(e)) dismiss(); }}>
        <header aria-hidden />
        <div className="sheet-body scroll" onClick={e => { if ((e.target as Element).closest('button')) dismiss(); }}>
          {controls}
          <button onClick={() => open({ kind: 'search', sessionId: m.sessionId })}><Search />{tr('搜索')}</button>
          <button onClick={settings}><Settings2 />{m.quick ? tr('管理独立对话') : tr('成员设置')}</button>
          {(client.history.persistent || client.api.platform.previewCache) &&
            <button onClick={() => open({ kind: 'localCache', sid: m.sessionId })}><HardDrive />{tr('本机缓存')}</button>}
        </div>
        <button className="cancel-options" onClick={dismiss}>{tr('取消')}</button>
      </dialog>)}
    </header>
  );
}
