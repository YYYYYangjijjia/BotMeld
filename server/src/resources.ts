import { attachments } from './skill-files.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Fault, digest, record, safeId, inputText, type Dict } from './common.ts';
import { directory, readSmall, withDirectory, displayable } from './repositories/paths.ts';
import {
  unpack,
  mcpPackage,
  canonical,
  checkPortable,
  type SkillPackage,
  type McpPackage,
} from './extension-packages.ts';
import {
  editions,
  distribution,
  personal,
  personalKey,
  visualTransaction,
  sharedKey,
  persist,
  publishVisuals,
} from './visuals.ts';
import { validatePack, type Pack } from './visual-format.ts';
import { fields, oneOf, type Member } from './work/model.ts';
import type { Runtime } from './runtime.ts';
import type { State } from './store.ts';
import type { Ref } from './commands.ts';
import type { LocalTool } from './codex/requests.ts';

const kinds = ['skill', 'service', 'shape', 'item', 'motion', 'theme', 'card'] as const;
type Kind = (typeof kinds)[number];
type Scope = { kind: 'bot' | 'project' | 'global' | 'device'; id: string };
type Metadata = {
  kind: Kind;
  id: string;
  name: string;
  version: number;
  origin: string;
  scope?: Scope;
  sources?: string[];
};
type Data = SkillPackage | McpPackage | Pack | ReturnType<Runtime['monitors']['cards']['exports']>[number];
type Entry = Metadata & { format: 1; files: string[]; depends: string[]; sha256: string; data: Data };
export type Archive = { format: 'botmeld.resources'; version: 1; entries: Entry[]; sha256: string };
type Options = { id: string; name: string }[];
type Imported = { id: string; status: string; target?: string; missing?: string[] };
export type TransferPage = {
  items: Omit<Entry, 'data'>[];
  targets?: { project: Options; bot: Options; source: Options };
  bundle?: Archive;
  results?: Imported[];
};
const invalid = () => new Fault('invalid_extension_package', 400);
const missing = () => new Fault('resource_dependency_missing', 409);
const limit = 16 * 1024 * 1024;
const hash = (data: unknown) => digest(canonical(data));
const key = (x: Metadata) => x.kind + ':' + x.id;
function entry(meta: Metadata, data: Data): Entry {
  const files = 'files' in data ? data.files.map((f) => f.path) : [];
  if (meta.kind === 'skill') files.unshift('SKILL.md');
  const depends =
    'references' in data
      ? [...data.references.map((n) => 'skill:' + n), ...data.requires.map((n) => 'tool:' + n)]
      : 'type' in data
        ? data.type === 'motion'
          ? ['shape:' + data.target]
          : data.type === 'shape'
            ? [...new Set([data.shape.item, ...Object.keys(data.shape.mounts ?? {})])].map((n) => 'item:' + n)
            : []
        : [];
  const content = {
    ...meta,
    ...('targets' in data && { sources: data.targets }),
    format: 1 as const,
    files,
    depends,
    data,
  };
  return { ...content, sha256: hash(content) };
}
function visual(pack: Pack, origin: string, local = false) {
  return entry(
    {
      kind: pack.type,
      name: pack.label,
      version: pack.version,
      id: pack.id,
      origin,
      ...(local && { scope: { kind: 'device', id: 'source' } }),
    },
    pack,
  );
}
function archive(entries: Entry[]): Archive {
  const bundle = {
    format: 'botmeld.resources' as const,
    version: 1 as const,
    entries,
    sha256: hash(entries.map((e) => e.sha256)),
  };
  if (Buffer.byteLength(JSON.stringify(bundle)) > limit) throw new Fault('extension_limit', 409);
  return bundle;
}
function checked(data: unknown): Entry[] {
  if (!record(data)) throw invalid();
  if (
    data.format === 'botmeld.extensions' &&
    data.version === 1 &&
    Array.isArray(data.skills) &&
    Array.isArray(data.services)
  ) {
    return [
      ...data.services.map((s) => {
        const pkg = mcpPackage(unpack(s));
        return entry({ kind: 'service', id: hash(pkg), version: 1, name: pkg.name, origin: 'import' }, pkg);
      }),
      ...data.skills.map((s) => {
        const pkg = unpack(s) as SkillPackage;
        attachments({ files: pkg.files });
        return entry(
          {
            kind: 'skill',
            id: hash(pkg),
            version: 1,
            name: pkg.name,
            origin: 'import',
            scope: { kind: 'bot', id: 'legacy' },
          },
          pkg,
        );
      }),
    ];
  }
  if (data.format !== 'botmeld.resources') {
    const pack = data.pack ?? data;
    validatePack(pack);
    return [visual(pack, 'import')];
  }
  if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 4096) throw invalid();
  const seen = new Set<string>();
  const entries = data.entries.map((raw): Entry => {
    fields(raw, [
      'kind',
      'id',
      'name',
      'sources',
      'origin',
      'format',
      'version',
      'files',
      'depends',
      'scope',
      'sha256',
      'data',
    ]);
    const { sha256, ...content } = raw;
    if (
      hash(content) !== sha256 ||
      raw.format !== 1 ||
      !Number.isSafeInteger(raw.version) ||
      Number(raw.version) < 1 ||
      !record(raw.data)
    )
      throw invalid();
    const kind = oneOf(raw.kind, kinds),
      id = safeId(raw.id),
      name = inputText(raw.name, 120);
    const scope = raw.scope as Scope | undefined;
    if (scope) {
      fields(scope, ['kind', 'id']);
      oneOf(scope.kind, ['project', 'bot', 'global', 'device'] as const);
      safeId(scope.id);
    }
    if (
      (kind === 'skill' && (!scope || scope.kind === 'device')) ||
      (scope?.kind === 'device' && kind !== 'theme')
    )
      throw invalid();
    const payload = raw.data;
    checkPortable(payload);
    if (kind === 'skill') {
      attachments(payload);
      fields(payload, [
        'name',
        'description',
        'body',
        'files',
        'group',
        'keywords',
        'extra',
        'engines',
        'requires',
        'references',
      ]);
      if (
        name !== payload.name ||
        !Array.isArray(payload.references) ||
        !Array.isArray(payload.requires) ||
        !Array.isArray(payload.files)
      )
        throw invalid();
    } else if (kind === 'service') {
      if (name !== mcpPackage(payload).name) throw invalid();
    } else if (kind === 'card') {
      if ((scope && scope.kind !== 'project') || id !== payload.id || name !== payload.name || payload.projectId !== scope?.id) throw invalid();
    } else {
      validatePack(payload);
      if (
        payload.type !== kind ||
        payload.id !== id ||
        payload.version !== raw.version ||
        payload.label !== name
      )
        throw invalid();
    }
    const e = entry(
      { kind, id, name, version: Number(raw.version), origin: inputText(raw.origin, 32), scope },
      payload as Data,
    );
    if (e.sha256 !== sha256 || seen.has(key(e))) throw invalid();
    seen.add(key(e));
    return e;
  });
  if (archive(entries).sha256 !== data.sha256) throw invalid();
  return entries;
}
function select(all: Entry[], ids?: unknown, category?: unknown) {
  const keys = new Map(all.map((e) => [key(e), e]));
  const deps = new Map<string, Entry>();
  for (const e of all) {
    if (e.kind === 'skill') deps.set('skill:' + e.name, e);
    if (e.kind === 'service') for (const t of (e.data as McpPackage).tools) deps.set('tool:' + t, e);
  }
  const chosen = new Set<Entry>(),
    stack = new Set<Entry>();
  function visit(e: Entry) {
    if (chosen.has(e)) return;
    if (stack.has(e)) throw missing();
    stack.add(e);
    for (const ref of e.depends) {
      const other = deps.get(ref) ?? keys.get(ref);
      if (other) visit(other);
      else if ((ref.startsWith('skill:') && !ref.startsWith('skill:builtin:')) || ref.startsWith('shape:'))
        throw missing();
    }
    chosen.add(e);
    stack.delete(e);
  }
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => !keys.has(id)))) throw missing();
  if (category !== undefined) oneOf(category, kinds);
  for (const e of all)
    if ((!Array.isArray(ids) || ids.includes(key(e))) && (!category || category === e.kind)) visit(e);
  return [...chosen];
}
function inventory(app: Runtime, device?: string, actor?: Member) {
  const shared = editions(app.store);
  const all: Entry[] = [];
  for (const { entry: pkg, id, version, scope, ownerId, origin } of app.work.library!.transferable(actor))
    all.push(
      entry(
        { kind: 'skill', id, version, name: pkg.data.name, origin, scope: { kind: scope, id: ownerId } },
        pkg.data,
      ),
    );
  for (const { data, sha256, origin } of app.work.connections!.transferable(actor))
    all.push(entry({ kind: 'service', id: sha256, version: 1, name: data.name, origin }, data));
  for (const e of shared) all.push(visual(e.pack, e.owner ? 'bot' : 'custom'));
  if (device) for (const e of personal(app.store, device).themes) all.push(visual(e.pack, 'private', true));
  for (const data of app.monitors.cards.exports(actor))
    all.push(
      entry(
        {
          kind: 'card',
          name: data.name,
          id: data.id,
          version: data.version,
          origin: 'custom',
          ...(data.projectId && { scope: { kind: 'project', id: data.projectId } }),
        },
        data,
      ),
    );
  return all;
}
function targets(app: Runtime, actor?: Member) {
  const l = app.work.ledger;
  const project: Options = [],
    bot: Options = [];
  for (const row of l.db
    .prepare('SELECT id FROM projects WHERE id NOT IN (SELECT project FROM removed_projects)')
    .iterate()) {
    const id = String(row.id);
    if (!actor || (actor.scope.kind === 'project' && actor.scope.id === id))
      project.push({ id, name: l.project(id).name });
  }
  for (const row of l.db.prepare('SELECT id FROM members').iterate()) {
    const m = l.member(String(row.id));
    if (
      m.role === 'bot' &&
      !m.quick &&
      !m.globalId &&
      !m.archived &&
      !m.departure &&
      !l.removedScope(m.scope) &&
      (!actor || (actor.globalId ?? actor.id) === m.id)
    )
      bot.push({ id: m.id, name: m.name });
  }
  return { project, bot, source: app.monitors.cards.sources(actor).map(({ id, name }) => ({ id, name })) };
}

