import { digest, Fault, inputText, safeId, type Dict } from './common.ts';
import type { MemoryJob } from './codex/consolidate.ts';
import type { Ledger } from './work/ledger.ts';
import { fields, localId, oneOf, positive } from './work/model.ts';
import { membership, visibility } from './recall.ts';

export type Target = { scope: string; sid: string };
type Mode = 'off' | 'review' | 'auto';
type Summary = {
  mode: Mode;
  revision: number;
  at: number;
  status: 'idle' | 'running' | 'empty' | 'review' | 'accepted' | 'failed' | 'interrupted' | 'quota';
};
type Ref = { messageId: string; version: number; at: number };
type Source = Ref & { text: string };
type Entry = Ref & Target & { id: string; start: number; size: number; automatic: number };
type Engine = {
  available: (automatic: boolean) => boolean;
  run: (job: MemoryJob) => Promise<Map<number, string>>;
  release: () => void;
};
const day = 86_400_000;
const decision = `SELECT json_extract(data,'$.messageId') AS messageId, version,
  json_extract(data,'$.at') AS at, CASE WHEN json_extract(data,'$.senderId')='user' THEN json_extract(data,'$.text') END AS text FROM board_posts
  WHERE project=? AND live=1 AND json_extract(data,'$.kind')='decision' ORDER BY seq DESC LIMIT 1`;
const personal = `SELECT id AS messageId,version,json_extract(detail,'$.at') at,body text FROM messages m
  WHERE session=? AND client_id IS NOT NULL AND length(body) BETWEEN 1 AND 800
    AND json_extract(detail,'$.sourceDevice') IS NOT NULL AND json_extract(detail,'$.source')='user'
    AND json_extract(detail,'$.direction')='in' AND json_extract(detail,'$.phase')='input'
    AND json_extract(detail,'$.delivery')='delivered' AND json_extract(detail,'$.withdrawn') IS NOT 1
    AND json_extract(detail,'$.hidden') IS NOT 1 AND json_extract(detail,'$.taskId') IS NULL
    AND json_extract(detail,'$.requestId') IS NULL AND json_array_length(detail,'$.references')=0
    AND coalesce(json_array_length(detail,'$.attachments'),0)=0
    AND NOT EXISTS(SELECT 1 FROM quick_links q WHERE q.session=m.session AND q.message=m.id)
    AND NOT EXISTS(SELECT 1 FROM messages n WHERE n.session=m.session AND n.id=m.id AND n.version>m.version)`;
// Conservative exclusion only. No attempt to make arbitrary messages safe by redacting substrings.
const sensitive =
  /https?:\/\/|[A-Za-z0-9_-]{32}|口令|密码|凭据|密钥|验证码|配对码|\b(?:password|bearer|token|secret|api[-_ ]?key)\b/i;
const key = (scope: string, r: Ref) => localId('dream', scope, r.messageId, r.version);

// A pending proposal stores only an offset into an immutable message version.
// Withdrawal or replacement removes it from future reads immediately.
export class Dreams {
  private readonly l: Ledger;
  private readonly clock: () => number;
  private readonly engine: Engine;
  private pending?: { scope: string; stop: AbortController; result: Promise<void> };
  private nextCheck = 0;

  constructor(l: Ledger, clock: () => number, engine: Engine) {
    this.l = l;
    this.clock = clock;
    this.engine = engine;
    l.db.exec(`
      CREATE TABLE IF NOT EXISTS dream_scopes(
        scope TEXT PRIMARY KEY, sid TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'off',
        revision INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle', due INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dream_items(
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, sid TEXT NOT NULL, messageId TEXT NOT NULL,
        version INTEGER NOT NULL, at INTEGER NOT NULL, start INTEGER NOT NULL, size INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, automatic INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pending_memories ON dream_items(scope,at) WHERE size>0;
      UPDATE dream_scopes SET status='interrupted' WHERE status='running';
    `);
  }
  get busy() {
    return !!this.pending;
  }
  async cancel() {
    const job = this.pending;
    job?.stop.abort();
    await job?.result;
  }

