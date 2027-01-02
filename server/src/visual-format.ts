// Format 1 is data only. Never accept raw SVG, CSS, URLs or executable templates.
export const themes = [
  ['mist', '雾蓝'],
  ['warm', '暖陶'],
  ['astral', '星砚雅青'],
  ['graphite', '墨韵白'],
  ['rose', '绯樱砚'],
  ['wisteria', '紫藤雾'],
  ['yuzu', '暮紫青柠', '撞色'],
  ['jade', '石绿鎏金', '撞色'],
  ['berry', '莓粉青柠', '撞色'],
  ['inkrose', '烟粉墨银', '撞色'],
] as const;
// One complete set of overrides, motions and extensions still shares the byte budget.
const maxFiles = 128;
export type PackId = `pack-${string}`;
const poses = ['idle', 'working', 'asking', 'paused', 'done'] as const;
export type Layer = {
  path: string;
  fill: string;
  stroke?: string;
  width?: number;
  opacity?: number;
  mirror?: boolean;
  blink?: boolean;
  when?: (typeof poses)[number][];
  follow?: number;
};
export type Motion = { style: 'float' | 'bob' | 'sway'; ms: number };
export type Shape = {
  name: string;
  color: string;
  item: string;
  body: string;
  workerBody?: string;
  face?: string;
  expression?: Layer[];
  mounts?: Record<string, [number, number, number]>;
  back: Layer[];
  front: Layer[];
  workerBack: Layer[];
  workerFront: Layer[];
};
export const semanticColors = [
  'sidebar',
  'panel',
  'chat',
  'bot',
  'userText',
  'text',
  'secondary',
  'link',
  'border',
  'focus',
  'selection',
  'selectionText',
  'hover',
  'markdown',
  'quote',
  'addition',
  'deletion',
  'gradientStart',
  'gradientEnd',
] as const;
export const syntaxColors = [
  'foreground',
  'background',
  'keyword',
  'string',
  'number',
  'function',
  'type',
  'variable',
  'constant',
  'comment',
  'operator',
  'punctuation',
  'property',
] as const;
export type Syntax = Partial<Record<(typeof syntaxColors)[number], string>>;
export type PaletteId = (typeof themes)[number][0];
export type Colors = Partial<Record<(typeof semanticColors)[number], string>> & {
  syntax?: Syntax;
  accent: string;
  soft: string;
  paper: string;
  ground: string;
  user: string;
  code?: string;
  glow?: string;
};
export type Pack = {
  format: 1;
  id: PackId;
  version: number;
  label: string;
} & (
  | { type: 'shape'; target?: string; shape: Shape }
  | { type: 'item'; target?: string; color?: string; layers: Layer[]; workerLayers?: Layer[] }
  | { type: 'theme'; base?: PaletteId; target?: string; light: Colors; dark: Colors }
  | { type: 'motion'; target: string; motion: Motion }
);
export type FileRef = {
  id: PackId;
  version: number;
  hash: string;
  bytes: number;
};
export type CatalogNotice = { format: 1; revision: string; received: boolean };
export type WorkshopNotice = {
  selection?: { key: string; theme: string };
  preview?: { key: string; sessionId: string };
  catalog?: CatalogNotice;
  extended?: CatalogNotice;
};
export type Notice = CatalogNotice & { workshop?: WorkshopNotice };
export type Manifest = Notice & { files: FileRef[] };
export const byteLimit = 384 * 1024;
export const size = (text: string) => new TextEncoder().encode(text).byteLength;
// Field names and hints are static. Never echo untrusted SVG path text in an error.
export class VisualIssue extends Error {
  readonly code: string;
  constructor(code: string) {
    super('invalid_visual_pack: ' + code);
    this.code = code;
  }
}
export function requireValid(ok: unknown, field?: string): asserts ok {
  if (!ok) {
    if (field) throw new VisualIssue(field);
    throw Error('invalid_visual_pack');
  }
}
function checkField(field: string, check: () => void) {
  try {
    check();
  } catch (e) {
    if (e instanceof Error && e.message === 'invalid_visual_pack') throw new VisualIssue(field);
    throw e;
  }
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  requireValid(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
  );
}
const label = (s: unknown) => typeof s === 'string' && /^[\p{L}\p{N} ·_-]{1,24}$/u.test(s) && !!s.trim();
export const isPackId = (s: unknown): s is PackId =>
  typeof s === 'string' && /^pack-[a-z][a-z0-9-]{0,26}$/.test(s);
