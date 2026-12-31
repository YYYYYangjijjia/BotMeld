import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { engineFixture } from './chat-fixture.ts';
import { until } from './util.ts';
import { modelDefaults } from '../src/work/model-defaults.ts';
import { workspace } from '../src/workspace.ts';
import { workTools } from '../src/work/tools.ts';
import { accessories, companions } from '../src/work/companions.ts';

test('Global can configure itself during its turn, without project access or a separate tool', async t => {
  const {app,cmd,l,script} = team(t);
  await app.inspect();
  cmd('global','bot',{name:'Global',model:'small'});
  cmd('another','bot',{name:'Another'});
  const project = cmd('global','project',{projectId:'studio',name:'Studio'});
  const read = (memberId:string) => script('global','work_bot_profile',{memberId});
  const edit = (args:object) => script('global','work_configure_bot',{key:'change',memberId:'global',...args});
  const {profileVersion} = JSON.parse(await read('global'));
  for (const memberId of ['another',project.memberId!]) {
    assert.match(await read(memberId),/invalid_target/);
    assert.match(await edit({memberId,pet:{kind:'cat'}}),/invalid_target/);
  }
  assert.match(await edit({model:'large',effort:'high'}),/unsupported_effort/);
  const result = JSON.parse(await edit({name:'Atlas',title:'Reviewer',instructions:'Check claims',delegation:'Research',
    model:'large',effort:'low',profileVersion,pet:{color:'#012345'}}));
  assert.equal(result.engine.model,'large');
  assert.equal(result.engine.effort,'low');
  assert.equal(result.pet.color,'#012345');
  const profile = JSON.parse(await read('global'));
  assert.equal(profile.name,'Atlas');
  assert.equal(profile.instructions,'Check claims');
  assert.equal(profile.lastEdits.title.by,'self');
  assert.equal(profile.delegation,'Research');
  assert.match(await edit({profileVersion,title:'old'}),/stale_profile/);
  assert.match(await edit({name:'rollback',model:'missing'}),/unknown_model/);
  assert.equal(l.bot('global').name,'Atlas');
  assert.throws(()=>cmd('global','configureBot',{memberId:'global',model:'small'}),/coordinator_required/);
});

