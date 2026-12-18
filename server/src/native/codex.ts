import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { digest, Fault, object, record, string, type Dict } from '../common.ts';
import { accountKey } from '../codex/session.ts';
import { codexEnvironment, Host } from '../codex/host.ts';
import { Wire } from '../codex/wire.ts';
import { execute } from './codex-turn.ts';
import type { NativeIdentity, NativeMessage, NativeProvider, NativeThread } from './provider.ts';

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

// A separate app-server reports notLoaded even when another client has the
// rollout open for writing. Check the Linux writer handles again after resume.
// This is an observation about this host, never a lock on a remote filesystem.
export function writerState(paths: Set<string>, ownPid?: number) {
  const own = new Set<string>(),
    foreign = new Set<string>();
  let known = process.platform === 'linux' && !!process.getuid;
  if (known && paths.size) {
    const uid = process.getuid!();
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      const dir = '/proc/' + pid;
      try {
        if (statSync(dir).uid !== uid) continue;
        // Only native Codex hosts write rollouts. Ignore unrelated processes,
        // including login agents whose descriptors are intentionally private.
        if (Number(pid) !== ownPid && !/^codex(?:$|[-_])/i.test(readFileSync(dir + '/comm', 'utf8').trim()))
          continue;
        for (const fd of readdirSync(dir + '/fd')) {
          try {
            const file = readlinkSync(dir + '/fd/' + fd);
            if (!paths.has(file)) continue;
            const flags = readFileSync(dir + '/fdinfo/' + fd, 'utf8').match(/^flags:\s*([0-7]+)/m)?.[1];
            if (!flags) known = false;
            else if (parseInt(flags, 8) & 3) (Number(pid) === ownPid ? own : foreign).add(file);
          } catch (e) {
            if (!gone(e)) known = false;
          }
        }
      } catch (e) {
        if (!gone(e)) known = false;
      }
    }
  }
  return { own, foreign, known };
}
function gone(e: unknown) {
  return ['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '');
}

function rollout(t: Dict, home: string) {
  if (typeof t.path !== 'string' || typeof t.id !== 'string' || !/^[\w-]{1,100}$/.test(t.id)) return;
  const path = t.path;
  const part = relative(join(home, 'sessions'), path);
  if (part.startsWith('..' + sep) || isAbsolute(part) || !path.endsWith('-' + t.id + '.jsonl')) return;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.uid !== process.getuid!() || realpathSync(path) !== path) return;
    return { path, file: [stat.dev, stat.ino], stamp: [stat.size, stat.mtimeMs] };
  } catch {
    return;
  }
}

type Handler = (method: string, p: unknown, id?: number | string) => void;
type Entry = { thread: NativeThread; path: string; loaded: boolean };
function threadInfo(
  t: Dict,
  cwd: string,
  home: string,
  account: string,
  config: string,
  allowManaged = false,
) {
  if (
    t.cwd !== cwd ||
    !usable.has(String(t.source)) ||
    t.ephemeral ||
    t.parentThreadId ||
    t.attachedToThreadId ||
    t.agentRole ||
    t.agentNickname ||
    (!allowManaged && (t.originator === 'botmeld' || t.originator === 'botmeld-managed'))
  )
    return;
  const file = rollout(t, home);
  if (!file) return;
  const profile = digest([config, t.modelProvider, home, file.file, t.originator]);
  const state = object(t.status).type;
  const id = string(t.id);
  const text = String(t.name || t.preview || 'Codex')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  const model = typeof t.model === 'string' ? t.model : undefined;
  const item: NativeThread = {
    id,
    engine: 'codex',
    cwd,
    account,
    profile,
    title: text,
    model,
    updatedAt: Number(t.updatedAt) * 1000,
    version: digest([id, profile, file.stamp, model]),
    state: state === 'active' ? 'busy' : state === 'idle' ? 'idle' : 'unknown',
    features: {
      read: true,
      send: false,
      observe: true,
      interrupt: true,
      pause: false,
      takeover: false,
      convert: false,
      images: true,
    },
  };
  return { thread: item, path: file.path, loaded: state === 'active' || state === 'idle' };
}

function applyOwnership(items: Entry[], pid?: number) {
  const { known, foreign } = writerState(new Set(items.map((r) => r.path)), pid);
  for (const { thread, path } of items) {
    if (foreign.has(path) || thread.state === 'busy') {
      thread.state = 'busy';
      thread.reason = 'native_busy';
    } else if (known && thread.model) {
      thread.state = 'idle';
      thread.features.send = true;
      thread.features.convert = true;
      thread.features.takeover = true;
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

async function history(wire: Wire, id: string, before?: string) {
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
export function createCodexProvider(): NativeProvider {
  async function use<T>(
    cwd: string,
    fn: (ctx: {
      wire: Wire;
      host: Host;
      lookup: (id: string, managed?: boolean) => Promise<Entry>;
      parse: (raw: Dict) => Entry | undefined;
      handle: (cb: Handler, failed: () => void) => void;
    }) => Promise<T>,
  ) {
    if (realpathSync(cwd) !== cwd) throw changed();
    const env = codexEnvironment();
    const home = realpathSync(env.CODEX_HOME || join(homedir(), '.codex'));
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
      const account = await accountKey(wire);
      const config = digest(
        scope(object(await wire.request('config/read', { cwd, includeLayers: false })).config),
      );
      const parse = (t: Dict) => threadInfo(t, cwd, home, account, config);
      async function lookup(id: string, managed = false) {
        const info = object(await wire.request('thread/read', { threadId: id }));
        const entry = threadInfo(object(info.thread), cwd, home, account, config, managed);
        if (!entry || entry.thread.id !== id) throw new Fault('native_not_found', 404);
        applyOwnership([entry], host.child.pid);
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
  function verified(item: NativeThread, key: NativeIdentity) {
    if (
      key.engine !== 'codex' ||
      key.account !== item.account ||
      key.profile !== item.profile ||
      key.cwd !== item.cwd ||
      key.id !== item.id
    )
      throw changed();
  }
  return {
    engine: 'codex',
    inspectManaged: (cwd, id) => use(cwd, async ({ lookup }) => (await lookup(id, true)).thread),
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
            const item = parse(object(t));
            if (item) items.push(item);
          }
          if (!list.nextCursor) break;
          cursor = string(list.nextCursor);
        }
        applyOwnership(items);
        return items.map((r) => r.thread);
      }),
    read: (key, before) =>
      use(key.cwd, async ({ wire, lookup }) => {
        const { thread } = await lookup(key.id);
        verified(thread, key);
        return { thread, ...(await history(wire, key.id, before)) };
      }),
    run: (input) =>
      use(input.thread.cwd, async ({ wire, host, lookup, handle }) => {
        const key = input.thread;
        const { thread, path } = await lookup(key.id);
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
        const sandbox = object(resumed.sandbox);
        if (
          !['readOnly', 'workspaceWrite'].includes(String(sandbox.type)) ||
          (Array.isArray(sandbox.writableRoots) && sandbox.writableRoots.some((p) => p !== key.cwd))
        )
          throw new Fault('native_denied', 403);
        const owner = () => writerState(new Set([path]), host.child.pid);
        const { known, own, foreign } = owner();
        if (!known || !own.has(path) || foreign.has(path)) throw new Fault('native_busy', 409);
        const result = await execute(wire, input, handle);
        if (owner().foreign.size) return { status: 'uncertain', reason: 'native_conflict' } as const;
        return result;
      }),
  };
}
