import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Matters } from '../src/matters.ts';
import { team } from './team.ts';
import { dialog } from './dialog.ts';
import { timeline } from '../src/workspace.ts';
import { until } from './util.ts';

test('a matter reuses the original input, engine reply and correction; reopening creates neither turn nor task', async t=>{
  const {app,cmd,state,replies}=team(t);
  cmd('a','bot',{name:'Helper'});
  cmd('b','bot',{name:'Other'});
  const run=(args:object)=>app.matters.request({sessionId:'a',...args});
  const m=run({action:'create',title:'First'}).matter!;
  const read=()=>run({action:'read',id:m.id});
  const send={kind:'message',id:'first',sessionId:'a',matterId:m.id,text:'estimate'};
  const received=await app.command(send);
  assert.equal(received.messageId,send.id);
  assert.equal(read().messages[0]!.text,'estimate');
  await until(()=>!state('a')?.active && replies('a').length);
  assert.equal(read().messages.length,2);
  const same=timeline(app,'a',0,40).messages;
  assert.deepEqual(read().messages.map(x=>x.id),same.map(x=>x.id).reverse());
  assert.deepEqual(same.map(x=>x.matters?.[0]?.id),[m.id,m.id]);
  assert.equal(same[0]!.text,'estimate');
  const update=(status:string,version:number)=>run({action:'update',status,version,id:m.id,reason:'test'}).matter!;
  const closed=update('archived',m.version);
  assert.equal(closed.reason,'test');
  assert.equal(read().messages.length,2);
  assert.equal((await app.command(send)).messageId,send.id);
  await assert.rejects(app.command({...send,id:'second'}),/matter_closed/);
  await assert.rejects(app.command({...send,id:'foreign',sessionId:'b'}),/matter_not_found/);
  assert.throws(()=>update('active',m.version),/stale_matter/);
  const cancelled=update('cancelled',closed.version);
  assert.equal(run({action:'list',status:'active'}).items.length,0);
  assert.equal(update('active',cancelled.version).id,m.id);
  assert.equal(replies('a').length,1);
  await app.command({kind:'edit',sessionId:'a',id:'fix',messageId:'first',version:1,text:'corrected'});
  assert.equal(read().messages[0]!.text,'corrected');
  assert.ok(!JSON.stringify(read()).includes('estimate'));
  await app.command({kind:'withdraw',sessionId:'a',id:'undo',messageId:'first',version:2});
  assert.equal(read().messages.length,0);
});

