import { digest, Fault, record, safeId } from '../common.ts';
import type { State } from '../store.ts';
import { oneOf, positive, type Member } from '../work/model.ts';
import type { WorkService } from '../work/service.ts';
import { localTool } from '../work/tools.ts';
import { CardData, projectVisible, type Snapshot } from './card-data.ts';
import { cardSpec, evaluate, mapSources, specification, type CardSpec, type Source } from './card-format.ts';

const actions = [
  'spec',
  'sources',
  'list',
  'read',
  'validate',
  'preview',
  'save',
  'apply',
  'update',
  'disable',
  'restore',
] as const;
type Entry = {
  id: string;
  version: number;
  projectId?: string;
  enabled: boolean;
  spec: CardSpec;
  missing: string[];
};
type Revision = Entry & { author?: string; copiedFrom?: string; invalid?: boolean };
type ImportOptions = {
  id: string;
  projectId?: string;
  targets?: Record<string, string>;
  replace?: boolean;
  actor?: Member;
};
const internal = (id: string) => id === 'host' || id.startsWith('$');
function targets(spec: CardSpec) {
  const ids = new Set<string>();
  mapSources(spec, (id) => {
    if (!internal(id)) ids.add(id);
    return id;
  });
  return [...ids].sort();
}
function portable({ id, version, projectId, enabled, spec }: Entry) {
  return {
    id,
    version,
    projectId,
    enabled,
    name: spec.name,
    spec,
    targets: targets(spec),
  };
}
function template(source: Source): CardSpec {
  const { id: target, name, kind } = source;
  const keys =
    kind === 'host'
      ? ['cpu', 'memory', 'disk']
      : kind === 'gpu'
        ? ['idle', 'mine']
        : kind === 'https'
          ? ['status', 'latencyMs']
          : kind === 'projects'
            ? ['bots', 'workers', 'pending']
            : ['state'];
  return {
    format: 1,
    name,
    layouts: {
      standard: keys.map((field) => ({
        type: 'metric',
        label: field,
        query: {
          source: target,
          field,
          ...(kind === 'gpu' && { op: 'sum' }),
          ...(kind === 'projects' && { groupBy: 'project' }),
          ...(kind === 'mcp' && { groupBy: 'service' }),
        },
      })),
    },
  };
}

