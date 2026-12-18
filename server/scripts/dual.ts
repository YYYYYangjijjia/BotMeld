// Opt in explicitly. Drives the same HTTP/WS surface as a future client.
// Only the two native threads created by this fresh private database are archived.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { codeOf, delay, Fault } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';
import { CodexSession } from '../src/codex/session.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store, type Entry } from '../src/store.ts';
import { listen } from '../src/http.ts';
import { Client } from './client.ts';

const instructions =
  'Isolated BotMeld integration test. Only call botmeld_ask or run exactly /usr/bin/sleep 43 if explicitly requested. No other command, tool, file operation or network access. Answer in plain text.';
const marker = () => randomBytes(8).toString('hex');
const root = mkdtempSync(join(tmpdir(), 'botmeld-dual-'));
const cwd = join(root, 'work');
mkdirSync(cwd, { mode: 0o700 });
const path = join(root, 'probe.sqlite');
const options = { launch: localCodex(cwd), session: { instructions }, turn: { effort: 'low' } };
const bindings = new Map<string, NonNullable<import('../src/store.ts').State['binding']>>();
async function start() {
  const store = new Store(path, workspaceKey(options));
  const app = new Runtime(store, options);
  const token = randomBytes(32).toString('hex');
  const server = await listen(app, { token });
  const client = new Client(server.port, token);
  return {
    client,
    other: new Client(server.port, token),
    async close() {
      await server.close();
      for (const s of store.sessions()) if (s.binding) bindings.set(s.id, s.binding);
      store.close();
    },
  };
}

