import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { horizontalPan, onPhoneBackground } from './usePhoneSwipe.ts';

type View = 'home' | 'chat';
type Stroke = {
  x: number; y: number; width: number; last: number; at: number; speed: number; offset?: number;
};

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const blocked = () => document.querySelector('dialog[open], .voice-room') || window.getSelection()?.isCollapsed === false;

function ownsSwipe(target: Element, stage: Element) {
  if (target.closest('input, textarea, select, [contenteditable=true], [role=slider], .voice-pad, .sent-strip, video, audio')) return true;
  // A right swipe first scrolls a wide table or code block back to its start.
  for (let el: Element | null = target; el && el !== stage; el = el.parentElement) {
    if (el.scrollLeft > 2 && el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX))
      return true;
  }
  return false;
}

// The list stays mounted behind the conversation. Only the two surfaces and
// the shade move, without rendering the message history on each touchmove.
export function usePhoneChat(
  workspace: RefObject<HTMLDivElement | null>, view: View | undefined, active: boolean,
  session: string | undefined, returnsHome: boolean, navigateBack: () => void,
) {
  const previous = useRef(view);
  const latest = useRef(navigateBack);
  const pop = useRef<() => void>(undefined);
  useLayoutEffect(() => { latest.current = navigateBack; });
  useLayoutEffect(() => {
    const push = previous.current === 'home' && view === 'chat';
    previous.current = view;
    if (view !== 'chat' || !active) return;
    const root = workspace.current!;
    const stage = root.querySelector<HTMLElement>(':scope > .stage')!;
    const home = root.querySelector<HTMLElement>(':scope > .home-layer')!;
    const shade = home.querySelector<HTMLElement>('.chat-shade')!;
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
    const stop = () => {
      for (const a of animations) {
        a.onfinish = null;
        a.cancel();
      }
      animations = [];
    };
    const clearStyles = () => {
      delete root.dataset.chatMotion;
      stage.style.removeProperty('transform');
      home.style.removeProperty('transform');
      shade.style.removeProperty('opacity');
    };
    const reset = () => {
      stop();
      stroke = undefined;
      leaving = false;
      clearStyles();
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
      if (!returnsHome || reduced()) return latest.current();
      stroke = undefined;
      slide(position() / stage.clientWidth, 1, 260);
    };
    const start = (e: TouchEvent) => {
      if (leaving) return;
      if (stroke) reset();
      if (e.touches.length !== 1 || !(e.target instanceof Element) || blocked() || ownsSwipe(e.target, stage)) return;
      const {clientX:x, clientY:y} = e.touches[0];
      stroke = {x, y, last:0, speed:0, at:e.timeStamp, width:stage.clientWidth};
    };
    const move = (e: TouchEvent) => {
      const s = stroke;
      if (!s) return;
      if (e.touches.length !== 1 || !e.cancelable || blocked()) return reset();
      const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y;
      if (s.offset === undefined) {
        if (!horizontalPan(dx,dy)) {
          if (Math.abs(dy) >= 18) stroke = undefined;
          return;
        }
        if (dx < 0) { stroke = undefined; return; }
        // Catch an unfinished push or snap-back at its rendered position.
        s.offset = animations.length ? position() : 0;
        stop();
        if (returnsHome && !reduced()) root.dataset.chatMotion = 'drag';
      }
      e.preventDefault();
      const dt = e.timeStamp - s.at;
      if (dt > 0) s.speed = (dx - s.last) / dt;
      s.last = dx;
      s.at = e.timeStamp;
      if (!returnsHome || reduced()) return;
      const current = frame(progress(s));
      surfaces.forEach((el,i) => Object.assign(el.style, current[i]));
    };
    const end = (e: TouchEvent) => {
      const s = stroke;
      stroke = undefined;
      if (s?.offset === undefined) return;
      if (e.cancelable) e.preventDefault();
      if (blocked()) return reset();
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
    const cancel = () => { if (stroke) reset(); };
    const controller = new AbortController();
    const {signal} = controller;
    stage.addEventListener('touchstart', start, {signal, passive:true});
    stage.addEventListener('touchmove', move, {signal, passive:false});
    stage.addEventListener('touchend', end, {signal, passive:false});
    stage.addEventListener('touchcancel', cancel, {signal});
    stage.addEventListener('pointercancel', cancel, {signal});
    const off = onPhoneBackground(reset);
    window.addEventListener('blur', reset, {signal});
    return () => {
      pop.current = undefined;
      controller.abort();
      off();
      reset();
    };
  }, [workspace, view, active, session, returnsHome]);
  return () => pop.current ? pop.current() : latest.current();
}
