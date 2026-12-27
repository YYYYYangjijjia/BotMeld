import { useLayoutEffect, useRef, useState, type HTMLAttributes, type RefObject } from 'react';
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

type Drag = {
  root: HTMLElement;
  id: number;
  x: number;
  y: number;
  width: number;
  deck: HTMLElement;
  nav: HTMLElement;
  shade: HTMLElement;
  sign: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  layers?: {panel: HTMLElement; rows: HTMLElement; progress: number};
  mode?: 'overview' | 'close' | 'edge' | HomePage;
};

export function usePhoneSwipe(
  workspace: RefObject<HTMLDivElement | null>,
  page: HomePage | undefined,
  drawer: boolean,
  select: (page: HomePage) => void,
  toggle: () => void,
) {
  const drag = useRef<Drag>(undefined);
  const swiped = useRef(false);
  const [overview, setOverview] = useState(false);
  const settling = useRef<Animation[]>([]);
  function clearLayers(s: Drag) {
    if (!s.layers) return;
    s.layers.panel.style.removeProperty('opacity');
    s.layers.panel.style.removeProperty('transform');
    s.layers.rows.style.removeProperty('transform');
    delete s.layers;
  }
  function reset() {
    const s = drag.current;
    if (!s) return;
    clearLayers(s);
    delete s.root.dataset.drag;
    s.deck.style.removeProperty('--swipe');
    s.deck.style.removeProperty('--overview');
    s.shade.style.removeProperty('--shade');
    s.nav.style.removeProperty('--drawer-x');
    drag.current = undefined;
  }
  function finish(id: number, time: number, x?: number) {
    const s = drag.current;
    if (!s || s.id !== id) return;
    const layers = s.layers;
    reset();
    if (!page || !s.mode || s.mode === 'edge' || document.hidden || document.querySelector('dialog[open]')) return;
    // Cancel/lost-capture can report (0, 0). Settle from the last tracked
    // position, never from those coordinates or a timeout while holding.
    const distance = (s.mode === 'close' ? -1 : s.sign) * ((x ?? s.lastX) - s.x);
    const speed = time - s.lastTime <= 90 ? s.sign * s.velocity : 0;
    const threshold = s.mode === 'close' ? 40 : Math.min(48, s.deck.clientWidth * .1);
    const commit = distance >= 16 && (speed > .38 || distance >= threshold);
    if (layers) {
      // Change column widths once. Animate only the remaining displacement
      // from the last painted position to the committed layout.
      const {panel, rows, progress} = layers;
      const next = commit ? s.sign > 0 : overview;
      setOverview(next);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const options = {duration:195, easing:'cubic-bezier(.22,1,.36,1)'};
        const shift = (x: number) => ({transform:'translate3d(' + x * s.width + 'px,0,0)'});
        const slide = (p: number) => ({...shift(p - 1), opacity:Math.min(1, 2 * p)});
        settling.current = [
          rows.animate([shift(progress - Number(next)), shift(0)], options),
          panel.animate([slide(progress), slide(Number(next))], options),
        ];
      }
      return;
    }
    if (!commit) return;
    if (s.mode === 'overview') setOverview(s.sign > 0);
    else if (s.mode === 'close') toggle();
    else select(s.mode);
  }
  useLayoutEffect(() => {
    if (!page) return;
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
  }, [workspace, page, drawer, overview]);

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerDownCapture(e) {
      if (!e.isPrimary) return;
      reset();
      swiped.current = false;
      const el = e.target as Element;
      if (
        !page ||
        e.button !== 0 ||
        el.closest('input,textarea,select,.swipe-buttons,.mobile-tabs,.swatches,[role="slider"]')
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
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        lastX: e.clientX,
        lastTime: e.timeStamp,
        velocity: 0,
        width: nav.clientWidth,
      };
    },
    onPointerMoveCapture(e) {
      const s = drag.current;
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
      }
      // Lock the axis, not the initial direction. Crossing the starting
      // point can switch between the rail and Projects in the same drag.
      if (!s.mode || dx * s.sign < 0) {
        clearLayers(s);
        s.sign = dx > 0 ? 1 : -1;
        s.deck.style.removeProperty('--swipe');
        s.deck.style.removeProperty('--overview');
        if (drawer) s.mode = 'close';
        else if (s.deck.dataset.page === 'messages' && (dx > 0 || overview)) {
          // Use the same distance as the rendered column, including its gutter.
          s.mode = 'overview';
          const panel = s.deck.querySelector<HTMLElement>('.message-rail')!;
          s.width = panel.offsetWidth + 11;
          if (window.botmeld?.kind === 'android') {
            for (const animation of settling.current) animation.cancel();
            s.layers = {panel, rows:s.deck.querySelector<HTMLElement>('.message-rows')!, progress:Number(overview)};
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
        const progress = Math.max(0, Math.min(1, Number(overview) + dx / s.width));
        if (s.layers) {
          const {panel, rows} = s.layers;
          s.layers.progress = progress;
          rows.style.transform = 'translate3d(' + (progress - Number(overview)) * s.width + 'px,0,0)';
          panel.style.transform = 'translate3d(' + (progress - 1) * s.width + 'px,0,0)';
          panel.style.opacity = String(Math.min(1, 2 * progress));
        } else s.deck.style.setProperty('--overview', String(progress));
      } else if (s.mode === 'close') {
        const remaining = s.width + Math.min(0, offset);
        s.nav.style.setProperty('--drawer-x', remaining + 'px');
        s.shade.style.setProperty('--shade', String(remaining / s.width));
      } else if (s.mode !== 'edge') s.deck.style.setProperty('--swipe', String(offset / s.width));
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
  return { handlers, overview, toggleOverview: () => setOverview(value => !value) };
}
