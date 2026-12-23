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

import { canWrite, ProjectDirectories } from './locations.ts';
type Ticket = Location & {
  replace?: string;
  peer: string;
  projectId?: string;
  until: number;
  version: string;
};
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
  | ReturnType<ProjectDirectories['locations']>
  | ReturnType<ProjectDirectories['removed']>
  | ReturnType<RepositoryBrowser['browse']>
  | RepositoryList
  | RepositoryPreview
  | ({ kind: 'open' } & Open)
  | { kind: 'updated' };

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
  readonly directories: ProjectDirectories;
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
    this.directories = new ProjectDirectories(work, this.browser, this.state);
  }
  private get ledger() {
    return this.work.ledger;
  }
  private link(projectId: string) {
    return this.directories.main(projectId);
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
    if (scope.kind !== 'project') return;
    if (this.ledger.removed(scope.id)) throw new Fault('project_not_found', 404);
    const link = this.link(scope.id);
    if (link) return this.directories.check(link, this.browser.selected(link.project));
  }
  instructions(scope: Scope) {
    if (scope.kind !== 'project') return '';
    const plan = this.plan(scope.id);
    const path = this.work.files.workspace(scope);
    const main =
      plan && previewBridge(path, plan).state === 'active'
        ? '请遵守当前项目原有规则并先阅读 .botmeld/AGENTS.md。进度快照需按当前状态核对。'
        : guide.trim();
    return main + '\nUse directory_files without a path to discover extra project folders. Access local extras only via directory_files or read-only directory_inspect.';
  }

  fileLocation(key: string, peer: Peer) {
    return this.browser.fileLocation(key, peer);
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
            existing:
              row && !this.ledger.removed(String(row.project)) ? this.target(String(row.project)) : undefined,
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
    if (external ? validate(path, this.state, approved, personal) !== id : directory(path) !== id)
      throw changed();
    if (projectId && external) this.resolve({ kind: 'project', id: projectId });
    const git = locate(path, this.state, approved, projectId ? this.link(projectId)?.git : undefined);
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

  private existing(location: Location, family: string, replace?: string) {
    const row = this.ledger.db
      .prepare(
        'SELECT project, path, identity FROM project_repositories WHERE path=? OR identity=? OR family=?',
      )
      .get(location.path, location.identity, family);
    if (!row) return;
    const projectId = String(row.project);
    if (this.ledger.removed(projectId)) throw new Fault('repository_removed', 409);
    // The same checkout may have been moved or replaced on disk. Only a
    // preview explicitly bound to its original project can repair that link.
    if (projectId === replace && (row.path !== location.path || row.identity !== location.identity)) return;
    if (row.path === location.path && row.identity !== location.identity) throw changed();
    this.resolve({ kind: 'project', id: projectId });
    return this.target(projectId);
  }

  private async preview(c: Dict, authorize: () => Peer): Promise<RepositoryPreview> {
    let location: Location | undefined;
    let projectId: string | undefined;
    if (c.kind === 'scan') {
      fields(c, ['kind', 'key', 'replace']);
      location = this.browser.pick(safeId(c.key), authorize());
    } else {
      fields(c, ['kind', 'projectId']);
      projectId = this.ledger.project(safeId(c.projectId)).id;
      const path = this.work.files.workspace({ kind: 'project', id: projectId });
      location = { path, identity: directory(path) };
    }
    const replace = c.replace === undefined ? undefined : this.ledger.project(safeId(c.replace)).id;
    const { data, family, version, status, peer, external } = await this.scan(location, projectId, authorize);
    const key = token();
    if (peer.manage) {
      while (this.tickets.size >= 64) this.tickets.delete(this.tickets.keys().next().value!);
      this.tickets.set(key, {
        ...location,
        projectId,
        replace,
        version,
        peer: peer.id,
        until: Date.now() + 600_000,
      });
    }
    return {
      kind: 'preview',
      token: key,
      projectId,
      external,
      selectedPath: !projectId && peer.manage ? location.path : undefined,
      folder: external ? basename(location.path) : 'BotMeld',
      existing: projectId ? undefined : this.existing(location, family, replace),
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
    this.directories.ensureFree(ticket, family);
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
    if (
      ticket.projectId &&
      this.work.files.workspace({ kind: 'project', id: ticket.projectId }) !== ticket.path
    )
      throw changed();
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
      if (input.kind === 'locations') {
        fields(input, ['kind', 'projectId']);
        return this.directories.locations(safeId(input.projectId), peer);
      }
      if (input.kind === 'removed') {
        fields(input, ['kind']);
        return this.directories.removed();
      }
      if (
        input.kind === 'remove' ||
        input.kind === 'restore' ||
        input.kind === 'permission' ||
        input.kind === 'extra'
      ) {
        if (input.kind === 'remove' || input.kind === 'permission')
          await this.directories.release(input, peer);
        return this.ledger.store.fromDevice(peer.id, () => this.directories.change(input, authorize()));
      }
      if (input.kind === 'browse') return this.browser.browse(input, peer);
      if (input.kind === 'favorite' || input.kind === 'shareRoot') {
        this.browser.update(input, peer);
        return { kind: 'updated' };
      }
      if (input.kind === 'list') {
        fields(input, ['kind']);
        return this.list();
      }
      if (input.kind === 'scan' || input.kind === 'inspect') return await this.preview(input, authorize);
      if (input.kind !== 'attach' && input.kind !== 'bridge' && input.kind !== 'bind')
        throw new Fault('invalid_repository', 400);
      if (input.confirmed !== true) throw new Fault('repository_confirmation_required', 400);
      const ticket = this.tickets.get(safeId(input.token));
      if (!ticket || ticket.peer !== peer.id || ticket.until < Date.now()) throw changed();
      if (
        ticket.replace &&
        (input.kind !== 'bind' || input.role !== 'main' || input.projectId !== ticket.replace)
      )
        throw changed();
      if (input.kind === 'bind') {
        if (ticket.projectId) throw changed();
        if (input.role === 'main') await this.directories.release(input, peer);
      }
      const scan = await this.scan(ticket, ticket.projectId, authorize);
      if (scan.version !== ticket.version || ticket.until < Date.now()) throw changed();
      return this.ledger.store.fromDevice(peer.id, () => {
        if (input.kind === 'bind')
          return this.directories.change(input, authorize(), {
            ...ticket,
            family: scan.family,
            git: scan.git?.id ?? '',
          });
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
