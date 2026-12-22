import type { Member } from '../api.ts';
import type { Theme } from '../context.ts';
import { human } from '../graph.ts';
import { edgeColors, LIGHT_STAR_SPECTRA, palettes, rgba, type LinkKind, type SkyMode } from './palettes.ts';
import {
  baseScale,
  clamp,
  frameBelts,
  orbitScale,
  EdgeSpring,
  orbitPoint3D,
  projection,
  ringPose,
  type Camera,
  type Projection,
  type RingClock,
  type Screen,
  type StarCluster3D,
  type Vec,
} from './physics.ts';
import { hue, type PortraitCache } from './portraits.ts';
import { RING_PAGE_CAP, type Orbit, type Pages, type Scene } from './scene.ts';
import { drawSingularity } from './singularity.ts';
import { sky } from './sky.ts';

type Ctx = CanvasRenderingContext2D;
export type View = {
  scene: Scene;
  theme: Theme;
  mode: SkyMode;
  pages: Pages;
  selected?: string;
  enabled: ReadonlySet<LinkKind>;
  speed: number;
  paused: boolean;
};
export type Hit = Screen & {
  id: string;
  owner: string;
  member?: Member;
  vault?: number;
  r: number;
  label: boolean;
  alpha: number;
  focus: boolean;
};
export type Dock = { owner: string; x: number; y: number };
export type Clock = RingClock & { rate: number };
export const newClock = (): Clock => ({ time: 0, rate: 1, open: 0, pulse: 1 });
const tau = 2 * Math.PI,
  origin = { x: 0, y: 0, z: 0 };
const project = (fn: Projection, p: Vec) => fn(p.x, p.y, p.z);

function circle(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, tau);
}

function track(
  ctx: Ctx,
  fn: Projection,
  center: Vec,
  orbit: Pick<Orbit, 'radius' | 'tiltX' | 'tiltZ' | 'ecc'>,
  color: string,
  dashed = false,
  ticks?: string,
) {
  const point = (i: number, r = orbit.radius) =>
    project(fn, orbitPoint3D(center, { ...orbit, radius: r }, i));
  const n = ticks ? 96 : 48;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const p = point((i / n) * tau);
    if (p) ctx.lineTo(p.sx, p.sy);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  if (dashed) ctx.setLineDash([3, 5]);
  ctx.stroke();
  if (dashed) ctx.setLineDash([]);
  if (!ticks) return;
  ctx.strokeStyle = ticks;
  ctx.beginPath();
  for (let i = 0; i < 48; i++) {
    const a = point((i * tau) / 48),
      b = point((i * tau) / 48, orbit.radius + (i % 6 ? 5 : 12));
    if (a && b) {
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
    }
  }
  ctx.stroke();
}

function localOrbit(
  ctx: Ctx,
  fn: Projection,
  center: Vec,
  orbit: Orbit,
  depth: number,
  colorHex: string,
  alpha: number,
  dashed = false,
) {
  const segs = 52;
  ctx.save();
  if (dashed) ctx.setLineDash([3, 4.5]);
  let prev = null;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const pr = project(fn, orbitPoint3D(center, orbit, a));
    if (prev && pr) {
      const nearBoost = pr.depth < depth ? 1.25 : 0.55;
      ctx.strokeStyle = rgba(colorHex, Math.min(0.85, alpha * nearBoost * pr.fog));
      ctx.lineWidth = Math.max(0.65, (dashed ? 0.92 : 1.12) * pr.scale);
      ctx.beginPath();
      ctx.moveTo(prev.sx, prev.sy);
      ctx.lineTo(pr.sx, pr.sy);
      ctx.stroke();
    }
    prev = pr;
  }
  ctx.restore();
}

