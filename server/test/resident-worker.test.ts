import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from './util.ts';
import { team } from './team.ts';
import { workTools } from '../src/work/tools.ts';

const tool = 'work_configure_worker';

test('keep three independent Workers, rename in place, reject stale edits and reuse by id', async t => {
  const {cmd, l, w, script, state, task, worker, replies, chat} = team(t);
  cmd('home','bot',{name:'Home'});
  cmd('other','bot',{name:'Other'});
  const edit = (args:object) => script('home',tool,{key:'manage', ...args});
  const list = async () => JSON.parse(await script('home','work_list',{})).workers;
  for (const name of ['One','Two','Three']) {
    const result = JSON.parse(await edit({create:true, name}));
    assert.equal(result.pinned,true);
    assert.equal(l.current(result.workerId),undefined);
  }
  assert.match(await edit({create:true, name:'One'}),/worker_name_in_use/);
  const rows = await list();
  assert.equal(rows.length,3);
  const [{id:workerId,profileVersion,canConfigure}] = rows;
  assert.equal(canConfigure,true);
  const first = l.member(workerId);
  await chat(first.sessionId,'First only');
  await until(()=>replies(first.sessionId).length && !state(first.sessionId)?.active);
  assert.match(await script('other',tool,{key:'rename',workerId,profileVersion,name:'X'}),/worker_not_found/);
  const updated = JSON.parse(await edit({workerId,profileVersion,name:'New',title:'Specialist',tool:'book',pet:{color:'#123456'}}));
  assert.equal(l.member(workerId).name,'New');
  assert.equal(l.member(workerId).sessionId,first.sessionId);
  assert.equal(l.member(workerId).pet?.color,'#123456');
  assert.match(await edit({workerId,profileVersion,pinned:false}),/stale_profile/);
  assert.ok(!workTools(w,first,l.state(first.sessionId)!).some(x=>x.name===tool));
  assert.equal(replies(l.member(rows[1].id).sessionId).length,0);
  const hide = JSON.parse(await edit({workerId,profileVersion:updated.profileVersion,pinned:false}));
  assert.equal(hide.pinned,false);
  assert.equal(l.member(workerId).resident,true);
  assert.throws(()=>cmd(first.sessionId,'profile',{profileVersion:updated.profileVersion,name:'Stale'}),/stale_profile/);
  assert.equal(JSON.parse(await edit({workerId,profileVersion:hide.profileVersion,pinned:true})).pinned,true);
  const id = task('home','Another request','Review',{workerId});
  assert.equal(worker(id).sessionId,first.sessionId);
  assert.throws(()=>task('home','Duplicate','Review',{workerId}),/worker_busy/);
  assert.equal(l.roster(l.bot('home')).filter(m=>m.role==='worker').length,3);
});

test('only authorized managers edit; pin an existing Worker without changing its assignment',async t=>{
  const {cmd,script,l,task,worker} = team(t);
  const {sessionId:lead} = cmd('home','project',{projectId:'lab',name:'Lab'});
  const a = cmd(lead,'bot',{projectId:'lab',name:'Owner'});
  const b = cmd(lead,'bot',{projectId:'lab',name:'Peer'});
  const id = task(a.sessionId,'Draft');
  const w = worker(id);
  const args = {key:'pin',workerId:w.id,profileVersion:1,pinned:true,name:'Archive desk'};
  assert.match(await script(b.sessionId,tool,args),/manager_required/);
  assert.equal(JSON.parse(await script(lead,tool,args)).pinned,true);
  assert.equal(worker(id).id,w.id);
  assert.equal(l.member(w.id).temporary,undefined);
  assert.match(await script(lead,tool,{...args,profileVersion:2,instructions:'Replace'}),/worker_busy/);
  assert.throws(()=>cmd(lead,'configureWorker',{workerId:w.id,profileVersion:2,pinned:false}),/not_allowed/);
});

test('a private manager can find an archived chat and its task report without starting the Worker', async t => {
  const { app, l, cmd, script, task, control, chat, replies, state } = team(t);
  cmd('home','bot',{name:'Home'});
  const {workerId, sessionId} = cmd('home','worker',{name:'Desk'});
  await chat(sessionId, 'Invoice 123', 'invoice');
  await until(() => replies(sessionId).length && !state(sessionId)?.active);
  await chat(sessionId, 'password: hidden', 'secret');
  await until(() => replies(sessionId).length === 2 && !state(sessionId)?.active);
  const history = (args: object) => script('home','history_read',{workerId,...args});
  const live = JSON.parse(await history({query:'Invoice'}));
  assert.equal(live.archived,false);
  assert.deepEqual(live.items.map((r: {role:string}) => r.role), ['user','assistant']);
  assert.deepEqual(JSON.parse(await history({query:'hidden'})).items, []);
  const taskId = task('home','Report','deliver',{workerId});
  await until(() => l.task(taskId).status === 'submitted' && replies('home').length === 3 &&
    !state('home')?.active && !state(sessionId)?.active);
  control('home',taskId,'accept');
  await app.command({kind:'archive',sessionId,id:'close'});
  const archived = JSON.parse(await history({around:'invoice'}));
  assert.equal(archived.workerId,workerId);
  assert.equal(archived.archived,true);
  assert.match(archived.items[0].text,/Invoice 123/);
  const past = JSON.parse(await script('home','work_list',{workerId,history:true}));
  assert.equal(past.tasks.length,1);
  assert.equal(past.tasks[0].taskId,taskId);
  assert.deepEqual(JSON.parse(await script('home','work_list',{workerId,history:true,offset:1})).tasks,[]);
  assert.match(await script('home','work_read',{taskId,reportVersion:past.tasks[0].report.version}),/Report only/);
  assert.deepEqual(JSON.parse(await script('home','work_list',{workerId})).tasks,[]);
  assert.deepEqual(JSON.parse(await script('home','history_read',{query:'Invoice 123'})).items,[]);
  assert.equal(l.member(workerId!).archived,true);
  assert.equal(state(sessionId)?.loaded,false);
  assert.equal(l.current(workerId!),undefined);
});

