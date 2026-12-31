import type { Pack } from '../../server/src/visual-format.ts';

const listeners = new Set<() => void>();
let packs: Pack[] = [];
export function visualSnapshot() {
  return packs;
}
export function onVisualChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function activateVisuals(next: Pack[]) {
  if (!packs.length && !next.length) return;
  packs = next;
  listeners.forEach((fn) => fn());
}
