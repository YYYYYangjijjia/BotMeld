import { toHSV, toHex } from './coatColor.ts';
import { companions } from '../../server/src/work/companions.ts';
import type { Mood } from './portraits.ts';
import { visualSnapshot } from './visualStore.ts';
import type { Layer } from '../../server/src/visual-format.ts';
type Kind = string;
// Match the original palette at both ends of the neutral ramp.
export function linkedTone(base: string, original: string, coat: string, saturation=1) {
  const {h,s,v}=toHSV(coat);
  const x=Math.min(1,Math.max(0,(s*v-.03)/.4));
  const weight=x*x*(3-2*x);
  if (!weight || coat.toLowerCase()===original.toLowerCase()) return base;
  const tone=toHSV(base);
  const rotated=toHex({h:(tone.h+h-toHSV(original).h+360)%360,s:tone.s*saturation,v:tone.v});
  return mix(base,rotated,weight).toUpperCase();
}
export function layerPaths(layers: Layer[], coat: string, original=coat, mood: Mood='idle', trim=coat) {
  const colors: Record<string,string>={
    coat, cream, coatGloss:'url(#coatGloss)', edge:mix(coat,'#574589',.36),
    ink:toHSV(coat).v<.49?'#fff3f8':'#453955',
    trim, trimLight:mix(trim,'#ffffff',.62), trimDark:mix(trim,ink,.27),
    trimGloss:'url(#trimGloss)', mouth:'url(#mouthRed)',none:'none'
  };
  let still='',eyes='';
  for (const layer of layers) {
    if (layer.when && !layer.when.includes(mood)) continue;
    const pigment=(key:string)=>colors[key] ?? (layer.follow===undefined ? key : linkedTone(key,original,coat,layer.follow));
    let art=path(layer.path,pigment(layer.fill),
      (layer.stroke?'stroke="'+pigment(layer.stroke)+'" stroke-width="'+(layer.width??1)+'" ':'')+
      (layer.opacity!==undefined?'opacity="'+layer.opacity+'"':''));
    if(layer.mirror) art=mirror(art);
    if(layer.blink) eyes+=art;
    else still+=art;
  }
  return '<g stroke-linecap="round" stroke-linejoin="round">'+still+(eyes?'<g class="pet-eyes">'+eyes+'</g>':'')+'</g>';
}
export function glossyDefs(coat:string,trim:string){
  const gloss=(id:string,c:string)=>'<radialGradient id="'+id+'" cx=".34" cy=".18" r=".9"><stop stop-color="'+mix(c,'#ffffff',.48)+'"/><stop offset=".57" stop-color="'+c+'"/><stop offset="1" stop-color="'+mix(c,'#393061',.23)+'"/></radialGradient>';
  return gloss('coatGloss',coat)+gloss('trimGloss',trim)+'<linearGradient id="mouthRed" x2="0" y2="1"><stop stop-color="#7D2945"/><stop offset="1" stop-color="#FF8997"/></linearGradient>'
}
const group = (transform: string, svg: string) => '<g transform="' + transform + '">' + svg + '</g>';
const mirror = (s: string) => s + '<g transform="translate(100 0) scale(-1 1)">' + s + '</g>';
const path = (d: string, c: string, more = '') => '<path d="' + d + '" fill="' + c + '" ' + more + '/>';
const dot = (x: number, y: number, r: number, c: string, h = r) =>
  '<ellipse cx="' + x + '" cy="' + y + '" rx="' + r + '" ry="' + h + '" fill="' + c + '"/>';
const stroke = (d: string, c: string, w: number) =>
  path(d, 'none', 'stroke="' + c + '" stroke-linecap="round" stroke-linejoin="round" stroke-width="' + w + '"');
const raised = (d: string, c: string, tint?: string) =>
  path(d, c) +
  (tint ? path(d, tint) : '') +
  path(d, 'url(#shade)', 'stroke="#352443" stroke-width="1.2" stroke-opacity=".17"');
