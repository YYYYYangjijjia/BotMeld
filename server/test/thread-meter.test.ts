import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type State, type JournalEvent, type Source } from '../src/store.ts';
import { targetOf, Threads } from '../src/threads.ts';
import { binding } from '../src/handoff.ts';
import { idleDefaults, workerModes } from '../src/context-policy.ts';
import { notification } from '../src/codex/events.ts';
import { PromptMeter } from '../src/usage-meter.ts';

test('Codex Worker rotation needs repeated poor compactions by default, even after days idle', (t) => {
  const now = Date.now();
  const store = new Store(':memory:', 'test', () => now);
  t.after(() => store.close());
  const threads = new Threads(store, () => now);
  const target = { sessionId: 'worker', engine: 'codex', accountKey: 'account', nativeId: 'native' };
  const key = binding(target);
  const old = now - 3 * 86_400_000;
  store.db
    .prepare(
      'INSERT INTO managed_threads(key,session,engine,account,native,used,capacity) VALUES(?,?,?,?,?,220000,258400)',
    )
    .run(key, target.sessionId, target.engine, target.accountKey, target.nativeId);
  store.db
    .prepare(
      "INSERT INTO thread_meter(key,turn,requests,completed_at,baseline,baseline_window) VALUES(?,'now',6,?,205000,258400)",
    )
    .run(key, old);
  assert.equal(threads.workerCandidate(target), false);
  assert.equal(
    threads.workerCandidate(target, { ...idleDefaults, codexRotation: workerModes.frequentOrIdle }),
    true,
  );
  const insert = store.db.prepare(
    'INSERT INTO thread_compactions(key,turn,item,at,requests) VALUES(?,?,?,?,?)',
  );
  insert.run(key, 'first', 'a', old, 3);
  assert.equal(threads.workerCandidate(target), false);
  insert.run(key, 'second', 'b', old, 4);
  assert.equal(threads.workerCandidate(target), true);
  assert.equal(threads.workerCandidate(target, { ...idleDefaults, codexRotation: workerModes.off }), false);
  store.db.prepare('UPDATE thread_meter SET baseline=150000 WHERE key=?').run(key);
  assert.equal(threads.workerCandidate(target), false);
});

test('Claude separates the most recent model input from prompt costs, partial frames and replays', () => {
  const meter = new PromptMeter();
  const frame = (id: string, cached?: number) =>
    meter.claude({
      type: 'assistant',
      message: {
        id,
        usage: {
          input_tokens: 300,
          cache_creation_input_tokens: 200,
          cache_read_input_tokens: cached,
          output_tokens: 70,
        },
      },
    });
  frame('one', 90000);
  frame('two', 90000);
  const sample = frame('three', 90000)!;
  assert.equal(sample.fresh! + sample.reads! + sample.writes!, 271500);
  assert.equal(meter.lastClaudeInput, 90500);
  frame('one', 100000);
  assert.equal(meter.lastClaudeInput, undefined);
  frame('four');
  assert.equal(meter.lastClaudeInput, null);
  meter.claude({ type: 'result', usage: { input_tokens: 999999, output_tokens: 2000 } });
  assert.equal(meter.lastClaudeInput, undefined);
});

test('Codex keeps the current inference and its own capacity separate from cumulative usage', () => {
  for (const capacity of [258400, undefined, -1, 1.1, 100000, 0]) {
    const event = notification('thread/tokenUsage/updated', {
      turnId: 'turn',
      tokenUsage: {
        last: { totalTokens: 211000 },
        total: { totalTokens: 450000 },
        modelContextWindow: capacity,
      },
    });
    assert.ok(event?.type === 'usage.updated');
    assert.equal(event.contextTokens, 211000);
    assert.equal(event.capacity, capacity === 258400 ? 258400 : undefined);
  }
  const tool = notification('item/completed', {
    turnId: 'turn',
    item: { type: 'mcpToolCall', id: 'tool', tool: 'contextCompaction' },
  });
  assert.ok(tool?.type === 'tool.completed' && tool.tool !== 'contextCompaction');
});

