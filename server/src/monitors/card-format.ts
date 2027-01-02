import { Fault, inputText, record, safeId } from '../common.ts';
import { fields, oneOf } from '../work/model.ts';

// Layouts contain data only. There is no expression interpreter, network
// target, URL, tool invocation or access grant in a card.
const containers = ['row', 'grid'] as const;
const components = [
  'metric',
  'text',
  'status',
  'progress',
  'trend',
  'bars',
  'ring',
  'list',
  'divider',
  ...containers,
] as const;
const tones = ['accent', 'ok', 'warn', 'red', 'dim'] as const;
const icons = ['activity', 'cpu', 'cloud', 'server', 'globe', 'team', 'wallet'] as const;
const ops = ['first', 'count', 'sum', 'avg', 'min', 'max'] as const;
const sizes = ['compact', 'standard', 'detail'] as const;
type Size = (typeof sizes)[number];
type Tone = (typeof tones)[number];
export type Row = Record<string, number | string | undefined>;
export type Issue =
  | 'missing'
  | 'paused'
  | 'unavailable'
  | 'stale'
  | 'noHistory'
  | 'unknown'
  | 'restricted'
  | 'empty'
  | 'invalid';
export type Source = {
  id: string;
  name: string;
  kind: string;
  fields: Record<string, string>;
  status: Issue | 'ok';
  sampledAt?: number;
  restricted?: boolean;
  expiresAt?: number;
  rows: Row[];
};
type Query = {
  source: string;
  field?: string;
  op?: (typeof ops)[number];
  where?: Row;
  groupBy?: string;
  scale?: number;
  unit?: string;
  exchange?: { rate: number; source: string; currency: string };
};
type Style = {
  type: (typeof components)[number];
  label?: string;
  precision?: number;
  tone?: Tone;
  columns?: number;
  max?: number;
};
type Widget = Style & {
  query?: Query;
  plus?: Query[];
  divideBy?: Query;
  threshold?: { at: number; tone: Tone };
  children?: Widget[];
};
export type CardSpec = {
  format: 1;
  name: string;
  icon?: (typeof icons)[number];
  layouts: Partial<Record<Size, Widget[]>>;
};
export type Display = Style & {
  issue?: Issue;
  unit?: string;
  values?: { label?: string; value: string | number }[];
  children?: Display[];
};
export const specification = {
  format: 1,
  sizes,
  components,
  icons,
  tones,
  ops,
  shape:
    'spec={format:1,name,icon?,layouts:{standard:[widget,...]}}. Supply any size(s). Other sizes adapt. Use sources for exact IDs and fields.',
  widget:
    '{type,label?,tone?,precision?:0..6,max?,threshold?:{at,tone},query?,plus?:[query],divideBy?:query}. row/grid use children:[widget,...] and optional columns (1..4). Static text uses label only.',
  query:
    '{source,field,op?,where?:{field:exactValue},groupBy?,scale?,unit?,exchange?:{rate,source,currency}}. Only count may omit field. Default first. plus combines matching units, divideBy gives percent. Group by project, service or a field. trend uses recent samples of one external source.',
  units:
    'Currency conversion requires an explicit positive rate and named source. Seven-day spend needs comparable bills, never infer it from balance changes. Account readings are evaluated only for authorized devices.',
  examples: [
    {
      format: 1,
      name: 'GPU',
      icon: 'cpu',
      layouts: {
        standard: [
          {
            type: 'row',
            children: [
              {
                type: 'metric',
                label: 'Idle',
                query: { source: 'node-a', op: 'sum', field: 'idle' },
              },
              {
                type: 'metric',
                label: 'Mine',
                query: { source: 'node-a', op: 'sum', field: 'mine' },
              },
            ],
          },
        ],
      },
    },
    {
      format: 1,
      name: 'Projects',
      icon: 'team',
      layouts: {
        detail: ['bots', 'workers', 'pending'].map((field) => ({
          type: 'list',
          label: field,
          query: { source: '$projects', groupBy: 'project', field },
        })),
      },
    },
  ],
};

