import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CodexSession, type SessionOptions } from '../src/codex/session.ts';
import type { EngineEvent } from '../src/codex/events.ts';
import type { LocalTool } from '../src/codex/requests.ts';
import { Fault } from '../src/common.ts';
import { Discovery } from '../src/discovery.ts';
import { workTools } from '../src/work/tools.ts';
import { team } from './team.ts';
import { fixture, until } from './util.ts';

const launch = { ...fixture, args: [join(import.meta.dirname, 'fixtures', 'resume.mjs')] };
async function open(t: TestContext, options: SessionOptions) {
  const events: EngineEvent[] = [];
  const calls: string[] = [];
  let aborted = false;
  const tools = options.tools ?? ['old', 'work_current', 'memory_index'].map(
    (name): LocalTool => ({
      name,
      description: name,
      tracked: true,
      inputSchema: { type: 'object', properties: { mode: { type: 'string' } } },
      async run({ mode }, signal) {
        calls.push(String(mode));
        if (mode === 'denied') throw new Fault('memory_unavailable', 403);
        if (mode === 'slow')
          await new Promise<void>((r) =>
            signal.addEventListener('abort', () => {
              aborted = true;
              r();
            }),
          );
        return name + ' ok';
      },
    }),
  );
  const session = await CodexSession.open(launch, { ...options, tools }, (e) => events.push(e));
  t.after(async () => {
    await session.close();
  });
  const ask = async (mode: string) => {
    const id = await session.send(mode);
    await until(() => !session.busy);
    const event = events.find((e) => e.type === 'message.completed' && e.turnId === id);
    assert.ok(event?.type === 'message.completed');
    return event.text;
  };
  return { session, ask, calls, events, aborted: () => aborted };
}

test('fresh, ordinary managed and unmarked resumes never start a compatibility server', async (t) => {
  const first = await open(t, {});
  assert.deepEqual(first.session.dynamicToolNames, [
    'botmeld_ask',
    'botmeld_consult',
    'botmeld_old',
    'botmeld_work_current',
    'botmeld_memory_index',
  ]);
  assert.equal(await first.ask('list'), '');
  const same = await open(t, { nativeId: 'normal', resumeTools: first.session.dynamicToolNames });
  assert.deepEqual(same.session.dynamicToolNames, first.session.dynamicToolNames);
  assert.equal(await same.ask('list'), '');
  const native = await open(t, { nativeId: 'untouched' });
  assert.equal(await native.ask('list'), '');
});

test('Codex owns plain tool_search on fresh threads and old registrations keep their original names', async t => {
  const tools = ['tool_search', 'botmeld_existing'].map((name): LocalTool => ({
    name, description: 'Use tool_search', inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'from tool_search', enum: ['tool_search'] },
    } }, run: async () => 'ok',
  }));
  const fresh = await open(t, { tools, instructions: 'Test profile: tool_search' });
  const names = fresh.session.dynamicToolNames;
  assert.deepEqual(names, ['botmeld_ask', 'botmeld_tool_search', 'botmeld_existing']);
  const resumed = await open(t, { tools, nativeId: 'fresh', resumeTools: names });
  assert.deepEqual(resumed.session.dynamicToolNames, names);
  assert.equal(await resumed.ask('list'), '');
  const legacy = ['botmeld_ask', 'tool_search'];
  const old = await open(t, { tools: tools.slice(0, 1), nativeId: 'legacy', resumeTools: legacy });
  assert.deepEqual(old.session.dynamicToolNames, legacy);
  assert.equal(await old.ask('list'), '');
  assert.equal(tools[0]!.name, 'tool_search');
  await assert.rejects(open(t, { tools: [tools[0]!, { ...tools[0]!, name: 'botmeld_tool_search' }] }), /invalid_config/);
});

test('managed Codex threads can discover and receive the new Worker archive tool without replacing their catalog', async t => {
  const { chat, w, l } = team(t);
  const bot = w.register('atlas');
  await chat('atlas', 'hold');
  await until(() => l.state('atlas')?.active?.phase === 'running');
  const state = l.state('atlas')!;
  const tools = workTools(w, bot, state);
  new Discovery(w, () => []).register(state, tools);
  const search = tools.find(x => x.name === 'capability_search')!;
  const result = JSON.parse(await search.run({ query: '归档暂停的 Worker' }, new AbortController().signal));
  assert.equal(result.matches[0].id, 'work_archive_worker');
  const saved = ['botmeld_ask', ...tools.filter(x => x.name !== 'work_archive_worker').map(x => 'botmeld_' + x.name)];
  const resumed = await open(t, { tools, nativeId: 'managed', resumeTools: saved });
  assert.equal(await resumed.ask('list'), 'botmeld_work_archive_worker');
  assert.deepEqual(resumed.session.dynamicToolNames, saved);
});

