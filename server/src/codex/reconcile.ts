import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { digest, Fault, object, record, string, type Dict } from '../common.ts';
import { writerState } from '../native/codex.ts';
import { withControlHost, type ControlHost } from '../native/codex-socket.ts';
import { itemEvent, type EngineEvent } from './events.ts';
import { Host, type Launch } from './host.ts';
import { accountKey, initialize } from './session.ts';
import { Wire } from './wire.ts';

type Expected = { threadId: string; accountKey: string; clientId: string; nativeTurnId?: string };
export type NativeReceipt =
  | { status: 'unknown'; reason: string }
  | {
      status: 'running' | 'completed' | 'interrupted' | 'failed';
      nativeTurnId: string;
      events: EngineEvent[];
      unsafe: boolean;
    };
const unknown = (reason = 'native_unverified'): NativeReceipt => ({ status: 'unknown', reason });
const changed = () => new Fault('native_changed', 409);
const unverified = () => new Fault('native_unverified', 409);
const conflict = () => new Fault('native_conflict', 409);

function directory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || realpathSync(path) !== path) throw changed();
  return [stat.dev, stat.ino];
}

// A configured socket may belong to a different Codex instance. Reading the
// same JSONL is insufficient: only a verified writer knows a live turn's state.
function ownerOf(thread: Dict, launch: Launch, host: ControlHost) {
  host.check();
  const env = launch.env ?? process.env;
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
  const path = thread.path;
  if (!home || !isAbsolute(home) || typeof path !== 'string') throw unverified();
  const part = relative(join(realpathSync(home), 'sessions'), path);
  if (isAbsolute(part) || part.startsWith('..' + sep) || !path.endsWith('-' + thread.id + '.jsonl'))
    throw unverified();
  const file = lstatSync(path);
  if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid?.() || realpathSync(path) !== path)
    throw unverified();
  const writers = writerState(new Set([path]), host.pid);
  if (!writers.known || !writers.own.has(path) || writers.foreign.has(path)) throw unverified();
  return [file.dev, file.ino];
}

async function binding(wire: Wire, launch: Launch, key: Expected, host?: ControlHost) {
  if ((await accountKey(wire)) !== key.accountKey) throw new Fault('profile_changed', 409);
  const result = object(
    await wire.request('thread/read', { threadId: key.threadId, includeTurns: false }, 3000),
  );
  const thread = object(result.thread);
  if (
    thread.id !== key.threadId ||
    thread.cwd !== launch.cwd ||
    thread.ephemeral ||
    thread.parentThreadId ||
    thread.attachedToThreadId ||
    thread.agentRole ||
    thread.agentNickname
  )
    throw changed();
  const file = host && ownerOf(thread, launch, host);
  if (!host && typeof thread.path === 'string') {
    const writers = writerState(new Set([thread.path]));
    if (!writers.known || writers.foreign.has(thread.path)) throw unverified();
  }
  const state = object(thread.status);
  if (!['idle', 'active', 'notLoaded'].includes(String(state.type))) throw unverified();
  return {
    identity: digest([
      directory(launch.cwd),
      thread.path,
      file,
      thread.sessionId,
      thread.originator,
      host ? null : thread.updatedAt,
    ]),
    state,
  };
}

// No timestamps, titles, text or "latest turn" fallback. A client ID belongs
// to the specific input version (including steer), never to every input in
// that turn. Incomplete/ambiguous history cannot authorize a retry.
async function findTurn(wire: Wire, key: Expected) {
  let cursor: string | undefined;
  let found: Dict | undefined;
  let latest: string | undefined;
  const seen = new Set<string>();
  for (let n = 0; n < 32; n++) {
    const page = object(
      await wire.request(
        'thread/turns/list',
        {
          threadId: key.threadId,
          limit: 8,
          sortDirection: 'desc',
          itemsView: 'full',
          cursor,
        },
        3000,
      ),
    );
    if (!Array.isArray(page.data)) throw unverified();
    for (const raw of page.data) {
      const turn = object(raw);
      const id = string(turn.id);
      latest ??= id;
      if (!Array.isArray(turn.items) || (turn.itemsView !== undefined && turn.itemsView !== 'full'))
        throw unverified();
      const clients = turn.items.filter((i) => record(i) && i.type === 'userMessage' && i.clientId != null);
      const matches = clients.filter((i) => i.clientId === key.clientId).length;
      if (!matches && key.nativeTurnId !== id) continue;
      if (
        found ||
        matches > 1 ||
        (key.nativeTurnId && key.nativeTurnId !== id) ||
        (!matches && clients.length)
      )
        throw conflict();
      found = turn;
    }
    // The bound native turn ID is already the thread's immutable primary
    // key. A client-only match must be checked across the whole history.
    if (page.nextCursor == null || (key.nativeTurnId && found)) return { found, latest };
    cursor = string(page.nextCursor);
    if (seen.has(cursor)) throw unverified();
    seen.add(cursor);
  }
  throw unverified();
}

