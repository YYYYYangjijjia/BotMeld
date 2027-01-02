import { semanticColors, syntaxColors, type Pack } from './visual-format.ts';

// Returned as ordinary editable data. The templates do not reserve IDs.
const ears = [
  { path: 'M18 37C-2 10 32 1 39 24Z', fill: 'coat', mirror: true },
  { path: 'M20 30C10 15 29 12 32 24Z', fill: 'cream', mirror: true },
];
export const bear: Pack = {
  format: 1,
  id: 'pack-honey',
  version: 1,
  type: 'shape',
  label: '蜜糖熊',
  shape: {
    name: '蜜糖',
    color: '#D99B65',
    item: 'specs',
    body: 'M11 54C11 8 89 8 89 54C89 99 11 99 11 54Z',
    back: ears,
    front: [],
    workerBack: ears,
    workerFront: [],
    mounts: { specs: [0, 0, 1] },
  },
};
export const dusk: Pack = {
  format: 1,
  id: 'pack-dusk',
  version: 1,
  type: 'theme',
  label: '暮粉',
  light: {
    accent: '#8C3C60',
    soft: '#F7E7EF',
    paper: '#FFF9FB',
    ground: '#F3EBEF',
    user: '#F6DEEA',
    code: '#6C3151',
    glow: '#E7B4CE',
    syntax: { string: '#087960', keyword: '#7B3D85' },
  },
  dark: {
    accent: '#EBA4BF',
    soft: '#422D36',
    paper: '#201D21',
    ground: '#161517',
    user: '#38242F',
    code: '#FFC7DA',
    glow: '#753F59',
    syntax: { string: '#93ECD2', keyword: '#F6B6DB' },
  },
};
export const visualSpec = {
  format: 1,
  templates: [bear, dusk],
  id: 'pack-[a-z][a-z0-9-]{0,26}',
  label: '1–24 letters, digits, space, ·, _ or -',
  version: 'Start at 1. For updates read the existing version and add 1. Use different IDs for alternatives.',
  limits: { catalogBytes: 393216, packs: 128, packBytes: 32768, layersPerGroup: 24, pathLength: 2048 },
  layer: {
    path: 'Absolute M L Q C T S Z, start M, 0–100 viewBox, -20…120, 3 decimal places. Close outlines with Z.',
    fill: '#RRGGBB or none cream coat coatGloss edge ink trim trimLight trimDark trimGloss mouth',
    optional:
      'stroke as fill, width 0–8, opacity/follow 0–1, mirror or blink boolean, when array of idle working asking paused done',
  },
  shape:
    'See template. Optional face and workerBody closed paths. Optional expression layers replace default facial expressions. mounts maps accessory IDs to [dx,dy,scale], offsets ±30, scale 0.5–1.5. Default face, eyes, tools and states are automatic.',
  item: 'layers (required), workerLayers, color (#RRGGBB)',
  motion: 'target = own custom shape ID, motion = {style:float|bob|sway,ms:1200–15000}',
  theme: {
    required: ['accent', 'soft', 'paper', 'ground', 'user'],
    optional: ['code', 'glow', ...semanticColors],
    syntax: syntaxColors,
    instructions:
      'Use #RRGGBB in light and dark. Syntax colors are optional keys in light.syntax and dark.syntax. Read pack-base-inkrose for the built-in pink/black palette. Submit the edited pack as-is to fork a custom copy automatically. Low contrast returns advisory warnings.',
  },
  actions:
    'preview stages only on source device. apply with pack saves and applies in one step. save installs only. New themes are shared. Only the requesting device switches. For a specific device supply device=phone|ios|android|windows to verify the source. list shows sync status, not live selection. For a legacy private theme share with id and version only when requested. read returns draft or installed pack. apply by id reuses it. restore with id and version reverts an edit or enables. undo reverses the last outfit (theme=true reverses device theme).',
};