test('native idle and compaction evidence survive restart, switch, replay and a short follow-up', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-meter-'));
  let now = 10000,
    seq = 0;
  const clock = () => now;
  const open = () => new Store(join(root, 'test.db'), 'test', clock);
  let store = open(),
    threads = new Threads(store, clock);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const binding = { accountKey: 'account', nativeId: 'native', model: 'model' };
  const s: State = {
    id: 'userbot',
    role: 'bot',
    paused: false,
    archived: false,
    queue: [],
    binding,
    chatBindings: { claude: { ...binding, nativeId: 'second' } },
  };
  const codex = targetOf(s)!;
  const other = targetOf(s, 'claude')!;
  const current = () => threads.view(codex).recent.find((r) => r.current)!;
  const emit = (event: JournalEvent, source: Source = 'codex') =>
    threads.project({ sessionId: s.id, event, seq: ++seq, at: now, source }, s);
  const start = (turnId: string, source: Source = 'codex') => {
    s.active = { turnId, phase: 'running', questions: [] };
    const gap = emit({ type: 'turn.started', turnId }, source);
    assert.equal(
      emit({ type: 'input.delivery', delivery: 'delivered', evidence: 'native_item', turnId }, source),
      undefined,
    );
    return gap;
  };
  const end = (turnId: string, source: Source = 'codex') => {
    s.active = undefined;
    emit({ type: 'turn.completed', turnId, status: 'completed' }, source);
  };
  const usage = (turnId: string, contextTokens: number, capacity?: number) =>
    emit({ type: 'usage.updated', turnId, contextTokens, capacity });
  const compact = {
    type: 'tool.completed',
    tool: 'contextCompaction',
    turnId: 'first',
    status: 'completed',
    itemId: 'operation',
  } as const;
  emit({ type: 'host.ready' });
  start('first');
  usage('first', 211000, 258400);
  emit({ ...compact, status: 'failed' });
  assert.equal(current().used, 211000);
  emit(compact);
  assert.equal(current().used, undefined);
  assert.equal(current().capacity, undefined);
  usage('first', 99500, 258400);
  end('first');
  const completed = now;
  const prior = threads.activity(codex)!;
  assert.equal(prior.requests, 1);
  assert.equal(prior.idleSince, completed);
  store.close();
  store = open();
  threads = new Threads(store, clock);
  now += 7 * 86_400_000;
  emit({ type: 'host.ready', resumed: true });
  emit(compact);
  end('first');
  assert.equal(current().lastAt, completed);
  assert.equal(current().used, 99500);
  assert.equal(current().compactions, 1);
  assert.equal(threads.precompactBlock(codex, 90000), 'no_new_work');
  emit({ type: 'host.ready', provider: 'claude' });
  start('other', 'claude');
  threads.estimate(other, 'other', 90500);
  end('other', 'claude');
  assert.equal(threads.activity(other)?.lastInput, 90500);
  assert.equal(threads.activity(other)?.idleSince, now);
  assert.equal(threads.precompactBlock(other, 90000), 'unknown_context');
  assert.equal(threads.activity(codex)?.idleSince, completed);
  assert.equal(threads.precompactBlock(codex, 90000), 'no_new_work');
  assert.deepEqual(start('short'), {
    turn: 'short',
    idleMs: 7 * 86_400_000,
    modelChanged: false,
    compacted: true,
  });
  usage('short', 100010, 258400);
  usage('first', 220000, 258400);
  assert.equal(current().used, 100010);
  assert.equal(threads.precompactBlock(codex, 100000), 'no_new_work');
  end('short');
  assert.equal(threads.precompactBlock(codex, 100000), 'little_growth');
  start('larger');
  usage('larger', 110000, 258400);
  end('larger');
  assert.equal(threads.activity(codex)?.requests, 3);
  assert.equal(threads.precompactBlock(codex, 100000), undefined);
  usage('larger', 120000);
  assert.equal(current().capacity, undefined);
  assert.equal(threads.precompactBlock(codex, 100000), 'unknown_context');
  s.active = { turnId: 'unconfirmed', phase: 'running', questions: [] };
  emit({ type: 'turn.started', turnId: 'unconfirmed' });
  emit({ type: 'input.delivery', delivery: 'submitted', turnId: 'unconfirmed' });
  end('unconfirmed');
  assert.equal(threads.activity(codex)?.requests, 3);
  assert.equal(threads.activity(codex)?.idleSince, undefined);
  assert.equal(start('compressed'), undefined);
  emit({ ...compact, turnId: 'compressed' });
  usage('compressed', 70000, 258400);
  end('compressed');
  now += 10 * 60_000;
  start('large');
  usage('large', 120000, 258400);
  end('large');
  assert.equal(threads.precompactBlock(codex, 100000), 'cooldown');
  now += 50 * 60_000;
  assert.equal(threads.precompactBlock(codex, 100000), undefined);
  start('different-window');
  usage('different-window', 120000, 400000);
  end('different-window');
  assert.equal(threads.precompactBlock(codex, 100000), undefined);
  s.binding!.model = 'other-model';
  assert.equal(start('different-model')?.modelChanged, true);
  usage('different-model', 120000, 258400);
  end('different-model');
  assert.equal(threads.precompactBlock(codex, 100000), 'little_growth');
  start('recovered');
  usage('recovered', 170000, 258400);
  emit({ type: 'turn.completed', turnId: 'recovered', status: 'completed', reconciled: true });
  assert.equal(threads.activity(codex)?.idleSince, undefined);
  assert.equal(threads.precompactBlock(codex, 100000), 'no_new_work');
});

