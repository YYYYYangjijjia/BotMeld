import type { Pack } from '../../server/src/visual-format.ts';

const listeners = new Set<() => void>();
let packs: Pack[] = [];
// Preview uses the same synchronous SVG renderer without changing the active
// collection, broadcasting listeners, or installing drafts in other views.
let sample: Pack | undefined;
export function previewVisual<T>(pack: Pack, render: () => T): T {
  const previous = sample;
  sample = pack;
  try {
    return render();
  } finally {
    sample = previous;
  }
}
export let visualRevision: string | undefined;
const byTarget = new Map<string, Pack>();
export function visualFor<T extends Pack['type']>(type: T, id: string) {
  return (
    sample?.type === type && (sample.target ?? sample.id) === id ? sample : byTarget.get(type + ':' + id)
  ) as Extract<Pack, { type: T }> | undefined;
}
export function visualSnapshot() {
  return sample ? [sample, ...packs.filter((p) => p.id !== sample!.id)] : packs;
}
export function onVisualChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function activateVisuals(next: Pack[], revision?: string) {
  visualRevision = revision;
  if (!packs.length && !next.length) return;
  byTarget.clear();
  for (const p of next) byTarget.set(p.type + ':' + (p.target ?? p.id), p);
  packs = next;
  listeners.forEach((fn) => fn());
}
