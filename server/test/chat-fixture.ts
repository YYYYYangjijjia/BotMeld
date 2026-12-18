import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
export function engineFixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'bm-provider-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config/antigravity'), { recursive: true });
  writeFileSync(join(home, '.config/antigravity/credential-user-scope'), 'test');
  const bin = join(home, 'driver');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
const args=process.argv, acp=args.includes('acp');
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
  console.log(JSON.stringify({command:{name:'usage',data:{groups:[{name:'Gemini Models',buckets:[{window:'5h',remaining_fraction:0.4}]}]}}}));
  process.exit(0);
}
let sid = acp ? crypto.randomUUID() : args[args.indexOf(args.includes('--resume')?'--resume':'--session-id')+1];
let last;
const print=v=>console.log(JSON.stringify(v));
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id,type,request,request_id,message,uuid}=JSON.parse(line);
  const reply=result=>print({id,jsonrpc:'2.0',result});
  if(acp){
    if(method==='initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'}});
    if(method==='session/new'||method==='session/load'){
      if(params.sessionId)sid=params.sessionId;
      if(work){
        const m=params.mcpServers[0];
        relay=spawn(m.command,m.args,{env:Object.fromEntries(m.env.map(({name,value})=>[name,value]))});
        lines=createInterface({input:relay.stdout})[Symbol.asyncIterator]();
        await rpc(1,'initialize',{protocolVersion:'2025-03-26'});
        if(!(await rpc(2,'tools/list')).tools.length)process.exit(1);
      }else if(params.mcpServers.length)process.exit(1);
      reply({sessionId:sid,configOptions:[{id:'mode',currentValue:'default'}],models:{currentModelId:'gem',availableModels:[{modelId:'gem',name:'Gem'}]},
        _meta:{antigravity:{tier:{name:'Test plan',upgradeUri:'PRIVATE'}}}});
    }
    if(method==='session/prompt'){
      last=id;
      const send=(sessionUpdate,text)=>print({method:'session/update',params:{sessionId:sid,update:{sessionUpdate,content:{type:'text',text}}}});
      const text=params.prompt[0].text;
      if(work&&text.startsWith('Execute the following')){
        await rpc(3,'tools/call',{name:'work_current',arguments:{}});
        const {taskId,version}=JSON.parse(text.slice(text.indexOf('{')));
        await rpc(4,'tools/call',{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'checked',markdown:'AGY proof'}});
      }
      send('agent_thought_chunk','PRIVATE');
      send('agent_message_chunk','Gem');
      if(!params.prompt[0].text.endsWith('hold')) reply({stopReason:'end_turn'});
    }
    if(method==='session/cancel')print({id:last,result:{stopReason:'cancelled'}});
  }else{
    if(type==='control_request'&&request.subtype==='initialize')print({type:'control_response',response:{request_id,response:{
      pid:process.pid,session_state:'idle',account:{email:'PRIVATE',subscriptionType:'Pro'},models:[{value:'sonnet',displayName:'Sonnet'}]}}});
    if(type==='user'){
      const send=v=>print({session_id:sid,...v});
      send({type:'user',isReplay:true,uuid});
      if(work&&message.content.startsWith('Execute the following')){
        const {taskId,version}=JSON.parse(message.content.slice(message.content.indexOf('{')));
        send({type:'control_request',request_id:'proof',request:{subtype:'mcp_message',server_name:'botmeld',
          message:{method:'tools/call',id:1,params:{name:'work_submit',arguments:{key:'proof',taskId,version,summary:'checked',markdown:'Claude proof'}}}}});
      }
      send({type:'stream_event',event:{delta:{type:'text_delta',text:'Claude'}}});
      send({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:0.5}}}});
      send({type:'result',terminal_reason:'completed',user_message_uuid:uuid});
    }
  }
}
`,
    { mode: 0o700 },
  );
  return { root: join(home, 'engines'), claude: { bin, home }, antigravity: { bin, home } };
}
