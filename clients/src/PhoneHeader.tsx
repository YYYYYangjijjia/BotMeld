import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, CodeXml, Ellipsis, Menu, Orbit, PanelRight, Search, Settings2, Sparkles, X } from 'lucide-react';
import { providerName, type Engine, type Member } from './api.ts';
import { caption, status, useUI } from './context.ts';
import { Avatar, Icon } from './shared.tsx';
import { tr } from './locale.ts';

// A provider may return multiple unrelated pools. Never use the first pool
// for a different model or show a percentage from an expired measurement.
export function remaining(engine: Engine | undefined, model?: string) {
  const groups = engine?.groups;
  const group = groups?.length === 1 ? groups[0] :
    groups?.find(g => g.label.toLowerCase() === model?.toLowerCase());
  const quota = groups?.length ? group : engine?.quota;
  const values = [quota?.primary, quota?.secondary].flatMap(q =>
    q && (q.resetsAt == null || q.resetsAt * 1000 > Date.now()) && q.remainingPercent >= 0 && q.remainingPercent <= 100
      ? [q.remainingPercent] : []);
  return values[0];
}

function Balance({ m, pct }: { m: Member; pct?: number }) {
  const { open } = useUI();
  const Glyph = m.provider === 'claude' ? Sparkles : m.provider === 'antigravity' ? Orbit : CodeXml;
  const label = providerName(m.provider);
  const name = pct == null ? tr('额度未知') : !pct ? tr('额度已耗尽') : pct + '%';
  return (
    <button className="phone-balance" aria-label={tr('查看 {0} 模型与额度', label)}
      aria-description={name} title={label + ' · ' + name}
      data-level={pct == null ? 'unknown' : pct < 10 ? 'low' : pct <= 30 ? 'watch' : 'normal'}
      onClick={() => open({ kind: 'engine' })}>
      <span>
        <svg viewBox="0 0 28 28" aria-hidden>
          <circle cx="14" cy="14" r="12" stroke="var(--line2)" />
          {pct != null && <circle cx="14" cy="14" r="12" pathLength={100} stroke="currentColor"
            strokeDasharray={pct + ' 100'} transform="rotate(-90 14 14)" />}
        </svg>
        <Glyph size={14} aria-hidden />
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
  useLayoutEffect(() => {
    if (visible) menu.current?.showModal();
  }, [visible]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const engine = m.provider ? data.engines?.[m.provider] : data.engine;
  const exhausted = session?.recovery?.category === 'quota' || engine?.quota?.secondary?.remainingPercent === 0 &&
    (!engine.quota.secondary.resetsAt || engine.quota.secondary.resetsAt * 1000 > Date.now());
  const pct = online ? remaining(engine, m.model ?? session?.model) : undefined;
  useEffect(() => {
    if (online && m.provider && !engine) void client.inspect(m.provider).catch(() => {
      // Keep the unknown indicator. The detail view offers a retry.
    });
  }, [online, client, m.provider, engine]);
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
          <button className="who" title={caption(m) + ' · ' + status(m, session)}
            aria-label={bot ? tr('查看 ') + m.name + tr(' 的工作') : tr('管理 ') + m.name}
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
            <span className="clip phone-name">{m.name}</span>
          </button>
        </h1>
        {bot && route && <div className="route-line">{route}</div>}
        {m.role === 'worker' && <small className="clip">{status(m, session)}</small>}
      </div>
      <div className="head-tools">
        <Balance m={m} pct={online && exhausted ? 0 : pct} />
        <Icon label={tr('更多会话操作')} icon={Ellipsis} size={22}
          onClick={() => show(true)} />
      </div>
      {visible && <dialog onClose={() => show(false)} className="sheet phone-options" ref={menu} aria-label={tr('更多会话操作')}
        onKeyDown={e => e.stopPropagation()}
        onClick={e => { if (e.target === e.currentTarget || (e.target as Element).closest('button')) menu.current?.close(); }}>
        <header><strong className="clip">{m.name}</strong><span className="fill" />
          <Icon icon={X} label={tr('收起菜单')} /></header>
        <div className="sheet-body scroll">
          {controls}
          <button onClick={() => open({ kind: 'search' })}><Search />{tr('搜索')}</button>
          <button onClick={settings}><Settings2 />{m.quick ? tr('管理独立对话') : tr('成员设置')}</button>
          <button onClick={toggleRight}><PanelRight />{tr('切换工作栏')}</button>
          <button onClick={toggleLeft}><Menu />{tr('打开导航')}</button>
        </div>
      </dialog>}
    </header>
  );
}
