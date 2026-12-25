import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { panelTabRoute, projectTabs, type PanelRoute } from './context.ts';
import { onPhoneBackground, verticalPan } from './usePhoneSwipe.ts';

// Mobile Back climbs the current file hierarchy, regardless of how the
// preview was opened. It never walks the desktop tab history.
export function panelParent(route: PanelRoute): PanelRoute | undefined {
  if (route.tab !== 'files') return;
  if (route.report || route.linkedFile) return { ...route, report: undefined, linkedFile: undefined };
  const dir = route.directory;
  if (!dir) return;
  if (dir.item) return { ...route, directory: { ...dir, item: undefined } };
  if (dir.path) return { ...route, directory: { ...dir, path: dir.path.split('/').slice(0, -1).join('/') } };
}

function ownsPan(el: Element, panel: HTMLElement) {
  if (el.closest('dialog,.tabs,.grip,select,input,textarea,[contenteditable=true],[role=slider],.orbit,.relation-map,canvas')) return true;
  for (let n: Element | null = el; n && n !== panel; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
  }
  return false;
}

type Point = {
  x: number; y: number; at: number; distance: number; velocity: number; target: HTMLElement;
  step?: 1 | -1;
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = 'cubic-bezier(.22,1,.36,1)';

// Measure the first tab at its unscrolled position. An overflowing translated
// tab strip can scroll Overview offscreen when centering the active tab.
function overviewEnd(panel: HTMLElement) {
  const strip = panel.querySelector<HTMLElement>('.panel-head .tabs');
  const first = strip?.firstElementChild;
  return first ? first.getBoundingClientRect().right - panel.getBoundingClientRect().left + strip.scrollLeft : 0;
}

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
  const enteringTab = useRef(0);
  useLayoutEffect(() => {
    const direction = enteringTab.current;
    enteringTab.current = 0;
    if (!active || !route) {
      opened.current = false;
      return;
    }
    const panel = root.current!.querySelector<HTMLElement>('#work-panel')!;
    const parent = panelParent(route);
    const index = route.kind === 'project' && route.full ? projectTabs.indexOf(route.tab) : -1;
    const surface = parent ? panel.querySelector<HTMLElement>('.panel-body:not([hidden])') ?? panel : panel;
    const translate = (px: number) => half ? '0 ' + px + 'px' : px + 'px 0';
    let motion: Animation | undefined;
    let preview: HTMLElement | null = null;
    let settle: Animation | undefined;
    let moving: Point | undefined;
    let leaving = false;
    if (!opened.current && !reduced()) {
      motion = panel.animate([{translate: half ? '0 100%' : '100% 0'}, {translate:'0 0'}],
        {duration: 245, easing: ease});
    } else if (direction && !reduced()) {
      settle = activePage(panel)?.animate([
        { translate: translate(direction * 42), opacity: .68 }, { translate: '0 0', opacity: 1 },
      ], { duration: 190, easing: ease });
    }
    opened.current = true;
    // Only the active body follows the drag. Keep the caption still and avoid
    // loading neighboring boards, files or 3D views until release.
    const finishTab = (step: number, commit: boolean) => {
      const next = projectTabs[index + step];
      const from = preview?.style.translate;
      preview?.style.removeProperty('translate');
      preview = null;
      if (commit && next) {
        enteringTab.current = step;
        flushSync(() => latest.current.visit(panelTabRoute(route, next)));
      } else if (from && !reduced()) {
        settle = activePage(panel)?.animate([{ translate: from }, { translate: '0 0' }],
          { duration: 155, easing: ease });
      }
    };
    function finish(commit: boolean) {
      if (leaving) return;
      const step = moving?.step;
      const moved = moving?.distance;
      moving = undefined;
      if (step) return finishTab(step, commit);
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
      if (moving?.step) finish(false);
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
        // The entire Overview page and the vertical strip below its tab go
        // back. A file detail keeps its existing one-level return gesture.
        settle?.cancel();
        if (index >= 0 && (dx < 0 || (index > 0 && !parent && s.x > overviewEnd(panel)))) {
          s.step = dx < 0 ? 1 : -1;
          preview = reduced() ? null : activePage(panel);
        } else if (delta <= 0) return cancel();
        dragOffset = 0;
        // A swipe can take over an entrance or a cancelled drag in flight.
        if (!s.step && motion && motion.playState !== 'idle' && motion.playState !== 'finished') {
          const axis = half ? 'top' : 'left';
          const before = surface.getBoundingClientRect()[axis];
          motion.cancel();
          dragOffset = before - surface.getBoundingClientRect()[axis];
          s.distance = dragOffset;
        }
      }
      e.preventDefault();
      const d = Math.max(0, s.step ? -s.step * dx : delta + dragOffset);
      s.velocity = (d - s.distance) / Math.max(1, e.timeStamp - s.at);
      s.at = e.timeStamp;
      s.distance = d;
      if (s.step) {
        const limit = projectTabs[index + s.step] ? 54 : 16;
        if (preview) preview.style.translate = translate(-s.step * limit * (1 - Math.exp(-d / 100)));
      } else surface.style.translate = translate(d);
    };
    const end = (e: TouchEvent) => {
      if (!moving || dragOffset === undefined) return cancel();
      if (e.cancelable) e.preventDefault();
      const { distance, velocity, at } = moving;
      const threshold = moving.step ? Math.min(64, panel.clientWidth * .16) : half ? 72 : Math.min(104, panel.clientWidth * .28);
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
      settle?.cancel();
      preview?.style.removeProperty('translate');
      surface.style.removeProperty('translate');
    };
  }, [root, active, route, half]);
  return () => back.current?.();
}
