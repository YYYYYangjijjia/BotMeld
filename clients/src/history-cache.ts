import { isMobile } from './platform.ts';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { value, type Connection, type Entry, type Member, type Platform, type Timeline } from './api.ts';
import type { PreviewCommand } from './platform.ts';
import { MiB, previewOrigin } from './preview-cache.ts';
import { projectEvents } from './timeline.ts';

export const historyLimits = { minMiB: 16, defaultMiB: 256, maxMiB: 2048 };
const preference = 'botmeld.history.limitMiB.v1';
const encoder = new TextEncoder();
const hash = (data: string) => bytesToHex(sha256(encoder.encode(data)));
const maxEntry = 8 * MiB;
const maxSessions = 10;
type Cached = { page: Timeline; stale: boolean; size: number };
type Identity = Pick<Connection, 'instanceId' | 'deviceId' | 'manage' | 'persistent'>;
type Host = Pick<Platform, 'kind' | 'historyCache'>;

export function validHistoryLimit(n: number) {
  return Number.isInteger(n) && n >= historyLimits.minMiB && n <= historyLimits.maxMiB;
}
function limitMiB() {
  try {
    const n = Number(localStorage.getItem(preference));
    if (validHistoryLimit(n)) return n;
  } catch {
    // The host can disallow local preferences.
  }
  return historyLimits.defaultMiB;
}

// Retain one contiguous tail. Older pages still use the server's "before"
// cursor. Never claim a gap between two cached pages is part of the history.
export function recentPage(page: Timeline): Timeline {
  if (page.messages.length <= 100 && page.tools.length <= 384 && page.milestones.length <= 100) return page;
  const messages = page.messages.slice(-100);
  const cut = messages.length < page.messages.length;
  const after = cut ? messages[0].seq : page.after;
  const ids = new Set(messages.map((m) => m.id));
  const tools = page.tools.filter((t) => t.seq >= after).slice(-384);
  const milestones = page.milestones.filter((t) => t.seq >= after).slice(-100);
  const turns = new Set([...messages, ...tools].map((item) => item.turnId));
  return {
    ...page,
    messages,
    after,
    more: cut || page.more,
    tools,
    milestones,
    ...(page.reminders && {reminders:page.reminders.filter(r => r.seq >= after)}),
    limited: page.limited || tools.length < page.tools.length || milestones.length < page.milestones.length,
    reviews:
      page.reviews && Object.fromEntries(Object.entries(page.reviews).filter(([turn]) => turns.has(turn))),
    botProposals: page.botProposals?.filter((p) => ids.has(p.messageId)),
    skillChanges: page.skillChanges?.filter((p) => ids.has(p.messageId)),
    serviceChanges: page.serviceChanges?.filter((p) => ids.has(p.messageId)),
    memoryProposals: page.memoryProposals?.filter(p => ids.has(p.messageId)),
    profileChanges: page.profileChanges?.filter((p) => ids.has(p.messageId)),
  };
}

// Only server-visible projections. Never persist event logs, credentials, file
// bodies, drafts, the offline queue, pending approvals or the workspace here.
export class HistoryCache {
  private host: Host;
  private account?: Identity;
  private keys = new Map<string, string>();
  private recent = new Map<string, Cached>();
  private queue = Promise.resolve();
  private pending = new Map<string, Timeline>();
  private cleared = new Set<string>();
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private epoch = 0;
  private budget: number;
  constructor(host: Host) {
    this.host = host;
    this.budget = (isMobile(host.kind) ? 32 : 64) * MiB;
  }
  get persistent() {
    return !!this.account?.persistent && !!this.host.historyCache;
  }

