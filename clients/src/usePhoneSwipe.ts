import { useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from 'react';
import type { Client } from './client.ts';
import type { HomePage } from './context.ts';

export const pageOrder: HomePage[] = ['messages', 'projects', 'me'];

// Capacitor supplies pause on iOS. A browser can instead hide the document
// or put it into the page cache without delivering another pointer event.
export function onPhoneBackground(cancel: () => void) {
  const visibility = () => { if (document.hidden) cancel(); };
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('pause', cancel);
  window.addEventListener('pagehide', cancel);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('pause', cancel);
    window.removeEventListener('pagehide', cancel);
  };
}

// Keep the trailing actions of an independent conversation separate from page swipes.
export function rowGesture(row: Element, x: number) {
  return (
    !!row.closest('.mobile-contact.revealed') ||
    (row.hasAttribute('data-quick') && row.getBoundingClientRect().right - x <= 64)
  );
}

// Use the same dividing line for pull-to-refresh and page swipes.
export const verticalPan = (dx: number, dy: number) => Math.abs(dy) > Math.abs(dx) * 1.2;
export const horizontalPan = (dx: number, dy: number) => Math.abs(dx) >= 8 && !verticalPan(dx, dy);

// Vertical native scrolling cancels pointer events in WKWebView. Claim only
// the initial downward touch at the top. Leave taps, pinches, horizontal
// swipes and scrolls started further down to their existing handlers.
export function useHomeRefresh(deck: RefObject<HTMLDivElement | null>, view: HomePage | 'directory', client: Client) {
  useLayoutEffect(() => {
    if (view !== 'messages' && view !== 'projects') return;
    const page = deck.current!.querySelector<HTMLElement>('.mobile-page:not([inert])')!;
    const list = page.querySelector<HTMLElement>('.scroll')!;
    let start: Touch | undefined;
    let pending: Promise<void> | undefined;
    const reset = () => {
      start = undefined;
      pending = undefined;
      delete page.dataset.pull;
      page.style.removeProperty('--pull');
      page.style.removeProperty('--pull-ratio');
      page.removeAttribute('aria-busy');
    };
    const cancel = () => {
      if (!pending) reset();
    };
    const begin = (event: TouchEvent) => {
      cancel();
      if (pending || event.touches.length !== 1 || list.scrollTop > 0 ||
        (event.target as Element).closest('input,textarea,select,.mobile-new,.swipe-buttons,.revealed,header button,.message-rail')) return;
      start = event.touches[0];
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1 || !event.cancelable || page.closest('[data-drag]') ||
        document.querySelector('dialog[open]')) return cancel();
      const dy = event.touches[0].clientY - start.clientY;
      const dx = Math.abs(event.touches[0].clientX - start.clientX);
      if (!page.dataset.pull) {
        if (Math.max(dx, Math.abs(dy)) < 6) return;
        if (!verticalPan(dx, dy) || dy <= 0 || list.scrollTop > 0) return cancel();
      }
      event.preventDefault();
      // Diminishing travel keeps even a long pull close to the top edge.
      const distance = 86 * (1 - Math.exp(-Math.max(0, dy) / 110));
      page.dataset.pull = distance >= 46 ? 'ready' : 'drag';
      page.style.setProperty('--pull', distance + 'px');
      page.style.setProperty('--pull-ratio', String(Math.min(1, distance / 46)));
    };
    const end = (event: TouchEvent) => {
      if (!start) return;
      start = undefined;
      if (page.dataset.pull && event.cancelable) event.preventDefault();
      if (page.dataset.pull !== 'ready' || document.querySelector('dialog[open]')) return cancel();
      page.dataset.pull = 'busy';
      page.setAttribute('aria-busy', 'true');
      page.style.removeProperty('--pull');
      page.style.removeProperty('--pull-ratio');
      const sync = pending = client.refreshHome();
      void sync.finally(() => { if (pending === sync) reset(); });
    };
    page.addEventListener('touchstart', begin, {passive:true});
    page.addEventListener('touchmove', move, {passive:false});
    page.addEventListener('touchend', end, {passive:false});
    page.addEventListener('touchcancel', cancel);
    const unsubscribe = onPhoneBackground(reset);
    window.addEventListener('resize', cancel);
    return () => {
      unsubscribe();
      reset();
      window.removeEventListener('resize', cancel);
      page.removeEventListener('touchstart', begin);
      page.removeEventListener('touchmove', move);
      page.removeEventListener('touchend', end);
      page.removeEventListener('touchcancel', cancel);
    };
  }, [client, deck, view]);
}

// The rail owns the open state. Re-rendering the workspace on pointerup
// would put the entire contact list between the last drag and the settle.
export type Overview = { open: boolean; setOpen?: (open: boolean) => void };

