import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type HTMLAttributes } from 'react';
import { teamBots, useUI } from './context.ts';
import { tr } from './locale.ts';
import type { Project } from './api.ts';

type Orders = Record<string, string[]>;

function read(key?: string): Orders {
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (saved && typeof saved === 'object' && !Array.isArray(saved))
        return Object.fromEntries(Object.entries(saved).filter((pair): pair is [string, string[]] =>
          Array.isArray(pair[1]) && pair[1].every(id => typeof id === 'string')));
    } catch { /* Storage is unavailable or contains an older preference. */ }
  }
  return {};
}

// Keep the server roster intact. Missing IDs are ignored, new rows keep their
// relative order at the end and a newly appointed lead always comes first.
export function ordered<T extends { id: string }>(rows: T[], ids?: string[], lead?: string) {
  if (!ids?.length) return rows;
  const ranks = new Map(ids.map((id, index) => [id, index]));
  const rank = (item: T) => item.id === lead ? -1 : ranks.get(item.id) ?? ids.length;
  return rows.toSorted((a, b) => rank(a) - rank(b));
}

export function useDirectoryOrder(key: string | undefined, say: (text: string) => void) {
  // A local sort should not re-render the chat and every cached panel.
  const [store] = useState(() => {
    const listeners = new Set<() => void>();
    return {
      orders: read(key), listeners,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  });
  const roster = useRef<HTMLDivElement>(null);
  function save(group: string, ids: string[]) {
    store.orders = { ...store.orders, [group]: ids };
    for (const notify of store.listeners) notify();
    try {
      if (key) localStorage.setItem(key, JSON.stringify(store.orders));
    } catch { say(tr('本次已生效，无法保存此设备的显示偏好')); }
  }
  return { store, save, roster };
}

const inactive = () => () => {};
export function useProjectBots(project?: Project) {
  const { home, directory } = useUI();
  const ids = useSyncExternalStore(directory?.store.subscribe ?? inactive,
    () => project && directory?.store.orders['team:' + project.id]);
  return project ? ordered(teamBots(home, project), ids, project.coordinatorId) : [];
}

type Drag = {
  row: HTMLElement;
  group: HTMLElement;
  pointer: number;
  startY: number;
  startTop: number;
  timer: number;
  scrolling?: number;
  target?: number;
};

// Only a row's own title starts a drag. A whole project or Bot (including
// expanded children) moves as one block. The lead has no sortable ID.
function sortable(target: EventTarget) {
  if (!(target instanceof Element)) return;
  const handle = target.closest<HTMLElement>('.contact:not(.child) > .identity, .project-title > button:first-child');
  const row = handle?.parentElement?.parentElement;
  if (handle && row?.dataset.orderId) return { handle, row };
}

function sortableItems(group: HTMLElement) {
  return Array.from(group.querySelectorAll<HTMLElement>(':scope > [data-order-id]'));
}

function positions(items: HTMLElement[], moved?: string) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return [];
  const before = items.map(el => ({ el, box: el.getBoundingClientRect(), lift: !!moved && el.dataset.rosterId === moved }));
  // Interrupt a second quick move at the actual on-screen position.
  for (const el of items) {
    for (const animation of el.getAnimations()) if (animation.id === 'directory-settle') animation.cancel();
  }
  return before;
}

function settle(before: ReturnType<typeof positions>) {
  for (const { el, box, lift } of before) {
    const now = el.getBoundingClientRect();
    const x = box.left - now.left, y = box.top - now.top;
    if (!x && !y) continue;
    // On the horizontal roster, lift the moving portrait over its neighbours.
    const frames: Keyframe[] = [{ translate: x + 'px ' + y + 'px' }];
    if (lift) frames.push({ translate: x / 2 + 'px -7px' });
    frames.push({ translate: '0 0' });
    if (lift) for (const frame of frames) frame.zIndex = 1;
    el.animate(frames, {
      id: 'directory-settle', duration: x ? 260 : 185,
      easing: x ? 'cubic-bezier(.3, 0, .2, 1)' : 'cubic-bezier(.22, 1, .36, 1)',
    });
  }
}

