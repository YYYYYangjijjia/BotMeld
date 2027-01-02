import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { horizontalPan, onPhoneBackground } from './usePhoneSwipe.ts';

type View = 'home' | 'chat';
type Stroke = {
  x: number; y: number; width: number; last: number; at: number; speed: number; offset?: number;
  rail?: boolean;
  caught?: boolean;
};

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const blocked = () => document.querySelector('dialog[open], .voice-room, [data-message-body=select]') || window.getSelection()?.isCollapsed === false;

function ownsSwipe(target: Element, stage: Element, dx: number) {
  // The photo strip has its own pointer gesture, including edge resistance.
  if (target.closest('.phone-composer, input, textarea, select, [contenteditable], [role=slider], .voice-pad, .sent-strip, video, audio')) return true;
  for (let el: Element | null = target; el && el !== stage; el = el.parentElement) {
    const extent = el.scrollWidth - el.clientWidth;
    if (extent > 2 && (dx < 0 ? el.scrollLeft < extent - 2 : el.scrollLeft > 2) && /auto|scroll/.test(getComputedStyle(el).overflowX))
      return true;
  }
  return false;
}

// WebViews latch a touch to the first scroller until lift-off. For tall
// tool blocks, consume the available distance and pass only the remainder
// to this conversation. Short blocks and horizontal gestures stay native.
function chainToolScroll(root: HTMLElement, signal: AbortSignal) {
  let drag: {pre: HTMLElement; log: HTMLElement; x: number; y: number; at: number; speed: number; vertical: boolean} | undefined;
  let frame = 0;
  function stop() {
    drag = undefined;
    cancelAnimationFrame(frame);
  }
  function shift({pre,log}: NonNullable<typeof drag>, dy: number) {
    const top = pre.scrollTop;
    const next = Math.max(0,Math.min(pre.scrollHeight-pre.clientHeight,top+dy));
    if (next !== top) pre.scrollTop = next;
    const rest = dy - (next-top);
    if (Math.abs(rest) > .01) log.scrollTop += rest;
  }
  root.addEventListener('touchstart', e => {
    stop();
    if (e.touches.length !== 1 || !(e.target instanceof Element)) return;
    const pre = e.target.closest<HTMLElement>('.tool pre, .rich pre, .rich .table-scroll');
    const log = pre?.closest<HTMLElement>('.bubbles');
    if (!pre || !log || pre.scrollHeight <= pre.clientHeight || blocked()) return;
    const {clientX:x,clientY:y} = e.touches[0];
    drag = {pre,log,x,y,at:e.timeStamp,speed:0,vertical:false};
  }, {passive:true,signal});
  root.addEventListener('touchmove', e => {
    const d = drag;
    if (!d) return;
    if (!e.cancelable || e.touches.length !== 1 || blocked()) return stop();
    const dy = d.y - e.touches[0].clientY;
    if (!d.vertical && Math.abs(dy) <= Math.abs(d.x-e.touches[0].clientX)) return stop();
    d.vertical = true;
    e.preventDefault();
    const dt = Math.max(1,e.timeStamp-d.at);
    d.speed += (dy/dt-d.speed)*(1-Math.exp(-dt/40));
    d.at = e.timeStamp;
    d.y = e.touches[0].clientY;
    shift(d,dy);
  }, {passive:false,signal});
  root.addEventListener('touchend', e => {
    const d = drag;
    drag = undefined;
    if (!d?.vertical || reduced() || e.timeStamp-d.at>80) return;
    let v = Math.max(-3,Math.min(3,d.speed)), last = performance.now();
    function glide(now: number) {
      const dt = Math.max(0,Math.min(40,now-last));
      last = now;
      if (!d?.pre.isConnected || blocked() || Math.abs(v)<.04) return;
      shift(d,v*dt);
      v *= Math.exp(-dt/180);
      frame = requestAnimationFrame(glide);
    }
    frame = requestAnimationFrame(glide);
  }, {passive:true,signal});
  root.addEventListener('touchcancel',stop,{signal});
  window.addEventListener('blur',stop,{signal});
  signal.addEventListener('abort',stop,{once:true});
}

