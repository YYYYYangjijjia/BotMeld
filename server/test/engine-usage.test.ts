import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexSession } from '../src/codex/session.ts';
import { Fault } from '../src/common.ts';
import { ChatSession } from '../src/chat-engines.ts';
import { PromptMeter, codexReading } from '../src/usage-meter.ts';
import { UsageLedger } from '../src/usage.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { engineFixture } from './chat-fixture.ts';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeAdvanced, watchClaudeBoundary } from '../src/native/claude.ts';
import { compactAgy } from '../src/native/agy-compact.ts';

test('Claude fallback accepts only a fresh root compaction boundary on the original journal', t => {
  const config = engineFixture(t).claude.home;
  const id = randomUUID(), cwd = '/workspace';
  const root = join(config, 'projects', '-workspace');
  mkdirSync(root, { recursive: true });
  const path = join(root, id + '.jsonl');
  const entry = (fields: object = {}) => JSON.stringify({
    type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'manual' },
    cwd, sessionId: id, timestamp: new Date().toISOString(), ...fields,
  });
  writeFileSync(path, entry() + '\n');
  const check = watchClaudeBoundary(config, cwd, id)!;
  assert.equal(check(), false);
  for (const fields of [{ sessionId: randomUUID() }, { isSidechain: true }, { cwd: '/other' },
      { compactMetadata: { trigger: 'auto' } }, { timestamp: '2001-01-01' }])
    appendFileSync(path, entry(fields) + '\n');
  assert.equal(check(), false);
  appendFileSync(path, entry());
  assert.equal(check(), false);
  appendFileSync(path, '\n');
  assert.equal(check(), true);
  assert.equal(check(), false);
  const at = Date.now();
  for (const fields of [{ type: 'queue-operation' }, { type: 'user', isMeta: true },
      { type: 'assistant', isSidechain: true }, { type: 'assistant', sessionId: randomUUID() }])
    appendFileSync(path, entry({ ...fields, timestamp: new Date(at + 1).toISOString() }) + '\n');
  assert.equal(claudeAdvanced(config, cwd, id, at), false);
  appendFileSync(path, entry({ type: 'assistant', timestamp: new Date(at + 2).toISOString() }) + '\n');
  assert.equal(claudeAdvanced(config, cwd, id, at), true);
});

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
  const current = state('boss')!.threads!.recent.find((r) => r.current)!;
  assert.equal(current.used, 24);
  assert.equal(current.capacity, 258400);
  assert.equal(current.lastAt, now);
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
  cmd('temp', 'model', { provider: 'antigravity', model: null });
  await run('temp');
  await run('temp');
  assert.equal(app.store.db.prepare('SELECT count(*) n FROM engine_idle WHERE session=?').get('temp')?.n, 0);
  const generations = state('boss')!.threads!.recent;
  assert.equal(generations.find((g) => g.engine === 'antigravity')?.used, 50);
  assert.equal(generations.find((g) => g.engine === 'antigravity')?.capacity, 100);
  assert.equal(generations.find((g) => g.engine === 'claude')?.used, 206000);
  assert.equal(app.store.db.prepare('SELECT last_input FROM thread_meter WHERE requests=2').get()?.last_input, 55);
  assert.deepEqual(app.store.db.prepare('SELECT requests FROM thread_meter ORDER BY requests').all()
    .map((row) => row.requests), [1, 2]);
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

test('manual Codex fold accepts only a native operation and keeps the early post-fold reading', async (t) => {
  const { app, cmd, state, chat, replies, store } = team(t);
  cmd('boss', 'bot', { name: 'Boss' });
  await chat('boss', 'meter-fixture');
  await until(() => replies('boss').length && !state('boss')?.active);
  const view = () => state('boss')!.threads!;
  const revision = view().compactToken!;
  assert.ok(revision);
  await app.command({ kind: 'compact', id: 'fold', sessionId: 'boss', revision });
  assert.equal(view().compacting, true);
  await until(() => !view().compacting);
  assert.equal(view().recent[0]?.manual, 1);
  assert.equal(view().recent[0]?.used, 19265);
  const effect = view().lastCompaction;
  assert.ok(effect?.at);
  assert.deepEqual(effect, { at: effect.at, before: 24, after: 19265 });
  assert.equal(view().compactToken, undefined);
  assert.equal(replies('boss').length, 1);
  assert.equal(store.db.prepare('SELECT requests FROM thread_meter').get()?.requests, 1);
  await assert.rejects(
    app.command({ kind: 'compact', id: 'duplicate', sessionId: 'boss', revision }),
    /not_idle/,
  );
  await chat('boss', 'idle-budget');
  await until(() => replies('boss').length === 2 && !state('boss')?.active);
  assert.equal(view().recent[0]?.used, 211111);
  assert.deepEqual(view().lastCompaction, effect);
  await chat('boss', 'compact-meter-fixture');
  await until(() => replies('boss').length === 3 && !state('boss')?.active);
  assert.equal(view().lastCompaction, undefined); // newer native fold lacks a comparable before/after
});

