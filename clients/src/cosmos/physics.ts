import { human } from '../graph.ts';
import { beltGrowth, ringPage, type Star, type Link, type Orbit, type Scene } from './scene.ts';

export const presets = {
  hero: { yaw: 0.34, pitch: 0.48, zoom: 1 },
  side: { yaw: 1.12, pitch: 0.16, zoom: 1.04 },
  top: { yaw: 0, pitch: 1.24, zoom: 0.96 },
};
export const cruise = [0, 0.022, 0.048, 0.092] as const;
export type Camera = typeof presets.hero;
export type Vec = { x: number; y: number; z: number };
export type Body = Vec & {
  id: string;
  vx: number;
  vy: number;
  vz: number;
  systemRadius: number;
  baseRadius: number;
};
export type Screen = { sx: number; sy: number; scale: number; depth: number; fog: number };
export type Projection = (x: number, y: number, z: number) => Screen | null;
export const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
export const density = (n: number) => (n > 9 ? Math.max(0.76, Math.sqrt(7 / n)) : 1);
const verticalScale = 1.12;
const length = (p: Vec) => Math.hypot(p.x, p.y * verticalScale, p.z);
const zero = () => ({ x: 0, y: 0, z: 0 });
const axes = ['x', 'y', 'z'] as const;
const cameraDistance = (radius: number) => radius * 3.05;

// The desktop minimum crops the outer stars in a narrow inspector. Adapt
// to the viewport alone so moving a star can never change this scale.
export const baseScale = (w: number, h: number) => clamp(Math.min(w, h) / 570, 0.64, 1.04) * clamp(w / 400);
export function projection(cam: Camera, radius: number, w: number, h: number): Projection {
  const cy = Math.cos(cam.yaw),
    sy = Math.sin(cam.yaw),
    cp = Math.cos(cam.pitch),
    sp = Math.sin(cam.pitch);
  const distance = cameraDistance(radius);
  const focal = 735 * cam.zoom * baseScale(w, h);
  return (x, y, z) => {
    const z1 = x * sy + z * cy,
      depth = y * sp + z1 * cp;
    if (distance + depth < 90) return null;
    const scale = focal / (distance + depth);
    return {
      sx: w / 2 + (x * cy - z * sy) * scale,
      sy: h / 2 + (y * cp - z1 * sp) * scale,
      scale,
      depth,
      fog: clamp((distance + radius - depth) / (distance + 1.45 * radius), 0.28, 1.08),
    };
  };
}
export type RingClock = { open: number; time: number; pulse: number; page?: number; focused?: boolean };
export function orbitScale(count: number, clock: RingClock) {
  return clock.page !== undefined || clock.focused ? 1 : density(count);
}
export function ringPose(s: Star, c: Vec, clock: RingClock, mult = 1) {
  const { open, pulse, time, page } = clock;
  const orbit = {
    ...s.belt,
    radius: s.belt.radius * mult + open * beltGrowth(s.archive.length),
    ecc: s.belt.ecc * (1 - open * 0.6),
  };
  const angle = orbit.phase + time * orbit.speed;
  const ease = 1 - (1 - open) ** 3,
    bloom = 1 - (1 - pulse) ** 3;
  const { items, dust } = ringPage(s.archive, page);
  const planets = items.map((member, i) => ({
    member,
    point: orbitPoint3D(
      c,
      orbit,
      angle + ((i + 1) / (items.length + 1)) * 2 * Math.PI * ease + (1 - bloom) * 0.45,
    ),
  }));
  return { orbit, group: orbitPoint3D(c, orbit, angle), planets, dust, opacity: ease * bloom };
}

