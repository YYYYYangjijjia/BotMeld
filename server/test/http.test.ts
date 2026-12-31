import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { Client } from '../scripts/client.ts';
import { Store } from '../src/store.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { listen } from '../src/http.ts';
import { fixture, until } from './util.ts';

const secret = () => randomBytes(32).toString('hex');
async function endpoint(t: TestContext) {
  const token = secret(),
    opts = { launch: fixture };
  const store = new Store(':memory:', workspaceKey(opts));
  const app = new Runtime(store, opts);
  const server = await listen(app, { token });
  t.after(async () => {
    await server.close();
    store.close();
  });
  return { client: new Client(server.port, token), other: new Client(server.port, secret()), store, app };
}
test('loopback interface refuses unauthorized access, unsafe command fields and future cursors', async (t) => {
  const { client, other } = await endpoint(t);
  await assert.rejects(other.snapshot(), { code: 'unauthorized' });
  await assert.rejects(other.stream(), { code: 'stream_failed' });
  await assert.rejects(client.stream(100), { code: 'stream_failed' });
  await assert.rejects(client.stream(0, '/bad'), { code: 'stream_failed' });
  await assert.rejects(client.page(10), { code: 'invalid_cursor' });
  await assert.rejects(client.page(0, 9999), { code: 'invalid_limit' });
  const send = { id: 'one', sessionId: 'x', kind: 'send', text: 'hello' };
  await assert.rejects(client.send({ ...send, cwd: '/' }), { code: 'unknown_field' });
  await assert.rejects(client.send({ ...send, text: 'x'.repeat(530_000) }), { code: 'body_too_large' });
  await assert.rejects(client.send({ ...send, id: '../../x' }), { code: 'invalid_id' });
  await assert.rejects(client.send({ ...send, kind: 'exec' }), { code: 'invalid_command' });
  for (const [path, origin, status] of [
    ['/snapshot', 'external', 403],
    ['/events?token=none', '', 400],
    ['/wrong', '', 404],
  ] as const) {
    const response = await fetch(client.root + path, {
      headers: { ...client.headers, ...(origin ? { Origin: origin } : {}) },
    });
    assert.equal(response.status, status);
    await response.text();
  }
  assert.deepEqual(await client.snapshot(), { cursor: 0, sessions: [] });
});
test('only explicit inspection loads the engine catalog, without creating a thread or exposing the account', async (t) => {
  const { client } = await endpoint(t);
  const reply = await fetch(client.root + '/engine', { headers: client.headers });
  assert.ok(reply.ok);
  const data = await reply.text();
  assert.equal(JSON.parse(data).quota.primary.remainingPercent, 83);
  assert.equal(JSON.parse(data).models.length, 2);
  assert.doesNotMatch(data, /PRIVATE/);
  assert.deepEqual(await client.snapshot(), { cursor: 0, sessions: [] });
});
test('a disconnect does not stop the turn; replay and new events have one contiguous order', async (t) => {
  const { client, app } = await endpoint(t);
  const first = await client.stream(0, 'a');
  const request = { kind: 'send', sessionId: 'a', text: 'ask', id: 's' };
  const receipt = await client.send(request);
  await until(() => first.rows.some((e) => e.event.type === 'request.opened'));
  const last = first.rows.at(-1)!.seq;
  assert.equal((await client.snapshot()).sessions[0]?.watchers, 1);
  await first.close();
  await until(() => app.snapshot().sessions[0]?.watchers === 0);
  const prompt = (await client.snapshot()).sessions[0]!.active!.questions[0]!;
  const answer = {
    kind: 'answer',
    id: 'decision',
    sessionId: 'a',
    requestId: prompt.requestId,
    answer: { answers: { color: ['blue'] } },
  };
  await Promise.all([client.send(answer), client.send(answer)]);
  await until(() => !app.snapshot().sessions[0]?.active);
  const second = await client.stream(last);
  assert.deepEqual(await client.send(request), receipt);
  for (let i = 0; i < 5; i++)
    await client.send({ id: 'new' + i, sessionId: 'a', kind: 'queue', text: 'tools' });
  await until(() => second.rows.filter((e) => e.event.type === 'turn.completed').length === 6);
  // The last terminal check completes independently of the model. Simulate
  // a client that has only committed through turn.completed before it exits.
  const committed = second.rows.findLast((r) => r.event.type === 'turn.completed')!.seq;
  await second.close();
  const third = await client.stream(committed);
  await until(() => third.rows.some(({ event: e }) => e.type === 'host.background' && e.status === 'clear'));
  const snapshot = await client.snapshot();
  await until(() => (third.rows.at(-1)?.seq ?? 0) >= snapshot.cursor);
  const all = [...first.rows, ...second.rows.filter((r) => r.seq <= committed), ...third.rows];
  await third.close();
  assert.equal(all.filter((e) => e.event.type === 'input.answered').length, 1);
  assert.equal(all.filter((e) => e.event.type === 'turn.started').length, 6);
  assert.equal(all.length, snapshot.cursor);
  const pages = [];
  let cursor = 0;
  do {
    const page = await client.page(cursor, 3);
    pages.push(...page.entries);
    cursor = page.cursor;
  } while (cursor < snapshot.cursor);
  assert.deepEqual(all, pages);
  all.forEach((e, i) => assert.equal(e.seq, i + 1));
});