test('Claude keeps the live boundary if the command stream exits before the final receipt', async t => {
  const session = await ChatSession.open(engineFixture(t, 'disconnect-after-boundary'), 'claude', {}, () => {});
  try {
    assert.equal((await session.compact(() => {})).confirmed, true);
  } finally {
    await session.close();
  }
});

test('a Claude fold submitted at minute 55 may finish at minute 61 without a second request', async (t) => {
  const session = await ChatSession.open(engineFixture(t), 'claude', {}, () => {});
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let claims = 0;
    const receipt = session.compact(() => { claims++; });
    t.mock.timers.tick(6 * 60_000);
    assert.equal((await receipt).confirmed, true);
    assert.equal(claims, 1);
  } finally {
    t.mock.timers.reset();
    await session.close();
  }
});

test('Claude maintenance reopens an idle host without blocking another Bot or creating a second idle spell', async (t) => {
  let now = Date.now();
  const { app, cmd, state, chat, replies, store } = team(t, {
    maxHosts: 1,
    chatEngines: engineFixture(t),
    clock: () => now,
    idleCompact: true,
    idleMs: { bot: 1000 },
  });
  await app.inspect('claude');
  cmd('boss', 'bot', { name: 'Boss', provider: 'claude' });
  cmd('other', 'bot', { name: 'Other' });
  const view = () => state('boss')!.threads!;
  await chat('boss', 'meter-fixture');
  await until(() => state('boss')?.threads?.recent[0]?.threshold === 967000);
  const revision = view().revision;
  now += 54 * 60_000;
  await app.sweep();
  assert.equal(view().compacting, false);
  assert.equal(state('boss')?.loaded, false);
  now += 60_000;
  await app.sweep();
  assert.equal(view().compacting, true);
  await until(() => store.db.prepare('SELECT 1 FROM thread_maintenance').get());
  assert.equal(app.maintenance().active, 0);
  assert.ok(app.maintenance().other > 0);
  await chat('other', 'hi');
  await until(() => replies('other').length > 0);
  assert.equal(view().compacting, true);
  await until(() => !view().compacting);
  assert.equal(view().revision, revision);
  assert.equal(view().recent[0]?.auto, 1);
  assert.equal(view().compactToken, undefined);
  assert.equal(replies('boss').length, 1);
  now += 86_400_000;
  await app.sweep();
  assert.equal(store.db.prepare('SELECT count(*) n FROM thread_maintenance').get()?.n, 1);
});

