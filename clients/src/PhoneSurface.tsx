import { memo, type ReactNode } from 'react';
import { SurfaceContext, type useUI } from './context.ts';

// Keep both surfaces mounted for an interactive return. An opening drawer
// needs neither a new message tree nor a new list of portraits. Only the
// hidden transcript may also skip unrelated workspace/desk refreshes.
// Always refresh on exposure, account/scope changes, or a new timeline.
export const PhoneSurface = memo(function PhoneSurface({ ui, children }: {
  ui: ReturnType<typeof useUI>;
  covered: boolean;
  children: ReactNode;
}) {
  return <SurfaceContext value={ui}>{children}</SurfaceContext>;
}, (a, b) => {
  if (!b.covered || !a.ui.phone || !b.ui.phone || a.ui.onHome !== b.ui.onHome ||
      a.ui.showOffline !== b.ui.showOffline || a.ui.matterId !== b.ui.matterId) return false;
  const prev = a.ui.data, next = b.ui.data;
  return prev === next || (b.ui.onHome && prev.account === next.account && prev.status === next.status &&
    prev.scopeVersion === next.scopeVersion && prev.selected === next.selected &&
    prev.timeline === next.timeline && prev.historyPending === next.historyPending);
});
