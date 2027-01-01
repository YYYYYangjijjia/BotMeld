import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { team } from './team.ts';
import { fixture, until } from './util.ts';
import { request } from './connected.ts';
import { listen } from '../src/http.ts';
import { Client } from '../scripts/client.ts';
import { CodexSession } from '../src/codex/session.ts';
import { localCodex, registrations } from '../src/codex/host.ts';
import { Store } from '../src/store.ts';
import { workspaceKey } from '../src/runtime.ts';
import { Harness, nativeLimits } from '../src/harness.ts';

test('native policy follows the private owner, reloads a bound thread and preserves other sessions', async (t) => {
  const { app, cmd, chat, replies, l } = team(t, { harness: {}, session: { approvalPolicy: 'on-request' } });
  const h = app.harness!;
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('bob', 'bot', { name: 'Bob' });
  const worker = cmd('alice', 'worker', { name: 'Review' });
  const alice = l.actor('alice')!;
  const memberId = alice.id;
  const probe = async (sid: string) => {
    const n = replies(sid).length;
    await chat(sid, 'probe-policy');
    await until(() => replies(sid).length > n && !l.state(sid)?.active);
    return JSON.parse(replies(sid).at(-1)!.text);
  };
  const [first, approval, sameCwd] = await probe('alice');
  assert.deepEqual(first, {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  });
  assert.equal(approval, 'on-request');
  assert.equal(sameCwd, true);
  const binding = l.state('alice')!.binding;
  const version = h.read({ memberId }).version;
  h.save({ memberId, version, flags: { write: false, memory: false } });
  assert.throws(() => h.save({ memberId, version, flags: {} }), /stale_settings/);
  assert.deepEqual(await probe('alice'), [{ type: 'readOnly', networkAccess: false }, 'never', true]);
  assert.deepEqual(l.state('alice')!.binding, binding);
  assert.equal(h.effective(l.member(worker.workerId!)).write, false);
  assert.equal(h.effective(l.member(worker.workerId!)).memory, false);
  assert.equal(h.effective(l.actor('bob')!).write, true);
  assert.throws(
    () =>
      h.save({
        memberId: worker.workerId,
        version: h.read({ memberId: worker.workerId }).version,
        flags: { write: true },
      }),
    /native_capability_denied/,
  );
  h.save({ memberId, version: h.read({ memberId }).version, flags: {} });
  assert.equal((await probe('alice'))[0].type, 'workspaceWrite');
  await chat('alice', 'hold');
  await until(() => l.state('alice')?.active?.phase === 'running');
  assert.throws(
    () => h.save({ version: h.read({}).version, flags: { write: false } }),
    /native_settings_pending/,
  );
});

test('harness settings obey project and operator ceilings and isolate independent chats', (t) => {
  const { app, cmd, l } = team(t, { harness: { subagents: false } });
  const h = app.harness!;
  cmd('entry', 'bot', { name: 'Entry' });
  const projectId = 'test';
  const { memberId } = cmd('entry', 'project', { projectId, name: 'Test' });
  const version = h.read({ projectId }).version;
  h.save({ projectId, version, flags: { write: false, web: false } });
  const m = l.member(memberId!);
  assert.deepEqual(h.effective(m), {
    write: false,
    web: false,
    network: false,
    subagents: false,
    memory: true,
    extensions: [],
    apps: false,
  });
  assert.throws(
    () => h.save({ version: h.read({}).version, flags: { subagents: true } }),
    /native_capability_denied/,
  );
  cmd('short', 'chat', { name: 'Task' });
  assert.equal(h.effective(l.actor('short')!).memory, false);
  assert.throws(() => nativeLimits({ BOTMELD_WORKSPACE_WRITE: 'all' }), /invalid_harness_limit/);
});

