import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Wire } from '../codex/wire.ts';
import { digest, Fault, object, record } from '../common.ts';
import {
  bound,
  directory,
  finish,
  launchPersonal,
  nativeId,
  page,
  personalEnv,
  stamp,
  worktree,
  type PersonalCLI,
} from './personal.ts';
import type { NativeIdentity, NativeMessage, NativeProvider, NativeThread } from './provider.ts';

const engine = 'antigravity';

// session/load emits *both* private reasoning and visible text, without stable
// message ids. Only the visible blocks are eligible for a native history page.
function replay(id: string) {
  const messages: NativeMessage[] = [];
  let size = 0;
  function accept(params: unknown) {
    if (!record(params) || params.sessionId !== id || !record(params.update)) return;
    const u = params.update;
    const role =
      u.sessionUpdate === 'user_message_chunk'
        ? 'user'
        : u.sessionUpdate === 'agent_message_chunk'
          ? 'assistant'
          : null;
    if (!role || !record(u.content) || u.content.type !== 'text' || typeof u.content.text !== 'string')
      return;
    const text = u.content.text;
    size += Buffer.byteLength(text);
    if (size > 16 * 1024 * 1024 || messages.length >= 50000) throw new Fault('native_unsupported', 409);
    if (text) messages.push({ id: digest([id, messages.length, role, text]), role, text });
  }
  return { messages, accept };
}

function environment(env: NodeJS.ProcessEnv, cwd: string, version: string) {
  const home = env.HOME!;
  const config = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'antigravity');
  const root = join(home, '.gemini', 'antigravity-cli');
  const store = join(root, 'conversations');
  // ACP 1.5.20 exposes the tier, not an account ID. Bind read access to
  // the sign-in scope's file identity, without opening the login file.
  const account = digest([directory(config), stamp(join(config, 'credential-user-scope'), true)]);
  const profile = digest([
    engine,
    version,
    directory(store),
    worktree(cwd),
    stamp(join(root, 'settings.json')),
    stamp(join(home, '.gemini', 'config', 'settings.json')),
  ]);
  return { profile, account, store };
}

