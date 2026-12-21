import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineFixture } from './chat-fixture.ts';
import { team } from './team.ts';
import { until } from './util.ts';

async function claude(t: TestContext, steerTimeoutMs?: number) {
  // Use a separate trace per test. Never use the host machine's credentials.
  const root = mkdtempSync(join(tmpdir(), 'bm-steer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, 'sent');
  const env = team(t, { chatEngines: engineFixture(t, trace), steerTimeoutMs });
  await env.app.inspect('claude');
  env.cmd('a', 'bot', { name: 'A', provider: 'claude' });
  const input = (id: string) => env.app.messages.page('a').messages.find(m => m.id === id);
  const sent = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line).text);
  return { ...env, input, sent };
}

for (const scenario of ['merged', 'result', 'race', 'many']) {
  test('Claude next-step delivery with correlated receipts: ' + scenario, async t => {
    const { chat, state, replies, input, sent } = await claude(t);
    await chat('a', 'steer-' + scenario, 'first');
    // A follow-up may arrive before Claude has even acknowledged the first input.
    await chat('a', 'add one', 'second');
    await chat('a', 'add one', 'second');
    if (scenario === 'many') {
      await until(() => input('second')?.delivery === 'delivered');
      assert.equal(state('a')?.active?.turnId, 'first');
      await chat('a', 'add two', 'third');
    }
    await until(() => !state('a')?.active && input('second')?.delivery === 'delivered');
    assert.equal(state('a')?.review, undefined);
    assert.deepEqual(state('a')?.queue, []);
    assert.equal(input('second')?.turnId, 'first');
    assert.equal(input('second')?.route, scenario === 'race' ? 'followup' : 'steer');
    assert.ok(input('second')?.observedAt);
    assert.equal(sent().length, scenario === 'many' ? 3 : 2);
    assert.equal(sent()[1], 'add one');
    if (scenario === 'many') {
      assert.equal(input('third')?.delivery, 'delivered');
      assert.notEqual(input('third')?.itemId, input('second')?.itemId);
    }
    assert.deepEqual(replies('a').map(m => m.text), scenario === 'race'
      ? ['Earlier answer', 'Updated answer'] : ['Updated answer']);
    await chat('a', 'fresh', 'next');
    await until(() => replies('a').at(-1)?.text === 'Claude' && !state('a')?.active);
    assert.equal(input('next')?.route, 'start');
    assert.equal(input('next')?.turnId, 'next');
  });
}

for (const scenario of ['lost', 'unconfirmed']) {
  test('Claude missing receipt is uncertain and never retried: ' + scenario, async t => {
    const { chat, state, input, sent } = await claude(t, 100);
    await chat('a', 'steer-' + scenario, 'first');
    await chat('a', 'do not repeat', 'second');
    await until(() => state('a')?.review);
    assert.equal(input('first')?.delivery, 'delivered');
    assert.equal(input('second')?.delivery, 'uncertain');
    assert.equal(sent().length, 2);
    assert.deepEqual(state('a')?.queue, []);
  });
}

test('Claude Worker receives a new version on the running task and submits once', async t => {
  const { app, l, control, worker, task, state } = await claude(t);
  const id = task('a', 'check', 'steer-worker');
  const sid = worker(id).sessionId;
  await until(() => l.task(id).status === 'running' && state(sid)?.active?.phase === 'running');
  const turn = state(sid)!.active!.turnId;
  control(sid, id, 'add', 'check appendix');
  const note = l.task(id).interventions.at(-1)!;
  await until(() => l.task(id).status === 'submitted');
  assert.equal(l.task(id).reports.length, 1);
  const instruction = app.messages.page(sid).messages.find(m => m.id === note.id);
  assert.equal(instruction?.delivery, 'delivered');
  assert.equal(instruction?.route, 'steer');
  assert.equal(instruction?.taskVersion, note.version);
  // The MCP submission and the assistant's subsequent reply are separate frames.
  await until(() => app.messages.page(sid).messages.some(m => m.direction === 'out'));
  assert.equal(app.messages.page(sid).messages.find(m => m.direction === 'out')?.turnId, turn);
});

test('Antigravity keeps later inputs in FIFO order, isolated from a running Claude session', async t => {
  const { cmd, chat, app, replies, state } = await claude(t);
  await app.inspect('antigravity');
  cmd('b', 'bot', { name: 'B', provider: 'antigravity' });
  const queued = () => app.messages.page('b').messages.find(m => m.id === 'secondB');
  await chat('b', 'wait-next', 'firstB');
  await until(() => replies('b').length === 1);
  await chat('b', 'second', 'secondB');
  assert.deepEqual(state('b')?.queue, ['secondB']);
  assert.equal(queued()?.delivery, 'received');
  await chat('a', 'steer-merged', 'first');
  await chat('a', 'more', 'second');
  await until(() => replies('b').length === 2 && replies('a').length === 1);
  assert.equal(queued()?.route, 'start');
  assert.equal(queued()?.turnId, 'secondB');
  assert.equal(app.messages.page('a').messages.find(m => m.id === 'second')?.route, 'steer');
});

test('Claude does not send updated instructions to a running turn under the previous profile', async t => {
  const { cmd, chat, input, state, replies } = await claude(t);
  await chat('a', 'steer-delay', 'first');
  await until(() => input('first')?.delivery === 'delivered');
  cmd('a', 'profile', { name: 'Renamed' });
  await chat('a', 'use the current profile', 'second');
  assert.deepEqual(state('a')?.queue, ['second']);
  await until(() => replies('a').length === 2 && !state('a')?.active);
  assert.equal(input('second')?.turnId, 'second');
  assert.equal(input('second')?.route, 'start');
});

test('Antigravity delivers a Worker intervention at the next turn with the new task version', async t => {
  const { app, l, control, task, worker, replies, state } = await claude(t);
  await app.inspect('antigravity');
  const id = task('a', 'check', 'wait-worker-next', { workerProvider: 'antigravity' });
  const sid = worker(id).sessionId;
  await until(() => replies(sid).length === 1);
  const turn = state(sid)!.active!.turnId;
  control(sid, id, 'add', 'verify appendix');
  const note = l.task(id).interventions.at(-1)!;
  const intervention = () => app.messages.page(sid).messages.find(m => m.id === note.id);
  assert.equal(intervention()?.delivery, 'received');
  await until(() => l.task(id).status === 'submitted' && !state(sid)?.active);
  assert.equal(intervention()?.delivery, 'delivered');
  assert.notEqual(intervention()?.route, 'steer');
  assert.equal(l.task(id).reports.length, 1);
  assert.equal(replies(sid).length, 2);
  assert.notEqual(replies(sid)[1]?.turnId, turn);
});
