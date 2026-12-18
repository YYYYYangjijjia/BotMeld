// Opt-in real CLI test. No socket, account, project or session is accepted as
// input. The only process this script stops is the dedicated host it starts.
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, rmSync, unlinkSync } from 'node:fs';
import { probeRoot } from './probe.ts';
import { join } from 'node:path';
import { codeOf, delay, Fault, object, record, string, type Dict } from '../src/common.ts';
import { codexEnvironment } from '../src/codex/host.ts';
import { createCodexProvider } from '../src/native/codex.ts';
import { privateEndpoint, withControlHost } from '../src/native/codex-socket.ts';
import type { NativeExecution, NativeThread, NativeTurn } from '../src/native/provider.ts';

if (process.platform !== 'linux' || process.argv.length !== 3 || process.argv[2] !== '--live')
  throw new Fault('explicit_live_opt_in_required');
process.umask(0o077);
const { root: dir, cleanup } = probeRoot('native-socket');
const cwd = join(dir, 'empty');
mkdirSync(cwd, { mode: 0o700 });
const path = join(dir, 'control');
const provider = createCodexProvider(path);
const host = spawn('codex', ['app-server', '--listen', 'unix://' + path], {
  env: codexEnvironment(),
  cwd,
  stdio: 'ignore',
});
let owned: string | undefined;
let startupFailed = false;
host.on('error', () => {
  startupFailed = true;
});
let endpoint: ReturnType<typeof privateEndpoint> | undefined;
const alive = () => !!host.pid && host.exitCode === null && host.signalCode === null;
function check(value: unknown, label: string): asserts value {
  if (!value) throw new Fault('failed_' + label);
}
async function until(condition: () => unknown, label: string, ms = 25000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    check(Date.now() < deadline, label);
    await delay(40);
  }
}
async function rejected(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    if (['native_control_changed', 'native_changed'].includes(codeOf(error))) return;
    throw error;
  }
  throw new Fault('stale_control_accepted');
}

async function run() {
  await until(() => startupFailed || !!lstatSync(path, { throwIfNoEntry: false }), 'socket', 8000);
  check(alive() && !startupFailed, 'private_host');
  endpoint = privateEndpoint(path);
  await withControlHost(path, async ({ pid, wire, listen }) => {
    check(pid === host.pid, 'same_host');
    const response = object(
      await wire.request('thread/start', { cwd, sandbox: 'read-only', approvalPolicy: 'never' }),
    );
    const t = object(response.thread);
    check(t.cwd === cwd && object(response.sandbox).type === 'readOnly', 'private_project');
    const threadId = string(t.id);
    owned = threadId;
    const ends = new Map<string, unknown>();
    const running = new Set<string>();
    listen(
      (method, data) => {
        if (!record(data) || data.threadId !== threadId) return;
        if (method === 'turn/completed' && record(data.turn))
          ends.set(string(data.turn.id), data.turn.status);
        if (method === 'item/started' && record(data.item) && data.item.type === 'commandExecution')
          running.add(string(data.turnId));
      },
      () => {},
    );
    const start = async (text: string) => {
      const data = object(
        await wire.request('turn/start', { threadId, input: [{ type: 'text', text }], effort: 'low' }),
      );
      return string(object(data.turn).id);
    };
    const id = await start(
      'For this isolated test run exactly one terminal command: sleep 10. Do not access any files or use other tools. Then reply OK.',
    );
    await until(() => running.has(id) || ends.has(id), 'tool');
    check(running.has(id) && !ends.has(id), 'active_command');
    const key = (await provider.scan(cwd)).find((a) => a.id === threadId);
    check(key && key.externalTurn === id && key.features.takeover, 'matching_candidate');
    const current = async () => {
      const { thread } = await provider.read(key);
      check(thread.version === key.version && thread.externalTurn === id, 'same_turn');
      return thread;
    };
    const take = async (thread: NativeThread) => {
      const controller = new AbortController();
      let received: NativeTurn | undefined,
        committed = false,
        sawTool = false;
      const input: NativeExecution = {
        thread,
        text: '',
        detach: controller.signal,
        commit: () => {
          committed = true;
        },
        started: (turn) => {
          received = turn;
        },
        output: (event) => {
          if (event.kind === 'tool' && event.state === 'running') sawTool = true;
        },
      };
      const done = provider.takeover!(input);
      const started = until(() => !!received, 'attached', 8000);
      await Promise.race([done, started]);
      check(committed && received?.id === id && received.interrupt && sawTool, 'observed_tool');
      return { done, controller, interrupt: received.interrupt };
    };
    const first = await take(await current());
    first.controller.abort();
    const detached = await first.done;
    check(detached.reason === 'native_detached' && !ends.has(id) && alive(), 'detached');
    await rejected(first.interrupt);
    const second = await take(await current());
    await second.interrupt();
    const result = await second.done;
    await until(() => ends.has(id), 'interruption');
    check(
      ends.get(id) === 'interrupted' &&
        (result.status === 'interrupted' || result.reason === 'native_active_tools'),
      'original_terminal',
    );
    let clear = false;
    for (let i = 0; i < 26 && !clear; i++) {
      const jobs = object(await wire.request('thread/backgroundTerminals/list', { threadId, limit: 8 }));
      clear = Array.isArray(jobs.data) && !jobs.data.length && !jobs.nextCursor;
      if (!clear) await delay(450);
    }
    check(clear, 'native_shell_exit');
    const next = await start('Reply OK. No tools or file access.');
    await rejected(second.interrupt);
    await rejected(() =>
      provider.takeover!({
        thread: key,
        text: '',
        commit: () => {
          throw new Fault('unsafe_takeover');
        },
        started: () => {},
        output: () => {},
      }),
    );
    await until(() => ends.has(next), 'next_turn');
    check(ends.get(next) === 'completed' && alive(), 'untouched_next_turn');
    console.log(
      JSON.stringify({
        sameHost: true,
        activeTool: true,
        detached: true,
        interrupt: result.status,
        reason: result.reason,
        nativeShellExited: true,
        lateControlRejected: true,
        nextCompleted: true,
      }),
    );
  });
  check(alive(), 'host_survives_disconnect');
}
try {
  await run();
} catch (error) {
  console.error(codeOf(error));
  process.exitCode = 1;
} finally {
  if (alive()) {
    host.kill('SIGTERM');
    await until(() => !alive(), 'exit', 3500).catch(() => {
      if (alive()) host.kill('SIGKILL');
    });
    await until(() => !alive(), 'closed', 2000);
  }
  if (endpoint && endpoint.path !== path) {
    const current = lstatSync(endpoint.path, { throwIfNoEntry: false });
    if (current?.isSocket() && current.dev === endpoint.dev && current.ino === endpoint.ino)
      unlinkSync(endpoint.path);
  }
  try {
    await cleanup([owned]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
