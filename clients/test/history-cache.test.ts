import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { previewStore } from '../electron/preview-cache.ts';
import { HistoryCache, recentPage } from '../src/history-cache.ts';
import { MiB, previewGroups, previewTag } from '../src/preview-cache.ts';
import { mobilePlatform } from '../src/mobile.ts';
import type { Member, Platform, Timeline } from '../src/api.ts';
import type { PreviewCommand } from '../src/platform.ts';

const pairing = { instanceId: 'server', deviceId: 'phone', manage: false, persistent: true };
function member(id: string, creatorId?: string) {
  return {
    id,
    name: id,
    role: creatorId ? 'worker' : 'bot',
    creatorId,
    sessionId: id,
    scope: { kind: 'project', id: 'lab' },
  } as Member;
}
function page(sessionId: string, count = 1): Timeline {
  return {
    cursor: count + 1,
    more: false,
    after: 1,
    limited: false,
    tools: [],
    milestones: [],
    skillChanges: [],
    serviceChanges: [],
    botProposals: [],
    memoryProposals: [],
    profileChanges: [],
    messages: Array.from({ length: count }, (_, i) => ({
      seq: i + 1,
      lastSeq: i + 1,
      id: String(i),
      text: 'message ' + i,
      sessionId,
      references: [],
      direction: 'in' as const,
      source: 'user' as const,
      senderId: 'user',
      version: 1,
      phase: null,
      at: 1,
      updatedAt: 1,
    })),
  };
}
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'bm-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = previewStore(dir, () => pairing, 'HistoryCache');
  const previews = previewStore(dir, () => pairing);
  const host: Pick<Platform, 'kind' | 'historyCache'> = {
    kind: 'ios',
    historyCache: async (q: PreviewCommand) => ({ ok: true, data: await history(q) }),
  };
  const cache = new HistoryCache(host);
  const members = [member('alice'), member('helper', 'alice'), member('bob')];
  cache.bind(pairing, members);
  t.after(() => cache.reset());
  return { cache, history, previews, host, members };
}

test('the contiguous tail uses the oldest retained sequence for backward pagination', () => {
  const large = page('alice', 135);
  const tail = recentPage(large);
  assert.equal(tail.messages.length, 100);
  assert.equal(tail.after, 36);
  assert.equal(tail.more, true);
  assert.equal(tail.cursor, 136);
  assert.equal(large.messages.length, 135);
});

test('inactive memory LRU, memory pressure and unavailable keyring', async () => {
  const cache = new HistoryCache({ kind: 'ios' } as Platform);
  cache.bind({ ...pairing, persistent: false }, []);
  for (let i = 0; i < 11; i++) cache.remember(String(i), page(String(i)), false);
  assert.equal(cache.take('0'), undefined);
  assert.equal(cache.take('1')?.stale, false);
  cache.invalidate();
  assert.equal(cache.take('2')?.stale, true);
  cache.releaseMemory();
  assert.equal(cache.take('10'), undefined);
  assert.equal(await cache.read('1'), undefined);
  assert.equal(cache.persistent, false);
});

test('native disk cache restores by identity, clears by Bot or project and leaves previews alone', async (t) => {
  const { cache, previews, members, host } = await fixture(t);
  const previewKey = 'f'.repeat(64);
  await previews({ kind: 'write', key: previewKey, bytes: new Uint8Array([1, 2]) });
  for (const m of members) cache.save(m.id, {
    ...page(m.id),
    memoryProposals: [{
      id: 'proposal', messageId: '0', sourceVersion: 1, projectId: 'lab', botId: m.id, epoch: 0,
      text: 'unconfirmed', status: 'pending', previous: undefined, outdated: false,
    }],
  });
  const saved = await cache.directory(members);
  assert.equal(saved.items.length, 3);
  assert.equal(saved.limitMiB, 256);
  const restored = new HistoryCache(host);
  restored.bind(pairing, members);
  assert.deepEqual(await restored.read('alice'), page('alice'));
  const project = previewGroups(saved.items, 'project');
  assert.equal(project[0].keys.length, 3);
  const bots = previewGroups(saved.items, 'bot');
  const alice = bots.find((b) => b.tag === previewTag('alice'))!;
  assert.equal(alice.keys.length, 2);
  restored.remember('helper', page('helper'), false);
  restored.save('helper', page('helper', 2));
  await restored.clear(alice.keys);
  assert.equal(restored.take('helper'), undefined);
  assert.equal(await restored.read('helper'), undefined);
  assert.equal((await restored.directory(members)).items.length, 1);
  await restored.clear(project[0].keys);
  assert.equal((await restored.directory(members)).items.length, 0);
  assert.deepEqual(await previews({ kind: 'read', key: previewKey }), new Uint8Array([1, 2]));
});

