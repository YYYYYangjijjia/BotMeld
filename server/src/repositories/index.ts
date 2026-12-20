import { randomBytes } from 'node:crypto';
import { lstatSync, opendirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { digest, Fault, record, safeId, type Dict } from '../common.ts';
import type { Peer } from '../devices.ts';
import { fields, localId, scopeKey, type Scope } from '../work/model.ts';
import type { WorkService } from '../work/service.ts';
import { applyBridge, guide, planInstall, previewBridge, type Plan } from './bridge.ts';
import { inspectGit, locate, type GitState } from './git.ts';
import {
  changed,
  directory,
  displayable,
  identity,
  roots,
  trusted,
  unsafe,
  validate,
  withDirectory,
} from './paths.ts';
import { RepositoryBrowser, type Location } from './browser.ts';

type Link = Location & { project: string; family: string; git: string; writable: number };
type Ticket = Location & { peer: string; projectId?: string; until: number; version: string };
type Open = { sessionId: string; projectId: string };
type Candidate = { key: string; name: string; parent?: string; existing?: Open };
export type RepositoryList = { kind: 'list'; configured: boolean; limited: boolean; items: Candidate[] };
export type RepositoryPreview = {
  kind: 'preview';
  token: string;
  folder: string;
  selectedPath?: string;
  external: boolean;
  projectId?: string;
  existing?: Open;
  canWrite: boolean;
  writable: boolean;
  bridge: ReturnType<typeof previewBridge>['state'];
  files: string[];
  git: GitState;
};
export type RepositoryResult =
  | ReturnType<RepositoryBrowser['browse']>
  | RepositoryList
  | RepositoryPreview
  | ({ kind: 'open' } & Open)
  | { kind: 'updated' };
const canWrite = () => process.env.BOTMELD_PROJECT_WRITE === '1';
const token = () => randomBytes(18).toString('base64url');
const hints = [
  'AGENTS.override.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'README.md',
  'ROADMAP.md',
  'docs',
  'reports',
  '.agents/skills',
  '.claude/skills',
  '.gemini/skills',
  '.agent/skills',
];

function survey(root: string, plan?: Plan) {
  const entries = [];
  for (const key of hints) {
    if (key.includes('/')) {
      const dir = lstatSync(join(root, dirname(key)), { throwIfNoEntry: false });
      if (!dir?.isDirectory() || !trusted(dir)) continue;
    }
    const s = lstatSync(join(root, key), { throwIfNoEntry: false });
    if (s && trusted(s) && (s.isDirectory() || (s.isFile() && s.nlink === 1)))
      entries.push({ key, id: identity(s), size: s.size, modified: s.mtimeMs });
  }
  const bridge = previewBridge(root, plan);
  return { entries, bridge };
}

export class Repositories {
  private readonly work: WorkService;
  private readonly state: string[];
  private readonly tickets = new Map<string, Ticket>();
  private readonly browser: RepositoryBrowser;
  private scans = 0;
  constructor(work: WorkService, storage: string) {
    this.work = work;
    const db = work.ledger.db;
    const path = db.location();
    this.state = [storage, ...(path ? [dirname(path)] : [])];
    this.browser = new RepositoryBrowser(db, this.state);
    db.exec(
      'CREATE TABLE IF NOT EXISTS project_repositories(' +
        'project TEXT PRIMARY KEY, path TEXT UNIQUE, identity TEXT UNIQUE,' +
        'family TEXT UNIQUE, git TEXT NOT NULL, writable INTEGER NOT NULL) STRICT;' +
        'CREATE TABLE IF NOT EXISTS project_bridges(project TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;',
    );
  }
  private get ledger() {
    return this.work.ledger;
  }
  private link(projectId: string) {
    return this.ledger.db.prepare('SELECT * FROM project_repositories WHERE project=?').get(projectId) as
      | Link
      | undefined;
  }
  private plan(projectId?: string) {
    if (!projectId) return;
    const row = this.ledger.db.prepare('SELECT data FROM project_bridges WHERE project=?').get(projectId);
    if (row) return JSON.parse(String(row.data)) as Plan;
  }
  private target(projectId: string): Open {
    const p = this.ledger.project(projectId);
    return { projectId, sessionId: this.ledger.bot(p.coordinatorId).sessionId };
  }
  external(scope: Scope) {
    return scope.kind === 'project' && !!this.link(scope.id);
  }
  writable(scope: Scope) {
    const link = scope.kind === 'project' && this.link(scope.id);
    return !link || (!!link.writable && canWrite());
  }
  // Always check the original binding. A missing, revoked or replaced root
  // must never silently turn into a different (even managed) workspace.
  resolve(scope: Scope): Location | undefined {
    const link = scope.kind === 'project' && this.link(scope.id);
    if (!link) return;
    try {
      const approved = this.browser.shared();
      if (validate(link.path, this.state, approved, this.browser.selected(link.project)) !== link.identity) throw changed();
      const git = locate(link.path, this.state, approved);
      if ((git?.id ?? '') !== link.git || (git?.family ?? link.identity) !== link.family) throw changed();
      return { path: link.path, identity: link.identity };
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw unsafe();
    }
  }
  instructions(scope: Scope) {
    if (scope.kind !== 'project') return '';
    const plan = this.plan(scope.id);
    const path = this.work.files.workspace(scope);
    if (plan && previewBridge(path, plan).state === 'active')
      return '请遵守当前项目原有规则并先阅读 .botmeld/AGENTS.md。进度快照需按当前状态核对。';
    return guide.trim();
  }

  private list(): RepositoryList {
    const items: Candidate[] = [];
    const approved = roots();
    let scanned = 0;
    for (const base of approved) {
      directory(base);
      const dir = opendirSync(base);
      try {
        for (let entry; (entry = dir.readSync()); ) {
          if (++scanned > 2048 || items.length >= 500) break;
          if (!entry.isDirectory() || !displayable(entry.name)) continue;
          const path = join(base, entry.name);
          let id: string;
          try {
            id = validate(path, this.state);
          } catch {
            continue;
          }
          const key = this.browser.remember({ path, identity: id });
          const row = this.ledger.db
            .prepare('SELECT project FROM project_repositories WHERE path=? AND identity=?')
            .get(path, id);
          items.push({
            key,
            name: entry.name,
            parent: approved.length > 1 ? basename(base) : undefined,
            existing: row ? this.target(String(row.project)) : undefined,
          });
        }
      } finally {
        dir.closeSync();
      }
      if (scanned > 2048 || items.length >= 500) break;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    return {
      kind: 'list',
      configured: !!approved.length,
      limited: scanned > 2048 || items.length >= 500,
      items,
    };
  }
  private capture(location: Location, projectId?: string) {
    const { path, identity: id } = location;
    const external = !projectId || !!this.link(projectId);
    const approved = this.browser.shared();
    const personal = projectId ? this.browser.selected(projectId) : location.personal;
    if (external ? validate(path, this.state, approved, personal) !== id : directory(path) !== id) throw changed();
    if (projectId && external) this.resolve({ kind: 'project', id: projectId });
    const git = locate(path, this.state, approved);
    const family = git?.family ?? id;
    const data = withDirectory(path, id, (root) => survey(root, this.plan(projectId)));
    const version = digest([id, family, git?.id, data, canWrite()]);
    return { data, git, family, version, external };
  }
  private async scan(location: Location, projectId: string | undefined, authorize: () => Peer) {
    if (this.scans >= 2) throw new Fault('repository_busy', 429);
    this.scans++;
    try {
      const before = this.capture(location, projectId);
      const git = await inspectGit(location.path, before.git);
      const peer = authorize();
      if (location.personal && !peer.owner) throw unsafe();
      const snapshot = this.capture(location, projectId);
      if (snapshot.version !== before.version) throw changed();
      return { ...snapshot, status: git, peer, version: digest([snapshot.version, git]) };
    } finally {
      this.scans--;
    }
  }

  private existing(location: Location, family: string) {
    const row = this.ledger.db
      .prepare(
        'SELECT project, path, identity FROM project_repositories WHERE path=? OR identity=? OR family=?',
      )
      .get(location.path, location.identity, family);
    if (!row) return;
    const projectId = String(row.project);
    if (row.path === location.path && row.identity !== location.identity) throw changed();
    this.resolve({ kind: 'project', id: projectId });
    return this.target(projectId);
  }

  private async preview(c: Dict, authorize: () => Peer): Promise<RepositoryPreview> {
    let location: Location | undefined;
    let projectId: string | undefined;
    if (c.kind === 'scan') {
      fields(c, ['kind', 'key']);
      location = this.browser.pick(safeId(c.key), authorize());
    } else {
      fields(c, ['kind', 'projectId']);
      projectId = this.ledger.project(safeId(c.projectId)).id;
      const path = this.work.files.workspace({ kind: 'project', id: projectId });
      location = { path, identity: directory(path) };
    }
    const { data, family, version, status, peer, external } = await this.scan(location, projectId, authorize);
    const key = token();
    if (peer.manage) {
      while (this.tickets.size >= 64) this.tickets.delete(this.tickets.keys().next().value!);
      this.tickets.set(key, { ...location, projectId, version, peer: peer.id, until: Date.now() + 600_000 });
    }
    return {
      kind: 'preview',
      token: key,
      projectId,
      external,
      selectedPath: !projectId && peer.manage ? location.path : undefined,
      folder: external ? basename(location.path) : 'BotMeld',
      existing: projectId ? undefined : this.existing(location, family),
      writable: !!projectId && this.writable({ kind: 'project', id: projectId }),
      canWrite: (!external || canWrite()) && peer.manage,
      git: status,
      bridge: data.bridge.state,
      files: data.entries.map((v) => v.key),
    };
  }

  private attach(c: Dict, ticket: Ticket, family: string, git: string) {
    fields(c, [
      'kind',
      'token',
      'confirmed',
      'writable',
      'name',
      'coordinatorName',
      'team',
      'color',
      'icon',
      'coordinator',
    ]);
    if (typeof c.writable !== 'boolean' || ticket.projectId) throw new Fault('invalid_repository', 400);
    if (c.writable && !canWrite()) throw new Fault('repository_read_only', 403);
    const existing = this.existing(ticket, family);
    if (existing) return existing;
    // Overlapping workspaces could grant a second project write access to a read-only one.
    if (this.ledger.db.prepare(
      "SELECT 1 FROM project_repositories WHERE instr(path,?||'/')=1 OR instr(?,path||'/')=1",
    ).get(ticket.path,ticket.path)) throw new Fault('repository_overlap',409);
    const id = localId('attach', c.token);
    const projectId = localId('project', id);
    return this.ledger.store.transaction(() => {
      const { sessionId } = this.work.command({
        kind: 'project',
        id,
        sessionId: 'home',
        projectId,
        name: c.name,
        icon: c.icon,
        color: c.color,
        coordinatorName: c.coordinatorName,
        coordinator: c.coordinator,
        team: c.team,
      });
      this.ledger.db
        .prepare('INSERT INTO project_repositories VALUES(?,?,?,?,?,?)')
        .run(projectId, ticket.path, ticket.identity, family, git, c.writable ? 1 : 0);
      if (ticket.personal)
        this.ledger.db.prepare('INSERT INTO repository_selections VALUES(?)').run(projectId);
      this.ledger.store.append(
        sessionId,
        { type: 'session.repository', projectId, writable: c.writable },
        'user',
      );
      return { projectId, sessionId };
    });
  }

  private bridge(c: Dict, ticket: Ticket) {
    fields(c, ['kind', 'token', 'confirmed', 'enable']);
    const projectId = ticket.projectId;
    if (!projectId || typeof c.enable !== 'boolean') throw new Fault('invalid_repository', 400);
    const scope = { kind: 'project', id: projectId } as const;
    if (!this.writable(scope)) throw new Fault('repository_read_only', 403);
    const { db, store } = this.ledger;
    const { sessionId } = this.target(projectId);
    const active = db
      .prepare('SELECT count(*) AS n FROM tasks WHERE scope=? AND open=1')
      .get(scopeKey(scope));
    const status =
      '# BotMeld 项目进度快照\n\n' +
      new Date().toISOString() +
      ' · 版本 ' +
      store.latest() +
      '\n\n接入时未结束的任务数为 ' +
      active?.n +
      '。后续进度、修订和撤回请在项目工作面板核实。\n';
    withDirectory(ticket.path, ticket.identity, (root) => {
      let plan = this.plan(projectId);
      if (!plan && !c.enable) return;
      if (plan && previewBridge(root, plan).state === 'conflict') throw new Fault('bridge_conflict', 409);
      if (plan?.action === 'active' && c.enable) return;
      plan ??= planInstall(root, status);
      plan.action = c.enable ? 'install' : 'remove';
      const save = db.prepare('INSERT OR REPLACE INTO project_bridges VALUES(?,?)');
      save.run(projectId, JSON.stringify(plan));
      applyBridge(root, plan);
      store.transaction(() => {
        if (c.enable) save.run(projectId, JSON.stringify({ ...plan, action: 'active' }));
        else db.prepare('DELETE FROM project_bridges WHERE project=?').run(projectId);
        store.append(sessionId, { type: 'session.repository', projectId, bridge: c.enable }, 'user');
      });
    });
  }

  async command(input: unknown, authenticate: () => Peer): Promise<RepositoryResult> {
    if (!record(input)) throw new Fault('invalid_repository', 400);
    const authorize = () => {
      const peer = authenticate();
      if (!peer.manage && input.kind !== 'inspect') throw new Fault('device_admin_required', 403);
      return peer;
    };
    const peer = authorize();
    try {
      if (input.kind === 'browse') return this.browser.browse(input, peer);
      if (input.kind === 'favorite' || input.kind === 'shareRoot') {
        this.browser.update(input, peer);
        return {kind:'updated'};
      }
      if (input.kind === 'list') {
        fields(input, ['kind']);
        return this.list();
      }
      if (input.kind === 'scan' || input.kind === 'inspect') return await this.preview(input, authorize);
      if (input.kind !== 'attach' && input.kind !== 'bridge') throw new Fault('invalid_repository', 400);
      if (input.confirmed !== true) throw new Fault('repository_confirmation_required', 400);
      const ticket = this.tickets.get(safeId(input.token));
      if (!ticket || ticket.peer !== peer.id || ticket.until < Date.now()) throw changed();
      const scan = await this.scan(ticket, ticket.projectId, authorize);
      if (scan.version !== ticket.version || ticket.until < Date.now()) throw changed();
      return this.ledger.store.fromDevice(peer.id, () => {
        if (input.kind === 'attach')
          return { kind: 'open' as const, ...this.attach(input, ticket, scan.family, scan.git?.id ?? '') };
        this.bridge(input, ticket);
        return { kind: 'updated' as const };
      });
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw unsafe();
    }
  }
}
