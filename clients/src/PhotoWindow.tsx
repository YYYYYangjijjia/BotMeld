import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { tr } from './locale.ts';

type Box = { left: number; top: number; width: number; height: number };
const edges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function fit(layer: HTMLElement, box?: Box): Box {
  const w = layer.clientWidth, h = layer.clientHeight;
  const width = clamp(box?.width ?? Math.min(840, Math.round(w * .64)), 384, w);
  const height = clamp(box?.height ?? Math.min(720, Math.round(h * .8)), 260, h);
  return { width, height, left: clamp(box?.left ?? (w - width) / 2, 0, w - width),
    top: clamp(box?.top ?? (h - height) / 2, 0, h - height) };
}

// A manual popover is non-modal and stays above the sheet that opened it.
// Only the actual image window accepts pointer events.
export function PhotoWindow({ title, label, close, keypress, children }: {
  title: ReactNode; label: string; close: () => void; keypress?: (key: string) => void; children: ReactNode;
}) {
  const [host] = useState(() => document.activeElement?.closest('dialog:modal') ?? document.body);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; edge: string; x: number; y: number; box: Box } | undefined>(undefined);
  const [box, position] = useState<Box>();
  const [max, maximize] = useState(false);
  const toggle = () => maximize(v => !v);
  useLayoutEffect(() => {
    const el = layer.current!;
    el.showPopover();
    const update = () => position(prev => fit(el, prev));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.querySelector<HTMLElement>('.photo-view')!.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      el.hidePopover();
    };
  }, []);
  return createPortal(
    <div ref={layer} popover="manual" className="photo-layer" onClick={e => e.stopPropagation()}>
      <section className="photo-view" role="dialog" aria-label={label} tabIndex={-1}
        style={max ? { inset: 0, width: '100%', height: '100%' } : box}
        data-maximized={max || undefined}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Escape') { e.preventDefault(); close(); }
          else keypress?.(e.key);
        }}
        onPointerDown={e => {
          e.stopPropagation();
          if (e.button !== 0 || max || !box || !(e.target instanceof HTMLElement)) return;
          const edge = e.target.dataset.edge;
          if (!edge && (!e.target.closest('header') || e.target.closest('button'))) return;
          e.target.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, edge: edge ?? '', x: e.clientX, y: e.clientY, box };
        }}
        onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) drag.current = undefined; }}
        onPointerMove={e => {
          const start = drag.current;
          if (!start || start.id !== e.pointerId) return;
          const { box: b, edge } = start, el = layer.current!;
          const dx = e.clientX - start.x, dy = e.clientY - start.y;
          if (!edge) return position(fit(el, { ...b, left: b.left + dx, top: b.top + dy }));
          const right = b.left + b.width, bottom = b.top + b.height;
          const left = edge.includes('w') ? clamp(b.left + dx, 0, Math.max(0, right - 384)) : b.left;
          const top = edge.includes('n') ? clamp(b.top + dy, 0, Math.max(0, bottom - 260)) : b.top;
          const width = edge.includes('e') ? clamp(b.width + dx, 384, el.clientWidth - left) : right - left;
          const height = edge.includes('s') ? clamp(b.height + dy, 260, el.clientHeight - top) : bottom - top;
          position({ left, top, width, height });
        }}
      >
        <header onDoubleClick={e => { if (!(e.target as Element).closest('button')) toggle(); }}>
          {title}
          <button aria-label={max ? tr('还原图片窗口') : tr('最大化图片窗口')} onClick={toggle}>
            {max ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button aria-label={tr('关闭图片')} onClick={close}><X /></button>
        </header>
        {children}
        {!max && edges.map(edge => <span key={edge} data-edge={edge} style={{ cursor: edge + '-resize' }} />)}
      </section>
    </div>,
    host,
  );
}