export function useDirectoryDrag(): HTMLAttributes<HTMLDivElement> {
  const { directory } = useUI();
  const orders = useSyncExternalStore(directory?.store.subscribe ?? inactive, () => directory?.store.orders);
  const drag = useRef<Drag>(undefined);
  const suppress = useRef(false);
  const landing = useRef<ReturnType<typeof positions>>([]);
  useLayoutEffect(() => {
    settle(landing.current);
    landing.current = [];
  }, [orders]);

  function clear() {
    const d = drag.current;
    if (!d) return;
    drag.current = undefined;
    clearTimeout(d.timer);
    if (d.scrolling) cancelAnimationFrame(d.scrolling);
    if (d.row.hasAttribute('data-lifted')) {
      delete d.group.dataset.sorting;
      delete d.row.dataset.lifted;
      for (const item of sortableItems(d.group)) item.style.removeProperty('translate');
    }
  }
  function finish(row: HTMLElement, to?: number) {
    if (!row.isConnected || !row.dataset.orderId) return clear();
    const items = sortableItems(row.parentElement!);
    const from = items.indexOf(row);
    const changed = to !== undefined && from >= 0 && to !== from && to >= 0 && to < items.length;
    // Preview only the directory. Sample the visible project's roster at
    // release so that the two lists settle from their own last painted frame.
    const roster = directory?.roster.current;
    const portraits = changed && roster && roster.dataset.orderGroup === row.dataset.orderGroup
      ? roster.querySelectorAll<HTMLElement>('[data-roster-id]') : [];
    const before = positions([...items, ...portraits], row.dataset.orderId);
    clear();
    if (!changed) return settle(before);
    items.splice(from, 1);
    items.splice(to, 0, row);
    landing.current = before;
    directory!.save(row.dataset.orderGroup!, items.map(item => item.dataset.orderId!));
  }
  useEffect(() => {
    if (!directory) return;
    window.addEventListener('blur', clear);
    return () => { window.removeEventListener('blur', clear); clear(); };
  }, [!!directory]);
  if (!directory) return {};

  function lift(d: Drag) {
    if (!d.row.isConnected || !d.row.dataset.orderId) return clear();
    clearTimeout(d.timer);
    suppress.current = true;
    d.row.dataset.lifted = '';
    d.group.dataset.sorting = '';
  }

  function point(d: Drag, list: HTMLElement, x: number, y: number) {
    if (d.scrolling) cancelAnimationFrame(d.scrolling);
    if (!d.row.isConnected || !d.row.dataset.orderId) return clear();
    const bounds = list.getBoundingClientRect();
    const group = d.group.getBoundingClientRect();
    // The blank space before the first section and below the last section
    // remains a drop target when edge scrolling reaches the end of the list.
    const topEdge = d.group === list.firstElementChild ? bounds.top : Math.max(group.top, bounds.top);
    const bottomEdge = d.group === list.lastElementChild ? bounds.bottom : Math.min(group.bottom, bounds.bottom);
    const inside = x >= bounds.left && x <= bounds.right && y >= topEdge && y <= bottomEdge;
    const speed = y < bounds.top + 26 ? -7 : y > bounds.bottom - 26 ? 7 : 0;
    if (inside && speed) d.scrolling = requestAnimationFrame(() => {
      const before = list.scrollTop;
      list.scrollTop += speed;
      if (list.scrollTop !== before) point(d, list, x, y);
    });

    // offsetTop is invariant under translate, so animated neighbours cannot
    // change the drop location under a stationary pointer.
    const items = sortableItems(d.group);
    const first = items[0]!, last = items.at(-1)!;
    const from = items.indexOf(d.row);
    const at = items.filter(item => item !== d.row &&
      y >= group.top + item.offsetTop + (item.firstElementChild as HTMLElement).offsetHeight / 2).length;
    d.target = inside ? at : undefined;
    const to = d.target ?? from;
    const height = d.row.offsetHeight;
    const top = d.startTop + y - d.startY - group.top;
    const limit = last.offsetTop + last.offsetHeight - height;
    const dy = Math.max(first.offsetTop, Math.min(top, limit)) - d.row.offsetTop;
    const next = items[from + 1], prev = items[from - 1];
    const down = next ? next.offsetTop - d.row.offsetTop : height;
    const up = prev ? d.row.offsetTop - prev.offsetTop - prev.offsetHeight + height : height;
    items.forEach((item, i) => {
      const shift = i === from ? dy : i > from && i <= to ? -down : i < from && i >= to ? up : 0;
      item.style.translate = '0 ' + shift + 'px';
    });
  }
  return {
    onPointerDown(e) {
      if (!e.isPrimary || e.button !== 0) return;
      suppress.current = false;
      const hit = sortable(e.target);
      if (!hit || sortableItems(hit.row.parentElement!).length < 2) return;
      hit.handle.setPointerCapture(e.pointerId);
      const d: Drag = { row: hit.row, group: hit.row.parentElement!, pointer: e.pointerId, startY: e.clientY,
        startTop: hit.row.getBoundingClientRect().top, timer: window.setTimeout(() => lift(d), 260) };
      drag.current = d;
    },
    onPointerMove(e) {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      if (!suppress.current && Math.abs(e.clientY - d.startY) < 5) return;
      if (!suppress.current) lift(d);
      point(d, e.currentTarget, e.clientX, e.clientY);
    },
    onPointerUp(e) {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      if (!suppress.current || !d.row.isConnected) return clear();
      point(d, e.currentTarget, e.clientX, e.clientY);
      finish(d.row, d.target);
    },
    onPointerCancel: clear,
    onLostPointerCapture: clear,
    onClickCapture(e) {
      if (suppress.current && e.detail) {
        e.stopPropagation();
        suppress.current = false;
      }
    },
    onKeyDown(e) {
      if (e.key === 'Escape' && drag.current) {
        e.preventDefault();
        e.stopPropagation();
        finish(drag.current.row);
        return;
      }
      if (!e.altKey || !e.shiftKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      const hit = sortable(e.target);
      if (!hit) return;
      e.preventDefault();
      finish(hit.row, sortableItems(hit.row.parentElement!).indexOf(hit.row) + (e.key === 'ArrowUp' ? -1 : 1));
      requestAnimationFrame(() => hit.handle.focus());
    },
  };
}
