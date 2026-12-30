import { useLayoutEffect, useState } from 'react';
import { teamViewFor, type PanelRoute } from './context.ts';

// This history belongs to the inspector only. Chat, browser and dialog
// navigation each have their own stacks. Do not store report or file bodies.
type Trail = { scope: string; pages: PanelRoute[]; index: number };
const limit = 40;

function samePage(a: PanelRoute | undefined, b: PanelRoute) {
  if (a?.kind !== b.kind || a.id !== b.id || a.tab !== b.tab) return false;
  if (b.tab === 'matters') return a.matterRef?.messageId === b.matterRef?.messageId &&
    a.matterRef?.version === b.matterRef?.version;
  if (b.tab === 'members') return teamViewFor(a) === teamViewFor(b);
  if (b.tab === 'board') return (a.boardView ?? 'posts') === (b.boardView ?? 'posts');
  if (b.tab !== 'files') return true;
  const x = a.directory, y = b.directory;
  return a.report?.taskId === b.report?.taskId && a.report?.version === b.report?.version &&
    a.linkedFile?.serial === b.linkedFile?.serial &&
    (x?.path ?? '') === (y?.path ?? '') && (x?.folder ?? '') === (y?.folder ?? '') &&
    !!x?.remote === !!y?.remote && x?.item?.name === y?.item?.name && x?.item?.revision === y?.item?.revision;
}

export function usePanelHistory(scope: string, route: PanelRoute, navigate: (next: PanelRoute) => void) {
  const [trail, set] = useState<Trail>({ scope, pages: [], index: -1 });
  const { pages, index } = trail;
  const current = trail.scope === scope ? pages[index] : undefined;
  useLayoutEffect(() => {
    if (scope !== trail.scope) {
      set({ scope, pages: [], index: -1 });
    } else if (scope && route.tab !== 'web' && !samePage(current, route)) {
      // Also catch entries opened outside the tab strip, e.g. a file link
      // in chat or a project's own Bot work page. Branching drops forward.
      const next = pages.slice(0, index + 1).concat(route).slice(-limit);
      set({ scope, pages: next, index: next.length - 1 });
    }
  }, [scope, trail, route, current, pages, index]);

  function step(delta: number) {
    const page = pages[index + delta];
    if (!current || !page) return;
    set({ ...trail, index: index + delta });
    navigate(page);
  }
  return {
    back: current && index > 0 ? () => step(-1) : undefined,
    forward: current && index + 1 < pages.length ? () => step(1) : undefined,
    resume: current ? () => navigate(current) : undefined,
  };
}
