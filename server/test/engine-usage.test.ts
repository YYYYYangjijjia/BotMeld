import test from 'node:test';
import assert from 'node:assert/strict';
import { PromptMeter, codexReading } from '../src/usage-meter.ts';
import { UsageLedger } from '../src/usage.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { engineFixture } from './chat-fixture.ts';

test('Claude blocks and final prompt counters replace rather than double-charge', () => {
  const meter = new PromptMeter();
  const sample = (input_tokens: number, output_tokens: number) => ({
    input_tokens,
    output_tokens,
    cache_read_input_tokens: 14,
    cache_creation_input_tokens: 3,
  });
  const frame = (id: string, output: number) =>
    meter.claude({ type: 'assistant', message: { id, usage: sample(5, output) } });
  assert.equal(
    meter.claude({ type: 'assistant', isReplay: true, message: { id: 'prior', usage: sample(999, 999) } }),
    undefined,
  );
  frame('first', 1);
  frame('first', 3);
  assert.deepEqual(frame('second', 4), { observations: 2, fresh: 10, reads: 28, writes: 6, output: 7 });
  const result = {
    type: 'result',
    uuid: 'finish',
    usage: sample(11, 9),
    modelUsage: { input_tokens: 99999 },
  };
  assert.deepEqual(meter.claude(result), { observations: 2, fresh: 11, reads: 14, writes: 3, output: 9 });
  assert.equal(meter.claude(result), undefined);
  frame('third', 8);
  assert.deepEqual(meter.claude({ type: 'result', uuid: 'next', usage: sample(5, 8) }), {
    observations: 3,
    fresh: 16,
    reads: 28,
    writes: 6,
    output: 17,
  });
});

test('ACP live observations, end_turn and follow-up are distinct from context size and thoughts', () => {
  const meter = new PromptMeter();
  const snap = (inputTokens: number, cachedReadTokens: number, outputTokens: number) => ({
    inputTokens,
    cachedReadTokens,
    outputTokens,
    cachedWriteTokens: 0,
    thoughtTokens: 10,
  });
  assert.equal(meter.acp({ used: 3294, size: 10000 }), undefined);
  meter.acp(snap(2644, 0, 206));
  meter.acp(snap(4955, 587, 508));
  const final = snap(7339, 1436, 569);
  meter.acp(final);
  assert.equal(meter.acp(final), undefined);
  assert.deepEqual(meter.acp(final, true), {
    observations: 3,
    fresh: 7339,
    reads: 1436,
    writes: 0,
    output: 569,
  });
  assert.deepEqual(meter.acp({ inputTokens: 28, outputTokens: 10 }, true), {
    observations: 3,
    fresh: 7367,
    reads: null,
    writes: null,
    output: 579,
  });
});

test('Codex reports only the last inference, ignores replay and withholds native counters from events', async (t) => {
  let now = Date.now();
  const { app, store, cmd, chat, replies, state } = team(t, { clock: () => now });
  assert.equal(codexReading({ last: { inputTokens: 9, outputTokens: 4 } }), undefined);
  assert.equal(
    codexReading({
      total: { totalTokens: 9 },
      last: { inputTokens: 3, cachedInputTokens: 4, outputTokens: 1 },
    }),
    undefined,
  );
  cmd('boss', 'bot', { name: 'Boss' });
  await chat('boss', 'meter-fixture');
  await until(() => replies('boss').length && !state('boss')?.active);
  const page = () => new UsageLedger(store, () => now).page('codex', 1);
  assert.deepEqual(
    { ...page().total },
    {
      turns: 1,
      metered: 1,
      resumed: 0,
      wakes: 0,
      tools: 1,
      observations: 2,
      fresh: 30,
      output: 7,
      reads: 90,
      writes: null,
    },
  );
  assert.doesNotMatch(JSON.stringify(store.after(0)), /"reading"|"usage.sample"|"marker"/);
  now += 2 * 86_400_000;
  assert.equal(page().total.turns, 0);
  assert.equal(app.usage.page('codex', 7).total.turns, 1);
  now += 30 * 86_400_000;
  assert.equal(page().total.turns, 0);
  assert.equal(store.db.prepare('SELECT count(*) n FROM engine_usage').get()?.n, 0);
});

