import type { Pack } from '../../server/src/visual-format.ts';

const listeners = new Set<() => void>();
let packs: Pack[] = [];
const byTarget = new Map<string, Pack>();
export function visualFor<T extends Pack['type']>(type: T, id: string) {
  return byTarget.get(type + ':' + id) as Extract<Pack, { type: T }> | undefined;
}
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
  byTarget.clear();
  for (const p of next) byTarget.set(p.type + ':' + (p.target ?? p.id), p);
  packs = next;
  listeners.forEach((fn) => fn());
}
