import { MonitorCards } from './cards.ts';
import type { Provider, ServiceReading, SpeechPlan } from './accounts.ts';
import { randomBytes } from 'node:crypto';
import { digest, Fault, record, safeId, type Dict } from '../common.ts';
import type { Peer } from '../devices.ts';
import type { Ref } from '../commands.ts';
import type { State } from '../store.ts';
import type { WorkService } from '../work/service.ts';
import { fields, localId, oneOf } from '../work/model.ts';
import { localTool } from '../work/tools.ts';
import { projectSample, trackInactivity, type Binding, type PublicSample } from './gpu.ts';
import type { Probe, Reading, Target } from './probes.ts';

type HostUsage = () => { workerLimit: number; occupied: number; waiting: number };
type Preferences = { interval: number; notify: boolean; paused: boolean };
// An omitted root inherits the operator's default. null is an explicit unbind.
type Workspace = { key: string; selfRegister: boolean; root?: string | null; version: string };
type Config = {
  projectIds?: string[];
  workspaces?: Workspace[];
  revision: string;
  settings?: Preferences;
  updatedAt: number;
  incident: boolean;
};
type Proposal = {
  id: string;
  target: string;
  revision: string;
  sessionId: string;
  ref: Ref;
  at: number;
  interval: number;
  notify: boolean;
  paused?: boolean;
};
type Check = {
  due: number;
  failures: number;
  pending?: AbortController;
  at?: number;
  expiresAt?: number;
  reading?: Reading;
  issue?: 'service' | 'http' | 'timeout' | 'unavailable' | 'stale';
};
const revision = () => randomBytes(12).toString('hex');
const personal = (key: string) => key.startsWith('private:');
const registrationRevision = (config: Config, key: string, w?: Workspace) => digest([config.revision, key, w?.version]);
const day = 24 * 3600_000;
function intervals(t: Target) {
  if (t.kind === 'service') return t.provider === 'doubao' ? [300, 900, 3600, 86400] : [300, 900, 3600];
  if (t.kind === 'host') return [15, 30, 60, 300];
  if (t.kind === 'gpu') return [15, 30, 60, 300, 900, 3600];
  return [30, 60, 300, 900, 3600];
}
function preferences(target: Target, data: Dict): Preferences {
  const { interval, notify, paused } = data;
  if (
    typeof interval !== 'number' ||
    !intervals(target).includes(interval) ||
    typeof notify !== 'boolean' ||
    typeof paused !== 'boolean'
  )
    throw new Fault('invalid_monitor_settings', 400);
  return { interval, notify, paused };
}
function descriptor(t: Target) {
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    intervals: intervals(t),
    hostname: t.kind === 'https' ? new URL(t.url).hostname : undefined,
    provider: t.kind === 'service' ? t.provider : undefined,
    remote: t.kind === 'gpu' && !!t.ssh,
    snapshot: t.kind === 'gpu' && !!t.snapshot,
  };
}

// The authoring surface holds only preferences against server-owned targets.
// Readings are short-lived and shared across devices. Only config changes and
// incident edges enter the journal, never the periodic samples themselves.
export class Monitors {
  readonly cards: MonitorCards;
  private readonly work: WorkService;
  private readonly clock: () => number;
  private readonly probe: Probe;
  private readonly targets = new Map<string, Target>();
  private readonly checks = new Map<string, Check>();
  private active = true;
  private watchingUntil = 0;
  private scheduler?: {
    limit: number;
    revision: string;
    usage: HostUsage;
    apply(limit: number): void;
  };

  configureConcurrency(initial: number, usage: HostUsage, apply: (limit: number) => void) {
    const saved = this.store.db.prepare("SELECT value FROM meta WHERE key='host_limit'").get();
    const config = saved ? JSON.parse(String(saved.value)) : { limit: initial, revision: revision() };
    if (!Number.isSafeInteger(config.limit) || config.limit < 1 || typeof config.revision !== 'string')
      throw new Fault('invalid_host_limit', 400);
    this.scheduler = { limit: config.limit, revision: config.revision, usage, apply };
    return this.scheduler.limit;
  }

