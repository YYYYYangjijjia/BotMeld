import { Fault, safeId, type Dict } from './common.ts';
import { fields, label, oneOf, positive } from './work/model.ts';
import type { Devices, Peer } from './devices.ts';

export const capabilities = ['alarm.create', 'notification.show'] as const;
export type Capability = (typeof capabilities)[number];
type Offer = {
  capability: Capability;
  version: 1;
  system: 'granted' | 'ask' | 'denied';
  foreground: boolean;
  confirmation: boolean;
};
type Manifest = { offers: Offer[]; client: string; foreground: boolean; at: number };
type Preference = { mode: 'auto' | 'ask' | 'fixed'; targetId?: string };
type Permission = 'ask' | 'deny' | 'allow';

function flag(v: unknown) {
  if (typeof v !== 'boolean') throw new Fault('invalid_flag', 400);
  return v;
}

// Device identity comes from the bearer. Descriptions only enable known,
// versioned handlers. No executable or arbitrary operation schema is accepted.
export class Capabilities {
  readonly devices: Devices;
  constructor(devices: Devices) {
    this.devices = devices;
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS manifests(device TEXT PRIMARY KEY,data TEXT NOT NULL,connected INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS device_preferences(
        source TEXT NOT NULL,capability TEXT NOT NULL,target TEXT,mode TEXT NOT NULL,PRIMARY KEY(source,capability)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS device_permissions(
        member TEXT NOT NULL,capability TEXT NOT NULL,target TEXT NOT NULL,mode TEXT NOT NULL,
        PRIMARY KEY(member,capability,target)
      ) STRICT;
      UPDATE manifests SET connected=0;`);
  }
  get db() {
    return this.devices.db;
  }
  forget(id: string) {
    this.db.prepare('DELETE FROM manifests WHERE device=?').run(id);
    this.db.prepare('DELETE FROM device_preferences WHERE target=? OR source=?').run(id, id);
    this.db.prepare('DELETE FROM device_permissions WHERE target=?').run(id);
  }
  register(peer: Peer, input: Dict) {
    fields(input, ['kind', 'client', 'offers', 'foreground']);
    this.devices.device(peer.id);
    if (!Array.isArray(input.offers) || input.offers.length > capabilities.length)
      throw new Fault('invalid_manifest', 400);
    const offers: Offer[] = input.offers.map((o) => {
      fields(o, ['capability', 'version', 'system', 'foreground', 'confirmation']);
      if (positive(o.version) !== 1) throw new Fault('unsupported_version', 409);
      return {
        capability: oneOf(o.capability, capabilities),
        version: 1,
        system: oneOf(o.system, ['granted', 'ask', 'denied'] as const),
        foreground: flag(o.foreground),
        confirmation: flag(o.confirmation),
      };
    });
    if (new Set(offers.map((o) => o.capability)).size !== offers.length)
      throw new Fault('duplicate_capability', 400);
    const manifest: Manifest = {
      offers,
      client: label(input.client),
      foreground: flag(input.foreground),
      at: this.devices.clock(),
    };
    this.db.prepare('INSERT OR REPLACE INTO manifests VALUES(?,?,1)').run(peer.id, JSON.stringify(manifest));
    return manifest;
  }
  private manifest(id: string) {
    const row = this.db.prepare('SELECT data,connected FROM manifests WHERE device=?').get(id);
    const data = row ? (JSON.parse(String(row.data)) as Manifest) : undefined;
    const online = !!(row?.connected && data && this.devices.clock() - data.at < 60_000);
    return { online, data };
  }
  candidates(capability: Capability) {
    return this.devices.list().flatMap(({ id, name, platform }) => {
      const { data, online } = this.manifest(id);
      const offer = data?.offers.find((o) => o.capability === capability);
      return data && offer
        ? [
            {
              id,
              name,
              platform,
              client: data.client,
              updatedAt: data.at,
              online,
              inForeground: data.foreground,
              ...offer,
            },
          ]
        : [];
    });
  }
  prefer(input: Dict) {
    fields(input, ['kind', 'sourceId', 'targetId', 'capability', 'mode']);
    const source = input.sourceId === undefined ? '*' : this.devices.device(safeId(input.sourceId)).id;
    const capability = oneOf(input.capability, capabilities);
    const mode = oneOf(input.mode, ['auto', 'ask', 'fixed', 'clear'] as const);
    const target = input.targetId === undefined ? null : this.devices.device(safeId(input.targetId)).id;
    if ((mode === 'fixed' && !target) || ((mode === 'clear' || mode === 'ask') && target))
      throw new Fault('invalid_preference', 400);
    if (mode === 'clear')
      this.db
        .prepare('DELETE FROM device_preferences WHERE source=? AND capability=?')
        .run(source, capability);
    else
      this.db
        .prepare('INSERT OR REPLACE INTO device_preferences VALUES(?,?,?,?)')
        .run(source, capability, target, mode);
    return { source, capability, target, mode };
  }
  preference(source: string, capability: Capability): Preference {
    const row = this.db
      .prepare(
        "SELECT target,mode FROM device_preferences WHERE source IN ('*',?) AND capability=? ORDER BY source=? DESC LIMIT 1",
      )
      .get(source, capability, source);
    return row
      ? { mode: row.mode as Preference['mode'], targetId: row.target ? String(row.target) : undefined }
      : { mode: 'auto' };
  }
  choose(source: string, capability: Capability) {
    const pref = this.preference(source, capability);
    if (pref.mode === 'fixed') return pref.targetId;
    if (pref.mode === 'ask') return;
    const options = this.candidates(capability);
    if (options.some((d) => d.id === source)) return source;
    if (pref.targetId) return pref.targetId;
    if (options.length === 1) return options[0]!.id;
  }
  grant(member: string, input: Dict) {
    fields(input, ['kind', 'memberId', 'capability', 'targetId', 'mode']);
    const target = this.devices.device(safeId(input.targetId)).id;
    const capability = oneOf(input.capability, capabilities);
    const mode = oneOf(input.mode, ['ask', 'deny', 'allow'] as const);
    this.db
      .prepare('INSERT OR REPLACE INTO device_permissions VALUES(?,?,?,?)')
      .run(member, capability, target, mode);
    return { member, capability, target, mode };
  }
  permission(member: string, capability: Capability, target: string): Permission {
    const row = this.db
      .prepare('SELECT mode FROM device_permissions WHERE member=? AND capability=? AND target=?')
      .get(member, capability, target);
    return row ? (row.mode as Permission) : 'ask';
  }
}