// Only definitions are versioned. Values, device selection and source settings
// never travel with an export, and a fresh projection is made for each reader.
export class MonitorCards {
  private readonly work: WorkService;
  private readonly snapshots: () => Snapshot[];
  readonly data: CardData;
  constructor(work: WorkService, snapshots: () => Snapshot[], clock: () => number) {
    this.work = work;
    this.snapshots = snapshots;
    this.data = new CardData(work, clock);
    work.ledger.db.exec(`CREATE TABLE IF NOT EXISTS monitor_cards(
      id TEXT NOT NULL,version INTEGER NOT NULL,enabled INTEGER NOT NULL,definition TEXT NOT NULL,
      PRIMARY KEY(id,version)) STRICT;`);
  }
  private get ledger() {
    return this.work.ledger;
  }
  private all(visibleOnly = false, actor?: Member, exporting = false) {
    const rows = this.ledger.db
      .prepare(
        `SELECT id,version,definition FROM monitor_cards
      JOIN (SELECT id,max(version) version FROM monitor_cards GROUP BY id) USING(id,version)
      WHERE enabled>=? ORDER BY id`,
      )
      .all(Number(visibleOnly));
    return rows
      .map((r): Revision => {
        // An unreadable row must never take down the status endpoint. Keep
        // the original record intact for recovery, project no values from it.
        try {
          const c: Revision = JSON.parse(String(r.definition));
          if (!c || !Array.isArray(c.missing)) throw new Fault('invalid_card');
          cardSpec(c.spec);
          return c;
        } catch (error) {
          if (!(error instanceof SyntaxError || error instanceof Fault)) throw error;
          if (exporting) throw new Fault('invalid_card', 400);
          return {
            id: String(r.id),
            version: Number(r.version),
            enabled: true,
            missing: [],
            invalid: true,
            spec: { format: 1, name: String(r.id), layouts: {} },
          };
        }
      })
      .filter((c) => visibleOnly || !c.invalid)
      .filter((c) =>
        c.projectId
          ? !this.ledger.removed(c.projectId) && (!actor || projectVisible(this.work, actor, c.projectId))
          : !actor || actor.scope.kind === 'private',
      );
  }
  private find(id: string, version?: number) {
    const row =
      version === undefined
        ? this.ledger.db
            .prepare('SELECT definition FROM monitor_cards WHERE id=? ORDER BY version DESC LIMIT 1')
            .get(id)
        : this.ledger.db
            .prepare('SELECT definition FROM monitor_cards WHERE id=? AND version=?')
            .get(id, version);
    return row ? (JSON.parse(String(row.definition)) as Revision) : undefined;
  }
  exports(actor?: Member) {
    return this.all(false, actor, true).map(portable);
  }
  private access(actor: Member | undefined, projectId?: string, prior?: Revision) {
    if (projectId) this.ledger.project(safeId(projectId));
    if (prior && prior.projectId !== projectId) throw new Fault('card_conflict', 409);
    if (!actor) return;
    if (
      actor.role !== 'bot' ||
      actor.quick ||
      actor.archived ||
      actor.departure ||
      (actor.scope.kind === 'project' ? actor.scope.id : undefined) !== projectId ||
      (prior?.author && prior.author !== actor.id && !(projectId && this.work.canConfigure(actor)))
    )
      throw new Fault('card_scope', 403);
  }
  private save(entry: Revision, actor?: Member) {
    this.ledger.store.transaction(() => {
      this.ledger.db
        .prepare('INSERT INTO monitor_cards VALUES(?,?,?,?)')
        .run(entry.id, entry.version, Number(entry.enabled), JSON.stringify(entry));
      this.ledger.store.append(actor?.sessionId ?? '', {
        type: 'session.monitor',
        kind: 'card',
        target: entry.id,
      });
    });
  }
  private resolver(items: Snapshot[], manage: boolean, actor?: Member) {
    const cache = new Map<string, Source>();
    return (id: string, projectId?: string) => {
      const key = id.startsWith('$') ? id + ':' + (projectId ?? '') : id;
      const prior = cache.get(key);
      if (prior) return prior;
      const item = items.find((m) => m.id === id);
      const source = item
        ? this.data.external(item, manage)
        : this.data.internal(id, manage, actor, projectId);
      if (!source) return;
      if (actor && item && item.kind !== 'gpu' && (actor.scope.kind !== 'private' || actor.role !== 'bot')) {
        source.rows = [];
        source.status = 'restricted';
      }
      cache.set(key, source);
      return source;
    };
  }
  sources(actor?: Member) {
    const items = this.snapshots();
    const get = this.resolver(items, !actor, actor);
    return [...items.map((t) => t.id), '$projects', '$mcp'].map((id) => {
      const { rows, ...source } = get(id)!;
      return { ...source, scope: actor?.scope.kind ?? 'device' };
    });
  }
  importCard(input: unknown, options: ImportOptions) {
    const { actor, projectId } = options;
    const id = safeId(options.id);
    if (!record(input) || typeof input.enabled !== 'boolean' || !!input.projectId !== !!projectId)
      throw new Fault('invalid_card_scope', 400);
    const original = cardSpec(input.spec);
    const missing = new Set<string>();
    const available = this.snapshots();
    const known = new Set(available.map((m) => m.id));
    const spec = mapSources(original, (key) => {
      if (internal(key)) return key;
      const mapped =
        options.targets && Object.hasOwn(options.targets, key) ? safeId(options.targets[key]) : undefined;
      if (!mapped || !known.has(mapped)) {
        missing.add(key);
        return key;
      }
      return mapped;
    });
    const prior = this.find(id);
    this.access(actor, projectId, prior);
    const get = this.resolver(available, !actor, actor);
    evaluate(
      spec,
      (key) => (missing.has(key) ? undefined : get(key, projectId)),
      () => [],
    );
    const state = {
      spec,
      enabled: input.enabled,
      missing: [...missing].sort(),
    };
    if (prior) {
      const { spec, enabled, missing } = prior;
      const equal = digest({ spec, enabled, missing }) === digest(state);
      if (equal || !options.replace)
        return {
          id,
          version: prior.version,
          status: equal ? ('unchanged' as const) : ('skipped' as const),
          missing: prior.missing,
        };
    }
    const version = prior ? prior.version + 1 : positive(input.version);
    this.save({ id, projectId, version, ...state, author: prior?.author ?? actor?.id }, actor);
    return {
      id,
      version,
      status: prior ? ('updated' as const) : ('created' as const),
      missing: state.missing,
    };
  }
  page(items: Snapshot[], manage: boolean) {
    const get = this.resolver(items, manage);
    return this.all(true).map((c) => {
      const base = {
        id: 'card:' + c.id,
        version: c.version,
        icon: c.spec.icon,
        name: c.spec.name,
      };
      try {
        if (c.invalid) throw new Fault('invalid_card');
        const source = (id: string) => (c.missing.includes(id) ? undefined : get(id, c.projectId));
        const view = evaluate(c.spec, source, (id) => this.data.recent(source(id), manage));
        return { ...base, ...view, hash: digest(view.layouts) };
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        return {
          ...base,
          hash: 'invalid',
          layouts: {
            standard: [{ type: 'status' as const, issue: 'invalid' as const }],
          },
          sampledAt: undefined,
          expiresAt: undefined,
        };
      }
    });
  }
  tool(state: State) {
    return localTool(
      'monitor_card',
      'Design custom monitoring displays only. No probe, fee or approval. sources gives IDs, units and freshness; spec gives templates. preview does not save. apply publishes immediately, save stores a new disabled card. Do not change collection settings. Read before editing. See bm-monitor-designer.',
      {
        action: { type: 'string', enum: actions },
        id: {
          type: 'string',
          description: 'Stable custom ID, or builtin:<source> to fork a template.',
        },
        version: {
          type: 'integer',
          description: 'Current version for changes to a saved card.',
        },
        restoreVersion: { type: 'integer' },
        spec: {
          type: 'object',
          description: 'Complete format 1 card. Omit on apply to activate an existing card.',
        },
      },
      ['action'],
      (args) => {
        const actor = this.ledger.actor(state.id);
        if (
          !actor ||
          actor.quick ||
          actor.archived ||
          actor.departure ||
          this.ledger.removedScope(actor.scope) ||
          state.active?.phase !== 'running'
        )
          throw new Fault('stale_turn', 409);
        const action = oneOf(args.action, actions);
        if (action === 'spec') return specification;
        if (action === 'sources') return this.sources(actor);
        const cards = this.all(false, actor);
        if (action === 'list')
          return {
            builtin: this.sources(actor).map((s) => ({
              id: 'builtin:' + s.id,
              name: s.name,
            })),
            custom: cards.map(({ id, version, enabled, spec, projectId, missing }) => ({
              id,
              version,
              enabled,
              name: spec.name,
              projectId,
              missing,
            })),
          };
        const get = this.resolver(this.snapshots(), false, actor);
        const builtin =
          typeof args.id === 'string' && args.id.startsWith('builtin:') ? args.id.slice(8) : undefined;
        const source = builtin ? get(builtin) : undefined;
        const existing =
          args.id !== undefined && !builtin ? cards.find((c) => c.id === safeId(args.id)) : undefined;
        if (builtin && !source) throw new Fault('card_not_found', 404);
        const projectId =
          existing?.projectId ?? (actor.scope.kind === 'project' ? actor.scope.id : undefined);
        const supplied = args.spec !== undefined ? cardSpec(args.spec) : undefined;
        if (action === 'restore' || action === 'disable') {
          if (supplied || builtin) throw new Fault('invalid_card', 400);
        }
        const previous =
          action === 'restore' && existing
            ? this.find(
                existing.id,
                args.restoreVersion === undefined ? existing.version - 1 : positive(args.restoreVersion),
              )
            : undefined;
        if (action === 'restore' && !previous) throw new Fault('card_version_not_found', 404);
        const spec = supplied ?? previous?.spec ?? existing?.spec ?? (source && template(source));
        if (!spec || (action === 'update' && !existing && !source)) throw new Fault('card_not_found', 404);
        const missing = supplied ? [] : ((previous ?? existing)?.missing ?? []);
        const lookup = (id: string) => (missing.includes(id) ? undefined : get(id, projectId));
        if (supplied) {
          const unresolved = targets(spec).filter((t) => !lookup(t));
          if (unresolved.length)
            return {
              valid: false,
              missing: unresolved,
              help: 'Choose IDs from sources.',
            };
        }
        const render = () => evaluate(spec, lookup, (id) => this.data.recent(lookup(id), false));
        if (action === 'read') {
          if (supplied || !(source || existing)) throw new Fault('card_not_found', 404);
          return {
            id: args.id,
            version: existing?.version,
            enabled: existing?.enabled,
            spec,
            missing,
            ...render(),
          };
        }
        if (action === 'preview' || action === 'validate') {
          const view = render();
          return {
            valid: true,
            preview: action === 'preview' ? view : undefined,
            saved: false,
          };
        }
        this.work.directInstruction(actor, state.active.turnId);
        const id =
          args.id !== undefined && !source
            ? safeId(args.id)
            : 'card-' + digest([actor.id, builtin, spec.name]).slice(0, 20);
        const prior = this.find(id);
        this.access(actor, projectId, prior);
        const enabled =
          action === 'disable'
            ? false
            : action === 'apply'
              ? true
              : (previous?.enabled ?? prior?.enabled ?? action === 'update');
        if (
          prior &&
          digest(prior.spec) === digest(spec) &&
          prior.enabled === enabled &&
          digest(prior.missing) === digest(missing)
        )
          return { id, version: prior.version, enabled, status: 'unchanged' };
        if (prior && (!existing || prior.version !== args.version)) throw new Fault('stale_card', 409);
        if (!prior && args.version !== undefined) throw new Fault('stale_card', 409);
        if (action !== 'disable' && action !== 'restore') render();
        const version = (prior?.version ?? 0) + 1;
        this.save(
          {
            id,
            version,
            spec,
            projectId,
            enabled,
            missing,
            author: prior?.author ?? actor.id,
            copiedFrom: builtin ?? prior?.copiedFrom,
          },
          actor,
        );
        return {
          id,
          version,
          enabled,
          status: enabled ? 'applied' : action === 'disable' ? 'disabled' : 'saved',
          missing,
        };
      },
    );
  }
}
