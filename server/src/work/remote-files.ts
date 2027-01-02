import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { digest, Fault, inputText, record, safeId, type Dict } from '../common.ts';
import { administrator, type Peer } from '../devices.ts';
import type { DirectoryRequest } from '../directory-access.ts';
import type { Runtime } from '../runtime.ts';
import type { State } from '../store.ts';
import { relativePath, remotePython, runPython } from './job-runner.ts';
import { fields, oneOf, remoteKey, sameScope, type Member, type Task } from './model.ts';
import { localTool } from './tools.ts';

const program = readFileSync(new URL('file-host.py', import.meta.url), 'utf8');
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const within = (path: string, root: string) => path === root || path.startsWith(root + '/');
const prefix = 'remote_grant_';
const minute = 60_000;
type Actor = { member: Member; bot: Member; task?: Task; account?: boolean };
type FileSpec = { name: string; bytes: number; revision: string; sha256: string };
type Item = Partial<FileSpec> & { name: string; busy?: boolean | null; error?: string; deleted?: boolean };
type Reply = {
  hostIdentity: string;
  user: string;
  root: string;
  folderIdentity: string;
  path: string;
  writable: boolean;
  freeBytes: number;
  freeAfter?: number;
  items?: Item[];
};
type Assignment = { taskId: string; worker: string; run: number; version: number };
export type RemotePlan = {
  id: string;
  session: string;
  turn: string;
  actor: string;
  owner: string;
  project: string;
  nodeId: string;
  host: string;
  user: string;
  root: string;
  path: string;
  identity: string;
  folderIdentity: string;
  nodeVersion: string;
  roleVersion: string;
  mode: 'read' | 'write' | 'delete';
  scope: 'turn' | 'task' | 'bot' | 'once';
  expires?: number;
  confirmBy: number;
  minutes?: number;
  assignment?: Assignment;
  delegate?: boolean;
  readOnly?: boolean;
  // Only an owner-confirmed Bot grant may introduce a second file root.
  // A cleanup beneath it depends on that grant and can never extend it.
  extraRoot?: string;
  parentGrant?: string;
  files?: FileSpec[];
};
type Grant = RemotePlan & {
  request?: string;
  assigned?: string;
  issued: number;
  by?: Peer;
  revoked?: number;
  revokedBy?: string;
  closed?: number;
  shares?: (Assignment & { path: string; folderIdentity: string; mode: 'read' | 'write' })[];
};
type Node = ReturnType<NonNullable<Runtime['work']['jobs']>['fileNodes']>[number];
type Runner = (host: string, request: Dict, signal: AbortSignal) => Promise<unknown>;
const ssh: Runner = (host, req, signal) =>
  runPython(
    remotePython(host),
    program,
    req,
    req.action === 'delete' || (req.action === 'inspect' && req.hash !== false) ? 900_000 : 25_000,
    1024 * 1024,
    signal,
  );
const identity = (p: RemotePlan) => ({
  identity: p.identity,
  folder: p.path,
  folderIdentity: p.folderIdentity,
});
const role = (bot: Member) =>
  digest([bot.id, bot.scope, bot.title, bot.instructions, bot.restoredAt, bot.globalId]);
const assignment = (t: Task): Assignment => ({
  taskId: t.id,
  worker: t.executorId!,
  run: t.run,
  version: t.version,
});
// A granted folder belongs to this assignment, not to the wording of its
// brief. Require a complete chain of supplements, including for old grants
// loaded from disk. Drafts, live approvals and one-shot actions stay exact.
function onlySupplements(version: number, t: Task) {
  const count = t.version - version;
  if (!Number.isSafeInteger(version) || version < 1 || count <= 0 || count > t.interventions.length)
    return false;
  return t.interventions.slice(-count).every(
    (i, index) => i.version === version + index + 1 && i.action === 'add' && !i.decision,
  );
}
const matches = (a: Assignment | undefined, t: Task | undefined, appliedTaskGrant = false) =>
  !!a &&
  !!t &&
  !t.stop &&
  !t.stale &&
  a.taskId === t.id &&
  a.worker === t.executorId &&
  a.run === t.run &&
  (a.version === t.version ||
    (appliedTaskGrant && t.assignedBy === t.ownerId && onlySupplements(a.version, t))) &&
  ['running', 'waiting', 'queued', 'paused'].includes(t.status);

function names(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 24)
    throw new Fault('remote_manifest_required', 400);
  const seen = new Set<string>();
  return value.map((x) => {
    fields(x, ['name', 'sha256', 'bytes']);
    const name = inputText(x.name, 255);
    if (
      /[/\\*?\[\]\p{Cc}\p{Cf}]/u.test(name) ||
      name.startsWith('.') ||
      seen.has(name) ||
      (x.sha256 !== undefined && !hex(x.sha256)) ||
      (x.bytes !== undefined && (!Number.isSafeInteger(x.bytes) || Number(x.bytes) < 0))
    )
      throw new Fault('remote_invalid', 400);
    seen.add(name);
    return { name, sha256: x.sha256 as string | undefined, bytes: x.bytes as number | undefined };
  });
}

