import { digest, Fault, record, safeId, type Dict } from './common.ts';
import { registrations, type NativePolicy } from './codex/host.ts';
import { fields, type Member, type Scope } from './work/model.ts';
import type { WorkService } from './work/service.ts';
import { ordinaryAccess, projectRun, needsHuman, type Approval } from './work/approval.ts';
import { administrator, type Devices } from './devices.ts';

const defaults = { write: true, web: true, memory: true, subagents: true, apps: false };
export type NativeLimits = Partial<Record<keyof typeof defaults | 'extensions', boolean>>;
type Review = 'auto' | 'manual' | 'sandbox';
type Flags = Record<string, boolean>;
type Target = { path: string[]; session: string; scope?: Scope; quick?: true };

export function nativeLimits(env: NodeJS.ProcessEnv): NativeLimits {
  const enabled = (key: string) => {
    if (!['0', '1', undefined].includes(env[key])) throw new Fault('invalid_harness_limit');
    return env[key] !== '0';
  };
  return {
    write: enabled('BOTMELD_WORKSPACE_WRITE'),
    web: enabled('BOTMELD_WEB_SEARCH'),
    memory: enabled('BOTMELD_NATIVE_MEMORY'),
    subagents: enabled('BOTMELD_NATIVE_SUBAGENTS'),
    apps: enabled('BOTMELD_NATIVE_APPS'),
    extensions: enabled('BOTMELD_NATIVE_EXTENSIONS'),
  };
}

function target(m: Member): Target {
  const path = ['global'];
  if (m.scope.kind === 'project') path.push('project:' + m.scope.id);
  else if (m.scope.id !== m.id) path.push('member:' + m.scope.id);
  path.push('member:' + m.id);
  return { path, session: m.sessionId, scope: m.scope, quick: m.quick };
}