test('idle readings use the same native generation across host reclamation and switches, never later tools', async (t) => {
  let now = Date.now();
  const { app, state, chat, replies, cmd, store } = team(t, {
    clock: () => now, chatEngines: engineFixture(t), idleMs: { bot: 1000 },
  });
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'antigravity' });
  const send = async (text: string) => {
    const before = replies('boss').length;
    await chat('boss', text);
    await until(() => replies('boss').length > before && !state('boss')?.active && !state('boss')?.background);
  };
  const rows = () => store.db.prepare(`
    SELECT u.engine,u.resumed,i.idle_ms,i.source,i.cache,i.fresh,i.reads,i.outcome
    FROM engine_idle i JOIN engine_usage u USING(session,turn) ORDER BY i.started_at
  `).all().map((r) => ({ ...r }));
  await send('meter-fixture');
  now += 40 * 60_000;
  await app.sweep();
  assert.equal(state('boss')!.loaded, false);
  cmd('boss', 'model', { provider: 'codex', model: null });
  await send('meter-fixture');
  assert.deepEqual(rows(), []);
  now += 60_000;
  cmd('boss', 'model', { provider: 'antigravity', model: null });
  await send('idle-sample-cold');
  assert.deepEqual(rows(), [{
    engine: 'antigravity', resumed: 1, idle_ms: 41 * 60_000, source: 'acp_update', cache: 'miss',
    fresh: 101, reads: 0, outcome: 'completed',
  }]);
  assert.equal(app.usage.page('antigravity', 1).total.reads, 930);
  for (const text of ['idle-sample-missing', 'idle-sample-final', 'hello', 'meter-fixture']) {
    now += 5000;
    await send(text);
  }
  assert.deepEqual(rows().slice(1).map((r) => [r.idle_ms, r.source, r.cache, r.reads]), [
    [5000, 'acp_update', 'unknown', null],
    [5000, 'acp_total', 'hit', 900],
    [5000, null, 'unknown', null],
    [5000, 'acp_update', 'hit', 30],
  ]);
  cmd('boss', 'model', { provider: 'codex', model: null });
  await send('meter-fixture');
  assert.deepEqual(rows().at(-1), {
    engine: 'codex', resumed: 1, idle_ms: 80_000, source: 'codex_last', cache: 'hit',
    fresh: 28, reads: 72, outcome: 'completed',
  });
  assert.doesNotMatch(JSON.stringify(store.after(0)), /"acpSource"|"acp_update"|"codex_last"/);
  now += 31 * 86_400_000;
  new UsageLedger(store, () => now);
  assert.equal(store.db.prepare('SELECT count(*) n FROM engine_idle').get()?.n, 0);
});

test('ACP updates compact eligibility on the bound session and rediscovers it after idle release', async t => {
  let now = Date.now();
  const { app, cmd, state, chat, store } = team(t, {
    clock: () => now, idleMs: { bot: 1000 }, chatEngines: engineFixture(t, undefined, false, true, true),
  });
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'antigravity' });
  const view = () => state('boss')!.threads!;
  const send = async (text: string, available: boolean) => {
    const prev = state('boss')?.threads?.compactToken;
    await chat('boss', text);
    await until(() => !state('boss')?.active && !!view()?.compactToken && view().compactToken !== prev);
    assert.equal(view().canCompact, available);
    assert.equal(!!store.db.prepare('SELECT 1 FROM thread_reopen').get(), available);
  };
  await send('meter-fixture', false);
  await send('late-compact', true);
  await send('revoke-compact', false);
  await send('late-compact', true);
  assert.equal(store.db.prepare(
    "SELECT count(*) n FROM events WHERE json_extract(payload,'$.type')='session.compactCapability'",
  ).get()?.n, 3);
  now += 5000;
  await app.sweep();
  assert.equal(state('boss')?.loaded, false);
  await app.command({ kind: 'compact', id: 'reopen', sessionId: 'boss', revision: view().compactToken! });
  await until(() => !view().compacting);
  assert.equal(view().recent[0]?.unknown, true);
  assert.equal(view().compactToken, undefined);
});

test('Antigravity terminal compaction is manual only, with no ACP prompt and one verified checkpoint', async t => {
  let now = Date.now();
  const chatEngines = { ...engineFixture(t, undefined, false, true, 'terminal'), antigravityWorkspaceResume: true };
  const { app, cmd, state, chat, replies, store } = team(t, {
    chatEngines, clock: () => now, idleMs: { bot: 1000 },
  });
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'antigravity' });
  await chat('boss', 'idle-budget');
  const view = () => state('boss')!.threads!;
  await until(() => replies('boss').length && !state('boss')?.active);
  assert.equal(view().canCompact, true);
  assert.equal(store.db.prepare('SELECT 1 FROM thread_reopen').get(), undefined);
  const h = app.harness!;
  h.save({ version: h.read({}).compaction!.version, compaction: { antigravity: 45 } }, 'server');
  now += 40 * 60000;
  await app.sweep();
  assert.equal(view().compacting, false);
  assert.equal(state('boss')?.loaded, false);
  const revision = view().compactToken!;
  await app.command({ kind: 'compact', id: 'manual', sessionId: 'boss', revision });
  await until(() => !view().compacting, 10000);
  assert.equal(view().recent[0]?.compactions, 1);
  assert.equal(view().recent[0]?.manual, 1);
  assert.equal(replies('boss').length, 1);
  assert.equal(view().compactToken, undefined);
  assert.equal(store.db.prepare('SELECT count(*) n FROM thread_maintenance').get()?.n, 1);
});

