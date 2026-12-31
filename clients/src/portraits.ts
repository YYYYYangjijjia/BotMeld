import { visualFor, visualSnapshot } from './visualStore.ts';
import { mix, glossyDefs, linkedTone, layerPaths, artwork, coloredEye, expression, fabric, openMouth, safetyCap, shade, stripes } from './portraitParts.ts';
import { tr, translated } from './locale.ts';
import { companions, type accessories } from '../../server/src/work/companions.ts';
// BotMeld V2/V4 companion artwork from prototype/BotMeld.html, rendered as
// isolated SVG images. Only allow preset artwork, known states and a CSS hex color.
import motion from './pet-motion.css?inline';
import type { Prop, Member } from './api.ts';
export const feelings = translated({ idle: '休息', working: '工作', asking: '待回复', paused: '暂停', done: '完成' });
export const pets = companions.map(p => ({
  kind: p.kind,
  get name(){ return visualFor('shape', p.kind)?.shape.name ?? tr(p.name); },
  get label(){ return visualFor('shape', p.kind)?.label ?? tr(p.label); },
  get color(){ return visualFor('shape', p.kind)?.shape.color ?? p.color; },
  get item(){ return (visualFor('shape', p.kind)?.shape.item ?? p.item) as Accessory; },
}));
export const quickPets = pets.slice(0, 6);
// Shape comes from the creator. Changing a task only changes the prop and expression.
export const workerTools = translated({
  auto: '按分工',
  lens: '放大镜',
  wrench: '扳手',
  brush: '画笔',
  pencil: '铅笔',
  graph: '图表',
  book: '书本',
  none: '空手',
});

