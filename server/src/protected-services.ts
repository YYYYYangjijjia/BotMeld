import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { normalize } from 'node:path';
import { digest, Fault, record, safeId, type Dict } from './common.ts';
import type { Store } from './store.ts';
import type { ProtectedService as Service } from './work/service-impact.ts';

function invalid(): never {
  throw new Fault('protection_invalid', 400);
}
function stale(): never {
  throw new Fault('stale_settings', 409);
}
function exact(row: Dict, keys: string[]) {
  if (Object.keys(row).some((k) => !keys.includes(k))) invalid();
}
function label(x: unknown, max = 100) {
  if (
    typeof x !== 'string' ||
    !x.trim() ||
    x.length > max ||
    /[\x00-\x1f\u202a-\u202e\u2066-\u2069]|:\/\/|(?:bearer|password|token|secret|api[-_ ]?key|private key|credential|密码|密钥)[\s=:]|(?:sk-|ghp_)[\w-]{10,}/i.test(
      x,
    )
  )
    invalid();
  return x.trim();
}
function array(x: unknown, max = 64) {
  if (!Array.isArray(x) || x.length > max) invalid();
  return x as unknown[];
}
function parseService(x: unknown): Service {
  if (!record(x)) invalid();
  exact(x, [
    'id',
    'name',
    'description',
    'enabled',
    'scope',
    'units',
    'executables',
    'listeners',
    'configPaths',
    'dataPaths',
    'dependsOn',
    'instructions',
  ]);
  const s: Service = { id: safeId(x.id), name: label(x.name), enabled: true };
  if (x.enabled !== undefined) {
    if (typeof x.enabled !== 'boolean') invalid();
    s.enabled = x.enabled;
  }
  if (x.scope !== undefined) {
    if (x.scope !== 'system' && x.scope !== 'user') invalid();
    s.scope = x.scope;
  }
  if (x.description !== undefined) s.description = label(x.description, 300);
  if (x.instructions !== undefined) s.instructions = label(x.instructions, 800);
  for (const key of ['units', 'executables', 'configPaths', 'dataPaths', 'dependsOn'] as const) {
    if (x[key] === undefined) continue;
    const values = array(x[key]).map((v) => {
      if (key === 'dependsOn') return safeId(v);
      const text = label(v, 1024);
      if (key === 'units') return /^[\w@.:-]+$/.test(text) ? text : invalid();
      if (!text.startsWith('/') || text.split('/').includes('..') || normalize(text) === '/') invalid();
      return normalize(text).replace(/\/$/, '');
    });
    if (values.length) s[key] = [...new Set(values)].sort();
  }
  if (x.listeners !== undefined)
    s.listeners = array(x.listeners).map((l) => {
      if (!record(l)) invalid();
      exact(l, ['address', 'port', 'protocol']);
      const { address, port, protocol } = l;
      if (
        typeof address !== 'string' ||
        (!isIP(address) && address !== '*') ||
        typeof port !== 'number' ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        (protocol !== 'tcp' && protocol !== 'udp')
      )
        invalid();
      return { address, protocol, port };
    });
  if (![s.units, s.executables, s.listeners, s.configPaths, s.dataPaths].some((a) => a?.length)) invalid();
  return s;
}
export function parseServices(input: unknown) {
  const services = array(input, 128).map(parseService);
  const ids = new Set(services.map((s) => s.id));
  if (
    ids.size !== services.length ||
    services.some((s) => s.dependsOn?.some((d) => !ids.has(d) || d === s.id)) ||
    JSON.stringify(services).length > 256000
  )
    invalid();
  return services;
}
export function effectiveServices(services: Service[]) {
  const active = new Set<string>();
  function add(s: Service) {
    if (active.has(s.id)) return;
    active.add(s.id);
    for (const id of s.dependsOn ?? []) add(services.find((v) => v.id === id)!);
  }
  services.filter((s) => s.enabled).forEach(add);
  return services.filter((s) => active.has(s.id));
}
type Patch = { before?: Service; after?: Service };
function difference(left: Service[], right: Service[]) {
  const changes: Patch[] = [];
  for (const id of new Set([...left, ...right].map((s) => s.id))) {
    const before = left.find((s) => s.id === id),
      after = right.find((s) => s.id === id);
    if (digest([before]) !== digest([after])) changes.push({ before, after });
  }
  if (!changes.length) invalid();
  return changes;
}
export type Proposer = { actor: string; session: string; task?: string; binding: string };
export type Proposal = Proposer & {
  baseVersion: number;
  at: number;
  summary: string;
  changes: Patch[];
  services?: Service[];
  command?: string;
  cwd?: string;
  target?: string;
  nonce: string;
};
type Status = 'pending' | 'approved' | 'used' | 'denied' | 'revoked' | 'applied' | 'superseded' | 'expired';
type ProposalRow = { id: string; data: string; status: Status; by_device?: string };
const lifetime = 30 * 60_000;
function decode(r: ProposalRow): Proposal {
  const proposal = JSON.parse(r.data) as Proposal;
  if (digest(proposal) !== r.id) invalid();
  return proposal;
}
// A single authoritative, append-only series of snapshots. Verify against the
// separately stored head so a missing or truncated row cannot mean "disabled".
export class Protection {
  readonly store: Store;
  readonly clock: () => number;
  constructor(store: Store, clock: () => number = Date.now) {
    this.store = store;
    this.clock = clock;
    store.transaction(() => {
      const fresh = !this.db.prepare("SELECT 1 FROM sqlite_master WHERE name LIKE 'protection_%'").get();
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS protection_versions(version INTEGER PRIMARY KEY,data TEXT NOT NULL,hash TEXT NOT NULL) STRICT;' +
          'CREATE TABLE IF NOT EXISTS protection_meta(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,revision INTEGER NOT NULL,hash TEXT NOT NULL) STRICT;' +
          'CREATE TABLE IF NOT EXISTS protection_requests(id TEXT PRIMARY KEY, data TEXT NOT NULL,status TEXT NOT NULL,by_device TEXT) STRICT;' +
          'CREATE TABLE IF NOT EXISTS protection_actions(seq INTEGER PRIMARY KEY,request TEXT,actor TEXT,at INTEGER,result TEXT,version INTEGER) STRICT;',
      );
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS protection_messages(id TEXT PRIMARY KEY,session TEXT,device TEXT,command TEXT,cwd TEXT,target TEXT,at INTEGER,consumed TEXT) STRICT;',
      );
      if (fresh) {
        const initial = { version: 0, services: [], updatedAt: 0 };
        this.db
          .prepare('INSERT INTO protection_versions VALUES(0,?,?)')
          .run(JSON.stringify(initial), digest(initial));
        this.db.prepare('INSERT INTO protection_meta VALUES(1,0,0,?)').run(digest(initial));
      }
    });
  }
  get db() {
    return this.store.db;
  }
  read(version?: number) {
    const head = this.db.prepare('SELECT * FROM protection_meta WHERE id=1').get();
    if (!head) invalid();
    const row = this.db.prepare('SELECT * FROM protection_versions WHERE version=?').get(version ?? head.version!);
    try {
      const snap = JSON.parse(String(row?.data));
      if (
        !row ||
        snap.version !== row.version ||
        digest(snap) !== row.hash ||
        (row.version === head.version && row.hash !== head.hash)
      )
        invalid();
      return {
        version: Number(row.version),
        services: parseServices(snap.services),
        updatedAt: Number(snap.updatedAt),
        revision: Number(head.revision),
      };
    } catch {
      throw new Fault('protection_invalid', 503);
    }
  }
  private rows() {
    return this.db
      .prepare("SELECT * FROM protection_requests WHERE status IN ('pending','approved') ORDER BY rowid")
      .all() as unknown as ProposalRow[];
  }
  expire() {
    const rows = this.db
      .prepare(
        "SELECT id FROM protection_requests WHERE status IN ('pending','approved') AND json_extract(data,'$.command') IS NOT NULL AND json_extract(data,'$.at')<?",
      )
      .all(this.clock() - lifetime);
    if (rows.length)
      this.store.transaction(() => {
        for (const row of rows) this.mark(String(row.id), 'server', 'expired', this.read().version);
      });
  }
  info() {
    const head = this.db
      .prepare(
        "SELECT version,revision,(SELECT count(*) FROM protection_requests WHERE status='pending') pending FROM protection_meta WHERE id=1",
      )
      .get();
    return head && { version: Number(head.version), revision: Number(head.revision), pending: Number(head.pending) };
  }
  view(manage: boolean) {
    return {
      ...this.read(),
      pending: manage
        ? this.rows().map((r) => {
            const { actor, at, summary, changes, baseVersion, command, cwd } = decode(r);
            return {
              id: r.id,
              approved: r.status === 'approved',
              actor,
              at,
              summary,
              changes,
              baseVersion,
              command,
              cwd,
            };
          })
        : [],
    };
  }
  private action(id: string, actor: string, status: Status, version: number) {
    this.db
      .prepare('INSERT INTO protection_actions(request,actor,at,result,version) VALUES(?,?,?,?,?)')
      .run(id, actor, this.clock(), status, version);
    this.db.prepare('UPDATE protection_meta SET revision=revision+1').run();
    this.store.append('server', { type: 'device.protection', version, status });
  }
  private mark(id: string, actor: string, status: Status, version: number) {
    this.db.prepare('UPDATE protection_requests SET status=?,by_device=? WHERE id=?').run(status, actor, id);
    this.action(id, actor, status, version);
  }
  propose(who: Proposer, input: Dict, target?: string) {
    return this.store.transaction(() => {
      const now = this.read();
      if (input.version !== now.version) stale();
      const summary = label(input.summary, 500);
      const p: Proposal = {
        ...who,
        at: this.clock(),
        nonce: randomBytes(12).toString('hex'),
        baseVersion: now.version,
        summary,
        changes: [],
      };
      if (target) {
        exact(input, ['version', 'summary', 'command', 'cwd']);
        p.command = label(input.command, 4096);
        p.cwd = label(input.cwd, 1024);
        if (!p.cwd.startsWith('/') || p.command !== input.command || p.cwd !== input.cwd) invalid();
        p.target = target;
      } else {
        exact(input, ['version', 'summary', 'services', 'restoreVersion']);
        if ((input.restoreVersion !== undefined) === (input.services !== undefined)) invalid();
        p.services =
          input.restoreVersion !== undefined
            ? this.read(Number.isSafeInteger(input.restoreVersion) ? Number(input.restoreVersion) : invalid())
                .services
            : parseServices(input.services);
        p.changes = difference(now.services, p.services);
      }
      this.expire();
      const rows = this.rows();
      for (const r of rows) {
        const old = decode(r);
        if (
          old.session === p.session &&
          old.binding === p.binding &&
          old.target === target &&
          old.command === p.command &&
          old.cwd === p.cwd &&
          digest(old.services ?? []) === digest(p.services ?? [])
        )
          return r.id;
      }
      if (who.binding && (rows.length >= 64 || rows.filter((r) => decode(r).session === p.session).length >= 8))
        throw new Fault('queue_full', 409);
      const id = digest(p);
      this.db
        .prepare("INSERT INTO protection_requests(id,data,status) VALUES(?,?,'pending')")
        .run(id, JSON.stringify(p));
      this.action(id, p.session, 'pending', now.version);
      return id;
    });
  }
  decide(data: unknown, device: string, notify?: (p: Proposal, id: string, status: Status) => void) {
    if (!record(data)) invalid();
    return this.store.transaction(() => {
      const now = this.read();
      if (data.version !== now.version) stale();
      let id: string;
      if (data.toggles !== undefined) {
        exact(data, ['version', 'toggles']);
        const changes = new Map<string, boolean>();
        for (const v of array(data.toggles, 128)) {
          if (!record(v) || typeof v.enabled !== 'boolean' || changes.has(safeId(v.id))) invalid();
          changes.set(safeId(v.id), v.enabled);
        }
        const services = now.services.map((s) => {
          const enabled = changes.get(s.id) ?? s.enabled;
          changes.delete(s.id);
          return { ...s, enabled };
        });
        if (changes.size) invalid();
        id = this.propose(
          { actor: 'Manager', session: device, binding: '' },
          { version: now.version, summary: 'Manager settings', services },
        );
      } else {
        exact(data, ['version', 'proposalId', 'approve']);
        id = safeId(data.proposalId);
        if (typeof data.approve !== 'boolean') invalid();
      }
      const r = this.rows().find((x) => x.id === id);
      if (!r) stale();
      const p = decode(r);
      if (p.baseVersion !== now.version || (r.status === 'approved' && data.approve !== false)) stale();
      let status: Status =
        data.approve === false
          ? r.status === 'approved'
            ? 'revoked'
            : 'denied'
          : p.command
            ? 'approved'
            : 'applied';
      if (p.command && this.clock() - p.at > lifetime) status = 'expired';
      if (status === 'applied') {
        const snap = {
          version: now.version + 1,
          updatedAt: this.clock(),
          services: parseServices(p.services),
          actor: p.session,
          device,
          proposalId: id,
        };
        if (digest(difference(now.services, snap.services)) !== digest(p.changes)) invalid();
        const hash = digest(snap);
        this.db
          .prepare('INSERT INTO protection_versions VALUES(?,?,?)')
          .run(snap.version, JSON.stringify(snap), hash);
        this.db.prepare('UPDATE protection_meta SET version=?,hash=?').run(snap.version, hash);
        for (const item of this.rows()) if (item.id !== id) this.mark(item.id, device, 'superseded', snap.version);
      }
      this.mark(id, device, status, now.version + Number(status === 'applied'));
      if (!data.toggles) notify?.(p, id, status);
      return this.view(true);
    });
  }
  operation(session: string, binding: string, command: string, cwd: string, target: string) {
    const r = this.db
      .prepare(
        "SELECT * FROM protection_requests WHERE json_extract(data,'$.session')=? AND json_extract(data,'$.binding')=? AND json_extract(data,'$.command')=? AND json_extract(data,'$.cwd')=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(session, binding, command, cwd) as unknown as ProposalRow | undefined;
    if (!r) return;
    const p = decode(r);
    if (r.status === 'used' || r.status === 'superseded' || p.target !== target || this.clock() - p.at > lifetime)
      return { id: r.id, status: 'expired' as const };
    return { id: r.id, status: r.status, device: r.by_device };
  }
  consume(id: string, session: string) {
    const result = this.db
      .prepare("UPDATE protection_requests SET status='used' WHERE id=? AND status='approved'")
      .run(id);
    if (!result.changes) stale();
    this.action(id, session, 'used', this.read().version);
  }
}
