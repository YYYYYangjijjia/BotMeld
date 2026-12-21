import { digest, Fault, safeId, type Dict } from './common.ts';
import { workerMemory } from './recall.ts';
import type { Ledger } from './work/ledger.ts';
import { fields, oneOf } from './work/model.ts';

export type Mode = 'auto' | 'review' | 'off';
type Row = {
  scope: string; name: string; kind: 'project' | 'bot' | 'worker'; projectId?: string; taskId?: string;
  mode: Mode; inherited: boolean; unavailable: boolean;
};
type State = { scope: string; sid: string; name: string; kind: Row['kind']; projectId: string | null;
  provider: string | null; mode: Mode | null; revision: number | null; explicit: number | null; };
const active = `
  WITH participants AS (
    SELECT json_extract(data,'$.role') kind,id,session sid,json_extract(data,'$.name') name,
      CASE WHEN scope LIKE 'project:%' THEN substr(scope,9) END projectId,
      json_extract(data,'$.provider') provider
    FROM members WHERE json_extract(data,'$.quick') IS NOT 1 AND json_extract(data,'$.departure') IS NULL
      AND json_extract(data,'$.archived') IS NOT 1 AND session NOT IN (SELECT session FROM removed_project_members)
  ), targets AS (
    SELECT kind||':'||id scope, sid,name,kind,projectId,provider FROM participants
    UNION ALL
    SELECT 'project:'||p.id,m.sid,json_extract(p.data,'$.name'),'project',p.id,m.provider
    FROM projects p JOIN participants m ON m.id=json_extract(p.data,'$.coordinatorId')
  )
  SELECT t.*,d.mode,d.revision,d.explicit FROM targets t LEFT JOIN dream_scopes d ON d.scope=t.scope
  WHERE (? IS NULL OR t.projectId=?) ORDER BY t.scope`;

export class DreamPolicy {
  private readonly ledger: Ledger;
  constructor(ledger: Ledger, reset?: { model: string; effort: string; crossEngine: boolean }) {
    this.ledger = ledger;
    const { db, store } = ledger;
    store.transaction(() => {
      db.exec('CREATE TABLE IF NOT EXISTS dream_defaults(scope TEXT PRIMARY KEY, mode TEXT, revision INTEGER NOT NULL) STRICT');
      if (!db.prepare("SELECT 1 FROM pragma_table_info('dream_scopes') WHERE name='explicit'").get()) {
        db.exec(`ALTER TABLE dream_scopes ADD COLUMN explicit INTEGER NOT NULL DEFAULT 0;
          -- Earlier implicit schedules had revision one. Explicit edits always advanced it.
          UPDATE dream_scopes SET explicit=1 WHERE revision>1;
          UPDATE dream_scopes SET mode='auto' WHERE mode='off' AND revision=1;`);
      }
      // The operator can deliberately reset scheduling once on this installation.
      // Keep notes, reviewed sources, receipts and all later edits untouched.
      if (reset && db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES('dream:reset:v1','1')").run().changes) {
        db.exec(`UPDATE dream_defaults SET mode=NULL,revision=revision+1;
          UPDATE dream_scopes SET explicit=0,mode='auto',revision=revision+1,due=0;`);
        db.prepare(`INSERT INTO dream_settings VALUES(1,2,?)
          ON CONFLICT(id) DO UPDATE SET revision=revision+1,data=excluded.data`).run(JSON.stringify(reset));
      }
    });
  }
  private defaults(projectId?: string) {
    const query = this.ledger.db.prepare('SELECT mode,revision FROM dream_defaults WHERE scope=?');
    const global = query.get('global');
    const project = projectId ? query.get('project:' + projectId) : undefined;
    return {
      defaultMode: (project?.mode ?? global?.mode ?? 'auto') as Mode,
      inherited: (projectId ? project : global)?.mode == null,
      rev: [global?.revision, project?.revision],
    };
  }
  initial(sid: string) {
    const m = this.ledger.actor(sid);
    return this.defaults(m?.scope.kind === 'project' ? m.scope.id : undefined).defaultMode;
  }
  private states(projectId?: string) {
    if (projectId) this.ledger.project(projectId);
    return this.ledger.db.prepare(active).all(projectId ?? null, projectId ?? null) as State[];
  }
  page(crossEngine: boolean, projectId?: string) {
    const { defaultMode, inherited, rev } = this.defaults(projectId);
    const states = this.states(projectId);
    const rows: Row[] = states.map(s => ({
      scope: s.scope, name: s.name, kind: s.kind, projectId: s.projectId ?? undefined,
      mode: s.explicit ? s.mode! : this.defaults(s.projectId ?? undefined).defaultMode,
      inherited: !s.explicit, unavailable: !!s.provider && !crossEngine,
      taskId: s.kind === 'worker' ? workerMemory(this.ledger, this.ledger.actor(s.sid)!)?.taskId : undefined,
    }));
    const version = digest([projectId, rev, rows, states.map(s => s.revision ?? 1)]);
    return { defaultMode, inherited, version, rows };
  }
  batch(input: Dict, crossEngine: boolean, now: number) {
    fields(input, ['action', 'id', 'projectId', 'version', 'scopes', 'mode', 'setDefault']);
    const projectId = input.projectId === undefined ? undefined : safeId(input.projectId);
    const page = this.page(crossEngine, projectId);
    if (input.version !== page.version) throw new Fault('stale_memory',409);
    const mode = oneOf(input.mode, ['auto','review','off','inherit'] as const);
    if (typeof input.setDefault !== 'boolean' || !Array.isArray(input.scopes) ||
      (!input.setDefault && !input.scopes.length) || input.scopes.length > page.rows.length)
      throw new Fault('invalid_option',400);
    const allowed = new Set(page.rows.map(r => r.scope));
    const selected = new Set(input.scopes);
    if (selected.size !== input.scopes.length || input.scopes.some(k => !allowed.has(k)))
      throw new Fault('invalid_scope',400);
    const { db } = this.ledger;
    if (input.setDefault)
      db.prepare(`INSERT INTO dream_defaults VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET
        mode=excluded.mode,revision=revision+1`).run(projectId ? 'project:' + projectId : 'global',mode==='inherit' ? null : mode);
    const changed = new Set<string>();
    for (const s of this.states(projectId)) {
      const chosen = selected.has(s.scope);
      if (!chosen && (s.explicit || !input.setDefault)) continue;
      const explicit = chosen && mode !== 'inherit';
      const value = chosen && mode !== 'inherit' ? mode : this.defaults(s.projectId ?? undefined).defaultMode;
      if (!chosen && value === s.mode) continue;
      db.prepare(`INSERT INTO dream_scopes(scope,sid,mode,revision,due,explicit) VALUES(?,?,?,2,?,?)
        ON CONFLICT(scope) DO UPDATE SET mode=excluded.mode,explicit=excluded.explicit,revision=revision+1,due=excluded.due`)
        .run(s.scope,s.sid,value,now,Number(explicit));
      changed.add(s.scope);
    }
    return changed;
  }
}
