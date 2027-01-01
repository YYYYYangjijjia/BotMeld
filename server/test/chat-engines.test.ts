import { engineFixture } from './chat-fixture.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { limits } from '../src/codex/events.ts';
import { acpOnce, acpToolName, claudeQuota } from '../src/chat-engines.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { workspace } from '../src/workspace.ts';

test('quota banner holds the original question until a different model continues it once', async t => {
  const {app,cmd,chat,replies,state,l} = team(t,{chatEngines:engineFixture(t)});
  await app.inspect('antigravity');
  cmd('a','bot',{name:'A',provider:'antigravity',model:'gem'});
  const matterId=app.matters.request({action:'create',sessionId:'a',title:'Follow-up'}).matter!.id;
  const original={kind:'message',sessionId:'a',id:'original',text:'quota-test',matterId};
  await app.command(original);
  await until(()=>state('a')?.recovery?.reason==='quota_exhausted');
  const held = state('a')!;
  assert.equal(held.review,undefined);
  assert.equal(held.queue.length,1);
  assert.equal(replies('a').length,0);
  await chat('a','second','later');
  cmd('a','model',{model:'gem'});
  assert.equal(state('a')?.recovery?.id,held.recovery!.id);
  assert.throws(()=>cmd('a','model',{model:'invalid'}),/unknown_model/);
  assert.equal(state('a')?.queue.length,2);
  cmd('a','model',{model:'gem-high'});
  await until(()=>replies('a').length===2 && !state('a')?.active);
  assert.equal(state('a')?.recovery,undefined);
  assert.deepEqual(app.messages.deliveredInputs('a',held.queue[0]!),[{messageId:'original',version:1}]);
  assert.equal(replies('a')[0]!.references[0]!.messageId,'original');
  assert.equal((await app.command(original)).messageId,'original');
  const linked=app.matters.request({action:'read',sessionId:'a',id:matterId}).messages;
  assert.deepEqual(linked.map(m=>m.id),[replies('a')[0]!.id,'original']);
  assert.equal(app.messages.page('a').messages.length,4);
  assert.equal(l.state('a')?.queue.length,0);
});

test('quota during report review queues only the review and never reruns the Worker', async t=>{
  const {app,cmd,task,l,state,replies} = team(t,{chatEngines:engineFixture(t)});
  await app.inspect('antigravity');
  cmd('boss','bot',{name:'Boss',provider:'antigravity',model:'gem'});
  const id=task('boss','quota-report');
  await until(()=>state('boss')?.recovery?.reason==='quota_exhausted');
  assert.equal(l.task(id).status,'submitted');
  assert.equal(replies('boss').length,0);
  cmd('boss','model',{model:'gem-high'});
  await until(()=>replies('boss').length===1 && !state('boss')?.active);
  assert.equal(l.task(id).reports.length,1);
  assert.equal(l.task(id).run,1);
});

test('acceptance while quota-blocked retires the queued report without another review',async t=>{
  const {app,cmd,task,l,state,control,replies}=team(t,{chatEngines:engineFixture(t)});
  await app.inspect('antigravity');
  cmd('boss','bot',{name:'Boss',provider:'antigravity',model:'gem'});
  const id=task('boss','quota-report');
  await until(()=>state('boss')?.recovery?.reason==='quota_exhausted');
  const retry = state('boss')!.queue[0]!;
  control('boss',id,'accept');
  assert.equal(app.work.prompt(retry),undefined);
  cmd('boss','model',{model:'gem-high'});
  await until(()=>!state('boss')?.queue.length && !state('boss')?.active);
  assert.equal(l.task(id).status,'accepted');
  assert.equal(replies('boss').length,0);
});

test('quota switch respects pause and preserves a normal warning as an answer', async t=>{
  const {app,cmd,chat,replies,state}=team(t,{chatEngines:engineFixture(t)});
  await app.inspect('antigravity');
  cmd('a','bot',{name:'A',provider:'antigravity',model:'gem'});
  await chat('a','ordinary-warning');
  await until(()=>!!replies('a').length && !state('a')?.active);
  assert.match(replies('a')[0]!.text,/⚠ Individual quota reached.*示例/);
  await chat('a','quota-test');
  await until(()=>state('a')?.recovery?.reason==='quota_exhausted');
  await app.command({kind:'pause',sessionId:'a',id:'paused'});
  cmd('a','model',{model:null,provider:'codex',id:'switch'});
  cmd('a','model',{model:null,provider:'codex',id:'switch'});
  assert.equal(state('a')?.paused,true);
  assert.equal(state('a')?.queue.length,1);
  assert.equal(state('a')?.active,undefined);
  await app.command({kind:'resume',sessionId:'a',id:'continue'});
  await until(()=>replies('a').length===2 && !state('a')?.active);
  assert.equal(state('a')?.queue.length,0);
});