test('terminal compaction rejects the wrong conversation before submit and an ordinary reply after submit', async t => {
  const { antigravity: cli } = engineFixture(t, undefined, false, true, 'terminal');
  const cwd = join(cli.home, 'private');
  mkdirSync(join(cwd, '.agents/agents'), { recursive: true });
  writeFileSync(join(cwd, '.agents/agents/botmeld-chat.md'), 'fixture');
  const sid = randomUUID();
  const db = new DatabaseSync(join(cli.home, '.gemini/antigravity-cli/conversations', sid + '.db'));
  db.exec(`CREATE TABLE trajectory_meta(cascade_id TEXT);
    INSERT INTO trajectory_meta VALUES ('other');
    CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,step_payload BLOB);
    INSERT INTO steps VALUES(1,23,3,NULL);
    CREATE TRIGGER ordinary AFTER INSERT ON steps WHEN NEW.step_type=14
    BEGIN INSERT INTO steps VALUES(4,15,3,NULL); END;`);
  let submits = 0;
  const run = () => compactAgy(cli, cwd, sid, () => { submits++; });
  await assert.rejects(run(), /native_unverified/);
  assert.equal(submits, 0);
  db.prepare('UPDATE trajectory_meta SET cascade_id=?').run(sid);
  db.close();
  await assert.rejects(run(), /native_unverified/);
  assert.equal(submits, 1);
});

test('ACP end_turn and a context reading are not a compaction confirmation', async (t) => {
  const { app, cmd, state, chat, replies } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('antigravity');
  cmd('boss', 'bot', { name: 'Boss', provider: 'antigravity' });
  await chat('boss', 'meter-fixture');
  const view = () => state('boss')!.threads!;
  await until(() => replies('boss').length && !state('boss')?.active);
  const revision = view().compactToken;
  assert.ok(view().canCompact && revision);
  await app.command({ kind: 'compact', id: 'fold', sessionId: 'boss', revision });
  await until(() => !view().compacting);
  const item = view().recent[0]!;
  assert.equal(item.unknown, true);
  assert.equal(item.compactions, 0);
  assert.equal(item.used, 54);
  assert.equal(view().compactToken, undefined);
  assert.equal(replies('boss').length, 1);
});

test('a message arriving during compaction is accepted and subsequently delivered once', async (t) => {
  const { app, cmd, state, chat, replies } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  cmd('boss', 'bot', { name: 'Boss', provider: 'claude' });
  await chat('boss', 'meter-fixture');
  const view = () => state('boss')!.threads!;
  await until(() => state('boss')?.threads?.recent[0]?.threshold);
  const revision = view().compactToken;
  await app.command({ kind: 'compact', id: 'fold', sessionId: 'boss', revision });
  await until(() => app.store.db.prepare('SELECT 1 FROM thread_maintenance').get());
  await chat('boss', 'continue');
  assert.ok(view().compacting);
  assert.equal(state('boss')?.queue.length, 1);
  await until(() => !state('boss')?.active && replies('boss').length === 2);
  assert.equal(view().recent[0]?.manual, 1);
  assert.notEqual(view().compactToken, revision);
  assert.equal(app.store.db.prepare('SELECT requests FROM thread_meter').get()?.requests, 2);
  await assert.rejects(
    app.command({ kind: 'compact', id: 'stale', sessionId: 'boss', revision }),
    /native_changed/,
  );
});

for (const provider of ['codex','antigravity'] as const)
  test(provider+' idle maintenance uses the estimated window, one private operation per completed request',async t=>{
    let now=Date.now();
    const {app,cmd,state,chat,store,replies}=team(t,{
      clock:()=>now,chatEngines:engineFixture(t),idleMs:{bot:1000},
    });
    if(provider==='antigravity') await app.inspect(provider);
    cmd('boss','bot',{name:'Boss',...(provider==='antigravity'&&{provider})});
    const view=()=>state('boss')!.threads!;
    await chat('boss','idle-budget');
    await until(()=>replies('boss').length && !state('boss')?.active);
    assert.ok(view().recent[0]?.used!>=200000);
    now+=(provider==='codex'?114:39)*60000;
    await app.sweep();
    assert.equal(view().compacting,false);
    assert.equal(state('boss')?.loaded,false);
    now+=60000;
    const count=()=>store.db.prepare("select count(*) n from thread_maintenance where mode='auto'").get()?.n;
    const h = app.harness!;
    const config = h.read({}).compaction!;
    assert.equal(config.inherited[provider], 0);
    await app.sweep();
    assert.equal(view().compacting, false);
    assert.equal(count(), 0);
    h.save({ version: config.version, compaction: { [provider]: provider === 'codex' ? 120 : 45 } }, 'server');
    await app.sweep();
    await until(()=>!view().compacting);
    assert.equal(count(),1);
    assert.equal(view().recent[0]?.auto,provider==='codex'?1:0);
    assert.equal(view().recent[0]?.unknown,provider==='antigravity');
    await app.sweep();
    now+=86400000;
    await app.sweep();
    assert.equal(count(),1);
    assert.equal(replies('boss').length,1);
  });