  private get store() {
    return this.work.ledger.store;
  }
  constructor(work: WorkService, targets: Target[], probe: Probe, clock: () => number) {
    this.work = work;
    if (work.connections) work.connections.onMonitorChange = (provider) => this.invalidate(provider);
    this.probe = probe;
    this.clock = clock;
    this.targets.set('host', { id: 'host', kind: 'host', name: '服务器' });
    for (const t of targets) this.targets.set(t.id, t);
    if (work.connections && !targets.some(t => t.kind === 'service' && t.provider === 'doubao-search')) {
      let id = 'doubao-search';
      while (this.targets.has(id)) id += '-cn';
      this.targets.set(id, {id, kind:'service', provider:'doubao-search', name:'豆包搜索'});
    }
    const { db } = this.store;
    db.exec(`
      CREATE TABLE IF NOT EXISTS monitor_config(id TEXT PRIMARY KEY, signature TEXT NOT NULL, data TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS monitor_proposals(id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
    `);
    this.cards = new MonitorCards(work, () => Array.from(this.targets.values())
      .filter(t => t.kind !== 'service' || t.provider !== 'doubao-search' || this.work.connections?.hasSearch)
      .map(t => this.describe(t, { manage:false })), clock);
    this.store.transaction(() => {
      for (const row of db.prepare('SELECT * FROM monitor_config').all()) {
        const id = String(row.id),
          t = this.targets.get(id);
        // A changed destination requires fresh consent, even if its ID was reused.
        if (t && row.signature === digest(t)) continue;
        this.cards.data.clear(id);
        this.alert(id, 'closed');
        db.prepare('DELETE FROM monitor_config WHERE id=?').run(id);
      }
      for (const t of this.targets.values()) {
        const original: Config = {
          revision: revision(),
          updatedAt: clock(),
          incident: false,
          settings: t.kind === 'host' ? { interval: 15, notify: false, paused: false } : undefined,
        };
        db.prepare('INSERT OR IGNORE INTO monitor_config VALUES(?,?,?)').run(
          t.id,
          digest(t),
          JSON.stringify(original),
        );
      }
    });
  }
  private config(id: string): Config {
    const row = this.store.db.prepare('SELECT data FROM monitor_config WHERE id=?').get(id);
    if (!row) throw new Fault('unknown_monitor', 404);
    return JSON.parse(String(row.data));
  }
  private save(id: string, config: Config) {
    this.store.db.prepare('UPDATE monitor_config SET data=? WHERE id=?').run(JSON.stringify(config), id);
  }
  private alert(id: string, reason: 'unavailable' | 'recovered' | 'closed') {
    this.store.append('', { type: 'inbox.monitor', target: id, reason });
  }
  private drafts() {
    return this.store.db
      .prepare('SELECT data FROM monitor_proposals WHERE at>? ORDER BY at DESC LIMIT 128')
      .all(this.clock() - day)
      .map((row): Proposal => JSON.parse(String(row.data)))
      .filter(
        (p) =>
          this.targets.has(p.target) &&
          this.config(p.target).revision === p.revision &&
          this.work.messages.sourceCurrent(p.sessionId, p.ref),
      );
  }
  jobBindings?: () => Binding[];
  jobNode(key:string,id:string,host:string) {
    const target=this.targets.get(id);
    if (target?.kind!=='gpu'||target.ssh!==host) return;
    const c=this.config(id);
    const w = c.workspaces?.find(w => w.key === key);
    if (!c.settings || c.settings.paused) return;
    if (personal(key) ? w?.root : c.projectIds?.includes(key) && w?.root !== null)
      return { name: target.name, revision: w?.version ?? c.revision };
  }
  get hasSshNodes() {
    return Array.from(this.targets.values()).some(t => t.kind === 'gpu' && t.ssh);
  }
  registeredNodes() {
    return Array.from(this.targets.values()).flatMap(t => {
      if (t.kind !== 'gpu' || !t.ssh) return [];
      const host = t.ssh;
      return (this.config(t.id).workspaces ?? []).flatMap(w =>
        w.root ? [{ nodeId: t.id, host, projectId: w.key, root: w.root }] : []);
    });
  }
  registrationNodes(key: string) {
    return Array.from(this.targets.values()).flatMap(t => {
      if (t.kind !== 'gpu' || !t.ssh) return [];
      const c = this.config(t.id);
      const w = c.workspaces?.find(w => w.key === key);
      if (!c.settings || c.settings.paused || (!personal(key) && !w?.selfRegister)) return [];
      return [{ nodeId: t.id, name: t.name, host: t.ssh, revision: registrationRevision(c, key, w) }];
    });
  }
  registerRoot(key: string, nodeId: string, expected: string, root: string | null, session: string) {
    this.store.transaction(() => {
      const c = this.config(nodeId);
      const w = c.workspaces?.find(w => w.key === key);
      if ((!personal(key) && !w?.selfRegister) || !c.settings || c.settings.paused)
        throw new Fault('remote_registration_disabled', 403);
      if (w?.root === root) return;
      if (registrationRevision(c, key, w) !== expected) throw new Fault('remote_registration_changed', 409);
      // Rotate only this workspace's file and launch grants. A later change back
      // to the old path must not resurrect approvals made for that path.
      if (w) {
        w.root = root;
        w.version = revision();
      } else {
        (c.workspaces ??= []).push({ key, selfRegister: true, root, version: revision() });
      }
      this.save(nodeId, { ...c, updatedAt: this.clock() });
      this.store.append(session, {
        type: 'session.monitor', kind: root === null ? 'workspace_unbound' : 'workspace', target: nodeId,
        ...(!personal(key) && { projectId: key }),
      });
    });
  }
  speechProbe?: (signal: AbortSignal) => Promise<ServiceReading>;
  invalidate(provider: Provider) {
    for (const t of this.targets.values()) {
      if (t.kind !== 'service' || t.provider !== provider) continue;
      this.checks.get(t.id)?.pending?.abort();
      this.checks.delete(t.id);
      this.cards.data.clear(t.id);
    }
  }
  private describe(t: Target, device?: { manage: boolean; projectId?: string; jobs?: Binding[] }) {
    const { settings, revision, updatedAt, projectIds, workspaces } = this.config(t.id);
    const projects = device?.manage ? (workspaces ?? []).filter(w => !personal(w.key)) : undefined;
    const roots = projects && t.kind === 'gpu' && t.ssh
      ? this.work.jobs?.nodeRoots(t.id, t.ssh, projects) : undefined;
    const check = this.checks.get(t.id);
    const expired = check?.expiresAt !== undefined && check.expiresAt <= this.clock();
    const raw = expired ? undefined : check?.reading;
    let reading: Exclude<Reading, { kind: 'gpu' }> | PublicSample | undefined;
    if (raw?.kind !== 'gpu') reading = raw;
    else if (t.kind === 'gpu') {
      const host = t.ssh ?? (t.snapshot ? t.id : 'local');
      reading = projectSample(raw, this.work, host, device?.projectId, device?.jobs, !!device && !device.projectId);
    }
    if (reading?.kind === 'service') {
      reading = this.work.connections?.observations(reading) ?? reading;
      if (!device?.manage) reading = { kind: 'service', provider: reading.provider, state: reading.state };
    }
    return {
      ...descriptor(t),
      // This list gates registered node operations only, never the shared GPU view.
      projectIds: device && t.kind === 'gpu'
        ? (projectIds ?? []).filter(id => !this.work.ledger.removed(id))
        : undefined,
      nodeProjects: roots?.map(r => r.projectId),
      nodeWorkspaces: roots && {
        roots,
        selfRegister: (projects ?? []).filter(w => w.selfRegister && !this.work.ledger.removed(w.key)).map(w => w.key),
      },
      settings,
      revision,
      updatedAt,
      at: check?.at,
      nextAt: check?.due,
      checking: !!check?.pending,
      expiresAt: check?.expiresAt,
      issue: expired ? ('stale' as const) : check?.issue,
      reading,
    };
  }
  page(peer: Peer, includeServices = true, projectId?: string) {
    if (projectId !== undefined) this.work.ledger.project(projectId);
    const targets = Array.from(this.targets.values()).filter((t) => {
      if (t.kind === "service" && t.provider === "doubao-search" && !this.work.connections?.hasSearch) return false;
      if (projectId === undefined) return includeServices || t.kind !== 'service';
      return t.kind === 'gpu';
    });
    const jobs = targets.some(t => t.kind === 'gpu') ? this.jobBindings?.() : undefined;
    this.watchingUntil = this.clock() + 60_000;
    this.tick();
    const items = targets.map(t => this.describe(t, { manage: peer.manage, projectId, jobs }));
    return {
      version: 1 as const,
      now: this.clock(),
      manage: peer.manage,
      ...(projectId === undefined && this.scheduler && {
        concurrency: { limit: this.scheduler.limit, revision: this.scheduler.revision, ...this.scheduler.usage() },
      }),
      items,
      cards: projectId === undefined && includeServices ? this.cards.page(items, peer.manage) : undefined,
      proposals: peer.manage && !projectId
        ? this.drafts().filter((p) => includeServices || this.targets.get(p.target)?.kind !== 'service')
        : [],
    };
  }