test('Claude verification never replays input or bypasses review after a tool call', async t => {
  const { app, cmd, chat, state } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  cmd('a', 'bot', { name: 'A', provider: 'claude' });
  for (const tool of [false, true]) {
    await chat('a', tool ? 'verify-tool' : 'verify-block');
    await until(() => !!state('a')?.review && !app.snapshot().sessions.find(s => s.id === 'a')?.loaded);
    const review = state('a')!.review!;
    assert.equal(review.reason, 'verification_required');
    assert.equal(review.diagnostic?.category, 'login');
    assert.equal(!!review.verificationOnly, !tool);
    assert.equal(state('a')!.paused, true);
    assert.doesNotMatch(JSON.stringify(app.snapshot()), /PRIVATE/);
    assert.equal((await app.verification('a', review.id)).org.length, 36);
    await assert.rejects(app.verification('a', 'wrong'), /stale_review/);
    const resume = () => app.command({ id: 'resume-' + tool, sessionId: 'a', kind: 'confirm',
      reviewId: review.id, resumeAfterVerification: true });
    if (tool) {
      await assert.rejects(resume, /stale_review/);
      assert.equal(state('a')!.review?.id, review.id);
      await app.command({ id:'review', sessionId:'a', kind:'confirm', reviewId:review.id });
    } else await resume();
    assert.equal(state('a')!.paused, tool);
    assert.equal(state('a')!.queue.length, 0);
    assert.equal(state('a')!.review, undefined);
    await assert.rejects(app.verification('a', review.id), /stale_review/);
  }
  assert.equal(app.messages.page('a').messages.length, 2);
});

test('Claude terminal error fallback is scoped to a failed result and ignores replayed errors', async t => {
  const { app, cmd, chat, state } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  for (const type of ['result','replay']) {
    cmd(type, 'bot', { name:type, provider:'claude' });
    await chat(type, 'verify-'+type);
    await until(() => !!state(type)?.review);
    assert.equal(state(type)?.review?.reason, type === 'result' ? 'verification_required' : 'turn_failed');
    assert.doesNotMatch(JSON.stringify(app.messages.page(type)), /PRIVATE/);
  }
});

test('ACP only offers an actionable single-use permission decision', () => {
  const options = [{kind: 'allow_always', optionId: 'all'}, {kind: 'allow_once', optionId: ' '}];
  assert.equal(acpOnce(options), undefined);
  assert.equal(acpOnce([...options, {kind: 'allow_once', optionId: 'one'}]), 'one');
});

test('credits are distinct from percentages, reset timestamps and context usage', () => {
  assert.deepEqual(limits({ credits: { unlimited: false, balance: '0.00' }, planType: 'pro' }), {
    primary: null,
    secondary: null,
    plan: 'pro',
    credits: { unlimited: false, balance: '0.00' },
  });
  assert.equal(limits({ credits: { balance: 'SECRET' }, planType: 'bad@example.com' }), null);
  assert.equal(limits({ credits: { unlimited: true } })?.credits?.unlimited, true);
  assert.equal(claudeQuota({ used: 400, size: 500 }), null);
  const usage = claudeQuota({
    unifiedWindows: { five_hour: { utilization: 0, resetsAt: 2000 }, seven_day: { utilization: 0.29 } },
  });
  assert.equal(usage?.primary?.remainingPercent, 100);
  assert.equal(usage?.primary?.resetsAt, 2000);
  assert.equal(usage?.secondary?.remainingPercent, 71);
});

test('Claude inspection uses percentage units and ISO times, live usage uses fractions', () => {
  const rate_limits = {
    five_hour: { utilization: 1, resets_at: '2030-01-01T00:00:00+00:00' },
    seven_day: { utilization: 100, resets_at: 'unknown' },
  };
  const read = (data: unknown) => claudeQuota(data, 'get_usage');
  assert.equal(read({rate_limits_available: false, rate_limits}), null);
  assert.equal(read({rate_limits_available: true, rate_limits: {five_hour: {utilization: 101}}}), null);
  const q = read({rate_limits_available: true, rate_limits});
  assert.deepEqual(q?.primary, { remainingPercent: 99, minutes: 300, resetsAt: 1893456000 });
  assert.equal(q?.secondary?.remainingPercent, 0);
  assert.equal(q?.secondary?.resetsAt, undefined);
  assert.equal(claudeQuota({rateLimitType:'five_hour', utilization:1})?.primary?.remainingPercent, 0);
  assert.equal(claudeQuota({rateLimitType:'seven_day_opus', utilization:0.8}), null);
});

