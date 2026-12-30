import { isMobile } from './platform.ts';
import { tr } from './locale.ts';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

type Side = 'left' | 'right';
type Slide = { side: Side; width: number };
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

export function measure(size: number, config: Layout, active: boolean, slide?: Slide) {
  const narrow = size < 810,
    compact = size < 1080;
  // A sliding dock still paints its full layout. Reserve only its exposed
  // slice so the opposite dock never jumps to make space for invisible pixels.
  const reserve = active && !compact && config.right !== 'closed'
    ? slide?.side === 'right' ? slide.width : min.right
    : 0;
  const left =
    narrow || config.left === 'closed'
      ? 0
      : bounded(
          config.width.left,
          min.left,
          Math.min(520, size - chat - reserve),
        );
  const available = size - (slide?.side === 'left' ? slide.width : left);
  const right =
    !active || compact || config.right === 'closed'
      ? 0
      : config.right === 'full'
        ? available
        : bounded(config.width.right, min.right, available - chat);
  return { left, right, compact, narrow };
}
// Discrete sizes for keyboard steps and the full-width work panel. A pointer
// can also expose just a slice of a dock without saving that as its width.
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
const editor = 'input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=color]),textarea,[contenteditable=true]';

// WebKit may have revealed the field before its form shrank. Correct only
// clipped fields in their own scroll containers, never the page or the caret.
function revealField(field: Element) {
  for (let parent = field.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (parent.scrollHeight <= parent.clientHeight || !/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
    const box = parent.getBoundingClientRect();
    const input = field.getBoundingClientRect();
    if (input.height > box.height) continue;
    if (input.bottom > box.bottom) parent.scrollTop += input.bottom - box.bottom + 8;
    else if (input.top < box.top) parent.scrollTop -= box.top - input.top + 8;
  }
}

// A tap on the page replaces the iPhone form bar's Done action. Avoid moving
// a button before its click, or dismissing on a scroll, hold or field change.
function dismissOnTap() {
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  let start: { field: HTMLElement; x: number; y: number; time: number } | undefined;
  const cancel = () => { start = undefined; };
  document.addEventListener('touchstart', e => {
    cancel();
    const field = document.activeElement;
    if (e.touches.length !== 1 || !(field instanceof HTMLElement) || !field.matches(editor) ||
        !(e.target instanceof Element) || e.target.closest('input, textarea, [contenteditable], label, select, button, a, [role=button]')) return;
    start = { field, x: e.touches[0].clientX, y: e.touches[0].clientY, time: e.timeStamp };
  }, options);
  const moved = (finger: Touch) => start && Math.hypot(finger.clientX - start.x, finger.clientY - start.y) >= 8;
  document.addEventListener('touchmove', e => {
    if (start && (e.touches.length !== 1 || moved(e.touches[0]))) cancel();
  }, options);
  document.addEventListener('touchend', e => {
    if (start && !e.touches.length && e.timeStamp - start.time < 350 &&
        start.field === document.activeElement && e.changedTouches?.length === 1 && !moved(e.changedTouches[0]))
      start.field.blur();
    cancel();
  }, options);
  document.addEventListener('touchcancel', cancel, options);
  document.addEventListener('pause', cancel, options);
  return () => controller.abort();
}

// Android resizes the WebView for the IME. Commit the compact header once
// and move its visible parts with transforms instead of reflowing the log
// and resizing the input buttons on every frame of that same animation.
const headerMotions = new WeakMap<Element, Animation[]>();
function moveHeader(header:Element | null | undefined, compact:boolean, commit:()=>void) {
  const animations:Animation[]=[];
  const parts = header && !matchMedia('(prefers-reduced-motion: reduce)').matches
    ? Array.from(header.querySelectorAll<HTMLElement>('.who .avatar,.phone-name,.project-route,.phone-attention')) : [];
  // The topic strip has its own reveal. Translating it here as well
  // would open a second gap below the compact header.
  const before = parts.map(el => el.getBoundingClientRect());
  const fonts = parts.map((el,i) => {
    const style = getComputedStyle(el);
    // A rapid focus reversal starts at the rendered scale, not the
    // final font size of the previous animation.
    return parseFloat(style.fontSize) * (el.offsetHeight ? before[i].height / el.offsetHeight : 1);
  });
  if(header) {
    headerMotions.get(header)?.forEach(animation=>animation.cancel());
    headerMotions.set(header,animations);
  }
  commit();
  const after = parts.map(el => el.getBoundingClientRect());
  // The same two curves as the iOS header, including the reverse ordering
  // on dismissal. Capture the rendered bounds before cancelling a reversal.
  const lead = {duration:150, easing:'cubic-bezier(.28,.3,.2,1)'};
  const follow = {duration:260, easing:'cubic-bezier(.58,0,.28,1)'};
  const styles = parts.map(el => {
    const style = getComputedStyle(el);
    return {transform:style.transform === 'none' ? '' : style.transform, font:parseFloat(style.fontSize)};
  });
  parts.forEach((el,i) => {
    const a = before[i], b = after[i];
    if (!a.height || !b.height) return;
    const {transform, font} = styles[i];
    const scale = el.classList.contains('avatar') ? a.height / b.height : fonts[i] / font;
    const x = a.left - b.left;
    const y = a.top - b.top;
    animations.push(
      el.animate([
        {transform:'translateX('+x+'px) '+transform+' scale('+scale+')'},
        {transform:transform || 'none'},
      ], compact ? lead : follow),
      el.animate([{translate:'0 '+y+'px'}, {translate:'0 0'}], compact ? follow : lead),
    );
  });
}

// The topic and keyboard are independent reasons to keep the same compact
// header. Opening or closing a keyboard inside a topic must not replay it.
export function topicHeader(chat:HTMLElement, compact:boolean, entering:boolean) {
  const header=chat.querySelector(':scope > .phone-head.pet-head');
  if(!header) return;
  const root=document.documentElement;
  if(entering && !compact && !matchMedia('(prefers-reduced-motion: reduce)').matches){
    // Measuring the compact avatar must not briefly grow the message
    // viewport and clamp a restored bottom position by 24 or 42 pixels.
    chat.style.setProperty('--pet-inset',getComputedStyle(chat).getPropertyValue('--pet-inset'));
    chat.setAttribute('data-compact-head','');
    chat.setAttribute('data-head-start','');
    header.getBoundingClientRect();
    chat.removeAttribute('data-head-start');
  }
  if(chat.hasAttribute('data-compact-head')===compact) return;
  const commit=()=>{
    chat.toggleAttribute('data-compact-head',compact);
    if(entering) chat.style.removeProperty('--pet-inset');
  };
  if(root.dataset.platform==='android' && !root.hasAttribute('data-chat-input')) moveHeader(header,compact,commit);
  else commit();
}

function androidInput(root: HTMLElement) {
  let frame = 0;
  const apply = (field: HTMLElement, active: boolean) => {
    if (root.hasAttribute('data-chat-input') === active) return;
    const chat=field.closest('.chat');
    const commit=()=>root.toggleAttribute('data-chat-input',active);
    if(chat?.hasAttribute('data-compact-head')) commit();
    else moveHeader(chat?.querySelector('.phone-head.pet-head'),active,commit);
  };
  const focus = (e: FocusEvent) => {
    const field = e.target;
    if (!(field instanceof HTMLElement) || field.id !== 'message') return;
    // Keep the tapped message action under the finger through its click.
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => apply(field, document.activeElement === field));
  };
  document.addEventListener('focusin', focus, true);
  document.addEventListener('focusout', focus, true);
  return () => {
    document.removeEventListener('focusin', focus, true);
    document.removeEventListener('focusout', focus, true);
    cancelAnimationFrame(frame);
    delete root.dataset.chatInput;
  };
}

