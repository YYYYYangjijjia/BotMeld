import { digest, Fault, safeId, type Dict } from './common.ts';
import type { Entry } from './store.ts';
import type { Devices } from './devices.ts';
import type { Ledger } from './work/ledger.ts';
import { fields, label, oneOf, positive, type Member } from './work/model.ts';

const day = 86_400_000;
const kinds = [
  'rename',
  'pin',
  'unpin',
  'hide',
  'show',
  'archive',
  'restore',
  'delete',
  'settings',
  'draft',
] as const;
type Change = Exclude<(typeof kinds)[number], 'settings' | 'draft'>;
type Target = { sessionId: string; version: number };
type Hosts = {
  busy: (sessionId: string) => boolean;
  loaded: (sessionId: string) => boolean;
  release: (sessionId: string) => Promise<boolean>;
  forget: (sessionId: string) => void;
  closing: () => boolean;
};

// Do not invalidate an open menu on each streamed token, device draft flag
// or host release. Newly sent text, completed answers and changes of state
// must invalidate any previously displayed deletion confirmation.
const activity =
  "'input.accepted','input.edited','input.withdrawn','input.steered','input.reply','message.completed','session.partial'";
const changes = activity + ",'session.member','session.awake','session.archived'";
const ok = { ok: true } as const;
export class QuickChats {
  private readonly inFlight = new Map<string, { hash: string; result: Promise<typeof ok> }>();
  private readonly l: Ledger;
  private readonly hosts: Hosts;
  private readonly devices: Devices;
  constructor(ledger: Ledger, devices: Devices, hosts: Hosts) {
    this.l = ledger;
    this.devices = devices;
    this.hosts = hosts;
    ledger.db.exec(`
      CREATE TABLE IF NOT EXISTS quick_drafts(
        session TEXT NOT NULL,device TEXT NOT NULL,PRIMARY KEY(session,device)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS quick_changes ON events(session_id,seq)
        WHERE json_extract(payload,'$.type') IN (${changes});
      CREATE INDEX IF NOT EXISTS quick_members ON members(session)
        WHERE json_extract(data,'$.quick')=1;
      INSERT OR IGNORE INTO meta VALUES('quickArchiveDays','7');
    `);
    devices.onRevoke((id) => ledger.db.prepare('DELETE FROM quick_drafts WHERE device=?').run(id));
  }
  project({ event, sessionId, at }: Entry) {
    if (event.type === 'session.archived' || event.type === 'session.awake') {
      const m = this.l.actor(sessionId);
      if (!m?.quick || m.archived === (event.type === 'session.archived')) return;
      m.archived = event.type === 'session.archived';
      m.archivePending = false;
      if (m.archived) m.pinned = false;
      else {
        m.hidden = false;
        m.restoredAt = at;
      }
      this.l.putMember(m);
      return;
    }
    if (event.type !== 'input.accepted' && event.type !== 'input.edited' && event.type !== 'input.withdrawn')
      return;
    const m = this.l.actor(sessionId);
    if (!m?.quick) return;
    const hidden = m.hidden,
      name = m.name;
    if (event.type === 'input.accepted') m.hidden = false;
    if (m.autoTitle) {
      // Recalculate from the CURRENT first message. Edited/withdrawn
      // content must not survive in an automatically generated title.
      const first = this.l.db
        .prepare(
          `SELECT substr(body,1,120) body FROM messages m WHERE session=?
        AND json_extract(detail,'$.source')='user' AND json_extract(detail,'$.hidden') IS NOT 1
        AND body<>'' AND NOT EXISTS(SELECT 1 FROM messages n WHERE n.session=m.session
        AND n.id=m.id AND n.version>m.version) ORDER BY first_seq LIMIT 1`,
        )
        .get(sessionId);
      m.name = first
        ? Array.from(String(first.body).replace(/\s+/gu, ' ').trim()).slice(0, 30).join('') || '独立对话'
        : '独立对话';
    }
    if (m.name !== name || m.hidden !== hidden) this.l.putMember(m);
  }
  days() {
    return Number(this.l.db.prepare("SELECT value FROM meta WHERE key='quickArchiveDays'").get()!.value);
  }
  private member(sid: string) {
    const m = this.l.actor(sid);
    if (!m?.quick) throw new Fault('quick_not_found', 404);
    return m;
  }
  private version(sid: string) {
    return Number(
      this.l.db
        .prepare(
          `SELECT seq FROM events WHERE session_id=? AND
      json_extract(payload,'$.type') IN (${changes}) ORDER BY seq DESC LIMIT 1`,
        )
        .get(sid)!.seq,
    );
  }
  draftBlocked(sid: string) {
    return !!this.l.db
      .prepare(
        `SELECT 1 FROM quick_drafts WHERE session=?
      UNION ALL SELECT 1 FROM uploads WHERE sessionId=? AND messageId IS NULL
      AND (device='server' OR EXISTS(SELECT 1 FROM devices WHERE id=uploads.device AND revoked IS NULL))
      LIMIT 1`,
      )
      .get(sid, sid);
  }
  info(sid: string, device: string) {
    const m = this.member(sid);
    return {
      quickVersion: this.version(sid),
      hidden: !!m.hidden,
      archivePending: !!m.archivePending,
      draftBlocked: this.draftBlocked(sid),
      deviceDraft: !!this.l.db
        .prepare('SELECT 1 FROM quick_drafts WHERE session=? AND device=?')
        .get(sid, device),
    };
  }
  private busy(sid: string) {
    const s = this.l.state(sid);
    return !!(
      s?.active ||
      s?.queue.length ||
      s?.followups?.length ||
      s?.background ||
      s?.review ||
      this.hosts.busy(sid) ||
      this.draftBlocked(sid) ||
      this.l.db
        .prepare(`SELECT 1 FROM device_actions WHERE closed=0 AND json_extract(data,'$.sessionId')=? LIMIT 1`)
        .get(sid)
    );
  }
  private check({ sessionId, version }: Target) {
    const member = this.member(sessionId);
    if (version !== this.version(sessionId)) throw new Fault('stale_quick', 409);
    return member;
  }

