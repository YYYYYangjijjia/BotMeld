import type { Theme } from '../context.ts';
import type { Projection } from './physics.ts';
import { palettes, rgba, LIGHT_STAR_SPECTRA, type SkyMode } from './palettes.ts';

function makeStars(seed: number, count: number) {
  let s = seed;
  const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: count }, (_, idx) => {
    const u = rnd() * 2 - 1,
      th = rnd() * Math.PI * 2;
    const rad = 360 + Math.pow(rnd(), 0.65) * 780,
      sq = Math.sqrt(1 - u * u);
    const r = 0.5 + rnd() * 1.4;
    const a = 0.2 + rnd() * 0.62;
    const magRoll = rnd();
    return {
      x: rad * sq * Math.cos(th),
      y: rad * u * 0.78,
      z: rad * sq * Math.sin(th),
      r,
      a,

      hueIdx: (idx + Math.floor(rnd() * 7)) % 7,
      tier: magRoll > 0.91 ? 2 : magRoll > 0.68 ? 1 : 0,
      ph: rnd() * 6.28,
    };
  });
}
const VOL_STARS = makeStars(211, 280);
// The broad color washes have no moving detail. Rasterize them once per
// stage and keep projecting their centers and radii with the live camera.
const layers = new WeakMap<CanvasRenderingContext2D, ReturnType<typeof backdrop>>();
function backdrop(W: number, H: number, theme: Theme, mode: SkyMode) {
  const palette = palettes[theme][mode];
  const base = document.createElement('canvas');
  base.width = W;
  base.height = H;
  const ctx = base.getContext('2d', {alpha:false})!;
  const bg = ctx.createRadialGradient(W * .5,H * .48,20,W * .5,H * .5,Math.max(W,H)*.82);
  bg.addColorStop(0,palette.sky0);
  bg.addColorStop(.55,palette.sky1);
  bg.addColorStop(1,palette.sky2);
  ctx.fillStyle = bg;
  ctx.fillRect(0,0,W,H);
  function wash(color: string, alpha: number) {
    const layer = document.createElement('canvas');
    layer.width = layer.height = 256;
    const g = layer.getContext('2d')!;
    const ink = g.createRadialGradient(128,128,2,128,128,128);
    ink.addColorStop(0,rgba(color,alpha));
    ink.addColorStop(1,rgba(color,0));
    g.fillStyle = ink;
    g.fillRect(0,0,256,256);
    return layer;
  }
  return { base, theme, mode, clouds: [
    {x:-.62, y:-42, z:.48, r:1.15, image:wash(palette.nebA,palette.isLightSky ? .11 : .14)},
    {x:.68, y:48, z:-.38, r:1.05, image:wash(palette.nebB,palette.isLightSky ? .09 : .11)},
  ] };
}

export function sky(
  ctx: CanvasRenderingContext2D,
  project3D: Projection,
  W: number,
  H: number,
  radius: number,
  theme: Theme,
  mode: SkyMode,
  t: number,
) {
  const th = palettes[theme][mode],
    isLightSky = th.isLightSky;
  let layer = layers.get(ctx);
  if (!layer || layer.theme !== theme || layer.mode !== mode || layer.base.width !== W || layer.base.height !== H) {
    layer = backdrop(W,H,theme,mode);
    layers.set(ctx,layer);
  }
  ctx.drawImage(layer.base,0,0,W,H);
  for (const nb of layer.clouds) {
    const pr = project3D(nb.x * radius, nb.y, nb.z * radius);
    if (!pr) continue;
    const rad = nb.r * radius * pr.scale;
    ctx.drawImage(nb.image,pr.sx-rad,pr.sy-rad,2*rad,2*rad);
  }

  // Volumetric 3D Background Stars:
  // - Dark Cosmos: crisp white/ice-white stars (100% preserved!)
  // - Light Day Chart: jewel-toned multicolor celestial stars (3-tier magnitude + watercolor halo + micro glint)
  const lightSpectrum = LIGHT_STAR_SPECTRA[theme];
  VOL_STARS.forEach((s) => {
    const pr = project3D(s.x, s.y, s.z);
    if (!pr || pr.sx < -12 || pr.sx > W + 12 || pr.sy < -12 || pr.sy > H + 12) return;
    const tw = 0.75 + 0.25 * Math.sin(t * 1.4 + s.ph);
    if (!isLightSky) {
      ctx.fillStyle = th.starTint;
      ctx.globalAlpha = Math.min(0.9, s.a * tw * pr.fog);
      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, Math.max(0.4, s.r * Math.min(1.5, pr.scale * 1.1)), 0, Math.PI * 2);
      ctx.fill();
    } else {
      const col = lightSpectrum[s.hueIdx % lightSpectrum.length];
      const baseRad = Math.max(0.8, s.r * Math.min(1.65, pr.scale * 1.3));
      const baseAlpha = Math.min(
        0.84,
        Math.max(0.26, s.a * tw * pr.fog * (s.tier === 2 ? 1.08 : s.tier === 1 ? 0.96 : 0.84)),
      );

      if (s.tier >= 1) {
        // Soft luminous watercolor halo around mid/bright colored stars
        const haloR = baseRad * (s.tier === 2 ? 3.8 : 2.7);
        const hg = ctx.createRadialGradient(pr.sx, pr.sy, baseRad * 0.2, pr.sx, pr.sy, haloR);
        hg.addColorStop(0, rgba(col, baseAlpha * (s.tier === 2 ? 0.44 : 0.3)));
        hg.addColorStop(1, rgba(col, 0));
        ctx.globalAlpha = 1;
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(pr.sx, pr.sy, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      if (s.tier === 2) {
        // Delicate 4-point celestial star-glint on the brightest jewel stars
        const arm = baseRad * (2.6 + 0.55 * tw);
        ctx.globalAlpha = baseAlpha * 0.62;
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(0.6, baseRad * 0.36);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pr.sx - arm, pr.sy);
        ctx.lineTo(pr.sx + arm, pr.sy);
        ctx.moveTo(pr.sx, pr.sy - arm);
        ctx.lineTo(pr.sx, pr.sy + arm);
        ctx.stroke();
      }

      // Crisp jewel star body
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, baseRad * (s.tier === 2 ? 1.18 : 1.04), 0, Math.PI * 2);
      ctx.fill();

      if (s.tier === 2) {
        // Tiny pure-white specular pinpoint at the heart of bright stars
        ctx.globalAlpha = Math.min(0.95, baseAlpha + 0.15);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(pr.sx, pr.sy, Math.max(0.55, baseRad * 0.42), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
  ctx.globalAlpha = 1;
}
