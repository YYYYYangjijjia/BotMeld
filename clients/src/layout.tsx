import { tr } from './locale.ts';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

type Side = 'left' | 'right';
type Dock = 'closed' | 'open' | 'full';
type Layout = { left: Dock; right: Dock; width: Record<Side, number> };
const defaults = { left: 264, right: 330 };
const initial = (): Layout => ({
  left: 'open',
  right: 'open',
  width: {
    left: Number(localStorage.getItem('leftWidth')) || defaults.left,
    right: Number(localStorage.getItem('rightWidth')) || defaults.right,
  },
});
const min = { left: 240, right: 320 };
const chat = 352;
const bounded = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

export function measure(size: number, config: Layout, active: boolean) {
  const narrow = size < 810,
    compact = size < 1080;
  const left =
    narrow || config.left === 'closed'
      ? 0
      : bounded(
          config.width.left,
          min.left,
          Math.min(520, size - chat - (active && !compact && config.right !== 'closed' ? min.right : 0)),
        );
  const available = size - left;
  const right =
    !active || compact || config.right === 'closed'
      ? 0
      : config.right === 'full'
        ? available
        : bounded(config.width.right, min.right, available - chat);
  return { left, right, compact, narrow };
}
// Keep the other column fixed. Once a pane reaches its readable minimum
// continue tracking the pointer until it crosses the snap boundary.
export function resize(
  size: number,
  start: Layout,
  side: Side,
  raw: number,
  previous: Dock,
  active: boolean,
) {
  const { left, right } = measure(size, start, active);
  const available = size - (side === 'left' ? right : left);
  const close = min[side] / 2 + (previous === 'closed' ? 12 : 0);
  const expand = available - min.right / 2 - (previous === 'full' ? 12 : 0);
  const dock: Dock = raw < close ? 'closed' : side === 'right' && raw > expand ? 'full' : 'open';
  const high = side === 'left' ? Math.min(520, available - chat) : available - chat;
  return {
    ...start,
    [side]: dock,
    width: { ...start.width, [side]: dock === 'open' ? bounded(raw, min[side], high) : start.width[side] },
  };
}
// Some WebViews resize with the software keyboard. Others only pan and
// shrink the visual viewport. Apply the overlap once, never while zooming.
export function useVisualViewport() {
  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const style = document.documentElement.style;
    const clear = () => {
      style.removeProperty('--viewport-height');
      style.removeProperty('--viewport-offset');
      style.removeProperty('--viewport-bottom');
      delete document.documentElement.dataset.softKeyboard;
    };
    let frame = 0;
    const measureView = () => {
      frame = 0;
      const height = Math.round(view.height);
      // A disappearing WebView can report an empty visual viewport. Applying
      // that as keyboard overlap collapses both the app and its modal sheets.
      if (document.hidden || height <= 0 || innerWidth >= 1080 ||
          Math.abs(view.scale - 1) > 0.01 || innerHeight - height < 2) {
        clear();
        return;
      }
      document.documentElement.toggleAttribute('data-soft-keyboard', innerHeight - height > 90);
      const top = Math.min(innerHeight - height, Math.max(0, Math.round(view.offsetTop)));
      style.setProperty('--viewport-height', height + 'px');
      style.setProperty('--viewport-offset', top + 'px');
      style.setProperty('--viewport-bottom', innerHeight - top - height + 'px');
    };
    const update = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(measureView);
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      clear();
    };
    const restore = () => {
      // A suspended animation frame and the final resize are not guaranteed
      // to arrive after a background/foreground transition.
      reset();
      update();
    };
    measureView();
    document.addEventListener('visibilitychange', restore);
    document.addEventListener('pause', reset);
    document.addEventListener('resume', restore);
    window.addEventListener('pagehide', reset);
    window.addEventListener('pageshow', restore);
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      document.removeEventListener('visibilitychange', restore);
      document.removeEventListener('pause', reset);
      document.removeEventListener('resume', restore);
      window.removeEventListener('pagehide', reset);
      window.removeEventListener('pageshow', restore);
      view.removeEventListener('resize', update);
      view.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      reset();
    };
  }, []);
}

// Preserve single-pane navigation and any open sheet on phone rotation.
// Keep this in sync with the handset query in responsive.css and workbench.css.
const layoutWidth = () =>
  innerWidth < 1080 && matchMedia('(pointer: coarse) and (max-height: 539px)').matches
    ? Math.min(innerWidth, 809)
    : innerWidth;

// Closing restores the saved preference, which may differ from the last
// dragged width. Keep that last layout on screen until it has slid out.
function useDockContent(width: number, overlay: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (overlay || width) ref.current!.style.minWidth = overlay ? '' : width + 'px';
  }, [width, overlay]);
  return ref;
}

