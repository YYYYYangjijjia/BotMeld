import { deferredCodex } from '../src/codex/host.ts';
import { workspaceKey } from '../src/runtime.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { fixture, until } from './util.ts';
import { engineFixture } from './chat-fixture.ts';

function scenario(t: TestContext, onlyClaude = false, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bm-continuity-'));
  const trace = join(root, 'inputs');
  const chatEngines = engineFixture(t, trace);
  const launch = { ...fixture, env, cwd: root, ...(onlyClaude && { bin: join(root, 'absent-codex') }) };
  const open = () =>
    new Runtime(new Store(join(root, 'data.db'), 'isolated'), { launch, chatEngines, autoRegister: true });
  let app = open();
  const close = async () => {
    await app.shutdown();
    app.store.close();
  };
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  let counter = 0;
  const cmd = (sessionId: string, kind: string, extra: Record<string, unknown>) =>
    app.work.command({ id: 'cmd' + ++counter, sessionId, kind, ...extra });
  const send = async (sessionId: string, text: string, id = 'chat' + ++counter) => {
    await app.command({ id, sessionId, kind: 'message', text });
    await until(
      () =>
        app.messages
          .page(sessionId, 0, 100)
          .messages.some((m) => m.id === id && m.delivery === 'delivered') &&
        !app.work.ledger.state(sessionId)?.active,
    );
  };
  const inputs = () =>
    readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sid: string; text: string });
  return {
    get app() {
      return app;
    },
    cmd,
    send,
    inputs,
    async restart() {
      await close();
      app = open();
    },
  };
}

test('Claude → Codex → restart → Claude receives live B once, in the original thread, without withdrawn bodies', async (t) => {
  const x = scenario(t);
  const { cmd, send, inputs } = x;
  await x.app.inspect('claude');
  const sid = cmd('admin', 'project', {
    projectId: 'p',
    name: 'Paper',
    coordinator: { provider: 'claude', model: 'sonnet' },
  }).sessionId;
  const other = cmd('admin', 'project', { projectId: 'q', name: 'Other' }).sessionId;
  await send(sid, 'Plan A');
  const claude = x.app.work.ledger.state(sid)!.chatBindings!.claude!;
  assert.equal(inputs()[0]!.text, 'Plan A');
  cmd(sid, 'model', { provider: 'codex', model: null });
  await send(sid, 'obsolete choice', 'choice');
  await send(sid, 'withdraw this text', 'removed');
  for (const op of [
    { kind: 'edit' as const, messageId: 'choice', text: 'Use plan B, cap at 10' },
    { kind: 'withdraw' as const, messageId: 'removed' },
  ]) {
    await x.app.command({ ...op, id: 'change' + op.messageId, version: 1, sessionId: sid });
    await until(() => !x.app.work.ledger.state(sid)?.active && !x.app.work.ledger.state(sid)?.queue.length);
  }
  for (const [sessionId, text] of [
    [sid, 'confirmed B'],
    [other, 'other project'],
  ] as const)
    x.app.work.board.command({
      id: 'decision' + sessionId,
      sessionId,
      kind: 'decision',
      confirmed: true,
      text,
    });
  x.app.store.transaction(() =>
    x.app.store.append(
      sid,
      {
        type: 'tool.completed',
        turnId: 'changechoice',
        itemId: 'item',
        tool: 'fileChange',
        status: 'completed',
        files: ['results.csv', '../private', 'auth.json'].map((path) => ({ operation: 'update', path })),
      },
      'codex',
    ),
  );
  await until(
    () =>
      x.app.snapshot().sessions.length === 2 &&
      x.app.snapshot().sessions.every((s) => !s.active && !s.queue.length),
  );
  await x.restart();
  await x.app.inspect('claude');
  cmd(sid, 'model', { provider: 'claude', model: 'sonnet' });
  await send(sid, 'continue', 'resume');
  const last = inputs().at(-1)!;
  assert.equal(last.sid, claude.nativeId);
  for (const wanted of ['Use plan B, cap at 10', 'confirmed B', 'results.csv', 'withdrawn', 'input:choice@1'])
    assert.ok(last.text.includes(wanted), wanted);
  assert.doesNotMatch(last.text, /Plan A|obsolete choice|withdraw this text|other project|auth.json|private/);
  assert.ok(last.text.endsWith('continue'));
  const cursor = x.app.continuity.batches.cursor({ sessionId: sid, engine: 'claude', ...claude });
  assert.ok(cursor > 0);
  await send(sid, 'continue', 'resume');
  await send(sid, 'no duplicate');
  assert.deepEqual(
    inputs()
      .map((v) => v.text)
      .slice(2),
    ['no duplicate'],
  );
  cmd(sid, 'model', { provider: 'codex', model: null });
  await send(sid, 'new constraint only');
  cmd(sid, 'model', { provider: 'claude', model: 'sonnet' });
  await send(sid, 'continue again');
  assert.match(inputs().at(-1)!.text, /new constraint only/);
  assert.doesNotMatch(inputs().at(-1)!.text, /confirmed B|results.csv|cap at 10|withdrawn/);
  assert.doesNotMatch(
    JSON.stringify(x.app.store.after(0, 256).filter((e) => e.source === 'user')),
    /BotMeld handoff/,
  );
});