test('idle evaluation has a floor, a ceiling and a cooldown', async () => {
  const { claudeContext, evaluationPoint, cooldown, minute } = await import('../src/context-policy.ts');
  const data = {
    totalTokens: 2172,
    rawMaxTokens: 1_000_000,
    autoCompactThreshold: 967_000,
    isAutoCompactEnabled: true,
  };
  assert.deepEqual(claudeContext({ ...data, private: 'PRIVATE' }), {
    contextTokens: 2172,
    capacity: 1000000,
    threshold: 967000,
  });
  assert.equal(claudeContext({ ...data, totalTokens: 1_000_001 }), undefined);
  assert.equal(claudeContext({ ...data, isAutoCompactEnabled: false })?.threshold, undefined);
  assert.equal(claudeContext({ input_tokens: 271500 }), undefined);
  for (const capacity of [300000, 400000, 500000, 1000000])
    assert.equal(evaluationPoint('claude', capacity, capacity - 33000), 200000);
  assert.equal(evaluationPoint('antigravity', 1048576), 200000);
  assert.equal(evaluationPoint('codex', 258400), 193800);
  const detail = claudeContext({
    ...data,
    totalTokens: 248000,
    categories: [
      { kind: 'used', id: 'messages', tokens: 183000 },
      { kind: 'buffer', id: 'autocompact_buffer', tokens: 33000 },
      { kind: 'free', id: 'free_space', tokens: 718000 },
      { kind: 'deferred', id: 'system_tools', tokens: 22000 },
      { kind: 'used', id: 'sensitive_name', tokens: 800 },
    ],
  });
  assert.deepEqual(detail?.breakdown, { messages: 183000, autocompact_buffer: 33000, free_space: 718000 });
  assert.equal(evaluationPoint('claude', 200000, 167000), 133600);
  assert.equal(evaluationPoint('claude', 100000, 67000), 100000);
  assert.equal(cooldown(), 25 * minute);
});