test('existing Worker managers can discover editing without replacing their thread', async t => {
  const {chat, w, l} = team(t);
  const bot = w.register('manager');
  await chat('manager','hold');
  await until(() => l.state('manager')?.active?.phase === 'running');
  const state = l.state('manager')!;
  const tools = workTools(w, bot, state);
  new Discovery(w, () => []).register(state, tools);
  const search = tools.find(x => x.name === 'capability_search')!;
  const result = JSON.parse(await search.run({query:'置顶 Worker 改名'}, new AbortController().signal));
  assert.equal(result.matches[0].id, 'work_configure_worker');
  const saved = ['botmeld_ask', ...tools.filter(x => x.name !== 'work_configure_worker').map(x => 'botmeld_' + x.name)];
  const resumed = await open(t, {tools,nativeId:'managed',resumeTools:saved});
  assert.equal(await resumed.ask('list'), 'botmeld_work_configure_worker');
  assert.deepEqual(resumed.session.dynamicToolNames, saved);
});

test('reopening the same missing-tool catalog keeps its public prefix scoped to the native thread', async (t) => {
  const alias = async (nativeId: string, resumeTools: string[]) => {
    const s = await open(t, { nativeId, resumeTools });
    const name = await s.ask('alias');
    assert.match(name, /^botmeld_[a-f0-9]{16}$/);
    await s.session.close();
    return name;
  };
  const tools = ['botmeld_ask', 'old', 'work_current'];
  const original = await alias('managed', tools);
  assert.equal(await alias('managed', tools), original);
  assert.notEqual(await alias('different', tools), original);
  assert.notEqual(await alias('managed', ['botmeld_ask']), original);
});

test('a verified profile change keeps the legacy tool relay alive and a busy peer blocks injection', async t => {
  const s = await open(t, { nativeId: 'managed', resumeTools: ['botmeld_ask', 'old', 'work_current'] });
  assert.equal(await s.ask('ok'), 'memory_index ok');
  // Simulate only the shared writer's idle check, retaining the real wire and MCP relay.
  let busy = true;
  const prompt = { base: 'existing instructions', profile: 'old' };
  Reflect.set(s.session, 'sharedInstructions', prompt);
  Reflect.set(s.session, 'shared', { async idle() { if (busy) throw new Fault('thread_busy', 409); } });
  try {
    await assert.rejects(s.session.updateSharedProfile('blocked'), /thread_busy/);
    assert.equal(prompt.profile, 'old');
    busy = false;
    await s.session.updateSharedProfile('new');
    assert.deepEqual(prompt, { base: 'existing instructions', profile: 'new' });
  } finally {
    Reflect.set(s.session, 'shared', undefined);
  }
  assert.equal(await s.ask('socket-first'), 'memory_index ok');
  assert.deepEqual(s.calls, ['ok','socket-first']);
});

test('a private relay exposes only missing tools and requires both native events and exact MCP metadata', async (t) => {
  const s = await open(t, { nativeId: 'managed', resumeTools: ['botmeld_ask', 'old', 'work_current'] });
  assert.equal(await s.ask('list'), 'botmeld_consult,memory_index');
  assert.deepEqual(s.session.dynamicToolNames, ['botmeld_ask', 'old', 'work_current']);
  for (const mode of ['duplicate', 'helper', 'stale']) assert.equal(await s.ask(mode), 'tool_unavailable');
  assert.equal(await s.ask('mismatch'), 'cancelled');
  assert.equal(await s.ask('socket-first'), 'memory_index ok');
  assert.equal(await s.ask('replay'), 'memory_index ok|tool_unavailable');
  assert.equal(await s.ask('denied'), 'memory_unavailable');
  assert.deepEqual(s.calls, ['socket-first', 'replay', 'denied']);
  assert.doesNotMatch(JSON.stringify(s.events), /BOTMELD_|botmeld-resume-/);
});