const passive = new Set(['reasoning', 'plan', 'hookPrompt', 'contextCompaction', 'imageView', 'webSearch']);
const ended = new Set(['completed', 'failed', 'declined', 'interrupted', 'cancelled']);
function project(
  key: Expected,
  turn: Dict,
  latest: string | undefined,
  state: Dict,
  live: boolean,
): NativeReceipt {
  const nativeTurnId = string(turn.id);
  const status = turn.status === 'inProgress' ? 'running' : turn.status;
  if (status !== 'completed' && status !== 'failed' && status !== 'interrupted' && status !== 'running')
    return unknown();
  if (
    status === 'running' &&
    (turn.status !== 'inProgress' || !live || state.type !== 'active' || latest !== nativeTurnId)
  )
    return unknown();
  if (
    status === 'completed' &&
    (turn.error != null || (turn.completedAt !== undefined && !Number.isFinite(turn.completedAt)))
  )
    return unknown();
  let unsafe = status !== 'completed' || state.type === 'active';
  const events: EngineEvent[] = [];
  const ids = new Set<string>();
  for (const value of turn.items as unknown[]) {
    const item = object(value);
    const id = string(item.id);
    if (ids.has(id)) throw conflict();
    ids.add(id);
    const kind = string(item.type);
    const params = { threadId: key.threadId, turnId: nativeTurnId, item };
    if (kind === 'userMessage') {
      if (item.clientId === key.clientId)
        events.push({ type: 'input.observed', turnId: nativeTurnId, itemId: id, clientId: key.clientId });
      continue;
    }
    if (kind === 'agentMessage') {
      if (item.delivery === 'async' || (Array.isArray(item.questions) && item.questions.length)) {
        unsafe = true;
        continue; // A lost question/approval cannot be answered by replay.
      }
      if (typeof item.text !== 'string') throw unverified();
      if (status === 'completed' && item.text) {
        const event = itemEvent(params, false);
        if (event?.type === 'message.completed') events.push(event);
      }
      continue;
    }
    if (passive.has(kind)) continue;
    // Never infer a completed child from a completed launch RPC. The journal
    // alone cannot identify detached terminals, unresolved tools or decisions.
    if (!ended.has(String(item.status))) {
      unsafe = true;
      continue;
    }
    const event = itemEvent(params, false);
    if (event?.type !== 'tool.completed') {
      unsafe = true;
      continue;
    }
    events.push(event);
    if (
      item.status !== 'completed' ||
      !(
        (kind === 'commandExecution' && item.exitCode === 0) ||
        kind === 'fileChange' ||
        (kind === 'dynamicToolCall' &&
          item.success === true &&
          typeof item.tool === 'string' &&
          !['botmeld_ask', 'botmeld_consult'].includes(item.tool)) ||
        (kind === 'mcpToolCall' && item.readOnlyHint === true && item.error == null && item.result != null)
      )
    )
      unsafe = true;
  }
  return { status, nativeTurnId, events, unsafe };
}

async function inspect(
  wire: Wire,
  launch: Launch,
  key: Expected,
  initial: Awaited<ReturnType<typeof binding>>,
  host?: ControlHost,
) {
  const { found, latest } = await findTurn(wire, key);
  if (!found) return unknown();
  const current = await binding(wire, launch, key, host);
  if (current.identity !== initial.identity || current.state.type !== initial.state.type) throw changed();
  if (host && found.status === 'inProgress') {
    // The previous turn could have ended and a new one started while the
    // client-only lookup was walking pages. Never adopt the new active ID.
    const page = object(
      await wire.request(
        'thread/turns/list',
        {
          threadId: key.threadId,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'notLoaded',
        },
        2000,
      ),
    );
    const tail = Array.isArray(page.data) && page.data[0];
    if (!record(tail) || tail.id !== found.id || tail.status !== 'inProgress') throw changed();
    host.check();
  }
  return project(key, found, latest, current.state, !!host);
}

// This path performs no thread/start, resume, subscription, approval, or
// delivery. Failure to find the input is indistinguishable from a lost receipt.
export async function reconcileCodex(
  launch: Launch,
  expected: Expected,
  socket?: string,
): Promise<NativeReceipt> {
  try {
    if (!expected.accountKey || !expected.clientId || !expected.threadId || expected.nativeTurnId === '')
      return unknown();
    const cwd = digest(directory(launch.cwd));
    const checkDirectory = () => {
      if (digest(directory(launch.cwd)) !== cwd) throw changed();
    };
    if (socket) {
      let matched = false;
      try {
        return await withControlHost(
          socket,
          async (host) => {
            const initial = await binding(host.wire, launch, expected, host);
            matched = true;
            checkDirectory();
            return inspect(host.wire, launch, expected, initial, host);
          },
          AbortSignal.timeout(5500),
        );
      } catch (e) {
        if (matched) throw e;
        // Absent/unrelated sockets do not prevent a read of the local journal.
      }
    }
    checkDirectory();
    if (
      launch.args.some((a, i) =>
        a === '--listen'
          ? launch.args[i + 1] !== 'stdio://'
          : a.startsWith('--listen=') && a !== '--listen=stdio://',
      )
    )
      return unknown();
    const host = new Host(launch);
    const wire = new Wire(
      host.child,
      () => {},
      () => {},
    );
    const deadline = setTimeout(() => wire.end(), 8000);
    try {
      await initialize(wire);
      const initial = await binding(wire, launch, expected);
      checkDirectory();
      return await inspect(wire, launch, expected, initial);
    } finally {
      clearTimeout(deadline);
      wire.end();
      await host.close();
    }
  } catch (e) {
    if (
      e instanceof Fault &&
      ['native_conflict', 'native_changed', 'native_unverified', 'profile_changed'].includes(e.code)
    )
      return unknown(e.code);
    return unknown('native_unavailable');
  }
}