test('Lead can mix independent avatar parts or update just one in a project without changing engines', async t => {
  const { cmd, l, script, app } = team(t);
  await app.inspect();
  cmd('global', 'bot', { name: 'Atlas' });
  const lead = cmd('global', 'project', { projectId: 'study', name: 'Study' });
  const { memberId } = cmd('global', 'access', { projectId: 'study', mode: 'join' });
  const catalog = JSON.parse(await script('global', 'bot_appearance', {}));
  assert.deepEqual(catalog.shapes.map((p: { kind: string }) => p.kind), companions.map(p => p.kind));
  assert.deepEqual(catalog.items, accessories);
  const before = l.appearance(l.bot('global'));
  const change = (pet: object, other = {}) => script(lead.sessionId, 'work_configure_bot',
    {key:'look', memberId, pet, ...other});
  // The catalog supplies implicit accessories. An explicit choice round-trips in the profile.
  const ghost = catalog.shapes.find((p: { kind: string }) => p.kind === 'ghost');
  assert.deepEqual(ghost.defaults, {color:'#C6C4F3',item:'moon'});
  assert.deepEqual(JSON.parse(await change({kind:'ghost'})).pet, {kind:'ghost',color:'#C6C4F3'});
  assert.deepEqual(JSON.parse(await change({item:'moon'})).pet, {kind:'ghost',color:'#C6C4F3',item:'moon'});
  for (const kind of ['mushroom', 'sheep', 'mochi', 'hatchling', 'puff', 'tassel', 'wingbear', 'wingcat', 'mooncat', 'whale', 'axolotl']) {
    const shape = catalog.shapes.find((p: { kind: string }) => p.kind === kind);
    assert.ok(shape, kind);
    const selected = {kind, color: '#90Abea', item: 'specs'};
    assert.deepEqual(JSON.parse(await change(selected)).pet, selected);
    assert.deepEqual(JSON.parse(await change({kind})).pet, selected);
  }
  assert.equal(JSON.parse(await change({kind:'sheep'})).pet.kind, 'sheep');
  assert.deepEqual(JSON.parse(await change({kind:'mooncat'})).pet, {kind:'mooncat', color:'#F1EAF5'});
  assert.equal(JSON.parse(await change({item:'none'})).pet.item, 'none');
  assert.equal(JSON.parse(await change({kind:'sheep', item:'browmoon'})).pet.item, 'browmoon');
  for (const item of ['question','helmet']) {
    assert.equal(Object.hasOwn(catalog.items,item),false);
    assert.match(await change({kind:'ghost',item}),/invalid_option/);
  }
  const mixed = { kind: 'koala', color: '#91Ab02', item: 'specs' };
  assert.deepEqual(JSON.parse(await change(mixed)).pet, mixed);
  const painted = { ...mixed, itemColor: '#BA3456' };
  assert.deepEqual(JSON.parse(await change({ itemColor: painted.itemColor })).pet, painted);
  assert.deepEqual(JSON.parse(await change({ item: 'specs' })).pet, painted);
  assert.deepEqual(JSON.parse(await change({ itemFollow: true })).pet, { ...mixed, itemFollow: true });
  assert.deepEqual(JSON.parse(await change({ itemFollow: false })).pet, mixed);
  for (const invalid of [{itemColor:'url(x)'}, {itemFollow:1}, {itemColor:'#AC0FAB',itemFollow:true}, {item:'none',itemFollow:true}])
    assert.match(await change(invalid), /invalid_appearance/);
  assert.deepEqual(JSON.parse(await change({ itemColor: painted.itemColor })).pet, painted);
  assert.deepEqual(JSON.parse(await change({ item: 'star' })).pet, { ...mixed, item: 'star' });
  assert.deepEqual(JSON.parse(await change({ item: 'specs' })).pet, mixed);
  assert.deepEqual(JSON.parse(await change({color:'#030405'})).pet, {...mixed, color:'#030405'});
  assert.deepEqual(JSON.parse(await change({item:'none'})).pet, {...mixed, color:'#030405', item:'none'});
  assert.match(await change({kind:'bad'}), /invalid_appearance/);
  assert.match(await change({color:'url(x)'}), /invalid_appearance/);
  assert.match(await change({item:'hat'}), /invalid_option/);
  assert.match(await change({kind:'cat', raw:'svg'}), /unknown_field/);
  assert.match(await change({kind:'cat'}, {model:'missing'}), /unknown_model|catalog|unsupported/);
  assert.deepEqual(l.bot(memberId!).pet, {...mixed, color:'#030405', item:'none'});
  assert.equal(l.bot(memberId!).provider, undefined);
  assert.deepEqual(l.appearance(l.bot('global')), before);
  assert.deepEqual(JSON.parse(await change(mixed,{memberId:lead.memberId})).pet,mixed);
  assert.match(await change(mixed,{memberId:lead.memberId,instructions:'unexpected',profileVersion:1}),/invalid_target/);
  assert.deepEqual(l.bot(lead.memberId!).pet,mixed);
});

test('Lead sees current local instructions and can deliberately replace a newer manual change after reading it', async t => {
  const {cmd, script, l, app} = team(t);
  await app.inspect();
  cmd('global','bot',{name:'Global', instructions:'private outside project'});
  const lead = cmd('global','project',{projectId:'study',name:'Study'});
  const {memberId} = cmd('global','access',{projectId:'study',mode:'join'});
  const read = () => script(lead.sessionId,'work_bot_profile',{memberId});
  const edit = (args: object) => script(lead.sessionId,'work_configure_bot',{key:'edit',memberId,...args});
  assert.equal(JSON.parse(await read()).instructions,'');
  cmd(l.bot(memberId!).sessionId,'profile',{instructions:'new manual edit',delegation:'keep this'});
  assert.match(await edit({profileVersion:1, instructions:'stale'}),/stale_profile/);
  const current = JSON.parse(await read());
  assert.equal(current.instructions,'new manual edit');
  assert.equal(current.lastEdits.instructions.by,'user');
  assert.ok(current.lastEdits.instructions.at);
  assert.equal(current.profileVersion,2);
  const result = JSON.parse(await edit({profileVersion:2,title:'审稿',instructions:'新职责'}));
  assert.equal(result.profileVersion,3);
  assert.equal(JSON.stringify(result).includes('新职责'),false);
  const updated = JSON.parse(await read());
  assert.equal(updated.title,'审稿');
  assert.equal(updated.instructions,'新职责');
  assert.equal(updated.lastEdits.instructions.by,'lead');
  assert.equal(updated.lastEdits.delegation.by,'user');
  assert.equal(updated.delegation,'keep this');
  assert.equal(l.bot('global').instructions,'private outside project');
  assert.match(await script(lead.sessionId,'work_bot_profile',{memberId:'global'}),/invalid_target/);
  assert.match(await edit({profileVersion:3, instructions:'api_key=test-value'}),/invalid_text/);
  assert.throws(() => cmd(l.bot(memberId!).sessionId,'profile',{profileVersion:2,title:'stale'}),/stale_profile/);
});