test('quick chats keep native inputs free of automatic work context', async (t) => {
  const x = scenario(t);
  await x.app.inspect('claude');
  x.cmd('quick', 'chat', { name: 'Quick' });
  await x.send('quick', 'exploration');
  x.cmd('quick', 'model', { provider: 'claude', model: 'sonnet' });
  await x.send('quick', 'new topic');
  assert.equal(x.inputs()[0]!.text, 'new topic');
  assert.equal(x.app.store.db.prepare('SELECT 1 FROM handoff_inputs').get(), undefined);
});

test('Claude-only team works without a Codex executable or valid Codex configuration', async (t) => {
  const x = scenario(t, true);
  const prior = process.env.CODEX_HOME;
  const home = mkdtempSync(join(tmpdir(), 'bm-unrelated-config-'));
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'config.toml'), '[broken');
  const options = { launch: deferredCodex(home), harness: {} };
  const key = workspaceKey(options);
  assert.throws(() => options.launch.args, /invalid_codex_config/);
  new Store(':memory:', key, Date.now, () => workspaceKey({ launch: options.launch })).close();
  await x.app.inspect('claude');
  const provider = { provider: 'claude', model: 'sonnet' };
  const { sessionId: sid } = x.cmd('admin', 'project', {
    projectId: 'p',
    name: 'Paper',
    coordinator: provider,
    team: [{ name: 'peer', ...provider }],
  });
  x.cmd('alice', 'bot', { name: 'Alice', ...provider });
  const joined = x.cmd('alice', 'access', { projectId: 'p', mode: 'join' });
  assert.equal(x.app.work.ledger.member(joined.memberId!).provider, 'claude');
  await x.send(sid, 'hello');
  const native = x.app.work.ledger.state(sid)!.chatBindings!.claude!.nativeId;
  x.app.work.board.command({ id: 'post', kind: 'post', sessionId: sid, text: 'Team brief' });
  const task = x.cmd(sid, 'delegate', { title: 'Review', brief: 'Check data' }).taskId!;
  const l = x.app.work.ledger;
  await until(
    () => l.task(task).status === 'submitted' && !l.state(sid)?.queue.length && !l.state(sid)?.active,
  );
  assert.equal(l.task(task).reports.at(-1)?.summary, 'checked');
  x.cmd(sid, 'control', { taskId: task, version: l.task(task).version, from: 'panel', action: 'accept' });
  const scope = { scope: 'project:p', sid };
  assert.equal(x.app.notes.dreams.list(scope).unavailable, true);
  assert.throws(() => x.app.notes.dreams.edit(scope, { action: 'dream' }), /dream_unsupported/);
  await x.restart();
  await x.send(sid, 'after restart');
  assert.equal(x.app.work.ledger.state(sid)?.chatBindings?.claude?.nativeId, native);
  assert.equal(x.app.work.ledger.task(task).status, 'accepted');
  assert.equal(
    x.app.store.sessions().every((s) => !s.binding),
    true,
  );
  assert.equal(x.app.work.board.page(x.app.work.ledger.actor(sid)!.id, 'p').items[0]?.text, 'Team brief');
});

