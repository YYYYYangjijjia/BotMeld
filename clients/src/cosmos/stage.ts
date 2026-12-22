import { Overlays } from './overlays.ts';
import {
  StarCluster3D,
  clamp,
  orbitScale,
  memberView,
  presets,
  archiveView,
  unprojectDelta,
  type Camera,
  type EdgeSpring,
} from './physics.ts';
import { PortraitCache } from './portraits.ts';
import { paint, newClock, type Clock, type Hit, type View } from './render.ts';
import { ringPage } from './scene.ts';
import type { Member } from '../api.ts';

type Touch = { x: number; y: number; hit?: Hit };
type Actions = { choose: (id?: string) => void; expand: (id: string) => void };
const distance = (a: Touch, b: Touch) => Math.hypot(a.x - b.x, a.y - b.y);

export class Stage {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cache = new PortraitCache();
  private view!: View;
  private actions!: Actions;
  private cluster!: StarCluster3D;
  private springs: EdgeSpring[] = [];
  private clocks = new Map<string, Clock>();
  private topology = '';
  private frame = 0;
  private last = 0;
  private elapsed = 1.2;
  private settle = 0;
  private visible = true;
  private disposed = false;
  private reduce = matchMedia('(prefers-reduced-motion: reduce)');
  private target = { ...presets.hero };
  private cam = { ...presets.hero };
  private inertia = { yaw: 0, pitch: 0 };
  private touches = new Map<number, Touch>();
  private moved = false;
  private lastTap?: Touch & { at: number };
  private hover?: string;
  private hits: Hit[] = [];
  private overlays = new Overlays();
  private resize = new ResizeObserver(() => this.wake());
  private intersection = new IntersectionObserver((entries) => {
    this.visible = entries[entries.length - 1].isIntersecting;
    this.resume();
  });
  constructor(root: HTMLElement) {
    this.root = root;
    this.canvas = root.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.resize.observe(root);
    this.intersection.observe(root);
    document.addEventListener('visibilitychange', this.resume);
    this.reduce.addEventListener('change', this.resume);
    root.addEventListener('wheel', this.wheel, { passive: false });
    root.addEventListener('pointerdown', this.down);
    root.addEventListener('pointermove', this.move);
    root.addEventListener('pointerup', this.up);
    root.addEventListener('pointerleave', this.leave);
    root.addEventListener('pointercancel', this.cancel);
    root.addEventListener('lostpointercapture', this.cancel);
    root.addEventListener('dblclick', this.double);
  }
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.cache.dispose();
    this.resize.disconnect();
    this.intersection.disconnect();
    document.removeEventListener('visibilitychange', this.resume);
    this.reduce.removeEventListener('change', this.resume);
    const root = this.root;
    root.removeEventListener('wheel', this.wheel);
    root.removeEventListener('pointerdown', this.down);
    root.removeEventListener('pointermove', this.move);
    root.removeEventListener('pointerup', this.up);
    root.removeEventListener('pointerleave', this.leave);
    root.removeEventListener('pointercancel', this.cancel);
    root.removeEventListener('lostpointercapture', this.cancel);
    root.removeEventListener('dblclick', this.double);
  }
  update(view: View, actions: Actions) {
    const { scene, pages } = view;
    const old = this.view;
    this.view = view;
    this.actions = actions;
    if (old?.scene !== scene || old?.pages !== pages) {
      // Session snapshots change frequently. A status update must not restart the layout.
      const topology = JSON.stringify([
        scene.leaderId,
        scene.systems.map((s) => [s.id, s.active.length >= 2 || s.archive.length >= 4]).sort(),
        scene.links,
        scene.bridges.map(({ from, to }) => [from, scene.owner.get(to)]),
      ]);
      if (this.topology !== topology) {
        this.cluster = new StarCluster3D(scene, this.cluster);
        this.topology = topology;
        this.springs = [];
        this.settle = 120;
      }
      const portraits: Member[] = [];
      for (const s of scene.systems) {
        if (!this.clocks.has(s.id)) this.clocks.set(s.id, newClock());
        if (s.member) portraits.push(s.member);
        for (const a of s.active) portraits.push(a.member);
        if (pages.has(s.id)) portraits.push(...ringPage(s.archive, pages.get(s.id)).items);
      }
      for (const id of this.clocks.keys()) if (!scene.stars.has(id)) this.clocks.delete(id);
      this.cache.prepare(portraits, this.wake);
      this.overlays.refresh(this.root, this.ctx);
      if (this.hover && !scene.owner.has(this.hover)) this.hover = undefined;
    }
    this.wake();
  }
  private resume = () => {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.last = 0;
    if (document.hidden || !this.visible) {
      this.touches.clear();
      this.release(true);
      this.hover = undefined;
    }
    this.wake();
  };
  private wake = () => {
    if (!this.frame && !this.disposed && this.visible && !document.hidden)
      this.frame = requestAnimationFrame(this.draw);
  };
  setView(cam: Camera) {
    this.target = { ...cam };
    this.cam.yaw = cam.yaw + Math.atan2(Math.sin(this.cam.yaw - cam.yaw), Math.cos(this.cam.yaw - cam.yaw));
    this.inertia = { yaw: 0, pitch: 0 };
    this.settle = Math.max(this.settle, 150);
    this.wake();
  }
  zoom(factor: number) {
    this.target.zoom = clamp(this.target.zoom * factor, 0.22, 2.25);
    this.settle = Math.max(this.settle, 150);
    this.wake();
  }
  locate(id: string) {
    const owner = this.view.scene.owner.get(id);
    const p = owner && this.cluster.stars.get(owner);
    if (!p) return;
    if (this.view.scene.archivePage.has(id)) {
      this.setView(
        archiveView(
          this.view.scene,
          this.cluster,
          this.clocks,
          id,
          this.cam.yaw,
          this.cam.pitch,
          this.root.clientWidth,
          this.root.clientHeight,
        ),
      );
      return;
    }
    this.setView(memberView(p, this.cam));
  }
  private draw = (now: number) => {
    this.frame = 0;
    const w = this.root.clientWidth,
      h = this.root.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(w * ratio),
      height = Math.round(h * ratio);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const dt = this.last ? clamp((now - this.last) / 1000, 0, 0.05) : 1 / 60;
    this.last = now;
    const reduced = this.reduce.matches,
      { scene, pages, selected, speed, paused } = this.view;
    const playing = !paused && !reduced;
    const ticks = dt * 60;
    if (playing) this.elapsed += dt;
    const blend = reduced ? 1 : 1 - Math.pow(0.84, ticks);
    if (!this.touches.size) {
      if (playing && !this.hover && !pages.size) this.target.yaw += dt * speed;
      for (const axis of ['yaw', 'pitch'] as const) {
        this.inertia[axis] *= reduced ? 0 : Math.pow(0.91, ticks);
        this.target[axis] += this.inertia[axis] * ticks;
      }
    }
    this.target.pitch = clamp(this.target.pitch, -1.38, 1.38);
    for (const k of ['pitch', 'yaw', 'zoom'] as const) this.cam[k] += (this.target[k] - this.cam[k]) * blend;
    const n = scene.systems.length;
    for (const [id, c] of this.clocks) {
      const page = pages.get(id);
      c.focused =
        page !== undefined ||
        (!!selected && scene.owner.get(selected) === id) ||
        (!!this.hover && scene.owner.get(this.hover) === id);
      c.rate += ((c.focused ? 0.14 : 1) - c.rate) * blend;
      if (playing) c.time += dt * c.rate;
      if (page !== c.page) {
        c.page = page;
        c.pulse = 0;
        this.settle = Math.max(this.settle, 100);
      }
      c.pulse += (1 - c.pulse) * blend;
      c.open += ((page === undefined ? 0 : 1) - c.open) * blend;
      const p = this.cluster.stars.get(id)!;
      p.systemRadius = p.baseRadius * orbitScale(n, c) + 32 * c.open;
    }
    // V7 advances the stars and their filaments once per rendered frame.
    if (!reduced && (this.settle > 0 || this.cluster.held)) {
      const delta = this.cluster.tick();
      if (!this.cluster.held) this.settle = delta < 0.025 ? 0 : this.settle - 1;
    }
    const { hits, docks, labels, detail } = paint(
      this.ctx,
      w,
      h,
      this.cam,
      this.view,
      this.cluster,
      this.clocks,
      this.springs,
      this.cache,
      this.hover,
      this.elapsed,
      reduced,
    );
    this.hits = hits;
    const zoom = this.root.parentElement!.querySelector('.zoom-label')!;
    const text = Math.round(this.cam.zoom * 100) + '%';
    if (text !== zoom.textContent) zoom.textContent = text;
    const lod = detail === 0 ? 'stars' : detail === 1 ? 'portraits' : 'transition';
    if (this.canvas.dataset.detail !== lod) this.canvas.dataset.detail = lod;
    this.overlays.layout(w, h, hits, docks, labels);
    if (
      !reduced &&
      (playing ||
        this.touches.size ||
        this.settle > 0 ||
        Object.keys(this.cam).some(
          (k) => Math.abs(this.cam[k as keyof Camera] - this.target[k as keyof Camera]) > 0.0001,
        ))
    )
      this.wake();
  };

  private local = (e: MouseEvent) => {
    const rect = this.root.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  private hit(p: Touch) {
    let nearest: Hit | undefined,
      best = Infinity;
    for (const b of this.hits) {
      if (b.vault && this.view.pages.has(b.owner)) continue;
      if (b.id !== b.owner && b.member?.archived && !this.view.pages.has(b.owner)) continue;
      const d = Math.hypot(b.sx - p.x, b.sy - p.y);
      if (d > Math.max(b.r + 3, this.root.clientWidth < 760 ? 24 : 16)) continue;
      const score = d / Math.max(12, b.r);
      if (score <= best) {
        best = score;
        nearest = b;
      }
    }
    return nearest;
  }
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    this.zoom(Math.exp(-clamp(e.deltaY * (e.deltaMode === 1 ? 18 : 1), -100, 100) * 0.0028));
  };
  private double = (e: MouseEvent) => {
    if (!this.hit(this.local(e))) this.setView(presets.hero);
  };
  private down = (e: PointerEvent) => {
    if (e.button !== 0 || this.touches.size >= 2) return;
    const p = this.local(e);
    if (!this.touches.size) this.moved = false;
    else {
      this.release(true);
      this.moved = true;
    }
    this.inertia = { yaw: 0, pitch: 0 };
    this.touches.set(e.pointerId, { ...p, hit: this.hit(p) });
    this.root.setPointerCapture(e.pointerId);
    this.wake();
  };
  private move = (e: PointerEvent) => {
    const p = this.local(e),
      prev = this.touches.get(e.pointerId);
    if (!prev) {
      if (e.pointerType === 'mouse') {
        this.hover = this.hit(p)?.id;
        this.wake();
      }
      return;
    }
    if (!this.moved && distance(prev, p) < 3) return;
    this.moved = true;
    const other = [...this.touches].find(([id]) => id !== e.pointerId)?.[1];
    const dx = p.x - prev.x,
      dy = p.y - prev.y;
    if (other) {
      this.zoom(distance(p, other) / Math.max(1, distance(prev, other)));
      other.hit = undefined;
    } else if (prev.hit) {
      this.cluster.drag(prev.hit.owner, unprojectDelta(dx, dy, prev.hit.scale, this.cam));
      this.wakeDrag();
    } else {
      this.target.yaw += dx * 0.008;
      this.target.pitch += dy * 0.008;
      if (!this.reduce.matches)
        this.inertia = { yaw: clamp(dx * 0.002, -0.05, 0.05), pitch: clamp(dy * 0.002, -0.05, 0.05) };
    }
    this.touches.set(e.pointerId, { ...p, hit: other ? undefined : prev.hit });
    this.wake();
  };
  private leave = () => {
    this.hover = undefined;
    this.wake();
  };
  private wakeDrag() {
    this.settle = Math.max(this.settle, 165);
    if (this.reduce.matches) {
      // Resolve the same forces without painting intermediate frames.
      for (let i = 0; i < this.settle; i++) if (this.cluster.tick() < 0.07) break;
      this.settle = 0;
    }
  }
  private release(still: boolean) {
    if (!this.cluster?.held) return;
    this.cluster.release(still);
    this.wakeDrag();
  }
  private cancel = (e: PointerEvent) => {
    if (this.touches.delete(e.pointerId)) {
      this.release(e.type !== 'pointerup');
      this.wake();
    }
  };
  private up = (e: PointerEvent) => {
    const prev = this.touches.get(e.pointerId);
    this.cancel(e);
    if (!prev || this.moved) return;
    if (prev.hit?.vault) this.actions.expand(prev.hit.id);
    else this.actions.choose(prev.hit?.id);
    if (!prev.hit && e.pointerType === 'touch') {
      if (this.lastTap && e.timeStamp - this.lastTap.at < 360 && distance(prev, this.lastTap) < 20)
        this.setView(presets.hero);
      this.lastTap = { ...prev, at: e.timeStamp };
    }
  };
}
