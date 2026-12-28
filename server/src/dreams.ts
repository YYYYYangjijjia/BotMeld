import { digest, Fault, inputText, safeId, type Dict } from './common.ts';
import { selectMemories, type DreamStage, type MemoryJob, type MemorySelector } from './memory-selector.ts';
import type { Ledger } from './work/ledger.ts';
import { fields, localId, oneOf, positive } from './work/model.ts';
import { DreamPolicy, type Mode } from './dream-policy.ts';
import { membership, visibility, workerMemory } from './recall.ts';
import { restricted } from './history.ts';

export const coreBudget = { count: 3, length: 200 };
export function coreText(text: string) {
  return text.length <= coreBudget.length && JSON.stringify(text).length <= 320 && !restricted.test(text);
}
export type Organizer = { model?: string; effort?: string; crossEngine: boolean; resetOnce?: boolean };

export type Target = { scope: string; sid: string; taskId?: string; schedule?: string };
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
  selector: MemorySelector;
  defaults?: Organizer;
  release: () => void;
};
const day = 86_400_000;
// Keep only known categories. Never serialize an exception, RPC data, account,
// prompt, excerpt or model output into the durable session journal.
const reasons = new Set([
  'cancelled', 'stale_memory', 'memory_unavailable', 'dream_quota', 'profile_changed',
  'login_required', 'unidentified_profile', 'native_policy_mismatch', 'invalid_engine_payload',
  'engine_launch_failed', 'engine_pipe_error', 'engine_disconnected', 'engine_overloaded',
  'engine_timeout', 'engine_rpc_error', 'engine_closed', 'invalid_params', 'unsupported_method',
  'invalid_response', 'invalid_frame', 'truncated_frame', 'frame_too_large', 'request_too_large',
  'intent_pending', 'intent_unavailable', 'intent_unavailable_unexpected_item', 'intent_unavailable_tool',
  'intent_unavailable_turn_failed', 'intent_unavailable_empty', 'intent_unavailable_timeout',
  'intent_unavailable_aborted', 'intent_unavailable_json', 'invalid_selection', 'invalid_selection_source',
  'invalid_selection_duplicate', 'invalid_selection_length', 'invalid_selection_excerpt',
]);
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
// A Worker receives device-originated instructions via the dispatch ledger.
// Automatic reports, model interventions and unconfirmed deliveries do not qualify.
const intervention = `SELECT m.id AS messageId,m.version,json_extract(m.detail,'$.at') at,m.body text
  FROM messages m JOIN command_devices d ON d.id=m.id
  WHERE m.session=? AND json_extract(m.detail,'$.taskId')=? AND length(m.body) BETWEEN 1 AND 800
    AND json_extract(m.detail,'$.source')='user' AND json_extract(m.detail,'$.direction')='in'
    AND json_extract(m.detail,'$.phase')='intervention' AND json_extract(m.detail,'$.delivery')='delivered'
    AND json_extract(m.detail,'$.withdrawn') IS NOT 1 AND json_extract(m.detail,'$.hidden') IS NOT 1
    AND json_array_length(m.detail,'$.references')=0 AND coalesce(json_array_length(m.detail,'$.attachments'),0)=0
    AND NOT EXISTS(SELECT 1 FROM messages n WHERE n.session=m.session AND n.id=m.id AND n.version>m.version)`;
// Conservative exclusion only. No attempt to make arbitrary messages safe by redacting substrings.
const sensitive =
  /https?:\/\/|[A-Za-z0-9_-]{32}|口令|密码|凭据|密钥|验证码|配对码|\b(?:password|bearer|token|secret|api[-_ ]?key)\b/i;
const key = (scope: string, r: Ref) => localId('dream', scope, r.messageId, r.version);