// The list stays mounted behind the conversation. Only the two surfaces and
// the shade move, without rendering the message history on each touchmove.
export function usePhoneChat(
  workspace: RefObject<HTMLDivElement | null>, view: View | undefined, active: boolean,
  session: string | undefined, returnsHome: boolean, navigateBack: () => void, enableRail: boolean,
) {
  const [rail, setRail] = useState<'moving' | 'open'>();
  const toggle = useRef<(open: boolean, closed?:()=>void) => void>(undefined);
  const previous = useRef(view);
  const latest = useRef(navigateBack);
  const pop = useRef<() => void>(undefined);
  useLayoutEffect(() => { latest.current = navigateBack; });
  useLayoutEffect(() => {
    const push = previous.current === 'home' && view === 'chat';
    previous.current = view;
    if (view !== 'chat' || !active) return;
    const root = workspace.current!;
    const android = window.botmeld?.kind === 'android';
    const stage = root.querySelector<HTMLElement>(':scope > .stage')!;
    const home = root.querySelector<HTMLElement>(':scope > .home-layer')!;
    const shade = home.querySelector<HTMLElement>('.chat-shade')!;
    const drawer = root.querySelector<HTMLElement>(':scope > .bot-rail');
    const dim = root.querySelector<HTMLElement>(':scope > .bot-dim');
    let expanded = false;
    const surfaces = [stage, home, shade];
    const position = () => stage.getBoundingClientRect().left - root.getBoundingClientRect().left;
    const progress = (s: Stroke) => Math.min(1, Math.max(0, (s.last + (s.offset ?? 0)) / s.width));
    const frame = (p: number) => [
      { transform: 'translate3d(' + p * 100 + '%,0,0)' },
      { transform: 'translate3d(' + (p - 1) * 26 + '%,0,0)' },
      { opacity: String(.14 * (1 - p)) },
    ];
    let stroke: Stroke | undefined;
    let animations: Animation[] = [];
    let leaving = false;
    let draw = 0;
    let settlingRail = false;
    const stop = () => {
      settlingRail = false;
      delete root.dataset.railSettling;
      cancelAnimationFrame(draw);
      draw = 0;
      for (const a of animations) {
        a.onfinish = null;
        a.cancel();
      }
      animations = [];
    };
    const clearStyles = () => {
      delete root.dataset.railDrag;
      delete root.dataset.chatMotion;
      stage.style.removeProperty('transform');
      home.style.removeProperty('transform');
      shade.style.removeProperty('opacity');
      drawer?.style.removeProperty('transform');
      dim?.style.removeProperty('opacity');
    };
    const reset = () => {
      stop();
      stroke = undefined;
      leaving = false;
      clearStyles();
      setRail(expanded ? 'open' : undefined);
    };
    const railFrame = (p: number, width: number) => [
      { transform: 'translate3d(' + -p * width + 'px,0,0)' },
      { transform: 'translate3d(' + (1 - p) * 100 + '%,0,0)' },
      { opacity: String(p) },
    ];
    const dismissKeyboard = () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    };
    const settleRail = (from: number, open: boolean, velocity = 0, closed?:()=>void) => {
      if (!drawer || !dim) return;
      expanded = open;
      const width = drawer.offsetWidth;
      const to = Number(open);
      if (reduced() || from === to) { reset(); closed?.(); return; }
      if (android) {
        // Keep the composited layers, drawer and chat inert state unchanged
        // from the last drag frame through release. A rerender here used
        // to expose the entire chat tree before the first settling frame.
        stop();
        stroke = undefined;
        if (!drawer.firstElementChild) flushSync(() => setRail('moving'));
        root.dataset.railDrag = '';
        root.dataset.railSettling = '';
      } else {
        reset();
        setRail(open ? 'open' : 'moving');
      }
      const a = railFrame(from, width), b = railFrame(to, width);
      // Preserve the full-length curve for taps. On a flick, match the
      // initial slope to the release velocity over the remaining distance.
      settlingRail = true;
      const distance = Math.abs(to - from);
      const duration = android ? Math.max(80, 235 * Math.sqrt(distance)) : 235;
      const speed = velocity * (open ? -1 : 1);
      const y = android && speed > 0 ? Math.max(.25, Math.min(1, .22 * speed * duration / (width * distance))) : 1;
      animations = [stage, drawer, dim].map((el,i) => el.animate([a[i], b[i]], {
        duration, easing: 'cubic-bezier(.22,' + y + ',.36,1)', fill: 'both',
      }));
      if (android) {
        const start = document.timeline.currentTime;
        if (start != null) for (const a of animations) a.startTime = start;
      }
      animations[0].onfinish = () => {
        if (android) flushSync(() => setRail(open ? 'open' : undefined));
        stop();
        clearStyles();
        if (!android) setRail(open ? 'open' : undefined);
        // Changing topics changes the back route and tears down this gesture.
        // Commit only after the drawer returns the stage, never on cancellation.
        closed?.();
      };
    };
    if (drawer) toggle.current = (open,closed) => {
      if (leaving || (open && blocked())) return;
      if (open) dismissKeyboard();
      settleRail(Math.max(0, -position() / drawer.offsetWidth), open, 0, closed);
    };
    const slide = (from: number, to: number, duration: number) => {
      stop();
      leaving = to === 1;
      if (from === to || reduced()) {
        if (leaving) flushSync(latest.current);
        return reset();
      }
      root.dataset.chatMotion = 'settle';
      const start = frame(from), end = frame(to);
      animations = surfaces.map((el, i) => el.animate([start[i], end[i]], {
        duration, easing:'cubic-bezier(.32,.72,0,1)', fill:'both',
      }));
      animations[0].onfinish = () => {
        if (leaving) flushSync(latest.current);
        // A new finger can already be down as the entrance finishes.
        stop();
        clearStyles();
      };
    };
    if (push && !reduced()) slide(1, 0, 280);
    pop.current = () => {
      if (leaving) return;
      if (expanded) return toggle.current?.(false);
      if (!returnsHome || reduced()) return latest.current();
      stroke = undefined;
      slide(position() / stage.clientWidth, 1, 260);
    };
    const releaseTouch = () => { stroke = undefined; };
    const start = (e: TouchEvent) => {
      if (leaving) return;
      if (stroke) reset();
      if (e.touches.length !== 1 || !(e.target instanceof Element) || blocked()) return;
      // The moving drawer and shade are inert. During either settle the
      // workspace itself may receive the next touch, even above the drawer.
      const caught = android && settlingRail;
      if (!caught && !(expanded ? drawer?.contains(e.target) || dim === e.target : stage.contains(e.target))) return;
      // Only take over a running settle once horizontal intent is clear.
      const {clientX:x, clientY:y} = e.touches[0];
      stroke = {x, y, last:0, speed:0, at:e.timeStamp, width:stage.clientWidth, caught};
    };
    const move = (e: TouchEvent) => {
      const s = stroke;
      if (!s) return;
      if (e.defaultPrevented && s.offset === undefined) return releaseTouch();
      if (e.touches.length !== 1 || !e.cancelable || ((!android || s.offset === undefined) && blocked())) return s.caught && s.offset === undefined ? releaseTouch() : reset();
      const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y;
      if (s.offset === undefined) {
        if (!horizontalPan(dx,dy)) {
          if (Math.abs(dy) >= 18) releaseTouch();
          return;
        }
        if ((!s.caught && !expanded && ownsSwipe(e.target as Element, stage, dx)) || (dx < 0 && !drawer)) {
          stroke = undefined;
          return;
        }
        // Catch an unfinished push or snap-back at its rendered position.
        s.rail = s.caught || expanded || dx < 0;
        s.offset = animations.length || expanded ? position() : 0;
        if (s.rail && android) s.width = drawer!.offsetWidth;
        stop();
        clearStyles();
        if (s.rail) {
          if (!android) s.width = drawer!.offsetWidth;
          if (!expanded) dismissKeyboard();
          if (!expanded && !reduced()) {
            if (android) {
              // The preview is already mounted. Keep the drag entirely in
              // the three layers until the drawer reaches its destination.
              if (!drawer!.firstElementChild) flushSync(() => setRail('moving'));
              root.dataset.railDrag = '';
            } else setRail('moving');
          }
        } else {
          setRail(undefined);
          if (returnsHome && !reduced()) root.dataset.chatMotion = 'drag';
        }
      }
      e.preventDefault();
      const dt = e.timeStamp - s.at;
      if (dt > 0) {
        const speed = (dx - s.last) / dt;
        s.speed = android && s.rail && s.last && dt<80 ? .65*speed+.35*s.speed : speed;
      }
      s.last = dx;
      s.at = e.timeStamp;
      if (draw || reduced() || (!s.rail && !returnsHome)) return;
      const paint = () => {
        draw = 0;
        if (stroke !== s) return;
        const current = s.rail
          ? railFrame(Math.max(0, Math.min(1, -(s.last + s.offset!) / s.width)), s.width)
          : frame(progress(s));
        (s.rail ? [stage, drawer!, dim!] : surfaces).forEach((el,i) => Object.assign(el.style, current[i]));
      };
      // Apply the first frame immediately after cancellation so there is
      // never a paint at the resting transform between two opposite swipes.
      if (android && !s.rail) draw = requestAnimationFrame(paint);
      else paint();
    };
    const end = (e: TouchEvent) => {
      const s = stroke;
      if (s?.offset === undefined) return releaseTouch();
      stroke = undefined;
      if (e.cancelable) e.preventDefault();
      if (blocked()) return reset();
      if (s.rail) {
        // A fast Android swipe can end between two delivered move events.
        const endX = android ? e.changedTouches?.[0]?.clientX : undefined;
        const dx = endX == null ? s.last : endX - s.x;
        const p = Math.max(0, Math.min(1, -(dx + s.offset) / s.width));
        // touchend can be far ahead of the last move delivered by WebView.
        // Use it to decide intent, never to jump the painted surface.
        const from = android ? Math.max(0, Math.min(1, -(s.last + s.offset) / s.width)) : p;
        const flick = Math.abs(s.last) >= 16 && e.timeStamp - s.at <= 90 && Math.abs(s.speed) >= .38;
        const target = flick ? s.speed < 0 : s.caught ? p >= .5 : expanded ? p > .68 : p >= .32;
        return settleRail(from, target, flick ? s.speed : 0);
      }
      const p = progress(s);
      const commit = p >= .32 || (s.last >= 24 && e.timeStamp - s.at <= 90 && s.speed >= .45);
      // Another chat or a work panel in history owns its own return path.
      if (!returnsHome) {
        reset();
        if (commit) latest.current();
        return;
      }
      slide(p, commit ? 1 : 0, commit ? 200 : 180);
    };
    const cancel = () => {
      if (stroke?.offset === undefined) releaseTouch();
      else if (android && stroke.rail) settleRail(Math.min(1, Math.max(0, -position()/stroke.width)), expanded);
      else reset();
    };
    const controller = new AbortController();
    const {signal} = controller;
    chainToolScroll(root,signal);
    root.addEventListener('touchstart', start, {signal, passive:true});
    root.addEventListener('touchmove', move, {signal, passive:false});
    root.addEventListener('touchend', end, {signal, passive:false});
    root.addEventListener('touchcancel', cancel, {signal});
    root.addEventListener('pointercancel', cancel, {signal});
    const off = onPhoneBackground(reset);
    window.addEventListener('blur', reset, {signal});
    return () => {
      toggle.current = undefined;
      expanded = false;
      pop.current = undefined;
      controller.abort();
      off();
      reset();
    };
  }, [workspace, view, active, session, returnsHome, enableRail]);
  return { rail, openRail: () => toggle.current?.(true), closeRail: (closed?:()=>void) => toggle.current?.(false,closed),
    chatBack: () => pop.current ? pop.current() : latest.current() };
}