function vaultBody(
  ctx: Ctx,
  pr: Hit,
  r: number,
  isLightSky: boolean,
  isFocus: boolean,
  t: number,
  item: { count: number; hue: string },
) {
  const hg = ctx.createRadialGradient(pr.sx, pr.sy, r * 0.3, pr.sx, pr.sy, r * 1.9);
  hg.addColorStop(0, 'rgba(148, 163, 184, 0.28)');
  hg.addColorStop(0.6, rgba(item.hue, item.count > RING_PAGE_CAP ? 0.16 : 0.1));
  hg.addColorStop(1, 'rgba(148, 163, 184, 0)');
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.arc(pr.sx, pr.sy, r * 1.9, 0, Math.PI * 2);
  ctx.fill();

  // Extra subtle faint outer Saturn ring on massive vaults (> RING_PAGE_CAP) so user senses rich history!
  if (item.count > RING_PAGE_CAP) {
    ctx.save();
    ctx.translate(pr.sx, pr.sy);
    ctx.rotate(-0.28);
    ctx.strokeStyle = rgba(item.hue, 0.55);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.52, r * 0.52, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const lg = ctx.createRadialGradient(pr.sx - r * 0.3, pr.sy - r * 0.32, r * 0.1, pr.sx, pr.sy, r);
  if (isLightSky) {
    lg.addColorStop(0, isFocus ? '#f8fafc' : '#eef2f7');
    lg.addColorStop(0.65, '#dbe3ee');
    lg.addColorStop(1, '#c5d0e0');
  } else {
    lg.addColorStop(0, isFocus ? '#64748b' : '#475569');
    lg.addColorStop(0.65, '#2b3447');
    lg.addColorStop(1, '#1a2130');
  }
  ctx.fillStyle = lg;
  ctx.beginPath();
  ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = isLightSky
    ? isFocus
      ? '#0f172a'
      : 'rgba(71, 85, 105, 0.58)'
    : isFocus
      ? '#e2e8f0'
      : 'rgba(186, 202, 224, 0.55)';
  ctx.lineWidth = isFocus ? 1.8 : 1.15;
  ctx.setLineDash([3, 2.5]);
  ctx.beginPath();
  ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  const dots = Math.min(3, item.count);
  for (let k = 0; k < dots; k++) {
    const a = t * 0.85 + k * ((Math.PI * 2) / dots);
    ctx.fillStyle =
      k === 0 ? rgba(item.hue, 0.88) : isLightSky ? 'rgba(71, 85, 105, 0.65)' : 'rgba(203, 213, 225, 0.72)';
    ctx.beginPath();
    ctx.arc(
      pr.sx + Math.cos(a) * (r + 3.5),
      pr.sy + Math.sin(a) * (r + 3.5) * 0.48,
      Math.max(1.1, 1.6 * pr.scale),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  ctx.font = `650 ${Math.max(9.5, Math.round(11 * pr.scale))}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = isLightSky ? '#1e293b' : '#f1f5f9';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('+' + item.count, pr.sx, pr.sy + 0.5, 2 * r - 2);
}
function crystal(
  ctx: Ctx,
  pr: Hit,
  r: number,
  isLightSky: boolean,
  isFocus: boolean,
  color: string,
  member: Member,
) {
  if (member.role === 'worker') {
    const isArch = member.archived;
    const g = ctx.createRadialGradient(pr.sx, pr.sy, 2, pr.sx, pr.sy, r * 1.85);
    g.addColorStop(0, rgba(color, isArch ? 0.16 : 0.3));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, r * 1.85, 0, Math.PI * 2);
    ctx.fill();

    // Transparent Crystal Glass Bubble for Worker Planets (sheer inner rim, clear center!)
    const wSph = ctx.createRadialGradient(pr.sx, pr.sy, r * 0.35, pr.sx, pr.sy, r);
    if (isLightSky) {
      wSph.addColorStop(0, 'rgba(255, 255, 255, 0)');
      wSph.addColorStop(1, isArch ? 'rgba(100, 116, 139, 0.16)' : rgba(color, 0.22));
    } else {
      wSph.addColorStop(0, 'rgba(0, 0, 0, 0)');
      wSph.addColorStop(1, isArch ? 'rgba(148, 163, 184, 0.18)' : rgba(color, 0.24));
    }
    ctx.fillStyle = wSph;
    ctx.strokeStyle = isFocus
      ? isLightSky
        ? '#0f172a'
        : '#ffffff'
      : isArch
        ? 'rgba(148, 163, 184, 0.56)'
        : rgba(color, 0.85);
    ctx.lineWidth = isFocus ? 1.8 : Math.max(0.95, 1.18 * pr.scale);
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    const coronaR = r * (isFocus ? 2.45 : 1.95);
    const cg = ctx.createRadialGradient(pr.sx, pr.sy, r * 0.2, pr.sx, pr.sy, coronaR);
    cg.addColorStop(0, rgba(color, isFocus ? 0.48 : isLightSky ? 0.28 : 0.35));
    cg.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, coronaR, 0, Math.PI * 2);
    ctx.fill();

    // Transparent Crystal Glass Bubble (center completely transparent so nebula & cosmos shine right through!)
    const sph = ctx.createRadialGradient(pr.sx, pr.sy, r * 0.45, pr.sx, pr.sy, r);
    if (isLightSky) {
      sph.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sph.addColorStop(0.72, 'rgba(255, 255, 255, 0.18)');
      sph.addColorStop(1, rgba(color, 0.22));
    } else {
      sph.addColorStop(0, 'rgba(0, 0, 0, 0)');
      sph.addColorStop(0.68, rgba(color, 0.04));
      sph.addColorStop(1, rgba(color, 0.22));
    }
    ctx.fillStyle = sph;
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
    ctx.fill();

    // Delicate upper-left crystal glass specular reflection arc
    ctx.save();
    ctx.strokeStyle = isLightSky ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = Math.max(1.0, 1.35 * pr.scale);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, r * 0.86, Math.PI * 1.12, Math.PI * 1.48);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = isFocus ? (isLightSky ? '#0f172a' : '#ffffff') : rgba(color, isLightSky ? 0.9 : 0.85);
    ctx.lineWidth = isFocus ? 2.1 : Math.max(1.15, 1.55 * pr.scale);
    ctx.beginPath();
    ctx.arc(pr.sx, pr.sy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
}
function drawSpark(ctx: Ctx, x: number, y: number, hue: string, size: number, waiting: boolean, t: number) {
  const g = ctx.createRadialGradient(x, y, 0.4, x, y, size * 2.5);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.32, rgba(hue, 0.88));
  g.addColorStop(1, rgba(hue, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, size * 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(x - size, y);
  ctx.lineTo(x + size, y);
  ctx.moveTo(x, y - size);
  ctx.lineTo(x, y + size);
  ctx.stroke();
  if (waiting) {
    ctx.strokeStyle = '#ffbd65';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, size * 1.9 * (1 + Math.sin(t * 3.2) * 0.12), 0, Math.PI * 2);
    ctx.stroke();
  }
}
function body(ctx: Ctx, p: Hit, cam: Camera, view: View, cache: PortraitCache, t: number, detail: number) {
  const { sx: x, sy: y, r, member, focus, vault } = p;
  const day = view.mode === 'light-day';
  const color = hue(vault ? view.scene.byId.get(p.owner) : member);
  ctx.save();
  ctx.globalAlpha = p.alpha;
  if (detail < 0.99) {
    ctx.save();
    ctx.globalAlpha *= 1 - detail;
    if (vault) {
      drawSpark(ctx, x - 2.5, y - 1, '#94a3b8', 2.8, false, t);
      drawSpark(ctx, x + 2.5, y + 1.5, color, 2.3, false, t);
    } else if (p.id === human) {
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = day ? palettes[view.theme]['light-day'].accent : '#fbbf24';
      ctx.fillStyle = day ? '#fff' : '#020309';
      circle(ctx, x, y, Math.max(4.5, 6.2 * p.scale));
      ctx.fill();
      ctx.stroke();
    } else
      drawSpark(
        ctx,
        x,
        y,
        member?.archived ? '#94a3b8' : color,
        (p.id === p.owner ? 6.5 : 3.6) * Math.max(0.75, p.scale),
        !!member?.needsHuman,
        t,
      );
    ctx.restore();
  }
  ctx.globalAlpha *= detail;
  if (detail > 0.01 && vault) {
    vaultBody(ctx, p, r, day, focus, t, { hue: color, count: vault });
  } else if (detail > 0.01) {
    if (!member) drawSingularity(ctx, x, y, r, view.theme, focus, t, cam.pitch, cam.yaw, day);
    else {
      crystal(ctx, p, r, day, focus, color, member);
      const bitmap = cache.get(member),
        worker = member.role === 'worker',
        size = r * (worker ? 1.88 : 1.94);
      if (bitmap) ctx.drawImage(bitmap, x - size / 2, y - size / 2 - (worker ? 0 : r * 0.04), size, size);
      if (member.needsHuman || member.busy || (worker && !member.archived)) {
        circle(ctx, x + r * 0.72, y - r * 0.72, worker ? Math.max(2.3, r * 0.2) : 3.4);
        ctx.fillStyle = member.needsHuman ? '#f59e0b' : edgeColors[view.mode].execute;
        ctx.strokeStyle = day ? '#ffffff' : '#090e1f';
        ctx.lineWidth = 1.1;
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

export function paint(
  ctx: Ctx,
  width: number,
  height: number,
  cam: Camera,
  view: View,
  cluster: StarCluster3D,
  clocks: Map<string, Clock>,
  springs: EdgeSpring[],
  cache: PortraitCache,
  hover: string | undefined,
  t: number,
  reduced: boolean,
) {
  const { scene, mode, theme, selected, pages, enabled } = view;
  const palette = palettes[theme][mode],
    day = palette.isLightSky,
    colors = edgeColors[mode];
  const radius = cluster.radius,
    frame = projection(cam, radius, width, height);
  const fn = frameBelts(frame, width, height, cam.zoom, cluster, scene, clocks);
  const hits: Hit[] = [],
    docks: Dock[] = [],
    points = new Map<string, { pr: Screen; sp: Vec }>();
  const detail = clamp((cam.zoom - 0.34) / 0.38),
    labels = clamp((cam.zoom - 0.46) / 0.26);
  sky(ctx, frame, width, height, radius, theme, mode, t);
  const equator = { radius, ecc: 0, tiltX: 0, tiltZ: 0 };
  track(ctx, fn, origin, equator, palette.ring, false, palette.tick);
  track(ctx, fn, origin, { ...equator, radius: radius * 0.62 }, palette.ringSub, true);
  track(ctx, fn, origin, { ...equator, tiltX: 0.42, tiltZ: 0.18 }, palette.ringTilt);

  const count = scene.systems.length;
  const selectedOwner = selected && scene.owner.get(selected),
    hoverOwner = hover && scene.owner.get(hover);
  const focusOwner = hoverOwner || selectedOwner;
  const connectedStars = new Set([focusOwner]);
  if (focusOwner)
    for (const { from, to } of [...scene.links, ...scene.bridges]) {
      const target = scene.owner.get(to) ?? to;
      if (from === focusOwner) connectedStars.add(target);
      if (target === focusOwner) connectedStars.add(from);
    }
  const unit = cam.zoom * baseScale(width, height);
  for (const s of scene.systems) {
    const c = cluster.stars.get(s.id)!,
      p = project(fn, c);
    if (!p) continue;
    const color = hue(s.member),
      clock = clocks.get(s.id)!;
    const focused = clock.focused;
    const lit = !focusOwner || connectedStars.has(s.id);
    const fade = lit || focused ? 1 : 0.2;
    const mult = orbitScale(count, clock);
    if (s.id !== human) {
      const nebula = Math.max(46, c.systemRadius * p.scale * 1.12);
      const g = ctx.createRadialGradient(p.sx, p.sy, 6, p.sx, p.sy, nebula);
      const dim = (lit ? 1 : 0.18) * p.fog;
      g.addColorStop(0, rgba(color, 0.25 * dim));
      g.addColorStop(0.42, rgba(color, 0.11 * dim));
      g.addColorStop(0.75, rgba(color, 0.038 * dim));
      g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g;
      circle(ctx, p.sx, p.sy, nebula);
      ctx.fill();
    }
    function add(pos: Screen, sp: Vec, member?: Member, vault?: number, bloom = 1) {
      const id = member?.id ?? s.id,
        main = id === s.id && !vault;
      const focus = (selected === id && !vault) || hover === id;
      const base = main
        ? count > 9
          ? 19.5
          : 22
        : member?.archived
          ? 11.2 * (0.45 + 0.55 * bloom)
          : count > 9
            ? 11
            : 12.2;
      const scale = main ? clamp(pos.scale, 0.88 * unit, 1.14 * unit) : pos.scale;
      const r = vault
        ? clamp(pos.scale * (vault > 10 ? 15.5 : 13.8), 13, 22) * (0.75 + bloom * 0.25)
        : Math.max(main ? 14 : 9, base * scale) * (focus ? 1.08 : 1);
      if (!vault) points.set(id, { pr: pos, sp });
      hits.push({
        ...pos,
        id,
        owner: s.id,
        member,
        vault,
        r,
        focus: !!focus,
        label: main || focused || count <= 9,
        alpha: clamp(bloom * fade * (focus ? 1 : pos.fog)),
      });
    }
    add(p, c, s.member);
    for (const planet of s.active) {
      const orbit = { ...planet, radius: planet.radius * mult };
      const sp = orbitPoint3D(c, orbit, planet.phase + clock.time * planet.speed);
      const pos = project(fn, sp);
      if (!pos) continue;
      localOrbit(ctx, fn, c, orbit, p.depth, color, (lit ? (count > 9 ? 0.28 : 0.36) : 0.07) * 1.12);
      add(pos, sp, planet.member);
    }
    const n = s.archive.length;
    if (!n) continue;
    const { orbit, group: anchor, planets, dust, opacity } = ringPose(s, c, clock, mult);
    localOrbit(
      ctx,
      fn,
      c,
      orbit,
      p.depth,
      clock.open > 0.25 ? color : '#94a3b8',
      lit ? 0.24 + clock.open * 0.42 : 0.06,
      clock.open < 0.4,
    );
    const group = project(fn, anchor);
    if (clock.open < 0.96 && group) add(group, anchor, undefined, n, 1 - clock.open);
    if (clock.open <= 0.04) continue;
    const spectrum = LIGHT_STAR_SPECTRA[theme];
    for (let i = 0; i < dust && clock.open > 0.15; i++) {
      const dustOrbit = { ...orbit, radius: orbit.radius + 9 + (((i * 17) % 9) - 4) * 1.3 };
      const d = project(
        fn,
        orbitPoint3D(c, dustOrbit, (i * tau) / dust + clock.time * 0.09 + (i % 3) * 0.04),
      );
      if (!d) continue;
      const twinkle = clock.open * (0.45 + 0.55 * Math.sin(t * 2.2 + i * 1.7)) * d.fog;
      ctx.fillStyle = day
        ? rgba(i % 3 === 0 ? color : spectrum[i % spectrum.length], twinkle * (i % 3 === 0 ? 0.88 : 0.64))
        : rgba(i % 4 === 0 ? color : '#cbd5e1', twinkle * (i % 4 === 0 ? 0.85 : 0.55));
      circle(ctx, d.sx, d.sy, Math.max(0.9, (i % 3 === 0 ? 1.7 : 1.15) * d.scale));
      ctx.fill();
    }
    for (const { member, point } of planets) {
      const pos = project(fn, point);
      if (pos && opacity > 0.01) add(pos, point, member, undefined, opacity);
    }
    if (group && pages.has(s.id)) docks.push({ owner: s.id, x: group.sx, y: group.sy });
  }
  const isLightSky = day,
    N = count;
  // Inter-star links. The moving bead follows the spring in world space.
  scene.links.forEach((e, idx) => {
    const spring = (springs[idx] ??= new EdgeSpring());
    const {
      x: mx,
      y: my,
      z: mz,
    } = spring.step(cluster.stars.get(e.from)!, cluster.stars.get(e.to)!, e.kind, idx, reduced);
    const tension = spring.tension;
    const A = points.get(e.from),
      B = points.get(e.to),
      M = fn(mx, my, mz);
    if (!enabled.has(e.kind) || !A || !B || !M) return;
    const isLit = !focusOwner || (connectedStars.has(e.from) && connectedStars.has(e.to));
    const fog = Math.max(0.28, (A.pr.fog + B.pr.fog) * 0.5);
    const color = colors[e.kind];
    const baseAlpha = N > 9 && !focusOwner ? 0.44 : isLightSky ? 0.62 : 0.56;
    const alpha = Math.min(1, (isLit ? (focusOwner ? 0.9 : baseAlpha + tension * 0.24) : 0.09) * fog);
    const grad = ctx.createLinearGradient(A.pr.sx, A.pr.sy, B.pr.sx, B.pr.sy);
    grad.addColorStop(0, rgba(color, alpha * 0.28));
    grad.addColorStop(0.55, rgba(color, alpha * 0.84));
    grad.addColorStop(1, rgba(color, alpha));

    ctx.save();
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(
      0.8,
      ((focusOwner && isLit ? 2.0 : 1.38) + tension * 0.55) * ((A.pr.scale + B.pr.scale) * 0.5),
    );
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(A.pr.sx, A.pr.sy);
    ctx.quadraticCurveTo(M.sx, M.sy, B.pr.sx, B.pr.sy);
    ctx.stroke();

    if (isLit) {
      const u = (t * (e.kind === 'delegate' ? 0.21 : 0.16) + idx * 0.19) % 1;
      const inv = 1 - u;
      const sp = fn(
        inv * inv * A.sp.x + 2 * inv * u * mx + u * u * B.sp.x,
        inv * inv * A.sp.y + 2 * inv * u * my + u * u * B.sp.y,
        inv * inv * A.sp.z + 2 * inv * u * mz + u * u * B.sp.z,
      );
      if (sp) {
        ctx.fillStyle = rgba(color, 0.94 * sp.fog);
        ctx.beginPath();
        ctx.arc(sp.sx, sp.sy, Math.max(1.3, 2.0 * sp.scale), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  });

  if (enabled.has('execute')) {
    const execColor = colors.execute;
    let index = 0;
    for (const system of scene.systems)
      system.active.forEach(({ member }) => {
        const idx = index++,
          P = points.get(member.id),
          S = points.get(system.id);
        if (!P || !S) return;
        const isFocus = focusOwner === system.id;
        const isLit = !focusOwner || connectedStars.has(system.id);
        const alpha =
          (isLit ? (isFocus ? 0.74 : isLightSky ? 0.42 : 0.34) : 0.07) * ((P.pr.fog + S.pr.fog) * 0.5);

        const mx = (S.sp.x + P.sp.x) * 0.5,
          my = (S.sp.y + P.sp.y) * 0.5 - 8,
          mz = (S.sp.z + P.sp.z) * 0.5;
        const M = fn(mx, my, mz);
        if (!M) return;

        const grad = ctx.createLinearGradient(S.pr.sx, S.pr.sy, P.pr.sx, P.pr.sy);
        grad.addColorStop(0, rgba(hue(member), alpha * 0.22));
        grad.addColorStop(0.6, rgba(execColor, alpha * 0.85));
        grad.addColorStop(1, rgba(execColor, alpha));

        ctx.save();
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.75, (isFocus ? 1.65 : 1.15) * P.pr.scale);
        ctx.beginPath();
        ctx.moveTo(S.pr.sx, S.pr.sy);
        ctx.quadraticCurveTo(M.sx, M.sy, P.pr.sx, P.pr.sy);
        ctx.stroke();

        if (isLit) {
          const u = (t * 0.52 + idx * 0.33) % 1;
          const inv = 1 - u;
          const dp = fn(
            inv * inv * S.sp.x + 2 * inv * u * mx + u * u * P.sp.x,
            inv * inv * S.sp.y + 2 * inv * u * my + u * u * P.sp.y,
            inv * inv * S.sp.z + 2 * inv * u * mz + u * u * P.sp.z,
          );
          if (dp) {
            ctx.fillStyle = rgba(execColor, 0.9 * dp.fog);
            ctx.beginPath();
            ctx.arc(dp.sx, dp.sy, Math.max(1.2, 1.8 * dp.scale), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      });

    // A tracking bridge is the only dashed execution link.
    scene.bridges.forEach(({ from, to }, idx) => {
      const S = points.get(from),
        P = points.get(to);
      if (!S || !P) return;
      const isLit = !focusOwner || focusOwner === from || focusOwner === scene.owner.get(to);
      const fog = Math.max(0.28, (S.pr.fog + P.pr.fog) * 0.5);
      const mx = (S.sp.x + P.sp.x) * 0.5,
        my = (S.sp.y + P.sp.y) * 0.5 - 46,
        mz = (S.sp.z + P.sp.z) * 0.5;
      const M = fn(mx, my, mz);
      if (!M) return;

      const alpha = (isLit ? (focusOwner ? 0.92 : isLightSky ? 0.68 : 0.6) : 0.08) * fog;
      const grad = ctx.createLinearGradient(S.pr.sx, S.pr.sy, P.pr.sx, P.pr.sy);
      grad.addColorStop(0, rgba(execColor, alpha * 0.3));
      grad.addColorStop(0.5, rgba(execColor, alpha * 0.9));
      grad.addColorStop(1, isLightSky ? rgba('#0369a1', alpha) : rgba('#e0f2fe', alpha));

      ctx.save();
      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(0.9, (focusOwner && isLit ? 2.0 : 1.45) * P.pr.scale);
      ctx.setLineDash([6, 4]);
      ctx.lineDashOffset = -t * 18;
      ctx.beginPath();
      ctx.moveTo(S.pr.sx, S.pr.sy);
      ctx.quadraticCurveTo(M.sx, M.sy, P.pr.sx, P.pr.sy);
      ctx.stroke();
      ctx.setLineDash([]);

      if (isLit) {
        const u = (t * 0.3 + idx * 0.45) % 1;
        const inv = 1 - u;
        const sp = fn(
          inv * inv * S.sp.x + 2 * inv * u * mx + u * u * P.sp.x,
          inv * inv * S.sp.y + 2 * inv * u * my + u * u * P.sp.y,
          inv * inv * S.sp.z + 2 * inv * u * mz + u * u * P.sp.z,
        );
        if (sp) {
          ctx.fillStyle = isLightSky ? '#0284c7' : '#e0f2fe';
          ctx.beginPath();
          ctx.arc(sp.sx, sp.sy, Math.max(1.5, 2.2 * sp.scale), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    });
  }
  hits.sort((a, b) => b.depth - a.depth);
  for (const p of hits) body(ctx, p, cam, view, cache, t, detail);
  return { hits, docks, labels, detail };
}
