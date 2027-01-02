import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { copyText } from './platform.ts';
import { onPhoneBackground } from './usePhoneSwipe.ts';

const excluded = 'button, .citation, [hidden], [data-truncated], .pulse';
const allowed = (source: HTMLElement, node: Node | undefined): node is Text =>
  node instanceof Text && source.contains(node) && !!node.data.trim() && !node.parentElement?.closest(excluded);

function caretAt(source: HTMLElement, x: number, y: number) {
  const caret = document.caretPositionFromPoint?.(x, y);
  if (caret && allowed(source, caret.offsetNode)) return { node: caret.offsetNode, offset: caret.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  if (range && allowed(source, range.startContainer)) return { node: range.startContainer, offset: range.startOffset };
}

// Resolve the touch before presenting the sheet. Opening it can dismiss the
// keyboard and move the message, so a screen coordinate isn't a stable anchor.
export function pressedWord(source: HTMLElement, point?: { x: number; y: number }) {
  const caret = point && caretAt(source, point.x, point.y);
  let text = caret?.node;
  let offset = caret?.offset ?? 0;
  // The ellipsis menu has no touch position within the message.
  if (!text) {
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (allowed(source, node)) {
        text = node;
        offset = node.data.search(/\S/);
        break;
      }
    }
  }
  if (!text) return;
  const words = new Intl.Segmenter(document.documentElement.lang, { granularity: 'word' }).segment(text.data);
  const hit = words.containing(offset);
  const word = hit?.isWordLike ? hit : (words.containing(offset - 1) ?? hit);
  if (!word) return;
  const range = document.createRange();
  range.setStart(text, word.index);
  range.setEnd(text, word.index + word.segment.length);
  return range;
}

// Copy the rendered text, preserving paragraphs and table cells, without
// copying toolbar labels or putting a selection into WKWebView.
function selectedText(range: Range) {
  // Treat a typeset formula as one unit, including partial selections.
  range = range.cloneRange();
  const start = range.startContainer.parentElement?.closest('[data-tex]');
  const end = range.endContainer.parentElement?.closest('[data-tex]');
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const fragment = range.cloneContents();
  fragment.querySelectorAll<HTMLElement>('[data-tex]').forEach(el => el.replaceWith(el.dataset.tex!));
  fragment.querySelectorAll(excluded).forEach((el) => el.remove());
  fragment.querySelectorAll('p, li, br, tr, pre, h1, h2, h3, h4, h5, h6').forEach((el) => el.after('\n'));
  fragment.querySelectorAll('td:not(:last-child), th:not(:last-child)').forEach((el) => el.after('\t'));
  return fragment.textContent?.replace(/\n$/, '') ?? '';
}

type Drag = { id: number; start: boolean; dx: number; dy: number };