const color = (s: unknown) => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s);
const version = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const hash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
function path(value: unknown, open = false) {
  requireValid(
    typeof value === 'string' &&
      value.length <= 2048 &&
      /^M[\d., MLQCTSZ-]+$/.test(value) &&
      (open || value.endsWith('Z')),
  );
  // Absolute coordinates only. Bound command count, coordinate range and arity.
  const ops = value.match(/[A-Z][^A-Z]*/g)!;
  requireValid(ops.length <= 96);
  const arity: Record<string, number> = {
    M: 2,
    L: 2,
    Q: 4,
    C: 6,
    T: 2,
    S: 4,
    Z: 0,
  };
  for (const op of ops) {
    const numbers = op.slice(1).trim().split(/[ ,]+/).filter(Boolean);
    requireValid(
      numbers.length === arity[op[0]!] &&
        numbers.every((v) => /^-?\d{1,3}(?:\.\d{1,3})?$/.test(v) && Number(v) >= -20 && Number(v) <= 120),
    );
  }
}
const within = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max;
const paint = (v: unknown) =>
  color(v) ||
  (typeof v === 'string' &&
    [
      'none',
      'cream',
      'coat',
      'coatGloss',
      'edge',
      'ink',
      'trim',
      'trimLight',
      'trimDark',
      'trimGloss',
      'mouth',
    ].includes(v));
