import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { digest, Fault, object, record, string, type Dict } from '../common.ts';
import { accountKey } from '../codex/session.ts';
import { codexEnvironment, Host } from '../codex/host.ts';
import { Wire } from '../codex/wire.ts';
import { execute } from './codex-turn.ts';
import { withControlHost, type ControlHost } from './codex-socket.ts';
import { repacked, type NativeIdentity, type NativeMessage, type NativeProvider, type NativeThread } from './provider.ts';

import { compressedHistory, rollout } from './codex-rollout.ts';
import { directory } from './personal.ts';
import { writerState } from '../codex/writers.ts';
export { writerState } from '../codex/writers.ts';

const usable = new Set(['cli', 'vscode', 'exec', 'appServer']);
const changed = () => new Fault('native_changed', 409);
const unknown = () => new Fault('native_unverified', 409);
const scope = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(scope)
    : record(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, scope(x[k])]),
        )
      : x;

type Handler = (method: string, p: unknown, id?: number | string) => void;
type Entry = {
  thread: NativeThread;
  file: NonNullable<Awaited<ReturnType<typeof rollout>>>;
  loaded: boolean;
};
async function threadInfo(
  t: Dict,
  cwd: string,
  home: string,
  account: string,
  config: string,
  allowManaged = false,
  readLocation?: NativeIdentity['readLocation'],
) {
  if (
    t.cwd !== (readLocation?.cwd ?? cwd) ||
    !usable.has(String(t.source)) ||
    t.ephemeral ||
    t.archived ||
    t.parentThreadId ||
    t.attachedToThreadId ||
    t.agentRole ||
    t.agentNickname ||
    (!allowManaged && (t.originator === 'botmeld' || t.originator === 'botmeld-managed'))
  )
    return;
  const file = await rollout(t, home, allowManaged);
  if (!file) return;
  const profile = digest([config, t.modelProvider, home, file.file, t.originator,
    ...(file.compressed ? ['zst', file.header] : [])]);
  const state = object(t.status).type;
  const id = string(t.id);
  const text = String(t.name || t.preview || 'Codex')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  const model = typeof t.model === 'string' ? t.model : undefined;
  const root = directory(cwd);
  const item: NativeThread = {
    id,
    engine: 'codex',
    cwd,
    account,
    profile,
    readIdentity: digest([root, home, file.file, t.modelProvider, t.originator,
      ...(file.compressed ? ['zst', file.header] : [])]),
    fileIdentity: file.header,
    rollout: {
      compressed: file.compressed,
      pin: digest([root, config, home, file.path.replace(/\.zst$/, ''), file.header, t.modelProvider, t.originator]),
    },
    title: text,
    model,
    updatedAt: Number(t.updatedAt) * 1000,
    version: digest([id, profile, file.stamp, model]),
    state: state === 'active' ? 'busy' : state === 'idle' ? 'idle' : 'unknown',
    features: {
      read: true,
      send: false,
      observe: true,
      interrupt: false,
      pause: false,
      takeover: false,
      convert: false,
      images: true,
    },
  };
  return { thread: item, file, loaded: state === 'active' || state === 'idle' };
}

function applyOwnership(items: Entry[], pid?: number) {
  const { known, foreign } = writerState(new Set(items.map((r) => r.file.path)), pid);
  for (const { thread, file } of items) {
    if (file.compressed) continue;
    const { path } = file;
    if (foreign.has(path) || thread.state === 'busy') {
      thread.state = 'busy';
      thread.reason = 'native_busy';
    } else if (known && thread.model) {
      thread.state = 'idle';
      thread.features.send = true;
      thread.features.interrupt = true;
      thread.features.convert = true;
    } else thread.reason = 'native_unverified';
  }
}

function message(turn: Dict, item: Dict): NativeMessage | undefined {
  const turnId = string(turn.id);
  const id = digest([turnId, item.id]);
  const time = typeof turn.startedAt === 'number' ? { at: turn.startedAt * 1000 } : {};
  const common = { id, turnId, ...time };
  if (item.type === 'userMessage' && Array.isArray(item.content)) {
    const text = item.content
      .map((v) => (record(v) && v.type === 'text' && typeof v.text === 'string' ? v.text : ''))
      .join('');
    return { ...common, role: 'user', text };
  }
  if (item.type === 'agentMessage' && typeof item.text === 'string')
    return { ...common, role: 'assistant', text: item.text };
  if (
    [
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'webSearch',
      'collabAgentToolCall',
      'dynamicToolCall',
    ].includes(String(item.type))
  ) {
    return {
      ...common,
      role: 'tool',
      text: String(item.tool ?? item.type),
      status: typeof item.status === 'string' ? item.status : undefined,
    };
  }
}