// Some WebViews resize with the software keyboard. Others only pan and
// shrink the visual viewport. Apply the overlap once, never while zooming.
export function useVisualViewport() {
  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    const ios = root.dataset.platform === 'ios';
    const stopInput = root.dataset.platform === 'android' ? androidInput(root) : undefined;
    const style = root.style;
    type KeyboardFrame = { width: number; height: number; available: number };
    let native: KeyboardFrame | undefined;
    let android: {height: number; done: boolean} | undefined;
    let chat: HTMLElement | null = null;
    let expiry = 0;
    const clearAndroid = () => {
      clearTimeout(expiry);
      android = undefined;
      chat?.style.removeProperty('max-height');
      chat = null;
    };
    let previousHeight = 0;
    let previousField: Element | null = null;
    const clear = () => {
      style.removeProperty('--viewport-height');
      style.removeProperty('--viewport-offset');
      style.removeProperty('--viewport-bottom');
      style.removeProperty('--ios-rest-height');
      delete root.dataset.softKeyboard;
      delete root.dataset.sheetKeyboard;
      previousHeight = 0;
      previousField = null;
    };
    let frame = 0;
    let layoutHeight = innerHeight;
    let settled = 0;
    const measureView = () => {
      frame = 0;
      // While the IME moves, constrain the foreground conversation alone.
      // Hand off to the physical resize once both heights agree.
      // ResizeObserver still owns the reading anchor and bottom pinning.
      if (android?.done && Math.abs(android.height - innerHeight) < 2) clearAndroid();
      if (android && chat?.isConnected) {
        chat.style.maxHeight = 'calc(100% - 100dvh + ' + android.height + 'px)';
        return;
      }
      if (!android && stopInput && layoutHeight !== innerHeight) {
        // Android adjustResize already moved the layout viewport. Its visual
        // viewport may still describe the previous frame during dismissal.
        layoutHeight = innerHeight;
        clearTimeout(settled);
        settled = window.setTimeout(() => {
          settled = 0;
          update();
          revealAndroidField();
        }, 100);
        clear();
        return;
      }
      if (!android && stopInput && settled) return;
      if (native && Math.abs(native.width - innerWidth) > 1) native = undefined;
      // After a screenshot or an interrupted dismissal WebKit can retain the
      // keyboard's old viewport (sometimes even its old layout height). A
      // settled, unobscured UIKit frame wins until the next keyboard opens.
      if (native && native.available === native.height) {
        clear();
        if (native.height > innerHeight + 1) style.setProperty('--ios-rest-height', native.height + 'px');
        return;
      }
      style.removeProperty('--ios-rest-height');
      const height = android?.height ?? Math.min(Math.round(view.height), native?.available ?? innerHeight);
      // A disappearing WebView can report an empty visual viewport. Applying
      // that as keyboard overlap collapses both the app and its modal sheets.
      if (document.hidden || height <= 0 || innerWidth >= 1080 ||
          Math.abs(view.scale - 1) > 0.01 || innerHeight - height < 2) {
        clear();
        return;
      }
      // Native Android ends at a resized WebView. Keep that sheet fraction
      // throughout instead of switching temporarily to a full-height sheet.
      root.toggleAttribute('data-soft-keyboard', !android && innerHeight - height > 90);
      const field = (ios || stopInput) && document.activeElement?.matches(editor) ? document.activeElement : null;
      // Keep the background still through the last keyboard frame, even if
      // the sheet closes before the keyboard does. A new field takes over.
      if (field) root.toggleAttribute('data-sheet-keyboard', !!field.closest('dialog[open]'));
      const top = Math.min(innerHeight - height, Math.max(0, Math.round(view.offsetTop)));
      style.setProperty('--viewport-height', height + 'px');
      style.setProperty('--viewport-offset', top + 'px');
      style.setProperty('--viewport-bottom', innerHeight - top - height + 'px');
      if (field && (field !== previousField || height < previousHeight)) revealField(field);
      previousField = field;
      previousHeight = height;
    };
    function revealAndroidField() {
      const field = document.activeElement;
      if (stopInput && !document.hidden && field?.matches(editor) && field.id !== 'message') revealField(field);
    }
    const focusField = () => {
      if (settled) return;
      update();
      requestAnimationFrame(revealAndroidField);
    };
    const update = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(measureView);
    };
    const androidFrame = (event: Event) => {
      if (document.hidden || Math.abs(view.scale - 1) > .01) return;
      if (!android && !document.querySelector('dialog[open]')) {
        chat = document.querySelector('[data-phone-view=chat] > .stage:not([inert]) #message')?.closest('.chat') ?? null;
        if (chat) clear();
      }
      const detail: {height:number; done:boolean} = (event as CustomEvent).detail;
      // With a fast keyboard a newly opened sheet may still be sliding up
      // at the final IME inset. End only its entrance at that handoff.
      if (detail.done && detail.height < innerHeight) {
        const sheet = document.activeElement?.closest('dialog.sheet[open]');
        for (const animation of sheet?.getAnimations() ?? [])
          if (animation instanceof CSSAnimation && animation.animationName === 'sheetSlideUp') animation.finish();
      }
      android = detail;
      clearTimeout(expiry);
      // A rotation or suspended native animation can skip its last resize.
      expiry = window.setTimeout(() => {
        clearAndroid();
        update();
      }, 400);
      update();
    };
    const keyboardFrame = (event: Event) => {
      native = event.type === 'botmeldKeyboardFrame' ? event as Event & KeyboardFrame : undefined;
      update();
    };
    const reset = () => {
      clearAndroid();
      clearTimeout(settled);
      settled = 0;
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
    const stopTaps = isMobile(root.dataset.platform) ? dismissOnTap() : undefined;
    measureView();
    if (stopInput) {
      document.addEventListener('focusin', focusField);
      window.addEventListener('botmeldAndroidIme', androidFrame);
    }
    if (ios) {
      document.addEventListener('focusin', update);
      window.addEventListener('botmeldKeyboardChanging', keyboardFrame);
      window.addEventListener('botmeldKeyboardFrame', keyboardFrame);
    }
    document.addEventListener('visibilitychange', restore);
    document.addEventListener('pause', reset);
    document.addEventListener('resume', restore);
    window.addEventListener('pagehide', reset);
    window.addEventListener('pageshow', restore);
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      stopTaps?.();
      document.removeEventListener('focusin', focusField);
      window.removeEventListener('botmeldAndroidIme', androidFrame);
      stopInput?.();
      if (ios) {
        document.removeEventListener('focusin', update);
        window.removeEventListener('botmeldKeyboardChanging', keyboardFrame);
        window.removeEventListener('botmeldKeyboardFrame', keyboardFrame);
      }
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

// The visible track can shrink to zero. Keep the last readable layout
// underneath the chat on the left and sliding out on the right.
function useDockContent(width: number, overlay: boolean, property: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (overlay || width) ref.current!.style.setProperty(property, overlay ? '' : width + 'px');
  }, [width, overlay, property]);
  return ref;
}

