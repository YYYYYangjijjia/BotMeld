import type { Member } from '../api.ts';
import { visualSnapshot } from '../visualStore.ts';
import { imageFor, presetFor } from '../portraits.ts';
import { memberMood } from '../shared.tsx';

export function hue(member?: Member) {
  if (!member) return '#ffbd64';
  const { color, kind } = member.pet;
  return /^#[0-9a-f]{6}$/i.test(color) ? color : presetFor(kind).color;
}

type Raster = { image: HTMLImageElement; bitmap?: HTMLCanvasElement };
export class PortraitCache {
  // Only currently visible members retain a raster independently of the URI LRU.
  private visible = new Map<Member, Raster>();
  private recent = new Map<string, Raster>();
  private packs = visualSnapshot();
  prepare(members: Member[], wake: () => void) {
    if (this.packs !== visualSnapshot()) {
      this.visible.clear();
      this.recent.clear();
      this.packs = visualSnapshot();
    }
    const next = new Map<Member, Raster>();
    for (const m of members) {
      const current = this.visible.get(m);
      if (current) {
        next.set(m, current);
        continue;
      }
      const prop =
        m.role === 'worker' ? (m.archived ? 'none' : (m.displayTool ?? m.tool ?? 'none')) : undefined;
      const uri = imageFor(m.pet, 128, memberMood(m), prop);
      const found = this.recent.get(uri);
      const raster: Raster = found ?? { image: new Image() };
      if (!found) {
        const img = raster.image;
        img.onload = () => {
          const bitmap = document.createElement('canvas');
          bitmap.width = bitmap.height = 128;
          const c = bitmap.getContext('2d');
          if (c) {
            c.drawImage(img, 0, 0, 128, 128);
            raster.bitmap = bitmap;
          }
          img.onload = null;
          wake();
        };
        img.src = uri;
      }
      this.recent.delete(uri);
      this.recent.set(uri, raster);
      if (this.recent.size > 128) this.recent.delete(this.recent.keys().next().value!);
      next.set(m, raster);
    }
    this.visible = next;
  }
  get(member: Member) {
    return this.visible.get(member)?.bitmap;
  }
  dispose() {
    for (const entry of [...this.recent.values(), ...this.visible.values()]) entry.image.onload = null;
    this.visible.clear();
    this.recent.clear();
  }
}
