import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { chatProviders } from './api.ts';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { PhonePins } from './Monitors.tsx';
import { Balance } from './PhoneHeader.tsx';
import { remaining } from './quota.ts';
import './messageRail.css';

const two = (n: number) => String(n).padStart(2, '0');
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const defaultProvider = [undefined] as const;

function RailBalances({ active }: { active: boolean }) {
  const { home, data, client, online } = useUI();
  const providers = home.chatEngines ? chatProviders : defaultProvider;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: number;
    const tick = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const time = new Date();
      setNow(time);
      timer = window.setTimeout(tick, 60000 - time.getTime() % 60000);
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active]);
  useEffect(() => {
    if (!active || !online) return;
    const refresh = () => {
      if (document.hidden) return;
      for (const provider of providers) {
        void client.inspect(provider, 60_000).catch(() => {
          // Missing readings stay unknown. The existing detail page offers retry.
        });
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, client, providers, online]);
  return (
    <div className="rail-balances">
      <time dateTime={now.toISOString()}>
        {now.getFullYear()}.{two(now.getMonth() + 1)}.{two(now.getDate())} {two(now.getHours())}:{two(now.getMinutes())} {days[now.getDay()]}
      </time>
      <div className="rail-engines">
        {providers.map(provider => {
          const engine = provider ? data.engines?.[provider] : data.engine;
          return <Balance key={provider ?? 'codex'} provider={provider} usageOnly
            pct={online ? remaining(engine, undefined, now.getTime()) : undefined} />;
        })}
      </div>
    </div>
  );
}

export function MessageRail({ open, active, toggle }: { open: boolean; active: boolean; toggle: () => void }) {
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = rail.current!;
    const list = panel.parentElement!.querySelector<HTMLElement>(':scope > .scroll')!;
    const inbox = list.querySelector<HTMLElement>('.mobile-inbox')!;
    // Track only the visible part of the inbox. The rail has its own scroll
    // range so a long pin list can never move the conversation being read.
    let top = 0, height = 0;
    const align = () => {
      const visible = Math.max(0, height - Math.max(0, list.scrollTop));
      panel.style.top = top + visible + 'px';
    };
    const measure = () => {
      // Use the actual content width, including any space lost to a scrollbar.
      panel.style.setProperty('--available', inbox.offsetWidth + 'px');
      top = list.offsetTop + inbox.offsetTop;
      height = list.querySelector<HTMLElement>('.message-rows')!.offsetTop - inbox.offsetTop;
      align();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(inbox);
    observer.observe(list);
    list.addEventListener('scroll', align, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', align);
    };
  }, []);
  return (
    <>
      <button className="rail-toggle" aria-label={tr('状态概览')} aria-expanded={open} aria-controls="message-rail" onClick={toggle}>
        <Activity size={16} aria-hidden />
      </button>
      <div className="message-rail" id="message-rail" role="region" aria-label={tr('状态概览')}
        ref={rail} inert={!open} aria-hidden={!open}>
        <PhonePins />
        <RailBalances active={active} />
      </div>
    </>
  );
}
