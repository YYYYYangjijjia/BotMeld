import { useRef, type HTMLAttributes, type RefObject } from 'react';

// A long press can outlive the surface it started on. WKWebView may deliver
// a selection after the sheet opens, even when selectstart was cancelled.
export function guardSheetSelection() {
  const staticLabel = (node: EventTarget | null) => {
    const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
    return el?.closest('dialog[open]') && getComputedStyle(el).webkitUserSelect === 'none';
  };
  const prevent = (event: Event) => {
    if (staticLabel(event.target)) event.preventDefault();
  };
  const clear = () => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && staticLabel(selection.anchorNode))
      selection.removeAllRanges();
  };
  document.addEventListener('selectstart', prevent, true);
  document.addEventListener('selectionchange', clear);
  // WebKit can keep a range with no visible text and skip selectionchange.
  document.addEventListener('pointerdown', clear, true);
  return () => {
    document.removeEventListener('selectstart', prevent, true);
    document.removeEventListener('selectionchange', clear);
    document.removeEventListener('pointerdown', clear, true);
  };
}

// WKWebView can treat showModal's automatic first-button focus as keyboard
// navigation. Keep focus on the dialog itself until the user picks a control.
export function showSheet(dialog: HTMLDialogElement) {
  if (document.documentElement.dataset.platform === 'ios') {
    dialog.autofocus = true;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  }
  dialog.showModal();
}

// Every sheet with a visible grab handle has the same dismissal gesture.
export function useSheetHandle(
  dialog: RefObject<HTMLDialogElement | null>, dismiss: () => void,
): HTMLAttributes<HTMLElement> {
  const pull = useRef<{ id: number; from: number }>(undefined);
  const settle = (id: number, end?: number) => {
    const drag = pull.current, el = dialog.current;
    if (!drag || drag.id !== id || !el) return;
    pull.current = undefined;
    el.classList.remove('pulling');
    el.style.removeProperty('translate');
    if (end !== undefined && end - drag.from > 72) dismiss();
  };
  return {
    onPointerDown(e) {
      if ((!matchMedia('(max-width:759px)').matches && document.documentElement.dataset.platform !== 'ios') ||
          !e.isPrimary || e.button !== 0 ||
          (e.target as Element).closest('button')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pull.current = { id: e.pointerId, from: e.clientY };
      dialog.current?.classList.add('pulling');
    },
    onPointerMove(e) {
      if (pull.current?.id === e.pointerId && dialog.current)
        dialog.current.style.translate = '0 ' + Math.max(0, e.clientY - pull.current.from) + 'px';
    },
    onPointerUp: e => settle(e.pointerId, e.clientY),
    onPointerCancel: e => settle(e.pointerId),
    onLostPointerCapture: e => settle(e.pointerId),
  };
}