test('explicit conversion keeps the original routed questions, consult semantics and request lifecycle', async (t) => {
  const s = await open(t, { nativeId: 'converted', resumeTools: [] });
  assert.equal(await s.ask('list'), 'botmeld_ask,botmeld_consult,memory_index,old,work_current');
  assert.deepEqual(s.session.dynamicToolNames, []);
  for (const mode of ['ask', 'consult']) {
    const result = s.ask(mode);
    const request = () =>
      s.events.filter((e) => e.type === 'request.opened').find((e) => e.via === 'botmeld_' + mode);
    await until(request);
    const opened = request()!;
    assert.ok(opened.request.kind === 'question');
    assert.equal(!!opened.request.routine, mode === 'consult');
    s.session.answer(opened.requestId, { answers: { answer: ['B'] } });
    assert.throws(
      () => s.session.answer(opened.requestId, { answers: { answer: ['A'] } }),
      /request_expired/,
    );
    assert.equal(await result, 'B');
  }
  assert.equal(s.events.filter((e) => e.type === 'request.closed').length, 2);
});

test('interrupt aborts the exact mediated tool without affecting another thread', async (t) => {
  const a = await open(t, { nativeId: 'a', resumeTools: [] });
  const b = await open(t, { nativeId: 'b', resumeTools: [] });
  const turn = await a.session.send('slow');
  await until(() => a.calls.length === 1);
  const result = await a.session.interrupt(turn);
  assert.equal(result.model, 'interrupted');
  assert.equal(result.effects, 'none');
  assert.equal(a.aborted(), true);
  assert.equal(await b.ask('ok'), 'memory_index ok');
});

test('an invalid handshake or lost relay fails closed', async (t) => {
  await assert.rejects(open(t, { nativeId: 'forged', resumeTools: [] }), /resume_tools_unavailable/);
  const s = await open(t, { nativeId: 'drop', resumeTools: [] });
  await s.session.send('disconnect');
  await until(() => s.session.stopped);
  assert.ok(s.events.some((e) => e.type === 'engine.failed' && e.code === 'resume_tools_unavailable'));
  assert.deepEqual(s.calls, []);
});

test('managed pre-catalog threads get the current delegate and assign schemas on the private relay', async (t) => {
  const names = ['work_delegate', 'work_assign', 'work_routine', 'history_read', 'work_capabilities'];
  const tools: LocalTool[] = names.map((name) => ({
    name, description: name, inputSchema: { type: 'object', properties: {} }, async run() { return ''; },
  }));
  const saved = ['botmeld_ask', 'work_delegate', 'work_assign', 'work_routine', 'history_read'];
  const old = await open(t, { nativeId: 'older', resumeTools: saved, tools });
  assert.deepEqual(old.session.dynamicToolNames, saved);
  assert.equal(await old.ask('list'), 'history_read,work_assign,work_capabilities,work_delegate,work_routine');
  const current = await open(t, { nativeId: 'current', resumeTools: [...saved, 'work_capabilities'], tools });
  assert.equal(await current.ask('list'), '');
});

test('pre-studio Codex sessions can discover current proposal, configuration and rewrite schemas', async t => {
  const saved = ['bot_propose', 'work_configure_bot', 'profile_update', 'memory_write'];
  const names = [...saved, 'bot_appearance'];
  const tools: LocalTool[] = names.map(name => ({
    name, description: name, inputSchema: { type:'object', properties:{} }, async run() { return ''; },
  }));
  const old = await open(t, { nativeId: 'older', resumeTools: ['botmeld_ask', ...saved], tools });
  assert.equal(await old.ask('list'), [...names].sort().join(','));
  const current = await open(t, { nativeId: 'current', resumeTools: ['botmeld_ask', ...names], tools });
  assert.equal(await current.ask('list'), '');
});

test('legacy Codex project sessions receive the scoped memory writer without rotating the thread', async t => {
  const tools: LocalTool[] = ['memory_write','memory_index'].map(name=>({
    name, description:name, inputSchema:{type:'object',properties:{}}, async run(){return ''},
  }));
  const resumeTools = ['botmeld_ask','botmeld_memory_write','botmeld_memory_index'];
  const old = await open(t,{nativeId:'older',resumeTools,tools,legacyMemory:true});
  assert.equal(await old.ask('list'),'botmeld_memory_write');
  const current = await open(t,{nativeId:'current',resumeTools,tools});
  assert.equal(await current.ask('list'),'');
});
