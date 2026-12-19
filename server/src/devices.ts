import { randomBytes, timingSafeEqual } from 'node:crypto';
import { digest, Fault, safeId, record } from './common.ts';
import type { Store } from './store.ts';
import { fields, label, oneOf } from './work/model.ts';

const platforms = ['windows', 'android', 'ios'] as const;
export type Peer = { id: string; manage: boolean };
export const administrator: Peer = { id: 'server', manage: true };
const random = (n: number) => randomBytes(n).toString('base64url');
export type Device = Peer & {
  name: string;
  platform: (typeof platforms)[number];
  createdAt: number;
  revokedAt?: number;
  cursor: number;
};
export type NotificationSettings = {
  enabled: boolean;
  defaultEnabled: boolean;
  bots: Record<string, boolean>;
};
export function allowsNotification(settings: NotificationSettings | null, botId?: string) {
  return (
    !settings ||
    (settings.enabled &&
      (botId && Object.hasOwn(settings.bots, botId)
        ? settings.bots[botId] === true
        : settings.defaultEnabled))
  );
}
function deviceName(value: unknown) {
  const name = label(value);
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) throw new Fault('invalid_text', 400);
  return name;
}
type Row = Record<string, unknown>;
const publicDevice = (r: Row): Device => ({
  id: String(r.id),
  name: String(r.name),
  platform: r.platform as Device['platform'],
  manage: !!r.manage,
  createdAt: Number(r.created),
  revokedAt: r.revoked === null ? undefined : Number(r.revoked),
  cursor: Number(r.cursor),
});