  async command(device: string, input: unknown) {
    fields(input, ['commandId', 'kind', 'targets', 'days', 'sessionId', 'present', 'confirmed', 'name']);
    const id = safeId(input.commandId);
    if (/^(dispatch|tool|halt|retire|notice|rule)_/.test(id)) throw new Fault('reserved_command_id', 400);
    const hash = digest(['quick', device, input]);
    const pending = this.inFlight.get(id);
    if (pending) {
      if (pending.hash !== hash) throw new Fault('command_id_conflict', 409);
      return pending.result;
    }
    const result = this.execute(device, input, id, hash).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, { hash, result });
    return result;
  }

  private async execute(device: string, input: Dict, id: string, hash: string) {
    const store = this.l.store;
    const kind = oneOf(input.kind, kinds);
    const validate = (...keys: string[]) => fields(input, ['commandId', 'kind', ...keys]);
    const requireActive = () => {
      if (this.hosts.closing()) throw new Fault('shutting_down', 503);
      if (!this.devices.active(device)) throw new Fault('device_revoked', 403);
    };
    requireActive();
    // A successful retry can arrive after the member row has gone.
    if (this.l.db.prepare('SELECT 1 FROM commands WHERE id=?').get(id)) {
      store.reserve(id, 'server', hash);
      return ok;
    }
    let targets: Target[] = [];
    if (kind !== 'draft' && kind !== 'settings') {
      validate('targets', ...(kind === 'rename' ? ['name'] : kind === 'delete' ? ['confirmed'] : []));
      if (kind === 'delete' && input.confirmed !== true) throw new Fault('confirmation_required', 409);
      if (
        !Array.isArray(input.targets) ||
        !input.targets.length ||
        input.targets.length > 100 ||
        (kind === 'rename' && input.targets.length !== 1)
      )
        throw new Fault('invalid_quick', 400);
      targets = input.targets.map((target: unknown) => {
        fields(target, ['sessionId', 'version']);
        return { sessionId: safeId(target.sessionId), version: positive(target.version) };
      });
      if (new Set(targets.map((t) => t.sessionId)).size !== targets.length)
        throw new Fault('invalid_quick', 400);
      if (kind === 'archive' || kind === 'delete') {
        for (const target of targets) {
          this.check(target);
          if (kind === 'delete' && this.busy(target.sessionId)) throw new Fault('quick_busy', 409);
        }
        // Process exit is asynchronous. Never hold SQLite open across it.
        for (const { sessionId } of targets) {
          if (this.hosts.loaded(sessionId) && !this.busy(sessionId)) await this.hosts.release(sessionId);
        }
      }
    }
    requireActive();
    const apply: (() => void)[] = [];
    store.fromDevice(device, () =>
      store.transaction(() => {
        if (store.reserve(id, 'server', hash)) return;
        if (kind === 'settings') {
          validate('days');
          const days = input.days;
          if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 0 || days > 3650)
            throw new Fault('invalid_quick', 400);
          this.l.db.prepare("UPDATE meta SET value=? WHERE key='quickArchiveDays'").run(String(days));
          store.append('server', { type: 'session.quickSettings', days }, 'user');
        } else if (kind === 'draft') {
          validate('sessionId', 'present');
          const sid = this.member(safeId(input.sessionId)).sessionId;
          if (typeof input.present !== 'boolean') throw new Fault('invalid_quick', 400);
          const query = input.present
            ? 'INSERT OR IGNORE INTO quick_drafts VALUES(?,?)'
            : 'DELETE FROM quick_drafts WHERE session=? AND device=?';
          if (this.l.db.prepare(query).run(sid, device).changes)
            store.append(sid, { type: 'session.quickDraft' }, 'user');
        } else {
          const members = targets.map((t) => this.check(t));
          for (const m of members) this.change(m, kind, apply, input.name);
        }
        store.finish(id, { value: { sessionId: 'server', id } });
      }),
    );
    // Mutate live slots only after a successful commit of the whole batch.
    for (const commit of apply) commit();
    return ok;
  }

  private change(m: Member, kind: Change, apply: (() => void)[], name?: unknown, automatic = false) {
    const sid = m.sessionId;
    const state = this.l.state(sid);
    m.archived = state?.archived ?? m.archived;
    const wasArchived = m.archived;
    switch (kind) {
      case 'rename':
        m.name = label(name);
        m.autoTitle = false;
        break;
      case 'hide':
      case 'show':
        m.hidden = kind === 'hide';
        break;
      case 'unpin':
        m.pinned = false;
        break;
      case 'pin':
      case 'restore':
        if (kind === 'pin') m.pinned = true;
        m.archivePending = false;
        m.archived = false;
        m.hidden = false;
        m.restoredAt = this.devices.clock();
        break;
      case 'archive':
        m.pinned = false;
        if (!m.archived) {
          m.archivePending = this.busy(sid) || this.hosts.loaded(sid);
          m.archived = !m.archivePending;
        }
        break;
      case 'delete':
        if (this.busy(sid) || this.hosts.loaded(sid)) throw new Fault('quick_busy', 409);
        this.erase(m);
        apply.push(() => this.hosts.forget(sid));
        return;
    }
    this.l.putMember(m);
    if (wasArchived !== m.archived) {
      const source = automatic ? 'server' : 'user';
      const type = m.archived ? 'session.archived' : 'session.awake';
      if (state) {
        this.l.store.record({ ...state, archived: m.archived }, { type }, source);
        apply.push(() => {
          state.archived = m.archived;
        });
      } else this.l.store.append(sid, { type }, source);
    }
  }

  private erase(m: Member) {
    const db = this.l.db;
    const sid = m.sessionId;
    // Command hashes and the retired ID fence stale offline retries. A sent
    // attachment and a summary already delivered elsewhere live independently.
    db.prepare('INSERT INTO deleted_quick VALUES(?)').run(sid);
    db.prepare('DELETE FROM quick_drafts WHERE session=?').run(sid);
    db.prepare(
      'DELETE FROM request_replies WHERE request IN (SELECT id FROM request_records WHERE session=?)',
    ).run(sid);
    db.prepare('DELETE FROM request_records WHERE session=?').run(sid);
    db.prepare('DELETE FROM notices WHERE recipient=?').run(m.id);
    db.prepare('DELETE FROM timers WHERE member=?').run(m.id);
    db.prepare('DELETE FROM routine_rules WHERE member=?').run(m.id);
    db.prepare(
      "DELETE FROM notification_receipts WHERE item IN (SELECT id FROM attention WHERE json_extract(data,'$.sessionId')=?)",
    ).run(sid);
    db.prepare(
      "DELETE FROM notification_claims WHERE item IN (SELECT id FROM attention WHERE json_extract(data,'$.sessionId')=?)",
    ).run(sid);
    db.prepare('DELETE FROM unread_messages WHERE session=?').run(sid);
    db.prepare("DELETE FROM attention WHERE json_extract(data,'$.sessionId')=?").run(sid);
    db.prepare('DELETE FROM messages WHERE session=?').run(sid);
    db.prepare('DELETE FROM members WHERE session=?').run(sid);
    db.prepare('DELETE FROM sessions WHERE id=?').run(sid);
    // WebSocket clients enforce contiguous sequence numbers, including when
    // reconnecting from a cursor in the middle of this conversation.
    db.prepare(
      `UPDATE events SET payload='{"type":"session.redacted"}' WHERE session_id=?
      AND json_extract(payload,'$.type') <> 'session.quickSettings'
      AND json_extract(payload,'$.type') NOT LIKE 'device.%' AND json_extract(payload,'$.type') NOT LIKE 'attachment.%'`,
    ).run(sid);
    this.l.store.append(sid, { type: 'session.deleted' }, 'user');
  }

  async sweep() {
    // A single indexed read per tick skips archived, pinned, recent and
    // never-sent subjects. A manual request remains due even when days=0.
    const days = this.days();
    const cutoff = this.devices.clock() - days * day;
    const candidates = this.l.db
      .prepare(
        `
      SELECT session, (SELECT seq FROM events WHERE session_id=m.session
        AND json_extract(payload,'$.type') IN (${changes}) ORDER BY seq DESC LIMIT 1) version
      FROM members m WHERE json_extract(data,'$.quick')=1
        AND json_extract(data,'$.archived')=0 AND json_extract(data,'$.pinned')=0
        AND (json_extract(data,'$.archivePending')=1 OR
          (? > 0 AND coalesce(json_extract(data,'$.restoredAt'),0)<=? AND
          (SELECT at FROM events WHERE session_id=m.session AND json_extract(payload,'$.type') IN (${changes})
           AND json_extract(payload,'$.type') IN (${activity}) ORDER BY seq DESC LIMIT 1)<=?))
    `,
      )
      .all(days, cutoff, cutoff);
    for (const row of candidates) {
      const sid = String(row.session);
      const current = () => {
        const m = this.l.actor(sid);
        if (
          this.hosts.closing() ||
          !m?.quick ||
          this.l.state(sid)?.archived ||
          this.days() !== days ||
          this.version(sid) !== row.version ||
          this.busy(sid)
        )
          return;
        return m;
      };
      let m = current();
      if (!m) continue;
      if (this.hosts.loaded(sid)) {
        if (!(await this.hosts.release(sid))) continue;
        m = current();
        if (!m || this.hosts.loaded(sid)) continue;
      }
      const apply: (() => void)[] = [];
      this.l.store.transaction(() => this.change(m, 'archive', apply, undefined, true));
      for (const commit of apply) commit();
    }
  }
}