test('command network is scoped, inherited, independent of search and survives legacy saves', async t => {
  const { app, cmd, l, chat, replies } = team(t, { harness: nativeLimits({BOTMELD_COMMAND_NETWORK:'1'}) });
  const h = app.harness!;
  cmd('solo','bot',{name:'Helper'});
  cmd('short','chat',{name:'Quick'});
  const owner = l.actor('solo')!;
  const bot = { memberId: owner.id };
  const worker = l.member(cmd('solo','worker',{name:'Assistant'}).workerId!);
  assert.equal(h.effective(worker).network,true);
  assert.equal(h.read({memberId:l.actor('short')!.id}).network,undefined);
  assert.equal(h.effective(l.actor('short')!).network,false);
  const previous = h.read(bot);
  h.save({...bot,version:previous.version,flags:{web:false,write:false}});
  assert.equal(h.effective(owner).web,false);
  assert.equal(h.effective(owner).network,true);
  await chat('solo','probe-policy');
  await until(()=>replies('solo').length>0 && !l.state('solo')?.active);
  assert.deepEqual(JSON.parse(replies('solo')[0]!.text)[0], {type:'readOnly', networkAccess:true});
  h.save({...bot,version:h.read(bot).version,flags:{},network:false});
  assert.equal(h.effective(worker).network,false);
  h.save({...bot,version:h.read(bot).version,flags:{web:true}});
  assert.equal(h.effective(owner).network,false);
  assert.equal(h.permitsOriginal('',owner),false);
  assert.equal(h.permitsOriginal('',owner,true),true);
  h.save({...bot,version:h.read(bot).version,flags:{},network:null});
  assert.equal(h.effective(worker).network,true);
  const projectId='network';
  const {memberId,sessionId}=cmd('solo','project',{projectId,name:'Network'});
  const child=l.member(cmd(sessionId,'worker',{name:'Worker'}).workerId!);
  assert.equal(h.effective(child).network,true);
  h.save({memberId,version:h.read({memberId}).version,flags:{},network:false});
  assert.equal(h.effective(child).network,false);
  h.save({projectId,version:h.read({projectId}).version,flags:{},network:false});
  assert.throws(()=>h.save({memberId,version:h.read({memberId}).version,flags:{},network:true}),/native_capability_denied/);
  assert.throws(()=>nativeLimits({BOTMELD_COMMAND_NETWORK:'yes'}),/invalid_harness_limit/);
  const locked=new Harness(app.work,nativeLimits({BOTMELD_COMMAND_NETWORK:'0'}),()=>true);
  assert.throws(()=>locked.save({version:locked.read({}).version,flags:{},network:true}),/native_capability_denied/);
  assert.throws(()=>h.save({version:h.read({}).version,flags:{},network:'true'}),/native_capability_denied/);
});

test('only administrators see native registrations and scoped skill summaries', async (t) => {
  const { app } = team(t, { harness: {} });
  const token = randomBytes(32).toString('hex');
  const server = await listen(app, { token });
  t.after(() => server.close());
  const c = new Client(server.port, token);
  const view = await request<{ version: string }>(c, '/harness');
  const info = await request(c, '/skills');
  assert.deepEqual(info, {
    skills: [{ scope: 'user', name: 'example', enabled: true }],
    warnings: 0,
    more: 0,
  });
  const invite = await request<Record<string, string>>(c, '/devices', { kind: 'invite', manage: false });
  const { token: user } = await request<{ token: string }>(
    c,
    '/pair',
    {
      instanceId: invite.instanceId,
      inviteId: invite.inviteId,
      protocol: invite.protocol,
      code: invite.code,
      name: 'phone',
      platform: 'ios',
    },
    true,
  );
  const phone = new Client(server.port, user);
  for (const path of ['/harness', '/skills'])
    await assert.rejects(request(phone, path), /device_admin_required/);
  await assert.rejects(
    request(phone, '/harness', { version: view.version, flags: {} }),
    /device_admin_required/,
  );
  await assert.rejects(
    request(c, '/harness', { version: view.version, flags: { danger: true } }),
    /unknown_field/,
  );
  await request(c, '/harness', { version: view.version, flags: { web: false } });
});

test('unverified engine sandbox fails before dispatch', async () => {
  await assert.rejects(
    CodexSession.open(
      { ...fixture, env: { WRONG_BOUNDARY: 'true' } },
      { sandbox: 'workspace-write' },
      () => {},
    ),
    /native_policy_mismatch/,
  );
});