async function history(wire: Wire, { thread, file }: Entry, before?: string) {
  const id = thread.id;
  let cursor: string | undefined,
    skip = !!before,
    bytes = 0;
  const messages: NativeMessage[] = [];
  for (let k = 0; k < 80; k++) {
    const page = object(
      await wire.request('thread/turns/list', {
        threadId: id,
        limit: 12,
        sortDirection: 'desc',
        itemsView: 'full',
        cursor,
      }),
    );
    if (!Array.isArray(page.data)) throw unknown();
    if (!k && file.compressed && !page.data.length && !page.nextCursor)
      return compressedHistory(thread, file, before);
    for (const v of page.data) {
      const turn = object(v);
      if (!Array.isArray(turn.items)) throw unknown();
      for (const item of [...turn.items].reverse()) {
        const row = message(turn, object(item));
        if (!row) continue;
        if (skip) {
          if (row.id === before) skip = false;
          continue;
        }
        if (messages.length >= 60 || bytes > 300000) return { messages, more: true };
        if (row.text.length > 128000) row.text = row.text.slice(0, 128000) + '…';
        bytes += Buffer.byteLength(row.text);
        messages.unshift(row);
      }
    }
    if (!page.nextCursor) break;
    cursor = string(page.nextCursor);
  }
  if (skip) throw changed();
  return { messages };
}

