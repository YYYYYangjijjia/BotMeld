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
        if (dy < dx * 1.2 || dy <= 0 || list.scrollTop > 0) return cancel();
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
  mode?: 'overview' | 'close' | HomePage;
};

export function usePhoneSwipe(
  page: HomePage | undefined,
  drawer: boolean,
  select: (page: HomePage) => void,
  toggle: () => void,
) {
  const drag = useRef<Drag>(undefined);
  const swiped = useRef(false);
  const [overview, setOverview] = useState(false);
  function reset() {
    const s = drag.current;
    if (!s) return;
    delete s.root.dataset.drag;
    s.deck.style.removeProperty('--swipe');
    s.deck.style.removeProperty('--overview');
    s.shade.style.removeProperty('--shade');
    s.nav.style.removeProperty('--drawer-x');
    drag.current = undefined;
  }
  useLayoutEffect(() => {
    if (!page) return;
    const cancel = () => {
      reset();
    };
    const unsubscribe = onPhoneBackground(cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    return () => {
      unsubscribe();
      reset();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
    };
  }, [page, drawer, overview]);

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerDownCapture(e) {
      reset();
      swiped.current = false;
      const el = e.target as Element;
      if (
        !page ||
        !e.isPrimary ||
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
      const dx = e.clientX - s.x,
        dy = e.clientY - s.y;
      if (!s.mode) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
        if (Math.abs(dy) > Math.abs(dx) * 1.2) return reset();
        if (Math.abs(dx) < Math.abs(dy) * 1.1) return;
        s.sign = dx > 0 ? 1 : -1;
        swiped.current = true;
        s.root.setPointerCapture(s.id);
        if (drawer && dx < 0) s.mode = 'close';
        else if (!drawer && s.deck.dataset.page === 'messages' && (dx > 0 || overview)) {
          // Use the same distance as the rendered column, including its gutter.
          s.mode = 'overview';
          s.width = s.deck.querySelector<HTMLElement>('.message-rail')!.offsetWidth + 11;
        }
        else if (!drawer) s.mode = pageOrder[pageOrder.indexOf(page) + (dx > 0 ? -1 : 1)];
        if (!s.mode) return reset();
        if (s.mode !== 'overview' && s.mode !== 'close') {
          s.width = s.root.clientWidth;
        }
        s.root.dataset.drag = s.mode;
      }
      const dt = e.timeStamp - s.lastTime;
      if (dt > 0) {
        const speed = (e.clientX - s.lastX) / dt;
        s.velocity = dt > 90 ? speed : speed * 0.7 + s.velocity * 0.3;
        s.lastX = e.clientX;
        s.lastTime = e.timeStamp;
      }
      const offset = s.sign * Math.max(0, Math.min(s.width, dx * s.sign));
      if (s.mode === 'overview') {
        const progress = Math.max(0, Math.min(1, Number(overview) + dx / s.width));
        s.deck.style.setProperty('--overview', String(progress));
      } else if (s.mode === 'close') {
        s.nav.style.setProperty('--drawer-x', (drawer ? s.width : 0) + offset + 'px');
        s.shade.style.setProperty('--shade', String(Number(drawer) + offset / s.width));
      } else s.deck.style.setProperty('--swipe', String(offset / s.width));
    },
    onPointerUpCapture(e) {
      const s = drag.current;
      if (!s || s.id !== e.pointerId) return;
      reset();
      if (!page || !s.mode || document.querySelector('dialog[open]')) return;
      const distance = s.sign * (e.clientX - s.x);
      const speed = e.timeStamp - s.lastTime <= 90 ? s.sign * s.velocity : 0;
      if (s.mode === 'overview') {
        const travel = distance + Math.max(-1, Math.min(1, speed)) * 50;
        if (distance >= 16 && (travel >= s.width / 2 || speed > .38)) setOverview(s.sign > 0);
        return;
      }
      const commit = distance >= 16 && (speed > 0.38 || distance >= (s.mode === 'close' ? 40 : 48));
      if (s.mode === 'close') {
        if (commit) toggle();
      } else if (commit) select(s.mode);
    },
    onPointerCancelCapture() {
      reset();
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