function install(app: Runtime, entries: Entry[], input: Dict, device?: string, actor?: Member, ref?: Ref) {
  const policy = oneOf(input.policy ?? 'skip', ['skip', 'copy', 'replace'] as const);
  const mapping = input.mapping ?? {};
  if (!record(mapping)) throw invalid();
  const options = targets(app, actor);
  const destination = (s: Scope) => {
    if (s.kind === 'global') return 'global';
    if (s.kind === 'device') throw invalid();
    const id = mapping[s.kind + ':' + s.id];
    if (typeof id !== 'string' || !options[s.kind].some((v) => v.id === id))
      throw new Fault('resource_mapping_required', 409);
    return id;
  };
  const sources = Object.fromEntries(
    Object.entries(mapping)
      .filter(([k, v]) => k.startsWith('source:') && v !== '')
      .map(([k, v]) => [k.slice(7), safeId(v)]),
  );
  const list = inventory(app, device, actor);
  const shared = editions(app.store),
    desk = device ? personal(app.store, device) : undefined;
  const official = distribution(app.store);
  const skills = new Map<string, { id: string; name: string }>(),
    visualIds = new Map<string, string>();
  const blocked = new Set<string>();
  let changed = false;
  const results: Imported[] = [];
  for (const e of entries) {
    const suffix = hash([key(e), e.sha256]).slice(0, 10);
    const prior = list.find((p) => key(p) === key(e)) ?? list.find((p) => p.kind === e.kind && p.name === e.name);
    if (e.depends.some((k) => blocked.has(k))) {
      results.push({ id: key(e), status: 'dependency_skipped' });
      blocked.add(key(e));
      if (e.kind === 'skill') blocked.add('skill:' + e.name);
      continue;
    }
    const finish = (status: string, id: string, missing?: string[]) => {
      if (status === 'skipped') {
        blocked.add(key(e));
        if (e.kind === 'skill') blocked.add('skill:' + e.name);
        if (e.kind === 'service') for (const n of (e.data as McpPackage).tools) blocked.add('tool:' + n);
      }
      results.push({ id: key(e), status, target: id, missing });
    };
    if (e.kind === 'skill') {
      const data = e.data as SkillPackage,
        scope = e.scope!;
      const ownerId = destination(scope);
      const sameOwner = prior?.scope?.kind === scope.kind && prior.scope.id === ownerId;
      const { references, ...body } = data;
      const refs = references.map((n) => {
        if (n.startsWith('builtin:')) return safeId(n.slice(8));
        const dep = skills.get(n);
        if (!dep) throw missing();
        return dep.id;
      });
      const resolved = references.map((n) => skills.get(n)?.name ?? n);
      if (prior && sameOwner && hash(prior.data) === hash({ ...data, references: resolved })) {
        skills.set(e.name, { id: prior.id, name: prior.name });
        finish('unchanged', prior.id);
        continue;
      }
      const copy = prior && policy === 'copy';
      if (prior && !copy && (!sameOwner || policy !== 'replace')) {
        finish('skipped', prior.id);
        continue;
      }
      const name = copy ? data.name.slice(0, 52).replace(/-+$/, '') + '-' + suffix : data.name;
      const old = copy ? list.find((x) => x.kind === 'skill' && x.name === name) : prior;
      if (old && copy) {
        if (
          old.scope?.kind === scope.kind &&
          old.scope.id === ownerId &&
          hash(old.data) === hash({ ...data, name, references: resolved })
        ) {
          skills.set(e.name, { id: old.id, name });
          finish('unchanged', old.id);
        } else finish('skipped', old.id);
        continue;
      }
      const result = app.work.library!.request(
        {
          ...body,
          name,
          refs,
          scope: scope.kind,
          ownerId,
          enabled: false,
          ...(old ? { action: 'update', skillId: old.id, version: old.version } : { action: 'create' }),
        },
        actor,
        ref,
        undefined,
        true,
      );
      if (result.kind !== 'detail') throw invalid();
      skills.set(e.name, { id: result.skill.skillId, name });
      finish(old ? 'updated' : 'created', result.skill.skillId, data.requires);
      continue;
    }
    if (e.kind === 'service') {
      let data = e.data as McpPackage;
      const old = list.find(
        (v) =>
          v.kind === 'service' &&
          (v.name === e.name || (v.data as McpPackage).tools.some((n) => data.tools.includes(n))),
      );
      if (old && hash(old.data) === hash(data)) {
        finish('unchanged', old.id);
        continue;
      }
      if (old && policy === 'skip') {
        finish('skipped', old.id);
        continue;
      }
      if (old && policy === 'copy') {
        data = mcpPackage({
          ...data,
          name: data.name.slice(0, 108) + '-' + suffix,
          tools: data.tools.map((n) => n + '_' + suffix),
        });
      }
      const id = app.work.connections!.importInert(
        data,
        actor,
        old && policy === 'replace' ? old.id : undefined,
      );
      finish(
        list.some((v) => v.id === id) ? 'unchanged' : old && policy === 'replace' ? 'updated' : 'created',
        id,
      );
      continue;
    }
    if (e.kind === 'card') {
      const projectId = e.scope ? destination(e.scope) : undefined;
      const cards = app.monitors.cards;
      const put = (id: string, replace = false) =>
        cards.importCard(e.data, { id, projectId, targets: sources, replace, actor });
      let result =
        prior && prior.scope?.id !== projectId
          ? { id: prior.id, status: 'skipped', missing: [] }
          : put(prior?.id ?? e.id, policy === 'replace');
      if (result.status === 'skipped' && policy === 'copy') result = put('card_copy_' + suffix);
      finish(result.status, result.id, result.missing);
      continue;
    }
    const pack = structuredClone(e.data as Pack);
    const local = e.scope?.kind === 'device';
    const values = local ? desk?.themes : shared;
    if (!values || (pack.target !== undefined && pack.type !== 'motion')) throw invalid();
    if (pack.type === 'motion') {
      const parent = shared.find((x) => x.pack.id === visualIds.get(pack.target) && x.pack.type === 'shape');
      if (!parent || (actor && parent.owner !== actor.id)) throw missing();
      pack.target = parent.pack.id;
    }
    if (pack.type === 'shape') {
      const item = (k: string) => visualIds.get(k) ?? k;
      pack.shape.item = item(pack.shape.item);
      if (pack.shape.mounts)
        pack.shape.mounts = Object.fromEntries(
          Object.entries(pack.shape.mounts).map(([k, v]) => [item(k), v]),
        );
    }
    let old = values.find((v) => v.pack.id === pack.id) ??
      values.find((v) => v.pack.type === pack.type && v.pack.label === pack.label);
    const equal = () =>
      old && hash({ ...pack, id: old.pack.id, version: old.pack.version }) === hash(old.pack);
    if (!equal() && (official.some((v) => v.id === pack.id) || (old && policy === 'copy'))) {
      pack.id = `pack-copy-${suffix}`;
      old = values.find((v) => v.pack.id === pack.id);
    }
    if (equal()) {
      visualIds.set(e.id, old!.pack.id);
      finish('unchanged', old!.pack.id);
      continue;
    }
    if (old) {
      if (policy !== 'replace' || old.pack.type !== pack.type || (actor && actor.id !== old.owner)) {
        finish('skipped', old.pack.id);
        continue;
      }
      pack.id = old.pack.id;
      pack.version = old.pack.version + 1;
      old.prior = old.pack;
      old.pack = pack;
    } else values.push({ owner: actor?.id, pack });
    validatePack(pack);
    visualIds.set(e.id, pack.id);
    changed = true;
    finish(old ? 'updated' : 'created', pack.id);
  }
  if (changed) {
    persist(app.store, sharedKey, shared);
    if (desk && device) persist(app.store, personalKey(device), desk);
    publishVisuals(app.store, official);
  }
  return results;
}
export function resourceTransfer(
  app: Runtime,
  input: Dict,
  device?: string,
  actor?: Member,
  ref?: Ref,
): TransferPage {
  if (!app.work.connections || !app.work.library) throw new Fault('extension_unavailable', 409);
  const op = oneOf(input.op, ['list', 'inspect', 'export', 'import'] as const);
  try {
    const all = op === 'inspect' || op === 'import' ? checked(input.bundle) : inventory(app, device, actor);
    const entries = op === 'list' || op === 'inspect' ? all : select(all, input.ids, input.category);
    const items = entries.map(({ data, ...info }) => info);
    if (op === 'export') {
      for (const e of entries) checkPortable(e.data);
      return { items, bundle: archive(entries) };
    }
    if (op === 'import')
      return {
        items,
        results: visualTransaction(app.store, () => install(app, entries, input, device, actor, ref)),
      };
    return { items, targets: targets(app, actor) };
  } catch (e) {
    if (e instanceof Fault) throw e;
    if (e instanceof TypeError || e instanceof SyntaxError || e instanceof RangeError) throw invalid();
    throw e;
  }
}
export function resourceTool(
  app: Runtime,
  state: State,
  direct: () => { ref: Ref; device: string },
): LocalTool {
  const str = { type: 'string' };
  return {
    name: 'resource_bundle',
    tracked: true,
    description:
      'List, export, inspect and import custom resources with dependencies. Export creates a JSON file in your workspace. Inspect/import take a workspace filename. ids use kind:id. Map bot:old, project:old and source:old to destination IDs returned by inspect. Import does not activate Skills or connect MCP. Default skip conflicts. Use only in the actual user request scope.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['list', 'export', 'inspect', 'import'] },
        category: { ...str, enum: kinds },
        ids: { type: 'array', items: str },
        file: str,
        policy: { ...str, enum: ['skip', 'copy', 'replace'] },
        mapping: { type: 'object', additionalProperties: str },
      },
    },
    run: async (input, signal) => {
      const actor = app.work.ledger.actor(state.id);
      if (
        !actor ||
        actor.role !== 'bot' ||
        actor.archived ||
        actor.departure ||
        state.active?.phase !== 'running' ||
        signal.aborted
      )
        throw new Fault('stale_turn', 409);
      const user = direct();
      const device = actor.scope.kind === 'private' ? user.device : undefined;
      const transfer = (bundle?: unknown) =>
        resourceTransfer(app, { ...input, bundle }, device, actor, user.ref);
      if (input.op === 'list') return JSON.stringify(transfer());
      const path = app.work.files.workspace(actor.scope);
      return withDirectory(path, directory(path), (fd) => {
        if (input.op === 'export') {
          if (!app.work.files.writable(actor.scope)) throw new Fault('invalid_attachment_target', 403);
          const { bundle, items } = transfer();
          const name = 'resources-' + bundle!.sha256.slice(0, 16) + '.json';
          const file = join(fd, name);
          const body = JSON.stringify(bundle);
          const prior = readSmall(file, limit);
          if (!prior) writeFileSync(file, body, { flag: 'wx', flush: true, mode: 0o600 });
          else if (prior.toString() !== body) throw new Fault('resource_conflict', 409);
          return JSON.stringify({ file: name, count: items.length, sha256: bundle!.sha256 });
        }
        const file = inputText(input.file, 180);
        if (!displayable(file) || !file.endsWith('.json')) throw invalid();
        const content = readSmall(join(fd, file), limit);
        if (!content) throw invalid();
        let value: unknown;
        try {
          value = JSON.parse(content.toString());
        } catch {
          throw invalid();
        }
        return JSON.stringify(transfer(value));
      });
    },
  };
}