// Use the same 3D points and phase as the painter, reserving the label
// and the narrow-screen archive bar. Manual magnification remains independent.
export function frameBelts(
  project: Projection,
  w: number,
  h: number,
  zoom: number,
  cluster: StarCluster3D,
  scene: Scene,
  clocks: ReadonlyMap<string, RingClock>,
): Projection {
  let open = 0;
  for (const clock of clocks.values()) open = Math.max(open, clock.open);
  if (open < 0.001) return project;
  const narrow = w < 520;
  // Fit the projected pixels when zoomed out. Only factor out intentional magnification.
  const magnification = Math.max(1, zoom);
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  function include(v: Vec) {
    const p = project(v.x, v.y, v.z);
    if (!p) return;
    const x = (p.sx - w / 2) / magnification,
      y = (p.sy - h / 2) / magnification;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  for (const s of scene.systems) {
    const c = cluster.stars.get(s.id)!;
    if (c === cluster.held) continue;
    const clock = clocks.get(s.id)!,
      mult = orbitScale(scene.systems.length, clock);
    include(c);
    for (const planet of s.active)
      include(orbitPoint3D(c, planet, planet.phase + clock.time * planet.speed, mult));
    if (!s.archive.length) continue;
    const ring = ringPose(s, c, clock, mult);
    if (clock.open < 0.96) include(ring.group);
    if (clock.open > 0.04) for (const planet of ring.planets) include(planet.point);
  }
  if (left === Infinity) return project;
  const padX = 25 + open * 13,
    padTop = 68,
    padBottom = 68 + (narrow ? open * 44 : 0);
  const fit = clamp(
    Math.min(
      (w - 2 * padX) / Math.max(1, right - left),
      (h - padTop - padBottom) / Math.max(1, bottom - top),
    ),
    0.1,
    1,
  );
  const dx = clamp(0, padX - w / 2 - left * fit, w / 2 - padX - right * fit);
  const dy = clamp(0, padTop - h / 2 - top * fit, h / 2 - padBottom - bottom * fit);
  if (fit === 1 && dx === 0 && dy === 0) return project;
  return (x, y, z) => {
    const p = project(x, y, z);
    if (p) {
      p.sx = w / 2 + ((p.sx - w / 2) * fit + dx * magnification);
      p.sy = h / 2 + ((p.sy - h / 2) * fit + dy * magnification);
      p.scale *= fit;
    }
    return p;
  };
}

export function memberView(target: Vec, cam: Camera): Camera {
  return {
    yaw: Math.atan2(-target.x, -target.z),
    pitch: Math.abs(cam.pitch) < 0.36 ? presets.hero.pitch : cam.pitch,
    zoom: cam.zoom,
  };
}

// On an explicit archive jump choose a nearby unobstructed angle once.
// No camera corrections during free rotation or during an animation.
export function archiveView(
  scene: Scene,
  cluster: StarCluster3D,
  clocks: ReadonlyMap<string, RingClock>,
  id: string,
  yaw: number,
  pitch: number,
  w: number,
  h: number,
): Camera {
  const owner = scene.owner.get(id)!;
  const page = scene.archivePage.get(id)!;
  const frames = new Map(clocks);
  frames.set(owner, { ...clocks.get(owner)!, page, open: 1, pulse: 1 });
  const others: Vec[] = [];
  let target: Vec | undefined;
  for (const star of scene.systems) {
    const c = cluster.stars.get(star.id)!,
      clock = frames.get(star.id)!,
      mult = orbitScale(scene.systems.length, clock);
    others.push(c);
    for (const a of star.active) others.push(orbitPoint3D(c, a, a.phase + a.speed * clock.time, mult));
    if (!star.archive.length) continue;
    const ring = ringPose(star, c, clock, mult);
    if (clock.page === undefined) others.push(ring.group);
    else
      for (const planet of ring.planets) {
        if (planet.member.id === id) target = planet.point;
        else others.push(planet.point);
      }
  }
  // Only lift a grazing view. Search for an unobstructed angle around the current tilt.
  const base = { yaw, pitch: Math.abs(pitch) < 0.36 ? 0.5 : pitch, zoom: 1 };
  let best = base,
    score = 0;
  if (!target) return base;
  for (const delta of [0, 0.24, -0.24, 0.48, -0.48, 0.72, -0.72, 1, -1]) {
    const cam = { ...base, yaw: yaw + delta };
    const fn = frameBelts(projection(cam, cluster.radius, w, h), w, h, 1, cluster, scene, frames);
    const t = fn(target.x, target.y, target.z);
    if (!t) continue;
    let gap = Infinity;
    for (const v of others) {
      const point = fn(v.x, v.y, v.z);
      if (point) gap = Math.min(gap, Math.hypot(point.sx - t.sx, point.sy - t.sy));
    }
    if (gap >= 40) return cam;
    if (gap > score) {
      score = gap;
      best = cam;
    }
  }
  return best;
}
export function unprojectDelta(dx: number, dy: number, scale: number, { yaw, pitch }: Camera): Vec {
  const x = dx / scale,
    y = dy / scale,
    z = -y * Math.sin(pitch);
  return {
    x: x * Math.cos(yaw) + z * Math.sin(yaw),
    y: y * Math.cos(pitch),
    z: -x * Math.sin(yaw) + z * Math.cos(yaw),
  };
}
export function orbitPoint3D(
  center: Vec,
  o: Pick<Orbit, 'radius' | 'ecc' | 'tiltX' | 'tiltZ'>,
  angle: number,
  mult = 1,
): Vec {
  const { ecc, tiltX, tiltZ } = o;
  const radius = o.radius * mult;
  const x = radius * (Math.cos(angle) - ecc * 0.42),
    z = Math.sin(angle) * radius * Math.sqrt(1 - ecc * ecc),
    y = -z * Math.sin(tiltX);
  return {
    x: center.x + x * Math.cos(tiltZ) - y * Math.sin(tiltZ),
    y: center.y + x * Math.sin(tiltZ) + y * Math.cos(tiltZ),
    z: center.z + z * Math.cos(tiltX),
  };
}
export class StarCluster3D {
  readonly stars = new Map<string, Body>();
  readonly radius: number;
  readonly shell: number;
  private leader: string;
  private pairs: [Body, Body][] = [];
  held?: Body;
  private target = zero();
  private velocity = zero();
  constructor(scene: Scene, previous?: StarCluster3D) {
    this.leader = scene.leaderId;
    const n = scene.systems.length;
    this.radius = Math.round(clamp(252 + (Math.sqrt(n) - Math.sqrt(7)) * 122, 252, 460));
    this.shell = this.radius * 0.9;
    scene.systems.forEach((s, i) => {
      const shell = this.radius * (i % 2 ? 0.8 : 0.64);
      const y = 1 - (2 * (i - 0.5)) / Math.max(1, n - 1),
        r = shell * Math.sqrt(Math.max(0.05, 1 - y * y)),
        a = i * Math.PI * (3 - Math.sqrt(5)) + 0.55;
      const baseRadius = s.id === human ? 88 : s.active.length >= 2 || s.archive.length >= 4 ? 128 : 98;
      const p =
        s.id === human
          ? { x: -this.radius * 0.83, y: 6, z: 25 }
          : i === 1 && baseRadius === 128 && n <= 8
            ? { x: -28, y: 44, z: -138 }
            : i === 0
              ? { x: 14, y: -22, z: -18 }
              : { x: Math.cos(a) * r, y: y * shell * 0.72, z: Math.sin(a) * r };
      this.stars.set(s.id, {
        ...p,
        id: s.id,
        baseRadius,
        systemRadius: baseRadius * density(n),
        vx: 0,
        vy: 0,
        vz: 0,
      });
    });
    const seen = new Set<string>();
    const connect = (from: string, to: string | undefined) => {
      if (!to || from === to) return;
      const key = [from, to].sort().join('/');
      if (!seen.has(key)) this.pairs.push([this.stars.get(from)!, this.stars.get(to)!]);
      seen.add(key);
    };
    for (const { from, to } of scene.links) connect(from, to);
    for (const { from, to } of scene.bridges) connect(from, scene.owner.get(to));
    for (let i = 0; i < 155; i++) this.tick(true);
    if (previous) {
      for (const [id, p] of this.stars) {
        const was = previous.stars.get(id);
        if (was) Object.assign(p, { x: was.x, y: was.y, z: was.z });
      }
    }
  }
  drag(id: string, delta: Vec) {
    const p = this.stars.get(id);
    if (!p) return;
    if (this.held !== p) {
      this.held = p;
      this.target = { x: p.x, y: p.y, z: p.z };
      this.velocity = zero();
    }
    for (const k of axes) this.target[k] += delta[k];
  }
  release(still = false) {
    if (this.held) {
      const k = still ? 0 : 0.36;
      this.held.vx = clamp(this.velocity.x * k, -10, 10);
      this.held.vy = clamp(this.velocity.y * k, -10, 10);
      this.held.vz = clamp(this.velocity.z * k, -10, 10);
      this.held = undefined;
    }
  }
  // One V7 physics frame. Return the largest displacement for the rest test.
  tick(initial = false) {
    const list = [...this.stars.values()],
      dense = list.length > 9;
    for (const [a, b] of this.pairs) {
      const x = b.x - a.x,
        y = b.y - a.y,
        z = b.z - a.z,
        d = Math.max(1, Math.hypot(x, y, z));
      const rest = (a.systemRadius + b.systemRadius) * (dense ? 1.14 : 1.04);
      const f =
        d > rest ? (dense ? 0.013 : 0.017) * ((d - rest) / d) : -0.0085 * (Math.max(0, rest * 0.84 - d) / d);
      a.vx += x * f;
      a.vy += y * f;
      a.vz += z * f;
      b.vx -= x * f;
      b.vy -= y * f;
      b.vz -= z * f;
    }
    const cutoff = Math.max(660, this.radius * 2.2);
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const x = b.x - a.x || 0.01,
          y = b.y - a.y || 0.01,
          z = b.z - a.z || 0.01,
          d2 = x * x + y * y + z * z;
        if (d2 > cutoff * cutoff) continue;
        const d = Math.sqrt(d2);
        const overlap = Math.max(0, 1 - d / (a.systemRadius + b.systemRadius + (dense ? 26 : 14)));
        const f = (Math.min(8.5, (dense ? 115000 : 72000) / d2) + 17 * overlap) / d;
        a.vx -= x * f;
        a.vy -= y * f;
        a.vz -= z * f;
        b.vx += x * f;
        b.vy += y * f;
        b.vz += z * f;
      }
    }
    // Seed a legible oblique view without constraining subsequent camera motion.
    if (initial) {
      const view = projection(presets.hero, this.radius, 570, 570);
      const screen = list.map((v) => view(v.x, v.y, v.z)!);
      for (let i = 0; i < list.length; i++)
        for (let j = 0; j < i; j++) {
          const a = screen[i],
            b = screen[j];
          const x = a.sx - b.sx,
            y = a.sy - b.sy,
            d = Math.hypot(x, y) || 0.01;
          const min = (list[i].systemRadius + list[j].systemRadius) * 0.62;
          if (d > min) continue;
          const force = (min - d) * 0.047;
          const push = unprojectDelta(x * force, y * force, d, presets.hero);
          list[i].vx += push.x;
          list[i].vy += push.y;
          list[i].vz += push.z;
          list[j].vx -= push.x;
          list[j].vy -= push.y;
          list[j].vz -= push.z;
        }
    }
    const g = dense ? 0.0024 : 0.0036;
    const shell = this.shell;
    const outer = shell * 1.24;
    let delta = 0;
    for (const p of list) {
      if (p === this.held) {
        for (const k of axes) {
          const step = (this.target[k] - p[k]) * 0.48;
          p[k] += step;
          this.velocity[k] = this.velocity[k] * 0.55 + step * 0.45;
          delta = Math.max(delta, Math.abs(step));
        }
        p.vx = p.vy = p.vz = 0;
        continue;
      }
      if (initial) {
        if (p.id === human) {
          p.vx += (-this.radius * 0.72 - p.x) * 0.03;
          p.vz += (-this.radius * 0.45 - p.z) * 0.03;
        }
        if (p.id === this.leader) {
          p.vx += (14 - p.x) * 0.035;
          p.vy += (-22 - p.y) * 0.035;
          p.vz += (-18 - p.z) * 0.035;
        }
      }
      const { x, y, z } = p;
      p.vx = clamp((p.vx - x * g) * 0.896, -15, 15);
      p.vy = clamp((p.vy - y * (dense ? 0.0032 : 0.0048)) * 0.896, -15, 15);
      p.vz = clamp((p.vz - z * g) * 0.896, -15, 15);
      p.x += p.vx;
      p.y += p.vy;
      p.z += p.vz;
      const d = length(p);
      if (d > shell) {
        const pull = ((d - shell) * 0.042) / d;
        p.vx -= p.x * pull;
        p.vy -= p.y * pull * verticalScale;
        p.vz -= p.z * pull;
        // Only the star under the pointer skips this boundary. Keep the
        // impulse from the full stretch when it rejoins on release.
        if (d > outer) {
          const scale = outer / d;
          p.x *= scale;
          p.y *= scale;
          p.z *= scale;
        }
      }
      delta = Math.max(delta, Math.abs(p.x - x), Math.abs(p.y - y), Math.abs(p.z - z));
    }
    return delta;
  }
}

export class EdgeSpring {
  point?: Vec;
  velocity = zero();
  tension = 0;
  step(a: Body, b: Body, kind: Link['kind'], i: number, reduced: boolean) {
    const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z),
      rest = (a.systemRadius + b.systemRadius) * 1.04;
    this.tension = clamp((d - rest) / (rest * 0.85));
    const bow = (i % 2 ? -1 : 1) * (1.18 - this.tension * 0.82);
    const goal = {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2 + (kind === 'mention' ? -38 : 26) * bow,
      z: (a.z + b.z) / 2 - 18 * bow,
    };
    if (!this.point || reduced) {
      this.velocity = zero();
      this.point = goal;
    } else {
      for (const k of axes) {
        this.velocity[k] = (this.velocity[k] + (goal[k] - this.point[k]) * 0.16) * 0.78;
        this.point[k] += this.velocity[k];
      }
    }
    return this.point;
  }
}