function layers(value: unknown) {
  requireValid(Array.isArray(value) && value.length <= 24);
  for (const l of value) {
    fields(l, ['path', 'fill', 'stroke', 'width', 'opacity', 'mirror', 'blink', 'when', 'follow']);
    checkField('invalid_visual_layer_path', () => path(l.path, true));
    requireValid(paint(l.fill) && (l.stroke === undefined || paint(l.stroke)), 'invalid_visual_layer_fill');
    if (l.width !== undefined) requireValid(within(l.width, 0, 8));
    if (l.opacity !== undefined) requireValid(within(l.opacity, 0, 1));
    if (l.follow !== undefined) requireValid(within(l.follow, 0, 1));
    for (const flag of [l.mirror, l.blink]) requireValid(flag === undefined || typeof flag === 'boolean');
    if (l.when !== undefined)
      requireValid(
        Array.isArray(l.when) && l.when.length <= poses.length && l.when.every((p) => poses.includes(p)),
      );
  }
}
export function luminance(hex: string) {
  const channels = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function readableInk(background: string) {
  return luminance(background) > 0.179 ? '#000000' : '#FFFFFF';
}
// Readability is advice, not a publication gate. Never change chosen swatches.
export function themeWarnings(pack: Pack) {
  const warnings: { field: string; background: string; suggestion: string }[] = [];
  if (pack.type === 'theme')
    for (const mode of ['light', 'dark'] as const) {
      const c = pack[mode];
      const check = (field: string, ink: string | undefined, background: string, min = 4.5) => {
        if (ink && contrast(ink, background) < min)
          warnings.push({ field: mode + '.' + field, background, suggestion: readableInk(background) });
      };
      check('accent', c.accent, c.paper, 3);
      check('text', c.text, c.paper);
      check('text', c.text, c.bot ?? c.paper);
      check('userText', c.userText ?? c.text, c.user);
      check('code', c.code, c.soft);
      for (const key of syntaxColors)
        if (key !== 'background') check('syntax.' + key, c.syntax?.[key], c.syntax?.background ?? c.soft);
    }
  return warnings;
}
export function validatePack(p: unknown): asserts p is Pack {
  const common = ['id', 'version', 'format', 'type', 'label', 'target'];
  fields(p, [...common, 'base', 'shape', 'light', 'dark', 'motion', 'layers', 'workerLayers', 'color']);
  switch (p.type) {
    case 'theme':
      fields(p, [...common, 'base', 'light', 'dark']);
      requireValid(p.base === undefined || themes.some(([k]) => k === p.base), 'invalid_visual_base');
      for (const c of [p.light, p.dark]) {
        const keys = ['accent', 'soft', 'ground', 'paper', 'user'];
        fields(c, [...keys, 'code', 'glow', 'syntax', ...semanticColors]);
        requireValid(c.glow === undefined || color(c.glow), 'invalid_visual_glow');
        requireValid(c.code === undefined || color(c.code), 'invalid_visual_code');
        if (c.syntax !== undefined) {
          checkField('invalid_visual_syntax', () => {
            const syntax = c.syntax;
            fields(syntax, [...syntaxColors]);
            requireValid(Object.values(syntax).every(color));
          });
        }
        for (const key of semanticColors)
          requireValid(c[key] === undefined || color(c[key]), 'invalid_visual_' + key);
        for (const key of keys) requireValid(color(c[key]), 'invalid_visual_' + key);
      }
      break;
    case 'item':
      fields(p, [...common, 'layers', 'workerLayers', 'color']);
      if (p.color !== undefined) requireValid(color(p.color));
      if (p.workerLayers !== undefined) layers(p.workerLayers);
      layers(p.layers);
      requireValid(Array.isArray(p.layers) && p.layers.length);
      break;
    case 'motion': {
      fields(p, [...common, 'motion']);
      const m = p.motion;
      fields(m, ['style', 'ms']);
      requireValid(
        typeof p.target === 'string' &&
          typeof m.style === 'string' &&
          ['float', 'bob', 'sway'].includes(m.style) &&
          typeof m.ms === 'number' &&
          Number.isInteger(m.ms) &&
          m.ms >= 1200 &&
          m.ms <= 15000,
        'invalid_visual_motion',
      );
      break;
    }
    case 'shape': {
      fields(p, [...common, 'shape']);
      const s = p.shape;
      fields(s, [
        'name',
        'color',
        'item',
        'body',
        'workerBody',
        'face',
        'mounts',
        'expression',
        'back',
        'front',
        'workerBack',
        'workerFront',
      ]);
      requireValid(label(s.name) && color(s.color) && typeof s.item === 'string', 'invalid_visual_shape');
      if (s.expression !== undefined) layers(s.expression);
      if (s.mounts !== undefined) {
        requireValid(s.mounts && typeof s.mounts === 'object' && !Array.isArray(s.mounts));
        for (const v of Object.values(s.mounts)) {
          requireValid(
            Array.isArray(v) &&
              v.length === 3 &&
              within(v[0], -30, 30) &&
              within(v[1], -30, 30) &&
              within(v[2], 0.5, 1.5),
            'invalid_visual_mounts',
          );
        }
      }
      checkField('invalid_visual_shape_body', () => path(s.body));
      if (s.workerBody !== undefined) checkField('invalid_visual_shape_body', () => path(s.workerBody));
      if (s.face !== undefined) checkField('invalid_visual_shape_body', () => path(s.face));
      for (const v of [s.back, s.front, s.workerBack, s.workerFront]) layers(v);
      break;
    }
    default:
      throw Error('invalid_visual_pack');
  }
  requireValid(isPackId(p.id), 'invalid_visual_id');
  requireValid(p.format === 1 && version(p.version), 'invalid_visual_version');
  requireValid(label(p.label), 'invalid_visual_label');
}
export function validateCatalog(
  input: unknown,
  shapes: readonly string[],
  items: readonly string[],
): asserts input is Pack[] {
  requireValid(Array.isArray(input) && input.length <= maxFiles && size(JSON.stringify(input)) <= byteLimit);
  const ids = new Set<string>(),
    kinds = new Set(shapes),
    extras = new Set(items),
    targets = new Set<string>();
  for (const p of input) {
    validatePack(p);
    requireValid(!ids.has(p.id) && size(JSON.stringify(p)) <= 32768);
    ids.add(p.id);
    if (p.target !== undefined) {
      const key = p.type + ':' + p.target;
      requireValid(typeof p.target === 'string' && !targets.has(key));
      targets.add(key);
      if (p.type === 'shape') requireValid(shapes.includes(p.target));
      if (p.type === 'item') requireValid(p.target !== 'none' && items.includes(p.target));
      if (p.type === 'theme') requireValid(themes.some(([id]) => id === p.target));
    } else {
      if (p.type === 'shape') kinds.add(p.id);
      if (p.type === 'item') extras.add(p.id);
    }
  }
  for (const p of input) {
    if (p.type === 'shape') {
      requireValid(extras.has(p.shape.item), 'invalid_visual_reference');
      for (const key of Object.keys(p.shape.mounts ?? {}))
        requireValid(extras.has(key), 'invalid_visual_reference');
    }
    if (p.type === 'motion') requireValid(kinds.has(p.target), 'invalid_visual_reference');
  }
}
export function validateManifest(m: Manifest) {
  requireValid(
    m.format === 1 &&
      hash(m.revision) &&
      typeof m.received === 'boolean' &&
      Array.isArray(m.files) &&
      m.files.length <= maxFiles,
  );
  let total = 2;
  const ids = new Set<string>();
  for (const f of m.files) {
    requireValid(
      isPackId(f.id) &&
        !ids.has(f.id) &&
        version(f.version) &&
        hash(f.hash) &&
        version(f.bytes) &&
        f.bytes <= 32768,
    );
    ids.add(f.id);
    total += f.bytes + Number(ids.size > 1);
  }
  requireValid(total <= byteLimit);
}
// Arrays avoid dependence on key ordering when crossing native JSON bridges.
export const manifestData = (files: FileRef[]) => files.map((f) => [f.id, f.version, f.hash, f.bytes]);