test('Codex skips auto compaction if the native tail changed after idle reclamation',async t=>{
  let now=Date.now();
  const {app,cmd,state,chat,store,replies}=team(t,{clock:()=>now,idleMs:{bot:1000},harness:{}});
  cmd('boss','bot',{name:'Boss'});
  const h = app.harness!;
  h.save({ version: h.read({}).compaction!.version, compaction: { codex: 120 } }, 'server');
  await chat('boss','idle-budget-outdated');
  await until(()=>replies('boss').length && !state('boss')?.active);
  now+=115*60000;
  await app.sweep();
  await until(()=>!state('boss')!.threads!.compacting);
  assert.equal(store.db.prepare('select count(*) n from thread_maintenance').get()?.n,0);
  const revision=state('boss')!.threads!.compactToken;
  await app.command({kind:'compact',sessionId:'boss',id:'explicit',revision});
  await until(()=>!state('boss')!.threads!.compacting);
  assert.equal(state('boss')!.threads!.recent[0]?.manual,1);
});

test('existing and new Workers inherit per-engine defaults without resetting explicit settings', t => {
  const { app, cmd, l } = team(t, { harness: {} });
  const project = { projectId: 'sample' };
  const sid = cmd('home', 'project', { ...project, name: 'Lab', coordinatorName: 'Boss' }).sessionId;
  const bot = l.actor(sid)!;
  const worker = l.member(cmd(sid, 'worker', { name: 'First' }).workerId!);
  const h = app.harness!;
  const change = (scope: Record<string, string>, compaction: object) =>
    h.save({ ...scope, version: h.read(scope).compaction!.version, compaction }, 'server');
  const parent = { memberId: bot.id };
  const child = { memberId: worker.id };
  for (const m of [bot, worker]) {
    const p = h.idlePolicy(m);
    assert.deepEqual([p.codex, p.claude, p.antigravity], [0, 60, 0]);
    assert.deepEqual([p.codexRotation, p.claudeRotation, p.antigravityRotation], [1, 2, 2]);
  }
  change({}, { codex: 120, claudeRotation: 0 });
  change(project, { codexRotation: 2 });
  assert.equal(h.idlePolicy(worker).codex, 120);
  assert.equal(h.idlePolicy(worker).codexRotation, 2);
  const previous = h.read(child).compaction!;
  change(parent, { codex: 90, codexRotation: 0 });
  assert.throws(() => h.save({ ...child, version: previous.version, compaction: {} }, 'server'), /stale_settings/);
  const next = l.member(cmd(sid, 'worker', { name: 'Second' }).workerId!);
  for (const m of [worker, next]) {
    const p = h.idlePolicy(m);
    assert.deepEqual([p.codex, p.codexRotation, p.claudeRotation], [90, 0, 0]);
  }
  change(child, { codex: 0, codexRotation: 1 });
  change(parent, {});
  assert.equal(h.idlePolicy(worker).codex, 0);
  assert.equal(h.idlePolicy(worker).codexRotation, 1);
  assert.equal(h.idlePolicy(next).codexRotation, 2);
  change(child, {});
  assert.deepEqual(h.idlePolicy(worker), h.idlePolicy(next));
  for (const codexRotation of [-1, 3, 60]) assert.throws(() => change(project, { codexRotation }), /invalid_option/);
});