test('long chat switches Claude → Codex → Antigravity → original Claude, with bounded pairs, earlier search and no source process', async (t) => {
  const x = scenario(t);
  await x.app.inspect('claude');
  x.cmd('alice', 'bot', { name: 'Alice', provider: 'claude', model: 'sonnet' });
  await x.send('alice', '早期设计：移动端首页，独立会话单列');
  for (let i = 0; i < 25; i++) await x.send('alice', 'Discuss ' + i + ' ' + '案例'.repeat(40));
  await x.send('alice', '选择第二个方案');
  const claude = x.app.work.ledger.state('alice')!.chatBindings!.claude!;
  await x.restart();
  x.cmd('alice', 'model', { provider: 'codex', model: null });
  await x.send('alice', '继续');
  const latest = () => x.app.messages.page('alice', 0, 100).messages.at(-1)!.text;
  const text = latest();
  assert.match(text, /history_read/);
  assert.doesNotMatch(text, /独立会话单列/);
  const packet = JSON.parse(text.split('\n')[1]!);
  const history = packet.changes.find((c: { kind: string }) => c.kind === 'conversation').history;
  assert.ok(history.omitted);
  assert.ok(JSON.stringify(history.lines).length <= 3600);
  assert.deepEqual(
    history.lines.slice(-2).map((v: { text: string }) => v.text),
    ['选择第二个方案', 'Claude'],
  );
  await x.send(
    'alice',
    'Test tool:' + JSON.stringify({ tool: 'history_read', args: { query: '首页 移动端' } }),
  );
  assert.equal(JSON.parse(latest()).items[0].text, '早期设计：移动端首页，独立会话单列');
  await x.app.inspect('antigravity');
  x.cmd('alice', 'model', { provider: 'antigravity', model: 'gem' });
  await x.send('alice', '另一个视角');
  assert.match(x.inputs().at(-1)!.text, /BotMeld handoff/);
  await x.app.inspect('claude');
  x.cmd('alice', 'model', { provider: 'claude', model: 'sonnet' });
  await x.send('alice', '切回来');
  const back = x.inputs().at(-1)!;
  assert.equal(back.sid, claude.nativeId);
  assert.match(back.text, /另一个视角/);
  assert.doesNotMatch(back.text, /Discuss 24/);
  await x.send('alice', '照常交流');
  assert.equal(x.inputs().at(-1)!.text, '照常交流');
});

test('a verified missing managed Codex thread gets a fresh cursor on the same account before dispatch', async (t) => {
  const x = scenario(t, false, { MISSING_RESUME: 'yes' });
  x.cmd('alice', 'bot', { name: 'Alice' });
  await x.send('alice', 'A 混排，B 单列，C 隐藏');
  await x.send('alice', '采用 B');
  const before = x.app.work.ledger.state('alice')!.binding!;
  await x.restart();
  await x.send('alice', '继续');
  const after = x.app.work.ledger.state('alice')!.binding!;
  assert.notEqual(after.nativeId, before.nativeId);
  assert.equal(after.accountKey, before.accountKey);
  const latest = () => x.app.messages.page('alice', 0, 100).messages.at(-1)!.text;
  assert.match(latest(), /B 单列.*采用 B/);
  assert.ok(
    x.app.store
      .after(0, 256)
      .some(({ event: e }) => e.type === 'host.ready' && e.reason === 'thread_missing'),
  );
  await x.send('alice', '新问题');
  assert.doesNotMatch(latest(), /handoff|单列/);
});

for (const provider of ['codex', 'claude', 'antigravity'] as const)
  test(
    provider +
      ' rotates only on next input, retaining history and retiring the old generation after delivery',
    async (t) => {
      const x = scenario(t);
      if (provider !== 'codex') await x.app.inspect(provider);
      x.cmd('alice', 'bot', { name: 'Alice', provider, model: null });
      const view = () => x.app.snapshot().sessions.find((s) => s.id === 'alice')!.threads!;
      const op = (id: string, kind: 'rotate' | 'cancelRotation', revision: string) =>
        x.app.command({ id, kind, sessionId: 'alice', revision });
      await x.send('alice', 'Keep marker Cobalt');
      const before = view().revision;
      await op('plan', 'rotate', before);
      assert.equal(view().cancellable, true);
      await op('cancel', 'cancelRotation', before);
      assert.equal(view().pending, undefined);
      await op('plan2', 'rotate', before);
      await x.restart();
      assert.equal(view().revision, before);
      assert.equal(view().pending, 'manual');
      await x.send('alice', 'Continue');
      assert.notEqual(view().revision, before);
      assert.equal(view().pending, undefined);
      assert.equal(view().recent.filter((r) => r.archived && r.reason === 'manual').length, 1);
      assert.doesNotMatch(JSON.stringify(view()), /nativeId|accountKey/);
      const last = () =>
        provider === 'codex'
          ? x.app.messages.page('alice', 0, 100).messages.at(-1)!.text
          : x.inputs().at(-1)!.text;
      assert.match(last(), /Cobalt/);
      await assert.rejects(op('stale', 'rotate', before), /native_changed/);
      await x.send('alice', 'ordinary');
      assert.doesNotMatch(last(), /BotMeld handoff/);
    },
  );