// Independent check. Walk only this probe's descendants. Never signal a process here.
function sleeper() {
  const todo = [process.pid],
    seen = new Set<number>();
  while (todo.length) {
    const pid = todo.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    try {
      const [bin, arg] = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (bin && basename(bin) === 'sleep' && arg === '43') return pid;
      for (const tid of readdirSync(`/proc/${pid}/task`)) {
        const list = readFileSync(`/proc/${pid}/task/${tid}/children`, 'utf8');
        todo.push(...list.split(' ').map(Number).filter(Boolean));
      }
    } catch (e) {
      if (!['ESRCH', 'ENOENT'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
}
function alive(pid: number) {
  try {
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}
async function until<T>(what: string, rows: Entry[], get: () => T, ms = 45_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  do {
    const found = get();
    if (found) return found;
    for (const { event: e } of rows) {
      if (e.type === 'engine.failed') throw new Fault(e.code);
      if (
        e.type === 'session.review' &&
        e.review &&
        typeof e.review === 'object' &&
        'reason' in e.review &&
        e.review.reason !== 'check_interruption'
      )
        throw new Fault(String(e.review.reason));
    }
    await delay(20);
  } while (Date.now() < deadline);
  throw new Fault(what + '_timeout');
}
async function replied(rows: Entry[], turn: string, expected: string) {
  await until(turn, rows, () =>
    rows.some(({ event: e }) => e.type === 'turn.completed' && e.turnId === turn),
  );
  const list = rows.map((r) => r.event).filter((e) => 'turnId' in e && e.turnId === turn);
  const completed = list.find((e) => e.type === 'turn.completed');
  assert.ok(completed?.status === 'completed', 'reply failed');
  assert.ok(
    list.some((e) => e.type === 'message.delta'),
    'no streamed reply',
  );
  assert.ok(
    list.some(
      (e) => e.type === 'message.completed' && e.phase !== 'commentary' && e.text.trim() === expected,
    ),
    'marker missing',
  );
}

async function main() {
  const alice = 'alice',
    bob = 'bob';
  const code = marker(),
    pending = marker();
  const send = {
    id: 'a1',
    sessionId: alice,
    kind: 'send',
    text: 'Ask exactly one question via botmeld_ask, question "Marker?" and options []. Return the exact response only.',
  };
  const stop = { id: 'stopB', sessionId: bob, kind: 'stop', turnId: 'b1' };
  let server = await start();
  try {
    const { client, other } = server;
    const first = await client.stream(0, alice);
    const [a, b] = await Promise.all([client.send(send), other.send(send)]);
    assert.deepEqual(a, b);
    const question = await until('ask', first.rows, () =>
      first.rows.map((r) => r.event).find((e) => e.type === 'request.opened'),
    );
    assert.ok(question.request.kind === 'question', 'expected tool question');
    await other.send({
      id: 'a2',
      kind: 'queue',
      sessionId: alice,
      text: 'Do not use tools. Repeat only the exact response to the previous question.',
    });
    const after = first.rows.at(-1)!.seq;
    await first.close();
    await other.send({
      id: 'b1',
      kind: 'send',
      role: 'worker',
      sessionId: bob,
      text: `Remember pending task code ${pending}. Run exactly /usr/bin/sleep 43 in the foreground, with a yield time of 60000 ms. Then reply done.`,
    });
    const stream = await other.stream(after, bob);
    const rows = stream.rows;
    await until('command', rows, () =>
      rows.some(
        ({ event: e, sessionId }) =>
          sessionId === bob && e.type === 'tool.started' && e.command?.includes('sleep 43'),
      ),
    );
    const pid = await until('sleep', rows, sleeper, 4500);
    const during = await client.snapshot();
    assert.equal(during.sessions.filter((s) => s.loaded && s.active).length, 2);
    assert.equal(during.sessions.find((s) => s.id === alice)?.queue.length, 1);
    console.log('PASS  two live hosts, waiting question, queued follow-up and verified foreground command');
    await client.send({
      kind: 'answer',
      sessionId: alice,
      id: 'answerA',
      requestId: question.requestId,
      answer: { answers: Object.fromEntries(question.request.questions.map((q) => [q.id, [code]])) },
    });
    await replied(rows, 'a1', code);
    assert.ok(alive(pid), 'worker command ended before interrupt');
    const t = performance.now();
    const stopped = await client.send(stop);
    const elapsed = Math.round(performance.now() - t);
    assert.equal(stopped.stop?.model, 'interrupted');
    assert.equal(stopped.stop.localProcesses, 'exited');
    assert.equal(stopped.stop.effects, 'unknown');
    assert.ok(!alive(pid), 'command survived interrupt');
    assert.ok(elapsed < 8000, 'stop was not prompt');
    console.log(
      'PASS  Alice answered while Bob was running; Bob interrupted, command verified gone in',
      elapsed,
      'ms',
    );
    await replied(rows, 'a2', code);
    await assert.rejects(
      other.send({ id: 'forbidden', sessionId: bob, kind: 'send', text: 'Never run this' }),
      { code: 'review_required' },
    );
    assert.deepEqual(stopped, await other.send(stop));
    await client.send({ id: 'unload', sessionId: alice, kind: 'release' });
    const snapshot = await other.snapshot();
    await until('replay', rows, () => rows.at(-1)?.seq === snapshot.cursor);
    const history = [...first.rows, ...rows];
    assert.ok(
      history.every((e, i) => e.seq === i + 1),
      'gap during replay',
    );
    assert.equal(history.filter((r) => r.event.type === 'turn.started' && r.event.turnId === 'a1').length, 1);
    const reviewId = snapshot.sessions.find((s) => s.id === bob)?.review?.id;
    assert.ok(reviewId, 'missing review');
    await stream.close();
    console.log('PASS  paused uncertain work, replay without gaps, duplicate input and stop deduplicated');
    await server.close();
    server = await start();
    const fresh = server.client;
    const restored = await fresh.snapshot();
    assert.ok(restored.sessions.every((s) => s.bound && !s.loaded));
    assert.ok(restored.sessions.find((s) => s.id === bob)?.review?.id === reviewId);
    const next = await fresh.stream(restored.cursor);
    await fresh.send({ id: 'checked', kind: 'confirm', sessionId: bob, reviewId });
    await fresh.send({ id: 'continue', kind: 'resume', sessionId: bob });
    await Promise.all([
      fresh.send({
        id: 'a3',
        kind: 'send',
        sessionId: alice,
        text: 'No tools. Repeat only the exact marker from our last answer.',
      }),
      fresh.send({
        id: 'b2',
        kind: 'send',
        sessionId: bob,
        text: 'Interrupted sleep already verified stopped. Do not run it again or use tools. Reply with only the exact pending task code I gave you earlier.',
      }),
    ]);
    await Promise.all([replied(next.rows, 'a3', code), replied(next.rows, 'b2', pending)]);
    assert.equal(next.rows.filter(({ event: e }) => e.type === 'host.ready' && e.resumed).length, 2);
    assert.ok(!sleeper(), 'command was repeated');
    await next.close();
    console.log('PASS  both original threads recalled their own marker / pending code after server restart');
  } finally {
    await server.close();
  }
}

try {
  await main();
} catch (e) {
  console.error('FAIL', e instanceof assert.AssertionError ? e.message.split('\n')[0] : codeOf(e));
  process.exitCode = 1;
} finally {
  for (const binding of bindings.values()) {
    try {
      const session = await CodexSession.open(
        options.launch,
        { ...options.session, nativeId: binding.nativeId, accountKey: binding.accountKey },
        () => {},
      );
      try {
        await session.archive();
      } finally {
        await session.close();
      }
    } catch (e) {
      console.error('Archive failed', codeOf(e));
      process.exitCode = 1;
    }
  }
  unlinkSync(path);
  rmdirSync(cwd);
  rmdirSync(root);
}