test('registration changes invalidate grants without exposing credentials, legacy binding upgrades only on exact match', (t) => {
  const { root } = team(t);
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });
  const write = (cmd: string) =>
    writeFileSync(join(root, 'config.toml'), '[mcp_servers.example]\ncommand="' + cmd + '"\n');
  write('PRIVATE');
  const ext = registrations()[0]!;
  assert.ok(!JSON.stringify(ext).includes('PRIVATE'));
  const launch = localCodex(root);
  assert.ok(launch.args.includes('mcp_servers.example.enabled=false'));
  const enabled = {
    web: true,
    write: true,
    subagents: true,
    memory: true,
    apps: false,
    extensions: [ext.id],
  };
  const allowed = localCodex(root, false, enabled);
  assert.ok(!allowed.args.includes('mcp_servers.example.enabled=false'));
  assert.ok(allowed.args.includes('memories.generate_memories=false'));
  assert.equal(launch.threadConfig, undefined);
  assert.ok(allowed.threadConfig);
  const config = allowed.threadConfig!;
  assert.equal(config['memories.generate_memories'], false);
  assert.equal(config['features.multi_agent'], true);
  assert.equal(config.web_search, 'live');
  assert.equal(config['sandbox_workspace_write.network_access'], false);
  const online = localCodex(root,false,{...enabled,network:true,web:false});
  assert.equal(online.threadConfig!['sandbox_workspace_write.network_access'],true);
  assert.equal(online.threadConfig!.web_search,'disabled');
  assert.ok(online.args.includes('sandbox_workspace_write.network_access=true'));
  assert.deepEqual(config['sandbox_workspace_write.writable_roots'], []);
  assert.ok(!JSON.stringify(config).includes('PRIVATE'));
  assert.deepEqual(
    allowed.args.slice(3),
    Object.entries(config).flatMap(([key, value]) => ['-c', key + '=' + JSON.stringify(value)]),
  );
  write('REPLACED');
  assert.ok(localCodex(root, false, enabled).args.includes('mcp_servers.example.enabled=false'));
  const legacy = workspaceKey({ launch }),
    next = workspaceKey({ launch, harness: {} });
  const path = join(root, 'old.db');
  new Store(path, legacy).close();
  assert.throws(() => new Store(path, next, Date.now, 'other'), /different_workspace/);
  new Store(path, next, Date.now, legacy).close();
  new Store(path, workspaceKey({ launch: allowed, harness: { web: false } })).close();
  assert.notEqual(next, workspaceKey({ launch: { ...launch, cwd: join(root, 'other') }, harness: {} }));
});

test('external grants identify their blocking scope, stay below write limits and share one review default', t => {
  const {app, cmd, l} = team(t, {harness:{}});
  const h=app.harness!;
  cmd('alice','bot',{name:'Alice'});
  const memberId = l.actor('alice')!.id;
  const apps = () => h.read({memberId}).items.find(i=>i.key==='apps')!;
  assert.equal(apps().blockedBy, 'global');
  assert.deepEqual(h.approval(true,false),{approvalPolicy:'on-request',reviewer:'auto_review'});
  for (const args of [[true,true],[false,false]] as const)
    assert.equal(h.approval(args[0],args[1]).approvalPolicy,'never');
  assert.throws(()=>h.save({memberId,version:h.read({memberId}).version,flags:{apps:true}}),/native_capability_denied/);
  const version = h.read({}).version;
  assert.throws(()=>h.save({version, flags:{apps:true,write:false}}),/native_capability_denied/);
  assert.throws(()=>h.save({version,flags:{},review:'always-allow'}),/native_capability_denied/);
  h.save({version, flags:{apps:true}, review:'manual'});
  assert.equal(apps().enabled,true);
  assert.equal(apps().blockedBy,undefined);
  assert.deepEqual(h.approval(true,false),{approvalPolicy:'on-request',reviewer:'user'});
  h.save({memberId,version:h.read({memberId}).version,flags:{write:false}});
  assert.equal(h.effective(l.actor('alice')!).apps,false);
  h.save({memberId,version:h.read({memberId}).version,flags:{}});
  assert.equal(apps().enabled,true);
  h.save({version:h.read({}).version,flags:{},review:'sandbox'});
  assert.equal(h.approval(true,false).approvalPolicy,'never');
  assert.equal(apps().blockedBy,'global');
  const locked = new Harness(app.work, {apps:false}, ()=>true, 'never');
  assert.equal(locked.read({memberId}).items[4]!.blockedBy,'server');
  assert.throws(()=>locked.save({version:locked.read({}).version,flags:{},review:'auto'}), /native_capability_denied/);
});

