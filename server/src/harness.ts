import {idleDefaults, policyOverrides, type IdlePolicy} from './context-policy.ts';
import { digest, Fault, record, safeId, type Dict } from './common.ts';
import { registrations, type NativePolicy } from './codex/host.ts';
import { fields, sameScope, type Member, type Scope } from './work/model.ts';
import type { WorkService } from './work/service.ts';
import { inspectOperation } from './service-host.ts';
import { Protection } from './protected-services.ts';
import { ordinaryAccess, projectRun, maxManagedCommand, needsHuman, type Approval } from './work/approval.ts';
import { administrator, type Devices } from './devices.ts';

const defaults = { write: true, web: true, memory: true, subagents: true, apps: false };
export type NativeLimits = Partial<Record<keyof typeof defaults | 'extensions' | 'network', boolean>>;
type Review = 'auto' | 'manual' | 'sandbox';
type Flags = Record<string, boolean>;
type Target = { path: string[]; session: string; scope?: Scope; quick?: true; worker?: string };

export function nativeLimits(env: NodeJS.ProcessEnv): NativeLimits {
  const enabled = (key: string) => {
    if (!['0', '1', undefined].includes(env[key])) throw new Fault('invalid_harness_limit');
    return env[key] !== '0';
  };
  return {
    write: enabled('BOTMELD_WORKSPACE_WRITE'),
    web: enabled('BOTMELD_WEB_SEARCH'),
    // Unconfigured installations keep their existing default until an administrator opts in.
    ...(env.BOTMELD_COMMAND_NETWORK !== undefined && { network: enabled('BOTMELD_COMMAND_NETWORK') }),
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
  return { path, session: m.sessionId, scope: m.scope, quick: m.quick,
    worker: m.role === 'worker' && m.scope.kind === 'project' ? m.id : undefined };
}

// Server policy can only be narrowed further down the tree. The private
// worker's owner is its workspace, independent of the creator or appearance.
export class Harness {
  protection?: Protection;
  ownsChild?: (sid:string,pid:number)=>boolean;
  impact(sid:string,req:Approval) {
    const registry=this.protection??=new Protection(this.work.ledger.store);
    return inspectOperation(registry,req,pid=>this.ownsChild?.(sid,pid)===true);
  }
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
  approval(writable: boolean, shared: boolean, account = false) {
    // Keep the engine's approval channel. Bypassing the sandbox would also
    // bypass the user's veto on sensitive operations.
    if (account && writable && this.review() === 'auto')
      return { approvalPolicy: 'untrusted' as const, reviewer: 'user' as const };
    const mode = writable && !shared ? this.review() : 'sandbox';
    return {
      approvalPolicy: mode === 'sandbox' ? ('never' as const) : (this.fixed ?? ('on-request' as const)),
      reviewer: mode === 'auto' ? ('auto_review' as const) : ('user' as const),
    };
  }

  private workerOwner(t: Target) {
    if (!t.worker) return;
    const worker = this.work.ledger.member(t.worker);
    const owner = this.work.ledger.current(t.worker)?.ownerId ?? worker.managerId ?? worker.creatorId;
    if (owner && owner !== t.worker) return 'member:' + owner;
  }

  private view(t: Target, includeCodex = true) {
    const { db } = this.work.ledger;
    const read = (scope: string) => {
      const row = db.prepare('SELECT * FROM native_settings WHERE scope=?').get(scope);
      return {
        scope,
        revision: Number(row?.revision ?? 0),
        flags: (row ? JSON.parse(String(row.flags)) : {}) as Flags,
      };
    };
    const rows = t.path.map(read);
    const current = rows.at(-1)!;
    const allowWrite = !t.scope || this.writable(t.scope);
    const setting = (key: string, initial: boolean, ceiling: boolean, owner?: string) => {
      const ancestors = rows.slice(0, -1);
      if (owner) ancestors.push(read(owner));
      const parent = ancestors.find((row) => !(row.flags[key] ?? (row.scope === 'global' ? initial : true)));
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
    // Older clients rely on the five fixed positions in items.
    const network = t.quick
      ? undefined
      : setting('network', this.limits.network === true, this.limits.network !== false, this.workerOwner(t));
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
      version: digest([rows, items, network, extensions, review, this.fixed]),
      network,
      items,
      extensions,
      custom: Object.keys(current.flags).length > 0,
    };
  }

  // Managed defaults are not injected into direct sessions. A manager's
  // explicit denial is still a ceiling. An unmodified personal environment
  // cannot guarantee a restricted tool subset, so refuse it in that case.
  permitsOriginal(projectId: string, member?: Member, managedTurn = false) {
    // A verified managed Codex turn explicitly applies its own network boundary.
    // Direct sessions cannot do this and must still honor every denial.
    const denied = (flags: Flags) =>
      Object.entries(flags).some(([key, value]) => value === false && !(managedTurn && key === 'network'));
    if (denied(this.limits)) return false;
    const path = member ? target(member).path : this.resolve({ projectId }).path;
    const read = this.work.ledger.db.prepare('SELECT flags FROM native_settings WHERE scope=?');
    return path.every((scope) => {
      const row = read.get(scope);
      return !row || !denied(JSON.parse(String(row.flags)));
    });
  }

  // An additional directory has its own write ceiling. Never enable native
  // shell writes in the primary directory to make its file tool writable.
  additionalWrite(m: Member) {
    return this.view({ ...target(m), scope: undefined }, false).items[0]!.enabled;
  }

  // A personal grant does not live on the inherited global/project/member path.
  private account(m: Member, view = this.view(target(m), false)) {
    if (m.role !== 'bot' || m.quick || m.archived || m.departure) return;
    const row = this.work.ledger.db
      .prepare('SELECT * FROM native_settings WHERE scope=?')
      .get('account:' + m.id);
    const peer = row && JSON.parse(String(row.flags)).peer;
    const granted = !!(peer?.manage && this.devices?.current(peer));
    const allowed = view.review === 'auto' && view.items[0]!.enabled && !!view.network?.enabled;
    return {
      granted,
      allowed,
      enabled: granted && allowed,
      version: digest([m.id, view.version, row?.revision, granted]),
    };
  }

  effective(m: Member): NativePolicy {
    const view = this.view(target(m), !m.provider);
    const { items, network, extensions } = view;
    return {
      ...defaults,
      ...(this.account(m, view)?.enabled && { account: true as const }),
      ...Object.fromEntries(items.map((i) => [i.key, i.enabled])),
      network: network?.enabled === true,
      extensions: extensions.filter((x) => x.enabled).map((x) => x.key),
    };
  }

  // A project trust decision expires on a folder/permission change, even if a
  // different repository later reuses the same path. Keep a revision on revoke.
  private trust(project: string) {
    const db = this.work.ledger.db;
    const row = db
      .prepare('SELECT flags,revision FROM native_settings WHERE scope=?')
      .get('commands:' + project);
    const grant = row && JSON.parse(String(row.flags));
    const directory = this.work.files.repositories.directories.revision(project);
    const version = digest([project, directory, row?.revision]);
    const enabled = !!(
      grant?.peer?.manage &&
      grant.directory === directory &&
      this.devices?.current(grant.peer)
    );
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
    const grant = enabled
      ? { peer: { id, manage, owner, permissionRevision }, directory: current.directory }
      : {};
    const scope = 'commands:' + project;
    const { db, store } = this.work.ledger;
    store.transaction(() => {
      db.prepare(
        'INSERT INTO native_settings VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1',
      ).run(scope, JSON.stringify(grant));
      store.append(t.session, { type: 'session.harness', scope, enabled, deviceId: id }, 'user');
    });
  }
  accountReview() {
    return this.ownerReview && this.review() === 'auto';
  }
  taskCommandPolicy(worker: Member, owner: Member) {
    if (worker.role !== 'worker' || worker.scope.kind !== 'project' || owner.role !== 'bot' ||
        owner.scope.kind !== 'project' || owner.scope.id !== worker.scope.id ||
        worker.archived || worker.departure || owner.archived || owner.departure ||
        this.review() !== 'auto') return;
    const personal = this.account(owner);
    const view = this.view(target(worker), false);
    if (!(this.accountReview() || personal?.enabled) || !view.items[0]!.enabled ||
        !this.view(target(owner), false).items[0]!.enabled) return;
    return digest([worker.id, owner.id, view.version, personal?.version, this.accountReview(),
      this.trust(owner.scope.id).version]);
  }
  // A detached launch runs as the service account. Its policy must be
  // current both when the owner is asked and when the answer arrives.
  jobPolicy(worker: Member, owner: Member) {
    if (
      worker.role !== 'worker' ||
      owner.role !== 'bot' ||
      !sameScope(worker.scope, owner.scope) ||
      worker.archived ||
      owner.archived ||
      worker.departure ||
      owner.departure ||
      !this.allowsJob(worker, owner)
    )
      return;
    const views = [worker, owner].map((m) => this.view(target(m), false));
    if (views.some((v) => !v.network?.enabled)) return;
    const personal = this.account(owner);
    const project = worker.scope.kind === 'project';
    const reviewable = (project && this.accountReview()) || !!personal?.enabled;
    return {
      reviewable,
      version: digest([
        worker.id,
        owner.id,
        views.map((v) => v.version),
        personal?.version,
        project ? this.trust(worker.scope.id).version : undefined,
        reviewable,
      ]),
    };
  }
  // Standing permission for detached launches, independent of one-shot decisions.
  allowsJob(worker: Member, owner: Member, localCommand?: string) {
    if (
      this.review() !== 'auto' ||
      !sameScope(worker.scope, owner.scope) || owner.quick || worker.quick ||
      ![worker, owner].every((m) => this.view(target(m), false).items[0]!.enabled)
    )
      return false;
    if (!localCommand) return true; // Registered remote experiment or project profile.
    if (worker.scope.kind !== 'project') return false;
    return (
      this.trust(worker.scope.id).enabled &&
      !needsHuman(localCommand) &&
      projectRun(this.work.files.workspace(worker.scope), localCommand)
    );
  }
  evaluate(executor: Member, owner: Member, req: Approval) {
    if (
      this.review() !== 'auto' ||
      req.humanOnly ||
      req.directory ||
      req.grantRoot ||
      req.nested ||
      req.restriction ||
      !req.choices.includes('accept') ||
      executor.quick ||
      owner.quick
    )
      return;
    try {
      if (![owner, executor].every((m) => this.view(target(m), false).items[0]!.enabled)) return;
      const cwd = this.work.files.workspace(executor.scope);
      const impact = this.impact(executor.sessionId, req);
      const unresolved = impact.kind === 'uncertain';
      if (impact.kind !== 'ordinary' && !unresolved) return;
      if (req.protectionTarget && req.protectionTarget !== impact.target) return;
      if (unresolved && (req.operation !== 'command' || !req.command?.trim() || req.files?.length)) return;

      const personal = this.account(owner);
      if (personal?.enabled && executor.id === owner.id && !req.reviewScope) {
        if ((req.operation === 'command' && req.command?.trim() && req.command.length <= 128_000) ||
            (req.operation === 'file' && req.files?.length && req.files.every(f => f.path && f.operation !== 'unknown')))
          return { automatic: true };
        return;
      }
      if (!personal?.enabled && ((req.command && needsHuman(req.command)) || (req.cwd && needsHuman(req.cwd)))) return;
      if (unresolved || req.reviewScope) {
        // Neither uncertainty nor an extension of scope is covered by task trust.
        // Preserve the current owner's authority for one live Worker call.
        if (executor.role !== 'worker' || req.operation !== 'command' || !req.choices.includes('decline') ||
            !req.command || req.command.length > maxManagedCommand) return;
        const grant = this.taskCommandPolicy(executor, owner) ??
          (executor.scope.kind === 'private' && personal?.enabled && !req.reviewScope ? personal.version : undefined);
        if (!grant || (req.reviewScope === 'network' &&
          (!this.effective(executor).network || !this.effective(owner).network))) return;
        const commandGrant = unresolved
          ? digest([grant, impact.target, req.reviewScope])
          : digest([grant, req.reviewScope, req.cwd]);
        return { consult: true, personal: true, commandGrant };
      }
      if (personal?.enabled) {
        const command = req.operation === 'command' && !!req.command?.trim() && req.command.length <= maxManagedCommand;
        if (
          executor.role === 'worker' &&
          command &&
          req.choices.includes('decline') &&
          !ordinaryAccess(cwd, req)
        )
          return { consult: true, personal: true, commandGrant: personal.version };
      }
      if (req.cwd !== cwd && !(req.operation === 'file' && req.cwd === undefined)) return;
      if (executor.role === 'worker' && ordinaryAccess(cwd, req)) return { automatic: true };
      if (req.operation !== 'command' || !req.command || owner.scope.kind !== 'project') return;
      const trust = this.trust(owner.scope.id);
      const account = this.accountReview();
      return {
        projectTrusted: trust.enabled,
        automatic: trust.enabled || (account && executor.role === 'bot'),
        consult:
          !trust.enabled &&
          executor.role === 'worker' &&
          req.choices.includes('decline') &&
          (account || projectRun(cwd, req.command)),
        commandGrant: trust.enabled ? undefined : trust.version,
      };
    } catch (e) {
      // An inaccessible or replaced workspace is never proof of authority.
      if (!(e instanceof Fault) && !(e instanceof Error && 'code' in e)) throw e;
    }
  }

  private compaction(t:Target) {
    const read=this.work.ledger.db.prepare('SELECT flags,revision FROM native_settings WHERE scope=?');
    // Resolve defaults on read for existing members as well as new ones.
    // Private Workers already include the owner in their path.
    const owner = this.workerOwner(t);
    const path = owner ? [...t.path.slice(0, -1), owner, t.path.at(-1)!] : t.path;
    const rows=path.map(scope=>read.get('context:'+scope));
    const inherited={...idleDefaults};
    for(const row of rows.slice(0,-1)) if(row) Object.assign(inherited,JSON.parse(String(row.flags)));
    const last=rows.at(-1);
    const custom:Partial<IdlePolicy>=last ? JSON.parse(String(last.flags)) : {};
    return {inherited,custom,version:digest([idleDefaults,path,rows.map(r=>r?.revision)])};
  }

  idlePolicy(member:Member) {
    const {inherited,custom}=this.compaction(target(member));
    return {...inherited,...custom};
  }

  read(input: unknown) {
    fields(input, ['memberId', 'projectId']);
    const t = this.resolve(input);
    const view = this.view(t);
    const grant = t.scope?.kind === 'project' && !input.memberId ? this.trust(t.scope.id) : undefined;
    const accountAccess = input.memberId
      ? this.account(this.work.ledger.member(safeId(input.memberId)), view)
      : undefined;
    return {
      ...view,
      compaction: t.quick ? undefined : this.compaction(t),
      accountAccess,
      accountReview: this.accountReview(),
      commandTrust: grant && { version: grant.version, enabled: grant.enabled },
    };
  }

  save(input: unknown, device?: string) {
    if (record(input) && 'compaction' in input) {
      fields(input,['memberId','projectId','version','compaction']);
      const t=this.resolve(input);
      const peer=device==='server'?administrator:device && this.devices?.device(device);
      if(!peer || !peer.manage || t.quick) throw new Fault('device_admin_required',403);
      if(input.version!==this.compaction(t).version) throw new Fault('stale_settings',409);
      const overrides=policyOverrides(input.compaction);
      const {store,db}=this.work.ledger;
      const scope='context:'+t.path.at(-1);
      return store.transaction(()=>{
        db.prepare('INSERT INTO native_settings VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1')
          .run(scope,JSON.stringify(overrides));
        store.append(t.session,{type:'session.harness',scope,deviceId:peer.id},'user');
        return this.read({memberId:input.memberId,projectId:input.projectId});
      });
    }
    if (record(input) && 'accountAccess' in input) {
      fields(input, ['memberId', 'version', 'accountAccess']);
      const peer = device === 'server' ? administrator : device && this.devices?.device(device);
      if (!peer || !peer.manage) throw new Fault('device_admin_required', 403);
      const memberId = safeId(input.memberId);
      const enabled = input.accountAccess;
      const access = this.read({ memberId }).accountAccess;
      if (typeof enabled !== 'boolean' || !access || (enabled && !access.allowed))
        throw new Fault('native_capability_denied', 403);
      if (access.version !== input.version) throw new Fault('stale_settings', 409);
      const { db, store } = this.work.ledger;
      const session = this.work.ledger.member(memberId).sessionId;
      const state = this.work.ledger.state(session);
      if (state?.active || state?.background) throw new Fault('native_settings_pending', 409);
      const scope = 'account:' + memberId;
      const { id, manage, owner, permissionRevision } = peer;
      return store.transaction(() => {
        db.prepare(
          'INSERT INTO native_settings VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET flags=excluded.flags, revision=revision+1',
        ).run(scope, JSON.stringify(enabled ? { peer: { id, manage, owner, permissionRevision } } : {}));
        store.append(session, { type: 'session.harness', scope, enabled, deviceId: id }, 'user');
        return this.read({ memberId });
      });
    }
    if (record(input) && 'commandTrust' in input) {
      fields(input, ['projectId', 'version', 'commandTrust']);
      if (typeof input.commandTrust !== 'boolean' || typeof input.version !== 'string')
        throw new Fault('invalid_option', 400);
      const projectId = safeId(input.projectId);
      this.setCommandTrust(projectId, input.version, input.commandTrust, device);
      return this.read({ projectId });
    }
    fields(input, ['memberId', 'projectId', 'version', 'flags', 'review', 'network']);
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
    // Omission by an older client preserves the override. Null resets inheritance.
    if (input.network === undefined) {
      if (view.network?.custom) {
        const row = db.prepare('SELECT flags FROM native_settings WHERE scope=?').get(scope)!;
        flags.network = JSON.parse(String(row.flags)).network;
      }
    } else if (!view.network) {
      throw new Fault('native_capability_denied', 403);
    } else if (input.network !== null) {
      if (typeof input.network !== 'boolean' || (input.network && !view.network.allowed))
        throw new Fault('native_capability_denied', 403);
      if (input.network !== view.network.inherited) flags.network = input.network;
    }
    for (const row of db.prepare('SELECT data FROM members').iterate()) {
      const m = JSON.parse(String(row.data)) as Member;
      const candidate = target(m);
      if (!candidate.path.includes(scope) && this.workerOwner(candidate) !== scope) continue;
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