test('only the global manager restores an archived private Worker, without implicitly resuming a pause', async t => {
  const { app, l, cmd, script, state, store, chat, replies, task, worker } = team(t);
  cmd('home','bot',{name:'Home'});
  cmd('other','bot',{name:'Other'});
  const {workerId,sessionId} = cmd('home','worker',{name:'Desk'});
  await chat(sessionId,'Prior fact','fact');
  await until(() => replies(sessionId).length && !state(sessionId)?.active);
  const answer = replies(sessionId)[0]!.id;
  await app.command({kind:'withdraw',sessionId,id:'withdraw',messageId:'fact',version:1});
  await until(() => !state(sessionId)?.active && !state(sessionId)?.queue.length);
  await app.command({kind:'pause',sessionId,id:'pause'});
  await app.command({kind:'archive',sessionId,id:'archive'});
  const [row] = JSON.parse(await script('home','work_list',{})).workers;
  assert.equal(row.canRestore,true);
  const args = {key:'recover',workerId,restore:true,profileVersion:row.profileVersion,pinned:true};
  const revision = JSON.parse(await script('home','history_read',{workerId,changesAfter:0}));
  assert.equal(revision.changes[0].withdrawn,true);
  for (const around of ['fact', answer])
    assert.equal(await script('home','history_read',{workerId,around}),'message_not_found');
  assert.match(await script('home',tool,{...args,profileVersion:1}),/stale_profile/);
  const project = cmd('admin','project',{projectId:'lab',name:'Lab'});
  const projectWorker = cmd(project.sessionId,'worker',{name:'Project desk'});
  await app.command({kind:'archive',sessionId:projectWorker.sessionId,id:'archiveProject'});
  cmd('home','access',{projectId:'lab',mode:'join'});
  for (const [sid,id] of [['other',workerId!],['home',projectWorker.workerId!],[project.sessionId,projectWorker.workerId!]] as const) {
    assert.equal(await script(sid,'history_read',{workerId:id}),'worker_not_found');
    assert.equal(await script(sid,'work_list',{workerId:id,history:true}),'worker_not_found');
    assert.equal(await script(sid,tool,{...args,workerId:id}),'worker_not_found');
  }
  cmd('home','worker',{name:'Desk'});
  assert.match(await script('home',tool,args),/worker_name_in_use/);
  assert.equal(state(sessionId)?.archived,true);
  assert.equal(l.member(workerId!).archived,true);
  const result = JSON.parse(await script('home',tool,{...args,name:'Reopened'}));
  assert.equal(result.workerId,workerId);
  assert.equal(result.archived,false);
  assert.equal(result.paused,true);
  assert.equal(result.pinned,true);
  assert.equal(state(sessionId)?.archived,false);
  assert.equal(state(sessionId)?.paused,true);
  assert.equal(state(sessionId)?.loaded,false);
  assert.equal(store.sessions().find(s=>s.id===sessionId)!.archived,false);
  assert.equal(l.member(workerId!).name,'Reopened');
  assert.equal(l.member(workerId!).archived,false);
  assert.equal(l.member(workerId!).sessionId,sessionId);
  assert.equal(l.current(workerId!),undefined);
  await app.command({kind:'resume',sessionId,id:'resume'});
  const id = task('home','Next','deliver',{workerId});
  assert.equal(worker(id).sessionId,sessionId);
});

test('restoring a private Worker binds the current input and commits exactly one wake with the profile', async t => {
  const { app, l, cmd, w, store, chat } = team(t);
  const owner = w.register('home');
  const {workerId, sessionId} = cmd('home','worker',{name:'Resume'});
  await app.command({kind:'archive',sessionId,id:'close'});
  const profileVersion = l.member(workerId!).profileVersion;
  await chat('home','hold','request');
  await until(() => l.state('home')?.active?.phase === 'running' &&
    app.messages.deliveredInputs('home',l.state('home')!.active!.turnId).length === 1);
  const state = l.state('home')!;
  const configure = workTools(w,owner,state).find(x=>x.name===tool)!;
  const run = () => configure.run({key:'wake',workerId,profileVersion,restore:true,pinned:true},new AbortController().signal);
  const events = () => store.after(0,256).flatMap(e=>e.sessionId===sessionId && e.event.type==='session.awake' ? [e.event] : []);
  store.db.exec(`CREATE TEMP TRIGGER fail_restore BEFORE UPDATE OF outcome ON commands
    WHEN NEW.id LIKE 'tool_%' BEGIN SELECT RAISE(ABORT, 'test_rollback'); END`);
  await assert.rejects(run(),/test_rollback/);
  store.db.exec('DROP TRIGGER fail_restore');
  assert.equal(l.state(sessionId)?.archived,true);
  assert.equal(l.member(workerId!).archived,true);
  assert.equal(events().length,0);
  const first = await run();
  assert.equal(await run(),first);
  assert.equal(events().length,1);
  assert.deepEqual(events()[0]!.instruction,{messageId:'request',version:1});
  assert.equal(l.member(workerId!).pinned,true);
  await app.command({kind:'archive',sessionId,id:'closeAgain'});
  await assert.rejects(run(),/manager_required/);
  assert.equal(l.state(sessionId)?.archived,true);
});
