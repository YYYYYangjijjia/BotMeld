// Opt-in, real Codex. The probe creates its own empty workspace, database,
// thread and daemon, never accepts an existing path or resumes a user thread.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { codeOf, delay, Fault, object, record, string } from '../src/common.ts';
import { codexEnvironment, localCodex } from '../src/codex/host.ts';
import { nativeLimits } from '../src/harness.ts';
import { withControlHost } from '../src/native/codex-socket.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { probeRoot } from './probe.ts';

if (process.platform !== 'linux' || process.argv.length !== 3 || process.argv[2] !== '--live')
  throw new Fault('explicit_live_opt_in_required');
process.umask(0o077);
const { root, cleanup } = probeRoot('recovery');
const cwd = join(root, 'work');
mkdirSync(cwd);
const socket = join(root, 'peer');
const memberId = 'probe';
const options = {
  autoRegister: true,
  launch: localCodex(cwd),
  harness: nativeLimits({}),
  idleMs: { bot: 1 },
  sharedCodex: { socket, memberId, workspaceWrite: true },
};
const restart = () => new Runtime(new Store(join(root, 'test.sqlite'), workspaceKey(options)), options);
let service = restart();
let peer: ChildProcess | undefined;
let threadId: string | undefined;
const state = () => service.store.sessions()[0]!;
const snapshot = () => service.snapshot().sessions[0]!;
const send = (id: string, text: string) =>
  service.command({ kind: 'message', id, text, sessionId: memberId });
const idle = () => !state().active && !state().queue.length && !state().review && !state().recovery;
function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Fault('failed_' + label);
}
async function until(condition: () => unknown, label: string, ms = 60000) {
  const end = Date.now() + ms;
  while (!condition()) {
    check(Date.now() < end, label);
    await delay(30);
  }
}
async function reopen() {
  await service.shutdown();
  service.store.close();
  service = restart();
}