test('project Lead configures one project Bot, including a joined identity, on its next turn', async t => {
  const { cmd, l, script, chat, replies, state, app } = team(t, {
    chatEngines: engineFixture(t), modelDefaults: { claude: { model: 'sonnet', effort: 'high' } },
  });
  await app.inspect();
  cmd('global', 'bot', { name: 'Atlas', model: 'small', effort: 'low' });
  const lead = cmd('global', 'project', { projectId: 'study', name: 'Study' });
  const { memberId } = cmd('global', 'access', { projectId: 'study', mode: 'join' });
  const sid = l.bot(memberId!).sessionId;
  const configure = (choice: object) =>
    script(lead.sessionId, 'work_configure_bot', { key: 'pick', memberId, ...choice });
  await script(lead.sessionId, 'work_capabilities', {});
  const bots = JSON.parse(await script(lead.sessionId, 'work_list', {})).directory.bots;
  assert.equal(bots.find((b: {id:string}) => b.id === memberId).provider, 'codex');
  assert.equal(JSON.parse(await configure({ model: 'large' })).engine.model, 'large');
  assert.equal(l.bot(memberId!).effort, undefined);
  await configure({ effort: 'low' });
  await chat(sid, 'check-config');
  await until(() => replies(sid).length === 1 && !state(sid)?.active);
  assert.equal(replies(sid)[0]!.text, 'large/low/large');
  const original = l.state(sid)!.binding!.nativeId;

  assert.deepEqual(JSON.parse(await configure({provider: 'claude'})).engine,
    {provider: 'claude', model: 'sonnet', effort: 'high'});
  assert.equal(l.bot(memberId!).model, undefined);
  assert.equal(l.bot(memberId!).effort, undefined);
  assert.equal(l.bot('global').model, 'small');
  assert.equal(l.bot('global').provider, undefined);
  await chat(sid, 'hello');
  await until(() => replies(sid).length === 2 && !state(sid)?.active);
  assert.ok(l.state(sid)!.chatBindings?.claude);
  assert.equal(l.state(sid)!.binding!.nativeId, original);
  assert.match(await configure({provider: 'antigravity', model: 'gem-high', effort: 'low'}), /unsupported_effort/);
  assert.match(await configure({model: 'missing'}), /unknown_model/);
  assert.equal(l.bot(memberId!).provider, 'claude');
  await configure({provider: 'antigravity', model: 'gem-high'});
  assert.equal(l.bot(memberId!).model, 'gem-high');
  await chat(sid, 'hold');
  await until(() => state(sid)?.active?.phase === 'running');
  assert.match(await configure({provider: 'codex'}), /not_idle/);
  assert.equal(l.bot(memberId!).provider, 'antigravity');
  await app.command({kind:'stop', sessionId:sid, id:'stop', turnId:state(sid)!.active!.turnId});
});

test('Lead configuration is scoped to other current Bots and cannot be forged as a client command', async t => {
  const { app, cmd, l, w, script } = team(t);
  await app.inspect();
  cmd('private', 'bot', { name: 'Global' });
  const lead = cmd('private', 'project', { projectId: 'a', name: 'A' });
  const other = cmd('private', 'project', { projectId: 'b', name: 'B' });
  const peer = cmd(lead.sessionId, 'bot', { projectId:'a', name:'Peer' });
  const worker = cmd(lead.sessionId, 'worker', {name:'Worker'});
  const tool = 'work_configure_bot';
  for (const id of [peer.memberId!, worker.workerId!]) {
    const m = l.member(id);
    assert.ok(!workTools(w, m, l.state(m.sessionId)!).some(t => t.name === tool));
    assert.ok(!workTools(w, m, l.state(m.sessionId)!).some(t => t.name === 'work_bot_profile'));
  }
  const configure = (memberId: unknown) => script(lead.sessionId, tool, { key:'change', memberId, model:'small' });
  for (const id of [lead.memberId, other.memberId, 'private', worker.workerId])
    assert.match(await configure(id), /invalid_target/);
  assert.throws(() => cmd(lead.sessionId,'configureBot',{memberId:peer.memberId, model:'small'}), /coordinator_required/);
  const joined = cmd('private','access',{projectId:'a',mode:'join'});
  cmd('private','access',{projectId:'a',mode:'leave'});
  assert.match(await configure(joined.memberId), /invalid_target/);
  assert.equal(l.bot(peer.memberId!).model, undefined);
});