test('an unsupported usage request still returns the Claude catalog, then uses live receipts', async t => {
  const { app, cmd, chat, state } = team(t, {chatEngines: engineFixture(t, undefined, false, false)});
  const info = await app.inspect('claude');
  assert.equal(info.models[0]?.id, 'sonnet');
  assert.equal(info.quota, null);
  cmd('a', 'bot', {name:'A', provider:'claude'});
  await chat('a','hello');
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  assert.equal((await app.inspect('claude')).quota?.primary?.remainingPercent, 50);
});

test('managed chats switch providers at idle, preserve distinct bindings, hide reasoning and interrupt only their own turn', async (t) => {
  const { app, l, cmd, chat, replies, state } = team(t, { chatEngines: engineFixture(t) });
  cmd('a', 'bot', { name: 'A' });
  const select = (provider: string, model: string | null) => cmd('a', 'model', { provider, model });
  assert.throws(() => select('claude', 'sonnet'), /native_unsupported/);
  const info = await app.inspect('claude');
  assert.equal(info.plan, 'Pro');
  assert.equal(info.quota?.primary?.remainingPercent, 93);
  assert.equal(info.quota?.secondary?.remainingPercent, 89);
  const google = await app.inspect('antigravity');
  assert.equal(google.plan, 'Test plan');
  assert.equal(google.groups?.[0]?.primary?.remainingPercent, 40);
  assert.throws(() => select('claude', 'gem'), /unknown_model/);
  await chat('a', 'first');
  await until(() => replies('a').length === 1 && !state('a')?.active);
  const codex = l.state('a')!.binding!;
  select('claude', 'sonnet');
  const member = workspace(app).members.find((m) => m.id === 'a');
  assert.ok(member && 'provider' in member && member.provider === 'claude');
  await chat('a', 'hello');
  await chat('a', 'again');
  await until(() => replies('a').length === 3 && !state('a')?.active);
  const updated = await app.inspect('claude');
  assert.equal(updated.quota?.primary?.remainingPercent, 50);
  assert.equal(updated.quota?.secondary?.remainingPercent, 89);
  const claude = l.state('a')!.chatBindings!.claude!;
  select('antigravity', 'gem');
  await chat('a', 'hold');
  await until(() => state('a')?.active?.phase === 'running');
  const turnId = state('a')!.active!.turnId;
  assert.throws(() => select('codex', null), /not_idle/);
  cmd('b', 'chat', { provider: 'claude', model: 'sonnet', name: 'B' });
  await chat('b', 'separate');
  await until(() => replies('b').length === 1);
  assert.notEqual(l.state('b')!.chatBindings!.claude!.nativeId, claude.nativeId);
  await assert.rejects(
    app.command({ kind: 'stop', sessionId: 'a', id: 'late', turnId: 'gone' }),
    /stale_turn/,
  );
  await app.command({ kind: 'stop', sessionId: 'a', id: 'stop', turnId });
  assert.equal(state('a')?.review, undefined);
  select('claude', 'sonnet');
  await chat('a', 'return');
  await until(() => replies('a').at(-1)?.text === 'Claude' && !state('a')?.active);
  assert.deepEqual(l.state('a')!.chatBindings!.claude, claude);
  select('codex', null);
  await chat('a', 'last');
  await until(() => replies('a').at(-1)?.text.endsWith('last') && !state('a')?.active);
  const last = replies('a').at(-1)!.text;
  assert.match(last, /BotMeld handoff/);
  assert.match(last, /hello/);
  assert.doesNotMatch(last, /first|separate/);
  assert.deepEqual(l.state('a')!.binding, codex);
  assert.doesNotMatch(JSON.stringify([app.snapshot(), app.store.after(0, 100), info]), /PRIVATE/);
});