async function query(options: PersonalCLI, cwd: string, key?: NativeIdentity, locateId?: string) {
  directory(cwd);
  const env = personalEnv(options);
  const home = env.HOME!;
  // Do not start a CLI with explicit session hooks merely to show a preview.
  if (
    existsSync(join(cwd, '.agents', 'hooks.json')) ||
    existsSync(join(home, '.gemini', 'config', 'hooks.json'))
  )
    throw new Fault('native_unverified', 409);
  const proc = launchPersonal(options.bin ?? 'agy', ['acp', '--stdio', '--process-per-session'], cwd, env);
  let history: ReturnType<typeof replay> | undefined;
  const wire = new Wire(
    proc,
    (method, params, id) => {
      if (id !== undefined) wire.decline(id);
      else if (method === 'session/update') history?.accept(params);
    },
    () => {},
  );
  try {
    const init = object(await wire.request('initialize', { protocolVersion: 1, clientCapabilities: {} }));
    const info = object(init.agentInfo);
    const caps = object(init.agentCapabilities);
    if (
      init.protocolVersion !== 1 ||
      info.name !== 'Antigravity ACP Server' ||
      typeof info.version !== 'string' ||
      !record(caps.sessionCapabilities) ||
      !caps.sessionCapabilities.list
    )
      throw new Fault('native_unsupported', 409);
    const { account, profile, store } = environment(env, cwd, info.version);
    const found = new Map<string, NativeThread>();
    let cursor: string | undefined;
    for (let i = 0; i < 8; i++) {
      // agy 1.5.20 can return other workspaces even when cwd is supplied.
      const data = object(await wire.request('session/list', { cwd, cursor }));
      if (!Array.isArray(data.sessions)) throw new Fault('native_unsupported', 409);
      for (const s of data.sessions) {
        if (
          !record(s) ||
          (locateId ? s.sessionId !== locateId || typeof s.cwd !== 'string' : s.cwd !== cwd) ||
          typeof s.sessionId !== 'string' ||
          !nativeId.test(s.sessionId) ||
          (key && s.sessionId !== key.id) ||
          typeof s.updatedAt !== 'string'
        )
          continue;
        const id = s.sessionId,
          updatedAt = Date.parse(s.updatedAt);
        if (!Number.isFinite(updatedAt)) continue;
        // Old extension-only sessions are imported on load. Never trigger
        // that migration from a read operation.
        const db = join(store, id + '.db');
        const state = stamp(db);
        if (!state) continue;
        const read = caps.loadSession === true;
        found.set(id, {
          engine,
          cwd: locateId ? String(s.cwd) : cwd,
          fileIdentity: digest(state.slice(0, 2)),
          id,
          account,
          profile,
          updatedAt,
          title: (typeof s.title === 'string' ? s.title.trim().slice(0, 120) : '') || 'Antigravity CLI',
          version: digest([account, profile, id, state, updatedAt]),
          state: 'unknown',
          features: {
            read,
            send: false,
            observe: read,
            interrupt: false,
            takeover: false,
            pause: false,
            convert: false,
          },
          reason: read ? 'native_unverified' : 'native_unsupported',
        });
      }
      if (
        (key && found.has(key.id)) ||
        (locateId && found.has(locateId)) ||
        (!key && found.size >= 100) ||
        typeof data.nextCursor !== 'string' ||
        !data.nextCursor ||
        data.nextCursor === cursor
      )
        break;
      cursor = data.nextCursor;
    }
    const threads = [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!key) return { threads: threads.slice(0, 100), messages: [] };
    const thread = found.get(key.id);
    if (!thread) throw new Fault('native_not_found', 404);
    bound(key, thread);
    if (!thread.features.read) throw new Fault('native_unsupported', 409);
    history = replay(thread.id);
    const result = object(await wire.request('session/load', { sessionId: thread.id, cwd, mcpServers: [] }));
    const messages = history.messages;
    history = undefined;
    const after = environment(env, cwd, info.version);
    if (
      result.sessionId !== thread.id ||
      after.account !== account ||
      after.profile !== profile ||
      digest([account, profile, thread.id, stamp(join(store, thread.id + '.db')), thread.updatedAt]) !==
        thread.version
    )
      throw new Fault('native_changed', 409);
    if (Array.isArray(result.configOptions)) {
      const model = result.configOptions.find((m: unknown) => record(m) && m.id === 'model');
      if (record(model) && typeof model.currentValue === 'string')
        thread.model = model.currentValue.slice(0, 120);
    }
    return { threads, messages };
  } catch (error) {
    if (error instanceof Fault && error.code.startsWith('native_')) throw error;
    throw new Fault('native_unavailable', 503);
  } finally {
    wire.end();
    await finish(proc);
  }
}

// Two live agy processes both resumed the same native ID in testing. A
// successful resume is not evidence of exclusive ownership. Do not send.
export function createAntigravityProvider(options: PersonalCLI = {}): NativeProvider {
  return {
    engine,
    async locate(cwd, id, allow) {
      const [candidate] = (await query(options, cwd, undefined, id)).threads;
      if (!candidate) throw new Fault('native_not_found', 404);
      allow(candidate.cwd);
      const [t] =
        candidate.cwd === cwd ? [candidate] : (await query(options, candidate.cwd, undefined, id)).threads;
      if (
        !t ||
        t.cwd !== candidate.cwd ||
        t.account !== candidate.account ||
        t.fileIdentity !== candidate.fileIdentity
      )
        throw new Fault('native_changed', 409);
      return t;
    },
    async inspectReadOnly(key) {
      const [thread] = (await query(options, key.cwd, undefined, key.id)).threads;
      if (!thread) throw new Fault('native_not_found', 404);
      bound(key, thread);
      return thread;
    },
    async scan(cwd) {
      return (await query(options, cwd)).threads;
    },
    async read(key, before) {
      if (key.engine !== engine || !nativeId.test(key.id)) throw new Fault('native_not_found', 404);
      const { threads, messages } = await query(options, key.cwd, key);
      return page(threads[0]!, messages, before);
    },
  };
}