  private current(t: Target, r: Ref) {
    const row = t.scope.startsWith('project:')
      ? this.l.db.prepare(decision).get(t.scope.slice(8))
      : this.l.db.prepare(personal + ' AND id=?').get(t.sid, r.messageId);
    if (row && row.messageId === r.messageId && row.version === r.version && row.text) return row as Source;
  }
  source(origin: string) {
    const r = this.l.db.prepare('SELECT * FROM dream_items WHERE id=?').get(origin) as Entry | undefined;
    if (!r) return;
    return {
      messageId: r.messageId,
      version: r.version,
      at: r.at,
      automatic: !!r.automatic,
      valid: !!this.current(r, r),
    };
  }
  list(t: Target) {
    const state = this.l.db
      .prepare('SELECT mode,revision,at,status FROM dream_scopes WHERE scope=?')
      .get(t.scope) as Summary | undefined;
    const rows = this.l.db
      .prepare('SELECT * FROM dream_items WHERE scope=? AND size>0 ORDER BY at DESC LIMIT 32')
      .all(t.scope) as Entry[];
    const pending = rows.flatMap((r) => {
      const current = this.current(t, r);
      return current
        ? [{ id: r.id, text: current.text.slice(r.start, r.start + r.size), source: current }]
        : [];
    });
    return { unavailable: !!this.l.actor(t.sid)?.provider, ...(state ?? ({ mode: 'off', revision: 1, at: 0, status: 'idle' } as Summary)), pending };
  }

  private candidates(t: Target) {
    const rows = (
      t.scope.startsWith('project:')
        ? this.l.db.prepare(decision).all(t.scope.slice(8))
        : this.l.db
            .prepare(
              personal +
                ' AND first_seq >= coalesce((SELECT first_seq FROM messages WHERE session=? ORDER BY first_seq DESC LIMIT 1 OFFSET 127),0) ORDER BY first_seq DESC LIMIT 32',
            )
            .all(t.sid, t.sid)
    ) as Source[];
    const seen = this.l.db.prepare('SELECT 1 FROM dream_items WHERE id=?');
    return rows
      .filter((r) => r.text && r.text.length <= 800 && !sensitive.test(r.text) && !seen.get(key(t.scope, r)))
      .slice(0, 10);
  }

  private duplicate(scope: string, text: string) {
    const rows = this.l.db
      .prepare(
        `SELECT origin FROM notes WHERE scope=? AND text=?
      UNION ALL SELECT id AS origin FROM dream_items WHERE scope=? AND size>0 AND fingerprint=?`,
      )
      .all(scope, text, scope, digest(text));
    return rows.some((r) => !r.origin || this.source(String(r.origin))?.valid);
  }

  private adopt(t: Target, origin: string, text: string, visibility = 'scope') {
    const id = localId('note', t.scope, origin);
    this.l.db
      .prepare(
        `INSERT INTO notes(scope,id,text,version,updatedAt,visibility,origin)
        VALUES(?,?,?,1,?,?,?)`,
      )
      .run(t.scope, id, text, this.clock(), visibility, origin);
  }

  edit(t: Target, input: Dict) {
    const common = ['botId', 'projectId', 'id', 'action'];
    const { db } = this.l;
    const { scope, sid } = t;
    switch (input.action) {
      case 'dream':
        fields(input, common);
        this.start(t, 'off');
        break;
      case 'schedule': {
        fields(input, [...common, 'mode', 'revision']);
        const mode = oneOf(input.mode, ['off', 'review', 'auto'] as const);
        if (mode !== 'off' && this.l.actor(sid)?.provider) throw new Fault('dream_unsupported', 409);
        if (mode === 'auto' && !scope.startsWith('project:')) throw new Fault('invalid_option', 400);
        db.prepare('INSERT OR IGNORE INTO dream_scopes(scope,sid) VALUES(?,?)').run(scope, sid);
        if (
          !db
            .prepare('UPDATE dream_scopes SET mode=?,revision=revision+1,due=? WHERE scope=? AND revision=?')
            .run(mode, this.clock() + day, scope, positive(input.revision)).changes
        )
          throw new Fault('stale_memory', 409);
        if (this.pending?.scope === scope) this.pending.stop.abort();
        break;
      }
      case 'dismiss':
      case 'accept': {
        fields(input, [
          ...common,
          'candidateId',
          ...(input.action === 'accept' ? ['text', 'visibility'] : []),
        ]);
        const id = safeId(input.candidateId);
        const r = db.prepare('SELECT * FROM dream_items WHERE scope=? AND id=? AND size>0').get(scope, id) as
          | Entry
          | undefined;
        if (!r) throw new Fault('stale_memory', 409);
        if (input.action === 'accept') {
          const current = this.current(t, r);
          if (!current) throw new Fault('stale_memory', 409);
          this.adopt(
            t,
            id,
            input.text === undefined
              ? current.text.slice(r.start, r.start + r.size)
              : inputText(input.text, 6000).trim(),
            input.visibility === undefined ? 'scope' : visibility(input.visibility, scope),
          );
        }
        db.prepare("UPDATE dream_items SET start=0,size=0,fingerprint='' WHERE id=?").run(id);
        break;
      }
      case 'undo':
        fields(input, [...common, 'memoryId', 'version']);
        if (
          positive(input.version) !== 1 ||
          !db
            .prepare('DELETE FROM notes WHERE scope=? AND id=? AND version=1 AND origin IS NOT NULL')
            .run(scope, safeId(input.memoryId)).changes
        )
          throw new Fault('stale_memory', 409);
        break;
      default:
        throw new Fault('invalid_request', 400);
    }
  }

