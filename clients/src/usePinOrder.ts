import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

type Hold = {
  id: number;
  x: number;
  y: number;
  timer: number;
  card: HTMLElement;
  slot: HTMLElement;
  over?: HTMLElement;
};

// Keep the slots still until drop. In particular a full-width slot can swap
// with either half-width slot without changing the hit area under the pointer.
export function usePinOrder(order: string[], swap: (a: string, b: string) => void): HTMLAttributes<HTMLDivElement> {
  const hold = useRef<Hold>(undefined);
  const suppressClick = useRef(false);
  function cancel() {
    const s = hold.current;
    if (!s) return;
    window.clearTimeout(s.timer);
    s.card.style.removeProperty('translate');
    delete s.slot.dataset.lifted;
    if (s.over) delete s.over.dataset.drop;
    hold.current = undefined;
  }
  const layout = JSON.stringify(order);
  useLayoutEffect(() => {
    if (order.length < 2) return;
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [layout]);

  if (order.length < 2) return {};
  return {
    onPointerDown(e) {
      if (!e.isPrimary || e.button !== 0) return;
      cancel();
      suppressClick.current = false;
      const card = (e.target as Element).closest<HTMLElement>('.mon-card');
      if (!card) return;
      const slot = card.parentElement!;
      card.setPointerCapture(e.pointerId);
      const timer = window.setTimeout(() => {
        suppressClick.current = true;
        slot.dataset.lifted = '';
      }, 320);
      hold.current = {card, slot, timer, id:e.pointerId, x:e.clientX, y:e.clientY};
    },
    onPointerMove(e) {
      const s = hold.current;
      if (!s || s.id !== e.pointerId) return;
      const x = e.clientX - s.x, y = e.clientY - s.y;
      if (s.slot.dataset.lifted === undefined) {
        if (Math.hypot(x, y) > 6) {
          suppressClick.current = true;
          cancel();
        }
        return;
      }
      s.card.style.translate = x + 'px ' + y + 'px';
      const slot = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.mon-cell');
      const over = slot?.parentElement === e.currentTarget && slot !== s.slot ? slot : undefined;
      if (s.over === over) return;
      if (s.over) delete s.over.dataset.drop;
      s.over = over;
      if (over) over.dataset.drop = '';
    },
    onPointerUp(e) {
      const s = hold.current;
      if (!s || s.id !== e.pointerId) return;
      cancel();
      if (s.over) {
        const slots = [...e.currentTarget.children];
        swap(order[slots.indexOf(s.slot)]!, order[slots.indexOf(s.over)]!);
      }
    },
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
    onClickCapture(e) {
      if (e.detail && suppressClick.current) {
        e.stopPropagation();
        suppressClick.current = false;
      }
    },
    onKeyDown(e) {
      if (e.key === 'Escape' && hold.current) {
        e.stopPropagation();
        suppressClick.current = true;
        cancel();
      }
    },
  };
}
