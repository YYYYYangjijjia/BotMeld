import { randomBytes } from 'node:crypto';
import { digest, Fault, inputText, safeId, type Dict } from './common.ts';
import { fields, localId, positive } from './work/model.ts';
import type { Ledger } from './work/ledger.ts';

// Human-curated notes. A device owns access to its workspace. Agent tools
// deliberately do not inherit this read surface or automatic prompt injection.
export class Notes {
  private readonly ledger: Ledger;
  constructor(ledger: Ledger) {
    this.ledger = ledger;
    ledger.db.exec(`CREATE TABLE IF NOT EXISTS notes(
      scope TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, updatedAt INTEGER NOT NULL,
      version INTEGER NOT NULL,PRIMARY KEY(scope,id)
    ) STRICT`);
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
    fields(input, ['projectId', 'botId']);
    const { scope } = this.target(input);
    const items = this.ledger.db
      .prepare('SELECT id,text,updatedAt,version FROM notes WHERE scope=? ORDER BY updatedAt DESC,rowid DESC')
      .all(scope) as { id: string; text: string; updatedAt: number; version: number }[];
    return { items };
  }
  save(input: unknown) {
    fields(input, ['id', 'projectId', 'botId', 'text', 'memoryId', 'version', 'remove']);
    const { scope, sid } = this.target(input);
    if (input.remove !== undefined && typeof input.remove !== 'boolean')
      throw new Fault('invalid_request', 400);
    const creating = input.memoryId === undefined;
    if (creating && (input.remove || input.version !== undefined)) throw new Fault('invalid_request', 400);
    const text = input.remove ? '' : inputText(input.text, 6000).trim();
    const cmd = input.id === undefined ? undefined : safeId(input.id);
    const id = creating
      ? localId('note', scope, cmd ?? randomBytes(16).toString('hex'))
      : safeId(input.memoryId);
    const { store, db } = this.ledger;
    return store.transaction(() => {
      if (cmd && /^(dispatch|tool|halt|retire|notice|rule)_/.test(cmd))
        throw new Fault('reserved_command_id', 400);
      if (cmd && store.reserve(cmd, sid, digest(['memory', input]))) return { ok: true, memoryId: id };
      const { at } = store.append(sid, { type: 'session.memory', scope, memoryId: id }, 'user');
      if (creating) db.prepare('INSERT INTO notes VALUES(?,?,?,?,1)').run(scope, id, text, at);
      else {
        const v = positive(input.version);
        const result = input.remove
          ? db.prepare('DELETE FROM notes WHERE scope=? AND id=? AND version=?').run(scope, id, v)
          : db
              .prepare(
                'UPDATE notes SET text=?,updatedAt=?,version=version+1 WHERE scope=? AND id=? AND version=?',
              )
              .run(text, at, scope, id, v);
        if (!result.changes) throw new Fault('stale_memory', 409);
      }
      if (cmd) store.finish(cmd, { value: { sessionId: sid, id: cmd } });
      return { ok: true, memoryId: id };
    });
  }
}