  private async command(q: PreviewCommand) {
    if (!this.account || !this.host.historyCache || !this.persistent) throw Error('cache_unavailable');
    return value(await this.host.historyCache(q, this.account.deviceId, this.account.instanceId));
  }
  private serialize<T>(fn: () => Promise<T>) {
    const epoch = this.epoch;
    const run = this.queue.then(() => {
      if (epoch !== this.epoch) throw Error('not_paired');
      return fn();
    });
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  private async list() {
    const list = await this.command({ kind: 'list' });
    if (!list || !('items' in list)) throw Error('cache_unavailable');
    return list;
  }
  bind(account: Identity, members: Member[]) {
    this.reset();
    this.account = account;
    for (const m of members) this.register(m);
    if (!this.persistent) return;
    const allowed = new Set(this.keys.values());
    void this.serialize(async () => {
      const keys = (await this.list()).items.map((i) => i.key).filter((key) => !allowed.has(key));
      if (keys.length && this.account === account) await this.command({ kind: 'remove', keys });
    }).catch(() => {});
  }
  register(m: Member) {
    const a = this.account;
    if (!a || this.keys.has(m.sessionId)) return;
    this.keys.set(
      m.sessionId,
      hash(
        JSON.stringify([1, a.instanceId, a.deviceId, a.manage, m.scope.kind, m.scope.id, m.id, m.sessionId]),
      ),
    );
  }
  reset() {
    this.epoch++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.cleared.clear();
    this.keys.clear();
    this.recent.clear();
    this.account = undefined;
  }
  // Active page lives in Client. Only inactive pages compete for the LRU.
  take(id: string) {
    const item = this.recent.get(id);
    this.recent.delete(id);
    return item;
  }
  remember(id: string, source: Timeline, stale: boolean) {
    if (this.cleared.has(id)) return;
    const page = recentPage(source);
    const size = encoder.encode(JSON.stringify(page)).length;
    if (size > this.budget) return;
    this.recent.delete(id);
    this.recent.set(id, { page, stale, size });
    this.trimMemory();
  }
  private trimMemory() {
    let bytes = 0;
    for (const item of this.recent.values()) bytes += item.size;
    for (const [id, item] of this.recent) {
      if (this.recent.size <= maxSessions && bytes <= this.budget) break;
      bytes -= item.size;
      this.recent.delete(id);
    }
  }
  releaseMemory() {
    this.recent.clear();
    this.flush();
  }
  invalidate() {
    for (const item of this.recent.values()) item.stale = true;
  }
  // Background traffic does not advance recency or create new cache entries.
  update(m: Member, entries: Entry[], stale: boolean) {
    const item = this.recent.get(m.sessionId);
    if (!item) return;
    item.stale ||= stale;
    item.page = recentPage(projectEvents(item.page, entries, m));
    // Don't stringify an entire transcript once per streamed token.
    if (stale) item.size = encoder.encode(JSON.stringify(item.page)).length;
    else
      for (const { event } of entries) {
        if (event.type === 'message.delta' || event.type === 'tool.delta') item.size += event.text.length * 3;
      }
    this.trimMemory();
    if (stale) this.save(m.sessionId, item.page);
  }
  async read(id: string) {
    const key = this.keys.get(id);
    if (!this.persistent || !key || this.cleared.has(id)) return;
    const epoch = this.epoch;
    const revision = this.revision;
    if (this.pending.has(key)) return this.pending.get(key);
    try {
      const bytes = await this.command({ kind: 'read', key });
      if (
        epoch !== this.epoch ||
        revision !== this.revision ||
        this.keys.get(id) !== key ||
        !(bytes instanceof Uint8Array) ||
        bytes.length > maxEntry
      )
        return;
      const raw = new TextDecoder().decode(bytes);
      const end = raw.indexOf('\n');
      const body = raw.slice(end + 1);
      if (end !== 64 || hash(key + body) !== raw.slice(0, end)) return;
      const page: Timeline = JSON.parse(body);
      if (
        !Number.isSafeInteger(page.cursor) ||
        !Array.isArray(page.messages) ||
        !Array.isArray(page.tools) ||
        !Array.isArray(page.milestones) ||
        !page.messages.every((m) => m.sessionId === id && Array.isArray(m.references))
      )
        return;
      return page;
    } catch {
      // An evicted, locked or damaged file is a miss. HTTP runs independently.
      return;
    }
  }
  save(id: string, page: Timeline) {
    const key = this.keys.get(id);
    this.cleared.delete(id);
    if (!this.persistent || !key) return;
    // Recheck the source and permissions on the Server before showing alerts offline.
    this.pending.set(key, recentPage({
      ...page, reminders: undefined,
      memoryProposals: page.memoryProposals?.filter(p => p.status === 'saved'),
      profileChanges: page.profileChanges?.filter(p => p.status !== 'pending'),
    }));
    this.timer ??= setTimeout(() => this.flush(), 500);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    const epoch = this.epoch;
    void this.serialize(async () => {
      for (const [key, page] of batch) {
        if (epoch !== this.epoch) return;
        if (this.pending.has(key)) continue;
        const body = JSON.stringify(page);
        const bytes = encoder.encode(hash(key + body) + '\n' + body);
        if (bytes.length > maxEntry) await this.command({ kind: 'remove', keys: [key] });
        else await this.command({ kind: 'write', key, bytes });
      }
      if (epoch === this.epoch) await this.trimDisk(limitMiB());
    }).catch(() => {});
  }
  private async trimDisk(limit: number) {
    const account = this.account;
    const { items } = await this.list();
    let used = items.reduce((sum, item) => sum + item.size, 0);
    const keys: string[] = [];
    for (const item of items.sort((a, b) => a.at - b.at)) {
      if (used <= limit * MiB) break;
      keys.push(item.key);
      used -= item.size;
    }
    if (keys.length && this.account === account) await this.command({ kind: 'remove', keys });
  }
  async directory(members: Member[]) {
    this.flush();
    const { items, directory } = await this.serialize(() => this.list());
    const names = new Map(members.map((m) => [this.keys.get(m.sessionId), m]));
    return {
      directory,
      limitMiB: limitMiB(),
      used: items.reduce((sum, item) => sum + item.size, 0),
      items: items
        .sort((a, b) => b.at - a.at)
        .map((item) => {
          const member = names.get(item.key);
          const { bot, project, session } = previewOrigin(member);
          return { ...item, name: member?.name, bot, project, session };
        }),
    };
  }
  async setLimit(n: number) {
    if (!validHistoryLimit(n)) throw Error('invalid_preview_limit');
    try {
      localStorage.setItem(preference, String(n));
    } catch {
      throw Error('preview_limit_save_failed');
    }
    await this.serialize(() => this.trimDisk(n));
  }
  async clear(keys?: string[]) {
    this.revision++;
    const selected = keys && new Set(keys);
    for (const [id, key] of this.keys) {
      if (selected && !selected.has(key)) continue;
      this.pending.delete(key);
      this.recent.delete(id);
      this.cleared.add(id);
    }
    if (!this.persistent) return;
    const account = this.account;
    await this.serialize(async () => {
      const remove = keys ?? (await this.list()).items.map((i) => i.key);
      if (remove.length && this.account === account) await this.command({ kind: 'remove', keys: remove });
    });
  }
  // An edit/withdrawal can target a session already evicted from memory.
  // Invalidate its old file even if the user never opens the conversation again.
  redact(id: string) {
    const key = this.keys.get(id);
    if (!key || !this.persistent) return;
    this.revision++;
    this.pending.delete(key);
    this.cleared.add(id);
    void this.serialize(() => this.command({ kind: 'remove', keys: [key] })).catch(() => {});
  }
  drop(ids: Set<string>) {
    const keys = [...ids].flatMap((id) => this.keys.get(id) ?? []);
    if (keys.length) void this.clear(keys).catch(() => {});
    for (const id of ids) this.keys.delete(id);
  }
}
