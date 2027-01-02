import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Overview } from './usePhoneSwipe.ts';
import { Activity } from 'lucide-react';
import { chatProviders } from './api.ts';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { PhonePins } from './Monitors.tsx';
import { Balance } from './PhoneHeader.tsx';
import { remaining } from './quota.ts';
import { localMinute, useLocalMinute } from './localMinute.ts';
import './messageRail.css';

const PinnedMonitors = memo(PhonePins);
const defaultProvider = [undefined] as const;

function RailBalances({ active }: { active: boolean }) {
  const { home, data, client, online, showOffline } = useUI();
  const providers = home.chatEngines ? chatProviders : defaultProvider;
  const now = useLocalMinute(active);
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
    // A fresh reading can update the whole workspace. Let the Android
    // panel settle first and skip this read if it is immediately closed.
    const delay = window.botmeld?.kind === 'android' &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const initial = delay ? window.setTimeout(refresh, 300) : undefined;
    if (!delay) refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, client, providers, online]);
  return (
    <div className="rail-balances">
      <time dateTime={now.toISOString()}>{localMinute(now)}</time>
      <div className="rail-engines">
        {providers.map(provider => {
          const engine = provider ? data.engines?.[provider] : data.engine;
          return <Balance key={provider ?? 'codex'} provider={provider} usageOnly
            pct={!showOffline ? remaining(engine, undefined, now.getTime()) : undefined} />;
        })}
      </div>
    </div>
  );
}

export function MessageRail({ overview, active }: { overview: RefObject<Overview>; active: boolean }) {
  const [open, setOpen] = useState(() => overview.current.open);
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const home = rail.current!.closest<HTMLElement>('.mobile-home')!;
    const state = overview.current;
    state.setOpen = setOpen;
    state.open = open;
    home.toggleAttribute('data-overview', open);
    return () => {
      delete state.setOpen;
      home.removeAttribute('data-overview');
    };
  }, [open, overview]);
  useLayoutEffect(() => {
    const panel = rail.current!;
    const list = panel.closest<HTMLElement>('.mobile-page')!.querySelector<HTMLElement>(':scope > .scroll')!;
    const inbox = list.querySelector<HTMLElement>('.mobile-inbox')!;
    // Track only the visible part of the inbox. The rail has its own scroll
    // range so a long pin list can never move the conversation being read.
    const linked = window.botmeld?.kind === 'android' && CSS.supports('timeline-scope: --inbox') &&
      CSS.supports('animation-range: 0px 10px') && CSS.supports('animation-composition: add');
    const track = linked ? panel.parentElement! : panel;
    let top = 0, height = 0, last = -1;
    const align = () => {
      const visible = Math.max(0, height - Math.max(0, list.scrollTop));
      if (top + visible === last) return;
      last = top + visible;
      panel.style.top = last + 'px';
    };
    const measure = () => {
      // Keep the last usable geometry across layout changes.
      if (!inbox.offsetWidth) return;
      // Let CSS follow the viewport immediately. Only the insets and any
      // non-overlay scrollbar need measuring.
      track.style.setProperty('--list-insets', list.offsetWidth - inbox.offsetWidth + 'px');
      top = list.offsetTop + inbox.offsetTop;
      height = list.querySelector<HTMLElement>('.message-rows')!.offsetTop - inbox.offsetTop;
      if (linked) {
        track.style.top = top + 'px';
        track.style.setProperty('--inbox-height', height + 'px');
      } else align();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(inbox);
    observer.observe(list);
    if (!linked) list.addEventListener('scroll', align, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', align);
    };
  }, []);
  return (
    <>
      <button className="rail-toggle" aria-label={tr('状态概览')} aria-expanded={open} aria-controls="message-rail" onClick={() => setOpen(!open)}>
        <Activity size={16} aria-hidden />
      </button>
      <div className="message-rail-track">
        <div className="message-rail" id="message-rail" role="region" aria-label={tr('状态概览')}
          ref={rail} inert={!open} aria-hidden={!open}>
          <PinnedMonitors />
          <RailBalances active={active && open} />
        </div>
      </div>
    </>
  );
}
