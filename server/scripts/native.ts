// Opt-in live integration probe. It accepts no target path, account or thread
// argument. Only its own two freshly created private threads may be modified.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeOf, digest, delay, Fault, object, string, record, type Dict } from '../src/common.ts';
import { Host, codexEnvironment, localCodex } from '../src/codex/host.ts';
import { Wire } from '../src/codex/wire.ts';
import { listen } from '../src/http.ts';
import { createCodexProvider } from '../src/native/codex.ts';
import { bindingKey } from '../src/native/journal.ts';
import type { NativePage, NativeRow } from '../src/native/contracts.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

if (process.argv.length !== 3 || process.argv[2] !== '--live')
  throw new Fault('explicit_live_opt_in_required');
process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), 'botmeld-native-'));
const work = join(root, 'work');
mkdirSync(work, { mode: 0o700 });
const options = { launch: localCodex(work), nativeProviders: [createCodexProvider()], harness: {} };
const path = join(root, 'native.sqlite');
const token = randomBytes(32).toString('hex');
const projectId = 'privateprobe';
const ids = new Set<string>();
// Observe the RPC boundary without changing the requests. Query discovery only
// after the engine's terminal event so an initial, partial catalogue cannot
// be confused with the effective environment after native plugins load.
const snapshots = new Map<string, Awaited<ReturnType<typeof environment>>>();
let observe = false;
const original = Wire.prototype.request;
Wire.prototype.request = async function (method, params, timeout) {
  if (observe && method === 'thread/start') throw new Fault('unexpected_fork');
  const direct = observe && ids.has(String(params.threadId));
  if (direct && (method === 'thread/resume' || method === 'turn/start')) {
    const permitted = method === 'thread/resume' ? ['threadId', 'excludeTurns'] : ['threadId', 'input'];
    check(
      Object.keys(params).every((k) => permitted.includes(k)),
      'injected_arguments',
    );
  }
  const result = await original.call(this, method, params, timeout);
  if (direct && method === 'thread/resume') opened.set(this, object(result));
  if (direct && method === 'thread/backgroundTerminals/list' && opened.has(this)) {
    snapshots.set(String(params.threadId), await environment(this, opened.get(this)!));
    opened.delete(this);
  }
  return result;
};
const opened = new WeakMap<Wire, Dict>();
async function open() {
  const store = new Store(path, workspaceKey(options));
  const app = new Runtime(store, options);
  const service = await listen(app, { token });
  const url = 'http://127.0.0.1:' + service.port + '/v1/native';
  return {
    app,
    async request(input: Dict) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, projectId }),
      });
      const page = (await res.json()) as NativePage & { error: string };
      if (!res.ok) throw new Fault(page.error, res.status);
      return page;
    },
    close: async () => {
      await service.close();
      store.close();
    },
  };
}
function check(v: unknown, what: string): asserts v {
  if (!v) throw new Fault('failed_' + what);
}
const cmd = () => randomBytes(12).toString('hex');
let service = await open();
const cwd = () => {
  const dir = service.app.work.files.workspace({ kind: 'project', id: projectId });
  check(dir.startsWith(root + '/'), 'scope');
  return dir;
};
async function personal<T>(fn: (rpc: Wire, events: Dict[]) => Promise<T>) {
  const host = new Host({
    cwd: cwd(),
    bin: 'codex',
    args: ['app-server', '--stdio'],
    env: codexEnvironment(),
  });
  const events: Dict[] = [];
  const rpc: Wire = new Wire(
    host.child,
    (method, p, id) => {
      if (id !== undefined) return rpc.decline(id);
      if (record(p) && ids.has(String(p.threadId)) && method === 'turn/completed')
        events.push(object(p.turn));
    },
    () => {},
  );
  try {
    await rpc.request('initialize', {
      clientInfo: { name: 'personal_test', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    rpc.notify('initialized');
    return await fn(rpc, events);
  } finally {
    await host.close();
  }
}
async function spin<T>(name: string, fn: () => Promise<T | undefined>) {
  const until = Date.now() + 100000;
  while (Date.now() < until) {
    const value = await fn();
    if (value) return value;
    await delay(80);
  }
  throw new Fault('timeout_' + name);
}
async function environment(w: Wire, reply: Dict) {
  const skills = object(await w.request('skills/list', { cwds: [cwd()] }));
  const servers = object(await w.request('mcpServerStatus/list', { limit: 100 }));
  const names = (x: unknown) =>
    Array.isArray(x)
      ? x
          .filter(record)
          .map((t) => [t.name, t.enabled])
          .sort()
      : [];
  const tools = Array.isArray(servers.data)
    ? servers.data
        .filter(record)
        .map((s) => [s.name, Object.keys(object(s.tools ?? {})).sort()])
        .sort()
    : [];
  const list = names(object((skills.data as Dict[])[0]).skills);
  return {
    model: reply.model,
    approval: reply.approvalPolicy,
    sandbox: digest(reply.sandbox),
    skills: digest(list),
    tools: digest(tools),
    skillCount: list.length,
    serverCount: tools.length,
  };
}
async function nativeTurn(w: Wire, events: Dict[], tid: string, msg: string) {
  check(ids.has(tid), 'owned');
  const sent = object(await w.request('turn/start', { threadId: tid, input: [{ type: 'text', text: msg }] }));
  const turn = await spin('personal', async () => events.find((t) => t.id === object(sent.turn).id));
  check(turn.status === 'completed', 'personal_terminal');
}
async function create() {
  return personal(async (w, events) => {
    const initial = object(await w.request('thread/start', { cwd: cwd() }));
    const t = object(initial.thread);
    check(t.cwd === cwd(), 'new_cwd');
    const id = string(t.id);
    check(!ids.has(id), 'new_thread');
    ids.add(id);
    const marker = cmd().slice(0, 10);
    await nativeTurn(w, events, id, 'Reply only with ' + marker + '. Do not use tools.');
    const env = await environment(w, initial);
    return { id, key: bindingKey(projectId, { engine: 'codex', id }), marker, env };
  });
}
const read = (key: string) => service.request({ kind: 'read', key });
const status = async (key: string) => (await service.request({ kind: 'status', key })).items[0]!;
async function edit(row: NativeRow, kind: string, extra: Dict = {}) {
  const page = await service.request({
    kind,
    commandId: cmd(),
    key: row.key,
    version: row.version,
    ...extra,
  });
  return page.items[0]!;
}
const complete = (key: string) =>
  spin('terminal', async () => {
    const r = await status(key);
    return r.run?.endedAt ? r : undefined;
  });
try {
  const receipt = service.app.work.command({
    sessionId: 'human',
    id: 'begin',
    kind: 'project',
    name: 'Probe',
    projectId,
  });
  const a = await create(),
    b = await create();
  const page = await service.request({ kind: 'list' });
  check(!page.issues?.length && page.items.length === 2, 'scope_discovery');
  const grant = async (key: string) => {
    const row = page.items.find((v) => v.key === key);
    check(row && !row.linked, 'candidate');
    const link = await edit(row, 'link');
    check(!link.writable && link.features.send && !link.features.pause, 'capabilities');
    return edit(link, 'grant', { writable: true, allowedBots: [receipt.memberId] });
  };
  observe = true;
  const A = await edit(await grant(a.key), 'claim'),
    B = await grant(b.key);
  console.log('PASS two private native threads, read-only linkage and explicit write grants');
  await edit(A, 'send', {
    text: 'Use only the shell for the single foreground command sleep 35, then say done. Do not change any files.',
  });
  const running = await spin('native_tool', async () => {
    const r = await status(a.key);
    if (r.run?.endedAt) throw new Fault(r.run.reason ?? 'missing_tool');
    return r.run?.tools?.some((t) => t.state === 'running') ? r : undefined;
  });
  const msg = '  Repeat just your previous answer exactly.\nDo not use any tools.  ';
  const message = { kind: 'send', key: b.key, version: B.version, text: msg, commandId: cmd() };
  await service.request(message);
  const concurrent = await spin('concurrency', async () => {
    const r = await status(b.key);
    if (r.run?.endedAt) throw new Fault(r.run.reason ?? 'concurrency');
    return r.run?.phase === 'running' ? r : undefined;
  });
  const target = { runId: running.run!.id, turnId: running.run!.turnId, control: running.run!.control };
  const stop = await edit(running, 'interrupt', target);
  check(stop.run?.phase === 'interrupting', 'interrupt_receipt');
  const duplicate = await service.request(message);
  check(duplicate.items[0]?.run?.id === concurrent.run?.id, 'reconnect_duplicate');
  const [ended, other] = await Promise.all([complete(a.key), complete(b.key)]);
  check(ended.run?.phase === 'interrupted' && other.run?.phase === 'completed', 'separate_interrupt');
  const first = await read(a.key),
    second = await read(b.key);
  check(second.messages?.filter((m) => m.text === msg).length === 1, 'exact_body');
  check(second.messages?.at(-1)?.text.includes(b.marker), 'native_context');
  console.log(
    'PASS independent interrupt with tool completion, preserved whitespace, reconnect deduplication',
  );
  await edit(first.items[0]!, 'send', { text: 'Reply just resumed without tools.' });
  const next = await spin('next', async () => {
    const r = await status(a.key);
    return r.run?.received ? r : undefined;
  });
  let stale = false;
  try {
    await edit(next, 'interrupt', target);
  } catch (e) {
    stale = codeOf(e) === 'native_control_changed';
  }
  check(stale && (await complete(a.key)).run?.phase === 'completed', 'late_interrupt');
  await edit((await read(a.key)).items[0]!, 'release');
  observe = false;
  await service.close();
  service = await open();
  check((await status(a.key)).controller === 'none', 'restart');
  await personal(async (w, events) => {
    const resumed = object(await w.request('thread/resume', { threadId: a.id, excludeTurns: true }));
    check(object(resumed.thread).id === a.id && resumed.cwd === cwd(), 'same_thread');
    await nativeTurn(w, events, a.id, 'Reply with only handback. No tools.');
    const env = await environment(w, resumed);
    const diffs = Object.entries(env)
      .filter(([k, v]) => a.env[k as keyof typeof env] !== v)
      .map(([k]) => k);
    if (diffs.length)
      console.log(
        'Environment delta',
        diffs,
        'Counts',
        a.env.skillCount,
        env.skillCount,
        a.env.serverCount,
        env.serverCount,
      );
    check(digest(env) === digest(a.env), 'environment');
    check(
      digest(a.env) === digest(snapshots.get(a.id)) && digest(b.env) === digest(snapshots.get(b.id)),
      'direct_environment',
    );
    console.log(
      'PASS exact handback after restart, original model, sandbox, approval mode, skills and MCP catalogue',
      env.skillCount,
      env.serverCount,
    );
  });
  check((await read(a.key)).messages?.at(-1)?.text.includes('handback'), 'native_to_managed_reader');
  console.log('PASS stale interrupt rejected and native-side continuation visible');
  const row = (await read(b.key)).items[0]!;
  const conversion = await service.request({
    kind: 'convert',
    commandId: cmd(),
    key: b.key,
    version: row.version,
    name: 'Probe',
    confirm: true,
  });
  const sessionId = conversion.convertedSession;
  check(sessionId, 'converted');
  async function managedTurn(text: string, word: string) {
    const n = service.app.messages.page(sessionId!).messages.length;
    await service.app.command({ kind: 'message', id: cmd(), sessionId: sessionId!, text });
    await spin('managed', async () => {
      const state = service.app.work.ledger.state(sessionId!);
      if (state?.review) throw new Fault(state.review.reason);
      if (state?.active || state?.queue.length) return;
      check(state?.binding?.nativeId === b.id, 'managed_same');
      const answers = service.app.messages
        .page(sessionId!)
        .messages.slice(n)
        .filter((m) => m.direction === 'out');
      if (!answers.length) return;
      check(
        answers.some((m) => m.text.includes(word)),
        'continued_history',
      );
      return true;
    });
  }
  await managedTurn('Reply with only the exact marker in your previous answer. Do not use tools.', b.marker);
  const managed = await status(b.key);
  const returned = await edit(managed, 'release');
  const marker = cmd().slice(0, 9);
  check(returned.managed?.command?.includes(b.id), 'command');
  await personal(async (w, events) => {
    const opened = object(await w.request('thread/resume', { threadId: b.id, excludeTurns: true }));
    check(object(opened.thread).id === b.id, 'managed_native');
    await nativeTurn(w, events, b.id, 'Reply only with ' + marker + '. No tools.');
    let refused = false;
    try {
      await edit(returned, 'claim');
    } catch (e) {
      refused = codeOf(e) === 'native_busy';
    }
    check(refused, 'concurrent_owner');
  });
  await edit(returned, 'claim');
  await managedTurn('Reply only with the exact marker in your most recent answer. Do not use tools.', marker);
  const last = await status(b.key);
  await edit(last, 'release');
  console.log(
    'PASS managed conversion, external handover, owner collision, reclaim and exact native context',
  );
} catch (e) {
  console.error('FAIL', codeOf(e));
  process.exitCode = 1;
} finally {
  try {
    await personal(async (w) => {
      for (const threadId of ids) {
        const thread = object(object(await w.request('thread/read', { threadId })).thread);
        if (thread.id === threadId && thread.cwd === cwd()) await w.request('thread/archive', { threadId });
      }
    });
  } catch {
    console.warn('Could not archive one or more isolated test threads');
  }
  await service.close();
  Wire.prototype.request = original;
  rmSync(root, { recursive: true, force: true });
}