test('Bot tracks its own direct messages with precise versioned links; user exclusions and session boundaries prevail',async t=>{
  const {app,cmd,script}=team(t);
  cmd('home','bot',{name:'Helper'});
  cmd('other','bot',{name:'Another'});
  const call=(args:Record<string,unknown>)=>script('home','matter_track',args);
  const first=JSON.parse(await call({action:'create',title:'Alpha'}));
  assert.equal(first.title,'Alpha');
  const id=first.id;
  const matter=(args:object)=>app.matters.request({sessionId:'home',...args});
  const initial=matter({action:'read',id});
  assert.equal(initial.messages.length,2);
  const input=initial.messages.find(m=>m.source==='user')!;
  const refs=[{messageId:input.id,version:input.version}];
  const found=JSON.parse(await call({action:'search',query:'Alpha'}));
  assert.ok(found.items.some((x:{messageId:string})=>x.messageId===input.id));
  const batch=JSON.parse(await call({action:'scan',id}));
  assert.ok(batch.offered>0);
  assert.equal(batch.processed,0);
  assert.equal(await call({action:'scan',id,processedThrough:batch.offered+2000}),'stale_matter');
  const next=JSON.parse(await call({action:'scan',id,processedThrough:batch.offered}));
  assert.equal(next.processed,batch.offered);
  assert.ok(next.items.every((item:{seq:number})=>item.seq>batch.offered));
  const detail=JSON.parse(await call({action:'read',id}));
  assert.ok(detail.items.some((x:{messageId:string})=>x.messageId===input.id));
  const second=JSON.parse(await call({action:'create',title:'Beta',refs}));
  assert.equal(second.pairedReplies,1);
  assert.equal(second.count,2);
  assert.deepEqual(matter({action:'read',id:second.id}).messages.map(m=>m.id),initial.messages.map(m=>m.id));
  assert.equal(matter({action:'list'}).items.length,2);
  assert.equal(matter({action:'read',id:second.id}).messages[0]!.matters?.length,2);
  assert.throws(()=>matter({action:'link',id,refs:[{...refs[0],version:23}]}),/stale_reference/);
  assert.throws(()=>matter({action:'update',id,version:1,title:'Beta'}),/matter_name_in_use/);
  assert.equal(await script('other','matter_track',{action:'read',id}),'matter_not_found');
  matter({action:'unlink',id,refs});
  assert.equal(await call({action:'link',id,refs}),'stale_reference');
  assert.equal(matter({action:'read',id}).messages.length,1);
  matter({action:'link',id,refs});
  assert.equal(matter({action:'read',id}).messages.length,2);
  const worker=cmd('home','worker',{name:'Resident'});
  const active=JSON.parse(await script(worker.sessionId,'matter_track',{action:'create',title:'Resident topic'}));
  assert.equal(active.title,'Resident topic');
  assert.throws(()=>matter({action:'read',id:active.id}),/matter_not_found/);
  const project=cmd('home','project',{name:'Team',projectId:'study'});
  const workerInProject=cmd(project.sessionId,'worker',{name:'Project worker'});
  assert.throws(()=>app.matters.request({sessionId:workerInProject.sessionId,action:'list'}),/matter_unavailable/);
});

test('Bot settings use existing authority, and project topic reads require live access and stay within linked messages',async t=>{
  const {app,cmd,script,l}=team(t);
  cmd('home','bot',{name:'Global'});
  const sid=cmd('home','project',{name:'Team',projectId:'study'}).sessionId;
  const other=cmd(sid,'bot',{projectId:'study',name:'Peer'}).sessionId;
  const leadId=l.actor(sid)!.id, memberId=l.actor(other)!.id;
  const req=(action:string,data:object={})=>app.matters.request({sessionId:sid,action,...data});
  const create={action:'create',title:'Topic'};
  assert.equal(req('list').items.length,0);
  assert.throws(()=>req('create',{title:'Topic'}),/matter_tracking_off/);
  assert.equal(await script(sid,'matter_track',create),'matter_tracking_off');
  assert.throws(()=>app.matters.request({sessionId:sid,action:'tracking',enabled:true},'turn'),/matter_unavailable/);
  const settings=(session:string,id:string,matterTracking:boolean)=>
    script(session,'work_configure_bot',{key:'setting',memberId:id,matterTracking});
  assert.equal(JSON.parse(await script(sid,'work_bot_profile',{memberId})).matterTracking,false);
  assert.equal(JSON.parse(await settings(sid,leadId,true)).matterTracking,true);
  const {id}=JSON.parse(await script(sid,'matter_track',create));
  assert.equal(req('read',{id}).messages.length,2);
  assert.throws(()=>app.matters.request({sessionId:other,...create}),/matter_tracking_off/);
  assert.equal(JSON.parse(await settings(sid,memberId,true)).matterTracking,true);
  assert.equal(await settings('home',memberId,false),'invalid_target');
  assert.equal(await script(other,'matter_track',{action:'read',id}),'matter_not_found');
  const second=JSON.parse(await script(other,'matter_track',{...create,description:'Office'}));
  assert.notEqual(second.id,id);
  req('tracking',{enabled:false});
  assert.equal(req('read',{id}).messages.length,2);
  await assert.rejects(app.command({kind:'message',id:'ignored',sessionId:sid,matterId:id,text:'No'}),/matter_tracking_off/);
  assert.equal(await script(sid,'matter_track',{action:'link',id}),'matter_tracking_off');
  const read={action:'read',memberId,id:second.id};
  const list={action:'list',memberId};
  const index=JSON.parse(await script(sid,'matter_track',list)).items[0];
  assert.equal(index.count,2);
  assert.equal(index.status,'active');
  assert.equal(index.description,'Office');
  assert.equal(JSON.parse(await script(sid,'matter_track',read)).items.length,2);
  assert.equal(await script(sid,'matter_track',{...read,action:'link'}),'invalid_target');
  assert.equal(await script(other,'matter_track',{...list,memberId:leadId}),'invalid_target');
  assert.equal(await script('home','matter_track',read),'invalid_target');
  cmd('home','access',{projectId:'study',mode:'view'});
  const item=JSON.parse(await script('home','matter_track',read)).items[0];
  const part={...read,messageId:item.messageId,version:item.version};
  assert.equal(JSON.parse(await script('home','matter_track',part)).text,item.text);
  assert.equal(await script('home','matter_track',{...part,messageId:'unknown'}),'stale_reference');
  assert.equal(await script('home','matter_track',{...list,action:'search',query:'Office'}),'invalid_target');
  cmd('home','access',{projectId:'study',mode:'none'});
  assert.equal(await script('home','matter_track',part),'invalid_target');
  req('tracking',{enabled:true});
  assert.equal(req('list').items[0]!.id,id);
});

