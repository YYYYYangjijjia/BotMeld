import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';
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

type Drag = {
  root: HTMLElement;
  id: number;
  x: number;
  y: number;
  width: number;
  edge: boolean;
  deck: HTMLElement;
  nav: HTMLElement;
  shade: HTMLElement;
  sign: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  mode?: 'open' | 'close' | HomePage;
};

export function usePhoneSwipe(
  page: HomePage | undefined,
  drawer: boolean,
  select: (page: HomePage) => void,
  toggle: () => void,
) {
  const drag = useRef<Drag>(undefined);
  const swiped = useRef(false);
  function reset() {
    const s = drag.current;
    if (!s) return;
    delete s.root.dataset.drag;
    s.deck.style.removeProperty('--swipe');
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
  }, [page, drawer]);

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
        edge: e.clientX - root.getBoundingClientRect().left <= 56,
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
        else if (!drawer && s.edge && page === 'messages' && dx > 0) s.mode = 'open';
        else if (!drawer) s.mode = pageOrder[pageOrder.indexOf(page) + (dx > 0 ? -1 : 1)];
        if (!s.mode) return reset();
        if (s.mode !== 'open' && s.mode !== 'close') {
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
      if (s.mode === 'open' || s.mode === 'close') {
        s.nav.style.setProperty('--drawer-x', (drawer ? s.width : 0) + offset + 'px');
        s.shade.style.setProperty('--shade', String(Number(drawer) + offset / s.width));
      } else s.deck.style.setProperty('--swipe', String(offset / s.width));
    },
    onPointerUpCapture(e) {
      const s = drag.current;
      if (!s || s.id !== e.pointerId) return;
      reset();
      if (!page || !s.mode || document.querySelector('dialog[open]')) return;
      const panel = s.mode === 'open' || s.mode === 'close';
      const distance = s.sign * (e.clientX - s.x);
      const speed = e.timeStamp - s.lastTime <= 90 ? s.sign * s.velocity : 0;
      const commit = distance >= 16 && (speed > 0.38 || distance >= (panel ? 40 : 48));
      if (s.mode === 'open' || s.mode === 'close') {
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
  return handlers;
}
