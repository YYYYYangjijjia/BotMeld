import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { PanelRoute } from './context.ts';
import { commitPage, pageSwipe, type TabDrag } from './phoneTabs.ts';
import { onPhoneBackground, verticalPan } from './usePhoneSwipe.ts';

// Mobile Back climbs the current file hierarchy, regardless of how the
// preview was opened. It never walks the desktop tab history.
export function panelParent(route: PanelRoute): PanelRoute | undefined {
  if (route.tab === 'matters' && route.matterRef) return { ...route, matterRef:undefined };
  if (route.tab !== 'files') return;
  if (route.report || route.linkedFile) return { ...route, report: undefined, linkedFile: undefined };
  const dir = route.directory;
  if (!dir) return;
  if (dir.item) return { ...route, directory: { ...dir, item: undefined } };
  if (dir.path) return { ...route, directory: { ...dir, path: dir.path.split('/').slice(0, -1).join('/') } };
}

function ownsPan(el: Element, panel: HTMLElement) {
  if (el.closest('dialog,.tabs,.grip,.mention-options,select,input,textarea,[contenteditable=true],[role=slider],.orbit,.relation-map,canvas')) return true;
  for (let n: Element | null = el; n && n !== panel; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
  }
  return false;
}

type Point = {
  x: number; y: number; at: number; distance: number; velocity: number; target: HTMLElement;
  turn?: TabDrag;
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = 'cubic-bezier(.22,1,.36,1)';

const activePage = (panel: HTMLElement) =>
  panel.querySelector<HTMLElement>('.panel-content > :is(.panel-body,.board-panel):not([hidden])');

export function usePhonePanel(
  root: RefObject<HTMLElement | null>, route: PanelRoute | undefined, active: boolean,
  visit: (page: PanelRoute) => void, close: () => void,
) {
  const back = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ visit, close });
  useLayoutEffect(() => { latest.current = { visit, close }; });
  const half = route?.kind === 'bot' && !route.full;
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!active || !route) {
      opened.current = false;
      return;
    }
    const panel = root.current!.querySelector<HTMLElement>('#work-panel')!;
    const parent = panelParent(route);
    const surface = parent ? panel.querySelector<HTMLElement>('.panel-body:not([hidden])') ?? panel : panel;
    const translate = (px: number) => half ? '0 ' + px + 'px' : px + 'px 0';
    let motion: Animation | undefined;
    let moving: Point | undefined;
    let leaving = false;
    if (!opened.current && !reduced()) {
      motion = panel.animate([{translate: half ? '0 100%' : '100% 0'}, {translate:'0 0'}],
        {duration: 245, easing: ease});
    }
    opened.current = true;
    function finish(commit: boolean) {
      if (leaving) return;
      const turn = moving?.turn;
      const moved = moving?.distance;
      moving = undefined;
      if (turn) return turn.finish(commit);
      if (!moved && !commit) {
        surface.style.removeProperty('translate');
        return;
      }
      // A grip drag or an interrupted entrance can already be partway out.
      const from = getComputedStyle(surface).translate;
      surface.style.removeProperty('translate');
      motion?.cancel();
      leaving = commit;
      const done = () => {
        if (!commit) return;
        if (parent) latest.current.visit(parent);
        else latest.current.close();
      };
      if (reduced()) return done();
      const end = half ? panel.offsetHeight : panel.offsetWidth;
      const slide = motion = surface.animate([
        { translate: from },
        { translate: translate(commit ? end : 0) },
      ], {duration: commit ? 185 : 155, easing: ease, fill:'both'});
      slide.onfinish = () => {
        if (motion !== slide) return;
        // Commit the previous page before dropping the filled final frame.
        if (commit) flushSync(done);
        slide.cancel();
      };
    }
    back.current = () => {
      if (moving?.turn) finish(false);
      finish(true);
    };
    const cancel = () => { if (moving) finish(false); };
    const start = (e: TouchEvent) => {
      cancel();
      if (leaving || e.touches.length !== 1 || document.querySelector('dialog[open]') ||
        window.getSelection()?.isCollapsed === false) return;
      const target = e.target as HTMLElement;
      if (ownsPan(target, panel)) return;
      if (half) {
        if (!target.closest('.panel-body')) return;
        for (let n: HTMLElement | null = target; n && n !== panel; n = n.parentElement)
          if (n.scrollTop > 0) return;
      }
      const finger = e.touches[0];
      moving = { x: finger.clientX, y: finger.clientY, at: e.timeStamp, target, distance: 0, velocity: 0 };
    };
    let dragOffset: number | undefined;
    const move = (e: TouchEvent) => {
      const s = moving;
      if (!s) return;
      if (!e.cancelable || e.touches.length !== 1 || document.querySelector('dialog[open]')) return cancel();
      const dx = e.touches[0].clientX - s.x, dy = e.touches[0].clientY - s.y;
      const delta = half ? dy : dx;
      if (dragOffset === undefined) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
        if (verticalPan(dx, dy) !== half || (half && (s.target.closest('.panel-body')?.scrollTop ?? 0) > 0))
          return cancel();
        // A detail view returns to its own list before the parent page.
        const turn = half || (parent && dx > 0) ? undefined : pageSwipe(panel, s.x, dx, () => activePage(panel));
        if (turn && turn !== 'back') s.turn = turn;
        else if (delta <= 0) return cancel();
        dragOffset = 0;
        // A swipe can take over an entrance or a cancelled drag in flight.
        if (!s.turn && motion && motion.playState !== 'idle' && motion.playState !== 'finished') {
          const axis = half ? 'top' : 'left';
          const before = surface.getBoundingClientRect()[axis];
          motion.cancel();
          dragOffset = before - surface.getBoundingClientRect()[axis];
          s.distance = dragOffset;
        }
      }
      e.preventDefault();
      const d = Math.max(0, s.turn ? -s.turn.step * dx : delta + dragOffset);
      s.velocity = (d - s.distance) / Math.max(1, e.timeStamp - s.at);
      s.at = e.timeStamp;
      s.distance = d;
      if (s.turn) s.turn.move(d);
      else surface.style.translate = translate(d);
    };
    const end = (e: TouchEvent) => {
      if (!moving || dragOffset === undefined) return cancel();
      if (e.cancelable) e.preventDefault();
      const { distance, velocity, at } = moving;
      if (moving.turn) return finish(commitPage(panel.clientWidth, distance, e.timeStamp - at < 95 ? velocity : 0));
      const threshold = half ? 72 : Math.min(104, panel.clientWidth * .28);
      finish(distance >= threshold || (distance >= 24 && e.timeStamp - at < 95 && velocity > .42));
    };
    const begin = (e: TouchEvent) => { dragOffset = undefined; start(e); };
    panel.addEventListener('touchstart', begin, {passive:true});
    panel.addEventListener('touchmove', move, {passive:false});
    panel.addEventListener('touchend', end, {passive:false});
    panel.addEventListener('touchcancel', cancel);
    window.addEventListener('blur', cancel);
    const unsubscribe = onPhoneBackground(cancel);
    return () => {
      unsubscribe();
      back.current = undefined;
      panel.removeEventListener('touchstart', begin);
      panel.removeEventListener('touchmove', move);
      panel.removeEventListener('touchend', end);
      panel.removeEventListener('touchcancel', cancel);
      window.removeEventListener('blur', cancel);
      if (motion) motion.onfinish = null;
      motion?.cancel();
      moving?.turn?.clear();
      surface.style.removeProperty('translate');
    };
  }, [root, active, route, half]);
  return () => back.current?.();
}