export function useLayout(active: boolean) {
  const [size, setSize] = useState(layoutWidth);
  const [config, update] = useState(initial);
  const [drawer, draw] = useState<Side>();
  const [motion, animate] = useState(true);
  const [slide, setSlide] = useState<Slide>();
  const layout = measure(size, config, active, slide);
  const { narrow, compact } = layout;
  const left = slide?.side === 'left' ? slide.width : layout.left;
  const right = slide?.side === 'right' ? slide.width : layout.right;
  const expanded = right > 0 && config.right === 'full';
  // The left column and its title-bar controls share one stationary layout.
  const workspace = useDockContent(layout.left, narrow, '--nav-layout');
  const panelContent = useDockContent(expanded ? 0 : layout.right, compact, 'min-width');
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
    const from = e.clientX;
    const distance = (x: number) => side === 'left' ? x : size - x;
    // Pick up a moving separator where it is painted, even mid-transition.
    const base = bar.parentElement!.querySelector(':scope > .' + side)!.getBoundingClientRect().width;
    const offset = base ? base - distance(from) : 0;
    let last = config,
      didMove = false,
      sliding = false,
      closing = base > 0,
      turn = base;
    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== key || (!didMove && Math.abs(ev.clientX - from) < 3)) return;
      didMove = true;
      const raw = Math.max(0, distance(ev.clientX) + offset);
      // Ignore release jitter for the direction only. Every pixel still moves
      // the divider, including when reversing before the dock has disappeared.
      if (raw >= min[side] || raw <= turn - 6) closing = true;
      else if (raw >= turn + 6) closing = false;
      turn = raw >= min[side] ? raw : closing ? Math.min(turn, raw) : Math.max(turn, raw);
      sliding = raw < min[side];
      setSlide(sliding ? {side, width: raw} : undefined);
      const next = resize(size, config, side, Math.max(min[side], raw), last[side], active);
      if (sliding) animate(false);
      if (last[side] === next[side] && last.width[side] === next.width[side]) return;
      animate(last[side] !== next[side] && (last[side] === 'full' || next[side] === 'full'));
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
      setSlide(undefined);
      if (!ok) update(config);
      else if (sliding && closing) change({ ...config, [side]: 'closed' });
      else if (didMove) change(last);
      else if (config[side] !== 'open') update({ ...config, [side]: 'open' });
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
  // Fade the compact wordmark over the last 56px before the 560px breakpoint.
  const relayDetail = expanded ? 1 : bounded((size - right - 559) / 56, 0, 1);
  return {
    drawer,
    expanded,
    workspace,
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
      '--relay-detail': relayDetail,
      // The compact logo follows the toggle until its center settles at 20px.
      // Reserve its width while visible, then release the space continuously.
      '--relay-safe': Math.max(14, 100 + 68 * relayDetail - Math.min(left, 20) - Math.max(0, left - 104)) + 'px',
      '--right-fade': Math.max(0, 1 - right / min.right),
      '--chat-min': chat + 'px',
    } as CSSProperties,
  };
}