test('a temporary visit grants linked reads only while the current access is live', async t=>{
  const {app,cmd,chat,l,w}=team(t);
  cmd('visitor','bot',{name:'Visitor'});
  const {sessionId,memberId}=cmd('visitor','project',{name:'Team',projectId:'study'});
  app.matters.request({sessionId,action:'tracking',enabled:true});
  const topic=app.matters.request({sessionId,action:'create',title:'Visible'}).matter!;
  await chat('visitor','hold');
  await until(()=>{
    const active=l.state('visitor')?.active;
    return active?.phase==='running' && w.messages.deliveredInputs('visitor',active.turnId).length===1;
  });
  const state=l.state('visitor')!;
  const request=()=>app.matters.tool(state).run({action:'read',memberId,id:topic.id},new AbortController().signal);
  await assert.rejects(request(),/invalid_target/);
  const turn=state.active!.turnId;
  l.store.transaction(()=>w.visits(l.bot('visitor'),turn,{action:'visit',projectId:'study'}));
  assert.equal(l.grant('visitor','study').untilTurn,turn);
  assert.equal(JSON.parse(await request()).matter.title,'Visible');
  cmd('visitor','access',{projectId:'study',mode:'none'});
  await assert.rejects(request(),/invalid_target/);
});

test('grouping history is incremental, uses versioned anchors, keeps the same matter ID across rename and does not steer across matters',t=>{
  const {app}=team(t);
  const sessionId='main';
  const {state,exchange}=dialog(app,sessionId);
  const opts=(args:object)=>app.matters.request({sessionId,...args});
  const refs=[];
  for (let i=0;i<36;i++) {
    const messageId='message'+i;
    exchange(messageId,'case '+i,'reply '+i);
    refs.push({messageId,version:1});
  }
  const a=opts({action:'create',title:'One',refs}).matter!;
  const page=opts({action:'read',id:a.id});
  assert.equal(page.nextOffset,30);
  assert.equal(page.messages[0]?.text,'case 35');
  assert.equal(opts({action:'read',id:a.id,offset:page.nextOffset}).messages.length,6);
  assert.equal(app.matters.separate(sessionId,'message0',refs[1]!),true);
  const update=opts({action:'update',id:a.id,version:1,title:'First'}).matter!;
  assert.equal(a.id,update.id);
  assert.notEqual(opts({action:'create',title:'One'}).matter?.id,a.id);
  const q={kind:'message' as const,id:'question',sessionId,text:'next step?',references:[refs[0]!]};
  app.store.reserve(q.id,sessionId,q.id);
  app.messages.accept(state,q,{id:q.id,sessionId});
  assert.match(app.matters.context(state,state.queue[0]!),/First/);
  assert.doesNotMatch(app.matters.context(state,state.queue[0]!),/case 0/);
});