test('profile changes update one bound thread once, even with intervening changes during a turn', async t => {
  const env: Record<string, string> = {};
  const { root, app, cmd, l, chat, replies, store } = team(t, {launch:{...fixture,env},harness:{}});
  const trace = env.PROFILE_TRACE = join(root,'updates');
  cmd('member','bot',{name:'Alice',instructions:'Original'});
  const state = () => l.state('member')!;
  const ask = async (text:string) => {
    const count = replies('member').length;
    await chat('member',text);
    await until(()=>replies('member').length>count && !state().active);
  };
  await ask('first');
  const native = state().binding!.nativeId;
  assert.equal(existsSync(trace),false);
  await chat('member','hold','running');
  await until(()=>state().active?.phase==='running');
  cmd('member','profile',{name:'Intermediate'});
  cmd('member','profile',{name:'Astra',title:'Research',instructions:'Decision rules',delegation:'Prioritize fast execution'});
  await chat('member','followup','next');
  assert.equal(state().active?.turnId,'running');
  assert.equal(state().queue[0]?.id,'next');
  await app.command({kind:'stop',sessionId:'member',turnId:'running',id:'end-running'});
  if (state().paused) await app.command({kind:'resume',sessionId:'member',id:'continue'});
  await until(()=>!state().active && !state().queue.length);
  const updates = ()=>readFileSync(trace,'utf8').trim().split('\n').map(line=>JSON.parse(line.slice(line.indexOf('{'))));
  assert.deepEqual(updates(),[{name:'Astra',title:'Research',instructions:'Decision rules',delegationPreference:'Prioritize fast execution'}]);
  await ask('again');
  assert.equal(updates().length,1);
  cmd('member','profile',{instructions:null,title:null,delegation:null});
  await ask('cleared');
  assert.deepEqual(updates()[1],{name:'Astra',title:null,instructions:null,delegationPreference:null});
  assert.equal(store.sessions()[0]!.binding!.nativeId,native);
  assert.doesNotMatch(JSON.stringify(app.messages.page('member')), /Decision rules|Prioritize fast execution/);
});

test('a rejected profile update keeps the original message queued without an outdated turn',async t=>{
  const {cmd,chat,l,replies}=team(t,{launch:{...fixture,env:{REJECT_PROFILE:'1'}}});
  cmd('owner','bot',{name:'One'});
  await chat('owner','first');
  await until(()=>replies('owner').length===1&&!l.state('owner')?.active);
  const old=l.state('owner')!.binding!.profileHash;
  cmd('owner','profile',{name:'Two'});
  await chat('owner','not sent','saved');
  await until(()=>!!l.state('owner')?.recovery);
  const state=l.state('owner')!;
  assert.equal(state.queue[0]?.id,'saved');
  assert.equal(state.review,undefined);
  assert.equal(state.binding!.profileHash,old);
  assert.equal(replies('owner').length,1);
});

