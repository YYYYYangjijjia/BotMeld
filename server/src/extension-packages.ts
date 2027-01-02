import { digest, Fault, inputText, record, type Dict } from './common.ts';
import type { Ledger } from './work/ledger.ts';
import { restricted } from './history.ts';
import { displayable } from './repositories/paths.ts';
import { fields, identifiers, oneOf, type Member } from './work/model.ts';

export type Origin = 'builtin' | 'native' | 'bot' | 'admin' | 'import';
export type Author = {
  origin: Origin;
  at: number;
  id?: string;
  name?: string;
  provider?: string;
  model?: string;
  modelSource?: 'session' | 'configured';
};
export function authorStamp(ledger: Ledger, actor?: Member, imported = false): Author {
  const at = Date.now();
  if (!actor) return { origin: imported ? 'import' : 'admin', at };
  const state = ledger.state(actor.sessionId);
  const provider = state?.active ? (state.active.provider ?? 'codex') : (actor.provider ?? 'codex');
  const binding = provider === 'codex' ? state?.binding : state?.chatBindings?.[provider];
  const known =
    binding?.model && !['default', 'unknown', 'interrupted'].includes(binding.model)
      ? binding.model
      : undefined;
  const model =
    known ?? (provider === (actor.provider ?? 'codex') ? ledger.effective(actor).model : undefined);
  return {
    origin: 'bot',
    at,
    id: actor.id,
    name: actor.name,
    provider,
    model,
    modelSource: known ? 'session' : model ? 'configured' : undefined,
  };
}
export function groupName(value: unknown) {
  if (value === undefined) return;
  const group = inputText(value, 24);
  if (!/^[a-z][a-z0-9]*$/.test(group) || group === 'bm') throw new Fault('invalid_extension_package', 400);
  return group;
}

// A creator can narrow the normal, administrator-controlled grant. Never use
// this predicate on its own to confer membership, credentials or Worker access.
export type Audience = {
  mode: 'self' | 'peers' | 'selected' | 'all';
  bots: string[];
  projects: string[];
  peerScope?: Member['scope'];
};
export const audienceSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: { type: 'string', enum: ['self', 'peers', 'selected', 'all'] },
    bots: { type: 'array', items: { type: 'string' } },
    projects: { type: 'array', items: { type: 'string' } },
  },
};
export function audience(input: unknown, actor?: Member): Audience {
  fields(input, ['mode', 'bots', 'projects']);
  const mode = oneOf(input.mode, ['self', 'peers', 'selected', 'all'] as const);
  const bots = identifiers(input.bots, 100),
    projects = identifiers(input.projects, 100);
  if ((mode === 'selected') !== !!(bots.length + projects.length)) throw new Fault('invalid_list', 400);
  if (mode === 'peers' && !actor) throw new Fault('invalid_list', 400);
  return { mode, bots, projects, peerScope: mode === 'peers' ? actor?.scope : undefined };
}
export function includesMember(selection: Audience | undefined, creator: string, m: Member) {
  if (!selection || selection.mode === 'all' || creator === m.id || creator === m.globalId) return true;
  if (selection.mode === 'peers')
    return (
      !!selection.peerScope &&
      m.scope.kind === selection.peerScope.kind &&
      (m.scope.kind === 'private' || m.scope.id === selection.peerScope.id)
    );
  return (
    selection.mode === 'selected' &&
    (selection.bots.includes(m.id) ||
      (!!m.globalId && selection.bots.includes(m.globalId)) ||
      (m.scope.kind === 'project' && selection.projects.includes(m.scope.id)))
  );
}

type File = { path: string; text: string };
export type McpPackage = {
  name: string;
  group?: string;
  transport: 'https' | 'stdio' | 'builtin';
  tools: string[];
  files: File[];
};
export type SkillPackage = {
  extra?: Dict;
  group?: string;
  name: string;
  description: string;
  body: string;
  files: File[];
  keywords: string[];
  engines: string[];
  requires: string[];
  references: string[];
};
type Entry<T> = { data: T; sha256: string };
export type Bundle = {
  format: 'botmeld.extensions';
  version: 1;
  services: Entry<McpPackage>[];
  skills: Entry<SkillPackage>[];
};
export type RegistryPage = {
  source?: McpPackage;
  packages: {
    sha256: string;
    transport: McpPackage['transport'];
    name: string;
    tools: string[];
    creator?: string;
    author: Author;
    audience?: Audience;
    serviceId?: string;
  }[];
  bundle?: Bundle;
  skillId?: string;
  serviceId?: string;
};

const invalid = () => new Fault('invalid_extension_package', 400);
// Native JSON bridges can reorder object fields. Hash sorted keys, preserving
// array order (including tool lists and the author's file order).
export function canonical(value: unknown, depth = 0): unknown {
  if (depth > 16) throw invalid();
  if (Array.isArray(value)) return value.map((v) => canonical(v, depth + 1));
  if (record(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key], depth + 1)]),
    );
  return value;
}
export function checkPortable(value: unknown) {
  const raw = JSON.stringify(value);
  if (
    Buffer.byteLength(raw) > 400 * 1024 ||
    restricted.test(raw.replaceAll('"', '')) ||
    /(?:\b[a-z][a-z0-9+.-]*:\/\/[^\s/"]+@|[?&](?:access_token|token|signature|api_key|key)=|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAuthorization\s*:|\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/i.test(
      raw,
    )
  )
    throw invalid();
}
export function packed<T>(data: T): Entry<T> {
  checkPortable(data);
  return { data, sha256: digest(canonical(data)) };
}
export function unpack(input: unknown) {
  fields(input, ['sha256', 'data']);
  const data = input.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid();
  if (digest(canonical(data)) !== input.sha256) throw invalid();
  checkPortable(data);
  return data as Dict;
}

// Store bounded text as data. Never extract a supplied path, spawn a process,
// install dependencies or use a connection address from an incoming bundle.
export function mcpPackage(input: unknown): McpPackage {
  fields(input, ['name', 'group', 'transport', 'tools', 'files']);
  const name = inputText(input.name, 120).trim();
  const group = groupName(input.group);
  const transport = oneOf(input.transport, ['https', 'stdio', 'builtin'] as const);
  if (
    !Array.isArray(input.tools) ||
    input.tools.length > 1024 ||
    !Array.isArray(input.files) ||
    input.files.length > 32
  )
    throw invalid();
  const tools = input.tools.map((t) => inputText(t, 128));
  if (new Set(tools).size !== tools.length || tools.some((t) => !/^[a-zA-Z0-9_.-]+$/.test(t)))
    throw invalid();
  const paths = new Set<string>();
  const files = input.files.map((f) => {
    fields(f, ['path', 'text']);
    const path = inputText(f.path, 180);
    const parts = path.split('/');
    const key = path.toLowerCase();
    if (
      parts.length > 8 ||
      parts.some((p) => !displayable(p) || /[. ]$|[:*?"<>|]/.test(p)) ||
      paths.has(key) ||
      [...paths].some((p) => p.startsWith(key + '/') || key.startsWith(p + '/'))
    )
      throw invalid();
    paths.add(key);
    return { path, text: inputText(f.text, 96_000) };
  });
  if (
    files.length &&
    (transport === 'builtin' || !tools.length || tools.some((t) => !/^bm_[a-z0-9]+(?:_[a-z0-9]+)*$/.test(t)))
  )
    throw invalid();
  if (group && (!files.length || tools.some((t) => !t.startsWith('bm_' + group + '_')))) throw invalid();
  const data = { name, group, transport, tools, files };
  checkPortable(data);
  return data;
}