test('rotation does not take control away from a pending turn', async (t) => {
  const x = scenario(t);
  x.cmd('alice', 'bot', { name: 'Alice' });
  await x.send('alice', 'hello');
  const revision = x.app.snapshot().sessions[0]!.threads!.revision;
  await x.app.command({ kind: 'message', id: 'busy', sessionId: 'alice', text: 'approve' });
  await until(() => !!x.app.work.ledger.state('alice')?.active?.questions.length);
  await assert.rejects(
    x.app.command({ kind: 'rotate', id: 'rotate', sessionId: 'alice', revision }),
    /not_idle/,
  );
  assert.equal(x.app.snapshot().sessions[0]!.threads!.pending, undefined);
});

test('context exhaustion waits for review and rotates without replaying the failed operation', async (t) => {
  const x = scenario(t);
  const sessionId = 'alice';
  x.cmd(sessionId, 'bot', { name: 'Alice' });
  await x.send(sessionId, 'recent question');
  const snapshot = () => x.app.snapshot().sessions.find((s) => s.id === sessionId)!;
  const original = snapshot().threads!.revision;
  await x.app.command({ kind: 'message', id: 'full', sessionId, text: 'context-full' });
  await until(() => !!snapshot().review && !snapshot().loaded);
  assert.equal(snapshot().review?.reason, 'context_full');
  assert.equal(snapshot().threads!.pending, undefined);
  await x.app.command({ kind: 'confirm', sessionId, id: 'checked', reviewId: snapshot().review!.id });
  assert.equal(snapshot().threads!.pending, 'context_full');
  await x.app.command({ kind: 'resume', sessionId, id: 'go' });
  await x.send(sessionId, 'new request');
  assert.notEqual(snapshot().threads!.revision, original);
  assert.equal(snapshot().threads!.recent.filter((t) => t.reason === 'context_full').length, 1);
  assert.equal(x.app.messages.page(sessionId).messages.filter((m) => m.id === 'full').length, 1);
});

test('a large batch of withdrawals hands off a bounded warning and a paged metadata-only cursor', async t => {
  const x=scenario(t);
  const {app,cmd,send}=x;
  const sid='reader';
  cmd(sid,'bot',{name:'Reader'});
  for(let i=0;i<14;i++){
    await send(sid,'discarded text '+i,'old'+i);
    await app.command({sessionId:sid,kind:'withdraw',messageId:'old'+i,id:'delete'+i,version:1});
    await until(()=>!app.work.ledger.state(sid)?.active&&!app.work.ledger.state(sid)?.queue.length);
  }
  await app.inspect('claude');
  cmd(sid,'model',{provider:'claude',model:'sonnet'});
  await send(sid,'continue');
  const text=x.inputs().at(-1)!.text;
  assert.match(text,/changesAfter/);
  assert.doesNotMatch(text,/discarded text/);
  const state={...app.work.ledger.state(sid)!,active:{turnId:'active',phase:'running' as const,questions:[]}};
  const tool=app.continuity.history.tool(state);
  const read=async(changesAfter:number)=>JSON.parse(await tool.run({changesAfter},new AbortController().signal));
  const first=await read(0);
  assert.equal(first.changes.length,12);
  const next=await read(first.nextChangesAfter);
  assert.equal(next.changes.length,2);
  assert.equal(next.nextChangesAfter,undefined);
  assert.deepEqual([...first.changes,...next.changes].map(x=>[x.messageId,x.withdrawn,x.version,x.text]),
    Array.from({length:14},(_,i)=>['old'+i,true,2,undefined]));
});

test('resumed Claude receives an updated profile once on the original thread, also after restart',async t=>{
 const x=scenario(t);
 await x.app.inspect('claude');
 x.cmd('helper','bot',{name:'Earlier',provider:'claude',model:'sonnet'});
 await x.send('helper','start');
 const thread=()=>x.app.work.ledger.state('helper')!.chatBindings!.claude!.nativeId;
 const first=thread();
 x.cmd('helper','profile',{profileVersion:1,name:'Later',instructions:'Remember Violet'});
 await x.restart();
 await x.app.inspect('claude');
 await x.send('helper','again');
 assert.equal(thread(),first);
 assert.match(x.inputs().at(-1)!.text,/Remember Violet/);
 await x.send('helper','another');
 assert.equal(x.inputs().at(-1)!.text,'another');
});