test('server account access is per resident Bot, revocable and never a Worker or danger bypass', (t) => {
  const { app, cmd, l } = team(t, { harness: { network: true } });
  const h = app.harness!;
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('bob', 'bot', { name: 'Bob' });
  const alice = l.actor('alice')!,
    bob = l.actor('bob')!;
  const worker = l.member(cmd('alice', 'worker', { name: 'Sam' }).workerId!);
  const memberId = alice.id;
  const grant = { memberId, version: h.read({ memberId }).accountAccess!.version, accountAccess: true };
  assert.throws(() => h.save(grant), /device_admin_required/);
  assert.throws(() => h.save({ ...grant, memberId: worker.id }, 'server'), /native_capability_denied/);
  assert.equal(h.save(grant, 'server').accountAccess?.enabled, true);
  assert.throws(() => h.save(grant, 'server'), /stale_settings/);
  assert.equal(h.effective(alice).account, true);
  assert.ok(!h.effective(worker).account && !h.effective(bob).account);
  const request = {
    kind: 'approval' as const,
    operation: 'command' as const,
    cwd: '/tmp',
    command: 'python3 run.py',
    detail: 'run',
    choices: ['accept', 'decline'],
  };
  assert.equal(h.evaluate(alice, alice, request)?.automatic, true);
  assert.equal(h.evaluate(worker, alice, request)?.consult, true);
  const uncertain = { ...request, command: 'project-inspector --summary' };
  assert.equal(h.impact(alice.sessionId, uncertain).kind, 'uncertain');
  assert.equal(h.evaluate(alice, alice, uncertain)?.automatic, true);
  assert.equal(h.evaluate(worker, alice, uncertain)?.consult, true);
  assert.equal(h.evaluate(worker, alice, uncertain)?.automatic, undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, humanOnly: true }), undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, protectionTarget: 'stale' }), undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, restriction: 'missing_target' }), undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, nested: true }), undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, choices: ['decline'] }), undefined);
  assert.equal(h.evaluate(alice, alice, { ...uncertain, reviewScope: 'network' }), undefined);
  for (const command of ['sudo ls','systemctl --user status sync','git push origin main','cat ~/.codex/skills/demo/SKILL.md',
    "rg 'unlink|exec|rmtree' src", "python3 - <<'PY'\n# "+'x'.repeat(50_000)+"\nprint(42)\nPY"])
    assert.equal(h.evaluate(alice,alice,{...request,command})?.automatic,true,command.slice(0,70));
  for (const command of ['rm -rf data', 'cat ~/.ssh/id_rsa','sudo reboot','git reset --hard','systemctl stop botmeld-desktop'])
    assert.equal(h.evaluate(alice, alice, { ...request, command }), undefined);
  assert.equal(h.approval(true, true, true).approvalPolicy, 'untrusted');
  h.save({ ...grant, accountAccess: false, version: h.read({ memberId }).accountAccess!.version }, 'server');
  assert.ok(!h.effective(alice).account);
  assert.equal(h.evaluate(alice, alice, uncertain), undefined);
  assert.equal(h.evaluate(worker, alice, uncertain), undefined);
  assert.equal(h.evaluate(alice, alice, request), undefined);
});

test('editing a shared Bot profile keeps its verified host, but changing policy still reopens it', async t => {
  const env: Record<string, string> = {};
  const { root, app, cmd, l, chat, replies } = team(t, {launch:{...fixture,env},harness:{}});
  const trace = env.PROFILE_TRACE = join(root,'updates');
  // Substitute only the desktop boundary. Exercise the ordinary runtime,
  // account checks, injection RPC and profile persistence on the fixture host.
  Object.assign(app, {sharedSocket: () => 'fixture'});
  const original = CodexSession.open;
  let opens = 0, checks = 0;
  t.mock.method(CodexSession, 'open', async (...args: Parameters<typeof original>) => {
    ++opens;
    const session = await original(...args);
    Object.defineProperty(session,'sharing',{value:{limited:false,readOnly:true}});
    const update = session.updateSharedProfile.bind(session);
    t.mock.method(session, 'updateSharedProfile', async (text: string) => {
      Reflect.set(session, 'shared', {async idle(){ ++checks; }});
      try { await update(text); }
      finally { Reflect.set(session, 'shared', undefined); }
    });
    return session;
  });
  cmd('member','bot',{name:'Alice',instructions:'Original'});
  const ask = async (text:string) => {
    const count = replies('member').length;
    await chat('member',text);
    await until(()=>replies('member').length>count && !l.state('member')!.active);
  };
  await ask('first');
  const before = l.state('member')!.binding!.profileHash;
  cmd('member','profile',{instructions:'Updated'});
  await ask('second');
  await ask('third');
  assert.equal(opens,1);
  assert.equal(checks,1);
  assert.notEqual(l.state('member')!.binding!.profileHash,before);
  assert.equal(readFileSync(trace,'utf8').split('Updated').length,2);
  const h = app.harness!, memberId = l.actor('member')!.id;
  h.save({memberId,version:h.read({memberId}).version,flags:{write:false}});
  await ask('fourth');
  assert.equal(opens,2);
});