test('routine classification uses only compact active matter hints and explicit scoped recall',async t=>{
  const {app,cmd,script}=team(t);
  cmd('home','bot',{name:'Helper'});
  const call=(args:Record<string,unknown>)=>script('home','matter_track',args);
  const run=(args:object)=>app.matters.request({sessionId:'home',...args});
  const first=JSON.parse(await call({action:'create',title:'Alpha',description:'Annual planning'}));
  const id=first.id;
  assert.equal(first.description,undefined);
  const list=async (args:object={})=>JSON.parse(await call({action:'list',...args}));
  assert.deepEqual((await list({query:'ANNUAL'})).items,[{id,title:'Alpha',description:'Annual planning',version:1}]);
  assert.equal(await call({action:'update',version:1,id,description:'x'.repeat(121)}),'invalid_text');
  const revised=JSON.parse(await call({action:'update',version:1,id,description:'Office move'}));
  assert.equal(revised.version,2);
  assert.equal((await list({query:'annual'})).items.length,0);
  assert.equal(run({action:'list',query:'move'}).items[0]?.id,id);
  assert.equal(await call({action:'update',version:1,id,description:'obsolete'}),'stale_matter');
  let version=2;
  for (const status of ['archived','cancelled']) {
    run({action:'update',id,version:version++,status});
    assert.equal((await list()).items.length,0);
    assert.equal((await list({query:'move'})).items.length,0);
    assert.equal(await call({action:'list',status}),'invalid_query');
    assert.equal((await list({status,query:'move'})).items[0].id,id);
    assert.equal(run({action:'read',id}).matter?.status,status);
    assert.equal(await call({action:'create',title:'Alpha'}),'matter_closed');
  }
  for(let i=0;i<7;i++) run({action:'create',title:'Item '+i});
  const preview=timeline(app,'home',0,10).matterPreview!;
  assert.equal(preview.total,7);
  assert.deepEqual(preview.items.slice(0,3).map(m=>m.title),['Item 6','Item 5','Item 4']);
  assert.equal(timeline(app,'home',10,10).matterPreview,undefined);
  const page=await list();
  assert.equal(page.items.length,5);
  assert.equal(page.nextOffset,5);
  assert.equal((await list({offset:page.nextOffset})).items.length,2);
  assert.equal(run({action:'list'}).items.length,7);
});

test('the Bot’s final reply after delegation follows the original matter without Worker logs',async t=>{
  const {app,cmd,replies,task}=team(t);
  const sessionId='home';
  cmd(sessionId,'bot',{name:'Helper'});
  const id=app.matters.request({action:'create',sessionId,title:'Worksheet'}).matter!.id;
  await app.command({kind:'message',sessionId,id:'prepare',text:'Prepare a sheet',matterId:id});
  await until(()=>replies(sessionId).at(-1)?.status==='complete');
  task(sessionId,'Worksheet','deliver',{basedOn:[{messageId:'prepare',version:1}]});
  const report=()=>replies(sessionId).find(m=>m.text.includes('Report only') && m.status==='complete');
  await until(()=>report());
  const read=()=>app.matters.request({action:'read',sessionId,id}).messages;
  const result=report()!;
  assert.ok(timeline(app,sessionId,0,40).messages.find(m=>m.id===result.id)?.matterResult);
  assert.ok(read().some(m=>m.id===result.id),JSON.stringify({task:!!result.taskId,phase:result.phase,
    refs:result.references,role:result.source,shown:read().length}));
  assert.ok(read().every(m=>m.sessionId===sessionId && (m.source==='user' || m.source==='bot')));
  await app.command({kind:'withdraw',sessionId,id:'undo',messageId:'prepare',version:1});
  assert.ok(!read().some(m=>m.id===result.id));
});

