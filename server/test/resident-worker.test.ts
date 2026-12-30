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