test('context settings inherit per scope, respect a disabled timer, and change the managed Claude window',async t=>{
  let now=Date.now();
  const {app,cmd,chat,state,l}=team(t,{clock:()=>now,chatEngines:engineFixture(t)});
  await app.inspect('claude');
  const sid=cmd('home','project',{projectId:'sample',name:'Lab',coordinatorName:'Boss'}).sessionId;
  const member=l.actor(sid)!;
  const h=app.harness!;
  const change=(target:Record<string,string>,compaction:object)=>h.save({...target,compaction,version:h.read(target).compaction!.version},'server');
  change({},{codex:90});
  const project={projectId:'sample'};
  const selected={memberId:member.id};
  const previous=h.read(selected).compaction!;
  change(project,{codex:0,antigravity:35});
  assert.throws(()=>h.save({...selected,compaction:{codex:60},version:previous.version},'server'),/stale_settings/);
  assert.equal(h.idlePolicy(member).codex,0);
  change(selected,{codex:30});
  assert.equal(h.idlePolicy(member).codex,30);
  assert.equal(h.idlePolicy(member).antigravity,35);
  change(selected,{});
  assert.equal(h.idlePolicy(member).codex,0);
  assert.throws(()=>change(project,{minimum:1}),/invalid_option/);
  assert.throws(()=>change(project,{claudeWindow:111}),/invalid_option/);
  assert.throws(()=>change(project,{antigravity:5}),/invalid_option/);
  cmd('boss','bot',{name:'Private',provider:'claude'});
  change({},{claudeWindow:300000,claude:0});
  await chat('boss','meter-fixture');
  const view=()=>state('boss')!.threads!;
  await until(()=>view()?.recent[0]?.threshold===267000);
  assert.equal(view().recent[0]?.capacity,300000);
  assert.deepEqual(view().recent[0]?.breakdown,{messages:183000,autocompact_buffer:33000});
  now+=55*60000;
  await app.sweep();
  assert.equal(view().compacting,false);
});

test('Antigravity threshold overrides are managed, per member and reset on the next launch', async t => {
  const {app,cmd,chat,l,replies,state}=team(t,{chatEngines:engineFixture(t)});
  await app.inspect('antigravity');
  const sid=cmd('agybot','bot',{name:'Private',provider:'antigravity'}).sessionId;
  const h=app.harness!;
  const target={memberId:l.actor(sid)!.id};
  const change=(antigravityWindow:number)=>h.save({...target,compaction:{antigravityWindow},
    version:h.read(target).compaction!.version},'server');
  assert.throws(()=>change(1),/invalid_option/);
  change(400000);
  await chat('agybot','window-test');
  await until(()=>replies('agybot').length===1 && !state('agybot')?.active);
  assert.equal(replies('agybot')[0]?.text,'400000');
  change(0);
  await chat('agybot','window-test');
  await until(()=>replies('agybot').length===2 && !state('agybot')?.active);
  assert.equal(replies('agybot')[1]?.text,'default');
});

test('a Bot can keep its native session and mute rotation independently of the idle timer', async t => {
  let now = Date.now();
  const {app, cmd, state, chat} = team(t, { clock: () => now, chatEngines: engineFixture(t) });
  await app.inspect('claude');
  cmd('boss','bot',{ name:'Boss', provider:'claude' });
  await chat('boss','meter-fixture');
  const view = () => state('boss')!.threads!;
  await until(() => !!view()?.reminder);
  const { token, earliest } = view().reminder!;
  const revision = view().revision;
  const answer = (id: string, action: string) => app.command({ id, sessionId:'boss', kind:'rotationHint', action, token });
  await assert.rejects(answer('early','switch'), /native_changed/);
  now = earliest;
  await answer('day','day');
  assert.equal(view().reminder?.earliest, now + 86_400_000);
  await assert.rejects(answer('late','switch'), /native_changed/);
  now += 86_400_000;
  await answer('week','week');
  assert.equal(view().reminder?.earliest, now + 7 * 86_400_000);
  now += 7 * 86_400_000;
  await answer('keep','continue');
  assert.equal(view().reminder, undefined);
  assert.equal(view().revision, revision);
  await assert.rejects(answer('obsolete','switch'), /native_changed/);
});

test('a switched-away Claude thread can compact without disturbing the selected Codex thread', async t => {
  let now = Date.now();
  const { app, state, replies, chat, cmd } = team(t, {
    clock: () => now, chatEngines: engineFixture(t), idleCompact: true,
  });
  await app.inspect('claude');
  cmd('boss','bot',{ name:'Boss',provider:'claude' });
  await chat('boss','meter-fixture');
  const view = () => state('boss')!.threads!;
  await until(() => !!view()?.reminder);
  cmd('boss','model',{provider:'codex',model:null});
  await chat('boss','hi');
  await until(() => replies('boss').length === 2 && !state('boss')?.active);
  const revision = view().revision;
  now += 55 * 60_000;
  await app.sweep();
  await until(() => view().recent.some(r => r.engine==='claude' && r.auto===1));
  assert.equal(view().revision,revision);
  assert.equal(view().recent.find(r => r.current)?.engine,'codex');
  assert.equal(replies('boss').length,2);
});