test('historical pairs migrate once and preserve device choices, removals and closed topics', t=>{
  const {app,store}=team(t);
  const sessionId='past';
  const {exchange}=dialog(app,sessionId);
  exchange('a','question','answer');
  exchange('b','second','another');
  const refs=['a','b'].map(messageId=>({messageId,version:1}));
  const tag=(title:string,turn?:string)=>app.matters.request({action:'create',sessionId,title,refs},turn).matter!.id;
  // A core note may have been read during turn a. Its final answer remains
  // visible to the device but must not become retrievable by the model.
  store.db.prepare('INSERT OR IGNORE INTO history_excluded VALUES(?,?)').run(sessionId,'a');
  const id=tag('Bot','organize'),manual=tag('Device'),closed=tag('Closed','organize');
  const read=(id:string)=>app.matters.request({sessionId,action:'read',id}).messages;
  const answer=read(id).find(m=>m.text==='another')!;
  app.matters.request({sessionId,id,action:'unlink',refs:[{messageId:answer.id,version:1}]});
  app.matters.request({sessionId,id:closed,action:'update',version:1,status:'archived'});
  // Recreate the 0.8.0 index without dropping any explicit exclusions.
  store.db.exec("DELETE FROM matter_links WHERE removed=0 AND message NOT IN ('a','b'); DELETE FROM meta WHERE key='matter_reply_pairs'");
  assert.equal(read(id).length,2);
  for(let i=0;i<2;i++){
    new Matters(app.work,app.continuity.history);
    assert.deepEqual(read(id).map(m=>m.text),['second','answer','question']);
    const recalled=app.matters.request({sessionId,id,action:'read'},'later').messages;
    assert.deepEqual(recalled.map(m=>m.text),['second','question']);
    assert.equal(read(manual).length,2);
    assert.equal(read(closed).length,2);
  }
});

test('a Bot can review and explicitly tag a mixed answer but cannot override a user exclusion', async t=>{
  const {app,store,script}=team(t);
  const sessionId='mixed';
  const {exchange}=dialog(app,sessionId);
  exchange('a','first','comparison');
  exchange('b','other','different');
  const refs=[{messageId:'a',version:1}];
  const reply=timeline(app,sessionId,0,40).messages.find(m=>m.text==='comparison')!;
  store.db.prepare("UPDATE messages SET detail=json_set(detail,'$.references',json(?)) WHERE session=? AND id=?")
    .run(JSON.stringify([...refs,{messageId:'b',version:1}]),sessionId,reply.id);
  const call=(args:Record<string,unknown>)=>script(sessionId,'matter_track',args);
  const item=JSON.parse(await call({action:'create',title:'Chosen',refs}));
  assert.equal(item.count,1);
  assert.deepEqual(item.reviewReplies,[{messageId:reply.id,version:1}]);
  const near=JSON.parse(await call({action:'search',around:reply.id}));
  assert.ok(near.items.some((m:{messageId:string})=>m.messageId===reply.id));
  const link={action:'link',id:item.id,refs:item.reviewReplies};
  assert.equal(JSON.parse(await call(link)).count,2);
  app.matters.request({...link,sessionId,action:'unlink'});
  assert.equal(await call(link),'stale_reference');
  assert.equal(JSON.parse(await call({...link,refs})).count,1);
});

test('a Bot adds B to an input from A and both views share the same original pair', async t=>{
  const {app,cmd,state,replies}=team(t);
  const sessionId='both';
  cmd(sessionId,'bot',{name:'Testing'});
  const request=(args:object)=>app.matters.request({sessionId,...args});
  const [a,b]=['A','B'].map(title=>request({action:'create',title}).matter!.id);
  const text='Test tool:'+JSON.stringify({tool:'matter_track',args:{action:'link',id:b}});
  await app.command({sessionId,kind:'message',matterId:a,id:'same',text});
  await until(()=>!state(sessionId)?.active && replies(sessionId).some(m=>m.status==='complete'));
  const all=timeline(app,sessionId,0,40).messages;
  assert.equal(all.length,2);
  for(const m of all) assert.deepEqual(m.matters?.map(i=>i.id).sort(),[a,b].sort());
  for(const id of [a,b]) assert.deepEqual(request({action:'read',id}).messages.map(m=>m.id),all.map(m=>m.id).reverse());
});