// A detached Range measures the original rich text. No wrappers or editable
// copies are inserted into the message, even while dragging across lines.
export function MessageSelection({
  source,
  range,
  quote,
  close,
}: {
  source: HTMLElement;
  range: Range;
  quote?: (excerpt: string) => boolean;
  close: () => void;
}) {
  const { say, home } = useUI();
  const limit = home.quoteExcerptLimit;
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  const [rects, paint] = useState<DOMRect[]>([]);
  const viewport = source.closest('.scroll,.sheet-body');
  const measure = () => {
    const bounds = viewport?.getBoundingClientRect();
    const top = bounds?.top ?? 0,
      bottom = bounds?.bottom ?? innerHeight;
    const lines = [...range.getClientRects()].filter((r) => r.width && r.height);
    if (
      source.closest('[inert]') ||
      !source.contains(range.commonAncestorContainer) ||
      range.collapsed ||
      !lines.some((r) => r.bottom > top && r.top < bottom)
    )
      return exit.current();
    // Retain the real endpoints when one handle has been scrolled out of view.
    paint(lines);
  };
  const exit = useRef(close);
  exit.current = close;
  useLayoutEffect(() => {
    const finish = () => exit.current();
    const cancel = (event: Event) => {
      event.preventDefault();
      finish();
    };
    window.addEventListener('botmeldBack', cancel);
    const outside = (event: Event) => {
      if (event.target instanceof Node && !source.contains(event.target) && !layer.current?.contains(event.target))
        finish();
    };
    const update = measure;
    const resize = new ResizeObserver(update);
    resize.observe(source);
    if (viewport) resize.observe(viewport);
    const off = onPhoneBackground(finish);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    update();
    return () => {
      off();
      window.removeEventListener('botmeldBack', cancel);
      resize.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [source, range, viewport]);
  if (!rects.length) return null;
  const first = rects[0],
    last = rects.at(-1)!;
  const move = (event: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const hit = caretAt(source, event.clientX + d.dx, event.clientY + d.dy);
    if (!hit) return;
    const next = range.cloneRange();
    if (d.start) next.setStart(hit.node, hit.offset);
    else next.setEnd(hit.node, hit.offset);
    if (next.collapsed) return;
    range.setStart(next.startContainer, next.startOffset);
    range.setEnd(next.endContainer, next.endOffset);
    measure();
  };
  const handle = (start: boolean) => {
    const edge = start ? first : last;
    const x = start ? edge.left : edge.right;
    return (
      <button
        className="text-grip"
        data-start={start}
        aria-label={start ? tr('选区起点') : tr('选区终点')}
        style={
          { left: x, top: start ? edge.top : edge.bottom, '--line-height': edge.height + 'px' } as React.CSSProperties
        }
        onPointerDown={(e) => {
          if (drag.current || !e.isPrimary) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, start, dx: x - e.clientX, dy: edge.top + edge.height / 2 - e.clientY };
        }}
        onPointerMove={move}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
      />
    );
  };
  const apply = async (action: 'copy' | 'quote') => {
    if (!source.contains(range.commonAncestorContainer) || range.collapsed) return close();
    const text = selectedText(range);
    if (!text.trim()) return;
    if (action === 'quote') {
      if (!quote || !limit) return;
      if (quote(text)) close();
      return;
    }
    try {
      await copyText(text);
      say(tr('已复制'));
      if (layer.current) close();
    } catch {
      say(tr('复制失败，请重试'));
    }
  };
  const bounds = viewport?.getBoundingClientRect();
  return createPortal(
    <div className="message-selection" ref={layer}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          clipPath: bounds ? `inset(${bounds.top}px 0 ${innerHeight - bounds.bottom}px)` : undefined,
        }}
      >
        <svg width="100%" height="100%" aria-hidden>
          <path d={rects.map((r) => `M${r.left} ${r.top}h${r.width}v${r.height}H${r.left}Z`).join('')} />
        </svg>
        {handle(true)}
        {handle(false)}
      </div>
      <div
        className="selection-actions"
        style={{ top: first.top > 100 ? first.top - 66 : Math.min(innerHeight - 64, last.bottom + 20) }}
      >
        <button onClick={() => void apply('copy')}>{tr('复制所选')}</button>
        {quote && !!limit && <button onClick={() => void apply('quote')}>{tr('引用所选')}</button>}
        <button onClick={close}>{tr('完成')}</button>
      </div>
    </div>,
    source.closest('dialog') ?? document.body,
  );
}

export function copyFormulaSelection(source: HTMLElement, clipboard: DataTransfer) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return false;
  const range = selection.getRangeAt(0);
  if (!source.contains(range.commonAncestorContainer) ||
      !Array.from(source.querySelectorAll('[data-tex]')).some(node => range.intersectsNode(node))) return false;
  clipboard.setData('text/plain', selectedText(range));
  return true;
}

// Read the native selection before the menu moves focus. A quote must resolve
// to exactly one message, excluding previous citations and action labels.
export function desktopExcerpt(source: HTMLElement, x: number, y: number) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!source.contains(range.commonAncestorContainer) ||
      range.startContainer.parentElement?.closest(excluded) ||
      range.endContainer.parentElement?.closest(excluded)) return;
  if ((x || y) && !Array.from(range.getClientRects()).some(r =>
      x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return;
  const text = selectedText(range);
  if (text.trim()) return { x, y, text };
}

export function DesktopExcerptMenu({ selection, quote, close }: {
  selection: { x: number; y: number; text: string };
  quote?: (text: string) => boolean;
  close: () => void;
}) {
  const { home, say } = useUI();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current!;
    el.showPopover();
    el.style.left = Math.max(6, Math.min(selection.x, innerWidth - el.offsetWidth - 6)) + 'px';
    el.style.top = Math.max(6, Math.min(selection.y, innerHeight - el.offsetHeight - 6)) + 'px';
    const hide = () => el.hidePopover();
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, [selection]);
  return createPortal(
    <div className="excerpt-menu" ref={menu} role="group" popover="auto"
      onToggle={e => { if (e.newState === 'closed') close(); }}
      onContextMenu={e => e.preventDefault()} onMouseDown={e => e.preventDefault()}>
      <button onClick={() => {
        void copyText(selection.text).then(() => say(tr('已复制')), () => say(tr('复制失败，请重试')));
        close();
      }}>{tr('复制')}</button>
      {quote && !!home.quoteExcerptLimit && <button onClick={() => {
        if (quote(selection.text)) window.getSelection()?.removeAllRanges();
        close();
      }}>{tr('引用')}</button>}
    </div>, document.body,
  );
}