test('Workers inherit the Bot engine or use an explicit engine, then report to the original conversation', async (t) => {
  const { app, cmd, l, task, worker, state, replies } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  cmd('boss', 'bot', {
    name: 'Bot',
    provider: 'claude',
    model: 'sonnet',
    delegation: 'Prefer independent reviews.',
  });
  assert.equal(l.actor('boss')?.delegation, 'Prefer independent reviews.');
  const one = task('boss', 'First');
  const two = task('boss', 'Second', 'review', { workerProvider: 'antigravity' });
  assert.equal(worker(one).provider, 'claude');
  assert.equal(worker(one).model, 'sonnet');
  assert.equal(worker(two).provider, 'antigravity');
  assert.equal(worker(two).model, undefined);
  assert.equal(worker(two).delegation, undefined);
  assert.throws(
    () => task('boss', 'Bad', 'review', { workerId: worker(one).id, workerProvider: 'codex' }),
    /invalid_worker/,
  );
  await until(
    () =>
      [one, two].every((id) => l.task(id).status === 'submitted') &&
      replies('boss').length > 0 &&
      !state('boss')?.active,
  );
  assert.ok([one, two].every((id) => !l.state(worker(id).sessionId)?.binding));
  cmd('boss', 'profile', { delegation: null });
  assert.equal(l.actor('boss')?.delegation, undefined);
});

test('managed tool permissions reject outside paths and stale approvals', async (t) => {
  const { ManagedTools } = await import('../src/managed-tools.ts');
  const { symlinkSync } = await import('node:fs');
  const { root } = team(t);
  symlinkSync('/tmp', root + '/outside');
  let request = '';
  const tools = new ManagedTools(
    {
      cwd: root,
      approvals: true,
      instructions: '',
      tools: [],
      policy: { write: true, web: false, memory: false, apps: false, extensions: [], subagents: false },
    },
    () => 'turn',
    (e) => {
      if (e.type === 'request.opened') request = e.requestId;
    },
  );
  const decisions: boolean[] = [];
  const capture = (yes: boolean) => decisions.push(yes);
  tools.permission(1, 'Write', { file_path: root + '/proof.txt' }, capture);
  tools.permission(2, 'edit', { Path: root + '/outside/file' }, capture);
  tools.permission(3, 'edit', { Path: root + '/../sibling' }, capture);
  tools.permission(4, 'Bash', { command: 'pwd' }, capture);
  assert.deepEqual(decisions, [true, false, false]);
  assert.ok(request);
  tools.answer(request, { decision: 'accept' });
  assert.deepEqual(decisions, [true, false, false, true]);
  const previous = request;
  tools.permission(6, 'execute', { CommandLine: 'python3 ' + 'x'.repeat(9500) }, capture);
  assert.notEqual(request, previous);
  tools.answer(request, {decision:'accept'});
  assert.equal(decisions.at(-1), true);
  let explanation;
  tools.permission(7, 'execute', { CommandLine: 'x'.repeat(32769) }, (ok,reason) => {
    explanation = reason;
    capture(ok);
  });
  assert.match(explanation ?? '', /32768.*Not executed/);
  assert.equal(decisions.at(-1), false);
  const before = request;
  tools.permission(8, 'execute', { CommandLine: 'pwd', Cwd: root + '/reports' }, capture);
  assert.notEqual(request,before);
  tools.answer(request,{decision:'accept'});
  assert.equal(decisions.at(-1),true);
  tools.permission(5, 'execute', { CommandLine: 'pwd' }, capture);
  tools.end();
  assert.equal(decisions.at(-1), false);
  assert.throws(() => tools.answer(request, { decision: 'accept' }), /request_expired/);
});

test('AGY 1.6 execute authorizes a matching structured MCP request only for a registered BotMeld tool', async () => {
  const { ManagedTools } = await import('../src/managed-tools.ts');
  const tools = new ManagedTools({
    cwd: '/tmp', instructions: '', approvals: false, tools: [],
    policy: { write: false, web: false, memory: false, apps: false, extensions: [], subagents: false },
  }, () => 'active', () => {});
  const raw = { Arguments: { question: 'check' }, ServerName: 'botmeld', ToolName: 'botmeld_ask' };
  const call = { kind: 'execute', name: 'call_mcp_tool', args: raw, rawInput: structuredClone(raw) };
  const check = (change = {}) => {
    const tc = { ...call, ...change };
    let result = false;
    tools.permission(1, acpToolName(tc), tc.rawInput, ok => result = ok);
    return result;
  };
  assert.equal(check(), true);
  assert.equal(check({ name: 'run_command', title: 'Run mcp_botmeld_botmeld_ask' }), false);
  assert.equal(check({ args: { ...raw, Arguments: {} } }), false);
  assert.equal(check({ kind: 'mcp_botmeld_botmeld_ask' }), false);
  for (const extra of [{ ServerName: 'foreign' }, { ToolName: 'not_registered' }, { CommandLine: 'echo test' }]) {
    const bad = { ...raw, ...extra };
    assert.equal(check({ args: bad, rawInput: bad }), false);
  }
});

