import { flushSync } from 'react-dom';

// Mark the page's own tab strip, never its filters or nested view selectors.
// Reading the visible buttons also handles role-dependent tabs, translations
// and dialogs whose previous page is still mounted underneath the current one.
export function pageSwipe(root: HTMLElement, x: number, dx: number, body: () => HTMLElement | null) {
  const strip = Array.from(root.querySelectorAll<HTMLElement>('[data-page-tabs]'))
    .find(row => row.clientWidth && !row.closest('[hidden],[inert]'));
  if (!strip) return;
  const tabs = Array.from(strip.querySelectorAll<HTMLButtonElement>(':scope > button[aria-pressed]'))
    .filter(button => button.offsetWidth);
  const index = tabs.findIndex(button => button.getAttribute('aria-pressed') === 'true');
  if (tabs.length < 2 || index < 0) return;
  // Use the unscrolled first column. Wide two-way segments must still leave
  // room to swipe to the preceding page with a thumb near the middle.
  const firstEnd = tabs[0].getBoundingClientRect().right + strip.scrollLeft;
  const edge = Math.min(firstEnd, innerWidth / (tabs.length === 2 ? 4 : 3));
  if (dx > 0 && (!index || x <= edge)) return 'back' as const;
  const step = dx < 0 ? 1 : -1;
  const next = tabs[index + step];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const preview = reduced ? null : body();
  const translate = (x: number) => x + 'px 0';
  const limit = next && !next.disabled ? 54 : 16;
  for (const a of preview?.getAnimations() ?? []) if (a.id === 'page-swipe') a.cancel();
  const clear = () => preview?.style.removeProperty('translate');
  return {
    step,
    clear,
    move(distance: number) {
      if (preview) preview.style.translate = translate(-step * limit * (1 - Math.exp(-distance / 100)));
    },
    finish(commit: boolean) {
      const from = preview?.style.translate;
      clear();
      // Wait for release before mounting the adjacent page. Use the same
      // action as a tap and ignore a route change during a held gesture.
      const change = commit && next && !next.disabled && next.offsetWidth && root.contains(next)
        && tabs[index].getAttribute('aria-pressed') === 'true';
      if (change) flushSync(() => next.click());
      if (!from || reduced) return;
      body()?.animate([
        {translate: change ? translate(step * 42) : from, opacity: change ? .68 : 1},
        {translate: '0 0', opacity: 1},
      ], {id:'page-swipe', duration:change ? 190 : 155, easing:'cubic-bezier(.22,1,.36,1)'});
    },
  };
}

export type TabDrag = Exclude<ReturnType<typeof pageSwipe>, 'back' | undefined>;

export function commitPage(width: number, distance: number, velocity: number) {
  return distance >= Math.min(64, width * .16) || (distance >= 24 && velocity > .42);
}