test('corrupt, misplaced, removed and previous-permission snapshots cannot be used', async (t) => {
  const { cache, history, members } = await fixture(t);
  cache.save('alice', page('alice'));
  cache.save('bob', page('bob'));
  const list = await cache.directory(members);
  const key = list.items.find((i) => i.name === 'alice')!.key;
  const other = list.items.find((i) => i.name === 'bob')!.key;
  const bytes = await history({ kind: 'read', key });
  assert.ok(bytes instanceof Uint8Array);
  await history({ kind: 'write', key: other, bytes });
  assert.equal(await cache.read('bob'), undefined);
  bytes[bytes.length - 1] ^= 1;
  await history({ kind: 'write', key, bytes });
  assert.equal(await cache.read('alice'), undefined);
  cache.save('alice', page('alice'));
  cache.drop(new Set(['bob']));
  assert.equal((await cache.directory(members)).items.length, 1);
  cache.bind({ ...pairing, manage: true }, members);
  assert.equal(await cache.read('alice'), undefined);
  assert.equal((await cache.directory(members)).items.length, 0);
});

test('disk limit trims oldest snapshots, independent from preview preferences', async (t) => {
  const { cache, members, host } = await fixture(t);
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k),
      setItem: (k: string, v: string) => map.set(k, v),
    },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const a = page('alice');
  a.messages[0].text = 'x'.repeat(1024);
  cache.save('alice', a);
  await cache.directory(members);
  const native = host.historyCache!;
  host.historyCache = async (...args) => {
    const reply = await native(...args);
    if (reply.ok && reply.data && 'items' in reply.data)
      for (const item of reply.data.items) item.size = 10 * MiB;
    return reply;
  };
  cache.save('bob', page('bob'));
  await cache.directory(members);
  await assert.rejects(cache.setLimit(15));
  await cache.setLimit(16);
  assert.equal((await cache.directory(members)).used, 10 * MiB);
  assert.ok(await cache.read('bob'));
  assert.equal(await cache.read('alice'), undefined);
  assert.equal(map.size, 1);
});

test('mobile history uses a separate native action, pairing scope and memory warnings', async () => {
  let data = '',
    warning = false,
    signal!: (frame: { kind: 'memoryWarning' }) => void;
  const host = mobilePlatform({
    async invoke(q) {
      assert.equal(q.action, 'historyCache');
      assert.equal(q.deviceId, 'phone');
      assert.equal(q.instanceId, 'server');
      if (q.kind === 'write') data = String(q.content);
      return { data: q.kind === 'read' ? data : null };
    },
    async addListener(_, fn) {
      signal = fn;
    },
  });
  host.subscribe((frame) => {
    if (frame.kind === 'memoryWarning') warning = true;
  });
  const bytes = new TextEncoder().encode('cached response 回复');
  const key = 'c'.repeat(64);
  await host.historyCache!({ kind: 'write', key, bytes }, 'phone', 'server');
  assert.deepEqual(await host.historyCache!({ kind: 'read', key }, 'phone', 'server'), {
    ok: true,
    data: bytes,
  });
  signal({ kind: 'memoryWarning' });
  assert.ok(warning);
});

test('a withdrawal or clear invalidates an outstanding disk read and any queued write', async (t) => {
  const { cache, host, members } = await fixture(t);
  cache.save('alice', page('alice'));
  const { items } = await cache.directory(members);
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const native = host.historyCache!;
  host.historyCache = async (...args) => {
    const reply = await native(...args);
    if (args[0].kind === 'read') {
      started.resolve();
      await pending.promise;
    }
    return reply;
  };
  const reading = cache.read('alice');
  await started.promise;
  cache.redact('alice');
  pending.resolve();
  assert.equal(await reading, undefined);
  assert.equal((await cache.directory(members)).items.length, 0);
  cache.save('alice', page('alice', 2));
  cache.flush();
  await cache.clear(items.map((i) => i.key));
  assert.equal((await cache.directory(members)).items.length, 0);
});