const cream = '#fff9f0',
  ink = '#26203E',
  egg = '#FFFDF6';
const shine = (x: number, y: number) =>
  '<g transform="translate(' +
  x +
  ' ' +
  y +
  ')">' +
  path('M0 -5Q.7 -.8 4 0Q.7 .8 0 5Q-.7 .8 -4 0Q-.7 -.8 0 -5', '#fff') +
  '</g>';
export const shade =
  '<radialGradient id="shade" cx=".36" cy=".2" r=".83"><stop stop-color="white" stop-opacity=".52"/><stop offset=".6" stop-color="white" stop-opacity="0"/><stop offset="1" stop-color="#3D2347" stop-opacity=".18"/></radialGradient>';

export function mix(from: string, to: string, percent: number) {
  const rgb = (hex: string) =>
    hex
      .slice(1)
      .match(/../g)!
      .map((x) => parseInt(x, 16));
  const base = rgb(from),
    end = rgb(to);
  return (
    '#' +
    base
      .map((value, i) =>
        Math.round(value + (end[i] - value) * percent)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

// Rotate the secondary palette as a group. Preserve the designed light/dark
// separation. Near greys, fade to a neutral accent instead of using
// an unstable hue from a one-step RGB difference.
function pigment(hex: string) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((x) => parseInt(x, 16) / 255);
  const high = Math.max(r, g, b),
    low = Math.min(r, g, b),
    span = high - low;
  const hue =
    span === 0 ? 0 : 60 * (high === r ? (g - b) / span : high === g ? 2 + (b - r) / span : 4 + (r - g) / span);
  const light = (low + high) / 2;
  const saturation = span === 0 ? 0 : span / (1 - Math.abs(2 * light - 1));
  return { hue, saturation, light, span };
}
function secondaryPalette(original: string, chosen: string) {
  if (original.toUpperCase() === chosen.toUpperCase()) return (part: string) => part;
  const source = pigment(original),
    target = pigment(chosen);
  const weight = Math.min(1, target.span / Math.min(source.span || 0.14, 0.14));
  const rotation = target.hue - source.hue;
  return (part: string) => {
    const { hue, saturation, light } = pigment(part);

    const brightness = Math.min(0.97, Math.max(0.24, light + 0.18 * (target.light - source.light)));
    const chroma = saturation * weight;
    return `hsl(${(hue + rotation + 720) % 360},${chroma * 100}%,${brightness * 100}%)`;
  };
}
export function artwork(kind: Kind, c: string, orb: boolean, mood: Mood='idle') {
  const preset = companions.find((p) => p.kind === kind);
  if (!preset) {
    const pack = visualSnapshot().find(p => p.id === kind);
    if (pack?.type !== 'shape') return undefined;
    const s = pack.shape;
    return {
      back: layerPaths(orb ? s.workerBack : s.back, c,s.color,mood),
      front: layerPaths(orb ? s.workerFront : s.front, c,s.color,mood),
      coat: c, body: s.body, workerBody: s.workerBody, face: s.face ?? 'M20 56Q20 32 50 37Q80 32 80 56Q80 77 50 77T20 56Z',
      faceColor: s.expression && !s.face ? 'none' : cream, iris: '', paws: '', y: 0, narrow: false,
      details: s.expression ? layerPaths(s.expression,c,s.color,mood) : undefined,
    };
  }
  const custom = preset.color !== c.toUpperCase();
  const accent = secondaryPalette(preset.color, c);
  let back = '',
    front = '',
    coat = c,
    body = '',
    face = 'M20 56Q20 32 50 37Q80 32 80 56Q80 77 50 77T20 56Z',
    faceColor = cream,
    iris = '',
    paws = '',
    y = 0;
  switch (kind) {
    case 'mushroom':
      coat = '#F2CC99';
      paws = mirror(raised('M22 84Q22 76 33 76T44 84Q44 92 33 92T22 84Z', coat));
      back = raised('M7 29C13 14 34 6 50 6S88 15 94 30Q99 47 84 52H16Q1 46 7 29', mix(c, '#421C42', 0.39));
      body = 'M19 69Q20 37 50 29Q80 35 81 69Q82 90 50 90T19 69Z';
      front =
        raised('M5 36C8 16 29 4 50 4S92 16 95 36Q96 48 78 42Q50 35 22 42Q4 48 5 36Z', c) +
        dot(42, 18, 10, cream, 8) +
        dot(73, 25, 7, cream) +
        dot(18, 32, 5, cream) +
        dot(59, 10, 3.4, cream);
      if (orb) front = group('translate(0 -4) scale(1 .88)', front);
      break;
    case 'sheep':
      paws = mirror(raised('M22 85Q22 77 33 77T44 85Q44 93 33 93T22 85Z', c));
      back = mirror(raised('M28 37Q13 24 3 39Q6 58 26 49Z', accent('#DFAC81')));
      body =
        'M15 68Q3 58 14 46Q8 29 24 25Q25 10 39 14Q49 2 60 14Q76 9 77 25Q92 29 86 46Q98 58 85 68Q87 85 72 84Q64 96 50 88Q39 95 27 85Q13 86 15 68Z';
      front =
        mirror(
          raised(
            'M22 23Q3 9 5 30C7 42 22 42 21 29Q18 22 13 28Q12 33 16 32Q14 27 18 31Q20 37 12 36Q4 31 12 21Z',
            '#D49C6C',
          ),
        ) + raised('M38 25Q43 16 54 21Q62 27 56 34Q53 38 46 34Q53 35 52 30Q48 24 38 29Z', accent('#FFF8EF'));
      if (orb) front = group('translate(0 -5)', front);
      break;
    case 'mochi':
      y = -5;
      back = mirror(raised('M14 39C-1 20 17 6 30 15Q37 21 36 32Z', c) + dot(20, 25, 7, accent('#FFE6D6'), 7));
      body = 'M7 57C7 31 26 16 50 16S93 31 93 57Q93 92 50 92T7 57Z';
      face = 'M18 53C18 34 34 27 50 27S82 34 82 53Q82 75 50 75T18 53Z';
      faceColor = '#fff2ea';
      front =
        stroke('M27 80Q49 91 73 80', '#fff6d557', 3) + dot(84, 58, 2.2, '#fff3d9') + dot(81, 64, 1.2, '#fff3d9');

      break;
    case 'hatchling':
      y = -5;
      if (orb) back = raised('M18 38L12 18L29 24L34 11L41 16L50 3L65 17L80 10L81 37Z', c);
      body =
        'M15 69Q5 57 16 38L11 26Q10 21 15 22L29 25L33 13Q34 10 38 13L42 16L49 5Q51 1 54 5L66 18L78 12Q82 10 82 15L81 36Q96 49 84 70Q73 88 50 88T15 69Z';
      face = 'M18 51C18 38 35 32 50 35C68 31 82 39 82 53Q82 74 50 74T18 51Z';
      faceColor = '#fff2c8';
      front =
        raised('M12 49L23 63L34 59L47 72L60 62L72 66L86 50C99 81 77 93 50 93C23 93 2 82 12 49Z', egg) +
        stroke('M18 73L26 79L20 84Z M65 76L72 70L75 80Z', '#F18077', 2.9) +
        stroke('M39 75L49 77L42 83Z M70 85L73 82L75 84', '#73B9CE', 2.9) +
        mirror(
          raised('M25 66Q25 58 36 61Q44 64 39 69Q34 73 25 66Z', c) +
            raised('M30 85Q36 83 39 90Q40 95 32 94Q23 90 30 85Z', c),
        );

      if (orb)
        front =
          raised('M10 60L22 73L32 69L46 79L59 70L71 76L89 61Q89 91 50 91Q12 91 10 60Z', egg) +
          stroke('M22 77L29 82L24 83Z', '#F18077', 2.9) +
          stroke('M40 82L48 84L44 88Z', '#73B9CE', 2);
      break;
    case 'puff':
      back = mirror(
        raised('M15 44Q8 26 13 12Q15 9 20 11L41 26Z', c) + path('M18 19L30 26L18 34Z', accent('#8B5677')),
      );
      body = 'M10 53C10 32 28 17 50 17S90 32 90 53C90 75 73 89 50 89S10 75 10 53Z';
      face = 'M16 55Q16 31 50 39Q84 31 84 55Q84 78 50 78T16 55Z';
      faceColor = '#FFE2DE';
      const curl = raised(
        'M31 28C32 3 65 3 66 22Q67 37 52 37C36 37 39 19 52 23Q55 24 54 27Q59 20 50 18Q41 16 31 28Z',
        c,
      );
      front = orb
        ? group('translate(-8 -7) scale(1.16 1)', curl)
        : curl + mirror(raised('M14 57Q1 54 6 67Q14 79 21 70Q22 64 14 57Z', c));
      iris = '#4FA5C0';
      paws = mirror(
        raised('M17 80Q31 71 40 84Q43 92 29 93Q11 93 17 80Z', custom ? mix(c, '#54364a', 0.23) : '#E07F8F'),
      );
      break;
    case 'tassel': {
      // Blend each tip into its own coat near the root, keeping color at the points.
      const tuft = (d: string, color: string) => raised(d, accent(color), 'url(#tuft)');
      y = -5;
      back =
        raised('M44 85C73 86 70 56 77 45Q90 28 99 33C89 44 112 89 63 90Z', c) +
        mirror(raised('M24 41L21 10Q20 6 24 7Q38 13 44 28Z', c) + path('M26 14L36 26L26 30Z', accent('#CF8398')));
      body = 'M19 46C19 29 30 19 50 19S81 29 81 46Q81 63 70 69L72 80Q71 91 50 91T28 80L30 69Q19 63 19 46Z';
      face = 'M22 48Q23 30 50 33Q77 30 78 48Q78 70 50 72Q22 70 22 48Z';
      faceColor = '#fffdfa';
      front = mirror(
        raised('M23 32C12 35 11 51 4 65L19 70Q23 51 25 38Z', c) +
          tuft('M5 64L20 69L16 79Q15 82 13 76L8 80Q5 83 6 74L2 76Q0 77 2 71Z', '#F3A5BA') +
          stroke('M3 63Q11 68 21 68', '#B4813D', 3) +
          stroke('M4 62Q11 67 20 67', '#FFDE87', 1.6),
      );
      if (orb)
        front =
          mirror(
            raised('M19 36Q9 39 4 49L8 48Q3 52 2 58L7 57Q6 61 7 65Q16 62 18 54Z', c) +
              tuft('M4 55Q9 56 16 51Q15 60 7 64L8 56L3 57Z', '#ED9EAF'),
          ) + shine(50, 25);
      else front += shine(49, 29);
      front =
        `<defs><radialGradient id="tuft" cx=".49" cy=".14" r=".8">` +
        `<stop stop-color="${c}" stop-opacity=".79"/><stop offset=".5" stop-color="${c}" stop-opacity=".42"/>` +
        `<stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient></defs>` +
        front;
      iris = '#AD3A65';
      paws = mirror(raised('M30 77Q35 70 40 77Q47 93 37 93Q30 93 30 77Z', c));

      break;
    }
    case 'wingbear':
      y = -4;
      back = mirror(
        raised('M25 78C4 79 -1 61 2 61L9 63Q-2 54 1 46L11 51Q0 36 3 31Q15 45 28 47Z', accent('#FFF9DF')) +
          stroke('M2 34Q7 45 16 48M2 48Q7 57 17 60M3 63Q7 72 17 74', accent('#D5A152'), 1.25) +
          raised('M18 43C-1 38 3 6 23 6Q37 6 41 24Z', c) +
          path('M19 35Q7 24 16 15Q27 8 34 26Z', accent('#FFF1B8')),
      );
      body = 'M17 49Q17 16 50 16T83 49Q83 70 69 73Q74 89 50 89T31 73Q17 70 17 49Z';
      face = 'M21 50Q21 30 50 33Q79 30 79 50Q79 71 50 71T21 50Z';
      faceColor = '#FFEAB4';

      front = orb
        ? path('M50 16L52 20L57 21L54 24L55 29L50 27L45 29L46 24L43 21L48 20Z', accent('#fff9dc'))
        : mirror(raised('M33 69Q28 67 22 75T25 81Q36 78 33 69Z', c)) +
          path('M50 71L52 76L57 76L53 80L54 85L50 82L46 85L47 80L43 76L48 76Z', egg);
      paws = mirror(raised('M33 82Q44 78 45 87Q43 96 32 94Q25 90 33 82Z', c));
      break;
    case 'wingcat':
      y = -3;
      back =
        stroke('M48 86Q91 98 93 75Q92 63 86 73', c, 4.5) +
        mirror(
          raised('M24 74C7 79 2 67 10 63Q-1 55 3 44Q16 41 25 60Z', accent('#99D8F2')) +
            raised('M26 38Q13 25 18 6Q19 2 24 5Q42 11 46 27Z', c) +
            path('M22 11L26 30L40 24Z', accent('#ACE2EC')),
        );
      body = 'M15 46Q15 17 50 17T85 46Q85 63 70 70Q78 90 50 90T30 70Q15 63 15 46Z';
      face = 'M18 51Q21 34 50 40Q79 34 82 51Q82 72 50 72T18 51Z';
      faceColor = '#B7ACDB';
      iris = '#65B7C9';
      front =
        raised('M50 21Q64 33 50 35Q36 33 50 21Z', '#E35E84') +
        dot(49, 27, 1.9, '#FFD7D7') +
        (orb ? '' : mirror(stroke('M37 75Q36 80 39 83', mix(c, ink, 0.48), 1.8)));
      paws = mirror(raised('M30 80Q39 77 45 84Q48 94 36 93Q23 92 30 80Z', c));
      break;
    case 'mooncat': {
      y = -3;
      const earColor = '#F5ADC0';
      const { span, light } = pigment(c);
      const weight = Math.min(1, Math.max(0, (span - 0.055) / 0.08), Math.max(0, (light - 0.08) / 0.12));
      const inside = 'M15 11Q14 28 20 38L35 25Q29 17 15 11Z';
      const rose = weight === 0 ? earColor : accent(earColor);
      const gold = '#FFCF62';
      const bell =
        raised('M44 81A6 6 0 1 0 56 81A6 6 0 1 0 44 81', gold) +
        dot(48, 79, 1.65, cream) +
        dot(50, 83, 1.05, '#B8793F') +
        stroke('M50 83V86', '#B8793F', 1);
      back =
        raised(
          orb
            ? 'M55 84C91 87 82 60 86 49C89 39 100 41 98 51C94 67 100 94 54 90Z'
            : 'M56 83C82 94 89 78 84 63C79 49 97 48 96 68Q96 97 54 89Z',
          c,
        ) +
        mirror(
          raised('M15 47Q6 30 10 5Q11 2 15 4Q36 10 43 26Z', c) +
            path(inside, rose) +
            (weight > 0 && weight < 1 ? path(inside, earColor, 'opacity="' + (1 - weight) + '"') : ''),
        );
      body = 'M12 52C12 31 31 16 50 16S88 31 88 52Q88 67 71 74Q78 90 50 90T29 74Q12 67 12 52Z';
      face = 'M16 53Q17 37 34 37Q44 37 50 42Q56 37 66 37Q83 37 84 53C84 82 16 82 16 53Z';
      faceColor = mix(c, '#FFFFFF', 0.78);
      iris = '#F088AF';
      const whiskers = mirror(stroke('M18 58L7 56M18 62L9 65', mix(c, ink, 0.5), 1.42));
      if (orb) {
        back +=
          '<g class="tailbell">' +
          stroke('M89 67Q92 68.5 95 68.5', '#AB6953', 1.7) +
          group('translate(56 15.5) scale(.72)', bell) +
          '</g>';
        front = mirror(stroke('M15 59L7 57M15 62L8 63.5', mix(c, ink, 0.55), 1.48));
      } else front = whiskers + stroke('M29 72Q50 81 71 72', mix(c, ink, 0.38), 2.1) + bell;
      paws = mirror(raised('M25 86Q26 77 33 78Q44 78 43 89Q43 94 32 94Q24 94 25 86Z', c));
      break;
    }
    case 'whale': {
      const water = accent('#99E4F6');
      body = 'M12 54C12 30 30 19 50 19S88 30 88 54Q93 88 50 91Q7 88 12 54Z';
      back = raised('M26 79C9 79 6 58 9 45Q-1 40 2 28Q9 29 12 36Q13 26 23 24Q24 39 14 45Q12 62 27 66Z', c);
      face = 'M16 61Q16 40 50 40Q84 40 84 61Q84 86 50 86Q16 86 16 61Z';
      front =
        raised('M49 22C48 7 32 19 33 10C34 1 48 5 50 16C51 3 65 0 67 8C69 17 54 7 52 22Z', water) +
        dot(27, 15, 2.6, water) +
        dot(73, 12, 2, water) +
        dot(62, 6, 1.6, cream) +
        mirror(raised('M17 62C10 75 20 85 27 81Q32 77 17 62', c));
      if (orb) front = front + path('M25 80Q50 68 75 80Q52 99 25 80Z', mix(c, cream, 0.86));
      else front += mirror(stroke('M41 74L42 83M34 73L35 81', mix(c, cream, 0.67), 1.8));
      break;
    }
    case 'axolotl': {
      const rose = '#ED6187';
      const frill =
        raised(
          'M25 36Q8 33 10 24Q6 24 6 16Q7 5 14 12Q21 13 20 23Q24 23 25 36Z M19 52Q0 51 4 45Q-1 39 4 34Q11 29 13 37Q17 33 19 52Z M21 62Q10 78 7 71Q-1 70 3 62Q6 56 12 60Q16 55 21 62Z',
          accent(rose),
        ) + stroke('M23 36L13 17M19 51L8 39M20 62L6 65', accent(mix(rose, cream, 0.51)), 2.5);
      back = mirror(frill);
      body = 'M14 51C14 28 32 18 50 18S86 28 86 51Q86 76 69 76Q80 89 50 90T31 76Q14 76 14 51Z';
      face = 'M18 54Q18 34 50 37Q82 34 82 54Q82 77 50 77T18 54Z';
      front = orb
        ? mirror(dot(31, 72, 2, cream) + dot(25, 68, 1.6, cream))
        : mirror(raised('M33 74Q39 69 45 74Q49 81 39 83Q31 83 33 74Z', c));
      front += dot(44, 26, 2.2, cream) + dot(50, 24, 1.7, cream) + dot(56, 26, 2.2, cream);
      paws = mirror(raised('M24 86Q25 78 35 81Q44 82 44 89Q38 96 25 92Z', c));
      break;
    }
    default:
      return undefined;
  }
  if (kind !== 'tassel' && kind !== 'mooncat' && faceColor !== cream) faceColor = accent(faceColor);
  if (orb && kind === 'mochi')
    front =
      '<ellipse cx="50" cy="51" rx="37" ry="27.5" fill="' +
      faceColor +
      '" opacity=".78" stroke="#fffaf3" stroke-width="2"/>' +
      shine(28, 28);
  const narrow = kind === 'axolotl' || kind === 'tassel' || kind === 'wingcat' || kind === 'wingbear';
  return { back, front, workerBody: undefined, coat, body, face, faceColor, iris, paws, y, narrow };
}
export function coloredEye(iris: string, large: boolean, ask: boolean) {
  const r = large ? 8 : 6;
  return (
    dot(35, 54, r + 1, '#fff', r + 1.8) +
    dot(35, 54, r, iris, r + 1) +
    dot(35, 53, r * (ask ? 0.91 : 0.76), ink, r * (ask ? 0.97 : 0.84)) +
    dot(36.5, 50, 2.1, 'white') +
    dot(33, 56, 1.15, '#ffffffbb')
  );
}
// Keep the mouth warm even when the coat is recolored or the usual smile is dark.
export const openMouth =
  '<defs><linearGradient id="mouth" x2="0" y2="1"><stop stop-color="#79253B"/><stop offset=".58" stop-color="#AC4055"/><stop offset="1" stop-color="#DA6977"/></linearGradient></defs>' +
  '<ellipse cx="50" cy="63" rx="3.9" ry="4.7" fill="url(#mouth)" stroke="#90384B" stroke-width=".7"/>' +
  path('M47.1 65Q50 62.5 52.9 65Q52.1 67.2 50 67.2Q47.9 67.2 47.1 65Z', '#F79AA4');

// The Bot mouth is state-driven and independent of muzzle details and accessories.
// Workers communicate through their gaze and tools, without a second smile.
export function expression(kind: Kind, mood: Mood) {
  const nose = kind === 'wingbear' ? dot(50, 56, 1.9, '#65422C', 1.4) : '';
  const paint = kind === 'mochi' ? '#90384B' : kind === 'hatchling' ? '#733D38' : ink;
  const smile =
    kind === 'puff' || kind === 'wingbear'
      ? raised('M45 61Q50 63 55 61Q54 69 50 69T45 61Z', '#DC697D')
      : kind === 'ghost' || kind === 'hatchling'
        ? stroke('M45 60Q50 66 55 60', paint, 2.8)
        : stroke('M44 61Q47 66 50 61Q53 66 56 61', paint, 2.4);
  const lip = {
    idle: smile,
    working: stroke('M46 62L54 62', paint, 2.7),
    asking: openMouth,
    paused: stroke('M47 62Q50 65 53 62', paint, 2),
    done: path('M42 60Q50 62 58 60Q57 70 50 70T42 60Z', paint) + path('M45 67Q50 63 55 67Q50 72 45 67Z', '#F494A1'),
  }[mood];
  return nose + '<g class="pet-mouth">' + lip + '</g>';
}
export const fabric =
  '<pattern id="cloth" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M1 2h3M6 7h3" stroke="#75769D" stroke-opacity=".235" stroke-linecap="round" stroke-width="1.5"/><path d="M1 3.5h3M6 8.5h3" stroke="#fff" stroke-opacity=".85" stroke-width="1.3"/></pattern>';
export const stripes =
  '<pattern id="stripes" width="13" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(36)"><rect width="5" height="13" fill="#7D8BAC" fill-opacity=".38"/><rect x="5" width="1.6" height="13" fill="white" fill-opacity=".48"/></pattern>';

export function safetyCap(size: number) {
  const hat =
    raised('M19 27Q23 4 50 4T81 27Z', '#8896C9') +
    raised('M44 22L43 7Q43 2 50 2T57 7L56 22Z', '#BFC9EA') +
    stroke('M15 28Q49 22 85 28', '#6676A8', 7) +
    stroke('M16 26Q49 21 84 26', '#B0BEE3', 2.4);
  const band =
    '<g clip-path="url(#mask)">' +
    path('M3 64Q49 86 97 64V100H3Z', size > 32 ? 'url(#stripes)' : '#acb7d3') +
    stroke('M4 64Q50 87 96 64', '#8896BE', 1.6) +
    '</g>';

  return band + hat;
}
