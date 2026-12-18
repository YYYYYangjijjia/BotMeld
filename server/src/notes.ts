import { randomBytes } from 'node:crypto';
import { digest, Fault, inputText, safeId, type Dict } from './common.ts';
import { fields, localId, positive } from './work/model.ts';
import type { WorkService } from './work/service.ts';
import type { State } from './store.ts';
import { Dreams } from './dreams.ts';
import { memoryTools, visibility, type Note } from './recall.ts';

// Device notes remain private by default. Engines get only the filtered,
// versioned view in recall.ts, never the device editor or the proposal queue.
export class Notes {
  private readonly work: WorkService;
  private get ledger() {
    return this.work.ledger;
  }
  readonly dreams: Dreams;
  constructor(work: WorkService, clock: () => number, engine: ConstructorParameters<typeof Dreams>[2]) {
    this.work = work;
    const { ledger } = work;
    ledger.store.transaction(() => {
      ledger.db.exec(`CREATE TABLE IF NOT EXISTS notes(
        scope TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, updatedAt INTEGER NOT NULL,
        version INTEGER NOT NULL,PRIMARY KEY(scope,id)
      ) STRICT`);
      if (!ledger.db.prepare("SELECT 1 FROM pragma_table_info('notes') WHERE name='visibility'").get())
        ledger.db.exec(`ALTER TABLE notes ADD COLUMN visibility TEXT NOT NULL DEFAULT 'human';
          ALTER TABLE notes ADD COLUMN origin TEXT;`);
    });
    this.dreams = new Dreams(ledger, clock, engine);
  }

  tools(state: State) {
    return memoryTools(this.work, state, (origin) => !!this.dreams.source(origin)?.valid);
  }
  private target(input: Dict) {
    if ((input.botId === undefined) === (input.projectId === undefined))
      throw new Fault('invalid_scope', 400);
    if (input.projectId !== undefined) {
      const p = this.ledger.project(safeId(input.projectId));
      return { scope: 'project:' + p.id, sid: this.ledger.bot(p.coordinatorId).sessionId };
    }
    const b = this.ledger.bot(safeId(input.botId));
    return { scope: 'bot:' + b.id, sid: b.sessionId };
  }
  list(input: unknown) {
    fields(input, ['projectId', 'botId', 'details', 'sharedProject']);
    const target = this.target(input);
    let { scope } = target;
    let epoch: number | undefined;
    if (input.sharedProject !== undefined) {
      const id = safeId(input.sharedProject);
      const bot = this.ledger.bot(safeId(input.botId));
      const g = this.ledger.grant(bot.id, id);
      if (bot.scope.kind !== 'private' || bot.archived || g.mode === 'none')
        throw new Fault('memory_unavailable', 403);
      scope = 'project:' + id;
      epoch = g.epoch;
    }
    const rows = this.ledger.db
      .prepare(
        `SELECT id,text,updatedAt,version,visibility,origin FROM notes WHERE scope=? AND (? OR visibility='grant') ORDER BY updatedAt DESC,rowid DESC`,
      )
      .all(scope, Number(epoch === undefined)) as Note[];
    const items = rows
      .map(({ origin, ...n }) => ({ ...n, source: origin ? this.dreams.source(origin) : undefined }))
      .filter((n) => epoch === undefined || n.source?.valid !== false);
    return {
      items,
      epoch,
      dream: epoch === undefined && input.details === '1' ? this.dreams.list(target) : undefined,
    };
  }
  save(input: unknown) {
    fields(input, [
      'id',
      'projectId',
      'botId',
      'action',
      'text',
      'memoryId',
      'version',
      'remove',
      'visibility',
      'candidateId',
      'mode',
      'revision',
    ]);
    const target = this.target(input);
    const { scope, sid } = target;
    const cmd = input.id === undefined && input.action === undefined ? undefined : safeId(input.id);
    const creating = input.memoryId === undefined;
    const id = creating
      ? localId('note', scope, cmd ?? randomBytes(16).toString('hex'))
      : safeId(input.memoryId);
    const { store, db } = this.ledger;
    return store.transaction(() => {
      if (cmd && /^(dispatch|tool|halt|retire|notice|rule)_/.test(cmd))
        throw new Fault('reserved_command_id', 400);
      const reply = { ok: true, memoryId: input.action === undefined ? id : undefined };
      if (cmd && store.reserve(cmd, sid, digest(['memory', input]))) return reply;
      const { at } = store.append(sid, { type: 'session.memory', scope, memoryId: reply.memoryId }, 'user');
      if (input.action !== undefined) this.dreams.edit(target, input);
      else {
        fields(input, ['id', 'projectId', 'botId', 'text', 'memoryId', 'version', 'remove', 'visibility']);
        if (input.remove !== undefined && typeof input.remove !== 'boolean')
          throw new Fault('invalid_request', 400);
        if (creating && (input.remove || input.version !== undefined))
          throw new Fault('invalid_request', 400);
        const text = input.remove ? '' : inputText(input.text, 6000).trim();
        const access = input.visibility === undefined ? null : visibility(input.visibility, scope);
        if (creating)
          db.prepare('INSERT INTO notes(scope,id,text,updatedAt,version,visibility) VALUES(?,?,?,?,1,?)').run(
            scope,
            id,
            text,
            at,
            access ?? 'human',
          );
        else {
          const v = positive(input.version);
          const origin = db.prepare('SELECT origin FROM notes WHERE scope=? AND id=?').get(scope, id)?.origin;
          if (origin && !input.remove && !this.dreams.source(String(origin))?.valid)
            throw new Fault('stale_memory', 409);
          const result = input.remove
            ? db.prepare('DELETE FROM notes WHERE scope=? AND id=? AND version=?').run(scope, id, v)
            : db
                .prepare(
                  `UPDATE notes SET text=?,updatedAt=?,version=version+1,visibility=coalesce(?,visibility)
                WHERE scope=? AND id=? AND version=?`,
                )
                .run(text, at, access, scope, id, v);
          if (!result.changes) throw new Fault('stale_memory', 409);
        }
      }
      if (cmd) store.finish(cmd, { value: { sessionId: sid, id: cmd } });
      return reply;
    });
  }
}