type Accessory = NonNullable<Member['pet']['item']>;
type Pet = Member['pet'] & { kind: string; name: string; label: string; color: string; item: Accessory };
export function availablePets(): Pet[] {
  return [...pets, ...visualSnapshot().filter(p => p.type === 'shape').filter(p => !p.target).map(packPet)];
}
function packPet(p: Extract<import('../../server/src/visual-format.ts').Pack, { type: 'shape' }>): Pet {
  return { kind: p.id, name: p.shape.name, label: p.label, color: p.shape.color, item: p.shape.item as Accessory };
}
type Tool = Exclude<Prop, 'auto'>;
export type Mood = keyof typeof feelings;
export function presetFor(kind: string): Pet {
  const builtin = pets.find(p => p.kind === kind);
  if (builtin) return builtin;
  const pack = visualFor('shape',kind);
  return pack ? packPet(pack) : pets[0];
}
// Keep names local. Omit a shape's default accessory for compatibility with older servers.
export function shape({ kind, color, item, itemColor, itemFollow }: Member['pet']): Member['pet'] {
  if (itemColor || itemFollow) {
    return { kind, color, item: item ?? presetFor(kind).item, ...(itemFollow ? {itemFollow:true} : {itemColor}) };
  }
  return item && item !== presetFor(kind).item ? { kind, color, item } : { kind, color };
}
export function samePet(a: Member['pet'], b: Member['pet']) {
  return (
    a.kind === b.kind && a.color.toUpperCase() === b.color.toUpperCase() && shape(a).item === shape(b).item && a.itemColor?.toUpperCase() === b.itemColor?.toUpperCase() && !!a.itemFollow === !!b.itemFollow
  );
}
export function imageFor(pet: Member['pet'], size: number, mood: Mood, prop?: Prop) {
  const preset = presetFor(pet.kind);
  const color = /^#[0-9a-f]{6}$/i.test(pet.color) ? pet.color : preset.color;
  const tool = prop && (Object.hasOwn(workerTools, prop) && prop !== 'auto' ? prop : 'none');
  const item = pet.item && (Object.hasOwn(accessory, pet.item) ||
    visualFor('item',pet.item)) ? pet.item : preset.item;
  // Use the pack's own drawing identity to skip species-specific built-in
  // details. Selection, motion and stored references keep the original ID.
  const kind = visualFor('shape', preset.kind)?.id ?? preset.kind;
  return svgURL(portrait({ ...preset, kind, color, item, itemFollow:item===pet.item && pet.itemFollow, itemColor:item===pet.item?pet.itemColor:undefined }, size, mood, tool), preset.kind);
}
const baseTone: Record<keyof typeof accessories,string> = {
 none:'#C7C5D0',leaf:'#5CA45E',bloom:'#FFF9EE',specs:'#23203D',band:'#35355A',star:'#FFDF77',
 bow:'#EF6890',moon:'#FFD66A',beret:'#CF5363',cherry:'#D93560',feather:'#65E1DD',tophat:'#33314F',browmoon:'#FFD976'
};
export function itemTone(pet:Member['pet']) {
  const preset=presetFor(pet.kind), item=pet.item??preset.item;
  const pack=visualFor('item',item);
  const base=pack?.color ?? pack?.layers.find(l=>l.fill.startsWith('#'))?.fill ?? baseTone[item as keyof typeof accessories] ?? preset.color;
  if(pet.itemFollow && /^#[a-f0-9]{6}$/i.test(pet.color)) return linkedTone(base,preset.color,pet.color);
  return pet.itemColor && /^#[a-f0-9]{6}$/i.test(pet.itemColor) ? pet.itemColor : base;
}
function tintArt(p:Pet,art:string) {
  if (!p.itemColor && !p.itemFollow) return art;
  const t=itemTone(p);
  const tones:Partial<Record<Accessory,string[]>>={
    leaf:[t,mix(t,'#ffffff',.57)],bloom:[t],specs:[t],band:[t,t,mix(t,'#ffffff',.38)],
    star:[t,mix(t,'#ffffff',.7)],bow:[t,mix(t,'#221936',.32),mix(t,'#ffffff',.68),mix(t,'#ffffff',.46)],
    moon:[t,mix(t,'#ffffff',.73),mix(t,'#ffffff',.48)],beret:[mix(t,'#221936',.32),t,mix(t,'#221936',.36),mix(t,'#ffffff',.52)],
    cherry:['#50743C','#76B94E',t,mix(t,'#ffffff',.14),mix(t,'#ffffff',.7)],
    feather:[t,mix(t,'#221936',.4),mix(t,'#ffffff',.9)],tophat:[t,'#E78086',mix(t,'#221936',.25),mix(t,'#ffffff',.43)],
    browmoon:[t,mix(t,'#221936',.25),mix(t,'#ffffff',.55)]
  };
  const keys=[...new Set(art.match(/#[\da-f]{6}/gi))];
  return art.replace(/#[\da-f]{6}/gi,x=>tones[p.item]?.[keys.indexOf(x)]??x);
}
function adornment(p:Pet,worker=false,mood:Mood='idle') {
  const extra=visualFor('item',p.item);
  let art='';
  if(extra){
    const layers=worker?extra.workerLayers??extra.layers:extra.layers;
    const tint=itemTone(p);
    // A flat-color pack can use its primary paint as the customizable channel.
    const source=extra.color??extra.layers.find(l=>l.fill.startsWith('#'))?.fill;
    const adjusted=(p.itemColor||p.itemFollow)&&!extra.color ?
      layers.map(l=>l.fill===source||(!source&&l.fill==='coat')?{...l,fill:'trim'}:l):layers;
    art=layerPaths(adjusted,p.color,presetFor(p.kind).color,mood,tint);
  }else{
    const part=p.item==='browmoon'?browMoon(p.kind,worker):accessory[p.item as keyof typeof accessories]??'';
    art=tintArt(p,part);
  }
  const fit=visualFor('shape',p.kind)?.shape.mounts?.[p.item];
  if(!fit)return art;
  const [x,y,scale]=fit;
  return '<g transform="translate('+x+' '+y+') scale('+scale+')">'+art+'</g>';
}
function svgURL(source: string, kind?: string) {
  const pack = kind && visualFor('motion',kind);
  let style = motion;
  if (pack) {
    const key = { float: 'ghostFloat', bob: 'petIdle', sway: 'orbAskTilt' }[pack.motion.style];
    style += '@media (prefers-reduced-motion:no-preference){.companion.ghost.pet-idle .pet-body,.companion.pet-idle .pet-body{animation:' +
      key + ' ' + pack.motion.ms + 'ms ease-in-out infinite}}';
  }
  const svg = source
    .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
    .replace('<defs>', '<style>' + style + '</style><defs>');
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
const mirror = (part: string) => part + '<g transform="translate(100 0) scale(-1 1)">' + part + '</g>';
const accessory: Record<keyof typeof accessories, string> = {
  none: '',
  specs: mirror(
    `<circle cx="35" cy="55" r="12.8" fill="white" fill-opacity=".16" stroke="#23203d" stroke-width="2.5"/><path d="M47 55H51" stroke="#23203d" stroke-width="2.5"/>`,
  ),
  leaf: '<path d="M50 26Q46 5 67 5Q70 20 50 23Q30 20 33 10Q49 9 50 26" fill="#5CA45E"/><path d="M52 19L63 10" stroke="#c3ee93" stroke-width="2"/>',
  bloom:
    '<g transform="translate(75 29)">' +
    Array.from(
      { length: 5 },
      (_, i) => `<ellipse transform="rotate(${i * 72})" cy="-6" rx="4.5" ry="6" fill="#fff9ee"/>`,
    ).join('') +
    '<circle r="5" fill="#faba4c"/></g>',
  band: mirror(
    `<path d="M12 58Q7 16 50 16" fill="none" stroke="#35355a" stroke-width="5"/><rect x="5" y="42" width="14" height="27" rx="7" fill="#36395d"/><rect x="6" y="46" width="7" height="17" rx="3" fill="#747ca1"/>`,
  ),
  star: '<g transform="translate(75 27) scale(.92) translate(-75 -27)"><path d="M75 12L79 22L90 23L82 31L84 42L75 36L65 42L68 31L60 23L71 22Z" fill="#ffdf77" stroke="#fff8dd" stroke-width="2"/></g>',
  bow: '<g transform="translate(73 28) rotate(20)"><path d="M0 0Q-20 -21 -16 4Q-15 14 0 0Q18 16 17 -3Q16 -16 0 0Z" fill="#ef6890" stroke="#a83c67" stroke-width="1.4"/><path d="M-10 -3L0 0L11 -3" fill="none" stroke="#ffd5df" stroke-width="2"/><circle r="4.7" fill="#ffb9ca"/></g>',
  browmoon: '<path d="M42 21C42 34 58 34 58 21C65 35 51 41 44 35Q38 30 42 21Z" fill="#FFD976" stroke="#D19843" stroke-width=".9"/><path d="M43 29Q45 34 50 34" fill="none" stroke="#FFF3B0" stroke-width="1.5" stroke-linecap="round"/>',
  moon: '<g transform="translate(78 24) scale(.9) translate(-78 -24)"><path d="M81 11A14 14 0 1 0 89 32Q70 33 81 11Z" fill="#ffd66a" stroke="#fff5d4" stroke-width="1.7"/><path d="M88 11L90 18L96 20L90 22L88 28L86 22L80 20L86 18Z" fill="#ffefac"/></g>',
  beret: '<g transform="rotate(-11 50 23)"><path d="M50 14Q48 8 55 6" fill="none" stroke="#83364d" stroke-linecap="round" stroke-width="4"/><path d="M21 24C13 7 75 3 78 21Q81 29 67 28Q43 23 26 31Z" fill="#cf5363"/><path d="M26 29Q46 21 72 27" stroke="#892d48" stroke-width="4" fill="none"/><ellipse cx="38" cy="16" rx="9" ry="2.5" fill="#ffb6ae"/></g>',
  cherry: '<path d="M63 32Q67 21 77 14L82 29" stroke="#50743c" stroke-width="2.7" fill="none"/><path d="M77 14Q63 4 59 16Q68 21 77 14" fill="#76b94e"/><circle cx="63" cy="32" r="7.4" fill="#d93560"/><circle cx="81" cy="30" r="7.5" fill="#f15264"/><path d="M60 30l2 -2M78 28l2 -2" stroke="#ffe3d2" stroke-width="3" stroke-linecap="round"/>',
  feather: '<path d="M66 33Q61 14 89 7L86 18L79 21L84 22Q80 31 66 33Z" fill="#65e1dd" stroke="#307c92" stroke-width="1.4"/><path d="M61 37L82 15" stroke="#f7fff5" stroke-width="2.6" stroke-linecap="round"/>',
  tophat: '<g transform="rotate(9 50 24)"><path d="M34 6H66L63 26H37Z" fill="#33314f"/><path d="M37 18H63V24H37Z" fill="#e78086"/><rect x="27" y="23" width="46" height="6" rx="3" fill="#23233c"/><path d="M40 9L41 15" stroke="#8988b6" stroke-width="3"/></g>',
};

const antlers = mirror('<path d="M34 30Q18 19 21 7M24 20L12 15M29 24L33 12" stroke="#915132" stroke-width="5" stroke-linecap="round" fill="none"/>');
const browMoon = (kind: Pet['kind'], worker = false) => {
  const high = ['puff','ghost','wingcat'].includes(kind);
  const dy = high ? -15 : worker ? -1 : 0;
  return `<g transform="translate(50 ${dy}) scale(${worker ? '.88 .81' : '1'}) translate(-50 0)">${accessory.browmoon}</g>`;
};

function muzzle(kind: Pet['kind']) {
  switch (kind) {
    case 'owl':
    case 'penguin':
      return '<path d="M43 60Q50 55 57 60L50 68Z" fill="#f5ab3b" stroke="#ac6524" stroke-width="1.3"/>';
    case 'koala':
      return '<ellipse cx="50" cy="60" rx="6" ry="8" fill="#29233b"/><ellipse cx="48" cy="57" rx="2" ry="2.7" fill="#837b95"/>';
    case 'mouse':
      return '<ellipse cx="50" cy="60" rx="4" ry="3" fill="#ec8298"/>';
    case 'deer':
    case 'panda':
      return '<path d="M45 59Q50 56 55 59Q50 68 45 59Z" fill="#352237"/>';
    default: return '';
  }
}

const ghostOutline = 'M13 53C13 30 27 15 50 15S87 30 87 53V79C87 89 81 93 73 89Q66 84 59 90Q50 99 41 90Q34 84 27 89C19 93 13 89 13 79Z';
const ghostHands = mirror('<path d="M17 54C9 52 -1 66 5 72C10 78 23 70 23 62Q22 56 17 54Z"/>');
const curl = '<path d="M38 34C39 22 58 22 58 33C58 41 45 42 46 34Q46 31 50 32Q45 28 38 34Z"/>';
function ghostCoat(hue: string, woven = false) {
  const raised = (part: string) => `<g fill="${hue}" stroke="#504675" stroke-width="1.3" stroke-opacity=".19">${part}</g><g fill="url(#pet)">${part}</g>`;
  return raised(`<path d="${ghostOutline}"/>`) +
    (woven ? `<path d="${ghostOutline}" fill="url(#cloth)"/>` : '') +
    '<path d="M20 55C20 41 33 34 50 34S80 41 80 55Q80 74 50 74T20 55Z" fill="#fff6ec"/>' +
    raised(curl + ghostHands);
}

// System marks are never Pet fields, including when using a custom coat color.
export function missingImage(role: 'bot' | 'worker', size: number) {
  if (role === 'worker') {
    return svgURL(workerArt({ ...companions.find(p => p.kind === 'ghost')!, color: '#DBE0EC', item: 'none' }, size, 'idle', 'wrench', '0s', true));
  }
  const hue = '#DFDFF1';
  const mark = '<g fill="none" stroke="#697AB6" stroke-width="6.5" stroke-linecap="round"><path d="M42 7C44 -3 61 0 58 8Q57 11 50 14"/><path d="M50 21v.2"/></g>';
  return svgURL(`<svg class="companion ghost pet-idle" width="${size}" height="${size}" viewBox="0 -5 100 105">
    <defs>${fabric}<radialGradient id="pet" cx=".38" cy=".24" r=".8"><stop stop-color="white"/><stop offset="1" stop-color="#A1A3C4" stop-opacity=".6"/></radialGradient></defs>
    <g class="pet-body"><g transform="translate(6 14) scale(.88)">
      ${ghostCoat(hue,size>32)}<g fill="#342943">${mirror('<circle cx="35" cy="53" r="6.4"/><circle cx="33" cy="51" r="2" fill="white"/><ellipse cx="27" cy="62" rx="5" ry="3" fill="#ffb8b5"/>')}</g>
      <path d="M45 60Q50 66 55 60" stroke="#342943" stroke-width="3.6" stroke-linecap="round" fill="none"/>
    </g>${mark}</g></svg>`);
}

function workerArt(p: Pet, sz: number, pose: Mood, tool: Tool, petDelay: string, missing = false) {
  const tilt = tool === 'lens',
    small = sz < 28,
    ink = '#221d38',
    hue = p.color;
  const gid = 'orb';
  const layers = missing ? undefined : artwork(p.kind, hue, true,pose);
  const orbDefs = `<defs>${layers||visualFor('item',p.item)?glossyDefs(hue,itemTone(p)):''}${layers || missing ? shade : ''}
          <radialGradient id="${gid}g" cx=".34" cy=".24" r=".78">
            <stop offset="0%" stop-color="#ffffff" stop-opacity=".56"/>
            <stop offset="46%" stop-color="${hue}" stop-opacity=".08"/>
            <stop offset="86%" stop-color="#191330" stop-opacity=".18"/>
            <stop offset="100%" stop-color="#191330" stop-opacity=".30"/>
          </radialGradient>
          <linearGradient id="${gid}r" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#ffffff" stop-opacity=".52"/>
            <stop offset="42%" stop-color="#ffffff" stop-opacity="0"/>
            <stop offset="100%" stop-color="#ffffff" stop-opacity=".16"/>
          </linearGradient>
        </defs>`;
  const mirror = (part: string) => part + '<g transform="translate(100,0) scale(-1,1)">' + part + '</g>';
  const earStroke = `stroke="${ink}" stroke-opacity="${small ? '.16' : '.11'}" stroke-width="${small ? '2.2' : '1.6'}"`;
  const parts: Partial<Record<Pet['kind'],string>> = {
    ghost: '',
    mouse: `<circle cx="21" cy="24" r="19" ${earStroke}/><circle cx="21" cy="24" r="13" fill="#ffc2c7"/>`,
    owl: `<path d="M13 42Q12 23 5 9Q30 14 37 31Z" ${earStroke}/>`,
    koala: `<circle cx="17" cy="36" r="16" ${earStroke}/><circle cx="17" cy="36" r="11" fill="#fff0ed"/>`,
    deer: `<path d="M26 45Q7 38 4 25Q23 21 32 34Z" ${earStroke}/>`,
    panda: '<circle cx="21" cy="24" r="15" fill="#29273e"/>',
    penguin: `<ellipse cx="10" cy="63" rx="9" ry="16" ${earStroke}/>`,
    bunny: `<rect x="22" y="1" width="18" height="39" rx="9" transform="rotate(-14 31 35)" ${earStroke}/><path d="M26 10 30 24" stroke="#ffd4db" stroke-width="6.5" stroke-linecap="round"/>`,
    bear: `<circle cx="19" cy="28" r="13.2" ${earStroke}/><circle cx="19" cy="28" r="7.4" fill="#fff5e0" opacity=".82"/>`,
    fox: `<path d="M13 47Q1 4 13 7Q31 12 43 30Z" ${earStroke}/><path d="M18 31 14 14 31 25Z" fill="#fff4e2" opacity=".9"/>`,
    cat: `<path d="M12 45Q7 8 17 11Q31 15 40 31Z" ${earStroke}/><path d="M18 33 16 18 31 28Z" fill="#ffd8bd" opacity=".9"/>`,
    pup: `<path d="M24 27Q6 22 4 56Q4 74 22 54Z" fill="${hue}" ${earStroke}/><path d="M22 30Q10 27 8 52Q9 65 20 51Z" fill="#2c3e73" opacity=".26"/>`,
    bot: `<rect x="3" y="40" rx="6" width="13" height="24" fill="${hue}" ${earStroke}/><rect x="5" y="43" rx="4" width="9" height="18" fill="#2b2654" opacity=".28"/>`,
  };
  const ear = layers?.back ?? mirror(parts[p.kind] ?? '') + (p.kind === 'deer' ? antlers : '');
  // Plump, bouncy World-of-Goo style living sphere (slightly squashed base, generous dome, no body)
  const body = missing ? 'M7 57C7 32 26 17 50 17S93 32 93 57Q93 84 75 88Q69 91 62 87Q58 86 55 89Q50 93 44 89Q40 86 36 87Q31 91 24 88Q7 83 7 57Z'
    : layers?.workerBody ?? (p.kind === 'ghost' ? 'M8 56C8 31 27 16 50 16S92 31 92 56Q92 92 77 89Q66 83 57 90Q50 96 42 90Q36 84 22 89Q8 90 8 56Z' : 'M9 57C8 33 25 18 50 18C75 18 92 33 91 57C90 82 72 91 50 91C28 91 10 82 9 57Z');
  // Leave the eyes clear at sidebar size and reserve the bottom right for the task tool.
  const customItem = visualFor('item',p.item);
  const decoration =
    customItem || p.item === 'browmoon' ? adornment(p,true,pose) :
    p.item === 'specs'
      ? ''
      : p.item === 'band' && p.kind === 'bot'
        ? '<path d="M50 19 55 7" stroke="#5f5588" stroke-width="3.6" stroke-linecap="round"/><circle cx="56" cy="6.5" r="5.2" fill="#8b7ef0" stroke="#ffffff" stroke-opacity=".65" stroke-width="1.3"/>'
        : p.item === 'band'
          ? '<path d="M14 42Q19 15 50 15Q81 15 86 42" stroke="#3e4b7a" stroke-opacity=".7" fill="none" stroke-width="4.2" stroke-linecap="round"/>'
          : `<g transform="translate(0 -4)">${adornment(p)}</g>`;
  const ornament = !customItem && p.item==='band' ? tintArt(p,decoration) : decoration;
  const spectacles =
    !customItem && p.item === 'specs'
      ? `<g fill="none" stroke="${p.itemColor||p.itemFollow?itemTone(p):'#383253'}" stroke-width="2.6">${mirror('<circle cx="33" cy="48" r="17"/>')}</g>`
      : '';
  // Lively eye gaze offsets per pose & species
  const xo =
    pose === 'working'
      ? 4.2
      : pose === 'asking'
        ? -1.5
        : tilt
          ? -3.2
          : p.kind === 'fox'
            ? 3
            : p.kind === 'bunny'
              ? -3
              : p.kind === 'pup'
                ? -2
                : p.kind === 'bot'
                  ? 2.5
                  : 1.5;
  const yo = pose === 'working' ? 3.2 : pose === 'asking' ? -4.5 : tilt ? -1.5 : -1.2;
  const eye = (x: number, y: number, r: number, sgn: number) => {
    if (pose === 'paused')
      return `<path d="M${x - 8.5} ${y + 1} q8.5 8 17 0" stroke="${ink}" stroke-width="4.4" stroke-linecap="round" fill="none"/>`;
    if (pose === 'done')
      return `<path d="M${x - 8.5} ${y + 2} q8.5 -11.5 17 0" stroke="${ink}" stroke-width="4.4" stroke-linecap="round" fill="none"/>`;
    const pr = small ? 8.8 : 8.1;
    const px = x + xo + sgn,
      py = y + yo;
    const pupil = p.kind === 'mooncat'
      ? `<circle cx="${px}" cy="${py}" r="${pr + 1.8}" fill="#e2759d"/><circle cx="${px}" cy="${py}" r="${pr - .8}" fill="#362039"/>`
      : `<circle cx="${px}" cy="${py}" r="${pr}" fill="${ink}"/>`;
    const brow =
      pose === 'asking'
        ? `<path d="M${x - 7} ${y - r - 2} q7 -4 14 -1" stroke="${ink}" stroke-opacity=".45" stroke-width="2.6" stroke-linecap="round" fill="none"/>`
        : '';
    const subGlint = small
      ? ''
      : `<circle cx="${px + 2.8}" cy="${py + 2.6}" r="1.35" fill="#ffffff" opacity=".72"/>`;
    return `${brow}<circle cx="${x}" cy="${y + 1.8}" r="${r + 0.6}" fill="#1f1530" opacity=".14"/>
            <circle cx="${x}" cy="${y}" r="${r}" fill="#fffefb"/>
            <g class="orb-pupils">
              ${pupil}
              <circle cx="${px - 2.6}" cy="${py - 2.8}" r="${small ? 3.0 : 2.8}" fill="#ffffff"/>
              ${subGlint}
            </g>`;
  };
  // Asymmetric big goo-ball eyes placed slightly higher so lower-right tools never cover them
  const look = tilt
    ? eye(34, 47, 15.8, 1) + eye(66, 48, 17.4, -1)
    : eye(33, 49, 17.4, 1) + eye(66, 47, 15.6, -1);
  const halo =
    'paint-order="stroke" stroke="#ffffff" stroke-opacity=".92" stroke-linejoin="round" stroke-linecap="round"';
  const props = {
    lens: `<g ${halo} stroke-width="${small ? 6.5 : 4.5}"><path d="M77 77 95 95" stroke="#47415d" stroke-width="9.5" stroke-linecap="round"/><path d="M81 81 94 94" stroke="#e89f44" stroke-width="5.6" stroke-linecap="round"/><circle cx="71" cy="70" r="13" fill="#cbf0ff" fill-opacity=".94" stroke="#2d4f7c" stroke-width="5"/></g><path d="M64 68Q65 62 71 62" fill="none" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round"/>`,
    wrench: `<g ${halo} stroke-width="${small ? 5.5 : 3.8}"><path d="M64 88 77 73Q73 60 88 57L85 67 91 71 99 63Q102 78 86 81L74 95Q64 100 64 88Z" fill="#9fb2cf" stroke="#314568" stroke-width="3.6" stroke-linejoin="round"/></g><path d="M70 88 81 76" stroke="#eef6ff" stroke-width="3" stroke-linecap="round"/>`,
    brush: `<g ${halo} stroke-width="${small ? 5 : 3.6}"><path d="M76 77Q99 48 101 55Q102 59 83 82Z" fill="#b96d3b" stroke="#6f3b1e" stroke-width="2.6"/><path d="M74 77Q82 78 83 83Q82 95 61 93Q67 89 68 83Q69 79 74 77" fill="#7c56c8" stroke="#4c3185" stroke-width="2.6"/></g><path d="M77 74 85 80" stroke="#e2e6f5" stroke-width="5" stroke-linecap="round"/><path d="M62 93Q74 94 78 89L72 87Z" fill="#f08ec7"/>`,
    pencil: `<g transform="rotate(38 82 78)" ${halo} stroke-width="${small ? 5 : 3.6}"><rect x="76" y="54" width="12" height="36" rx="2.5" fill="#ffd154" stroke="#8a4e26" stroke-width="2.6"/><rect x="76" y="54" width="12" height="8.5" rx="2.2" fill="#f0757e"/><rect x="75.5" y="61.5" width="13" height="4.2" fill="#f0f2fa"/><path d="M76 90 82 101 88 90Z" fill="#ffe0b5" stroke="#8a4e26" stroke-width="2.2"/><path d="M78.5 96 82 102 85.5 96Z" fill="#2c2b42"/></g>`,
    graph: `<g transform="rotate(-7 80 79)" ${halo} stroke-width="${small ? 5 : 3.5}"><rect x="63" y="63" width="35" height="30" rx="6.5" fill="#ffffff" stroke="#355e8a" stroke-width="3.2"/></g><g transform="rotate(-7 80 79)"><rect x="68" y="77" width="5.8" height="11" rx="1.6" fill="#eb8f54"/><rect x="77.5" y="72.5" width="5.8" height="15.5" rx="1.6" fill="#52aa82"/><rect x="87" y="68" width="5.8" height="20" rx="1.6" fill="#538cf0"/></g>`,
    book: `<g transform="rotate(7 80 78)" ${halo} stroke-width="${small ? 5 : 3.6}"><path d="M80 68Q70 62 60 65V90Q70 87 80 94Q90 87 100 90V65Q90 62 80 68Z" fill="#fffaf0" stroke="#7d4c31" stroke-width="3.4" stroke-linejoin="round"/></g><g transform="rotate(7 80 78)"><path d="M80 68V93" stroke="#b58d67" stroke-width="2.4"/><path d="M85 66v10l3-2.4 3 2.4V65" fill="#e6735c"/>${small ? '' : '<path d="M65 73 74 75M65 79 74 81M86 79 95 77" stroke="#b58d67" stroke-width="1.9" stroke-linecap="round"/>'}</g>`,
  };
  const toolPos =
    tool === 'lens'
      ? pose === 'working'
        ? 'translate(2 -4) scale(.98)'
        : pose === 'done'
          ? 'translate(8 7) scale(.88)'
          : 'translate(6 6) scale(.90)'
      : small
        ? 'translate(-4 -4) scale(1.04)'
        : 'translate(0 0) scale(.96)';
  const toolArt = tool !== 'none' ? `<g transform="${toolPos}">${props[tool]}</g>` : '';
  const orient =
    pose === 'asking'
      ? 'rotate(-8 50 53)'
      : tilt && pose === 'working'
        ? 'rotate(5 50 53)'
        : pose === 'working'
          ? 'rotate(4 50 53)'
          : '';
  const cheeks = small
    ? ''
    : mirror('<ellipse cx="22" cy="66" rx="6.2" ry="3.0" fill="#ff9f92" opacity=".78"/>');
  const showChevrons = pose === 'asking' && sz >= 72;
  const extraMood = showChevrons
    ? `<g class="pet-crown-fan" style="--fan-delay:${petDelay}" transform="translate(50 6)">${crownFanPaths()}</g>`
    : pose === 'done' && !small
      ? '<path d="M86 24l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fbbf24" opacity=".9"/>'
      : pose === 'paused' && !small
        ? '<text x="79" y="29" fill="#64748b" font-size="13" font-weight="700" font-family="system-ui" opacity=".72">z</text>'
        : '';
  return `<svg class="companion worker-orb pet-${pose}" data-tool="${tool}" style="--pet-delay:${petDelay};--pet-hue:${hue}"
          role="img" aria-label="Worker · ${workerTools[tool]} · ${feelings[pose]}" width="${sz}" height="${sz}"
          viewBox="${small ? '0 0 100 100' : showChevrons ? '-4 -24 108 126' : '-4 -4 108 108'}">
          ${orbDefs}${missing ? `<defs>${stripes}<clipPath id="mask"><path d="${body}"/></clipPath></defs>` : ''}<ellipse cx="50" cy="94" rx="31" ry="4" fill="#232c48" opacity=".13"/>
          <g class="pet-body" fill="${hue}"><g transform="${orient}">
            ${ear}<g transform="${layers?.narrow ? 'translate(6 0) scale(.88 1)' : ''}"><path d="${body}"/><path d="${body}" fill="url(#${gid}g)" stroke="${ink}" stroke-opacity="${small ? '.16' : '.10'}" stroke-width="${small ? '2.2' : '1.6'}"/>
            <path d="${body}" fill="url(#${gid}r)" opacity=".62"/>
            <ellipse cx="36" cy="26" rx="11" ry="3.4" transform="rotate(-17 36 26)" fill="#ffffff" fill-opacity=".50"/></g>
            ${missing ? safetyCap(sz) : layers?.front ?? ''}${ornament}${cheeks}<g class="pet-eyes">${look}</g>${spectacles}
            <g transform="translate(13 21) scale(.74)">${muzzle(p.kind)}</g></g>
            ${extraMood}
            <g class="orb-tool">${toolArt}</g>
          </g></svg>`;
}
function portrait(p: Pet, size: number, mood: Mood, worker?: Tool) {
  const ink = '#23203d',
    light = '#fff9ef',
    id = 'pet',
    rimId = 'rim',
    hue = p.color;
  const tiny = size < 30,
    showChevrons = mood === 'asking' && size >= 72,
    rest = mood === 'paused',
    happy = mood === 'done',
    ask = mood === 'asking',
    work = mood === 'working';
  const hash = [...(p.name + hue)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 997, 7);
  const petDelay = ((hash % 24) * -0.18).toFixed(2) + 's';
  if (worker) return workerArt(p, size, mood, worker, petDelay);
  const layers = artwork(p.kind, hue, false,mood);
  const defs = `<defs>${layers||visualFor('item',p.item)?glossyDefs(hue,itemTone(p)):''}${layers ? shade : ''}<radialGradient id="${id}" cx=".34" cy=".2" r=".86"><stop stop-color="white" stop-opacity=".58"/><stop offset=".52" stop-color="${hue}"/><stop offset="1" stop-color="#22112c" stop-opacity=".3"/></radialGradient><linearGradient id="${rimId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="white" stop-opacity=".48"/><stop offset="45%" stop-color="white" stop-opacity="0"/><stop offset="100%" stop-color="#1e1b4b" stop-opacity=".14"/></linearGradient></defs>`;
  const ears: Partial<Record<Pet['kind'],string>> = {
    ghost: '',
    mouse: 'M39 26A18.5 18.5 0 1 0 19 43Z',
    owl: 'M15 47Q16 27 7 10Q34 16 42 32Z',
    koala: 'M32 40Q27 11 8 23Q-2 29 4 42L2 47L10 46Q13 56 27 50Z',
    deer: 'M29 44Q6 44 3 24Q22 21 33 35Z',
    panda: 'M40 29A15.5 15.5 0 1 0 18 42Z',
    penguin: 'M24 42Q0 53 5 78Q18 76 25 59Z',
    cat: 'M18 49 Q12 7 21 12 Q34 15 45 31Z',
    bunny: 'M29 50 C-1 59 11 0 22 3 Q36 4 38 36Z',
    bear: 'M17 45 A15 15 0 1 1 39 30Z',
    fox: 'M19 54 Q2 4 14 8 Q39 14 44 34Z',
    pup: 'M27 26 C9 16 0 57 7 68 Q16 78 29 48 Z',
    bot: 'M20 41 Q5 38 5 53 L5 64 Q6 74 20 71Z',
  };
  const ear =
    `<path d="${ears[p.kind]}" fill="url(#${id})" stroke="${ink}" stroke-opacity=".14" stroke-width="1.3"/>` +
    (['pup','bot','owl','penguin','panda'].includes(p.kind)
      ? ''
      : `<path transform="translate(11 11) scale(.58)" d="${ears[p.kind]}" fill="#ffcdc1"/>`);
  const eyes = rest ? 'M28 55 Q35 61 42 55' : happy ? 'M28 56 Q35 46 42 56' : '';
  const eye = !eyes && layers?.iris ? coloredEye(layers.iris, p.kind === 'mooncat' || p.kind === 'puff', ask) : eyes
    ? `<path d="${eyes}" stroke="${ink}" stroke-width="4" fill="none" stroke-linecap="round"/>`
    : `<ellipse cx="35" cy="54" rx="${tiny ? 6 : 4.8}" ry="${ask ? 7.8 : 6.5}" fill="${ink}"/><circle cx="36.6" cy="51.4" r="1.7" fill="white"/>`;
  const prop = work
    ? '<path d="M25 75H75L70 94H30Z" fill="#2e3a59"/><path d="M23 94H77" stroke="#7d90b0" stroke-width="4" stroke-linecap="round"/><circle class="pet-work-dot" cx="50" cy="84.5" r="3.2" fill="#93c5fd"/>'
    : ask
      ? showChevrons
        ? `<g class="pet-crown-fan" style="--fan-delay:${petDelay}" transform="translate(50 6)">${crownFanPaths('#fff7ed', 1.2)}</g>`
        : ''
      : rest
        ? '<g class="pet-zzz"><path d="M80 11h11l-11 11h11M68 1h7l-7 7h7" stroke="#7c91ba" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>'
        : happy
          ? '<g class="pet-sparkle"><path fill="#efa829" d="M85 0L88 10L98 13L88 16L85 26L82 16L72 13L82 10ZM12 1L14 7L20 9L14 11L12 17L10 11L4 9L10 7Z"/></g>'
          : '';
  return `<svg class="companion pet-${mood}${p.kind === 'ghost' ? ' ghost' : ''}" style="--pet-delay:${petDelay};--pet-hue:${hue}" aria-label="${p.name} · ${feelings[mood]}" role="img" width="${size}" height="${size}" viewBox="${tiny ? (layers ? '0 0 100 100' : '3 6 94 92') : showChevrons ? '-4 -24 108 126' : '-2 -2 104 104'}">
        ${defs}
        <ellipse cx="50" cy="94" rx="33" ry="4" fill="#273455" opacity=".14"/>
        <g class="pet-body" fill="${hue}">${layers ? `${layers.back}<path d="${layers.body}" fill="${layers.coat}"/><path d="${layers.body}" fill="url(#${'details' in layers && layers.details ? 'coatGloss':'pet'})" stroke="#34243a" stroke-opacity=".15" stroke-width="1.4"/><path d="${layers.face}" fill="${layers.faceColor}"/>${layers.paws}` : p.kind === 'ghost' ? ghostCoat(hue) : `${p.kind === 'deer' ? antlers : ''}${mirror(`<path d="${ears[p.kind]}" fill="${p.kind === 'panda' ? ink : hue}"/>` + ear)}
        <rect x="12" y="21" width="76" height="69" rx="${p.kind === 'bot' ? 22 : 33}"/><rect x="12" y="21" width="76" height="69" rx="${p.kind === 'bot' ? 22 : 33}" fill="url(#${id})"/><rect x="13" y="22" width="74" height="67" rx="${p.kind === 'bot' ? 21 : 32}" fill="none" stroke="url(#${rimId})" stroke-width="2"/>
        <path d="M20 57 C20 36 40 34 50 42 C60 34 80 36 80 57 Q80 77 50 77 Q20 77 20 57" fill="${light}"/>`}
        ${layers && 'details' in layers && layers.details !== undefined ? layers.details : `<g transform="translate(0 ${layers?.y ?? 0})">${mirror('<ellipse cx="26" cy="63" rx="5.5" ry="3.2" fill="#ffa79a" opacity=".74"/>')}
        ${p.kind === 'panda' ? mirror('<ellipse cx="34" cy="54" rx="11" ry="13" transform="rotate(32 34 54)" fill="#514b64"/><ellipse cx="35" cy="54" rx="7" ry="8" fill="white"/>') : ''}
        ${p.kind === 'owl' ? mirror('<circle cx="35" cy="53" r="14" fill="white" stroke="#b97b48" stroke-width="2"/>') : ''}
        ${p.kind === 'deer' ? mirror('<path d="M28 35l3 -3M39 31l1 -2" stroke="#fff3da" stroke-width="4" stroke-linecap="round"/>') : ''}
        <g class="pet-eyes">${mirror(eye)}</g>
        ${layers || p.kind === 'ghost' ? expression(p.kind,mood) : muzzle(p.kind) || (ask ? openMouth : `<path d="M44 62Q47 67 50 62Q53 67 56 62" fill="none" stroke="${ink}" stroke-linecap="round" stroke-width="2.3"/>`)}
        ${['cat','fox','mouse'].includes(p.kind) ? mirror('<path d="M21 60L10 58M21 64L11 67" stroke="#583f42" stroke-width="1.6" stroke-linecap="round"/>') : ''}
        </g>`}${layers ? layers.front : p.kind === 'ghost' ? '' : mirror('<ellipse cx="33" cy="85" rx="11" ry="8" stroke="#222139" stroke-opacity=".13"/><ellipse cx="33" cy="82" rx="6" ry="3" fill="white" opacity=".32"/>')}
        ${adornment(p,false,mood)}</g><g class="pet-prop">${prop}</g></svg>`;
}
function crownFanPaths(stroke = '#fff7ed', sw = 1.1) {
  return (
    `<g class="fan-w" style="--dx:-2px;--dy:-2.4px;--d:0.08s"><path d="M-11 -6 L-24 -21 Q-19 -25 -14 -22 L-8 -7 Z" fill="#f59e0b" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/></g>` +
    `<g class="fan-w" style="--dx:0px;--dy:-3.4px;--d:0s"><path d="M-2.2 -8 L-6.2 -28 Q0 -30.5 6.2 -28 L2.2 -8 Z" fill="#ea580c" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/></g>` +
    `<g class="fan-w" style="--dx:2px;--dy:-2.4px;--d:0.08s"><path d="M11 -6 L24 -21 Q19 -25 14 -22 L8 -7 Z" fill="#f59e0b" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/></g>`
  );
}