function invalid(): never {
  throw new Fault('invalid_card', 400);
}
function number(v: unknown) {
  if (typeof v !== 'number' || !Number.isFinite(v)) invalid();
  return v;
}
function field(v: unknown) {
  const name = safeId(v);
  if (Object.hasOwn(Object.prototype, name)) invalid();
  return name;
}
function query(q: unknown) {
  fields(q, ['source', 'field', 'op', 'where', 'groupBy', 'scale', 'unit', 'exchange']);
  if (q.source !== '$projects' && q.source !== '$mcp') safeId(q.source);
  if (q.op !== undefined) oneOf(q.op, ops);
  if (q.field !== undefined || q.op !== 'count') field(q.field);
  if (q.groupBy !== undefined) field(q.groupBy);
  if (q.where !== undefined) {
    if (!record(q.where)) invalid();
    for (const [key, value] of Object.entries(q.where)) {
      field(key);
      if (typeof value === 'string') inputText(value, 120);
      else number(value);
    }
  }
  if (q.scale !== undefined) number(q.scale);
  if (q.unit !== undefined) inputText(q.unit, 12);
  if (q.exchange !== undefined) {
    fields(q.exchange, ['rate', 'source', 'currency']);
    if (number(q.exchange.rate) <= 0 || !/^[A-Z]{3}$/.test(inputText(q.exchange.currency, 3))) invalid();
    inputText(q.exchange.source, 80);
  }
}

export function cardSpec(spec: unknown): CardSpec {
  if (Buffer.byteLength(JSON.stringify(spec) ?? '') > 32768) invalid();
  fields(spec, ['format', 'name', 'icon', 'layouts']);
  if (spec.format !== 1) invalid();
  inputText(spec.name, 60);
  if (spec.icon !== undefined) oneOf(spec.icon, icons);
  fields(spec.layouts, [...sizes]);
  if (!Object.keys(spec.layouts).length) invalid();
  let count = 0;
  function rows(items: unknown, depth: number) {
    if (depth > 3 || !Array.isArray(items) || !items.length) invalid();
    for (const w of items) {
      if (++count > 96) invalid();
      fields(w, [
        'type',
        'label',
        'tone',
        'precision',
        'max',
        'threshold',
        'children',
        'columns',
        'query',
        'plus',
        'divideBy',
      ]);
      const type = oneOf(w.type, components);
      if (w.label !== undefined) inputText(w.label, 160);
      if (w.tone !== undefined) oneOf(w.tone, tones);
      if (w.max !== undefined && number(w.max) <= 0) invalid();
      if (
        w.precision !== undefined &&
        (!Number.isInteger(w.precision) || number(w.precision) < 0 || number(w.precision) > 6)
      )
        invalid();
      if (w.threshold !== undefined) {
        fields(w.threshold, ['at', 'tone']);
        number(w.threshold.at);
        oneOf(w.threshold.tone, tones);
      }
      if (type === 'row' || type === 'grid') {
        if (w.query !== undefined || w.plus !== undefined || w.divideBy !== undefined) invalid();
        if (w.columns !== undefined && !([1, 2, 3, 4] as unknown[]).includes(w.columns)) invalid();
        rows(w.children, depth + 1);
      } else {
        if (w.children !== undefined || w.columns !== undefined) invalid();
        if (type === 'divider' || (type === 'text' && w.query === undefined && w.label)) {
          if (w.query !== undefined || w.plus !== undefined || w.divideBy !== undefined) invalid();
          continue;
        }
        query(w.query);
        if (w.plus !== undefined) {
          if (!Array.isArray(w.plus) || w.plus.length > 8) invalid();
          w.plus.forEach(query);
        }
        if (w.divideBy !== undefined) query(w.divideBy);
        if (type === 'trend' && (w.plus || w.divideBy || (w.query as Query).groupBy)) invalid();
      }
    }
  }
  Object.values(spec.layouts).forEach((layout) => rows(layout, 0));
  return spec as CardSpec;
}

export function mapSources(spec: CardSpec, map: (id: string) => string) {
  const result = structuredClone(spec);
  function walk(w: Widget) {
    for (const q of [w.query, w.divideBy, ...(w.plus ?? [])]) {
      if (q) q.source = map(q.source);
    }
    w.children?.forEach(walk);
  }
  Object.values(result.layouts).forEach((layout) => layout.forEach(walk));
  return result;
}