// No call to localCodex, thread/start or the managed tool registry. The
// provider never overrides model, search, sandbox, approvals or instructions.
export function createCodexProvider(controlSocket?: string): NativeProvider {
  function nativeHome() {
    return realpathSync(codexEnvironment().CODEX_HOME || join(homedir(), '.codex'));
  }
  async function context(wire: Wire, cwd: string) {
    const home = nativeHome();
    const account = await accountKey(wire);
    const config = digest(
      scope(object(await wire.request('config/read', { cwd, includeLayers: false })).config),
    );
    return (t: Dict, managed = false, location?: NativeIdentity['readLocation']) =>
      threadInfo(t, cwd, home, account, config, managed, location);
  }
  async function use<T>(
    cwd: string,
    fn: (ctx: {
      wire: Wire;
      host: Host;
      lookup: (id: string, managed?: boolean, pin?: (cwd: string) => string) => Promise<Entry>;
      parse: (raw: Dict) => Promise<Entry | undefined>;
      handle: (cb: Handler, failed: () => void) => void;
    }) => Promise<T>,
  ) {
    if (realpathSync(cwd) !== cwd) throw changed();
    const env = codexEnvironment();
    const host = new Host({ bin: 'codex', args: ['app-server', '--stdio'], env, cwd });
    let receive: Handler | undefined, failed: (() => void) | undefined;
    const wire: Wire = new Wire(
      host.child,
      (method, p, id) => {
        if (receive) receive(method, p, id);
        else if (id !== undefined) wire.decline(id);
      },
      () => failed?.(),
    );
    try {
      await wire.request('initialize', {
        clientInfo: { name: 'native_session_client', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      });
      wire.notify('initialized');
      const parse = await context(wire, cwd);
      async function lookup(id: string, managed = false, pin?: (cwd: string) => string) {
        const info = object(await wire.request('thread/read', { threadId: id, includeTurns: false }));
        const raw = object(info.thread);
        // Only a read-only caller can supply a resolver. The scan's account,
        // origin, rollout inode, profile and native ID are still verified.
        const location =
          pin && !managed && raw.cwd !== cwd && typeof raw.cwd === 'string'
            ? { cwd: raw.cwd, pin: pin(raw.cwd) }
            : undefined;
        const entry = await parse(raw, managed, location);
        if (!entry || entry.thread.id !== id) throw new Fault('native_not_found', 404);
        applyOwnership([entry], host.child.pid);
        if (location) {
          entry.thread.readLocation = location;
          entry.thread.features = {
            read: true,
            observe: true,
            send: false,
            takeover: false,
            pause: false,
            interrupt: false,
            convert: false,
          };
        }
        return entry;
      }
      return await fn({
        wire,
        host,
        lookup,
        parse,
        handle: (cb, ended) => {
          receive = cb;
          failed = ended;
        },
      });
    } finally {
      receive = undefined;
      failed = undefined;
      await host.close();
    }
  }
  function verified(item: NativeThread, key: NativeIdentity, readOnly = false) {
    if (readOnly && repacked(key, item)) return;
    if (
      key.engine !== 'codex' ||
      key.account !== item.account ||
      (key.fileIdentity && key.fileIdentity !== item.fileIdentity) ||
      key.profile !== item.profile ||
      key.cwd !== item.cwd ||
      key.id !== item.id
    )
      throw changed();
  }
  function sandboxOf(resumed: Dict, cwd: string) {
    const sandbox = object(resumed.sandbox);
    if (
      !['readOnly', 'workspaceWrite'].includes(String(sandbox.type)) ||
      (Array.isArray(sandbox.writableRoots) && sandbox.writableRoots.some((p) => p !== cwd))
    )
      throw new Fault('native_denied', 403);
  }
  function verifyLive(owner: ControlHost, entry: Entry | undefined, key: NativeThread) {
    if (
      !entry ||
      !entry.loaded ||
      entry.file.compressed ||
      entry.thread.state !== 'busy' ||
      !key.model ||
      entry.thread.model !== key.model
    )
      throw changed();
    verified(entry.thread, key);
    const { path } = entry.file;
    const { known, own, foreign } = writerState(new Set([path]), owner.pid);
    if (!known || !own.has(path) || foreign.has(path)) throw unknown();
    owner.check();
    return entry;
  }
  // A private stdio process cannot identify a foreign live turn. Ask only
  // the configured host and only about a known, same-project rollout it owns.
  async function live(owner: ControlHost, key: NativeThread) {
    if (realpathSync(key.cwd) !== key.cwd) throw changed();
    const parse = await context(owner.wire, key.cwd);
    const threadId = key.id;
    const data = object(await owner.wire.request('thread/read', { threadId }, 3000));
    const { thread } = verifyLive(owner, await parse(object(data.thread)), key);
    const page = object(
      await owner.wire.request(
        'thread/turns/list',
        {
          threadId,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'notLoaded',
        },
        3000,
      ),
    );
    const turn = Array.isArray(page.data) && page.data[0];
    if (!record(turn) || turn.status !== 'inProgress') throw changed();
    const id = string(turn.id);
    owner.check();
    thread.externalTurn = id;
    thread.features.takeover = true;
    thread.features.interrupt = true;
    // Content grows while a user is deciding. Bind the action to the live
    // host incarnation, model and native turn rather than a transient length.
    thread.version = digest([owner.identity, threadId, id, thread.model, thread.profile, thread.account]);
    return thread;
  }
  async function observe(entries: Entry[]) {
    if (!controlSocket) return;
    const busy = entries.filter(({ thread, file }) => !file.compressed && thread.state === 'busy' && thread.model);
    if (!busy.length) return;
    try {
      const deadline = AbortSignal.timeout(6000);
      await withControlHost(
        controlSocket,
        async (owner) => {
          const { known, own, foreign } = writerState(new Set(busy.map((e) => e.file.path)), owner.pid);
          if (!known) return;
          for (const item of busy) {
            if (deadline.aborted) return;
            if (!own.has(item.file.path) || foreign.has(item.file.path)) continue;
            try {
              item.thread = await live(owner, item.thread);
            } catch {
              // Stale/unprovable turns stay busy and read-only.
            }
          }
        },
        deadline,
      );
    } catch {
      // An absent or untrusted optional socket never disables native history.
    }
  }
  return {
    engine: 'codex',
    async locate(cwd, id, allow) {
      const source = await use(cwd, async ({ wire }) => {
        const data = object(await wire.request('thread/read', { threadId: id, includeTurns: false }));
        const t = object(data.thread);
        if (t.id !== id || typeof t.cwd !== 'string' || t.archived) throw new Fault('native_not_found', 404);
        return t.cwd;
      });
      allow(source);
      return use(source, async ({ lookup }) => (await lookup(id)).thread);
    },
    inspectManaged: (cwd, id) => use(cwd, async ({ lookup }) => (await lookup(id, true)).thread),
    inspectReadOnly: (key, pin) =>
      use(key.cwd, async ({ lookup }) => {
        const entry = await lookup(key.id, false, pin);
        verified(entry.thread, key, true);
        if (!entry.thread.readLocation && key.externalTurn) await observe([entry]);
        return entry.thread;
      }),
    scan: (cwd) =>
      use(cwd, async ({ wire, parse }) => {
        const items: Entry[] = [];
        let cursor: string | undefined;
        for (let count = 0; count < 4; count++) {
          const list = object(
            await wire.request('thread/list', {
              cwd,
              sourceKinds: [...usable],
              limit: 50,
              sortKey: 'updated_at',
              cursor,
            }),
          );
          if (!Array.isArray(list.data)) throw unknown();
          for (const t of list.data) {
            const item = await parse(object(t));
            if (item) items.push(item);
          }
          if (!list.nextCursor) break;
          cursor = string(list.nextCursor);
        }
        applyOwnership(items);
        await observe(items);
        return items.map((r) => r.thread);
      }),
    read: (key, before) =>
      use(key.cwd, async ({ wire, lookup }) => {
        const entry = await lookup(key.id, false, (cwd) => {
          if (key.readLocation?.cwd !== cwd) throw changed();
          return key.readLocation.pin;
        });
        if (entry.thread.readLocation?.pin !== key.readLocation?.pin) throw changed();
        verified(entry.thread, key, true);
        if (!key.readLocation) await observe([entry]);
        return { thread: entry.thread, ...(await history(wire, entry, before)) };
      }),
    run: (input) =>
      use(input.thread.cwd, async ({ wire, host, lookup, handle }) => {
        const key = input.thread;
        if (key.readLocation) throw changed();
        const { thread, file: { path } } = await lookup(key.id);
        verified(thread, key);
        if (!thread.features.send) throw new Fault(thread.reason ?? 'native_unverified', 409);
        if (thread.version !== key.version) throw changed();
        const resumed = object(await wire.request('thread/resume', { threadId: key.id, excludeTurns: true }));
        const target = object(resumed.thread);
        if (
          target.id !== key.id ||
          resumed.cwd !== key.cwd ||
          target.cwd !== key.cwd ||
          target.path !== path ||
          (await accountKey(wire)) !== key.account
        )
          throw changed();
        if (resumed.model !== thread.model) throw new Fault('native_model_changed', 409);
        if (object(target.status).type !== 'idle') throw new Fault('native_busy', 409);
        sandboxOf(resumed, key.cwd);
        const owner = () => writerState(new Set([path]), host.child.pid);
        const { known, own, foreign } = owner();
        if (!known || !own.has(path) || foreign.has(path)) throw new Fault('native_busy', 409);
        const result = await execute(wire, input, handle);
        if (owner().foreign.size) return { status: 'uncertain', reason: 'native_conflict' } as const;
        return result;
      }),
    takeover: controlSocket
      ? async (input) => {
          const key = input.thread;
          const id = key.externalTurn;
          if (
            key.readLocation ||
            !key.features.takeover ||
            !id ||
            key.state !== 'busy' ||
            input.text ||
            input.images?.length
          )
            throw changed();
          const detached = { status: 'uncertain', reason: 'native_detached' } as const;
          try {
            const result = await withControlHost(
              controlSocket,
              async (owner) => {
                const verify = async () => {
                  const current = await live(owner, key);
                  if (current.externalTurn !== id || current.version !== key.version) throw changed();
                };
                await verify();
                return execute(owner.wire, input, owner.listen, {
                  id,
                  verify,
                  attach: async () => {
                    // On a loaded thread resume subscribes this client. Do not
                    // supply a model, sandbox, permission, tool or prompt override.
                    const r = object(await owner.wire.request('thread/resume', { threadId: key.id }, 5000));
                    const t = object(r.thread);
                    if (r.model !== key.model || r.cwd !== key.cwd) throw changed();
                    sandboxOf(r, key.cwd);
                    const parse = await context(owner.wire, key.cwd);
                    verifyLive(owner, await parse(t), key);
                    const tail = Array.isArray(t.turns) && t.turns.at(-1);
                    if (
                      !record(tail) ||
                      tail.id !== id ||
                      tail.status !== 'inProgress' ||
                      !Array.isArray(tail.items)
                    )
                      throw changed();
                    await verify();
                    return tail.items;
                  },
                });
              },
              input.detach,
            );
            return input.detach?.aborted ? detached : result;
          } catch (e) {
            if (input.detach?.aborted) return detached;
            throw e;
          }
        }
      : undefined,
  };
}