type Drag = {
  root: HTMLElement;
  id: number;
  x: number;
  y: number;
  width: number;
  viewport: number;
  deck: HTMLElement;
  layers?: HTMLElement[];
  carry: number;
  nav: HTMLElement;
  shade: HTMLElement;
  sign: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  rail?: {rows: HTMLElement; parts: HTMLElement[]; start: number};
  mode?: 'overview' | 'close' | 'edge' | HomePage;
};

export function usePhoneSwipe(
  workspace: RefObject<HTMLDivElement | null>,
  tabs: import('./useNavigation.ts').HomeTabs | undefined,
  drawer: boolean,
  select: (page: HomePage) => void,
  toggle: () => void,
) {
  const drag = useRef<Drag>(undefined);
  const swiped = useRef(false);
  const overview = useRef<Overview>({open: false});
  function clearRail(s: Drag) {
    if (!s.rail) return;
    s.rail.rows.style.removeProperty('--row-progress');
    for (const part of s.rail.parts) part.style.removeProperty('--rail-progress');
    delete s.rail;
  }
  function reset() {
    const s = drag.current;
    if (!s) return;
    clearRail(s);
    delete s.root.dataset.drag;
    s.layers?.forEach(el => el.style.removeProperty('--swipe'));
    s.deck.style.removeProperty('--overview');
    s.shade.style.removeProperty('--shade');
    s.nav.style.removeProperty('--drawer-x');
    drag.current = undefined;
  }
  function finish(id: number, time: number, x?: number) {
    const s = drag.current;
    if (!s || s.id !== id) return;
    reset();
    if (!tabs || !s.mode || s.mode === 'edge' || document.hidden || document.querySelector('dialog[open]')) return;
    // Cancel/lost-capture can report (0, 0). Settle from the last tracked
    // position, never from those coordinates or a timeout while holding.
    const distance = (s.mode === 'close' ? -1 : s.sign) * ((x ?? s.lastX) - s.x);
    const speed = time - s.lastTime <= 90 ? s.sign * s.velocity : 0;
    const threshold = s.mode === 'close' ? 40 : Math.min(48, s.viewport * .1);
    const commit = distance >= 16 && (speed > .38 || distance >= threshold);
    if (!commit) return;
    if (s.mode === 'overview') overview.current.setOpen?.(s.sign > 0);
    else if (s.mode === 'close') toggle();
    else select(s.mode);
  }
  useLayoutEffect(() => {
    if (!tabs) return;
    const root = workspace.current!;
    // A pan-y scroller may take over a diagonal drag and cancel pointer
    // events. Reserve only deliberate single-finger horizontal gestures.
    const move = (e: TouchEvent) => {
      const s = drag.current;
      if (!s || !e.cancelable || e.touches.length !== 1) return;
      const finger = e.touches[0];
      if (s.mode || horizontalPan(finger.clientX - s.x, finger.clientY - s.y))
        e.preventDefault();
    };
    root.addEventListener('touchmove', move, { passive: false });
    const cancel = () => reset();
    const unsubscribe = onPhoneBackground(cancel);
    window.addEventListener('blur', cancel);
    return () => {
      unsubscribe();
      reset();
      root.removeEventListener('touchmove', move);
      window.removeEventListener('blur', cancel);
    };
  }, [workspace, tabs, drawer]);

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerDownCapture(e) {
      if (!e.isPrimary) return;
      reset();
      swiped.current = false;
      const el = e.target as Element;
      if (
        !tabs ||
        e.button !== 0 ||
        el.closest('input,textarea,select,.swipe-buttons,.pocket-touch,.mobile-tabs,.swatches,[role="slider"]')
      )
        return;
      if (!el.closest(drawer ? 'nav.left,.scrim' : '.mobile-home')) return;
      const row = el.closest('.mobile-record');
      if (row && rowGesture(row, e.clientX)) return;
      const root = e.currentTarget;
      const nav = root.querySelector<HTMLElement>('nav.left')!;
      drag.current = {
        root,
        nav,
        deck: root.querySelector<HTMLElement>('.mobile-home')!,
        shade: root.querySelector<HTMLElement>('.scrim')!,
        sign: 1,
        carry: 0,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        lastX: e.clientX,
        lastTime: e.timeStamp,
        velocity: 0,
        width: nav.clientWidth,
        viewport: root.clientWidth,
      };
    },
    onPointerMoveCapture(e) {
      const s = drag.current;
      const page = tabs?.current();
      if (!page || !s || s.id !== e.pointerId) return;
      const dx = e.clientX - s.x;
      if (!s.mode) {
        const dy = e.clientY - s.y;
        if (!horizontalPan(dx, dy)) {
          // Give a curved thumb stroke room to turn before ruling out a swipe.
          if (Math.abs(dy) >= 18) reset();
          return;
        }
        swiped.current = true;
        s.root.setPointerCapture(s.id);
        if (!drawer) {
          // A second swipe may catch a tap or a previous release part-way
          // through its transition. Sample before data-drag cancels it.
          s.layers = Array.from(s.deck.querySelectorAll<HTMLElement>('.mobile-deck, .mobile-tab-slider'));
          const strip = s.layers[0].getBoundingClientRect();
          const offset = strip.left - s.deck.getBoundingClientRect().left + pageOrder.indexOf(page) * strip.width;
          if (Math.abs(offset) > .5 && strip.width) s.carry = offset / strip.width;
        }
      }
      // Lock the axis, not the initial direction. Crossing the starting
      // point can switch between the rail and Projects in the same drag.
      if (!s.mode || dx * s.sign < 0) {
        clearRail(s);
        s.sign = dx > 0 ? 1 : -1;
        s.layers?.forEach(el => el.style.removeProperty('--swipe'));
        s.deck.style.removeProperty('--overview');
        if (drawer) s.mode = 'close';
        else if (!s.carry && s.deck.dataset.page === 'messages' && (dx > 0 || overview.current.open)) {
          // Use the same distance as the rendered column, including its gutter.
          s.mode = 'overview';
          const panel = s.deck.querySelector<HTMLElement>('.message-rail')!;
          s.width = panel.offsetWidth + 11;
          if (window.botmeld?.kind === 'android') {
            // Pick up the visible position if the previous transition is still running.
            const page = panel.closest<HTMLElement>('.mobile-page')!;
            const start = parseFloat(getComputedStyle(panel).getPropertyValue('--rail-progress'));
            // Take ownership of both columns together. A running transition
            // can otherwise override the new drag's first inline style.
            const rows = page.querySelector<HTMLElement>('.message-rows')!;
            const tags = rows.querySelectorAll<HTMLElement>('.project-tag, .project-fold, .nested .nav-title small');
            const parts = [panel, ...tags];
            if (start > 0 && start < 1) {
              // Snapshot before cancelling so we only read computed styles once.
              const transitions = [rows, ...parts].flatMap(el => el.getAnimations());
              for (const a of transitions) {
                if (a instanceof CSSTransition &&
                  (a.transitionProperty === '--rail-progress' || a.transitionProperty === '--row-progress')) a.cancel();
              }
            }
            s.rail = {rows, parts, start};
          }
        } else {
          s.mode = pageOrder[pageOrder.indexOf(page) - s.sign] ?? 'edge';
          s.width = s.root.clientWidth;
        }
        s.root.dataset.drag = s.mode;
      }
      const dt = e.timeStamp - s.lastTime;
      if (dt > 0) {
        const speed = (e.clientX - s.lastX) / dt;
        s.velocity = dt > 90 ? speed : speed * 0.7 + s.velocity * 0.3;
      }
      s.lastX = e.clientX;
      s.lastTime = e.timeStamp;
      const offset = Math.max(-s.width, Math.min(s.width, dx));
      if (s.mode === 'overview') {
        const rail = s.rail;
        const progress = Math.max(0, Math.min(1, (rail?.start ?? Number(overview.current.open)) + dx / s.width));
        if (rail) {
          // Pointer events already run before paint. Write only the elements
          // that fold, without invalidating all avatars or dropping the last
          // movement when pointerup arrives before the next animation frame.
          const value = String(progress);
          rail.rows.style.setProperty('--row-progress', value);
          for (const part of rail.parts) part.style.setProperty('--rail-progress', value);
        } else s.deck.style.setProperty('--overview', String(progress));
      } else if (s.mode === 'close') {
        const remaining = s.width + Math.min(0, offset);
        s.nav.style.setProperty('--drawer-x', remaining + 'px');
        s.shade.style.setProperty('--shade', String(remaining / s.width));
      } else if (s.mode !== 'edge' || s.carry) {
        const index = pageOrder.indexOf(page);
        const progress = String(Math.max(index - pageOrder.length + 1, Math.min(index, s.carry + offset / s.width)));
        s.layers!.forEach(el => el.style.setProperty('--swipe', progress));
      }
    },
    onPointerUpCapture(e) {
      finish(e.pointerId, e.timeStamp, e.clientX);
    },
    onPointerCancelCapture(e) {
      finish(e.pointerId, e.timeStamp);
    },
    onLostPointerCapture(e) {
      // Ignore the row losing its capture to the workspace.
      if (e.target === e.currentTarget) finish(e.pointerId, e.timeStamp);
    },
    onTouchEndCapture(e) {
      if (swiped.current && e.cancelable) e.preventDefault();
    },
    onClickCapture(e) {
      if (swiped.current && e.detail) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
  return { handlers, overview };
}