// Server policy can only be narrowed further down the tree. The private
// worker's owner is its workspace, independent of the creator or appearance.
export class Harness {
  private readonly work: WorkService;
  private readonly limits: NativeLimits;
  private readonly writable: (scope: Scope) => boolean;
  private readonly fixed?: 'never' | 'on-request' | 'untrusted';
  private readonly devices?: Devices;
  private readonly ownerReview: boolean;
  constructor(
    work: WorkService,
    limits: NativeLimits,
    writable: (scope: Scope) => boolean,
    fixed?: 'never' | 'on-request' | 'untrusted',
    devices?: Devices,
    ownerReview = false,
  ) {
    this.ownerReview = ownerReview;
    this.devices = devices;
    this.fixed = fixed;
    this.work = work;
    this.limits = limits;
    this.writable = writable;
    work.ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS native_settings(scope TEXT PRIMARY KEY, flags TEXT NOT NULL, revision INTEGER NOT NULL) STRICT',
    );
  }

  resolve(input: Dict): Target {
    const { ledger } = this.work;
    if (input.memberId !== undefined) {
      if (input.projectId !== undefined) throw new Fault('invalid_scope', 400);
      return target(ledger.member(safeId(input.memberId)));
    }
    if (input.projectId !== undefined) {
      const p = ledger.project(safeId(input.projectId));
      return {
        path: ['global', 'project:' + p.id],
        session: ledger.bot(p.coordinatorId).sessionId,
        scope: { kind: 'project', id: p.id },
      };
    }
    return { path: ['global'], session: 'server' };
  }

  private review(): Review {
    if (this.fixed) return this.fixed === 'never' ? 'sandbox' : 'manual';
    const saved = this.work.ledger.db.prepare("SELECT flags FROM native_settings WHERE scope='review'").get();
    return saved ? JSON.parse(String(saved.flags)).mode : 'auto';
  }

  // A shared writer must not widen permission to escape the original sandbox.
  approval(writable: boolean, shared: boolean) {
    const mode = writable && !shared ? this.review() : 'sandbox';
    return {
      approvalPolicy: mode === 'sandbox' ? ('never' as const) : (this.fixed ?? ('on-request' as const)),
      reviewer: mode === 'auto' ? ('auto_review' as const) : ('user' as const),
    };
  }

  private view(t: Target, includeCodex = true) {
    const { db } = this.work.ledger;
    const rows = t.path.map((scope) => {
      const row = db.prepare('SELECT * FROM native_settings WHERE scope=?').get(scope);
      return {
        scope,
        revision: Number(row?.revision ?? 0),
        flags: (row ? JSON.parse(String(row.flags)) : {}) as Flags,
      };
    });
    const current = rows.at(-1)!;
    const allowWrite = !t.scope || this.writable(t.scope);
    const setting = (key: string, initial: boolean, ceiling: boolean) => {
      const parent = rows
        .slice(0, -1)
        .find((row) => !(row.flags[key] ?? (row.scope === 'global' ? initial : true)));
      const allowed = ceiling && !parent;
      const inherited = current.scope === 'global' ? initial : true;
      return {
        key,
        allowed,
        blockedBy: !ceiling ? 'server' : parent?.scope,
        inherited,
        enabled: allowed && (current.flags[key] ?? inherited),
        custom: current.flags[key] !== undefined,
      };
    };
    const flag = (key: keyof typeof defaults, ceiling = true) =>
      setting(key, defaults[key], ceiling && this.limits[key] !== false);
    const write = flag('write', allowWrite);
    if (!allowWrite) write.blockedBy = 'directory';
    const external = !t.quick;
    const restrict = <T extends typeof write>(item: T) => ({
      ...item,
      enabled: write.enabled && item.enabled,
      blockedBy: t.quick ? 'independent' : item.blockedBy,
    });
    const items = [
      write,
      flag('web'),
      flag('memory', !t.quick),
      flag('subagents'),
      restrict(flag('apps', external)),
    ];
    const extensions = (includeCodex ? registrations() : []).map((ext) => ({
      ...restrict(setting(ext.id, false, external && this.limits.extensions !== false && ext.enabled)),
      ...(!ext.enabled && { blockedBy: 'registration' }),
      name: ext.name,
      group: ext.group,
    }));
    const review = this.review();
    return {
      review,
      reviewLocked: !!this.fixed,
      version: digest([rows, items, extensions, review, this.fixed]),
      items,
      extensions,
      custom: Object.keys(current.flags).length > 0,
    };
  }

  // Managed defaults are not injected into direct sessions. A manager's
  // explicit denial is still a ceiling. An unmodified personal environment
  // cannot guarantee a restricted tool subset, so refuse it in that case.
  permitsOriginal(projectId: string, member?: Member) {
    if (Object.values(this.limits).includes(false)) return false;
    const path = member ? target(member).path : this.resolve({ projectId }).path;
    const read = this.work.ledger.db.prepare('SELECT flags FROM native_settings WHERE scope=?');
    return path.every((scope) => {
      const row = read.get(scope);
      return !row || !Object.values(JSON.parse(String(row.flags))).includes(false);
    });
  }

  // An additional directory has its own write ceiling. Never enable native
  // shell writes in the primary directory to make its file tool writable.
  additionalWrite(m: Member) {
    return this.view({...target(m), scope:undefined},false).items[0]!.enabled;
  }

  effective(m: Member): NativePolicy {
    const { items, extensions } = this.view(target(m), !m.provider);
    return {
      ...defaults,
      ...Object.fromEntries(items.map((i) => [i.key, i.enabled])),
      extensions: extensions.filter((x) => x.enabled).map((x) => x.key),
    };
  }

  // A project trust decision expires on a folder/permission change, even if a
  // different repository later reuses the same path. Keep a revision on revoke.
  private trust(project: string) {
    const db = this.work.ledger.db;
    const row = db.prepare('SELECT flags,revision FROM native_settings WHERE scope=?').get('commands:' + project);
    const grant = row && JSON.parse(String(row.flags));
    const directory = this.work.files.repositories.directories.revision(project);
    const version = digest([project, directory, row?.revision]);
    const enabled = !!(grant?.peer?.manage && grant.directory === directory && this.devices?.current(grant.peer));
    return { directory, version, enabled };
  }
  setCommandTrust(project: string, version: string, enabled: boolean, device?: string) {
    const peer = device === 'server' ? administrator : device && this.devices?.device(device);
    if (!peer || !peer.manage) throw new Fault('device_admin_required', 403);
    const t = this.resolve({ projectId: project });
    const current = this.trust(project);
    if (version !== current.version) throw new Fault('stale_settings', 409);
    if (enabled && (this.review() !== 'auto' || !this.view(t, false).items[0]!.enabled))
      throw new Fault('native_capability_denied', 403);
    const { id, manage, owner, permissionRevision } = peer;
    const grant = enabled ? { peer: { id, manage, owner, permissionRevision }, directory: current.directory } : {};
    const scope = 'commands:' + project;
    const { db, store } = this.work.ledger;
    store.transaction(() => {
      db.prepare('INSERT INTO native_settings VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1')
        .run(scope, JSON.stringify(grant));
      store.append(t.session, { type: 'session.harness', scope, enabled, deviceId: id }, 'user');
    });
  }
  accountReview() {
    return this.ownerReview && this.review() === 'auto';
  }
  // A detached process has no approval channel. Never infer permission from a one-shot approval.
  allowsJob(worker: Member, owner: Member, localCommand?: string) {
    if (this.review() !== 'auto' || worker.scope.kind !== 'project' ||
        ![worker,owner].every(m => this.view(target(m), false).items[0]!.enabled)) return false;
    if (!localCommand) return true; // Explicit operator profile pinned to this project.
    return this.trust(worker.scope.id).enabled && !needsHuman(localCommand) &&
      projectRun(this.work.files.workspace(worker.scope), localCommand);
  }
  evaluate(executor: Member, owner: Member, req: Approval) {
    if (this.review() !== 'auto' || req.directory || req.grantRoot || req.nested || req.restriction ||
        !req.choices.includes('accept') || executor.quick || owner.quick) return;
    try {
      if (![owner, executor].every(m => this.view(target(m), false).items[0]!.enabled)) return;
      const cwd = this.work.files.workspace(executor.scope);
      if (req.cwd !== cwd && !(req.operation === 'file' && req.cwd === undefined)) return;
      if (req.command && needsHuman(req.command)) return;
      if (executor.role === 'worker' && ordinaryAccess(cwd, req)) return { automatic: true };
      if (req.operation !== 'command' || !req.command || owner.scope.kind !== 'project') return;
      const trust = this.trust(owner.scope.id);
      const account = this.accountReview();
      return {
        automatic: trust.enabled || (account && executor.role === 'bot'),
        consult: !trust.enabled && executor.role === 'worker' && req.choices.includes('decline') &&
          (account || projectRun(cwd, req.command)),
        commandGrant: trust.enabled ? undefined : trust.version,
      };
    } catch (e) {
      // An inaccessible or replaced workspace is never proof of authority.
      if (!(e instanceof Fault) && !(e instanceof Error && 'code' in e)) throw e;
    }
  }

  read(input: unknown) {
    fields(input, ['memberId', 'projectId']);
    const t = this.resolve(input);
    const view = this.view(t);
    const grant = t.scope?.kind === 'project' && !input.memberId ? this.trust(t.scope.id) : undefined;
    return { ...view, accountReview: this.accountReview(), commandTrust: grant && { version: grant.version, enabled: grant.enabled } };
  }

  save(input: unknown, device?: string) {
    if (record(input) && 'commandTrust' in input) {
      fields(input, ['projectId', 'version', 'commandTrust']);
      if (typeof input.commandTrust !== 'boolean' || typeof input.version !== 'string') throw new Fault('invalid_option', 400);
      const projectId = safeId(input.projectId);
      this.setCommandTrust(projectId, input.version, input.commandTrust, device);
      return this.read({ projectId });
    }
    fields(input, ['memberId', 'projectId', 'version', 'flags', 'review']);
    const t = this.resolve(input);
    const view = this.view(t);
    if (input.version !== view.version) throw new Fault('stale_settings', 409);
    const review = input.review;
    if (
      review !== undefined &&
      (t.path.length !== 1 ||
        this.fixed ||
        typeof review !== 'string' ||
        !['auto', 'manual', 'sandbox'].includes(review))
    )
      throw new Fault('native_capability_denied', 403);
    const all = [...view.items, ...view.extensions];
    fields(
      input.flags,
      all.map((i) => i.key),
    );
    const flags: Flags = {};
    for (const [key, value] of Object.entries(input.flags)) {
      const item = all.find((i) => i.key === key)!;
      if (typeof value !== 'boolean' || (value && !item.allowed))
        throw new Fault('native_capability_denied', 403);
      if (value !== item.inherited) flags[key] = value;
    }
    if (
      (flags.write ?? view.items[0]!.inherited) === false &&
      [view.items[4]!, ...view.extensions].some((i) => flags[i.key])
    )
      throw new Fault('native_capability_denied', 403);
    const { store, db } = this.work.ledger;
    const scope = t.path.at(-1)!;
    for (const row of db.prepare('SELECT data FROM members').iterate()) {
      const m = JSON.parse(String(row.data)) as Member;
      if (!target(m).path.includes(scope)) continue;
      const state = this.work.ledger.state(m.sessionId);
      if (state?.active || state?.background) throw new Fault('native_settings_pending', 409);
    }
    return store.transaction(() => {
      if (review !== undefined)
        db.prepare(
          "INSERT INTO native_settings VALUES('review',?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1",
        ).run(JSON.stringify({ mode: review }));
      db.prepare(
        'INSERT INTO native_settings VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1',
      ).run(scope, JSON.stringify(flags));
      store.append(t.session, { type: 'session.harness', scope }, 'user');
      return this.read({ memberId: input.memberId, projectId: input.projectId });
    });
  }
}