export function useLayout(active: boolean) {
  const [size, setSize] = useState(layoutWidth);
  const [config, update] = useState(initial);
  const [drawer, draw] = useState<Side>();
  const [motion, animate] = useState(true);
  const { left, right, narrow, compact } = measure(size, config, active);
  const expanded = right > 0 && config.right === 'full';
  const navContent = useDockContent(left, narrow);
  const panelContent = useDockContent(expanded ? 0 : right, compact);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => {
    const observer = () => {
      // A mobile keyboard resizes the viewport vertically. Keep the current
      // board, message composer and panel visible while typing.
      const width = layoutWidth();
      if (width === size) return;
      cancel.current?.();
      if (size < 1080 !== width < 1080 || size < 810 !== width < 810) draw(undefined);
      setSize(width);
    };
    window.addEventListener('resize', observer);
    return () => {
      window.removeEventListener('resize', observer);
      cancel.current?.();
    };
  }, [size]);
  const change = (next: Layout) => {
    update(next);
    for (const side of ['left', 'right'] as const)
      localStorage.setItem(side + 'Width', String(next.width[side]));
  };
  const toggle = (side: Side) => {
    if (side === 'left' ? narrow : compact) {
      draw((d) => (d === side ? undefined : side));
      return;
    }
    update((c) => ({ ...c, [side]: c[side] === 'closed' ? 'open' : 'closed' }));
  };
  const read = () => {
    draw(undefined);
    if (expanded) update((c) => ({ ...c, right: 'open' }));
  };
  const reveal = () => {
    if (compact) draw('right');
    else if (!right) toggle('right');
  };
  const maximize = () => update((c) => ({ ...c, right: c.right === 'full' ? 'open' : 'full' }));
  const drag = (e: PointerEvent<HTMLDivElement>, side: Side) => {
    if (e.button !== 0 || cancel.current) return;
    const bar = e.currentTarget;
    const key = e.pointerId;
    bar.setPointerCapture(key);
    // Let pointer capture handle the drag without transferring keyboard focus.
    e.preventDefault();
    bar.dataset.dragging = 'true';
    const from = e.clientX,
      sign = side === 'left' ? 1 : -1,
      base = side === 'left' ? left : right;
    let last = config,
      didMove = false;
    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== key || (!didMove && Math.abs(ev.clientX - from) < 3)) return;
      didMove = true;
      const next = resize(size, config, side, base + sign * (ev.clientX - from), last[side], active);
      // Pointer moves inside the snap zone must not cut short a reversal.
      if (last[side] === next[side] && last.width[side] === next.width[side]) return;
      animate(last[side] !== next[side]);
      update(next);
      last = next;
    };
    const done = (ok: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', abort);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', abort);
      delete bar.dataset.dragging;
      document.body.classList.remove('resizing');
      cancel.current = undefined;
      if (bar.hasPointerCapture(key)) bar.releasePointerCapture(key);
      animate(true);
      if (!ok) update(config);
      else if (didMove) change(last);
      else if (!base || (expanded && side === 'right')) update({ ...config, [side]: 'open' });
    };
    const abort = () => done(false);
    const finish = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === key) done(true);
    };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        abort();
      }
    };
    document.body.classList.add('resizing');
    cancel.current = abort;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', abort);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', abort);
  };
  const separator = (side: Side) => {
    if (compact || (side === 'left' && expanded) || (side === 'right' && !active)) return;
    const value = side === 'left' ? left : right;
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={side === 'left' ? tr('调整会话栏') : tr('调整工作栏')}
        tabIndex={0}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={size}
        className={'split ' + side + '-split' + (!value || expanded ? ' tab' : '')}
        onDoubleClick={() =>
          change({ ...config, [side]: 'open', width: { ...config.width, [side]: defaults[side] } })
        }
        onPointerDown={(e) => drag(e, side)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            toggle(side);
            return;
          }
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          const raw =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? size
                : value +
                  (e.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * (e.shiftKey ? 200 : 24);
          change(resize(size, config, side, raw, config[side], active));
        }}
      />
    );
  };
  return {
    drawer,
    expanded,
    tight: !expanded && size - left - right < 560,
    navContent,
    panelContent,
    narrow: compact,
    phone: narrow,
    left: !!left || drawer === 'left',
    right: !!right || drawer === 'right',
    read,
    reveal,
    maximize,
    separator,
    toggleLeft: () => toggle('left'),
    toggleRight: () => toggle('right'),
    classes:
      'workspace ' +
      (motion ? 'ease ' : '') +
      (drawer ? 'show-' + drawer : '') +
      (expanded ? ' expanded' : ''),
    style: {
      '--left': left + 'px', '--right': right + 'px',
      '--chat-min': chat + 'px',
    } as CSSProperties,
  };
}