test('CLI starts on a private loopback socket with no eager model calls and shuts down cleanly', async (t) => {
  const state = mkdtempSync(join(tmpdir(), 'botmeld-cli-'));
  const token = secret();
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: join(import.meta.dirname, '..'),
    env: { BOTMELD_STATE_DIR: state, BOTMELD_WORKDIR: fixture.cwd, BOTMELD_TOKEN: token, HOME: state },
    stdio: 'pipe',
  });
  let output = '';
  child.stdout.on('data', (bytes) => (output += bytes));
  child.stderr.on('data', (bytes) => (output += bytes));
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await closed;
    const path = join(state, 'server.sqlite');
    if (statSync(path, { throwIfNoEntry: false })) unlinkSync(path);
    const skills = join(state,'skills');
    if (statSync(skills,{throwIfNoEntry:false})) rmdirSync(skills);
    rmdirSync(state);
  });
  await until(() => output.includes('port ') || child.exitCode !== null);
  assert.equal(child.exitCode, null);
  const port = Number(output.match(/port (\d+)/)?.[1]);
  const client = new Client(port, token);
  // The initial studio notification advances the cursor without creating a session.
  assert.deepEqual(await client.snapshot(), { cursor: 1, sessions: [] });
  assert.equal(statSync(join(state, 'server.sqlite')).mode & 0o777, 0o600);
  assert.equal(statSync(join(state, 'skills')).mode & 0o777, 0o700);
  child.kill('SIGTERM');
  const [code] = await closed;
  assert.equal(code, 0);
  assert.ok(!output.includes(token));
});

test('the first streamed text is visible before completion; stop retains the partial answer', async (t) => {
  const { client } = await endpoint(t);
  const stream = await client.stream();
  await client.send({ id: 'now', sessionId: 'chat', kind: 'send', text: 'stream' });
  await until(() => stream.rows.some((r) => r.event.type === 'message.delta' && r.event.text === 'first'));
  assert.ok(!stream.rows.some((r) => r.event.type === 'turn.completed'));
  await client.send({ id: 'stop', sessionId: 'chat', kind: 'stop', turnId: 'now' });
  const { entries } = await client.page();
  assert.ok(entries.some((r) => r.event.type === 'turn.completed' && r.event.status === 'interrupted'));
  assert.equal(entries.filter((r) => r.event.type === 'message.delta').length, 1);
  await stream.close();
});

test('chat API replays the same answer once, scopes versioned quotes and does not accept forged senders', async (t) => {
  const { client, app } = await endpoint(t);
  const sessionId = 'alice';
  const cmd = { id: 'origin', sessionId, text: 'hello' };
  const feed = await client.stream();
  const receipt = await client.post(cmd);
  await until(() => feed.rows.some((r) => r.event.type === 'message.completed'));
  const reply = feed.rows.map((r) => r.event).find((e) => e.type === 'message.completed')!;
  assert.ok(reply.messageId && reply.version === 1);
  await feed.close();
  const cursor = feed.rows.at(-1)!.seq;
  assert.deepEqual(await client.post(cmd), receipt);
  const refs = [{ messageId: reply.messageId, version: 1 }];
  await assert.rejects(client.post({ ...cmd, id: 'foreign', sessionId: 'bob', references: refs }), {
    code: 'stale_reference',
  });
  await assert.rejects(client.post({ ...cmd, id: 'fake', senderId: 'worker' }), { code: 'unknown_field' });
  await assert.rejects(client.post({ ...cmd, id: 'stop', kind: 'stop' }), { code: 'invalid_message' });
  await assert.rejects(client.post({ sessionId, kind: 'withdraw', id: 'notMine', ...refs[0] }), {
    code: 'message_not_found',
  });
  await client.post({ id: 'more', sessionId, text: 'question', references: refs });
  await until(() => !app.snapshot().sessions[0]?.active && !app.snapshot().sessions[0]?.queue.length);
  const replay = await client.stream(cursor);
  const history = await client.messages(sessionId);
  await until(() => replay.rows.at(-1)?.seq === history.cursor);
  assert.equal(history.messages.length, 4);
  assert.ok(history.messages[2]!.references[0]?.valid);
  assert.equal(replay.rows.filter((row) => row.event.type === 'message.completed').length, 1);
  assert.ok(replay.rows.every((r, i) => r.seq === cursor + i + 1));
  await replay.close();
});
