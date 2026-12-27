import { isMobile } from './platform.ts';
import { useLayoutEffect, useRef, type MouseEvent, type ReactElement, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { onPhoneBackground, verticalPan } from './usePhoneSwipe.ts';
import { commitPage, pageSwipe, type TabDrag } from './phoneTabs.ts';

const mobileShell = () => isMobile(document.documentElement.dataset.platform);

// A long press can outlive the surface it started on. WebKit can retain an
// invisible collapsed range or leave only its focus end on a static label.
export function guardSheetSelection() {
  const staticLabel = (node: EventTarget | null) => {
    const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
    if (!el?.closest('dialog[open],.mobile-home,.phone-head,button,[data-message-body]') ||
        el.closest('input,textarea,[contenteditable=true]')) return false;
    const style = getComputedStyle(el);
    return style.webkitUserSelect === 'none' || style.userSelect === 'none';
  };
  const prevent = (event: Event) => {
    if (staticLabel(event.target)) event.preventDefault();
  };
  const clear = () => {
    // WebKit exposes a text control's caret as a collapsed document range
    // on the enclosing label. Removing it also collapses the input selection.
    const selection = window.getSelection();
    if (document.activeElement?.matches('input,textarea,[contenteditable=true]') &&
        !selection?.anchorNode?.parentElement?.closest('[data-message-body]') &&
        !selection?.focusNode?.parentElement?.closest('[data-message-body]')) return;
    if (selection?.rangeCount && (staticLabel(selection.anchorNode) || staticLabel(selection.focusNode)))
      selection.removeAllRanges();
  };
  document.addEventListener('selectstart', prevent, true);
  document.addEventListener('selectionchange', clear);
  document.addEventListener('pointerdown', clear, true);
  return () => {
    document.removeEventListener('selectstart', prevent, true);
    document.removeEventListener('selectionchange', clear);
    document.removeEventListener('pointerdown', clear, true);
  };
}

export function sheetPortal(element: ReactElement) {
  return mobileShell() ? createPortal(element, document.body) : element;
}

export function backdrop(e: MouseEvent<HTMLDialogElement>) {
  if (e.target !== e.currentTarget) return false;
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
}

export function closeSheet(dialog: HTMLDialogElement | null) {
  if (!dialog?.open) return;
  const focus = document.activeElement;
  if (mobileShell() && focus instanceof HTMLElement && dialog.contains(focus)) focus.blur();
  dialog.close();
}

export function closeLocalSheets() {
  document.querySelectorAll<HTMLDialogElement>('dialog[data-local][open]').forEach(closeSheet);
}

// WKWebView can treat showModal's first-button focus as keyboard navigation.
export function showSheet(dialog: HTMLDialogElement) {
  if (dialog.open) return;
  if (!mobileShell()) return dialog.showModal();
  closeLocalSheets();
  // showModal remembers the active field and would reopen the keyboard
  // when the menu closes. Preserve the draft, not its editing session.
  const prior = document.activeElement;
  if (prior instanceof HTMLElement && prior.matches('textarea,input,[contenteditable=true],.message-more')) prior.blur();
  dialog.autofocus = true;
  dialog.tabIndex = -1;
  const selection = window.getSelection();
  if (selection?.rangeCount) selection.removeAllRanges();
  dialog.showModal();
  if (document.activeElement !== dialog) dialog.focus({ preventScroll: true });
}

// Local menus must not survive the conversation, a pause or a global sheet.
export function useLocalSheet(ref: RefObject<HTMLDialogElement | null>, visible: boolean, source?: HTMLElement) {
  const dismiss = () => closeSheet(ref.current);
  useLayoutEffect(() => {
    if (!visible) return;
    const el = ref.current!;
    el.dataset.local = '';
    // A message in a native-session sheet can open its own action menu.
    // Suspend its parent instead of losing the preview or stacking two modals.
    const parent = mobileShell() ? document.querySelector<HTMLDialogElement>('dialog.app-sheet[open]') : null;
    if (parent && !parent.contains(source ?? null)) {
      el.dispatchEvent(new Event('close'));
      return;
    }
    closeSheet(parent);
    showSheet(el);
    const off = onPhoneBackground(() => closeSheet(el));
    return () => {
      off();
      closeSheet(el);
      if (parent?.isConnected) showSheet(parent);
    };
  }, [visible, source]);
  useSheetHandle(ref, dismiss, visible);
  return dismiss;
}

type Drag = {
  x: number; y: number; target: Element; axis?: 'x' | 'y'; distance: number; turn?: TabDrag; direction?: number;
  samples: { time: number; distance: number }[];
};

function scrollable(el: Element, sheet: Element, dx: number) {
  for (let n: Element | null = el; n && n !== sheet; n = n.parentElement) {
    if (!dx && n.scrollTop > 0) return true;
    if (dx && n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX) &&
        (dx > 0 ? n.scrollLeft > 0 : n.scrollLeft + n.clientWidth < n.scrollWidth - 1)) return true;
  }
  return false;
}