test('an unrelated capacity queue and a transient preflight timeout do not consume the idle window', async (t) => {
  let now = Date.now();
  const { app, cmd, state, chat, store } = team(t, {
    maxHosts: 1,
    chatEngines: engineFixture(t),
    clock: () => now,
    idleMs: { bot: 1000 },
  });
  await app.inspect('claude');
  cmd('boss', 'bot', { name: 'Boss', provider: 'claude' });
  cmd('other', 'bot', { name: 'Other' });
  cmd('queued', 'bot', { name: 'Queued' });
  const view = () => state('boss')!.threads!;
  await chat('boss', 'meter-fixture');
  await until(() => view()?.recent[0]?.threshold === 967000);
  now += 54 * 60_000;
  await app.sweep();
  await chat('other', 'hold');
  await until(() => !!state('other')?.active);
  await chat('queued', 'hi');
  await until(() => state('queued')?.waiting === 'capacity');
  const probe = t.mock.method(ChatSession.prototype, 'currentContext', async () => undefined, { times: 1 });
  now += 60_000;
  await app.sweep();
  await until(() => !view().compacting);
  assert.equal(view().compactSkip, 'engine_timeout');
  assert.equal(store.db.prepare('SELECT 1 FROM thread_maintenance').get(), undefined);
  await app.sweep();
  assert.equal(view().compacting, false);
  assert.equal(probe.mock.callCount(), 1);
  now += 30_000;
  await app.sweep();
  await until(() => !view().compacting);
  assert.equal(view().recent[0]!.auto, 1);
  assert.equal(state('queued')?.waiting, 'capacity');
  assert.ok(state('other')?.active);
  now += 60_000;
  await app.sweep();
  assert.equal(view().compacting, false);
  assert.equal(store.db.prepare('SELECT count(*) n FROM thread_maintenance').get()?.n, 1);
});

test('independent native folds may overlap, while the same member cannot be claimed twice', async (t) => {
  let now = Date.now();
  const { app, cmd, state, chat, store } = team(t, { chatEngines: engineFixture(t), clock: () => now });
  await app.inspect('claude');
  for (const id of ['one', 'two']) {
    cmd(id, 'bot', { name: id, provider: 'claude' });
    await chat(id, 'meter-fixture');
    await until(() => !!state(id)?.threads?.recent[0]?.threshold);
  }
  const revision = state('two')!.threads!.compactToken;
  now += 55 * 60_000;
  await app.sweep();
  assert.equal(state('one')!.threads!.compacting, true);
  await app.command({ kind: 'compact', sessionId: 'two', id: 'explicit', revision });
  assert.equal(state('two')!.threads!.compacting, true);
  assert.equal(app.maintenance().active, 0);
  assert.ok(app.maintenance().other >= 2);
  await app.sweep();
  await until(() => !state('one')!.threads!.compacting && !state('two')!.threads!.compacting);
  assert.equal(state('one')!.threads!.recent[0]?.auto, 1);
  assert.equal(state('two')!.threads!.recent[0]?.manual, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM thread_maintenance').get()?.n, 2);
});

test('Codex account check failure before submission leaves the explicit request available', async (t) => {
  const { app, cmd, state, chat, replies, store } = team(t);
  cmd('boss', 'bot', { name: 'Boss' });
  await chat('boss', 'meter-fixture');
  await until(() => replies('boss').length && !state('boss')?.active);
  const view = () => state('boss')!.threads!;
  const revision = view().compactToken;
  t.mock.method(
    CodexSession.prototype,
    'compact',
    async () => {
      throw new Fault('profile_changed', 409);
    },
    { times: 1 },
  );
  await app.command({ kind: 'compact', id: 'before', sessionId: 'boss', revision });
  await until(() => !view().compacting);
  assert.equal(view().compactToken, revision);
  assert.equal(view().compactSkip, 'profile_changed');
  assert.equal(store.db.prepare('SELECT 1 FROM thread_maintenance').get(), undefined);
  await app.command({ kind: 'compact', id: 'retry', sessionId: 'boss', revision });
  await until(() => !view().compacting);
  assert.equal(view().recent[0]?.manual, 1);
  assert.equal(view().compactToken, undefined);
});
