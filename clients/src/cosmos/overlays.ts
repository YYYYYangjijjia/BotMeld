import { human } from '../graph.ts';
import { clamp } from './physics.ts';
import type { Dock, Hit } from './render.ts';

type Box = { x: number; y: number; w: number; h: number };
const intersects = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < a.w + b.w + 2 && Math.abs(a.y - b.y) < a.h + b.h + 2;

// Keep native keyboard navigation, with each label anchored to its projected body.
export class Overlays {
  private buttons = new Map<string, HTMLButtonElement>();
  private vaults = new Map<string, HTMLButtonElement>();
  private docks = new Map<string, HTMLElement>();
  private widths = new Map<string, number>();
  private hud?: HTMLElement;
  refresh(root: HTMLElement, ctx: CanvasRenderingContext2D) {
    this.hud = root.parentElement!.querySelector<HTMLElement>('.orbit-hud') ?? undefined;
    this.buttons.clear();
    this.vaults.clear();
    this.docks.clear();
    this.widths.clear();
    ctx.save();
    ctx.font = '600 11px system-ui';
    for (const el of root.querySelectorAll<HTMLButtonElement>('[data-vertex]')) {
      this.buttons.set(el.dataset.vertex!, el);
      this.widths.set(el.dataset.vertex!, Math.ceil(ctx.measureText(el.textContent ?? '').width) + 17);
    }
    ctx.restore();
    for (const el of root.querySelectorAll<HTMLButtonElement>('[data-vault]'))
      this.vaults.set(el.dataset.vault!, el);
    root.style.setProperty('--vertex-count', String(this.buttons.size + this.vaults.size));
    for (const el of root.parentElement!.querySelectorAll<HTMLElement>('[data-dock]'))
      this.docks.set(el.dataset.dock!, el);
  }
  layout(w: number, h: number, hits: Hit[], docks: Dock[], labels: number) {
    const occupied = docks.length ? hits.map((p) => ({ x: p.sx, y: p.sy, w: p.r, h: p.r })) : [];
    const controls: Box[] = [];
    if (docks.length && this.hud) {
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = this.hud;
      controls.push({ x: x + width / 2, y: y + height / 2, w: width / 2 + 5, h: height / 2 + 5 });
    }
    const sorted = docks.sort(
      (a, b) =>
        Number(this.docks.get(b.owner)?.dataset.primary === 'true') -
        Number(this.docks.get(a.owner)?.dataset.primary === 'true'),
    );
    for (const d of sorted) {
      const el = this.docks.get(d.owner);
      if (!el) continue;
      const half = el.offsetWidth / 2 + 3;

      let best = Infinity,
        place: Box | undefined;
      for (const rawX of [d.x, d.x + half, d.x - half, d.x + 2 * half, d.x - 2 * half]) {
        const x = clamp(rawX, half + 4, w - half - 4);
        for (let y = 69; y <= h - 27; y += 10) {
          if (y > h - 55 && x - half < 215) continue;
          const box = { x, y, w: half, h: 18 };
          if (controls.some((other) => intersects(box, other))) continue;
          let cost = Math.abs(y - d.y) + Math.abs(x - d.x) * 1.2;
          occupied.forEach((p, i) => {
            if (intersects(p, box)) cost += hits[i].focus ? 500 : 120;
          });
          if (cost < best) {
            best = cost;
            place = box;
          }
        }
      }
      if (!place) {
        el.style.visibility = 'hidden';
        continue;
      }
      controls.push(place);
      el.style.visibility = 'visible';
      el.style.transform = 'translate3d(' + place.x + 'px,' + place.y + 'px,0)';
    }
    // The painter already orders hits from far to near. Only count mounted buttons
    // since a folding ring briefly emits both its vault and its planets.
    let layer = 0;
    for (const p of hits) {
      const button = (p.vault ? this.vaults : this.buttons).get(p.id);
      if (!button) continue;
      const size = Math.max(30, p.r * 2);
      button.style.transform = 'translate3d(' + p.sx + 'px,' + p.sy + 'px,0)';
      button.style.width = button.style.height = size + 'px';
      button.style.zIndex = String(++layer + (p.focus ? this.buttons.size + this.vaults.size : 0));
      const label = button.firstElementChild as HTMLElement | null;
      if (!label) continue;
      const outside = p.sx < -p.r || p.sx > w + p.r || p.sy < -p.r || p.sy > h + p.r;
      label.hidden = outside;
      if (outside) {
        label.style.opacity = '0';
        continue;
      }
      const max = p.focus ? 120 : p.owner === p.id ? 80 : 64;
      const half = Math.min(max, this.widths.get(p.id) ?? max) / 2;
      const x = clamp(p.sx, half + 4, w - half - 4);
      label.style.top = size / 2 + p.r + (p.id === human ? 9.5 : 5.5) + 'px';
      label.style.left = size / 2 + x - p.sx + 'px';
      label.style.opacity = String(p.focus ? 1 : p.label ? labels * p.alpha : 0);
      label.style.maxWidth = max + 'px';
    }
  }
}