export function useSheetHandle(
  ref: RefObject<HTMLDialogElement | null>, dismiss: () => void, visible = true, level?: unknown,
) {
  const back = useRef(dismiss);
  useLayoutEffect(() => { back.current = dismiss; });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !el || (!mobileShell() && !matchMedia('(max-width:759px)').matches)) return;
    let drag: Drag | undefined, pointer: number | undefined, exit: Animation | undefined;
    const reset = () => {
      if (exit) {
        exit.onfinish = null;
        exit.cancel();
      }
      drag?.turn?.clear();
      exit = drag = pointer = undefined;
      el.classList.remove('pulling');
      el.style.removeProperty('translate');
    };
    const body = () => el.querySelector<HTMLElement>('.sheet-body:not([hidden])');
    const begin = (target: Element, x: number, y: number, at: number) => {
      if (exit || target === el || target.closest('input,textarea,select,[role=slider],[contenteditable=true],.swatches,.swipe-buttons,.palette-rail,canvas,.relation-map,.orbit,.message-selection') ||
          window.getSelection()?.isCollapsed === false) return;
      drag = { target, x, y, distance: 0, samples: [{time: at, distance: 0}] };
    };
    const move = (x: number, y: number, event: Event) => {
      if (!drag) return;
      const dx = x - drag.x, dy = y - drag.y;
      if (!drag.axis) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) <= 8) return;
        if (dy > Math.abs(dx) * 1.25 && !scrollable(drag.target, el, 0)) drag.axis = 'y';
        else if (mobileShell() && !verticalPan(dx, dy) && !scrollable(drag.target, el, dx)) {
          if (Math.abs(dx) <= 10) return;
          const turn = pageSwipe(el, drag.x, dx, body);
          if (turn && turn !== 'back') drag.turn = turn;
          // Untabbed sheets retain their two edge shortcuts.
          if (!turn && (dx > 0 ? drag.x > 28 : innerWidth - drag.x > 28)) return reset();
          drag.axis = 'x';
          drag.direction = Math.sign(dx);
        } else return reset();
        if (!drag.turn) el.classList.add('pulling');
      }
      if (event.cancelable) event.preventDefault();
      const horizontal = drag.axis === 'x';
      const dir = drag.direction ?? 1;
      const px = drag.distance = Math.max(0, horizontal ? dx * dir : dy);
      drag.samples.push({time:event.timeStamp, distance:px});
      while (drag.samples.length > 1 && drag.samples[0].time < event.timeStamp - 80) drag.samples.shift();
      if (drag.turn) return drag.turn.move(px);
      el.style.translate = horizontal ? dir * Math.min(48, px * .42) + 'px 0' : '0 ' + px + 'px';
    };
    const finish = (event: Event) => {
      if (exit) return;
      if (!drag?.axis) return reset();
      if (event.cancelable) event.preventDefault();
      const first = drag.samples[0], dt = event.timeStamp - first.time;
      const px = drag.distance, speed = dt > 0 && dt <= 80 ? (px - first.distance) / dt : 0;
      const horizontal = drag.axis === 'x';
      if (drag.turn) {
        const turn = drag.turn;
        drag = undefined;
        pointer = undefined;
        return turn.finish(commitPage(el.clientWidth, px, speed));
      }
      const commit = horizontal ? px >= 56 || (px >= 28 && speed >= .5) : px >= 68 || (px >= 32 && speed >= .55);
      drag = undefined;
      pointer = undefined;
      if (!commit) return reset();
      if (horizontal || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        reset();
        return back.current();
      }
      // Keep the sheet offscreen until the dialog is closed or its parent
      // page is restored. Otherwise WebKit paints the release point again.
      const from = el.style.translate;
      el.style.removeProperty('translate');
      exit = el.animate([{translate:from}, {translate:'0 100%'}], {duration:160, easing:'ease-out', fill:'forwards'});
      exit.onfinish = () => {
        flushSync(back.current);
        // A draft guard can deliberately keep this same page open.
        reset();
      };
    };
    const start = (e: TouchEvent) => {
      if (exit) return;
      reset();
      if (e.touches.length !== 1 || !(e.target instanceof Element)) return;
      const t = e.touches[0];
      if (mobileShell() || e.target.closest('header')) begin(e.target, t.clientX, t.clientY, e.timeStamp);
    };
    const pan = (e: TouchEvent) => {
      if (!drag) return;
      if (e.touches.length !== 1 || !e.cancelable) return reset();
      move(e.touches[0].clientX, e.touches[0].clientY, e);
    };
    // Pointer events still support a mouse or stylus on the grab handle.
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !e.isPrimary || e.button || !(e.target instanceof Element) ||
          !e.target.closest('header') || e.target.closest('button')) return;
      begin(e.target, e.clientX, e.clientY, e.timeStamp);
      if (drag) el.setPointerCapture(pointer = e.pointerId);
    };
    const track = (e: PointerEvent) => { if (pointer === e.pointerId) move(e.clientX, e.clientY, e); };
    const up = (e: PointerEvent) => { if (pointer === e.pointerId) finish(e); };
    const lost = (e: PointerEvent) => { if (pointer === e.pointerId) reset(); };
    const off = onPhoneBackground(reset);
    const controller = new AbortController();
    const options = {signal:controller.signal};
    window.addEventListener('blur', reset, options);
    el.addEventListener('touchstart', start, {...options, passive:true});
    el.addEventListener('touchmove', pan, {...options, passive:false});
    el.addEventListener('touchend', finish, options);
    el.addEventListener('touchcancel', reset, options);
    el.addEventListener('pointerdown', down, options);
    el.addEventListener('pointermove', track, options);
    el.addEventListener('pointerup', up, options);
    el.addEventListener('lostpointercapture', lost, options);
    el.addEventListener('pointercancel', lost, options);
    return () => { controller.abort(); off(); reset(); };
  }, [visible, level]);
}