// A pending proposal stores only an offset into an immutable message version.
// Withdrawal or replacement removes it from future reads immediately.
export class Dreams {
  readonly policy: DreamPolicy;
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
      CREATE TABLE IF NOT EXISTS dream_settings(
        id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,data TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dream_usage(
        scope TEXT PRIMARY KEY,at INTEGER NOT NULL,model TEXT,effort TEXT,
        fresh INTEGER,reads INTEGER,output INTEGER NOT NULL
      ) STRICT;
    `);
    l.store.transaction(() => {
      const interrupted = l.db.prepare(
        "UPDATE dream_scopes SET status='interrupted' WHERE status='running' RETURNING sid,scope",
      ).all();
      for (const { sid, scope } of interrupted)
        l.store.append(String(sid), { type: 'session.memory', scope, status: 'interrupted',
          diagnostic: { stage: 'recovery', reason: 'server_restart' } });
    });
    this.policy = new DreamPolicy(l, engine.defaults?.resetOnce ? this.defaults() : undefined);
  }
  get busy() {
    return !!this.pending;
  }
  async cancel() {
    const job = this.pending;
    job?.stop.abort();
    await job?.result;
  }

  private defaults() {
    return {
      model: this.engine.defaults?.model ?? 'gpt-6-luna',
      effort: this.engine.defaults?.effort ?? 'medium',
      crossEngine: this.engine.defaults?.crossEngine ?? false,
    };
  }
  settings() {
    const row = this.l.db.prepare('SELECT revision,data FROM dream_settings WHERE id=1').get();
    const config: Organizer = row ? JSON.parse(String(row.data)) : this.defaults();
    return { ...config, provider: this.engine.selector.provider, revision: Number(row?.revision ?? 1) };
  }
  batch(input: Dict) {
    const changed = this.policy.batch(input, this.settings().crossEngine, this.clock());
    if (this.pending && changed.has(this.pending.scope)) this.pending.stop.abort();
  }
  configure(input: Dict, models: ReadonlyArray<{ id: string; efforts: string[] }>) {
    fields(input, ['botId','projectId','taskId','action','id','revision','model','effort','crossEngine','provider']);
    const current = this.settings();
    if (positive(input.revision) !== current.revision) throw new Fault('stale_memory', 409);
    if (input.provider !== current.provider) throw new Fault('dream_unsupported', 409);
    const model = models.find(m => m.id === input.model);
    if (input.model != null && !model) throw new Fault('unknown_model', 409);
    const effort = input.effort;
    if (effort != null && (typeof effort !== 'string' || !model?.efforts.includes(effort)))
      throw new Fault('unsupported_effort', 409);
    if (typeof input.crossEngine !== 'boolean') throw new Fault('invalid_option', 400);
    const config: Organizer = { model: model?.id, effort: typeof effort === 'string' ? effort : undefined,
      crossEngine: input.crossEngine };
    this.l.db.prepare('INSERT OR REPLACE INTO dream_settings VALUES(1,?,?)')
      .run(current.revision + 1, JSON.stringify(config));
    this.pending?.stop.abort();
  }

  private current(t: Target, r: Ref) {
    // Saved origins retain only the opaque per-assignment scope. Resolve the
    // current task again so edits and stale handles cannot cross assignments.
    if (t.scope.startsWith('assignment_')) {
      const actor = this.l.actor(t.sid);
      const live = actor && workerMemory(this.l, actor);
      if (!live || live.scope !== t.scope) return;
      const row = this.l.db.prepare(intervention + ' AND m.id=? AND m.version=?')
        .get(t.sid, live.taskId, r.messageId, r.version);
      return row as Source | undefined;
    }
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
      .get(t.schedule ?? t.scope) as Summary | undefined;
    const rows = this.l.db
      .prepare('SELECT * FROM dream_items WHERE scope=? AND size>0 ORDER BY at DESC LIMIT 32')
      .all(t.scope) as Entry[];
    const pending = rows.flatMap((r) => {
      const current = this.current(t, r);
      return current
        ? [{ id: r.id, text: current.text.slice(r.start, r.start + r.size), source: current }]
        : [];
    });
    const organizer = this.settings();
    const unavailable = !!this.l.actor(t.sid)?.provider && !organizer.crossEngine;
    const usage = this.l.db.prepare('SELECT * FROM dream_usage WHERE scope=?').get(t.scope);
    return { unavailable, organizer, ...(state ?? ({ mode: this.policy.initial(t.sid), revision: 1, at: 0, status: 'idle' } as Summary)), pending,
      usage: usage && { at: Number(usage.at), model: usage.model && String(usage.model), effort: String(usage.effort),
        fresh: usage.fresh === null ? null : Number(usage.fresh), reads: usage.reads === null ? null : Number(usage.reads),
        output: Number(usage.output) } };
  }

  private candidates(t: Target, crossEngine: boolean) {
    const rows = (
      t.taskId
        ? this.l.db.prepare(intervention + (crossEngine ? '' : `
            AND EXISTS (SELECT 1 FROM engine_usage u WHERE u.session=m.session AND u.task=json_extract(m.detail,'$.taskId') AND u.engine='codex')
            AND NOT EXISTS (SELECT 1 FROM engine_usage u WHERE u.session=m.session AND u.task=json_extract(m.detail,'$.taskId') AND u.engine<>'codex')`) +
            ' ORDER BY m.first_seq DESC LIMIT 32').all(t.sid,t.taskId)
        : t.scope.startsWith('project:')
        ? this.l.db.prepare(decision).all(t.scope.slice(8))
        : this.l.db
            .prepare(
              personal +
                (crossEngine ? '' : " AND EXISTS (SELECT 1 FROM engine_usage u WHERE u.session=m.session AND u.turn=m.turn AND u.engine='codex')") +
                ' AND first_seq >= coalesce((SELECT first_seq FROM messages WHERE session=? ORDER BY first_seq DESC LIMIT 1 OFFSET 127),0) ORDER BY first_seq DESC LIMIT 32',
            )
            .all(t.sid, t.sid)
    ) as Source[];
    const seen = this.l.db.prepare('SELECT 1 FROM dream_items WHERE id=?');
    return rows
      .filter((r) => r.text && r.text.length <= 800 && !restricted.test(r.text) && !sensitive.test(r.text) && !seen.get(key(t.scope, r)))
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

  private adopt(t: Target, origin: string, text: string, visibility = 'scope', core = false) {
    const id = localId('note', t.scope, origin);
    if (core) {
      const active = this.l.db.prepare('SELECT origin FROM notes WHERE scope=? AND core=1').all(t.scope)
        .filter(row => !row.origin || this.source(String(row.origin))?.valid);
      core = coreText(text) && active.length < coreBudget.count;
    }
    this.l.db
      .prepare(
        `INSERT INTO notes(scope,id,text,version,updatedAt,visibility,origin,core,createdBy)
        VALUES(?,?,?,1,?,?,?,?,'dream')`,
      )
      .run(t.scope, id, text, this.clock(), visibility, origin, Number(core));
  }

  edit(t: Target, input: Dict) {
    const common = ['botId', 'projectId', 'taskId', 'id', 'action'];
    const { db } = this.l;
    const { scope, sid } = t;
    switch (input.action) {
      case 'dream':
        fields(input, common);
        this.start(t, this.list(t).mode, false);
        break;
      case 'schedule': {
        fields(input, [...common, 'mode', 'revision']);
        const mode = oneOf(input.mode, ['off', 'review', 'auto'] as const);
        if (mode !== 'off' && this.l.actor(sid)?.provider && !this.settings().crossEngine)
          throw new Fault('dream_unsupported', 409);
        const schedule = t.schedule ?? scope;
        db.prepare('INSERT OR IGNORE INTO dream_scopes(scope,sid) VALUES(?,?)').run(schedule, sid);
        if (
          !db
            .prepare('UPDATE dream_scopes SET mode=?,explicit=1,revision=revision+1,due=? WHERE scope=? AND revision=?')
            .run(mode, this.clock() + day, schedule, positive(input.revision)).changes
        )
          throw new Fault('stale_memory', 409);
        if (this.pending?.scope === schedule) this.pending.stop.abort();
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

  private status(t: Target, value: Summary['status'], diagnostic?: Dict) {
    this.l.db
      .prepare('UPDATE dream_scopes SET status=?,at=?,due=? WHERE scope=?')
      .run(value, this.clock(), this.clock() + day, t.schedule ?? t.scope);
    this.l.store.append(t.sid, { type: 'session.memory', scope: t.scope, status: value, diagnostic });
  }

  private start(t: Target, mode: Mode, automatic = true) {
    if (this.busy || !this.engine.available(automatic)) throw new Fault('dream_busy', 409);
    const { db } = this.l;
    const actor = this.l.actor(t.sid);
    if (!actor || actor.quick || actor.archived || actor.departure ||
        (actor.role !== 'bot' && workerMemory(this.l, actor)?.scope !== t.scope))
      throw new Fault('memory_unavailable', 403);
    const settings = this.settings();
    if (actor.provider && !settings.crossEngine) throw new Fault('dream_unsupported', 409);
    const epoch = membership(this.l, actor);
    db.prepare('INSERT OR IGNORE INTO dream_scopes(scope,sid,mode) VALUES(?,?,?)').run(t.schedule ?? t.scope, t.sid, mode);
    const sources = this.candidates(t, settings.crossEngine);
    if (!sources.length) {
      this.status(t, 'empty');
      return;
    }
    this.status(t, 'running');
    const stop = new AbortController();
    const binding = this.l.state(t.sid)?.binding;
    const current = () => {
      const live = this.l.actor(t.sid);
      return !stop.signal.aborted && !!live && live.id === actor.id && !live.archived && !live.departure &&
        live.provider === actor.provider && this.settings().revision === settings.revision &&
        epoch === membership(this.l, live) && sources.every((r) => !!this.current(t, r));
    };
    let usage: Parameters<NonNullable<MemoryJob['usage']>>[0] | undefined;
    let stage: DreamStage = 'launch';
    const started = this.clock();
    const job: MemoryJob = {
      records: sources.map((s) => s.text),
      stage: (value) => { stage = value; },
      automatic,
      signal: stop.signal,
      account: binding?.accountKey,
      model: settings.model ?? this.l.modelDefaults.codex?.model,
      effort: settings.effort ?? 'low',
      usage: (reading) => { usage = reading; },
      current,
    };
    const result = Promise.resolve()
      .then(() => selectMemories(this.engine.selector, job))
      .then((items) =>
        this.l.store.transaction(() => {
          stage = 'save';
          if (!current()) throw new Fault('cancelled', 409);
          if (usage) {
            db.prepare('INSERT OR REPLACE INTO dream_usage VALUES(?,?,?,?,?,?,?)')
              .run(t.scope, this.clock(), job.model ?? null, job.effort ?? null, usage.fresh, usage.reads, usage.output);
          }
          let status: Summary['status'] = 'empty';
          for (const [i, r] of sources.entries()) {
            const id = key(t.scope, r);
            const item = items.get(i);
            const text = item?.text;
            const save = text && this.current(t, r) && !this.duplicate(t.scope, text);
            // Project decisions must keep the full wording. Never publish
            // private chat snippets to the project or queue uncertain guesses.
            const accept = !!save && mode === 'auto' &&
              (!t.scope.startsWith('project:') || (text === r.text && !/[\r\n]/.test(r.text)));
            const pending = save && mode !== 'auto' ? text : '';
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
              this.adopt(t, id, text!, 'scope', !t.taskId && item?.core);
              status = 'accepted';
            } else if (pending) status = 'review';
          }
          this.status(t, status);
        }),
      )
      .catch((error: unknown) =>
        this.l.store.transaction(() => {
          const reason = stop.signal.aborted ? 'cancelled'
            : error instanceof Fault && reasons.has(error.code) ? error.code : 'internal_error';
          const status = ['cancelled', 'stale_memory', 'memory_unavailable'].includes(reason)
            ? 'interrupted' : reason === 'dream_quota' ? 'quota' : 'failed';
          this.status(t, status, {
            stage, reason, automatic, candidates: sources.length,
            elapsedMs: Math.max(0, this.clock() - started),
            provider: this.engine.selector.provider === 'codex' ? 'codex' : 'other',
            organizerRevision: settings.revision,
            usage: usage && { fresh: usage.fresh, reads: usage.reads, output: usage.output },
          });
        }),
      )
      .finally(() => {
        this.pending = undefined;
        this.engine.release();
      });
    this.pending = { scope: t.schedule ?? t.scope, stop, result };
  }

  sweep() {
    const now = this.clock();
    if (this.busy || now < this.nextCheck) return;
    this.nextCheck = now + 60_000;
    // Include pre-upgrade members as well as newly registered Bots. Do not
    // infer opt-out from a manual run, or reset an explicit scheduling choice.
    const crossEngine = Number(this.settings().crossEngine);
    this.l.db.prepare(`
      INSERT OR IGNORE INTO dream_scopes(scope,sid,mode,due)
      SELECT s.scope,s.session,coalesce((SELECT mode FROM dream_defaults WHERE scope=s.parent),
        (SELECT mode FROM dream_defaults WHERE scope='global'),'auto'),
        coalesce((SELECT at FROM events WHERE session_id=s.session ORDER BY seq LIMIT 1),?)+?
      FROM (
        SELECT json_extract(data,'$.role')||':'||id scope,session,members.scope parent FROM members
          WHERE json_extract(data,'$.quick') IS NOT 1 AND json_extract(data,'$.departure') IS NULL
          AND json_extract(data,'$.archived') IS NOT 1
          AND (json_extract(data,'$.role')='bot' OR EXISTS
            (SELECT 1 FROM tasks t WHERE t.executor=members.id AND t.open=1))
        UNION ALL
        SELECT 'project:'||p.id,m.session,m.scope FROM projects p JOIN members m ON m.id=json_extract(p.data,'$.coordinatorId')
      ) s WHERE NOT EXISTS (SELECT 1 FROM dream_scopes d WHERE d.scope=s.scope)
      AND s.session NOT IN (SELECT session FROM removed_project_members)
    `).run(now, day);
    const next = this.l.db
      .prepare(`SELECT d.scope,d.sid,d.mode FROM dream_scopes d JOIN members m ON m.session=d.sid
        WHERE d.mode<>'off' AND d.due<=? AND d.sid NOT IN (SELECT session FROM removed_project_members)
          AND json_extract(m.data,'$.departure') IS NULL AND json_extract(m.data,'$.archived') IS NOT 1
          AND (? OR json_extract(m.data,'$.provider') IS NULL)
          AND (json_extract(m.data,'$.role')='bot' OR EXISTS (
            SELECT 1 FROM tasks t WHERE t.executor=m.id AND t.open=1
              AND json_extract(t.data,'$.status') IN ('queued','running','waiting')
              AND json_extract(t.data,'$.routine') IS NULL))
        ORDER BY d.due,d.rowid LIMIT 1`)
      .get(now,crossEngine) as (Target & { mode: Mode }) | undefined;
    if (!next || !this.engine.available(true)) return;
    this.l.store.transaction(() => {
      try {
        const actor = this.l.actor(next.sid);
        const state = this.l.state(next.sid);
        if (!actor || state?.paused || state?.archived || state?.review || state?.recovery || state?.background) {
          this.l.db.prepare('UPDATE dream_scopes SET due=? WHERE scope=?').run(now + 600_000, next.scope);
          return;
        }
        const target = actor.role === 'worker' ? workerMemory(this.l, actor) : next;
        if (!target) throw new Fault('memory_unavailable',403);
        this.start(target, next.mode);
      } catch (error) {
        if (!(error instanceof Fault) || error.code !== 'memory_unavailable') throw error;
        this.status(next, 'interrupted');
      }
    });
  }
}
