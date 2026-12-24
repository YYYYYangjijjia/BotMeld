import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, Ellipsis, HardDrive, Menu, PanelRight, Search, Settings2, X } from 'lucide-react';
import { providerName, type Member } from './api.ts';
import { caption, status, useUI } from './context.ts';
import { Avatar, EngineIcon, Icon } from './shared.tsx';
import { tr } from './locale.ts';
import { chatTitle } from './quick.ts';
import { showSheet, useSheetHandle } from './sheet.ts';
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

export function PhoneHeader({ m, route, toggleLeft, toggleRight, controls }: {
  m: Member; route: ReactNode; toggleLeft: () => void; toggleRight: () => void; controls: ReactNode;
}) {
  const { open, showBot, session, pending, data, client, online, navigateBack } = useUI();
  const bot = m.role === 'bot' && !m.quick && !m.direct;
  const menu = useRef<HTMLDialogElement>(null);
  const [visible, show] = useState(false);
  const dismiss = () => show(false);
  const handle = useSheetHandle(menu, dismiss);
  useLayoutEffect(() => {
    if (!visible) return;
    const el = menu.current!;
    showSheet(el);
    return () => el.close();
  }, [visible]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const engine = m.provider ? data.engines?.[m.provider] : data.engine;
  const model = m.model ?? session?.model;
  const modelName = selectedModel(engine, model)?.name ?? model;
  const exhausted = session?.recovery?.category === 'quota';
  const active = !!session?.active;
  const pct = online ? remaining(engine, model) : undefined;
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
  const mood = !online || session?.paused || m.archived || pct === 0 || exhausted ? 'paused' :
    issue ? 'asking' : streaming ? 'done' : session?.active ? 'working' : 'idle';
  return (
    <header className={'chat-head conversation-head phone-head' + (bot ? ' pet-head' : '')}>
      <div className="head-tools">
        <Icon label={tr('返回')} icon={ChevronLeft} size={25} onClick={navigateBack} />
        {bot && issue && <button className="phone-attention" onClick={() => open({kind:'issue', issue})}>
          {approvals.length ? tr('待审批 {0}', approvals.length) : tr('待回复 {0}', questions.length)}
        </button>}
      </div>
      <div className="identity">
        <h1 className="chat-name">
          <button className="who" aria-description={caption(m) + ' · ' + status(m, session)}
            aria-label={bot ? tr('查看 ') + m.name + tr(' 的工作') : tr('管理 ') + chatTitle(m)}
            onPointerDown={e => {
              cancel(); held.current = false;
              if (bot && e.button === 0) timer.current = setTimeout(hold, 480);
            }}
            onContextMenu={e => { if (bot) { e.preventDefault(); hold(); } }}
            onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
            onClick={e => {
              if (!held.current || !e.detail) bot ? showBot(m) : settings();
              held.current = false;
            }}>
            {!m.quick && <Avatar member={m} size={bot ? 44 : 27} mood={mood}
              prop={bot && working && mood === 'idle' ? 'book' : undefined} />}
            <span className="clip phone-name">{chatTitle(m)}</span>
          </button>
        </h1>
        {bot && route && <div className="route-line">{route}</div>}
        {m.role === 'worker' && <small className="clip">{status(m, session)}</small>}
      </div>
      <div className="head-tools">
        <Balance provider={m.provider} model={modelName} pct={online && exhausted ? 0 : pct} />
        <Icon label={tr('更多会话操作')} icon={Ellipsis} size={22}
          onClick={() => show(true)} />
      </div>
      {visible && <dialog onClose={dismiss} className="sheet phone-options" ref={menu} aria-label={tr('更多会话操作')}
        onKeyDown={e => e.stopPropagation()}
        onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
        <header {...handle}><strong className="clip">{m.name}</strong><span className="fill" />
          <Icon icon={X} label={tr('收起菜单')} onClick={dismiss} /></header>
        <div className="sheet-body scroll" onClick={e => { if ((e.target as Element).closest('button')) dismiss(); }}>
          {controls}
          <button onClick={() => open({ kind: 'search' })}><Search />{tr('搜索')}</button>
          <button onClick={settings}><Settings2 />{m.quick ? tr('管理独立对话') : tr('成员设置')}</button>
          {(client.history.persistent || client.api.platform.previewCache) &&
            <button onClick={() => open({ kind: 'localCache', sid: m.sessionId })}><HardDrive />{tr('本机缓存')}</button>}
          <button onClick={toggleRight}><PanelRight />{tr('切换工作栏')}</button>
          <button onClick={toggleLeft}><Menu />{tr('打开导航')}</button>
        </div>
      </dialog>}
    </header>
  );
}