test('managed engine switches, resume and direct chat isolation with paired-device access', async (t) => {
  const { app, admin, server, pair, cmd, chat, replies, state } = await connected(
    t,
    Date.now,
    [],
    undefined,
    { chatEngines: engineFixture(t) },
  );
  t.after(() => server.close());
  const phone = await pair('ios', false);
  const path = '/usage?provider=claude&days=7';
  await assert.rejects(request(phone.c, path), /device_admin_required/);
  await assert.rejects(request(admin, '/usage?provider=all'), /invalid_query/);
  await assert.rejects(request(admin, '/usage?provider=claude&days=365'), /invalid_query/);
  await app.inspect('claude');
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'claude' });
  const run = async (sid: string) => {
    const before = replies(sid).length;
    await chat(sid, 'private-meter-fixture');
    await until(() => replies(sid).length > before && !state(sid)?.active);
  };
  await run('boss');
  cmd('boss', 'model', { provider: 'antigravity', model: null });
  await run('boss');
  cmd('boss', 'model', { provider: 'claude', model: null });
  await run('boss');
  cmd('temp', 'chat', { name: 'Quick', provider: 'claude' });
  await run('temp');
  const stats = await request<ReturnType<UsageLedger['page']>>(admin, path);
  assert.equal(stats.total.turns, 2);
  assert.equal(stats.total.fresh, 14);
  assert.equal(stats.total.reads, 160);
  assert.equal(stats.total.writes, 6);
  assert.equal(stats.resumed.turns, 1);
  assert.equal(stats.resumed.reads, 80);
  assert.equal(stats.rows.length, 1);
  assert.equal(stats.rows[0]?.member, 'Boss');
  const agy = app.usage.page('antigravity', 7);
  assert.equal(agy.total.fresh, 88);
  assert.equal(agy.total.reads, 30);
  assert.equal(agy.total.output, 4);
  assert.doesNotMatch(JSON.stringify(stats), /PRIVATE|private-meter|Quick/);
  assert.doesNotMatch(JSON.stringify(app.store.after(0)), /"usage.sample"/);
});

test('worker and wake-up summaries share the task but do not double count it', async (t) => {
  const { app, cmd, task, l, state, replies } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'claude' });
  const id = task('boss', 'Experiment', 'meter-fixture', { workerProvider: 'antigravity' });
  await until(() => l.task(id).status === 'submitted' && replies('boss').length && !state('boss')?.active);
  const row = app.usage.page('antigravity', 7).rows[0]!;
  assert.equal(row.taskId, id);
  assert.equal(row.title, 'Experiment');
  assert.equal(row.role, 'worker');
  assert.equal(row.turns, 1);
  assert.equal(row.fresh, 88);
  const bot = app.usage.page('claude', 7);
  assert.equal(bot.total.turns, 1);
  assert.equal(bot.wakes.turns, 1);
  assert.equal(bot.rows[0]?.role, 'bot');
});

test('an unmetered project turn remains visible as unknown until the project is removed', async (t) => {
  const { app, store, cmd, chat, replies, state } = team(t);
  const sid = cmd('home', 'project', {
    projectId: 'sample',
    name: 'Group',
    coordinatorName: 'Boss',
  }).sessionId;
  await chat(sid, 'no token data');
  await until(() => replies(sid).length && !state(sid)?.active);
  const stats = app.usage.page('codex', 7);
  assert.equal(stats.rows[0]?.project, 'Group');
  assert.equal(stats.total.turns, 1);
  assert.equal(stats.total.metered, 0);
  assert.equal(stats.total.fresh, null);
  assert.equal(stats.total.reads, null);
  assert.equal(stats.total.output, null);
  store.db.prepare('INSERT INTO removed_projects(project,at) VALUES(?,?)').run('sample', Date.now());
  const removed = app.usage.page('codex', 7);
  assert.equal(removed.total.turns, 0);
  assert.equal(removed.rows.length, 0);
});