test('Antigravity end_turn without submission gets one report-only prompt on the same assignment', async t=>{
  const {task,l,w,cmd} = team(t,{chatEngines:engineFixture(t)});
  cmd('boss','bot',{name:'Bot'});
  const id = task('boss','report-gap','report-gap',{workerProvider:'antigravity'});
  await until(()=>l.task(id).status==='submitted',6000);
  const found = l.task(id);
  assert.equal(found.run,1);
  assert.equal(found.reports.length,1);
  assert.equal(w.read('boss',id,1).markdown,'Blocked on a read');
});

test('loss in the report-only prompt preserves submissions and routes missing reports to the owner',async t=>{
  const {task,l,cmd,worker,state,store} = team(t,{chatEngines:engineFixture(t)});
  cmd('boss','bot',{name:'Bot'});
  for(const phase of ['before','after']){
    const id = task('boss','report-gap','report-gap-'+phase,{workerProvider:'antigravity'});
    const sid = worker(id).sessionId;
    await until(()=>store.after(0,256).some(e=>e.sessionId===sid && e.event.type==='host.released'),6000);
    const current=l.task(id);
    assert.equal(current.status,phase==='before'?'needs_check':'submitted');
    if (phase==='before') assert.equal(current.audit?.reason,'missing_report');
    assert.equal(current.reports.length,phase==='before'?0:1);
    assert.equal(current.run,1);
    assert.ok(!state(sid)?.review && !state(sid)?.paused);
  }
});

test('managed engine contract errors explain how to correct malformed reports without inventing task versions', async ()=>{
  const { ManagedTools } = await import('../src/managed-tools.ts');
  const { localTool } = await import('../src/work/tools.ts');
  const tools = new ManagedTools({
    cwd:'/tmp',instructions:'',approvals:false,
    tools:['work_current','work_submit','work_control'].map(name=>
      localTool(name,'test',{},[],()=>assert.fail('malformed input was executed'))),
    policy:{write:false,web:false,memory:false,apps:false,extensions:[],subagents:false},
  },()=> 'active',()=>{});
  for (const [name, hint] of [['work_current','no arguments'],['work_submit','markdown'],['work_control','action']] as const) {
    const failure = await new Promise<string>((resolve,reject)=>tools.call(name,{evidence:'bad'},(ok,text)=>ok?reject():resolve(text)));
    assert.ok(failure.startsWith('unknown_field') && failure.includes(hint));
  }
});

test('workspace resume verifies ACP ownership of a managed chat after login scope replacement', async t => {
  const { ChatSession } = await import('../src/chat-engines.ts');
  const { digest } = await import('../src/common.ts');
  const { directory } = await import('../src/native/personal.ts');
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const engine = engineFixture(t);
  const { root } = team(t);
  const managed = {
    cwd: root, instructions: '', approvals: false, tools: [],
    policy: { write: false, web: false, memory: false, apps: false, extensions: [], subagents: false },
  };
  const open = (options: Parameters<typeof ChatSession.open>[0], params: Parameters<typeof ChatSession.open>[2]) =>
    ChatSession.open(options, 'antigravity', params, () => {});
  const initial = await open(engine, { managed });
  const saved = { nativeId:initial.threadId, model:initial.model, accountKey:initial.accountKey, workspace:digest(directory(root)) };
  await initial.close();
  writeFileSync(join(engine.antigravity.home, '.config/antigravity/credential-user-scope'), 'updated');
  const opt = { ...engine, antigravityWorkspaceResume:true };
  const list = (cwd:string, sessionId = saved.nativeId) =>
    writeFileSync(join(engine.root,'antigravity','listed.json'), JSON.stringify({ sessionId, cwd }));
  list(root);
  await assert.rejects(open(engine,{managed,saved}), /profile_changed/);
  await assert.rejects(open(opt,{saved}), /profile_changed/);
  await assert.rejects(open(opt,{managed,saved:{...saved,workspace:'changed'}}), /native_changed/);
  list('/other');
  await assert.rejects(open(opt,{managed,saved}), /native_changed/);
  list(root, 'different');
  await assert.rejects(open(opt,{managed,saved}), /native_not_found/);
  list(root);
  const resumed = await open(opt,{managed,saved});
  assert.equal(resumed.threadId, saved.nativeId);
  assert.equal(resumed.accountKey, saved.accountKey);
  await resumed.close();
});