// SSH targets come exclusively from the server node registry. The engine can
// propose a scope, never supply identity, peer, SSH flags or approval evidence.
export class RemoteFiles {
  private readonly app: Runtime;
  private readonly context: (s: State) => Actor;
  private readonly runner: Runner;
  private readonly drafts = new Map<string, RemotePlan>();
  private readonly busy = new Set<string>();
  constructor(app: Runtime, context: (s: State) => Actor, runner: Runner = ssh) {
    this.app = app;
    this.context = context;
    this.runner = runner;
    this.db.exec(`CREATE TABLE IF NOT EXISTS remote_access(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL
   ) STRICT;
   CREATE INDEX IF NOT EXISTS remote_owner ON remote_access(owner);
   CREATE TABLE IF NOT EXISTS remote_operations(
    op TEXT PRIMARY KEY, grant_id TEXT, session TEXT NOT NULL, actor TEXT NOT NULL,
    host TEXT NOT NULL, path TEXT NOT NULL, action TEXT NOT NULL, started INTEGER NOT NULL, receipt TEXT
   ) STRICT;
   CREATE INDEX IF NOT EXISTS remote_history ON remote_operations(grant_id,started)`);
  }
  private get db() {
    return this.app.store.db;
  }
  private now() {
    return this.app.devices.clock();
  }
  private nodes(a: Actor) {
    if (
      a.bot.quick ||
      a.bot.departure ||
      a.member.departure ||
      (a.member.role === 'worker' &&
        (!a.task || a.task.ownerId !== a.bot.id || a.task.executorId !== a.member.id || a.task.routine))
    )
      return [];
    if (a.bot.scope.kind === 'project') this.app.work.ledger.project(a.bot.scope.id);
    return this.app.work.jobs?.fileNodes(remoteKey(a.bot.scope)) ?? [];
  }
  catalog(a: Actor) {
    return this.nodes(a).map((n) => ({
      tool: 'remote_files',
      nodeId: n.nodeId,
      host: n.host,
      name: n.name,
      root: '~/' + n.root,
      linked: this.permitted(a, n)
        .filter((g) => g.extraRoot && !g.parentGrant)
        .map((g) => ({ path: g.path, mode: g.mode, grantId: g.id, expires: g.expires })),
      access: 'Omit path to probe this root for the absolute path, SSH identity and effective grants',
    }));
  }
  private node(a: Actor, nodeId: unknown, write = false) {
    const n = this.nodes(a).find((v) => v.nodeId === nodeId);
    if (!n) throw new Fault('remote_node_not_linked', 403);
    for (const m of [a.member, a.bot]) {
      if (!this.app.harness?.effective(m).network) throw new Fault('remote_network_disabled', 403);
      if (write && !this.app.harness.additionalWrite(m)) throw new Fault('remote_write_disabled', 403);
    }
    return n;
  }
  private registrations(a: Actor) {
    if (a.member.role !== 'bot' || a.member.quick || a.member.departure) return [];
    if (a.member.scope.kind === 'project') this.app.work.ledger.project(a.member.scope.id);
    return this.app.monitors.registrationNodes(remoteKey(a.member.scope));
  }
  registrationTool(s: State) {
    return localTool(
      'remote_register',
      'Use remote_files catalog first. Set or change your working directory on a listed node with path, or unbind with action=unbind and no path. Global Bots have personal bindings on all enabled SSH nodes. Project Bots share a project binding. Changes invalidate earlier file and launch grants. Never creates or deletes files or stops running jobs.',
      {
        action: { type: 'string', enum: ['set', 'unbind'], description: 'Default set. Use unbind only to remove the binding.' },
        nodeId: { type: 'string' },
        path: { type: 'string', description: 'Existing directory relative to SSH home, e.g. ~/Lab/Study' },
        revision: { type: 'string', description: 'From catalog.registrations, required to change or unbind a directory' },
      },
      ['nodeId'],
      async (x, signal) => {
        try {
          return await this.register(s, this.context(s), x, signal);
        } catch (error) {
          if (error instanceof Fault && error.code === 'remote_registration_changed')
            return { status: error.code, next: 'Refresh remote_files catalog and verify the current binding before using its latest revision.' };
          throw error;
        }
      },
    );
  }
  private async register(s: State, a: Actor, x: Dict, signal: AbortSignal) {
    const turn = s.active!.turnId;
    const project = remoteKey(a.member.scope);
    const action = oneOf(x.action === undefined ? 'set' : x.action, ['set', 'unbind'] as const);
    const target = this.registrations(a).find(r => r.nodeId === x.nodeId);
    if (!target) throw new Fault('remote_registration_disabled', 403);
    const old = this.nodes(a).find(n => n.nodeId === target.nodeId);
    if (action === 'unbind') {
      if (x.path !== undefined) throw new Fault('remote_invalid_scope', 400);
      if (!old) return { status: 'already_unbound', nodeId: target.nodeId };
      if (x.revision !== target.revision) throw new Fault('remote_registration_changed', 409);
      // This is a local metadata operation, even when SSH is unreachable.
      this.app.monitors.registerRoot(project, target.nodeId, target.revision, null, s.id);
      return { status: 'unbound', nodeId: target.nodeId, previousRoot: '~/' + old.root };
    }
    const root = relativePath(inputText(x.path, 515).replace(/^~\//, '').replace(/\/$/, ''), 'remote_invalid_root');
    const check = (actor: Actor) => {
      if (actor.member.role !== 'bot' || actor.member.departure || actor.member.id !== a.member.id ||
        !sameScope(actor.member.scope, a.member.scope))
        throw new Fault('remote_registration_disabled', 403);
      if (!this.app.harness?.effective(actor.member).network) throw new Fault('remote_network_disabled', 403);
      if (this.app.work.jobs!.rootInUse(target.host, project, root)) throw new Fault('remote_root_conflict', 409);
    };
    check(a);
    if (old?.root === root) return { status: 'unchanged', nodeId: target.nodeId, root: '~/' + root };
    if ((old || x.revision !== undefined) && x.revision !== target.revision)
      throw new Fault('remote_registration_changed', 409);
    const p = await this.call({ host: target.host, root }, { action: 'probe' }, signal);
    if (signal.aborted || s.active?.turnId !== turn) throw new Fault('cancelled', 409);
    if (p.path !== p.root) throw new Fault('remote_transport_unverified');
    check(this.context(s));
    this.app.monitors.registerRoot(project, target.nodeId, target.revision, root, s.id);
    return { status: 'registered', nodeId: target.nodeId, root: '~/' + root, path: p.path,
      next: 'Probe effective file permissions or check work_list computeNodes before assigning a job.' };
  }
  private async call(n: Pick<Node, 'host' | 'root'>, args: Dict, signal: AbortSignal) {
    if (signal.aborted) throw new Fault('cancelled', 409);
    const r = await this.runner(n.host, { ...args, root: n.root }, signal);
    if (!record(r)) throw new Fault('remote_transport_unverified');
    if (typeof r.error === 'string' && /^remote_[a-z_]{1,40}$/.test(r.error)) throw new Fault(r.error);
    if (
      !hex(r.hostIdentity) ||
      !hex(r.folderIdentity) ||
      typeof r.path !== 'string' ||
      typeof r.root !== 'string' ||
      !r.root.startsWith('/') ||
      !r.root.endsWith('/' + n.root) ||
      !within(r.path, r.root) ||
      typeof r.user !== 'string' ||
      !/^[-.\w]{1,128}$/.test(r.user) ||
      typeof r.writable !== 'boolean' ||
      !Number.isSafeInteger(r.freeBytes) ||
      (args.identity && r.hostIdentity !== args.identity)
    )
      throw new Fault('remote_transport_unverified');
    return r as Reply;
  }
  private grants(owner?: string) {
    const rows = owner
      ? this.db.prepare('SELECT data FROM remote_access WHERE owner=? ORDER BY rowid DESC').all(owner)
      : this.db.prepare('SELECT data FROM remote_access ORDER BY rowid DESC LIMIT 200').all();
    return rows.map((r) => JSON.parse(String(r.data)) as Grant);
  }
  private get(id: unknown): Grant {
    const row = this.db.prepare('SELECT data FROM remote_access WHERE id=?').get(safeId(id));
    if (!row) throw new Fault('remote_grant_not_found', 404);
    return JSON.parse(String(row.data));
  }
  private save(g: Grant) {
    this.db.prepare('UPDATE remote_access SET data=? WHERE id=?').run(JSON.stringify(g), g.id);
  }
  private status(g: Grant): 'revoked' | 'closed' | 'expired' | 'changed' | 'unconfirmed' | 'authorized' {
    if (g.revoked) return 'revoked';
    if (g.closed) return 'closed';
    if (g.expires && g.expires <= this.now()) return 'expired';
    if (g.parentGrant) {
      const parent = this.get(g.parentGrant);
      if (!parent.extraRoot || parent.parentGrant || this.status(parent) !== 'authorized') return 'changed';
    }
    if (g.assigned && g.request) {
      const q = this.app.decisions.records.get(g.request);
      if (
        q?.phase !== 'applied' ||
        q.actor !== 'member' ||
        q.referral?.choice !== 'accept' ||
        q.request.kind !== 'approval' ||
        q.request.directory?.remote?.id !== g.id ||
        q.viaSession !== this.app.work.ledger.lookup(g.owner)?.sessionId
      )
        return 'unconfirmed';
    }
    if (!g.assigned) {
      const q = g.request && this.app.decisions.records.get(g.request);
      if (
        !q ||
        q.phase !== 'applied' ||
        q.actor !== 'user' ||
        !g.by ||
        q.deviceId !== g.by.id ||
        q.request.kind !== 'approval' ||
        q.request.directory?.remote?.id !== g.id ||
        !q.answer ||
        !('decision' in q.answer) ||
        q.answer.remoteId !== g.id ||
        q.answer.decision !== 'accept'
      )
        return 'unconfirmed';
      if (!this.app.devices.current(g.by)) return 'revoked';
    }
    const l = this.app.work.ledger,
      bot = l.lookup(g.owner);
    if (
      !bot ||
      bot.archived ||
      bot.departure ||
      role(bot) !== g.roleVersion ||
      (g.assigned &&
        (g.assigned.startsWith(prefix)
          ? !this.delegable(g, this.get(g.assigned))
          : this.authority(bot) !== g.assigned)) ||
      !this.app.work.jobs?.fileNodes(g.project).some((n) => n.version === g.nodeVersion ||
        (g.readOnly && n.nodeId === g.nodeId && n.host === g.host))
    )
      return 'changed';
    if (g.assignment) {
      const task = l.current(g.actor);
      if (
        !matches(g.assignment, task, g.scope === 'task') ||
        task?.ownerId !== g.owner ||
        remoteKey(task.scope) !== g.project
      )
        return 'expired';
    }
    if (g.scope === 'turn' && l.state(g.session)?.active?.turnId !== g.turn) return 'expired';
    return 'authorized';
  }
  // Reuse only the operator's existing project reviewer policy or this
  // specific Bot's personal opt-in. Merely configuring a GPU grants neither.
  private authority(bot: Member) {
    const h = this.app.harness;
    if (!h || bot.role !== 'bot' || bot.quick) return;
    if (bot.scope.kind === 'project' && h.accountReview() && h.allowsJob(bot, bot)) return 'project';
    const personal = h.read({ memberId: bot.id }).accountAccess;
    if (personal?.enabled) return personal.version;
  }
  // Automatic decisions against an explicit grant require the same probed
  // directory. For a narrower child, share() verifies the ancestor over SSH.
  private delegable(g: RemotePlan, parent: Grant) {
    return (
      parent.scope === 'bot' &&
      parent.delegate &&
      !parent.assigned &&
      !parent.extraRoot &&
      parent.actor === g.owner &&
      parent.owner === g.owner &&
      parent.nodeVersion === g.nodeVersion &&
      parent.identity === g.identity &&
      parent.path === g.path &&
      parent.folderIdentity === g.folderIdentity &&
      (parent.mode === 'write' || parent.mode === g.mode) &&
      this.status(parent) === 'authorized'
    );
  }
  private limited(owner: string, n: Node, path: string) {
    // Repointing the workspace must never turn an explicitly read-only path
    // writable. Positive grants still require an exact version in permitted().
    return this.grants(owner).some(
      (g) =>
        g.readOnly && g.project === n.projectId && g.host === n.host && g.nodeId === n.nodeId &&
        within(path, g.path) && this.status(g) === 'authorized',
    );
  }
  private permitted(a: Actor, n: Node) {
    const grants = this.grants(a.bot.id);
    const t = a.task;
    if (t && t.executorId === a.member.id && t.ownerId === a.bot.id &&
        t.origin.botId !== a.bot.id && t.assignedBy === t.ownerId && !t.routine &&
        t.scope.kind === 'project' && sameScope(t.scope,a.bot.scope)) {
      const origin = this.app.work.ledger.lookup(t.origin.botId);
      if (origin && sameScope(origin.scope,t.scope))
        grants.push(...this.grants(origin.id).filter(g=>g.delegate && g.shares?.some(y=>matches(y,t,true))));
    }
    return grants.flatMap((g) => {
      if (g.nodeVersion !== n.version || this.status(g) !== 'authorized') return [];
      if (g.actor === a.member.id && g.session === a.member.sessionId) return [g];
      const share = g.shares?.find((t) => matches(t, a.task, true));
      return share && g.delegate && g.actor === g.owner
        ? [{ ...g, path: share.path, folderIdentity: share.folderIdentity, mode: share.mode }]
        : [];
    });
  }
  private receipts(id: string) {
    return this.db
      .prepare(
        'SELECT action,path,actor,started,receipt FROM remote_operations WHERE grant_id=? ORDER BY rowid DESC LIMIT 40',
      )
      .all(id)
      .map((r) => ({
        action: String(r.action),
        path: String(r.path),
        actor: String(r.actor),
        started: Number(r.started),
        result: r.receipt
          ? (JSON.parse(String(r.receipt)) as {
              status: string;
              at: number;
              freeBytes?: number;
              freeAfter?: number;
            })
          : { status: 'unconfirmed', at: undefined, freeBytes: undefined, freeAfter: undefined },
      }));
  }
  private report(g: Grant) {
    const operations = this.receipts(g.id).reverse();
    if (!g.files) return { grantId: g.id, status: this.status(g), operations };
    const deleted = operations.filter((o) => o.result.status === 'deleted');
    const unconfirmed = operations.filter((o) => o.result.status.endsWith('unconfirmed')).length;
    const before = operations[0]?.result.freeBytes;
    const after = operations.at(-1)?.result.freeAfter;
    return {
      grantId: g.id,
      status: this.status(g),
      operations,
      summary: {
        deleted: deleted.length,
        deletedBytes: g.files
          .filter((f) => deleted.some((o) => o.path === g.path + '/' + f.name))
          .reduce((sum, f) => sum + f.bytes, 0),
        skipped: operations.length - deleted.length - unconfirmed,
        unconfirmed,
        remaining: g.files.length - operations.length,
        freeBefore: before,
        freeAfter: after,
        // Concurrent jobs and other users can also change filesystem usage.
        observedFreeDelta: before !== undefined && after !== undefined ? after - before : undefined,
      },
    };
  }
  history(owner?: string) {
    return this.grants(owner)
      .slice(0, 100)
      .map((g) => ({
        id: g.id,
        owner: g.owner,
        actor: g.actor,
        project: g.project,
        host: g.host,
        user: g.user,
        path: g.path,
        mode: g.mode,
        scope: g.scope,
        readOnly: g.readOnly,
        linked: !!g.extraRoot && !g.parentGrant,
        expires: g.expires,
        issued: g.issued,
        status: this.status(g),
        revoked: g.revoked,
        closed: g.closed,
        shares: g.shares?.length,
        operations: this.receipts(g.id),
      }));
  }
  revoke(id: unknown, peer: Peer) {
    if (!peer.manage || !this.app.devices.current(peer)) throw new Fault('device_admin_required', 403);
    const g = this.get(id);
    if (!g.revoked) {
      g.revoked = this.now();
      g.revokedBy = peer.id;
      this.save(g);
    }
  }
  // A Worker can ask for a subset of its assigner's standing project rights.
  // Never delegate attaching a root, deleting, changing policy or granting to a Bot.
  review(s: State, dir: DirectoryRequest) {
    const g = dir.remote;
    if (
      !g ||
      !g.assignment ||
      g.extraRoot ||
      g.parentGrant ||
      g.files ||
      g.delegate ||
      g.readOnly ||
      (g.scope !== 'task' && g.scope !== 'turn') ||
      (g.mode !== 'read' && g.mode !== 'write') ||
      g.session !== s.id ||
      g.turn !== s.active?.turnId ||
      g.confirmBy <= this.now() ||
      dir.pin !== digest(g) ||
      !within(g.path, g.root)
    )
      return;
    try {
      const a = this.context(s);
      if (
        a.member.role !== 'worker' ||
        a.member.id !== g.actor ||
        a.bot.id !== g.owner ||
        a.task?.assignedBy !== g.owner ||
        !matches(g.assignment, a.task) ||
        role(a.bot) !== g.roleVersion ||
        !sameScope(a.bot.scope, a.member.scope)
      )
        return;
      const n = this.node(a, g.nodeId, g.mode === 'write');
      if (
        g.nodeVersion !== n.version ||
        g.project !== n.projectId ||
        g.host !== n.host ||
        !g.root.endsWith('/' + n.root) ||
        (g.mode === 'write' && this.limited(g.owner, n, g.path))
      )
        return;
      if (this.app.harness?.read({ memberId: g.owner }).review !== 'auto') return;
      return this.authority(a.bot) ?? this.grants(g.owner).find((parent) => this.delegable(g, parent))?.id;
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
    }
  }
  acceptReviewed(s: State, dir: DirectoryRequest, requestId: string) {
    const assigned = this.review(s, dir);
    if (!assigned) throw new Fault('remote_delegation_denied', 403);
    const grant: Grant = { ...dir.remote!, assigned, request: requestId, issued: this.now() };
    this.db
      .prepare('INSERT INTO remote_access VALUES(?,?,?)')
      .run(grant.id, grant.owner, JSON.stringify(grant));
  }
  // This is called only on the authenticated answer path. The grant remains
  // unusable until the engine's corresponding live request is marked applied.
  accept(s: State, dir: DirectoryRequest, device: string, requestId: string) {
    const g = dir.remote!,
      a = this.context(s),
      n = this.node(a, g.nodeId, g.mode !== 'read');
    const { id, manage, owner, permissionRevision } =
      device === 'server' ? administrator : this.app.devices.device(device);
    if (dir.ownerOnly && !owner) throw new Fault('device_owner_required', 403);
    if (
      g.parentGrant &&
      !this.permitted(a, n).some(
        (p) => p.id === g.parentGrant && p.mode === 'write' && within(g.path, p.path),
      )
    )
      throw new Fault('remote_access_changed', 403);
    if (
      !manage ||
      g.actor !== a.member.id ||
      g.session !== s.id ||
      g.owner !== a.bot.id ||
      g.turn !== s.active?.turnId ||
      g.confirmBy <= this.now() ||
      g.nodeVersion !== n.version ||
      role(a.bot) !== g.roleVersion ||
      digest(g) !== dir.pin ||
      (g.mode !== 'read' && this.limited(g.owner, n, g.path)) ||
      (g.assignment && !matches(g.assignment, a.task))
    )
      throw new Fault('stale_settings', 409);
    const grant: Grant = {
      ...g,
      request: requestId,
      issued: this.now(),
      by: { id, manage, owner, permissionRevision },
    };
    this.db.prepare('INSERT INTO remote_access VALUES(?,?,?)').run(g.id, g.owner, JSON.stringify(grant));
  }
  request(s: State, path: unknown, mode: unknown): DirectoryRequest | undefined {
    if (typeof path !== 'string' || !/^remote_grant_[0-9a-f]{32}$/.test(path)) return;
    const a = this.context(s),
      g = this.drafts.get(path);
    if (
      !g ||
      g.confirmBy <= this.now() ||
      g.session !== s.id ||
      g.turn !== s.active?.turnId ||
      g.actor !== a.member.id ||
      (g.assignment && !matches(g.assignment, a.task)) ||
      (g.mode === 'read' ? 'read' : 'write') !== mode ||
      this.node(a, g.nodeId, mode === 'write').version !== g.nodeVersion
    )
      throw new Fault('remote_plan_expired', 409);
    this.drafts.delete(path);
    return {
      path: g.host + ' · ' + g.user + ' · ' + g.path,
      mode: mode as 'read' | 'write',
      pin: digest(g),
      version: g.nodeVersion,
      subject: g.owner,
      ownerOnly: g.extraRoot && !g.parentGrant ? true : undefined,
      remote: g,
    };
  }
  private begin(
    a: Actor,
    n: Node,
    action: string,
    path: string,
    grant?: string,
    op = randomBytes(16).toString('hex'),
  ) {
    this.db
      .prepare('INSERT INTO remote_operations VALUES(?,?,?,?,?,?,?,?,NULL)')
      .run(op, grant ?? null, a.member.sessionId, a.member.id, n.host, path, action, this.now());
    return (status: string, r?: Reply) =>
      this.db
        .prepare('UPDATE remote_operations SET receipt=? WHERE op=?')
        .run(
          JSON.stringify({ status, at: this.now(), freeBytes: r?.freeBytes, freeAfter: r?.freeAfter }),
          op,
        );
  }
  private async cleanup(s: State, a: Actor, g: Grant, n: Node, signal: AbortSignal, checkOnly: boolean) {
    if (
      !g.files ||
      g.mode !== 'delete' ||
      g.session !== s.id ||
      g.actor !== a.member.id ||
      g.nodeVersion !== n.version
    )
      throw new Fault('remote_grant_not_found', 404);
    const report = () => this.report(this.get(g.id));
    if (this.busy.has(g.id)) return { ...report(), running: true };
    if (this.status(g) !== 'authorized') return report();
    this.busy.add(g.id);
    const turn = s.active?.turnId;
    try {
      for (const f of g.files) {
        const op = digest([g.id, f.name]);
        const prior = this.db.prepare('SELECT receipt FROM remote_operations WHERE op=?').get(op);
        if (prior?.receipt) continue;
        if (signal.aborted || s.active?.turnId !== turn || this.status(this.get(g.id)) !== 'authorized')
          break;
        const live = this.context(s);
        if (live.member.id !== g.actor || this.node(live, n.nodeId, true).version !== g.nodeVersion) break;
        if (
          g.parentGrant &&
          !this.permitted(live, n).some(
            (p) => p.id === g.parentGrant && p.mode === 'write' && within(g.path, p.path),
          )
        )
          return { ...report(), blocked: 'remote_access_changed' };
        if (this.limited(g.owner, n, g.path)) return { ...report(), blocked: 'remote_read_only' };
        // A crash after reservation may have unlinked this file. Reconcile it
        // read-only, never resubmit it, even if the original name reappears.
        const args = { path: g.path, files: [f], ...identity(g) };
        if (prior) {
          const r = await this.call(n, { ...args, action: 'inspect', hash: false }, signal);
          const item = r.items?.[0];
          const status =
            item?.error === 'remote_missing'
              ? 'absent_unconfirmed'
              : item?.revision === f.revision
                ? 'present_unconfirmed'
                : 'changed_unconfirmed';
          this.db
            .prepare('UPDATE remote_operations SET receipt=? WHERE op=? AND receipt IS NULL')
            .run(JSON.stringify({ status, at: this.now(), freeAfter: r.freeBytes }), op);
          continue;
        }
        if (checkOnly) continue;
        const finish = this.begin(a, n, 'delete', g.path + '/' + f.name, g.id, op);
        try {
          const r = await this.call(n, { ...args, action: 'delete' }, signal);
          const item = r.items?.[0];
          if (
            !item ||
            item.name !== f.name ||
            (!item.error && (!item.deleted || item.sha256 !== f.sha256 || item.revision !== f.revision))
          )
            throw new Fault('remote_transport_unverified');
          finish(item.error ?? 'deleted', r);
        } catch (e) {
          if (e instanceof Fault && e.code !== 'remote_transport_unverified' && e.code !== 'cancelled')
            finish(e.code);
          return {
            ...report(),
            interrupted: true,
            next: 'Check status before continuing. Never retry an uncertain file.',
          };
        }
      }
      const updated = this.get(g.id);
      if (!updated.closed && this.receipts(g.id).length === g.files.length && !updated.revoked) {
        updated.closed = this.now();
        this.save(updated);
      }
      return report();
    } finally {
      this.busy.delete(g.id);
    }
  }
  private async shareFolder(a:Actor,t:Task,g:Grant,n:Node,path:string,mode:'read'|'write',signal:AbortSignal,active:()=>boolean,expectedFolder?:string) {
    const l=this.app.work.ledger;
    const worker=l.member(t.executorId!);
    const owner=l.bot(t.ownerId);
    const origin=l.bot(g.owner);
    const check = (grant:Grant) => {
      if (!active() || signal.aborted || !matches(assignment(t),l.current(worker.id)) ||
          worker.role!=='worker' || t.assignedBy!==owner.id || t.routine ||
          !sameScope(worker.scope,t.scope) || !sameScope(origin.scope,t.scope) || !sameScope(owner.scope,t.scope) ||
          (grant.owner!==owner.id && (grant.owner!==t.origin.botId || t.scope.kind!=='project')) ||
          !grant.delegate || grant.scope!=='bot' || grant.actor!==grant.owner || this.status(grant)!=='authorized' ||
          !within(path,grant.path) || (grant.mode!=='write' && grant.mode!==mode) ||
          this.node(a,n.nodeId,mode==='write').version!==grant.nodeVersion ||
          this.node({member:origin,bot:origin},n.nodeId,mode==='write').version!==grant.nodeVersion ||
          this.node({member:worker,bot:owner,task:t},n.nodeId,mode==='write').version!==grant.nodeVersion)
        throw new Fault('remote_changed');
    };
    check(g);
    const v=await this.call(g.extraRoot?{...n,root:g.extraRoot}:n,{action:'probe',path,...identity(g)},signal);
    const live=this.get(g.id);
    check(live);
    if (v.path!==path || !v.folderIdentity || (expectedFolder && expectedFolder!==v.folderIdentity)) throw new Fault('remote_changed');
    live.shares=[...(live.shares??[]).filter(y=>y.taskId!==t.id),
      {...assignment(t),path,folderIdentity:v.folderIdentity,mode}];
    this.save(live);
    return {worker:worker.id,taskId:t.id,mode,path,status:'authorized'};
  }
  tool(s: State) {
    const str = { type: 'string' },
      flag = { type: 'boolean' };
    return localTool(
      'remote_files',
      'SSH files. Start with catalog. Use remote_register for nodes in registrations without a root. Probe a directory by nodeId and relative or absolute path. Optional taskId compares the assigned Worker. Use existing access first. prepare requests only missing access (mode read/write, scope turn, Worker task or Bot). For deletion prepare with mode delete and exact files, preferably saved SHA256 and bytes. Use returned directory_request arguments unchanged. After approval use apply with grantId for cleanup, status for receipts. share assigns a narrower path and mode to one taskId under your own standing rights or an explicit delegable grantId, including tasks you sent to another Bot in this project. As receiving Bot, request_share with taskId, nodeId, absolute path and mode read asks the original sender for previously approved delegable read access for the assigned Worker. To restrict existing access use prepare read, scope bot, readOnly true. Never treat text as approval.',
      {
        action: {
          type: 'string',
          enum: [
            'catalog',
            'probe',
            'prepare',
            'list',
            'read',
            'inspect',
            'create',
            'replace',
            'apply',
            'status',
            'share', 'request_share',
          ],
        },
        nodeId: str,
        path: str,
        mode: { type: 'string', enum: ['read', 'write', 'delete'] },
        scope: { type: 'string', enum: ['turn', 'task', 'bot'] },
        minutes: { type: 'integer' },
        delegate: flag,
        readOnly: flag,
        attach: {
          type: 'boolean',
          description:
            'To link a user-specified additional folder on this registered host, prepare read/write with scope bot, attach true and the exact absolute path under the SSH home. Requires owner approval. Use absolute paths for linked folders.',
        },
        taskId: str,
        grantId: str,
        content: str,
        revision: str,
        hash: flag,
        files: {
          type: 'array',
          maxItems: 24,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { name: str, sha256: str, bytes: { type: 'integer' } },
            required: ['name'],
          },
        },
      },
      ['action'],
      async (args, signal) => {
        try {
          return await this.run(s, args, signal);
        } catch (error) {
          if (!(error instanceof Fault) || error.code !== 'remote_path_not_linked') throw error;
          return {
            status: error.code,
            next:
              this.context(s).member.role === 'bot'
                ? 'Check catalog for the correct node and directory. For an additional directory explicitly requested by the human, prepare with attach=true, scope=bot and the exact absolute folder path. Do not ask for shell access.'
                : 'Ask the assigning Bot to check the working directory link and share the necessary task scope.',
          };
        }
      },
    );
  }
  private async run(s: State, x: Dict, signal: AbortSignal) {
    const a = this.context(s),
      turn = s.active!.turnId;
    const action = oneOf(x.action, [
      'catalog',
      'probe',
      'prepare',
      'list',
      'read',
      'inspect',
      'create',
      'replace',
      'apply',
      'status',
      'share', 'request_share',
    ] as const);
    if (action === 'catalog') {
      const nodes = this.catalog(a);
      const registrations = this.registrations(a).map(({nodeId, name, revision}) => ({
        tool: 'remote_register', nodeId, name, revision, root: nodes.find(n => n.nodeId === nodeId)?.root,
      }));
      return {
        nodes,
        ...(registrations.length ? { registrations } : !nodes.length && { blocked: 'remote_node_not_linked' }),
        actor: a.member.name,
        owner: a.bot.name,
        taskId: a.task?.id,
        supported: [
          'probe',
          'list',
          'read',
          'inspect',
          'create',
          'replace',
          'delete by confirmed manifest only',
        ],
        unsupported: ['move', 'shell'],
      };
    }
    if (action === 'apply' || action === 'status') {
      fields(x, ['action', 'grantId']);
      const g = this.get(x.grantId);
      if (
        g.session !== s.id ||
        g.actor !== a.member.id ||
        g.owner !== a.bot.id ||
        (g.assignment && !matches(g.assignment, a.task, action === 'status' && g.scope === 'task'))
      )
        throw new Fault('remote_grant_not_found', 404);
      if (action === 'status' && (!g.files || this.status(g) !== 'authorized')) return this.report(g);
      const base = this.node(a, g.nodeId, true);
      return this.cleanup(
        s,
        a,
        g,
        g.extraRoot ? { ...base, root: g.extraRoot } : base,
        signal,
        action === 'status',
      );
    }
    if (action === 'request_share') {
      fields(x,['action','nodeId','taskId','path','mode']);
      const t = this.app.work.ledger.task(safeId(x.taskId));
      const path = inputText(x.path,4096);
      if (a.member.id !== a.bot.id || a.bot.id !== t.ownerId || t.origin.botId === t.ownerId ||
          t.scope.kind !== 'project' || !sameScope(t.scope,a.bot.scope) || t.routine ||
          x.mode !== 'read' || !path.startsWith('/') || path !== posix.normalize(path))
        throw new Fault('remote_delegation_denied',403);
      if (!t.executorId) return {status:'unassigned', next:'Assign the Worker on this task first.'};
      const origin=this.app.work.ledger.bot(t.origin.botId);
      const node=this.node(a,x.nodeId);
      const grant=this.grants(origin.id).find(g=>g.delegate && g.scope==='bot' &&
        g.nodeId===node.nodeId && g.nodeVersion===node.version && g.mode!=='delete' && within(path,g.path) && this.status(g)==='authorized');
      if (!grant) return {status:'delegable_read_missing',next:'No matching delegable access from the task sender. Check the path and the original grant.'};
      return this.shareFolder(a,t,grant,node,path,'read',signal,()=>s.active?.turnId===turn);
    }
    const edit = action === 'create' || action === 'replace';
    const mode =
      action === 'prepare' || action === 'share'
        ? oneOf(x.mode, ['read', 'write', 'delete'] as const)
        : edit
          ? 'write'
          : 'read';
    const write = mode !== 'read';
    const base = this.node(a, x.nodeId, write);
    const recheck = () => {
      if (signal.aborted || s.active?.turnId !== turn) throw new Fault('cancelled', 409);
      const current = this.context(s);
      if (
        this.node(current, base.nodeId, write).version !== base.version ||
        current.member.id !== a.member.id ||
        current.task?.id !== a.task?.id
      )
        throw new Fault('remote_changed');
      return current;
    };
    const path = x.path === undefined ? '' : inputText(x.path, 4096);
    let extraRoot: string | undefined;
    if (x.attach !== undefined) {
      if (
        x.attach !== true ||
        action !== 'prepare' ||
        mode === 'delete' ||
        x.scope !== 'bot' ||
        a.member.role !== 'bot' ||
        !path.startsWith('/') ||
        path !== posix.normalize(path) ||
        path.endsWith('/')
      )
        throw new Fault('remote_invalid_scope');
      // Derive HOME from an authenticated registry entry. The proposal may
      // stat one exact directory, never list or read it before confirmation.
      const location = await this.call(base, { action: 'probe' }, signal);
      recheck();
      const home = location.root.slice(0, -base.root.length);
      if (!path.startsWith(home) || within(location.root, path) || within(path, location.root))
        throw new Fault('remote_invalid_scope');
      extraRoot = path.slice(home.length);
    } else if (path.startsWith('/')) {
      extraRoot = this.permitted(a, base).find(
        (g) => g.extraRoot && !g.parentGrant && within(path, g.path),
      )?.extraRoot;
    }
    const n = extraRoot ? { ...base, root: extraRoot } : base;
    const file = edit || action === 'read';
    if (file && (!path || path.endsWith('/'))) throw new Fault('remote_invalid');
    const parent = file ? posix.dirname(path) : path;
    const p = await this.call(n, { action: 'probe', path: parent === '.' ? '' : parent }, signal);
    const target = file ? p.path + '/' + posix.basename(path) : p.path;
    const current = recheck();
    const allowed = this.permitted(current, n);
    // Broad command trust covers only the registered working directory.
    const authority = extraRoot ? undefined : this.authority(current.member);
    const limited = this.limited(a.bot.id, n, p.path);
    if (write && limited) throw new Fault('remote_read_only', 403);
    const covering = allowed.filter(
      (g) => g.identity === p.hostIdentity && g.mode !== 'delete' && within(p.path, g.path),
    );
    // Prefer an exact folder over a parent, and verify the same inode that
    // was reviewed before reporting a grant as usable.
    const grant = covering
      .filter(
        (g) =>
          (!write || g.mode === 'write') && (!x.delegate || g.delegate) && (!x.grantId || x.grantId === g.id),
      )
      .sort(
        (a, b) => Number(b.mode === 'write') - Number(a.mode === 'write') || b.path.length - a.path.length,
      )[0];
    if (grant && (action === 'probe' || action === 'prepare')) {
      if (grant.path === p.path) {
        if (p.folderIdentity !== grant.folderIdentity) throw new Fault('remote_changed', 409);
      } else {
        await this.call(n, { action: 'probe', path: p.path, ...identity(grant) }, signal);
        if (
          !this.permitted(recheck(), n).some(
            (g) => g.id === grant.id && g.path === grant.path && g.mode === grant.mode,
          )
        )
          throw new Fault('remote_access_changed', 403);
      }
    }
    const info = {
      host: n.host,
      nodeId: n.nodeId,
      user: p.user,
      root: p.root,
      path: p.path,
      freeBytes: p.freeBytes,
      writable:
        p.writable && [current.member, current.bot].every((m) => this.app.harness!.additionalWrite(m)),
      actor: a.member.name,
      owner: a.bot.name,
      taskId: a.task?.id,
    };
    const access = grant || authority;
    if (action === 'probe') {
      let worker;
      if (x.taskId !== undefined) {
        const t = this.app.work.ledger.task(safeId(x.taskId));
        if (a.member.id === a.bot.id && sameScope(t.scope,a.bot.scope) && t.status === 'requested' &&
            !t.executorId && (t.ownerId === a.bot.id || t.origin.botId === a.bot.id)) {
          worker = {taskId:t.id, status:'unassigned', next:'No Worker yet. Use your own access. Check delegation after assignment.'};
        } else {
        if (
          a.member.id !== a.bot.id ||
          (t.ownerId !== a.bot.id && t.origin.botId !== a.bot.id) ||
          !sameScope(t.scope, a.bot.scope) ||
          !t.executorId ||
          !matches(assignment(t), t)
        )
          throw new Fault('remote_delegation_denied', 403);
        const m = this.app.work.ledger.member(t.executorId);
        const wa = { bot: this.app.work.ledger.bot(t.ownerId), member: m, task: t };
        const rights = this.permitted(wa, n).filter(
          (g) => g.mode !== 'delete' && g.identity === p.hostIdentity && within(p.path, g.path),
        );
        worker = {
          name: m.name,
          taskId: t.id,
          network: this.app.harness!.effective(m).network,
          writeEnabled: this.app.harness!.additionalWrite(m),
          grants: rights.filter(g=>t.ownerId===a.bot.id || g.owner===a.bot.id).map((g) => ({ path: g.path, mode: g.mode })),
        };
        }
      }
      return {
        worker,
        ...info,
        account: !!current.account,
        projectReviewer: authority === 'project',
        readOnly: limited,
        access:
          !limited && info.writable && (authority || covering.some((g) => g.mode === 'write'))
            ? 'write'
            : access
              ? 'read'
              : 'ask',
        grants: allowed.map((g) => ({
          grantId: g.id,
          mode: g.mode,
          path: g.path,
          scope: g.scope,
          expires: g.expires,
          delegate: g.delegate,
          sameHost: g.identity === p.hostIdentity,
        })),
      };
    }
    if (write && !info.writable) throw new Fault('remote_denied', 403);
    if (action === 'share') {
      fields(x, ['action', 'path', 'nodeId', 'grantId', 'taskId', 'mode']);
      if (
        (!authority && !x.grantId) ||
        (x.grantId !== undefined && (!grant?.delegate || grant.id !== x.grantId)) ||
        mode === 'delete' ||
        current.member.id !== current.bot.id
      )
        throw new Fault('remote_delegation_denied', 403);
      const t = this.app.work.ledger.task(safeId(x.taskId));
      const worker = t.executorId && this.app.work.ledger.member(t.executorId);
      if (
        !worker ||
        worker.role !== 'worker' ||
        !sameScope(t.scope, a.bot.scope) ||
        !sameScope(worker.scope, a.bot.scope) ||
        (t.ownerId !== a.bot.id && !(x.grantId && t.origin.botId===a.bot.id && t.scope.kind==='project')) ||
        t.assignedBy !== t.ownerId ||
        t.routine ||
        !matches(assignment(t), t)
      )
        throw new Fault('remote_delegation_denied', 403);
      this.node({bot:this.app.work.ledger.bot(t.ownerId),member:worker,task:t}, n.nodeId, write);
      if (!x.grantId && authority) {
        const g: Grant = {
          id: prefix + randomBytes(16).toString('hex'),
          assigned: authority,
          issued: this.now(),
          session: worker.sessionId,
          actor: worker.id,
          turn,
          owner: a.bot.id,
          project: n.projectId,
          nodeId: n.nodeId,
          host: n.host,
          user: p.user,
          root: p.root,
          path: p.path,
          identity: p.hostIdentity,
          folderIdentity: p.folderIdentity,
          nodeVersion: n.version,
          roleVersion: role(a.bot),
          mode,
          scope: 'task',
          confirmBy: this.now(),
          assignment: assignment(t),
        };
        this.app.store.transaction(() => {
          for (const prior of this.grants(a.bot.id)) {
            if (
              prior.assigned &&
              prior.nodeVersion === n.version &&
              prior.assignment?.taskId === t.id &&
              prior.path === g.path &&
              !prior.revoked
            ) {
              prior.revoked = this.now();
              prior.revokedBy = a.bot.id;
              this.save(prior);
            }
          }
          this.db.prepare('INSERT INTO remote_access VALUES(?,?,?)').run(g.id, g.owner, JSON.stringify(g));
        });
        return { ...info, worker: worker.id, taskId: t.id, mode, grantId: g.id };
      }
      if (!grant) throw new Fault('remote_delegation_denied', 403);
      return this.shareFolder(a,t,grant,base,p.path,mode,signal,()=>s.active?.turnId===turn,p.folderIdentity);
    }
    if (action === 'prepare') {
      fields(x, [
        'action',
        'nodeId',
        'path',
        'mode',
        'scope',
        'minutes',
        'delegate',
        'files',
        'readOnly',
        'attach',
      ]);
      if (extraRoot && !x.attach && !grant) throw new Fault('remote_link_scope_required', 403);
      if (mode !== 'delete' && x.files !== undefined) throw new Fault('remote_invalid');

      const scope =
        mode === 'delete'
          ? 'once'
          : oneOf(x.scope ?? (a.task ? 'task' : 'turn'), ['turn', 'task', 'bot'] as const);
      if (
        (x.readOnly !== undefined &&
          (x.readOnly !== true ||
            mode !== 'read' ||
            scope !== 'bot' ||
            x.delegate ||
            x.minutes !== undefined)) ||
        (scope === 'task' && !a.task) ||
        (scope === 'bot' && a.member.role !== 'bot') ||
        (x.delegate !== undefined && typeof x.delegate !== 'boolean') ||
        (x.delegate && scope !== 'bot') ||
        (scope === 'once' && x.scope !== undefined)
      )
        throw new Fault('remote_invalid_scope');
      const duration = x.minutes ?? (scope === 'once' ? 60 : undefined);
      if (
        duration !== undefined &&
        (typeof duration !== 'number' ||
          !Number.isInteger(duration) ||
          duration < 1 ||
          duration > (scope === 'once' ? 60 : 525600))
      )
        throw new Fault('remote_invalid_scope');
      const sufficient =
        (!x.scope && x.minutes === undefined) ||
        grant?.scope === scope ||
        grant?.scope === 'bot' ||
        scope === 'turn';
      const longEnough =
        !grant?.expires ||
        (duration === undefined ? !x.scope : grant.expires >= this.now() + duration * minute);
      if (mode !== 'delete' && (x.readOnly ? limited : authority || (grant && sufficient && longEnough))) {
        return { ...info, status: 'already_authorized', grantId: grant?.id };
      }
      if (extraRoot && !x.attach && mode !== 'delete') throw new Fault('remote_link_scope_required', 403);
      let files: FileSpec[] | undefined;
      const skipped: { name: string; reason: string }[] = [];
      if (mode === 'delete') {
        const specs = names(x.files);
        // Treat repeated drafts for the same immutable manifest as one
        // operation, even if two calls finish their probes concurrently.
        const checked = await this.call(
          n,
          {
            action: 'inspect',
            identity: p.hostIdentity,
            folder: p.path,
            folderIdentity: p.folderIdentity,
            path: p.path,
            files: specs,
            hash: specs.some((f) => !f.sha256),
          },
          signal,
        );
        recheck();
        files = specs.flatMap((f, i) => {
          const row = checked.items?.[i];
          const sha256 = row?.sha256 ?? f.sha256;
          if (
            !row ||
            row.name !== f.name ||
            row.error ||
            row.busy !== false ||
            !hex(row.revision) ||
            !hex(sha256) ||
            !Number.isSafeInteger(row.bytes) ||
            (f.sha256 && f.sha256 !== sha256) ||
            (f.bytes !== undefined && f.bytes !== row.bytes)
          ) {
            skipped.push({
              name: f.name,
              reason:
                row?.error ??
                (row?.busy === true
                  ? 'remote_busy'
                  : row?.busy === null
                    ? 'remote_unverified'
                    : 'remote_changed'),
            });
            return [];
          }
          return [{ name: f.name, revision: row.revision, bytes: row.bytes!, sha256 }];
        });
        if (!files.length) return { status: 'no_eligible_files', skipped };
        const existing = this.permitted(recheck(), n).find(
          (g) =>
            g.mode === 'delete' &&
            g.identity === p.hostIdentity &&
            g.folderIdentity === p.folderIdentity &&
            g.path === p.path &&
            digest(g.files) === digest(files),
        );
        if (existing)
          return {
            ...info,
            status: 'already_authorized',
            grantId: existing.id,
            skipped,
            next: 'Check status before continuing.',
          };
      }
      const now = this.now(),
        id = prefix + randomBytes(16).toString('hex');
      const expires = duration === undefined ? undefined : now + duration * minute;
      const g: RemotePlan = {
        id,
        session: s.id,
        turn,
        owner: a.bot.id,
        actor: a.member.id,
        project: n.projectId,
        nodeId: n.nodeId,
        host: n.host,
        user: p.user,
        root: p.root,
        path: p.path,
        identity: p.hostIdentity,
        folderIdentity: p.folderIdentity,
        nodeVersion: n.version,
        roleVersion: role(a.bot),
        mode,
        scope,
        expires,
        confirmBy: Math.min(now + 15 * minute, expires ?? Infinity),
        minutes: duration,
        assignment: a.task ? assignment(a.task) : undefined,
        delegate: x.delegate === true,
        readOnly: x.readOnly === true,
        extraRoot,
        parentGrant: extraRoot && !x.attach ? grant?.id : undefined,
        files,
      };
      const same = (candidate: RemotePlan) =>
        candidate.confirmBy > now &&
        candidate.turn === turn &&
        candidate.session === s.id &&
        candidate.assignment?.version === g.assignment?.version &&
        candidate.assignment?.run === g.assignment?.run &&
        candidate.nodeVersion === n.version &&
        candidate.identity === g.identity &&
        candidate.path === g.path &&
        candidate.folderIdentity === g.folderIdentity &&
        candidate.mode === mode &&
        candidate.scope === scope &&
        candidate.delegate === g.delegate &&
        candidate.readOnly === g.readOnly &&
        digest(candidate.files ?? []) === digest(files ?? []) &&
        candidate.minutes === duration;
      for (const q of s.active?.questions ?? []) {
        if (q.request.kind === 'approval' && q.request.directory?.remote && same(q.request.directory.remote))
          return { ...info, status: 'already_pending', requestId: q.requestId };
      }
      const requestFor = (draft: RemotePlan) => ({
        ...info,
        status: 'approval_required',
        directory_request: {
          path: draft.id,
          mode: write ? 'write' : 'read',
          reason: 'Remote files · ' + mode,
        },
        scope,
        expires: draft.expires,
        selected: files?.length,
        skipped,
      });
      for (const [key, draft] of this.drafts) {
        if (draft.confirmBy <= now) this.drafts.delete(key);
        else if (same(draft)) return requestFor(draft);
      }
      if (this.drafts.size >= 128) throw new Fault('remote_plan_limit', 409);
      this.drafts.set(id, g);
      return requestFor(g);
    }
    if (!access) return { ...info, status: 'approval_required', next: 'prepare', mode };
    const args: Dict = {
      action,
      path: target,
      ...(grant
        ? identity(grant)
        : { identity: p.hostIdentity, folder: p.path, folderIdentity: p.folderIdentity }),
    };
    if (action === 'inspect') {
      args.files = names(x.files);
      args.hash = x.hash !== false;
    }
    if (edit) {
      if (
        typeof x.content !== 'string' ||
        Buffer.byteLength(x.content) > 128 * 1024 ||
        (action === 'replace' ? !hex(x.revision) : x.revision !== undefined)
      )
        throw new Fault('remote_invalid');
      args.content = x.content;
      args.revision = x.revision;
    }
    const finish = this.begin(a, n, action, target, grant?.id);
    try {
      const r = await this.call(n, args, signal);
      const after = recheck();
      if (
        grant
          ? !this.permitted(after, n).some(
              (g) => g.id === grant.id && g.path === grant.path && g.mode === grant.mode,
            )
          : !authority || this.authority(after.member) !== authority
      )
        throw new Fault('remote_access_changed', 403);
      finish('verified', r);
      return r;
    } catch (e) {
      finish(edit ? 'unconfirmed' : e instanceof Fault ? e.code : 'remote_transport_unverified');
      throw e;
    }
  }
}