test('server defaults reach all three worker harnesses without pinning member choices', async t => {
  const defaults = modelDefaults({
    BOTMELD_DEFAULT_CODEX_MODEL: 'large', BOTMELD_DEFAULT_CODEX_EFFORT: 'low',
    BOTMELD_DEFAULT_CLAUDE_MODEL: 'sonnet', BOTMELD_DEFAULT_CLAUDE_EFFORT: 'high',
    BOTMELD_DEFAULT_ANTIGRAVITY_MODEL: 'gem-high',
  });
  const { app, l, cmd, script, worker, task, control } = team(t, {
    chatEngines: engineFixture(t), modelDefaults: defaults,
  });
  cmd('boss', 'bot', { name: 'Boss' });
  const discovery = JSON.parse(await script('boss', 'work_capabilities', {}));
  assert.deepEqual(discovery.inherited, { provider: 'codex', ...defaults.codex });
  for (const engine of discovery.providers) {
    assert.equal(engine.models.find((m: {isDefault: boolean}) => m.isDefault)?.id,
      defaults[engine.provider as keyof typeof defaults]?.model);
  }
  const a = task('boss', 'A', 'explicit-codex');
  const b = task('boss', 'B', 'explicit-claude', { workerProvider: 'claude' });
  const c = task('boss', 'C', 'explicit-agy', { workerProvider: 'antigravity' });
  await until(() => l.task(a).progress && l.task(b).status === 'submitted' && l.task(c).status === 'submitted', 8000);
  const members = workspace(app).members;
  for (const id of [a, b, c]) {
    const m = worker(id);
    const pref = defaults[m.provider ?? 'codex']!;
    assert.equal(m.model, undefined);
    assert.equal(l.task(id).engine?.model, pref.model);
    assert.equal(l.task(id).engine?.effort, pref.effort);
    const visible = members.find(v => v.id === m.id);
    assert.ok(visible && 'model' in visible && visible.model === pref.model && visible.effort === pref.effort);
  }
  assert.equal(l.bot('boss').model, undefined);
  control('boss', a, 'pause');
  await until(() => l.task(a).status === 'paused');
});

test('saved model and effort choices override defaults and resetting picks up the server policy', async t => {
  assert.deepEqual(modelDefaults({}), {});
  assert.throws(() => modelDefaults({ BOTMELD_DEFAULT_CLAUDE_EFFORT: 'high' }), /invalid_model_default/);
  assert.throws(() => modelDefaults({ BOTMELD_DEFAULT_CODEX_MODEL: '--config' }), /invalid_model_default/);
  assert.throws(() => modelDefaults({
    BOTMELD_DEFAULT_ANTIGRAVITY_MODEL: 'gem', BOTMELD_DEFAULT_ANTIGRAVITY_EFFORT: 'high',
  }), /invalid_model_default/);
  const { app, cmd, chat, replies, l, state } = team(t, {
    modelDefaults: { codex: { model: 'large', effort: 'low' } },
  });
  await app.inspect();
  cmd('quick', 'chat', { name: 'Quick', model: 'small' });
  const send = async (expected: string) => {
    await chat('quick', 'check-config');
    await until(() => replies('quick').at(-1)?.text === expected && !state('quick')?.active);
  };
  await send('small/default/small');
  const thread = l.state('quick')!.binding!.nativeId;
  cmd('quick', 'model', { model: null, effort: null });
  await send('large/low/large');
  assert.equal(l.state('quick')!.binding!.nativeId, thread);
  const actor = l.actor('quick')!;
  assert.equal(l.effective({ ...actor, model: 'large', effort: 'high' }).effort, 'high');
  assert.equal(l.effective({ ...actor, model: 'large' }).effort, 'low');
});