test('a 1h cache write grants a bounded window and a lost receipt cannot rearm it', () => {
  let now = 1000;
  const store = new Store(':memory:', 'test', () => now);
  try {
    const threads = new Threads(store, () => now);
    const state: State = {
      id: 'person',
      role: 'bot',
      queue: [],
      archived: false,
      paused: false,
      chatBindings: { claude: { accountKey: 'acct', model: 'model', nativeId: 'id' } },
    };
    const t = targetOf(state, 'claude')!;
    let seq = 0;
    const emit = (event: JournalEvent) =>
      threads.project({ sessionId: state.id, event, seq: ++seq, at: now, source: 'claude' }, state);
    emit({ type: 'host.ready', provider: 'claude' });
    const turnId = 'request';
    state.active = { turnId, phase: 'running', questions: [] };
    emit({ type: 'turn.started', turnId });
    emit({ type: 'input.delivery', turnId, evidence: 'native_item', delivery: 'delivered' });
    const usage = {
      type: 'usage.updated',
      turnId,
      contextTokens: 211000,
      capacity: 1000000,
      threshold: 967000,
    } as const;
    emit(usage);
    emit({ type: 'turn.completed', turnId, status: 'completed' });
    state.active = undefined;
    now += 55 * 60000;
    // With no cache telemetry the main conversation uses the estimated idle window.
    assert.equal(threads.due(t), true);
    // Enough measured growth, even if a speculative 50% savings test would reject it.
    store.db.exec('UPDATE thread_meter SET compact_at=1,baseline=170000,baseline_window=1000000');
    assert.equal(threads.due(t), true);
    emit({ ...usage, cacheMinutes: 5 });
    assert.equal(threads.due(t), false);
    emit({ ...usage, cacheMinutes: 60 });
    assert.equal(threads.due(t), true);
    now += 4 * 60000;
    assert.equal(threads.due(t), false);
    now -= 4 * 60000;
    const token = threads.activity(t)!.token;
    threads.claim(t, token, 'auto');
    const restarted = new Threads(store, () => now);
    assert.equal(restarted.due(t), false);
    assert.throws(() => restarted.claim(t, token, 'auto'), /not_idle/);
    assert.equal(restarted.view(t).recent[0]?.unknown, true);
  } finally {
    store.close();
  }
});

test('Claude idle time starts after real work ends even if one tool-heavy turn spans the cache window', (t) => {
  const minute = 60_000;
  let now = 1000;
  const store = new Store(':memory:', 'test', () => now);
  t.after(() => store.close());
  const threads = new Threads(store, () => now);
  const turnId = 'long-turn';
  const state: State = {
    id: 'lead',
    role: 'bot',
    queue: [],
    archived: false,
    paused: false,
    chatBindings: { claude: { accountKey: 'acct', model: 'model', nativeId: 'id' } },
    active: { turnId, phase: 'running', questions: [] },
  };
  const target = targetOf(state, 'claude')!;
  let seq = 0;
  const emit = (event: JournalEvent) =>
    threads.project({ sessionId: state.id, event, seq: ++seq, at: now, source: 'claude' }, state);
  emit({ type: 'host.ready', provider: 'claude' });
  emit({ type: 'turn.started', turnId });
  emit({ type: 'input.delivery', turnId, evidence: 'native_item', delivery: 'delivered' });
  now += 70 * minute;
  emit({ type: 'turn.completed', turnId, status: 'completed' });
  state.active = undefined;
  emit({
    type: 'usage.updated',
    turnId,
    contextTokens: 211000,
    capacity: 1000000,
    threshold: 967000,
    cacheMinutes: 60,
  });
  now += 54 * minute;
  assert.equal(threads.due(target), false);
  now += minute;
  const restored = new Threads(store, () => now);
  assert.equal(restored.due(target), true);
  assert.equal(restored.due(target, { ...idleDefaults, claude: 0 }), false);
  now += 5 * minute;
  assert.equal(restored.due(target), false);
});
