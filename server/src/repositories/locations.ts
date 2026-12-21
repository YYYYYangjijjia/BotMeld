import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { digest, Fault, safeId, type Dict } from '../common.ts';
import type { Peer } from '../devices.ts';
import type { WorkService } from '../work/service.ts';
import { fields, type Scope } from '../work/model.ts';
import { locate } from './git.ts';
import { changed, unsafe, validate, within } from './paths.ts';
import type { Location, RepositoryBrowser } from './browser.ts';

export type Link = Location & { project: string; family: string; git: string; writable: number };
type Extra = Omit<Link, 'personal'> & { id: string; personal: number };
export const canWrite = () => process.env.BOTMELD_PROJECT_WRITE === '1';
const conflict = () => new Fault('repository_conflict', 409);
const restricted = () => new Fault('repository_restricted', 403);
const busy = () => new Fault('repository_project_busy', 409);
type Guard = {
  release: (project: string, permission: boolean) => Promise<void>;
  idle: (project: string, permission?: boolean) => void;
  retire: (project: string) => () => void;
};

// One project remains the same logical team throughout a move. Selection, revision
// and engine generation are changed atomically, without renaming anything on disk.
export class ProjectDirectories {
  private readonly work: WorkService;
  private readonly browser: RepositoryBrowser;
  private readonly state: string[];
  guard?: Guard;
  constructor(work: WorkService, browser: RepositoryBrowser, state: string[]) {
    this.work = work;
    this.browser = browser;
    this.state = state;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_directories(
        id TEXT PRIMARY KEY, project TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
        identity TEXT UNIQUE NOT NULL, family TEXT UNIQUE NOT NULL, git TEXT NOT NULL,
        writable INTEGER NOT NULL, personal INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS project_directories_scope ON project_directories(project);
      CREATE VIEW IF NOT EXISTS project_locations AS
        SELECT project,path,identity,family,writable FROM project_repositories UNION ALL
        SELECT project,path,identity,family,writable FROM project_directories;
    `);
  }
  private get db() {
    return this.work.ledger.db;
  }
  private extras(project: string) {
    return this.db
      .prepare('SELECT * FROM project_directories WHERE project=? ORDER BY rowid')
      .all(project) as unknown as Extra[];
  }
  main(project: string) {
    return this.db.prepare('SELECT * FROM project_repositories WHERE project=?').get(project) as
      | Link
      | undefined;
  }
  check(link: Omit<Link, 'personal'>, personal: boolean): Location {
    try {
      const approved = this.browser.shared();
      if (validate(link.path, this.state, approved, personal) !== link.identity) throw changed();
      const git = locate(link.path, this.state, approved, link.git);
      if ((git?.id ?? '') !== link.git || (git?.family ?? link.identity) !== link.family) throw changed();
      return { path: link.path, identity: link.identity };
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw unsafe();
    }
  }
  private available(link: Omit<Link, 'personal'>, personal: boolean) {
    try {
      this.check(link, personal);
      return true;
    } catch {
      return false;
    }
  }
  private bridge(project: string) {
    return this.db.prepare('SELECT data FROM project_bridges WHERE project=?').get(project)?.data;
  }
  revision(project: string) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get('locations:' + project);
    return digest([
      project,
      row?.value,
      this.main(project),
      this.extras(project),
      this.bridge(project),
      canWrite(),
    ]);
  }
  locations(project: string, peer: Peer) {
    this.work.ledger.project(project);
    const link = this.main(project);
    const personal = this.browser.selected(project);
    const available = !link || this.available(link, personal);
    const limited = !peer.owner && (personal || !available);
    return {
      kind: 'locations' as const,
      revision: this.revision(project),
      canWrite: canWrite(),
      canReplace: !limited && !this.bridge(project),
      main: {
        restricted: limited,
        path: limited ? undefined : link?.path,
        external: !!link,
        available,
        writable: !link || (!!link.writable && canWrite()),
      },
      extras: this.extras(project).map((e) => {
        const available = this.available(e, !!e.personal);
        const restricted = !peer.owner && (!!e.personal || !available);
        return {
          id: e.id,
          path: restricted ? basename(e.path) : e.path,
          available,
          restricted,
          writable: !!e.writable && canWrite(),
        };
      }),
    };
  }
  removed() {
    const rows = this.db
      .prepare(
        `SELECT p.id, json_extract(p.data,'$.name') name, r.at
      FROM removed_projects r JOIN projects p ON p.id=r.project ORDER BY r.at DESC`,
      )
      .all();
    return {
      kind: 'removed' as const,
      items: rows.map((r) => ({
        projectId: String(r.id),
        name: String(r.name),
        at: Number(r.at),
        revision: this.revision(String(r.id)),
      })),
    };
  }
  // File tools receive opaque IDs scoped to the executing project, never a
  // caller-selected absolute filesystem path.
  catalog(scope: Scope) {
    if (scope.kind !== 'project' || this.work.ledger.removed(scope.id)) return [];
    return this.extras(scope.id).map((e) => ({
      id: e.id,
      name: basename(e.path),
      writable: !!e.writable && canWrite(),
    }));
  }
  folderFor(scope: Scope, path: string) {
    if (scope.kind !== 'project') return;
    return this.extras(scope.id).find(e => within(path, e.path))?.id;
  }
  extra(scope: Scope, id: string) {
    if (scope.kind !== 'project' || this.work.ledger.removed(scope.id)) throw restricted();
    const e = this.extras(scope.id).find((item) => item.id === id);
    if (!e) throw restricted();
    return { ...this.check(e, !!e.personal), writable: !!e.writable && canWrite() };
  }
  // A native index can refer to the primary workspace while its current cwd
  // is inside an attached folder. Pin both the grant and the physical cwd.
  nativeFolder(cwd: string) {
    const locations = this.db
      .prepare('SELECT project,path FROM project_locations')
      .all()
      .filter((item) => within(cwd, String(item.path)))
      .sort((a, b) => String(b.path).length - String(a.path).length);
    const owner = locations[0];
    if (!owner) {
      // Exact links may also point into an operator-approved root before
      // its folder has been registered as a project. Never accept a client path.
      const identity = validate(cwd, this.state, this.browser.shared());
      return { pin: digest([cwd, identity]), name: basename(cwd) };
    }
    const project = String(owner.project);
    const name = this.work.ledger.project(project).name;
    const extra = this.extras(project).find((item) => item.path === owner.path);
    const main = this.main(project);
    const root = extra
      ? this.extra({ kind: 'project', id: project }, extra.id)
      : main && this.check(main, this.browser.selected(project));
    if (!root || root.path !== owner.path) throw changed();
    const identity = cwd === root.path ? root.identity : validate(cwd, this.state, [root.path]);
    return {
      project,
      name,
      id: extra?.id,
      root: root.path,
      pin: digest([project, extra?.id, root.identity, cwd, identity]),
    };
  }
  ensureFree(location: Location, family: string) {
    if (
      this.db
        .prepare('SELECT 1 FROM project_locations WHERE path=? OR identity=? OR family=?')
        .get(location.path, location.identity, family)
    )
      throw conflict();
    if (
      this.db
        .prepare("SELECT 1 FROM project_locations WHERE instr(path,?||'/')=1 OR instr(?,path||'/')=1")
        .get(location.path, location.path)
    )
      throw new Fault('repository_overlap', 409);
  }
  private checkRevision(c: Dict, peer: Peer) {
    const project = safeId(c.projectId);
    const l = this.work.ledger;
    if (!peer.manage || c.confirmed !== true) throw new Fault('repository_confirmation_required', 400);
    if (this.revision(project) !== c.revision || (c.kind === 'restore') !== l.removed(project))
      throw changed();
    if (c.kind !== 'restore') l.project(project);
    if (c.kind === 'remove' || c.kind === 'restore' || c.kind === 'permission' || c.role === 'main') {
      const main = this.main(project);
      if (
        !peer.owner &&
        ((main && (this.browser.selected(project) || !this.available(main, false))) ||
          ((c.kind === 'remove' || c.kind === 'restore') &&
            this.extras(project).some((e) => e.personal || !this.available(e, false))))
      )
        throw restricted();
    }
    return project;
  }
  async release(c: Dict, peer: Peer) {
    const project = this.checkRevision(c, peer);
    if (c.kind === 'bind' && this.bridge(project)) throw new Fault('repository_bridge_active', 409);
    if (!this.guard) throw busy();
    await this.guard.release(project, c.kind === 'permission');
  }
  private save(project: string, change: string) {
    const { store } = this.work.ledger;
    const { seq } = store.append(
      'server',
      { type: 'session.repository', projectId: project, change },
      'user',
    );
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('locations:' + project, String(seq));
  }
  change(c: Dict, peer: Peer, candidate?: Location & { family: string; git: string }) {
    const project = this.checkRevision(c, peer);
    const { store } = this.work.ledger;
    const updated = { kind: 'updated' as const };
    let committed: (() => void) | undefined;
    store.transaction(() => {
      if (c.kind === 'remove' || c.kind === 'restore') {
        fields(c, ['kind', 'projectId', 'revision', 'confirmed']);
        if (c.kind === 'remove') {
          if (!this.guard) throw busy();
          this.guard.idle(project);
          if (
            this.db
              .prepare(
                `SELECT 1 FROM routines r, json_each(r.data,'$.projects') p
            WHERE r.status='active' AND json_extract(p.value,'$.id')=?`,
              )
              .get(project)
          )
            throw new Fault('repository_routine_active', 409);
          this.db.prepare('INSERT INTO removed_projects VALUES(?,?)').run(project, Date.now());
        } else {
          // A missing or changed mount stays unavailable, even after restoring
          // the team. The owner can then explicitly select a replacement.
          this.db.prepare('DELETE FROM removed_projects WHERE project=?').run(project);
        }
        this.save(project, c.kind);
        return;
      }
      if (c.kind === 'permission') {
        fields(c, ['kind', 'projectId', 'revision', 'confirmed', 'writable']);
        const link = this.main(project);
        if (!link || typeof c.writable !== 'boolean') throw new Fault('invalid_repository', 400);
        if (c.writable && !canWrite()) throw new Fault('repository_read_only', 403);
        if (c.writable) this.check(link, this.browser.selected(project));
        if (!this.guard) throw busy();
        this.guard.idle(project, true);
        this.db
          .prepare('UPDATE project_repositories SET writable=? WHERE project=?')
          .run(Number(c.writable), project);
        this.save(project, 'permission');
        return;
      }
      if (c.kind === 'extra') {
        fields(c, ['kind', 'projectId', 'revision', 'id', 'confirmed', 'action']);
        const e = this.extras(project).find((e) => e.id === c.id);
        if (!e) throw changed();
        if (!peer.owner && (e.personal || !this.available(e, false))) throw restricted();
        if (c.action === 'remove') this.db.prepare('DELETE FROM project_directories WHERE id=?').run(e.id);
        else {
          if (c.action !== 'read' && c.action !== 'write') throw new Fault('invalid_repository', 400);
          if (c.action === 'write' && !canWrite()) throw new Fault('repository_read_only', 403);
          this.check(e, !!e.personal);
          this.db
            .prepare('UPDATE project_directories SET writable=? WHERE id=?')
            .run(Number(c.action === 'write'), e.id);
        }
        this.save(project, 'extra');
        return;
      }
      fields(c, ['kind', 'projectId', 'revision', 'token', 'confirmed', 'role', 'writable']);
      if (!candidate || typeof c.writable !== 'boolean' || (c.role !== 'main' && c.role !== 'extra'))
        throw new Fault('invalid_repository', 400);
      if (candidate.personal && !peer.owner) throw restricted();
      if (c.writable && !canWrite()) throw new Fault('repository_read_only', 403);
      // In this transaction an outgoing main binding does not compete
      // with its replacement. Every other project and attachment still does.
      if (c.role === 'main') {
        const old = this.main(project);
        if (old?.path === candidate.path && old.identity === candidate.identity) throw conflict();
        this.db.prepare('DELETE FROM project_repositories WHERE project=?').run(project);
      }
      this.ensureFree(candidate, candidate.family);
      const values = [
        project,
        candidate.path,
        candidate.identity,
        candidate.family,
        candidate.git,
        Number(c.writable),
      ];
      if (c.role === 'extra') {
        if (this.extras(project).length >= 32) throw new Fault('repository_limit', 409);
        this.db
          .prepare('INSERT INTO project_directories VALUES(?,?,?,?,?,?,?,?)')
          .run('dir_' + randomBytes(9).toString('hex'), ...values, Number(!!candidate.personal));
      } else {
        if (this.bridge(project)) throw new Fault('repository_bridge_active', 409);
        if (!this.guard) throw busy();
        this.guard.idle(project);
        committed = this.guard.retire(project);
        this.db.prepare('DELETE FROM repository_selections WHERE project=?').run(project);
        this.db.prepare('INSERT INTO project_repositories VALUES(?,?,?,?,?,?)').run(...values);
        if (candidate.personal) this.db.prepare('INSERT INTO repository_selections VALUES(?)').run(project);
      }
      this.save(project, c.role);
    });
    committed?.();
    return updated;
  }
}
