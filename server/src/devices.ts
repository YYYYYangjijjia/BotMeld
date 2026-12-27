import { randomBytes, timingSafeEqual } from 'node:crypto';
import { digest, Fault, safeId, record } from './common.ts';
import type { Store } from './store.ts';
import { fields, label, oneOf } from './work/model.ts';

const platforms = ['windows', 'android', 'ios'] as const;
const levels = ['standard', 'manager', 'owner'] as const;
export type DeviceLevel = (typeof levels)[number];
export type Peer = { id: string; manage: boolean; owner?: boolean; permissionRevision?: number };
export const administrator: Peer = { id: 'server', manage: true, owner: true };
const levelOf = (peer: Peer): DeviceLevel => (peer.owner ? 'owner' : peer.manage ? 'manager' : 'standard');
// Ordinary and management invitations keep their v1 values. A Windows-only
// grant must be explicitly issued by an owner, never requested by the joiner.
const windowsGrant = 2;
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
  owner: !!r.owner,
  permissionRevision: Number(r.permission_revision),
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
  private readonly permissions = new Set<(device: Device) => void>();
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
    // Never infer new privileges from an existing device's self-reported platform.
    store.transaction(() => {
      const columns = store.db
        .prepare('PRAGMA table_info(devices)')
        .all()
        .map((c) => c.name);
      if (!columns.includes('owner'))
        store.db.exec(
          "ALTER TABLE devices ADD COLUMN owner INTEGER NOT NULL DEFAULT 0 CHECK (owner = 0 OR (owner = 1 AND manage = 1 AND platform = 'windows'))",
        );
      if (!columns.includes('permission_revision'))
        store.db.exec('ALTER TABLE devices ADD COLUMN permission_revision INTEGER NOT NULL DEFAULT 0');
    });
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
      .prepare(
        'SELECT id,manage,owner,permission_revision FROM devices WHERE credential=? AND revoked IS NULL',
      )
      .get(digest(header.slice(7)));
    if (!row) throw new Fault('unauthorized', 401);
    this.touch(String(row.id));
    return {
      id: String(row.id),
      manage: !!row.manage,
      owner: !!row.owner,
      permissionRevision: Number(row.permission_revision),
    };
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
  current(peer: Peer) {
    if (peer.id === administrator.id) return true;
    const row = this.db
      .prepare('SELECT manage,owner,permission_revision FROM devices WHERE id=? AND revoked IS NULL')
      .get(peer.id);
    return (
      !!row &&
      !!row.manage === peer.manage &&
      !!row.owner === !!peer.owner &&
      Number(row.permission_revision) === (peer.permissionRevision ?? 0)
    );
  }
  private invite(peer: Peer, manage: boolean, windowsOnly: boolean) {
    if (!peer.manage) throw new Fault('device_admin_required', 403);
    if (windowsOnly && (!peer.owner || !manage)) throw new Fault('device_owner_required', 403);
    const now = this.clock();
    this.db.prepare('DELETE FROM invitations WHERE expires<=? OR remaining<=0').run(now);
    if (Number(this.db.prepare('SELECT count(*) n FROM invitations').get()!.n) >= 12)
      throw new Fault('too_many_invitations', 429);
    const inviteId = random(12),
      code = random(12),
      expiresAt = now + 180_000;
    this.db
      .prepare('INSERT INTO invitations VALUES(?,?,?,?,?,5)')
      .run(
        inviteId,
        digest([inviteId, code]),
        peer.id,
        windowsOnly ? windowsGrant : Number(manage),
        expiresAt,
      );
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
      const grant = Number(row.manage);
      if (grant === windowsGrant && platform !== 'windows') throw new Fault('windows_invite_only', 400);
      // A management invitation from the private Server console/SSH is
      // already a bootstrap grant. A regular manager cannot mint an owner.
      const owner =
        platform === 'windows' &&
        (grant === windowsGrant || (row.issuer === administrator.id && grant === 1));
      this.db.prepare('DELETE FROM invitations WHERE id=?').run(inviteId);
      const token = random(32),
        id = 'device_' + random(15);
      this.db
        .prepare(
          'INSERT INTO devices(id,name,platform,manage,credential,created,owner) VALUES(?,?,?,?,?,?,?)',
        )
        .run(id, name, platform, Number(grant !== 0), digest(token), now, Number(owner));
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
  onPermission(listener: (device: Device) => void) {
    this.permissions.add(listener);
    return () => this.permissions.delete(listener);
  }
  private changePermission(peer: Peer, input: Record<string, unknown>) {
    fields(input, ['kind', 'deviceId', 'level', 'revision']);
    if (!peer.owner) throw new Fault('device_owner_required', 403);
    const id = safeId(input.deviceId);
    if (id === peer.id) throw new Fault('device_self_permission', 403);
    const level = oneOf(input.level, levels);
    const before = this.device(id);
    if (level === 'owner' && before.platform !== 'windows') throw new Fault('invalid_permission', 400);
    if (before.permissionRevision !== input.revision) throw new Fault('stale_device_permission', 409);
    if (levelOf(before) === level) return before;
    const device = this.store.transaction(() => this.applyLevel(peer, before, level));
    for (const listener of this.permissions) listener(device);
    return device;
  }
  private applyLevel(peer: Peer, before: Device, level: DeviceLevel) {
    const id = before.id;
    this.db
      .prepare('UPDATE devices SET manage=?,owner=?,permission_revision=permission_revision+1 WHERE id=?')
      .run(Number(level !== 'standard'), Number(level === 'owner'), id);
    this.db.prepare('DELETE FROM invitations WHERE issuer=?').run(id);
    const next = this.device(id);
    this.store.append(
      'server',
      {
        type: 'device.permission',
        deviceId: id,
        actor: peer.id,
        previous: levelOf(before),
        level,
        revision: next.permissionRevision,
      },
      'user',
    );
    return next;
  }
  private transferOwner(peer: Peer, input: Record<string, unknown>) {
    fields(input, ['kind', 'deviceId', 'revision', 'ownerRevision']);
    if (!peer.owner || peer.id === administrator.id) throw new Fault('device_owner_required', 403);
    const id = safeId(input.deviceId);
    if (id === peer.id) throw new Fault('device_self_permission', 403);
    const [target, source] = this.store.transaction(() => {
      const from = this.device(peer.id), to = this.device(id);
      if (from.permissionRevision !== input.ownerRevision || to.permissionRevision !== input.revision)
        throw new Fault('stale_device_permission', 409);
      if (to.platform !== 'windows' || to.owner) throw new Fault('invalid_permission', 400);
      return [this.applyLevel(peer, to, 'owner'), this.applyLevel(peer, from, 'manager')];
    });
    // Neither connection may observe a partially applied handover.
    for (const device of [target, source]) for (const listener of this.permissions) listener(device);
    return target;
  }
  command(peer: Peer, input: unknown) {
    if (!record(input)) throw new Fault('invalid_device_command', 400);
    if (!this.active(peer.id)) throw new Fault('device_revoked', 403);
    if (!this.current(peer)) throw new Fault('stale_device_permission', 409);
    switch (input.kind) {
      case 'transferOwner':
        return this.transferOwner(peer, input);
      case 'permission':
        return this.changePermission(peer, input);
      case 'rename': {
        fields(input, ['kind', 'deviceId', 'name']);
        const id = safeId(input.deviceId);
        if (id !== peer.id && !peer.manage) throw new Fault('device_admin_required', 403);
        if (this.device(id).owner && !peer.owner) throw new Fault('device_owner_required', 403);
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
        fields(input, ['kind', 'manage', 'windowsOnly']);
        if (input.manage !== undefined && typeof input.manage !== 'boolean')
          throw new Fault('invalid_permission', 400);
        if (input.windowsOnly !== undefined && typeof input.windowsOnly !== 'boolean')
          throw new Fault('invalid_permission', 400);
        return this.invite(peer, input.manage === true, input.windowsOnly === true);
      case 'revoke': {
        fields(input, ['kind', 'deviceId']);
        const id = safeId(input.deviceId);
        if (!peer.manage && peer.id !== id) throw new Fault('device_admin_required', 403);
        const row = this.db.prepare('SELECT revoked,owner FROM devices WHERE id=?').get(id);
        if (!row) throw new Fault('device_not_found', 404);
        if (row.owner && !peer.owner) throw new Fault('device_owner_required', 403);
        if (row.owner && id === peer.id) throw new Fault('device_self_permission', 403);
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