test('on-demand capability discovery and isolated three-engine review retain selected and observed models', async (t) => {
  const { script, l, w, state, control, worker, task, replies, chat } = team(t, {
    chatEngines: engineFixture(t),
  });
  const result = await script('owner', 'work_capabilities', {});
  assert.doesNotMatch(result, /PRIVATE|email|workspace|cwd/);
  const { inherited, providers } = JSON.parse(result);
  assert.deepEqual(inherited, { provider: 'codex' });
  assert.deepEqual(
    providers.map((p: { provider: string }) => p.provider),
    ['codex', 'claude', 'antigravity'],
  );
  assert.ok(providers.every((p: { signedIn: boolean }) => p.signedIn));
  assert.deepEqual(providers.map((p: { capabilities: { additionalInput: string } }) => p.capabilities.additionalInput),
    ['steer', 'next-step', 'next-turn']);
  assert.equal(providers[0].capabilities.receiptReconciliation, 'persistent-thread');
  assert.equal(providers[1].capabilities.temporaryNative, true);
  assert.equal(providers[2].capabilities.temporaryNative, false);
  assert.equal(providers[2].capabilities.profileUpdate, 'confirm');
  assert.deepEqual(providers[1].models[0], { id: 'sonnet', efforts: ['high'], isDefault: false });
  assert.deepEqual(providers[2].models[0].efforts, []);
  const { taskId: a } = JSON.parse(
    await script('owner', 'work_delegate', {
      key: 'one',
      title: 'Independent A',
      brief: 'explicit-codex',
      workerProvider: 'codex',
      workerModel: 'large',
      workerEffort: 'low',
    }),
  );
  await until(() => l.task(a).progress);
  const b = task('owner', 'Independent B', 'explicit-claude', {
    workerProvider: 'claude',
    workerModel: 'sonnet',
    workerEffort: 'high',
  });
  const c = task('owner', 'Independent C', 'explicit-agy', {
    workerProvider: 'antigravity',
    workerModel: 'gem-high',
  });
  assert.equal(new Set([a, b, c].map((id) => worker(id).sessionId)).size, 3);
  await until(() => l.task(b).status === 'submitted' && l.task(c).status === 'submitted');
  assert.deepEqual(w.summary(l.bot('owner'), l.task(a)).engine, {
    provider: 'codex',
    model: 'large',
    observedModel: 'large',
    effort: 'low',
  });
  assert.deepEqual(l.task(b).engine, {
    provider: 'claude',
    model: 'sonnet',
    observedModel: 'claude-sonnet-4',
    effort: 'high',
  });
  assert.deepEqual(l.task(c).engine, {
    provider: 'antigravity',
    model: 'gem-high',
    observedModel: 'gem-high',
  });
  assert.equal(w.desk('owner').members.find((member) => member.id === worker(c).id)?.model, 'gem-high');
  await chat('owner', 'hello');
  await until(() => replies('owner').some((r) => r.text.includes('hello')));
  assert.equal(l.task(a).status, 'running');
  control('owner', a, 'pause');
  await until(() => l.task(a).status === 'paused');
  await until(
    () =>
      replies('owner').some((r) => r.text === 'Claude proof') &&
      replies('owner').some((r) => r.text === 'AGY proof'),
  );
  for (const id of [b, c]) control('owner', id, 'accept');
  assert.equal(state(worker(a).sessionId)?.active, undefined);
  assert.equal(w.desk('owner').current[0]?.taskId, a);
  assert.ok([b, c].every((id) => l.task(id).status === 'accepted'));
});

test('worker choices reject stale, mixed or conflicting configuration before creating work; no silent reassignment', async (t) => {
  const { app, cmd, l, task, worker, control } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect();
  await app.inspect('claude');
  cmd('owner', 'bot', { name: 'Owner', model: 'small', effort: 'low' });
  const idle = cmd('owner', 'worker', { name: 'Existing' }).workerId!;
  assert.throws(() => task('owner', 'Bad', 'review', { workerModel: 'sonnet' }), /unknown_model/);
  assert.throws(
    () =>
      task('owner', 'Bad', 'review', {
        workerProvider: 'claude',
        workerModel: 'sonnet',
        workerEffort: 'low',
      }),
    /unsupported_effort/,
  );
  assert.throws(
    () => task('owner', 'Bad', 'review', { workerId: idle, workerModel: 'small' }),
    /invalid_worker/,
  );
  assert.equal(l.list(l.bot('owner')).length, 0);
  const id = task('owner', 'First', 'research', { workerModel: 'large' });
  assert.equal(worker(id).effort, undefined);
  control('owner', id, 'pause');
  await until(() => l.task(id).status === 'paused' && !l.state(worker(id).sessionId)?.queue.length);
  assert.throws(() => cmd(worker(id).sessionId, 'model', { model: 'small' }), /invalid_worker/);
  const reassign = { taskId: id, version: l.task(id).version };
  assert.throws(() => cmd('owner', 'reassign', { ...reassign, workerId: idle }), /invalid_worker/);
  cmd('owner', 'reassign', reassign);
  assert.equal(worker(id).model, 'large');
  const same = task('owner', 'Inherit', 'research', { workerProvider: 'codex' });
  assert.equal(worker(same).effort, 'low');
  assert.equal(worker(same).model, 'small');
});

