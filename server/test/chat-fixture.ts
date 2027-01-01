import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
export function engineFixture(t: TestContext, trace?: string, images = false, usage = true, lateCommands: boolean | 'terminal' = false) {
  const home = mkdtempSync(join(tmpdir(), 'bm-provider-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config/antigravity'), { recursive: true });
  writeFileSync(join(home, '.config/antigravity/credential-user-scope'), 'test');
  const bin = join(home, 'driver');
  if (lateCommands === 'terminal') mkdirSync(join(home, '.gemini/antigravity-cli/conversations'), { recursive: true });
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {appendFileSync,readFileSync} from 'node:fs';
const trace = ${JSON.stringify(trace)};
const recordInput = (text, blocks) => {
  if(trace) appendFileSync(trace, JSON.stringify({sid,text,blocks})+'\\n');
};
const args=process.argv, acp=args.includes('acp');
if(args[2]==='auth' && args[3]==='status'){
  console.log(JSON.stringify({loggedIn:true,email:'PRIVATE',orgId:'a'.repeat(8)+'-aaaa-aaaa-aaaa-'+'a'.repeat(12)}));
  process.exit(0);
}
const terminal=${lateCommands === 'terminal'};
async function database(id) {
  const {DatabaseSync}=await import('node:sqlite');
  return new DatabaseSync(process.env.HOME+'/.gemini/antigravity-cli/conversations/'+id+'.db');
}
if(terminal && args.includes('--conversation')){
  if(!process.stdin.isTTY || !args.includes('--sandbox') || !args.includes('--no-server'))process.exit(1);
  const db=await database(args[args.indexOf('--conversation')+1]);
  process.stdin.setRawMode(true);
  console.log('> ? for shortcuts Gemini');
  let typed='';
  for await(const chunk of process.stdin){
    typed+=chunk;
    if(typed==='/compac')console.log('> /compac > /compact Compact the conversation now (summarize history)');
    else if(typed==='/compact')console.log('/compact');
    else if(typed==='/compact\\r'){
      db.prepare('INSERT INTO steps VALUES(2,14,3,?)').run(Buffer.from([18,8,...Buffer.from('/compact')]));
      db.exec('INSERT INTO steps VALUES(3,23,3,NULL)');
      console.log('Conversation compacted 2 steps summarized');
    }else process.exit(1);
  }
  process.exit(0);
}
const classifier=args.includes('--system-prompt');
if(classifier&&(!args.includes('--no-session-persistence')||!args.includes('--safe-mode')||
  !args.includes('--session-id')||args.includes('--resume')||args.includes('--mcp-config')||
  args.some(v=>v.includes('mock-quick'))))process.exit(1);
const work=acp?args.some(a=>a.startsWith('botmeld-work-')):args.includes('--permission-prompt-tool');
let relay,lines;
async function rpc(id,method,params={}) {
  relay.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\\n');
  const msg=JSON.parse((await lines.next()).value);
  if(msg.id!==id||msg.error||msg.result?.isError)throw Error('relay failed');
  return msg.result;
}
if (acp || args.includes('/usage') ? !args.includes('--sandbox') || (!work && !args.includes('botmeld-chat')) :
  !args.includes('--restricted') || (work ? !args.includes('--mcp-config') : args[args.indexOf('--tools')+1]!=='') || !args.includes('--strict-mcp-config'))process.exit(1);
if(args.includes('/usage')) {
  console.log(JSON.stringify({command:{name:'usage',data:{groups:[
    {name:'Gemini Models',buckets:[{window:'5h',remaining_fraction:0.4}]},
    {name:'Claude and GPT models',buckets:[{window:'5h',remaining_fraction:0.81}]}
  ]}}}));
  process.exit(0);
}
let sid = acp ? crypto.randomUUID() : args[args.indexOf(args.includes('--resume')?'--resume':'--session-id')+1];
let last, selectedModel, pending, gap;
const print=v=>console.log(JSON.stringify(v));
const commands=(sessionId,enabled)=>print({method:'session/update',params:{sessionId,update:{
  sessionUpdate:'available_commands_update',availableCommands:enabled?[{name:'compact'}]:[]}}});
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id,type,request,request_id,message,uuid,response,priority}=JSON.parse(line);
  const reply=result=>print({id,jsonrpc:'2.0',result});
  if(acp){
    if(method==='initialize') reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:${images}}},agentInfo:{name:'Antigravity ACP Server'}});
    if(method==='session/list') {
      const row = JSON.parse(readFileSync('listed.json','utf8'));
      reply(params.cursor ? {sessions:[row]} : {sessions:[],nextCursor:'second'});
    }
    if(method==='session/new'||method==='session/load'){
      if(params.sessionId)sid=params.sessionId;
      if(work){
        const m=params.mcpServers[0];
        relay=spawn(m.command,m.args,{env:Object.fromEntries(m.env.map(({name,value})=>[name,value]))});
        lines=createInterface({input:relay.stdout})[Symbol.asyncIterator]();
        await rpc(1,'initialize',{protocolVersion:'2025-03-26'});
        if(!(await rpc(2,'tools/list')).tools.length)process.exit(1);
      }else if(params.mcpServers.length)process.exit(1);
      if(terminal){
        commands(sid,false);
        if(!params.sessionId){
          const db=await database(sid);
          db.exec('CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,step_payload BLOB); INSERT INTO steps VALUES(1,15,3,NULL)');
          db.prepare('INSERT INTO trajectory_meta VALUES(?)').run(sid);
          db.close();
        }
      }
      else if(!${!!lateCommands}) commands(sid,true);
      else if(method==='session/load') setTimeout(()=>commands(sid,true),100);
      reply({sessionId:sid,configOptions:[{id:'mode',currentValue:'default'}],models:{currentModelId:'gem',availableModels:[{modelId:'gem',name:'Gemini'},{modelId:'gem-high',name:'Gemini High'},
          {modelId:'claude-sonnet-5-5-high',name:'Claude Sonnet 5.5 (High)'}]},
        _meta:{antigravity:{tier:{name:'Test plan',upgradeUri:'PRIVATE'}}}});
    }
    if(method==='session/set_model'){
      if(params.sessionId!==sid||params.modelId!=='gem-high')process.exit(1);
      selectedModel=params.modelId;
      reply({});
    }
    if(method==='session/prompt'){
      last=id;
      const send=(sessionUpdate,text)=>print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate,content:{type:'text',text}}}});
      const text=params.prompt[0].text;
      if(text.includes('late-compact')) {
        commands(sid,true);
        commands(sid,true);
        commands('unrelated',false);
      }
      if(text.includes('revoke-compact')) commands(sid,false);
      if(text==='/compact'){
        print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'usage_update',used:54,size:100}}});
        reply({stopReason:'end_turn'});continue;
      }
      recordInput(text,params.prompt.length > 1 ? params.prompt : undefined);
      if(text.endsWith('ordinary-warning')) {
        send('agent_message_chunk','⚠ Individual quota reached. Please upgrade your subscription to increase your limits. 示例');
        reply({stopReason:'end_turn'});
        continue;
      }
      if(selectedModel!=='gem-high' && (text.endsWith('quota-test') ||
          (text.startsWith('A Worker submitted a report.') && text.includes('quota-report')))) {
        send('agent_message_chunk','⚠');
        send('agent_message_chunk',' Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h25m51s.');
        reply({stopReason:'end_turn'});
        continue;
      }
      if(text.includes('explicit-agy') && selectedModel!=='gem-high')process.exit(1);
      if(work&&text.startsWith('Execute the following')){
        await rpc(3,'tools/call',{name:'work_current',arguments:{}});
        const {taskId,version}=JSON.parse(text.slice(text.indexOf('{')));
        if(text.includes('wait-worker-next')){
          send('agent_message_chunk','Starting');
          setTimeout(()=>reply({stopReason:'end_turn'}),350);
          continue;
        }
        if(text.includes('report-gap')) {gap=text;reply({stopReason:'end_turn'});continue;}
        await rpc(4,'tools/call',{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'checked',markdown:'AGY proof'}});
      }
      if (work && text.startsWith('The human updated this assignment.')) {
        const {taskId,version,text:detail}=JSON.parse(text.slice(text.indexOf('{')));
        await rpc(5,'tools/call',{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'updated',markdown:detail}});
      }
      if (work && text.startsWith('Report only.')) {
        const {taskId,version}=JSON.parse(text.slice(text.indexOf('{')));
        if(gap?.includes('report-gap-before')) process.exit(0);
        const denied = await rpc(6,'tools/call',{name:'work_progress',arguments:{key:'forbidden',taskId,version,text:'bad'}}).then(()=>false,()=>true);
        if(!denied) process.exit(13);
        await rpc(7,'tools/call',{name:'work_submit',arguments:{key:'report',taskId,version,summary:'partial',markdown:'Blocked on a read'}});
        if(gap?.includes('report-gap-after')) process.exit(0);
      }
      if(text.includes('window-test')){
        send('agent_message_chunk',process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE || 'default');
        reply({stopReason:'end_turn'});
        continue;
      }
      if(text.includes('idle-budget')){
        print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'usage_update',used:246000,size:1048576}}});
        send('agent_message_chunk','Gem');
        reply({stopReason:'end_turn'});
        continue;
      }
      if (text.includes('idle-sample-')) {
        const usage = {inputTokens:101, cachedReadTokens:0, cachedWriteTokens:0, outputTokens:4};
        if (text.includes('idle-sample-missing')) delete usage.cachedReadTokens;
        if (!text.includes('idle-sample-final')) {
          print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'usage_update',
            _meta:{antigravity:{turnUsage:usage}}}}});
        }
        send('agent_message_chunk','Gem');
        reply({stopReason:'end_turn',usage:{...usage,cachedReadTokens:900,outputTokens:10}});
        continue;
      }
      if(text.includes('meter-fixture')) {
        const usage = {inputTokens:88,cachedReadTokens:30,cachedWriteTokens:0,outputTokens:4};
        print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'usage_update',used:50,size:100,
          _meta:{antigravity:{turnUsage:usage}}}}});
        send('agent_message_chunk','Gem');
        reply({stopReason:'end_turn',usage});
        continue;
      }
      send('agent_thought_chunk','PRIVATE');
      if(!text.includes('mock-empty-reply')) send('agent_message_chunk','Gem');
      if(text.endsWith('wait-next')) setTimeout(()=>reply({stopReason:'end_turn'}), 350);
      else if(!text.endsWith('hold')) reply({stopReason:'end_turn'});
    }
    if(method==='session/cancel')print({id:last,result:{stopReason:'cancelled'}});
  }else{
    if(type==='control_request'&&request.subtype==='initialize')print({type:'control_response',response:{request_id,response:{
      commands:[{name:'compact'}],pid:process.pid,session_state:'idle',account:{email:'PRIVATE',subscriptionType:'Pro'},models:[{value:'sonnet',displayName:'Sonnet',supportedEffortLevels:['high']}]}}});
    if(type==='control_request'&&request.subtype==='get_context_usage') {
      const window=args.includes('--settings')?JSON.parse(args[args.indexOf('--settings')+1]).autoCompactWindow:1000000;
      print({type:'control_response',response:{request_id,subtype:'success',response:{totalTokens:206000,
        rawMaxTokens:window,autoCompactThreshold:window-33000,isAutoCompactEnabled:true,private:'PRIVATE',
        categories:[{kind:'used',id:'messages',tokens:183000},{kind:'buffer',id:'autocompact_buffer',tokens:33000},{kind:'used',id:'PRIVATE',tokens:987}]}}});
    }
    if(type==='control_request'&&request.subtype==='get_usage') {
      if(work||classifier||!args.includes('--no-session-persistence')||args.includes('--session-id'))process.exit(1);
      const result=${usage} ? {subtype:'success',response:{session:'PRIVATE',rate_limits_available:true,
        rate_limits:{five_hour:{utilization:7},seven_day:{utilization:11}}}} : {subtype:'error',error:'PRIVATE'};
      print({type:'control_response',response:{request_id,...result}});
    }
    if(type==='control_response'&&response.request_id==='quick-'+last){
      const result=response.response.mcp_response.result.content[0].text;
      print({session_id:sid,type:'result',terminal_reason:'completed',user_message_uuid:last,result});
    }
    if(type==='user'){
      if(message.content==='/compact'){
        print({session_id:sid,type:'system',subtype:'compact_boundary'});
        if (trace === 'disconnect-after-boundary') { setImmediate(() => process.exit(0)); continue; }
        setTimeout(()=>print({session_id:sid,type:'result',subtype:'success',user_message_uuid:uuid,is_error:false}),450);
        continue;
      }
      const media = Array.isArray(message.content) ? message.content : undefined;
      if(media)message.content=media[0].text;
      recordInput(message.content,media);
      const send=v=>print({session_id:sid,...v});
      if(pending){
        if (priority!=='next'||pending.ids.includes(uuid)) process.exit(20);
        const {kind,ids}=pending;
        if(kind==='steer-lost') process.exit(21);
        const done=(uuids,result)=>send({type:'result',terminal_reason:'completed',
          user_message_uuid:uuids[0],user_message_uuids:uuids,queued_turn_count:0,result});
        if(kind==='steer-race') {
          done(ids, 'Earlier answer');
          done(ids, 'Earlier answer'); // a duplicate final cannot end the continuation
          ids.length=0;
        }
        // Neither queued nor an unrelated replay is a delivery receipt.
        send({type:'system',subtype:'command_lifecycle',command_id:uuid,lifecycle:'queued'});
        send({type:'user',isReplay:true,uuid:crypto.randomUUID()});
        if(kind==='steer-unconfirmed'){
          send({type:'user',isReplay:true,parent_tool_use_id:'nested',uuid});
          done(ids,'Earlier answer');
          continue;
        }
        if(kind!=='steer-result') send({type:'user',isReplay:true,uuid});
        ids.push(uuid);
        if(kind==='steer-many' && ids.length===2) continue;
        if(kind==='steer-worker'){
          if(!message.content.startsWith('The human updated this assignment'))process.exit(22);
          const {taskId,version,text}=JSON.parse(message.content.slice(message.content.indexOf('{')));
          send({type:'control_request',request_id:'steered',request:{subtype:'mcp_message',server_name:'botmeld',
            message:{method:'tools/call',id:2,params:{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'checked',markdown:text}}}}});
        }
        done(ids, 'Updated answer');
        pending=undefined;
        continue;
      }
      send({type:'user',isReplay:true,uuid});
      if(message.content.endsWith('verify-result')){
        send({type:'result',is_error:true,terminal_reason:'error',user_message_uuid:uuid,
          result:"API Error: Your account can't receive replies from Claude right now. Anthropic Verification Portal PRIVATE"});
        continue;
      }
      if(message.content.endsWith('verify-replay')){
        send({type:'assistant',isReplay:true,error:'verification_required'});
        send({type:'result',is_error:true,terminal_reason:'error',user_message_uuid:uuid,result:'unrelated PRIVATE failure'});
        continue;
      }
      if(message.content.endsWith('verify-block') || message.content.endsWith('verify-tool')){
        if(message.content.endsWith('verify-tool'))
          send({type:'assistant',message:{content:[{type:'tool_use',id:'read',name:'Read',input:{}}]}});
        send({type:'assistant',error:'verification_required',message:{content:[{type:'text',text:'PRIVATE'}]}});
        send({type:'result',is_error:true,terminal_reason:'error',user_message_uuid:uuid,result:'PRIVATE'});
        continue;
      }
      if(classifier){
        const {utterance}=JSON.parse(message.content);
        if(!utterance.includes('missing-init'))send({type:'system',subtype:'init',tools:[]});
        const result=utterance.includes('invalid')?'not-json':JSON.stringify({
          action:utterance.includes('不要')?'none':'search',subject:'睡眠分期'
        });
        send({type:'result',terminal_reason:'completed',user_message_uuid:uuid,result});
        continue;
      }
      if(work&&message.content.includes('mock-quick')){
        last=uuid;
        send({type:'control_request',request_id:'quick-'+last,request:{subtype:'mcp_message',server_name:'botmeld',
          message:{method:'tools/call',id:1,params:{name:'quick_search',arguments:{}}}}});
        continue;
      }
      const current=message.content.split('[Current input]\\n').at(-1);
      const kind=work&&current.startsWith('Execute the following')
        ? JSON.parse(current.slice(current.indexOf('{'))).brief : current;
      if(kind==='steer-delay') {
        setTimeout(()=>send({type:'result',terminal_reason:'completed',user_message_uuid:uuid,result:'First'}),350);
        continue;
      }
      if(['steer-worker','steer-race','steer-result','steer-many','steer-lost','steer-unconfirmed','steer-merged'].includes(kind)){
        pending={kind,ids:[uuid]};
        continue;
      }
      if(work&&current.startsWith('Execute the following')){
        const {taskId,version,brief}=JSON.parse(current.slice(current.indexOf('{')));
        if(brief==='explicit-claude' && (args[args.indexOf('--model')+1]!=='sonnet' || args[args.indexOf('--effort')+1]!=='high'))process.exit(1);
        send({type:'system',subtype:'init',model:brief==='wrong-family'?'claude-haiku-4':'claude-sonnet-4'});
        send({type:'control_request',request_id:'proof',request:{subtype:'mcp_message',server_name:'botmeld',
          message:{method:'tools/call',id:1,params:{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'checked',markdown:'Claude proof'}}}}});
      }
      send({type:'stream_event',event:{delta:{type:'text_delta',text:'Claude'}}});
      send({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:0.5}}}});
      const usage = message.content.includes('meter-fixture')
        ? {input_tokens:7,output_tokens:4,cache_read_input_tokens:80,cache_creation_input_tokens:3} : undefined;
      if(usage) {
        send({type:'assistant',message:{id:'one',usage:{
          input_tokens:3,output_tokens:2,cache_read_input_tokens:30,cache_creation_input_tokens:2}}});
        send({type:'assistant',message:{id:'two',usage:{
          cache_creation:{ephemeral_1h_input_tokens:1,ephemeral_5m_input_tokens:0},input_tokens:4,output_tokens:2,cache_read_input_tokens:50,cache_creation_input_tokens:1}}});
      }
      send({type:'result',terminal_reason:'completed',user_message_uuid:uuid,usage});
    }
  }
}
`,
    { mode: 0o700 },
  );
  return { root: join(home, 'engines'), claude: { bin, home }, antigravity: { bin, home } };
}