// One human, independent device credentials. The bootstrap credential is
// accepted by the loopback transport only and never passed to an engine.
export class Devices {
  readonly store: Store;
  readonly identity: { instanceId: string; protocol: number };
  readonly clock: () => number;
  private readonly streams = new Map<string, number>();
  private readonly observers = new Set<(deviceId: string) => void>();
  constructor(store: Store, clock: () => number) {
    this.store = store;
    this.clock = clock;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS devices(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,platform TEXT NOT NULL,manage INTEGER NOT NULL,
        credential TEXT UNIQUE,created INTEGER NOT NULL,revoked INTEGER,cursor INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS device_status(
        device TEXT PRIMARY KEY,last INTEGER,notifications TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS invitations(
        id TEXT PRIMARY KEY,verifier TEXT NOT NULL,issuer TEXT NOT NULL,manage INTEGER NOT NULL,
        expires INTEGER NOT NULL,remaining INTEGER NOT NULL
      ) STRICT;
    `);
    store.db.prepare("INSERT OR IGNORE INTO meta VALUES('instance',?)").run(random(16));
    this.identity = {
      instanceId: String(store.db.prepare("SELECT value FROM meta WHERE key='instance'").get()!.value),
      protocol: 1,
    };
  }
  get db() {
    return this.store.db;
  }
  authenticate(header: string): Peer {
    if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) throw new Fault('unauthorized', 401);
    const row = this.db
      .prepare('SELECT id,manage FROM devices WHERE credential=? AND revoked IS NULL')
      .get(digest(header.slice(7)));
    if (!row) throw new Fault('unauthorized', 401);
    this.touch(String(row.id));
    return { id: String(row.id), manage: !!row.manage };
  }
  // Presence is a live transport property. A stale registration must not
  // survive a process restart or the last socket closing.
  touch(id: string) {
    if (id === administrator.id) return;
    const now = this.clock();
    const last = this.db.prepare('SELECT last FROM device_status WHERE device=?').get(id)?.last;
    if (typeof last === 'number' && now - last < 20_000) return;
    this.db
      .prepare(
        'INSERT INTO device_status(device,last) VALUES(?,?) ON CONFLICT(device) DO UPDATE SET last=excluded.last',
      )
      .run(id, now);
  }
  connect(id: string) {
    if (id === administrator.id) return () => {};
    this.streams.set(id, (this.streams.get(id) ?? 0) + 1);
    return () => {
      const n = this.streams.get(id)! - 1;
      if (n === 0) this.streams.delete(id);
      else this.streams.set(id, n);
    };
  }
  online(id: string) {
    return this.streams.has(id);
  }
  lastActive(device: Device) {
    return Number(
      this.db.prepare('SELECT last FROM device_status WHERE device=?').get(device.id)?.last ??
        device.createdAt,
    );
  }
  notifications(id: string): NotificationSettings | null {
    const settings = this.db
      .prepare('SELECT notifications FROM device_status WHERE device=?')
      .get(id)?.notifications;
    return typeof settings === 'string' ? JSON.parse(settings) : null;
  }
  device(id: string) {
    const row = this.db.prepare('SELECT * FROM devices WHERE id=? AND revoked IS NULL').get(safeId(id));
    if (!row) throw new Fault('device_not_found', 404);
    return publicDevice(row);
  }
  active(id: string) {
    return (
      id === administrator.id ||
      !!this.db.prepare('SELECT 1 FROM devices WHERE id=? AND revoked IS NULL').get(id)
    );
  }
  list() {
    return this.db
      .prepare('SELECT * FROM devices WHERE revoked IS NULL ORDER BY created')
      .all()
      .map(publicDevice);
  }
  private invite(peer: Peer, manage: boolean) {
    if (!peer.manage) throw new Fault('device_admin_required', 403);
    const now = this.clock();
    this.db.prepare('DELETE FROM invitations WHERE expires<=? OR remaining<=0').run(now);
    if (Number(this.db.prepare('SELECT count(*) n FROM invitations').get()!.n) >= 12)
      throw new Fault('too_many_invitations', 429);
    const inviteId = random(12),
      code = random(12),
      expiresAt = now + 180_000;
    this.db
      .prepare('INSERT INTO invitations VALUES(?,?,?,?,?,5)')
      .run(inviteId, digest([inviteId, code]), peer.id, Number(manage), expiresAt);
    return { ...this.identity, inviteId, code, expiresAt, manage };
  }
  pair(input: unknown) {
    fields(input, ['instanceId', 'protocol', 'inviteId', 'code', 'name', 'platform']);
    const { instanceId, protocol } = this.identity;
    if (instanceId !== input.instanceId || protocol !== input.protocol)
      throw new Fault('different_server', 409);
    const inviteId = safeId(input.inviteId);
    const name = deviceName(input.name);
    const platform = oneOf(input.platform, platforms);
    const code = safeId(input.code);
    const now = this.clock();
    const result = this.store.transaction(() => {
      const row = this.db
        .prepare('SELECT * FROM invitations WHERE id=? AND expires>? AND remaining>0')
        .get(inviteId, now);
      if (!row || !this.active(String(row.issuer))) return;
      // A failed attempt must commit its decrement even though HTTP rejects it.
      if (!timingSafeEqual(Buffer.from(String(row.verifier)), Buffer.from(digest([inviteId, code])))) {
        this.db.prepare('UPDATE invitations SET remaining=remaining-1 WHERE id=?').run(inviteId);
        return;
      }
      this.db.prepare('DELETE FROM invitations WHERE id=?').run(inviteId);
      const token = random(32),
        id = 'device_' + random(15);
      this.db
        .prepare('INSERT INTO devices(id,name,platform,manage,credential,created) VALUES(?,?,?,?,?,?)')
        .run(id, name, platform, Number(row.manage), digest(token), now);
      this.store.append('server', { type: 'device.paired', deviceId: id, platform }, 'user');
      return { instanceId, protocol, token, device: this.device(id) };
    });
    if (!result) throw new Fault('invalid_invitation', 403);
    return result;
  }
  onRevoke(listener: (id: string) => void) {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }
  command(peer: Peer, input: unknown) {
    if (!record(input)) throw new Fault('invalid_device_command', 400);
    if (!this.active(peer.id)) throw new Fault('device_revoked', 403);
    switch (input.kind) {
      case 'rename': {
        fields(input, ['kind', 'deviceId', 'name']);
        const id = safeId(input.deviceId);
        if (id !== peer.id && !peer.manage) throw new Fault('device_admin_required', 403);
        const name = deviceName(input.name);
        return this.store.transaction(() => {
          if (this.device(id).name !== name) {
            this.db.prepare('UPDATE devices SET name=? WHERE id=?').run(name, id);
            this.store.append('server', { type: 'device.settings', deviceId: id, kind: 'rename' }, 'user');
          }
          return this.device(id);
        });
      }
      case 'notifications': {
        fields(input, ['kind', 'enabled', 'defaultEnabled', 'bots']);
        if (peer.id === administrator.id) throw new Fault('paired_device_required', 403);
        const { enabled, defaultEnabled, bots } = input;
        if (
          typeof enabled !== 'boolean' ||
          typeof defaultEnabled !== 'boolean' ||
          !record(bots) ||
          Object.keys(bots).length > 1000
        )
          throw new Fault('invalid_permission', 400);
        const lookup = this.db.prepare(
          "SELECT 1 FROM members WHERE id=? AND json_extract(data,'$.role')='bot'",
        );
        for (const [id, value] of Object.entries(bots)) {
          if (typeof value !== 'boolean' || !lookup.get(safeId(id)))
            throw new Fault('invalid_permission', 400);
        }
        const settings = { enabled, defaultEnabled, bots };
        return this.store.transaction(() => {
          const data = JSON.stringify(settings);
          if (data !== JSON.stringify(this.notifications(peer.id))) {
            this.db
              .prepare(
                'INSERT INTO device_status(device,notifications) VALUES(?,?) ON CONFLICT(device) DO UPDATE SET notifications=excluded.notifications',
              )
              .run(peer.id, data);
            this.store.append(
              'server',
              { type: 'device.settings', deviceId: peer.id, kind: 'notifications' },
              'user',
            );
          }
          return settings;
        });
      }
      case 'invite':
        fields(input, ['kind', 'manage']);
        if (input.manage !== undefined && typeof input.manage !== 'boolean')
          throw new Fault('invalid_permission', 400);
        return this.invite(peer, input.manage === true);
      case 'revoke': {
        fields(input, ['kind', 'deviceId']);
        const id = safeId(input.deviceId);
        if (!peer.manage && peer.id !== id) throw new Fault('device_admin_required', 403);
        const row = this.db.prepare('SELECT revoked FROM devices WHERE id=?').get(id);
        if (!row) throw new Fault('device_not_found', 404);
        if (row.revoked === null) {
          this.store.transaction(() => {
            this.db.prepare('UPDATE devices SET revoked=?,credential=NULL WHERE id=?').run(this.clock(), id);
            this.db.prepare('DELETE FROM invitations WHERE issuer=?').run(id);
            this.db.prepare('DELETE FROM device_status WHERE device=?').run(id);
            this.store.append('server', { type: 'device.revoked', deviceId: id }, 'user');
          });
          for (const listener of this.observers) listener(id);
        }
        return { deviceId: id, revoked: true };
      }
      case 'ack': {
        fields(input, ['kind', 'cursor']);
        const cursor = input.cursor;
        if (
          typeof cursor !== 'number' ||
          !Number.isSafeInteger(cursor) ||
          cursor < 0 ||
          cursor > this.store.latest()
        )
          throw new Fault('invalid_cursor', 409);
        if (peer.id === administrator.id) throw new Fault('paired_device_required', 403);
        this.db.prepare('UPDATE devices SET cursor=max(?,cursor) WHERE id=?').run(cursor, peer.id);
        return { cursor: this.device(peer.id).cursor };
      }
      default:
        throw new Fault('invalid_device_command', 400);
    }
  }
}