test('request owner can use work_assign fields; blocked explicit selection survives loss of inventory', async (t) => {
  const { app, cmd, l, task, worker, control } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('claude');
  cmd('owner', 'bot', { name: 'Owner' });
  cmd('peer', 'bot', { name: 'Peer' });
  const request = task('owner', 'Delegate', 'explicit-claude', { ownerId: 'peer' });
  cmd('peer', 'assign', {
    taskId: request,
    version: 1,
    workerProvider: 'claude',
    workerModel: 'sonnet',
    workerEffort: 'high',
  });
  const blocked = task('peer', 'Later', 'explicit-claude', {
    needs: [request],
    workerProvider: 'claude',
    workerModel: 'sonnet',
    workerEffort: 'high',
  });
  assert.equal(l.task(blocked).status, 'blocked');
  app.work.chatModels.clear();
  await until(() => l.task(request).status === 'submitted');
  control('peer', request, 'accept');
  await until(() => l.task(blocked).status === 'submitted');
  assert.equal(worker(blocked).provider, 'claude');
  assert.equal(worker(blocked).model, 'sonnet');
});

test('provider changed a pinned model: no report, no acceptance, owner sees the observed alternate model', async (t) => {
  const { app, cmd, l, task, control } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect();
  await app.inspect('claude');
  cmd('owner', 'bot', { name: 'Owner' });
  const a = task('owner', 'A', 'model-redirect', { workerModel: 'small' });
  const b = task('owner', 'B', 'wrong-family', { workerProvider: 'claude', workerModel: 'sonnet' });
  for (const id of [a, b]) {
    await until(() => l.task(id).status === 'needs_check');
    assert.ok(l.task(id).engine?.rerouted);
    assert.equal(l.task(id).reports.length, 0);
    assert.throws(() => control('owner', id, 'accept'), /action_unavailable/);
  }
});

test('failed start is visible to owner, queued for retry and can be independently cancelled', async (t) => {
  const { cmd, l, task, control, replies, worker, state, app } = team(t, { chatEngines: engineFixture(t) });
  app.work.chatModels.set('claude', [{ id: 'obsolete', efforts: [] }]);
  cmd('owner', 'bot', { name: 'Owner' });
  const id = task('owner', 'Unavailable', 'review', { workerProvider: 'claude', workerModel: 'obsolete' });
  const sid = worker(id).sessionId;
  await until(() => l.task(id).dispatchIssue === 'unknown_model');
  assert.equal(l.task(id).status, 'queued');
  assert.equal(state(sid)?.recovery?.status, 'failed');
  assert.equal(state(sid)?.queue.length, 1);
  await until(() => replies('owner').some((r) => r.text.includes('unknown_model')));
  control('owner', id, 'cancel');
  await until(() => !state(sid)?.recovery && !state(sid)?.queue.length);
  assert.equal(l.task(id).status, 'cancelled');
});

test('independent provider quota notices do not suppress or resolve one another', (t) => {
  const { app, store } = team(t);
  const quota = (provider: 'codex' | 'claude', remainingPercent: number) =>
    store.transaction(() =>
      store.append(
        provider,
        { type: 'quota.updated', limits: { primary: { remainingPercent }, secondary: null } },
        provider,
      ),
    );
  const open = () =>
    app.inbox
      .page('test')
      .items.filter((i) => i.kind === 'quota' && !i.closed)
      .map((i) => i.sessionId);
  quota('codex', 0);
  quota('claude', 0);
  assert.deepEqual(open(), ['codex', 'claude']);
  quota('claude', 100);
  assert.deepEqual(open(), ['codex']);
});