type Measurement = Pick<Display, 'values' | 'unit' | 'issue'> & { groups?: string[] };
const money = (u?: string) => !!u && /^[A-Z]{3}$/.test(u) && !['MiB', 'GiB'].includes(u);
function measure(q: Query, s: Source): Measurement {
  if ([q.field, q.groupBy, ...Object.keys(q.where ?? {})].some((k) => k && !Object.hasOwn(s.fields, k)))
    throw new Fault('unknown_card_field', 400);
  if (s.status !== 'ok') return { issue: s.status };
  if (s.restricted && [q.field, q.groupBy, ...Object.keys(q.where ?? {})].some((k) => k && k !== 'state'))
    return { issue: 'restricted' };
  const rows = s.rows.filter((row) => Object.entries(q.where ?? {}).every(([k, v]) => row[k] === v));
  const groups = new Map<string, Row[]>();
  if (!q.groupBy) groups.set('', rows);
  else
    for (const r of rows) {
      const key = r[q.groupBy];
      if (key === undefined) return { issue: 'unknown' };
      const list = groups.get(String(key)) ?? [];
      list.push(r);
      groups.set(String(key), list);
    }
  const values: NonNullable<Display['values']> = [];
  const keys: string[] = [];
  const unit = q.op === 'count' ? '' : (s.fields[q.field!] ?? '');
  if ((money(unit) && (q.unit || q.scale !== undefined)) || (q.exchange && !money(unit)) || money(q.unit))
    throw new Fault('invalid_card_exchange', 400);
  for (const [key, list] of groups) {
    const data = list.map((row) => row[q.field!]);
    let value: string | number | undefined;
    if (q.op === 'count') value = list.length;
    else if (!list.length) return { issue: 'empty' };
    else if (data.some((v) => v === undefined))
      return { issue: q.field === 'spend7d' ? 'noHistory' : 'unknown' };
    else if (q.op === 'first' || !q.op) value = data[0];
    else {
      const nums = data.filter((v): v is number => typeof v === 'number');
      if (nums.length !== list.length) invalid();
      if (q.op === 'max') value = nums.reduce((a, b) => Math.max(a, b));
      else if (q.op === 'min') value = nums.reduce((a, b) => Math.min(a, b));
      else value = nums.reduce((a, b) => a + b, 0) / (q.op === 'avg' ? nums.length : 1);
    }
    if (typeof value === 'number') value = number(value * (q.scale ?? 1) * (q.exchange?.rate ?? 1));
    if (value === undefined) return { issue: 'unknown' };
    const label = q.groupBy === 'project' || q.groupBy === 'service' ? list[0]?.name : undefined;
    keys.push(key);
    values.push({
      label: label === undefined ? key || undefined : String(label),
      value,
    });
    if (values.length >= 64) break;
  }
  return !values.length
    ? { issue: 'empty' }
    : { unit: q.exchange?.currency ?? q.unit ?? unit, values, groups: keys };
}

export function evaluate(
  spec: CardSpec,
  get: (id: string) => Source | undefined,
  history: (id: string) => Source[],
) {
  let expiresAt: number | undefined, sampledAt: number | undefined;
  const read = (q: Query): Measurement => {
    const source = get(q.source);
    if (!source) return { issue: 'missing' };
    if (source.status === 'ok' && source.expiresAt !== undefined)
      expiresAt = Math.min(source.expiresAt, expiresAt ?? Infinity);
    if (source.sampledAt !== undefined) sampledAt = Math.min(source.sampledAt, sampledAt ?? Infinity);
    return measure(q, source);
  };
  function widget({ query: q, plus, divideBy, children, threshold, ...style }: Widget): Display {
    if (!q) return { ...style, children: children?.map(widget) };
    const result = read(q);
    if (!result.values) return { ...style, issue: result.issue };
    if (style.type === 'trend') {
      const series = history(q.source)
        .map((s) => measure(q, s).values?.[0])
        .filter((v) => typeof v?.value === 'number');
      if (series.length < 2) return { ...style, issue: 'noHistory' };
      result.values = series as NonNullable<Display['values']>;
    }
    for (const term of [...(plus ?? []), ...(divideBy ? [divideBy] : [])]) {
      const other = read(term);
      if (!other.values) return { ...style, issue: other.issue };
      if (result.unit !== other.unit) throw new Fault('incompatible_card_units', 400);
      if (other.values.length !== result.values.length) return { ...style, issue: 'missing' };
      // Join by the original group key. Distinct projects can have the same
      // display name, and source rows can arrive in a different order.
      const byKey = new Map(other.groups?.map((key, i) => [key, other.values![i]!.value]));
      for (const [i, row] of result.values.entries()) {
        const right = byKey.get(result.groups![i]!);
        if (typeof row.value !== 'number' || typeof right !== 'number') return { ...style, issue: 'unknown' };
        if (term === divideBy && !right) return { ...style, issue: 'unknown' };
        row.value = number(term === divideBy ? (row.value / right) * 100 : row.value + right);
      }
      if (term === divideBy) result.unit = '%';
    }
    if (threshold && result.values.some((v) => typeof v.value === 'number' && v.value >= threshold.at))
      style.tone = threshold.tone;
    return { ...style, unit: result.unit, values: result.values };
  }
  const layouts: Partial<Record<Size, Display[]>> = {};
  for (const size of sizes) if (spec.layouts[size]) layouts[size] = spec.layouts[size]!.map(widget);
  return { layouts, sampledAt, expiresAt };
}
