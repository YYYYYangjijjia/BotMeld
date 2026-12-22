import type { Theme } from '../context.ts';
import { rgba } from './palettes.ts';

export function drawSingularity(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  pal: Theme,
  isFocus: boolean,
  t: number,
  pitch: number,
  yaw: number,
  isLightSky: boolean,
) {
  const roll = -0.22 + Math.sin(yaw) * 0.11;
  const tiltY = Math.max(0.22, Math.min(0.56, 0.22 + Math.abs(Math.sin(pitch)) * 0.34));
  const diskRx = r * (isFocus ? 2.46 : 2.28);
  const diskRy = diskRx * tiltY;
  const coreR = r * 0.94;
  const blendMode = isLightSky ? 'source-over' : 'lighter';

  function fillPlasmaDisc(rx: number, ry: number, stops: [number, string][]) {
    ctx.save();
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(-rx * 0.16, 0, rx * 0.28, 0, 0, rx);
    stops.forEach(([pos, col]) => g.addColorStop(pos, col));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(x, y);

  if (!isLightSky) {
    const ambR = r * (isFocus ? 3.1 : 2.65);
    const amb = ctx.createRadialGradient(-coreR * 0.12, 0, coreR * 0.65, 0, 0, ambR);
    amb.addColorStop(0, isFocus ? 'rgba(251, 191, 36, 0.44)' : 'rgba(245, 158, 11, 0.30)');
    amb.addColorStop(0.42, 'rgba(217, 119, 6, 0.16)');
    amb.addColorStop(0.75, 'rgba(124, 45, 18, 0.05)');
    amb.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = amb;
    ctx.beginPath();
    ctx.arc(0, 0, ambR, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate(roll);

    ctx.save();
    ctx.globalCompositeOperation = blendMode;
    ctx.save();
    ctx.translate(0, -coreR * 0.08);
    const uG = ctx.createRadialGradient(-coreR * 0.12, 0, coreR * 0.88, 0, 0, coreR * 1.68);
    uG.addColorStop(0, 'rgba(255, 251, 235, 0)');
    uG.addColorStop(0.14, 'rgba(255, 251, 235, 0.92)');
    uG.addColorStop(0.36, 'rgba(251, 191, 36, 0.62)');
    uG.addColorStop(0.66, 'rgba(234, 88, 12, 0.22)');
    uG.addColorStop(1, 'rgba(180, 83, 9, 0)');
    ctx.fillStyle = uG;
    ctx.beginPath();
    ctx.arc(0, 0, coreR * 1.68, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(0, coreR * 0.07);
    const lG = ctx.createRadialGradient(-coreR * 0.1, 0, coreR * 0.88, 0, 0, coreR * 1.44);
    lG.addColorStop(0, 'rgba(254, 243, 199, 0)');
    lG.addColorStop(0.18, 'rgba(254, 243, 199, 0.52)');
    lG.addColorStop(0.5, 'rgba(245, 158, 11, 0.22)');
    lG.addColorStop(1, 'rgba(180, 83, 9, 0)');
    ctx.fillStyle = lG;
    ctx.beginPath();
    ctx.arc(0, 0, coreR * 1.44, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    fillPlasmaDisc(diskRx * 1.15, diskRy * 1.15, [
      [0.0, 'rgba(255, 251, 235, 0)'],
      [0.32, 'rgba(255, 251, 235, 0.76)'],
      [0.54, 'rgba(251, 191, 36, 0.48)'],
      [0.78, 'rgba(234, 88, 12, 0.20)'],
      [1.0, 'rgba(124, 45, 18, 0)'],
    ]);

    [0.72, 0.86, 0.98].forEach((sc, idx) => {
      const gr = ctx.createLinearGradient(-diskRx * sc, 0, diskRx * sc, 0);
      gr.addColorStop(0, `rgba(255, 251, 235, ${0.44 - idx * 0.1})`);
      gr.addColorStop(0.5, `rgba(253, 224, 71, ${0.32 - idx * 0.07})`);
      gr.addColorStop(1, `rgba(194, 65, 12, ${0.22 - idx * 0.04})`);
      ctx.strokeStyle = gr;
      ctx.lineWidth = Math.max(0.75, (1.4 - idx * 0.25) * (r / 21));
      ctx.beginPath();
      ctx.ellipse(0, 0, diskRx * sc, diskRy * sc, 0, Math.PI, Math.PI * 2);
      ctx.stroke();
    });

    for (let k = 0; k < 8; k++) {
      const a = (t * 0.75 + k * (Math.PI / 4)) % (Math.PI * 2);
      if (Math.sin(a) >= 0) continue;
      const fScale = 0.7 + (k % 3) * 0.13;
      const px = Math.cos(a) * diskRx * fScale,
        py = Math.sin(a) * diskRy * fScale;
      ctx.fillStyle = px < 0 ? 'rgba(255, 251, 235, 0.78)' : 'rgba(251, 146, 60, 0.58)';
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.7, 1.15 * (r / 21)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const eh = ctx.createRadialGradient(0, 0, coreR * 0.55, 0, 0, coreR);
    eh.addColorStop(0, '#010104');
    eh.addColorStop(0.86, '#03040a');
    eh.addColorStop(1, '#14111a');
    ctx.fillStyle = eh;
    ctx.beginPath();
    ctx.arc(0, 0, coreR, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.globalCompositeOperation = blendMode;
    const prG = ctx.createLinearGradient(-coreR, -coreR * 0.4, coreR, coreR * 0.4);
    prG.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
    prG.addColorStop(0.45, 'rgba(245, 158, 11, 0.92)');
    prG.addColorStop(1, 'rgba(234, 88, 12, 0.78)');
    ctx.strokeStyle = prG;
    ctx.lineWidth = Math.max(1.2, (isFocus ? 2.1 : 1.6) * (r / 21));
    ctx.beginPath();
    ctx.arc(0, 0, coreR, 0, Math.PI * 2);
    ctx.stroke();

    // Four silk arcs sweep across the lower half of the event horizon.
    const frontSilk = [
      { sc: 0.92, lw: 6.2, a: 0.22, col: '#ea580c' },
      { sc: 0.84, lw: 4.4, a: 0.38, col: '#f59e0b' },
      { sc: 0.76, lw: 2.7, a: 0.74, col: '#fde68a' },
      { sc: 0.71, lw: 1.5, a: 0.92, col: '#ffffff' },
    ];
    frontSilk.forEach((b) => {
      const gr = ctx.createLinearGradient(-diskRx * b.sc, 0, diskRx * b.sc, 0);
      gr.addColorStop(0, rgba(b.col, b.a * 0.06));
      gr.addColorStop(0.22, rgba(b.col, b.a));
      gr.addColorStop(0.55, rgba(b.col, b.a * 0.86));
      gr.addColorStop(0.84, rgba('#ea580c', b.a * 0.46));
      gr.addColorStop(1, rgba('#9a3412', b.a * 0.04));
      ctx.strokeStyle = gr;
      ctx.lineWidth = Math.max(0.9, b.lw * (r / 21));
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.ellipse(0, 0, diskRx * b.sc, diskRy * b.sc, 0, 0.03, Math.PI - 0.03);
      ctx.stroke();
    });

    for (let s = 0; s < 3; s++) {
      const a0 = 0.08 + ((t * (0.55 + s * 0.14) + s * 1.15) % (Math.PI - 0.55));
      const span = 0.4 + s * 0.08;
      const fScale = 0.68 + s * 0.13;
      ctx.strokeStyle = s === 0 ? 'rgba(255, 251, 235, 0.82)' : 'rgba(251, 191, 36, 0.58)';
      ctx.lineWidth = Math.max(0.7, (1.25 - s * 0.2) * (r / 21));
      ctx.beginPath();
      ctx.ellipse(0, 0, diskRx * fScale, diskRy * fScale, 0, a0, Math.min(Math.PI - 0.05, a0 + span));
      ctx.stroke();
    }

    for (let k = 0; k < 8; k++) {
      const a = (t * 0.75 + k * (Math.PI / 4)) % (Math.PI * 2);
      if (Math.sin(a) < 0) continue;
      const fScale = 0.7 + (k % 3) * 0.13;
      const px = Math.cos(a) * diskRx * fScale,
        py = Math.sin(a) * diskRy * fScale;
      ctx.fillStyle = px < 0 ? 'rgba(255, 255, 255, 0.94)' : 'rgba(253, 186, 116, 0.78)';
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.8, 1.35 * (r / 21)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    const tone =
      pal === 'warm'
        ? { deep: '#241811', mid: '#9a5b25', soft: '#d99b4e', glint: '#fff7e6', prism: '#c084fc' }
        : pal === 'mist'
          ? { deep: '#101c38', mid: '#2563eb', soft: '#60a5fa', glint: '#f0f9ff', prism: '#818cf8' }
          : { deep: '#131633', mid: '#4f46e5', soft: '#818cf8', glint: '#eef2ff', prism: '#38bdf8' };

    function drawWhiteHoleOutflow(colCore: string, colMid: string, colMist: string, count: number) {
      [-1, 1].forEach((dir) => {
        const plumeLen = r * (isFocus ? 2.55 : 2.2);
        const pg = ctx.createLinearGradient(0, dir * coreR * 0.8, 0, dir * plumeLen);
        pg.addColorStop(0, rgba(colCore, 0.44));
        pg.addColorStop(0.38, rgba(colMid, 0.2));
        pg.addColorStop(1, rgba(colMist, 0));
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.moveTo(-coreR * 0.18, dir * coreR * 0.85);
        ctx.quadraticCurveTo(-coreR * 0.52, dir * plumeLen * 0.58, -coreR * 0.82, dir * plumeLen);
        ctx.lineTo(coreR * 0.82, dir * plumeLen);
        ctx.quadraticCurveTo(coreR * 0.52, dir * plumeLen * 0.58, coreR * 0.18, dir * coreR * 0.85);
        ctx.closePath();
        ctx.fill();
      });

      for (let w = 0; w < 3; w++) {
        const ph = (t * 0.36 + w / 3) % 1;
        const wr = coreR * (1.02 + Math.pow(ph, 0.85) * 1.55);
        const alpha = Math.sin(ph * Math.PI) * 0.42;
        ctx.strokeStyle = rgba(colMid, alpha);
        ctx.lineWidth = Math.max(0.65, (1.6 - ph * 1.0) * (r / 21));
        ctx.beginPath();
        ctx.ellipse(0, 0, wr * 1.18, wr * 1.18 * (tiltY + 0.08), 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      for (let k = 0; k < count; k++) {
        const u = (t * (0.42 + (k % 3) * 0.07) + k / count) % 1;
        const aBase = (k / count) * Math.PI * 2 + 0.35;

        const a0 = aBase + u * 0.85;
        const a1 = aBase + Math.min(1, u + 0.2) * 0.85;
        const rad0 = coreR * (0.98 + Math.pow(u, 0.92) * 1.58);
        const rad1 = coreR * (0.98 + Math.pow(Math.min(1, u + 0.2), 0.92) * 1.58);
        const x0 = Math.cos(a0) * rad0 * 1.12,
          y0 = Math.sin(a0) * rad0 * (tiltY + 0.14);
        const x1 = Math.cos(a1) * rad1 * 1.12,
          y1 = Math.sin(a1) * rad1 * (tiltY + 0.14);
        const fade = Math.sin(u * Math.PI);

        const sg = ctx.createLinearGradient(x0, y0, x1, y1);
        sg.addColorStop(0, rgba(colMid, fade * 0.12));
        sg.addColorStop(1, rgba(u < 0.45 ? colCore : colMid, fade * 0.78));
        ctx.strokeStyle = sg;
        ctx.lineWidth = Math.max(0.65, (1.7 - u * 0.8) * (r / 21));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        ctx.fillStyle = u < 0.5 ? '#ffffff' : rgba(colMid, fade * 0.92);
        ctx.beginPath();
        ctx.arc(x1, y1, Math.max(0.75, (1.65 - u * 0.7) * (r / 21)), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const ambR = r * (isFocus ? 3.15 : 2.75);
    const amb = ctx.createRadialGradient(0, 0, coreR * 0.72, 0, 0, ambR);
    amb.addColorStop(0, rgba(tone.deep, 0.34));
    amb.addColorStop(0.38, rgba(tone.mid, 0.17));
    amb.addColorStop(0.72, rgba(tone.prism, 0.06));
    amb.addColorStop(1, rgba(tone.mid, 0));
    ctx.fillStyle = amb;
    ctx.beginPath();
    ctx.arc(0, 0, ambR, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate(roll);

    drawWhiteHoleOutflow('#ffffff', tone.mid, tone.prism, 10);

    fillPlasmaDisc(diskRx * 1.14, diskRy * 1.14, [
      [0.0, rgba(tone.deep, 0)],
      [0.34, rgba(tone.deep, 0.38)],
      [0.54, rgba(tone.mid, 0.32)],
      [0.78, rgba(tone.soft, 0.14)],
      [1.0, rgba(tone.soft, 0)],
    ]);

    ctx.save();
    ctx.translate(0, -coreR * 0.04);
    const wellG = ctx.createRadialGradient(-coreR * 0.1, 0, coreR * 0.88, 0, 0, coreR * 1.48);
    wellG.addColorStop(0, rgba(tone.deep, 0));
    wellG.addColorStop(0.14, rgba(tone.deep, 0.84));
    wellG.addColorStop(0.38, rgba(tone.mid, 0.44));
    wellG.addColorStop(0.72, rgba(tone.prism, 0.14));
    wellG.addColorStop(1, rgba(tone.mid, 0));
    ctx.fillStyle = wellG;
    ctx.beginPath();
    ctx.arc(0, 0, coreR * 1.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const coreG = ctx.createRadialGradient(-coreR * 0.22, -coreR * 0.22, coreR * 0.08, 0, 0, coreR);
    coreG.addColorStop(0, '#ffffff');
    coreG.addColorStop(0.76, '#ffffff');
    coreG.addColorStop(0.93, tone.glint);
    coreG.addColorStop(1, rgba(tone.soft, 0.72));
    ctx.fillStyle = coreG;
    ctx.beginPath();
    ctx.arc(0, 0, coreR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = rgba(tone.deep, 0.72);
    ctx.lineWidth = Math.max(1.0, 1.35 * (r / 21));
    ctx.beginPath();
    ctx.arc(0, 0, coreR, 0, Math.PI * 2);
    ctx.stroke();

    [
      { sc: 0.9, lw: 3.6, a: 0.26, col: tone.mid },
      { sc: 0.8, lw: 2.1, a: 0.52, col: tone.deep },
      { sc: 0.73, lw: 1.4, a: 0.92, col: '#ffffff' },
    ].forEach((b) => {
      const gr = ctx.createLinearGradient(-diskRx * b.sc, 0, diskRx * b.sc, 0);
      gr.addColorStop(0, rgba(b.col, b.a * 0.06));
      gr.addColorStop(0.24, rgba(b.col, b.a));
      gr.addColorStop(0.62, rgba(b.col, b.a * 0.84));
      gr.addColorStop(1, rgba(b.col, b.a * 0.05));
      ctx.strokeStyle = gr;
      ctx.lineWidth = Math.max(0.85, b.lw * (r / 21));
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.ellipse(0, 0, diskRx * b.sc, diskRy * b.sc, 0, 0.04, Math.PI - 0.04);
      ctx.stroke();
    });

    // Offset the diamond to the upper left of the white core.
    const dAng = -2.38;
    const dx = Math.cos(dAng) * coreR * 1.02,
      dy = Math.sin(dAng) * coreR * 1.02;
    const pulse = 1 + Math.sin(t * 2.6) * 0.14;
    const dg = ctx.createRadialGradient(dx, dy, 0.5, dx, dy, r * 0.62 * pulse);
    dg.addColorStop(0, 'rgba(255, 255, 255, 1)');
    dg.addColorStop(0.32, 'rgba(255, 255, 255, 0.82)');
    dg.addColorStop(0.65, rgba(tone.soft, 0.34));
    dg.addColorStop(1, rgba(tone.soft, 0));
    ctx.fillStyle = dg;
    ctx.beginPath();
    ctx.arc(dx, dy, r * 0.62 * pulse, 0, Math.PI * 2);
    ctx.fill();

    const nl = r * 0.68 * pulse;
    ctx.save();
    ctx.translate(dx, dy);
    [0, Math.PI / 2].forEach((ang) => {
      ctx.save();
      ctx.rotate(ang);
      const ng = ctx.createLinearGradient(-nl, 0, nl, 0);
      ng.addColorStop(0, 'rgba(255,255,255,0)');
      ng.addColorStop(0.5, 'rgba(255,255,255,0.98)');
      ng.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = ng;
      ctx.lineWidth = Math.max(1.0, 1.5 * (r / 21));
      ctx.beginPath();
      ctx.moveTo(-nl, 0);
      ctx.lineTo(nl, 0);
      ctx.stroke();
      ctx.restore();
    });
    ctx.restore();
  }
  ctx.restore();
}
