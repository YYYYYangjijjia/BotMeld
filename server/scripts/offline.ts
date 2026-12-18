// Loopback reference driver for the client protocol, not a platform client.
// Its private SQLite file holds drafts and replayed events, never credentials.
import type { DatabaseSync } from 'node:sqlite';
import { Fault, inputText, safeId } from '../src/common.ts';
import { fields } from '../src/work/model.ts';
import type { Client } from './client.ts';
import { parseCommand } from '../src/commands.ts';

type Identity = { instanceId: string; protocol: number; deviceId: string };
type Draft = { id: string; sessionId: string; text: string } & (
  | { kind: 'message' }
  | { kind: 'reply'; requestId: string; revision: string }
);
export class Offline {
  private readonly db: DatabaseSync;
  private readonly owner: Identity;
  private syncing = false;
  constructor(db: DatabaseSync, owner: Identity) {
    this.db = db;
    this.owner = {
      instanceId: safeId(owner.instanceId),
      protocol: owner.protocol,
      deviceId: safeId(owner.deviceId),
    };
    db.exec(`CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,body TEXT NOT NULL,state TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY,data TEXT NOT NULL) STRICT;`);
    const data = JSON.stringify(this.owner);
    db.prepare('INSERT OR IGNORE INTO owner VALUES(1,?)').run(data);
    if (db.prepare('SELECT data FROM owner').get()?.data !== data) throw new Fault('different_device', 409);
  }
  save(input: Draft) {
    const d = validate(input);
    const r = this.db
      .prepare(
        `INSERT INTO drafts VALUES(?,?,'draft') ON CONFLICT(id)
      DO UPDATE SET body=excluded.body WHERE state='draft'`,
      )
      .run(d.id, JSON.stringify(d));
    if (!r.changes) throw new Fault('already_queued', 409);
  }
  send(id: string) {
    const r = this.db
      .prepare("UPDATE drafts SET state='queued' WHERE id=? AND state='draft'")
      .run(safeId(id));
    if (!r.changes) throw new Fault('draft_not_found', 404);
  }
  list() {
    return this.db
      .prepare('SELECT * FROM drafts ORDER BY rowid')
      .all()
      .map((r) => ({ draft: JSON.parse(String(r.body)) as Draft, state: String(r.state) }));
  }
  cursor() {
    return Number(this.db.prepare('SELECT coalesce(max(seq),0) n FROM history').get()!.n);
  }
  private async check(client: Client) {
    const identity = await client.identity();
    const same = (a: typeof identity) =>
      a.instanceId === this.owner.instanceId && a.protocol === this.owner.protocol;
    if (!same(identity)) throw new Fault('different_server', 409);
    const current = await client.device();
    if (!same(current) || current.self.id !== this.owner.deviceId) throw new Fault('different_device', 409);
  }
  private async replay(client: Client) {
    let after = this.cursor();
    const insert = this.db.prepare('INSERT INTO history VALUES(?,?)');
    let through;
    do {
      const page = await client.page(after);
      through ??= page.latest;
      this.db.exec('BEGIN');
      try {
        for (const e of page.entries) {
          if (e.seq !== ++after) throw new Fault('replay_gap');
          insert.run(e.seq, JSON.stringify(e));
        }
        if (page.cursor !== after || (!page.entries.length && after < through)) throw new Fault('replay_gap');
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    } while (after < through);
    await client.ack(after);
  }
  async sync(client: Client) {
    if (this.syncing) throw new Fault('sync_in_progress', 409);
    this.syncing = true;
    try {
      await this.check(client);
      await this.replay(client);
      for (const { draft, state } of this.list()) {
        if (state !== 'queued') continue;
        // Reuse the exact command on retry, including the original request
        // revision. The server must check the receipt BEFORE live validity.
        try {
          const receipt = await client.post(validate(draft));
          if (!receipt.received || receipt.id !== draft.id || receipt.sessionId !== draft.sessionId)
            throw new Fault('receipt_uncertain');
          this.db.prepare('DELETE FROM drafts WHERE id=?').run(draft.id);
        } catch (e) {
          if (
            !(e instanceof Fault) ||
            ![
              'request_expired',
              'stale_request',
              'decision_recorded',
              'explicit_approval_required',
              'receipt_uncertain',
              'command_id_conflict',
            ].includes(e.code)
          )
            throw e;
          this.db.prepare("UPDATE drafts SET state='review' WHERE id=?").run(draft.id);
        }
      }
      await this.replay(client);
    } finally {
      this.syncing = false;
    }
  }
}
function validate(d: Draft) {
  if (d.kind === 'message') {
    fields(d, ['id', 'sessionId', 'text', 'kind']);
    return parseCommand(d);
  }
  fields(d, ['id', 'sessionId', 'text', 'kind', 'requestId', 'revision']);
  if (d.kind !== 'reply') throw new Fault('unsafe_draft', 400);
  return {
    id: safeId(d.id),
    sessionId: safeId(d.sessionId),
    text: inputText(d.text, 8192),
    kind: 'reply',
    requestId: safeId(d.requestId),
    revision: safeId(d.revision),
  };
}