  private status(t: Target, value: Summary['status']) {
    this.l.db
      .prepare('UPDATE dream_scopes SET status=?,at=?,due=? WHERE scope=?')
      .run(value, this.clock(), this.clock() + day, t.scope);
    this.l.store.append(t.sid, { type: 'session.memory', scope: t.scope, status: value });
  }

  private start(t: Target, mode: Mode) {
    const automatic = mode !== 'off';
    if (this.busy || !this.engine.available(automatic)) throw new Fault('dream_busy', 409);
    const { db } = this.l;
    const actor = this.l.actor(t.sid);
    if (!actor || actor.quick || actor.archived) throw new Fault('memory_unavailable', 403);
    if (actor.provider) throw new Fault('dream_unsupported', 409);
    const epoch = membership(this.l, actor);
    db.prepare('INSERT OR IGNORE INTO dream_scopes(scope,sid) VALUES(?,?)').run(t.scope, t.sid);
    const sources = this.candidates(t);
    if (!sources.length) {
      this.status(t, 'empty');
      return;
    }
    this.status(t, 'running');
    const stop = new AbortController();
    const binding = this.l.state(t.sid)?.binding;
    const job = {
      records: sources.map((s) => s.text),
      automatic,
      signal: stop.signal,
      account: binding?.accountKey,
      model: actor.model ?? binding?.model,
      current: () =>
        !this.l.member(actor.id).provider && epoch === membership(this.l, this.l.member(actor.id)) && sources.every((r) => !!this.current(t, r)),
    };
    const result = Promise.resolve()
      .then(() => this.engine.run(job))
      .then((items) =>
        this.l.store.transaction(() => {
          if (stop.signal.aborted || this.l.member(actor.id).provider || epoch !== membership(this.l, this.l.member(actor.id)))
            throw new Fault('cancelled', 409);
          let status: Summary['status'] = 'empty';
          for (const [i, r] of sources.entries()) {
            const id = key(t.scope, r);
            const text = items.get(i);
            const save = text && this.current(t, r) && !this.duplicate(t.scope, text);
            const accept = !!save && mode === 'auto' && text === r.text && !/[\r\n]/.test(r.text);
            const pending = save && !accept ? text : '';
            db.prepare('INSERT INTO dream_items VALUES(?,?,?,?,?,?,?,?,?,?)').run(
              id,
              t.scope,
              t.sid,
              r.messageId,
              r.version,
              r.at,
              pending ? r.text.indexOf(pending) : 0,
              pending.length,
              pending ? digest(pending) : '',
              Number(accept),
            );
            if (accept) {
              this.adopt(t, id, r.text);
              status = 'accepted';
            } else if (save) status = 'review';
          }
          this.status(t, status);
        }),
      )
      .catch((error) =>
        this.l.store.transaction(() => {
          this.status(
            t,
            stop.signal.aborted ||
              (error instanceof Fault &&
                ['cancelled', 'stale_memory', 'memory_unavailable'].includes(error.code))
              ? 'interrupted'
              : error instanceof Fault && error.code === 'dream_quota'
                ? 'quota'
                : 'failed',
          );
        }),
      )
      .finally(() => {
        this.pending = undefined;
        this.engine.release();
      });
    this.pending = { scope: t.scope, stop, result };
  }

  sweep() {
    const now = this.clock();
    if (this.busy || now < this.nextCheck) return;
    this.nextCheck = now + 60_000;
    const next = this.l.db
      .prepare("SELECT scope,sid,mode FROM dream_scopes WHERE mode<>'off' AND due<=? AND sid NOT IN (SELECT session FROM removed_project_members) AND NOT EXISTS (SELECT 1 FROM members WHERE session=sid AND json_extract(data,'$.provider') IS NOT NULL) ORDER BY due LIMIT 1")
      .get(now) as (Target & { mode: Mode }) | undefined;
    if (!next || !this.engine.available(true)) return;
    this.l.store.transaction(() => {
      try {
        this.start(next, next.mode);
      } catch (error) {
        if (!(error instanceof Fault) || error.code !== 'memory_unavailable') throw error;
        this.l.db
          .prepare("UPDATE dream_scopes SET mode='off', revision=revision+1 WHERE scope=?")
          .run(next.scope);
        this.status(next, 'interrupted');
      }
    });
  }
}