async function run() {
  const verifyProfile = async (phase: string, original: string) => {
    const name = 'Test' + randomBytes(4).toString('hex');
    const title = 'Role' + randomBytes(4).toString('hex');
    const code = 'Code' + randomBytes(4).toString('hex');
    service.work.command({
      sessionId: memberId, kind: 'profile', id: 'profile_' + phase, name, title,
      instructions: 'Your personal test code is ' + code + '.',
    });
    await send('identity_' + phase,
      'No tools. Give only your current BotMeld name, role title and personal test code as three strings.');
    await until(idle, 'profile_' + phase);
    const text = service.messages.page(memberId).messages.at(-1)?.text ?? '';
    check(state().binding?.nativeId === original && [name, title, code].every(value => text.includes(value)),
      'updated_profile_' + phase);
    console.log('PASS  current profile on original thread', phase);
  };
  const marker = randomBytes(6).toString('hex');
  const prompt = 'No tools. Reply with only the first hexadecimal identifier I asked you to remember.';
  await send('first', 'No tools. Remember this hexadecimal identifier and reply only with it: ' + marker);
  await until(idle, 'first');
  const id = string(state().binding?.nativeId);
  threadId = id;
  const dir = service.work.files.workspace(service.work.ledger.actor(memberId)!.scope);
  check(dir.startsWith(cwd + sep), 'isolated');
  await delay(150);
  await service.sweep();
  check(!snapshot().loaded, 'idle_release');
  await reopen();
  await send('second', prompt);
  await until(idle, 'cold');
  const answer = () => service.messages.page(memberId).messages.at(-1)?.text.includes(marker);
  check(answer() && state().binding?.nativeId === id, 'cold_context');
  await verifyProfile('independent', id);
  await delay(150);
  await service.sweep();
  check(!snapshot().loaded, 'second_release');
  console.log('PASS  idle, restart, original session and context');
  peer = spawn('codex', ['app-server', '--listen', 'unix://' + socket], {
    cwd: dir,
    stdio: 'ignore',
    env: codexEnvironment(),
  });
  let failure = false;
  peer.once('error', () => {
    failure = true;
  });
  await until(() => failure || existsSync(socket), 'socket', 6000);
  check(!failure, 'peer_launch');
  // BotMeld first. A second client must be able to open the exact same
  // session without waiting for idle reclamation.
  await send('before_peer', prompt);
  await until(idle, 'bot_first');
  check(snapshot().shared && !snapshot().sharedReadOnly && answer(), 'bot_first_context');
  await withControlHost(socket, async ({ pid, wire, listen }) => {
    check(peer?.pid === pid, 'peer_identity');
    const attached = object(await wire.request('thread/resume', { threadId: id, excludeTurns: true }));
    check(object(attached.thread).id === id && object(attached.thread).cwd === dir, 'peer_thread');
    const policy = object(attached.sandbox);
    check(
      policy.type === 'workspaceWrite' &&
        policy.networkAccess === false &&
        policy.excludeSlashTmp === true &&
        policy.excludeTmpdirEnvVar === true &&
        Array.isArray(policy.writableRoots) &&
        policy.writableRoots.every((root) => root === dir) &&
        Array.isArray(attached.runtimeWorkspaceRoots) &&
        attached.runtimeWorkspaceRoots.length === 1 &&
        attached.runtimeWorkspaceRoots[0] === dir,
      'isolated_policy',
    );
    await reopen();
    console.log('PASS  the second client can join a BotMeld-first thread within its original workspace');
    const received: string[] = [];
    const ends = new Map<string, string>();
    const tag = 'other_' + randomBytes(4).toString('hex');
    listen(
      (method, p) => {
        if (!record(p) || p.threadId !== id) return;
        if (method === 'item/started' && record(p.item) && p.item.type === 'userMessage')
          received.push(String(p.item.clientId));
        if (method === 'turn/completed' && record(p.turn)) ends.set(String(p.turn.id), String(p.turn.status));
      },
      () => {
        failure = true;
      },
    );
    const external = object(
      await wire.request('turn/start', {
        threadId: id,
        clientUserMessageId: tag,
        input: [
          {
            type: 'text',
            text:
              'Without tools, explain the difference between two and three in 80 words. Finish with ' + tag,
          },
        ],
      }),
    );
    const turn = string(object(external.turn).id);
    await send('third', prompt);
    await until(() => snapshot().recovery?.status === 'waiting' || ends.has(turn), 'wait');
    check(
      snapshot().recovery?.status === 'waiting' &&
        !received.includes('third') &&
        snapshot().queue[0] === 'third' &&
        !snapshot().review,
      'no_steal',
    );
    await until(() => ends.has(turn), 'peer_done');
    check(ends.get(turn) === 'completed', 'no_interrupt');
    await until(idle, 'shared_recovery');
    check(answer() && snapshot().shared && received.join() === [tag, 'third'].join(), 'shared_once');
    check(!service.messages.page(memberId).messages.some((m) => m.text.includes(tag)), 'foreign_isolation');
    console.log('PASS  a busy peer finishes first, a shared reply reaches both clients once');
    await send('fourth', prompt);
    await until(() => state().active?.phase === 'running', 'in_progress');
    await reopen();
    await until(idle, 'recover_after_restart');
    check(!failure && answer() && state().binding?.nativeId === id, 'verified_result');
    check(received.join() === [tag, 'third', 'fourth'].join(), 'no_replay');
    check(
      service.store
        .after(0, 256)
        .some(
          ({ event }) =>
            event.type === 'session.checked' && event.turnId === 'fourth' && event.outcome === 'completed',
        ),
      'proof',
    );
    console.log('PASS  detached mid-turn, recovered by native ID without replay');
    await verifyProfile('shared', id);
    check(snapshot().shared, 'shared_identity');
  });
}

try {
  await run();
} catch (error) {
  console.error('Recovery probe failed', codeOf(error));
  process.exitCode = 1;
} finally {
  await service.shutdown();
  threadId ??= state()?.binding?.nativeId;
  service.store.close();
  const alive = () => !!peer?.pid && peer.exitCode === null && peer.signalCode === null;
  if (alive()) {
    peer!.kill('SIGTERM');
    await until(() => !alive(), 'exit', 7000).catch(() => {
      if (alive()) peer!.kill('SIGKILL');
    });
    await until(() => !alive(), 'closed', 3000);
  }
  try {
    await cleanup([threadId]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