  async refreshSpeechBill(peer: Peer, data: unknown, refresh: () => Promise<SpeechPlan | undefined>) {
    if (!peer.manage) throw new Fault('device_admin_required', 403);
    fields(data, ['id', 'kind', 'target', 'revision']);
    const id = safeId(data.target);
    const check = this.checks.get(id);
    const cfg = this.config(id);
    if (!cfg.settings || cfg.settings.paused || data.revision !== cfg.revision ||
        check?.reading?.kind !== 'service' || check.reading.provider !== 'doubao' || !check.reading.speechPlan)
      throw new Fault('stale_monitor', 409);
    const plan = await refresh();
    if (check !== this.checks.get(id) || !plan) throw new Fault('stale_monitor', 409);
    // Updating the bill must not renew a health check or start another voice session.
    check.reading = { ...check.reading, speechPlan: plan };
    this.cards.data.recordBill(id, plan);
    return { ok: true };
  }

  command(peer: Peer, data: unknown) {
    if (!peer.manage) throw new Fault('device_admin_required', 403);
    const concurrency = record(data) && data.kind === 'concurrency';
    fields(data, concurrency ? ['id', 'kind', 'revision', 'limit'] :
      ['id', 'kind', 'target', 'revision', 'interval', 'notify', 'paused', 'proposalId', 'projectIds', 'selfRegister']);
    const id = safeId(data.id);
    if (/^(dispatch|tool|halt|retire|notice|rule)_/.test(id)) throw new Fault('reserved_command_id', 400);
    const hash = digest(['monitor', peer.id, data]);
    if (concurrency && this.scheduler) {
      const scheduler = this.scheduler, limit = data.limit;
      if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)
        throw new Fault('invalid_host_limit', 400);
      const next = this.store.transaction(() => {
        if (this.store.reserve(id, '', hash)) return;
        if (scheduler.revision !== data.revision) throw new Fault('stale_monitor', 409);
        const version = limit !== scheduler.limit ? revision() : undefined;
        if (version) {
          this.store.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('host_limit',?)")
            .run(JSON.stringify({ limit, revision: version }));
          this.store.append('', { type: 'session.monitor', kind: 'concurrency', limit }, 'user');
        }
        this.store.finish(id, { value: { id, sessionId: '' } });
        return version;
      });
      if (next) {
        scheduler.limit = limit;
        scheduler.revision = next;
        scheduler.apply(limit);
      }
      return { ok: true };
    }
    const kind = oneOf(data.kind, ['save', 'remove', 'dismiss'] as const);
    const target = safeId(data.target);
    const t = this.targets.get(target);
    if (!t) throw new Fault('unknown_monitor', 404);
    const changed = this.store.transaction(() => {
      if (this.store.reserve(id, '', hash)) return false;
      const before = this.config(target);
      if (data.revision !== before.revision) throw new Fault('stale_monitor', 409);
      const proposal =
        data.proposalId === undefined
          ? undefined
          : this.drafts().find((p) => p.id === data.proposalId && p.target === target);
      if ((data.proposalId !== undefined || kind === 'dismiss') && !proposal)
        throw new Fault('expired_monitor_proposal', 409);
      if (kind === 'remove' && (!before.settings || t.kind === 'host' || proposal))
        throw new Fault('invalid_monitor_settings', 400);
      let projectIds = before.projectIds;
      if (data.projectIds !== undefined) {
        if (proposal || t.kind !== 'gpu' || kind !== 'save' || !Array.isArray(data.projectIds) || data.projectIds.length > 128)
          throw new Fault('invalid_monitor_settings', 400);
        projectIds = [...new Set(data.projectIds.map((p: unknown) => this.work.ledger.project(safeId(p)).id))];
      }
      if (data.selfRegister !== undefined && (
        proposal || kind !== 'save' || t.kind !== 'gpu' || !t.ssh || !Array.isArray(data.selfRegister) ||
        data.selfRegister.length > 128 || data.selfRegister.some(p => !projectIds?.includes(safeId(p)))
      )) throw new Fault('invalid_monitor_settings', 400);
      const selfRegister = data.selfRegister as string[] | undefined;
      if (proposal) this.store.db.prepare('DELETE FROM monitor_proposals WHERE id=?').run(proposal.id);
      if (kind !== 'dismiss') {
        const settings = kind === 'save' ? preferences(t, data) : undefined;
        const reset = !settings?.notify || settings.paused;
        // Legacy GPU visibility is never consent to let Bots choose a root.
        // Older clients and monitor proposals do not edit this opt-in.
        const workspaces: Workspace[] | undefined = settings && t.kind === 'gpu' && t.ssh ? (projectIds ?? []).map(projectId => {
          const old = before.workspaces?.find(w => w.key === projectId);
          const retained = !settings.paused && !before.settings?.paused && before.projectIds?.includes(projectId);
          return {
            key: projectId,
            selfRegister: selfRegister?.includes(projectId) ?? old?.selfRegister ?? false,
            root: old?.root,
            version: retained ? old?.version ?? before.revision : revision(),
          };
        }) : undefined;
        // Toggling access must not silently restore a default the Bot unbound.
        for (const old of before.workspaces ?? []) {
          if (personal(old.key))
            workspaces?.push(settings?.paused ? { ...old, version: revision() } : old);
          else if (old.root === null && !projectIds?.includes(old.key) && !this.work.ledger.removed(old.key))
            workspaces?.push({ ...old, selfRegister: false });
        }
        if (reset && before.settings?.notify) this.alert(target, 'closed');
        this.save(target, {
          settings,
          projectIds: settings ? projectIds : undefined,
          workspaces,
          revision: revision(),
          updatedAt: this.clock(),
          incident: !reset && before.incident,
        });
      }
      this.store.append(proposal?.sessionId ?? '', { type: 'session.monitor', kind, target }, 'user');
      this.store.finish(id, { value: { id, sessionId: '' } });
      return true;
    });
    if (changed && kind !== 'dismiss') {
      this.checks.get(target)?.pending?.abort();
      this.checks.delete(target);
      if (kind === 'remove') this.cards.data.clear(target);
      this.tick();
    }
    return { ok: true };
  }

  // Scheduling visibility is shared. Never return another project's task
  // contents, process IDs, routing IDs, credentials or operational permissions.
  gpuTools(state: State) {
    const nodes = [...this.targets.values()].filter(t => t.kind === 'gpu');
    if (!nodes.length) return [];
    return [localTool('gpu_usage',
      'Read shared GPU samples before scheduling experiments. Shows node, GPU index, utilization and per-process user, VRAM (MiB and percent of this card) and elapsed seconds at sample time. Processes appear under activities for attributed projects or Global Bots, otherwise unlinked. A sample does not reserve a GPU or authorize launching or stopping work.',
      {}, [], () => {
        const actor = this.work.ledger.actor(state.id);
        if (state.active?.phase !== 'running' || !actor || actor.quick || actor.archived ||
            actor.departure || this.work.ledger.removedScope(actor.scope)) throw new Fault('stale_turn',409);
        const jobs = this.jobBindings?.();
        return nodes.flatMap(t => {
          const m = this.describe(t, { manage:false, jobs });
          if (!m.settings) return [];
          const sample = m.reading?.kind === 'gpu' ? m.reading : undefined;
          return [{
            node: t.name, sampledAt: sample?.sampledAt,
            status: m.settings.paused ? 'paused' : m.issue ?? (sample ? 'ok' : 'pending'),
            cards: sample?.cards.map(c => ({
              index: c.index, name: c.name, load: c.load, utilization: c.utilization,
              usedMiB: c.usedMiB, totalMiB: c.totalMiB, accounts: c.accounts, unlinked: c.unlinked,
              activities: c.activities?.map(a => ({
                project: a.project, bot: a.owner, global: !a.projectId, number: a.number, processes: a.processes,
                title: (actor.scope.kind === 'project' && a.projectId === actor.scope.id) ||
                  (!a.projectId && a.ownerId === actor.scope.id) ? a.title : undefined,
              })),
            })),
          }];
        });
      })];
  }

  // Available to resident assistants only for turns with current, delivered
  // human input. The tool cannot test or install a destination by itself.
  tools(state: State) {
    const inputs = () => {
      const turn = state.active;
      if (!turn || turn.phase !== 'running') throw new Fault('stale_turn', 409);
      const refs = this.work.messages.deliveredInputs(state.id, turn.turnId);
      if (!refs.length) throw new Fault('human_input_required', 403);
      return refs;
    };
    const list = localTool(
      'monitor_list',
      'On a human monitoring request, list approved targets, current status and available intervals in seconds. Use gpu_usage when available for per-card users and tasks. No credentials.',
      {},
      [],
      () => {
        const refs = inputs();
        this.watchingUntil = this.clock() + 60_000;
        this.tick();
        return { refs, items: Array.from(this.targets.values()).filter(t =>
          t.kind !== 'service' || t.provider !== 'doubao-search' || this.work.connections?.hasSearch).map(t => this.describe(t)) };
      },
    );
    return [
      list,
      localTool(
        'monitor_propose',
        'Draft a new monitor or change settings for an approved target from monitor_list, including the server. Use the exact human message ID from refs. Preserve settings the user did not mention. A human manager must confirm this draft. Never claim it took effect.',
        {
          target: { type: 'string' },
          interval: { type: 'integer' },
          notify: { type: 'boolean' },
          paused: { type: 'boolean', description: 'True to pause, false to resume. Omit to preserve.' },
          messageId: { type: 'string' },
        },
        ['target', 'interval', 'notify', 'messageId'],
        (args) => {
          const ref = inputs().find((r) => r.messageId === args.messageId);
          if (!ref) throw new Fault('invalid_source', 409);
          const target = safeId(args.target),
            t = this.targets.get(target);
          if (!t) throw new Fault('unknown_monitor', 404);
          const cfg = this.config(target);
          const { interval, notify, paused } = preferences(t, {
            paused: cfg.settings?.paused ?? false,
            ...args,
          });
          if (!cfg.settings && paused) throw new Fault('invalid_monitor_settings', 400);
          if (
            cfg.settings &&
            cfg.settings.interval === interval &&
            cfg.settings.notify === notify &&
            cfg.settings.paused === paused
          )
            return { unchanged: true, awaitingHumanConfirmation: false };
          const id = localId('monitor', state.id, ref, target, cfg.revision);
          const p: Proposal = {
            id,
            target,
            revision: cfg.revision,
            ref,
            sessionId: state.id,
            at: this.clock(),
            interval,
            notify,
            paused,
          };
          this.store.transaction(() => {
            const { db } = this.store;
            db.prepare('DELETE FROM monitor_proposals WHERE at<=?').run(this.clock() - day);
            if (
              !db
                .prepare('INSERT OR IGNORE INTO monitor_proposals VALUES(?,?,?)')
                .run(id, p.at, JSON.stringify(p)).changes
            ) {
              const old = this.drafts().find((d) => d.id === id);
              if (old?.interval !== interval || old.notify !== notify || !!old.paused !== paused)
                throw new Fault('monitor_proposal_conflict', 409);
              return;
            }
            if (Number(db.prepare('SELECT count(*) AS n FROM monitor_proposals').get()!.n) > 128)
              throw new Fault('monitor_proposals_full', 409);
            this.store.append(state.id, { type: 'session.monitor', kind: 'proposal', target });
          });
          return { id, awaitingHumanConfirmation: true };
        },
      ),
    ];
  }

  tick() {
    if (!this.active) return;
    const now = this.clock();
    let free = 4 - [...this.checks.values()].filter((c) => c.pending).length;
    for (const [id, t] of this.targets) {
      if (!free) break;
      let check = this.checks.get(id);
      if (check && (check.pending || check.due > now)) continue;
      const { settings } = this.config(id);
      if (
        !settings ||
        settings.paused ||
        (t.kind === 'host' && this.watchingUntil <= now && !settings.notify)
      )
        continue;
      check = { ...check, due: now, failures: check?.failures ?? 0, pending: new AbortController() };
      this.checks.set(id, check);
      free--;
      void this.sample(t, check, settings);
    }
  }
  private async sample(t: Target, check: Check, settings: Preferences) {
    const signal = AbortSignal.any([
      check.pending!.signal,
      AbortSignal.timeout(t.kind === 'service' ? 24000 : t.kind === 'gpu' ? 20_000 : 5000),
    ]);
    let reading: Reading | undefined, issue: Check['issue'];
    try {
      if (t.kind === 'service') {
        reading = await (t.provider === 'doubao'
          ? this.speechProbe?.(signal)
          : this.work.connections?.probe(t.provider, signal));
        if (!reading) throw new Fault('service_unconfigured');
        if (reading.state !== 'verified' && reading.state !== 'busy') issue = 'service';
      } else if (t.kind === 'gpu' && !t.snapshot) {
        const jobs = this.jobBindings?.() ?? [];
        reading = await this.probe(t, signal, jobs);
        if (reading.kind === 'gpu' && !t.ssh) {
          reading.localTurns = new Map();
          for (const job of jobs)
            if (job.host === 'local' && job.turnId) reading.localTurns.set(job.pid, job.turnId);
        }
      } else reading = await this.probe(t, signal);
      signal.throwIfAborted();
    } catch {
      issue = signal.aborted ? 'timeout' : 'unavailable';
      reading = undefined;
    }
    // A pause, edit, removal or shutdown invalidates in-flight checks.
    if (!this.active || this.checks.get(t.id) !== check) return;
    const at = this.clock();
    // An active speech session preempts the health probe. It is not a
    // measurement. Keep a valid sample's original time and expiry, and
    // retry the deferred check without waiting for the whole billing interval.
    if (reading?.kind === 'service' && reading.state === 'busy') {
      const due = at + 30_000;
      const prior = check.reading;
      if (prior?.kind === 'service' && prior.state !== 'busy' && check.expiresAt && check.expiresAt > at)
        this.checks.set(t.id, {...check, pending:undefined, due});
      else this.checks.set(t.id, {at, due, failures:check.failures, reading, expiresAt:due+5000});
      return;
    }
    const sampled = reading?.kind === 'gpu' ? reading.sampledAt : at;
    const expiresAt = sampled + (t.kind==='service' && t.provider==='doubao' && settings.interval===86400
      ? 86_400_000 : settings.interval * 2000 + 5000);
    if (reading?.kind === 'https' && reading.status >= 400) issue = 'http';
    if (sampled > at + 5000 || expiresAt <= at) {
      reading = undefined;
      issue = 'stale';
    }
    if (reading?.kind === 'gpu')
      trackInactivity(reading, check.reading?.kind === 'gpu' && check.expiresAt && check.expiresAt > at ? check.reading : undefined);
    const failures = issue ? check.failures + 1 : 0;
    const due = at + settings.interval * 1000 * 2 ** Math.min(2, Math.max(0, failures - 1));
    this.checks.set(t.id, { at, failures, due, expiresAt: reading ? expiresAt : undefined, reading, issue });
    if (reading) this.cards.data.record(this.describe(t, { manage:true }));
    if (!settings.notify) return;
    const config = this.config(t.id);
    // Observed tool failures affect alerts, not the probe backoff or subsequent live observations.
    const incident =
      !!issue ||
      (reading?.kind === 'service' && this.work.connections?.observations(reading).state === 'partial');
    if (config.incident === incident) return;
    this.store.transaction(() => {
      this.save(t.id, { ...config, incident });
      this.alert(t.id, incident ? 'unavailable' : 'recovered');
    });
  }
  close() {
    this.active = false;
    for (const check of this.checks.values()) check.pending?.abort();
    this.checks.clear();
  }
}
