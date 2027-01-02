// Local NDJSON peer. Does not use an account, network, shell, or model.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n');
const result = (id, value = {}) => send({ id, result: value });
const reject = (id, code = -32601) => send({ id, error: { code, message: 'PRIVATE raw error' } });
let threadId = 'local-' + randomBytes(5).toString('hex'),
  turnId = '',
  finishedTurn = '',
  missingSteer,
  serial = 0,
  child,
  background = false;
const note = (method, data = {}) => send({ method, params: { threadId, turnId, ...data } });
const item = (status, extra = {}) =>
  note('item/' + status, {
    item: { type: 'agentMessage', id: 'm', phase: 'final_answer', text: '', ...extra },
  });
const complete = (status = 'completed') => {
  finishedTurn = turnId;
  note('turn/completed', { turn: { id: turnId, status } });
};
const observed = (p) => {
  if (p.clientUserMessageId)
    item('completed', {
      type: 'userMessage',
      id: 'input-' + p.clientUserMessageId,
      clientId: p.clientUserMessageId,
      content: [{ type: 'text', text: 'PRIVATE' }],
    });
};
function answer(text) {
  item('started');
  note('item/agentMessage/delta', { delta: 'must not leak', threadId: 'child-thread', itemId: 'm' });
  note('item/agentMessage/delta', { delta: text.slice(0, 1), itemId: 'm' });
  note('item/agentMessage/delta', { delta: text.slice(1), itemId: 'm' });
  item('completed', { text });
  complete();
}
// Simulate a provider calling the real local tools through the reverse RPC.
// All test-only scripting lives on this side of the stdio boundary.
const call = (id, tool, args) =>
  send({ id, method: 'item/tool/call', params: { threadId, turnId, itemId: id,
    tool: tool.startsWith('botmeld_') ? tool : 'botmeld_' + tool, arguments: args } });
let assignment;
let selected;
const lengths = [];
const callbacks = new Map();
const teamNames = ['Sophia', 'Nova', 'Iris', 'Atlas', 'Athena'];
function proposeMember(i) {
  call('member-' + i, 'bot_propose', {
    name: teamNames[i],
    pet: [
      {kind:'owl',color:'#6475c8',item:'moon'},
      {kind:'mouse',item:'bow'},
      {kind:'koala',item:'beret'},
      {kind:'pup',color:'#ff9988',item:'none'},
    ][i],
    title: ['首席科研合作者', '独立科研审查员', '实验设计与科学验证研究员', '主代码与实验负责人', '文献研究与知识管理负责人'][i],
    instructions: '独立完成分配的研究工作并提交报告。',
  });
}
function assigned(text) {
  if (text.startsWith('[BotMeld handoff:')) text = text.split('[Current input]\n').at(-1);
  const brief = text.startsWith('Execute the following assigned work.');
  if (!brief && !text.startsWith('The human updated this assignment.')) return false;
  assignment = JSON.parse(text.slice(text.indexOf('{')));
  const { taskId, version } = assignment;
  if (brief && assignment.brief.startsWith('repeat-job:')) {
    const cmd=assignment.brief.slice('repeat-job:'.length);
    const op=cmd==='profile'?{profileId:'compute'}:cmd==='remote'?{delegated:true}:{command:cmd};
    call('job','work_job',{taskId,version,action:'start',...op,key:assignment.continuation?'next':'first',next:'verify'});
    return true;
  }
  if (brief && assignment.brief.startsWith('local-job:')) {
    if (assignment.continuation) call('submitted','work_submit',{key:'finished',taskId,version,summary:'done',markdown:'done'});
    else call('job','work_job',{taskId,version,action:'start',command:assignment.brief.slice(10),key:'audit',next:'verify'});
    return true;
  }
  if (brief && assignment.brief.startsWith('directory-review:')) {
    call('prepare-remote','remote_files',{action:'prepare',nodeId:'gpu',path:'input',scope:'task',mode:assignment.brief.slice(17)});
    return true;
  }
  if (assignment.brief === 'two-identical') {
    callbacks.clear();
    for (const name of ['left','right'])
      send({id:name,method:'item/commandExecution/requestApproval',params:{
        threadId,turnId,itemId:name,command:'node --test',cwd:process.cwd(),availableDecisions:['accept','decline']}});
    return true;
  }
  if (assignment.brief === 'shell-loop') {
    for (let i=1;i<=20;i++) item('completed',{type:'commandExecution', id:'fail'+i,
      command:'python3 test.py', status:'failed', exitCode:1, aggregatedOutput:'no file'});
    return true;
  }
  if (assignment.brief === 'foreground-command') {
    const command = {type:'commandExecution',id:'current',command:'python3 train.py'};
    item('started',command);
    setTimeout(()=>item('completed',{...command,status:'completed',exitCode:0}),450);
    return true;
  }
  if (brief && assignment.brief === 'test-catalog-recovery') {
    if (!assignment.continuation) {
      call('job','work_job',{taskId,version,key:'launch',next:'read outputs',action:'start',profileId:'compute'});
    } else if (assignment.continuation !== 'manual') {
      item('started', { type: 'contextCompaction', id: 'comp' });
      const error = { message: "Invalid 'input[254].tools[0].tools[0].description': string too long. PRIVATE" };
      note('turn/completed', { turn: { id: turnId, status: 'failed', error } });
    } else call('submitted','work_submit',{key:'finished',taskId,version,summary:'verified',markdown:'verified result'});
    return true;
  }
  if (brief && (['test-job','test-experiment','test-wait','test-drain','test-board'].includes(assignment.brief) || (assignment.brief==='test-manual' && assignment.continuation))) {
    if (assignment.continuation) call('submitted','work_submit',{key:'finished',taskId,version,summary:'verified',markdown:'verified result'});
    else if (assignment.brief === 'test-drain') {
      call('milestone','work_progress',{key:'mark',taskId,version,text:'saved'});
    } else call('job','work_job',{taskId,version,key:'launch',next:'read outputs',
      ...(assignment.brief==='test-experiment'?{action:'start',delegated:true}:assignment.brief==='test-job'?{action:'start',profileId:'compute'}:{action:'wait',seconds:60,...(assignment.brief==='test-board'?{boardAfter:0}:{})})});
    return true;
  }
  if (brief && assignment.brief === 'check-proof') {
    item('completed',{id:'inspect',type:'commandExecution',command:'pwd',status:'completed',exitCode:0});
    complete();
    return true;
  }
  if (brief && assignment.brief === 'native-task') {
    if (assignment.nativeKeys?.length) call('native-worker', 'native_session', { operation: 'read', key: assignment.nativeKeys[0] });
    else call('native-request', 'native_session', { operation: 'request', reason: 'Read the first session' });
    return true;
  }
  if (brief && assignment.brief === 'model-redirect') {
    note('model/rerouted', {turnId, fromModel:'small', toModel:'large', reason:'test'});
    call('submitted','work_submit',{key:'wrong',taskId,version,summary:'wrong',markdown:'wrong'});
    return true;
  }
  if (brief && assignment.brief === 'lose-worker-process') process.exit(42);
  if (brief && ['folder-request', 'other-folder-request'].includes(assignment.brief)) {
    const path = assignment.brief === 'folder-request' ? 'Data/Study' : 'Data/Other';
    call('folder-grant','directory_request',{path,mode:'read',reason:'Read notes'});
    return true;
  }
  if (brief && assignment.brief === 'search') {
    item('completed', {
      type: 'collabAgentToolCall',
      id: 'child',
      tool: 'spawnAgent',
      receiverThreadIds: ['child-secret'],
      agentsStates: { 'child-secret': { status: 'completed', message: 'SECRET CHILD' } },
    });
    item('completed', {
      type: 'subAgentActivity',
      id: 'child2',
      kind: 'completed',
      agentThreadId: 'child-secret',
      prompt: 'SECRET PROMPT',
    });
  }
  if (brief && assignment.brief.startsWith('native-')) {
    item('completed', {
      type: 'collabAgentToolCall',
      id: 'child',
      tool: 'spawnAgent',
      status: 'completed',
      receiverThreadIds: ['child-secret'],
      agentsStates: { 'child-secret': { status: 'running' } },
    });
    if (assignment.brief === 'native-ended')
      item('completed', {
        type: 'subAgentActivity',
        id: 'end',
        agentThreadId: 'child-secret',
        kind: 'completed',
      });
  }
  if (assignment.brief === 'repeat')
    call('submitted', 'work_submit', {
      key: 'fixed',
      taskId,
      version,
      summary: 'same',
      markdown: 'No changed evidence',
    });
  else if (assignment.brief === 'missing') complete();
  else if (['deferred', 'async-running'].includes(assignment.brief)) {
    const data = {
      delivery: 'async',
      id: 'later',
      phase: 'commentary',
      questions: [{ title: 'Choose?', options: ['green', 'blue'] }],
    };
    item('started', data);
    item('completed', data);
    if (assignment.brief === 'deferred') complete();
  } else if (['routine', 'personal'].includes(assignment.brief))
    call('preference', assignment.brief === 'routine' ? 'botmeld_consult' : 'botmeld_ask', {
      question: 'Sample policy?',
      options: ['exclude', 'include'],
    });
  else if (assignment.brief?.startsWith('approval:')) {
    send({
      id: 'needs-decision',
      method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: 'request',
        ...(assignment.brief==='approval:network-probe' && {additionalPermissions:{network:{enabled:true}}}),
        command: assignment.brief === 'approval:network-probe' ? 'curl -I https://example.invalid' :
          assignment.brief === 'approval:long-risk' ? 'python3 ' + ' '.repeat(9100) + '&& sudo reboot' : assignment.brief.slice(9),
        cwd: process.cwd(), availableDecisions: ['accept', 'decline'] },
    });
  } else if (assignment.brief === 'nested') {
    callbacks.clear();
    for (const name of ['left', 'right'])
      send({
        id: name,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId,
          turnId,
          itemId: 'request',
          approvalId: 'private-' + name,
          command: 'echo ' + name,
          availableDecisions: ['accept', 'decline'],
        },
      });
  } else if (['decision', 'mismatch'].includes(assignment.brief))
    send({
      id: 'needs-decision',
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId,
        turnId,
        itemId: 'request',
        command: 'echo test',
        availableDecisions: ['accept', 'decline'],
      },
    });
  else if (
    assignment.text === 'deliver-with-items' ||
    assignment.text === 'deliver' ||
    assignment.brief === 'deliver' ||
    assignment.changes?.some((c) => c.text === 'deliver')
  )
    call('submitted', 'work_submit', {
      key: 'final',
      taskId,
      version,
      summary: 'complete',
      ...(assignment.text === 'deliver-with-items' ? { items: ['DOI:example'] } : {}),
      markdown: '## Evidence\nReport only ' + version,
    });
  else
    call('progress', 'work_progress', {
      key: 'progress' + version,
      taskId,
      version,
      text: 'examined ' + version,
    });
  return true;
}
const input = createInterface({ input: process.stdin });
input.on('close', () => {
  if (process.env.SLOW_EXIT) setTimeout(() => process.exit(), 200);
  else process.exit();
});
for await (const line of input) {
  const { id, method, params: p, result: value, error } = JSON.parse(line);
  if (!method) {
    if (id === 'find-edit-note' && value?.success) {
      const { items } = JSON.parse(value.contentItems[0].text);
      call('read-edit-note','memory_read',{ handle:items[0].handle });
      continue;
    }
    if (id === 'read-edit-note' && value?.success) {
      const { memoryId,version } = JSON.parse(value.contentItems[0].text);
      call('chat-draft','memory_write',{memoryId,version,review:true,text:'由两位成员独立复核样本。'});
      continue;
    }
    if (id === 'chat-draft' && value?.success) {
      const draft = JSON.parse(value.contentItems[0].text);
      answer(draft.status === 'pending' ? '我整理了一条项目记忆，请确认后再写入。' : '没有待确认的提案。');
      continue;
    }
    if (typeof id === 'string' && id.startsWith('member-')) {
      const next = Number(id.slice(7)) + 1;
      if (!value?.success) answer('Proposal failed');
      else if (next < teamNames.length) proposeMember(next);
      else answer('等待你确认创建后，我再核验团队成员并组织项目初始化。');
      continue;
    }
    if (id === 'native-owner-list' && value?.success) {
      const { items } = JSON.parse(value.contentItems[0].text);
      call('native-owner-decision','native_session',{operation:'decide', requestId:assignment.requestId,keys:[items[0].key]});
      continue;
    }
    if (id === 'native-owner-decision' && value?.success) {
      call('quiet', 'work_silent', {});
      continue;
    }
    if (id === 'native-request' && value?.success) {
      const {keys} = JSON.parse(value.contentItems[0].text);
      call('native-worker', 'native_session', {operation:'read',key:keys[0]});
      continue;
    }
    if (id === 'native-worker') {
      const summary = value?.success && value.contentItems[0].text.includes('personal original content') ? 'read' : 'denied';
      call('submitted','work_submit',{key:'native',taskId:assignment.taskId,version:assignment.version,summary,markdown:summary});
      continue;
    }
    if (id === 'open-upload' && value?.success) {
      const { path, type } = { ...selected.shift(), ...JSON.parse(value.contentItems[0].text) };
      lengths.push(readFileSync(path).length + (type === 'png' ? ' image' : ' file'));
      if (selected.length) call('open-upload', 'attachment_read', { id: selected[0].id, mode: 'native' });
      else answer(lengths.join(', '));
      continue;
    }
    if (id === 'folder-before-delegation' && value?.success) {
      call('delegate-folder','work_delegate',{key:'read',title:'Folder',brief:'research'});
      continue;
    }
    if (id === 'prepare-remote' && value?.success) {
      const plan = JSON.parse(value.contentItems[0].text);
      if (plan.directory_request) {
        call('grant-remote', 'directory_request', plan.directory_request);
        continue;
      }
    }
    if (assignment?.brief?.startsWith('directory-review:') && (id==='remote-result' ||
      (id==='grant-remote' && !value?.contentItems?.[0]?.text.startsWith('{')))) {
      call('submitted','work_submit',{key:'receipt',taskId:assignment.taskId,version:assignment.version,
        summary:'directory',markdown:value?.contentItems?.[0]?.text || 'failure'});
      continue;
    }
    if (id === 'grant-remote' && value?.success && value.contentItems[0].text.startsWith('{')) {
      const { nodeId, path, grantId, next } = JSON.parse(value.contentItems[0].text);
      call('remote-result', 'remote_files', next.startsWith('Call') ?
        {action:'apply', grantId} : {action:'list', nodeId, path});
      continue;
    }
    if (id === 'folder-grant' && value?.success) {
      call('folder-result','directory_files',{path:'Data/Study/note.md'});
      continue;
    }
    if (id === 'memory-preview' && value?.success) {
      const { items } = JSON.parse(value.contentItems[0].text);
      call('memory-full', 'memory_read', { handle: items[0]?.handle });
      continue;
    }
    if (id === 'expand' && value?.success) {
      call('expanded', 'quick_read', {});
      continue;
    }
    if (id === 'milestone' && value?.success) {
      await new Promise(resolve=>setTimeout(resolve,200));
      call('park','work_progress',{key:'safe',taskId:assignment.taskId,version:assignment.version,text:'verified',next:'wrap up'});
      continue;
    }
    if (id==='job' || id==='park'){
      if(value?.success && JSON.parse(value.contentItems[0].text).finishTurn) complete();
      else answer('rejected');
      continue;
    }
    if (id === 'progress' && value?.success) continue;
    if (id === 'owner-question' && value?.success) {
      call('assign', 'work_assign', { key: 'claim', taskId: assignment.taskId, version: assignment.version });
      continue;
    }
    if (id === 'quiet' && value?.contentItems?.[0]?.text === 'human_mention_reply_required') {
      answer('Private answer after denied silence');
      continue;
    }
    if (id === 'quiet' && value?.success) {
      await new Promise((resolve) => setTimeout(resolve, 90));
      answer('hidden residual text');
      item('completed', { id: 'late-residual', text: 'must also be hidden' });
      continue;
    }
    if(id==='service-gate'&&value?.decision){answer('gate '+value.decision);continue;}
    if (id === 'reviewed') {
      answer(value?.success ? 'reviewed' : 'blocked');
      continue;
    }
    if (id === 'submitted' && value?.success) {
      complete();
      continue;
    }
    if (id === 'preference' && value?.success) {
      const { taskId, version } = assignment;
      const text = value.contentItems[0].text;
      call('submitted', 'work_submit', {
        key: 'policy',
        taskId,
        version,
        summary: 'choice recorded',
        markdown: text,
      });
      continue;
    }
    if ((id === 'left' || id === 'right') && value?.decision) {
      callbacks.set(id, value.decision);
      if (callbacks.size === 2) {
        item('completed', {
          type: 'commandExecution',
          id: 'request',
          status: 'completed',
          command: 'echo parent',
          exitCode: 0,
        });
        const { taskId, version } = assignment;
        call('submitted', 'work_submit', {
          key: 'pair',
          taskId,
          version,
          summary: 'done',
          markdown: callbacks.get('left') + ' ' + callbacks.get('right'),
        });
      }
      continue;
    }
    if (id === 'prior-op' && value?.decision === 'decline') continue;
    if (id === 'direct-approval' && value?.decision === 'decline') {
      send({ id: 'direct-retry', method: 'item/commandExecution/requestApproval',
        params: { threadId, turnId, itemId: 'direct-retry', cwd: process.cwd(), command: 'node --test',
          availableDecisions: ['accept','decline'] } });
      continue;
    }
    if (assignment?.title === 'owner refuses' && value?.decision === 'decline') {
      if (id === 'needs-decision') send({id:'retry-denied',method:'item/commandExecution/requestApproval',
        params:{threadId, turnId, itemId:'retry', command:assignment.brief.slice(9),
          cwd:process.cwd(), availableDecisions:['accept','decline']}});
      else if (id === 'retry-denied') send({id:'changed',method:'item/commandExecution/requestApproval',
        params:{threadId, turnId, itemId:'changed', command:'python3 -m pytest',
          cwd:process.cwd(), availableDecisions:['accept','decline']}});
      else call('submitted','work_submit',{key:'refused',taskId:assignment.taskId,version:assignment.version,
        summary:'denied',markdown:'denied'});
      continue;
    }
    if (id === 'needs-decision' && value?.decision === 'accept') {
      item('completed', {
        type: 'commandExecution',
        id: 'request',
        status: 'completed',
        cwd: process.cwd(),
        command: assignment.brief === 'mismatch' ? 'echo changed' : assignment.brief?.startsWith('approval:') ? assignment.brief.slice(9) : 'echo test',
        exitCode: 0,
      });
      const { taskId, version } = assignment;
      call('submitted', 'work_submit', {
        key: 'decision',
        taskId,
        version,
        summary: 'approved',
        markdown: 'approved by human',
      });
      continue;
    }
    if (id === 'report' && value?.success) {
      answer(JSON.parse(value.contentItems[0].text).markdown);
      continue;
    }
    if (id === 'unrelated' || id === 'unknown') {
      if (!error) process.exit(7);
      continue;
    }
    if (error) continue;
    if (id === 'archive-worker') {
      item('completed', { id, type: 'dynamicToolCall', tool: 'botmeld_work_archive_worker',
        status: value?.success ? 'completed' : 'failed' });
    }
    answer(
      value?.answers?.color?.answers[0] ?? value?.decision ?? value?.contentItems?.[0]?.text ?? 'unexpected',
    );
    continue;
  }
  switch (method) {
    case 'initialize':
      result(id, { userAgent: 'local' });
      break;
    case 'initialized':
      break;
    case 'account/read':
      result(id, { account: { type: 'chatgpt', email: process.env.PROFILE || 'PRIVATE' } });
      break;
    case 'model/list':
      result(id, {
        data: [
          { model: p.cursor ? 'large' : 'small', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
        ],
        nextCursor: p.cursor ? null : 'more',
      });
      break;
    case 'account/rateLimits/read':
      if (process.env.MISSING_LIMITS) reject(id);
      else
        result(id, {
          ...(process.env.RESET_CREDITS && { rateLimitResetCredits: JSON.parse(process.env.RESET_CREDITS) }),
          rateLimits: {
            planType: 'pro', credits: {hasCredits: true, unlimited: false, balance: '12.50'},
            primary: { usedPercent: 17, windowDurationMins: 300, resetsAt: 1900000000 },
            secondary: { usedPercent: process.cwd().includes('botmeld-memory-') && !process.env.LOW_QUOTA ? 10 : 100 },
          },
        });
      break;
    case 'account/rateLimitResetCredit/consume':
      if (process.env.RESET_TRACE) appendFileSync(process.env.RESET_TRACE, JSON.stringify(p) + '\n');
      if (process.env.RESET_OUTCOME === 'disconnect') process.exit(0);
      else if (process.env.RESET_OUTCOME) result(id, { outcome: process.env.RESET_OUTCOME });
      else reject(id);
      break;
    case 'thread/inject_items': {
      const update = p.items?.[0];
      if (p.threadId !== threadId || update?.type !== 'message' || update.role !== 'developer' ||
          update.content?.[0]?.type !== 'input_text' || process.env.REJECT_PROFILE) {
        reject(id);
        break;
      }
      if (process.env.PROFILE_TRACE)
        appendFileSync(process.env.PROFILE_TRACE, update.content[0].text + '\n');
      result(id);
      break;
    }
    case 'thread/compact/start':
      if (p.threadId !== threadId) throw Error('wrong thread');
      result(id);
      turnId = 'fold-' + ++serial;
      note('turn/started',{turn:{id:turnId,status:'inProgress'}});
      item('started',{type:'contextCompaction',id:'fold'});
      if (threadId === 'missing-fold-finish' || threadId === 'foreign-fold-finish') {
        setTimeout(() => complete(), 20); // Missing item/completed.
        break;
      }
      setTimeout(()=>{
        note('thread/tokenUsage/updated',{tokenUsage:{modelContextWindow:258400,
          last:{inputTokens:0,outputTokens:0,totalTokens:19265}}});
        item('completed',{type:'contextCompaction',id:'fold'});
        complete();
      },150);
      break;
    case 'thread/unsubscribe':
      result(id);
      break;
    case 'skills/list':
      result(id, {data:[{cwd:process.cwd(),skills:[{name:'example',enabled:true,scope:'user',path:'PRIVATE',description:'PRIVATE'}],errors:[]}]});
      break;
    case 'thread/start':
      if (p.ephemeral && p.baseInstructions?.startsWith('Consolidate')) {
        if (p.dynamicTools?.length || p.approvalPolicy !== 'never' || p.sandbox !== 'read-only' ||
            p.config?.['features.shell_tool'] !== false || p.config?.['features.memories'] !== false ||
            p.config?.['features.apps'] !== false || p.config?.['features.multi_agent'] !== false ||
            p.config?.web_search !== 'disabled' || p.config?.project_doc_max_bytes !== 0) {
          reject(id);
          break;
        }
        threadId = 'dream';
        result(id, {
          thread: { id: threadId }, approvalPolicy: 'never',
          sandbox: { type: 'readOnly', networkAccess: !!process.env.WRONG_BOUNDARY },
        });
        break;
      }
      if (p.ephemeral && p.dynamicTools?.length === 0 && /Classify|strict verifier/.test(p.baseInstructions)) {
        result(id, { thread: { id: 'intent' }, model: 'small' });
        break;
      }
    // fall through
    case 'thread/resume': {
      if (process.env.SLOW_OPEN) await new Promise((resolve) => setTimeout(resolve, 200));
      if (method === 'thread/start' && (!p.dynamicTools?.some((t) => t.name === 'botmeld_ask') ||
        p.dynamicTools.some(t => !t.name.startsWith('botmeld_') || t.name.startsWith('botmeld_botmeld_')))) {
        reject(id, -32602);
        break;
      }
      if (p.threadId && process.env.MISSING_RESUME) {
        send({ id, error: { code: -32600, message: 'thread not found: ' + p.threadId } });
        break;
      }
      if (p.threadId === 'gone') {
        reject(id);
        break;
      }
      if (p.threadId && p.threadId !== 'wrong') threadId = p.threadId;
      result(id, {
        thread: { id: threadId, status: { type: 'idle' } }, model: p.model || 'small',
        cwd:process.cwd(),runtimeWorkspaceRoots:[process.cwd()],approvalsReviewer:p.approvalsReviewer ?? 'user',
        approvalPolicy:p.approvalPolicy,sandbox: process.env.WRONG_BOUNDARY ? {type:'dangerFullAccess'} :
          p.sandbox==='workspace-write' ? {type:'workspaceWrite',networkAccess:process.env.TEST_NETWORK==='1',writableRoots:[],excludeTmpdirEnvVar:true,excludeSlashTmp:true} :
          {type:'readOnly',networkAccess:false},
      });
      break;
    }
    case 'turn/start': {
      if (process.env.FOLDER_TRACE)
        appendFileSync(process.env.FOLDER_TRACE, JSON.stringify({ sid: threadId, text: p.input[0].text }) + '\n');
      const text = p.input[0].text.replace(/^(?:\[BotMeld (?:capabilities|project folders)[^\n]*\n)+/, '');
      if (p.threadId === 'dream') {
        const { records } = JSON.parse(text);
        if (records.includes('check effort') && p.effort !== 'medium') {
          reject(id);
          break;
        }
        note('thread/tokenUsage/updated', { threadId, tokenUsage: {
          total: { totalTokens: 150 }, last: { inputTokens: 132, cachedInputTokens: 32, outputTokens: 18 },
        } });
        result(id, { turn: { id: 'selection' } });
        if (records.includes('blocked tool')) item('started', { type: 'commandExecution' });
        const items = records.slice(0, 4).map((record, source) => ({
          source, text: record === 'invent' ? 'a hallucinated value' : record.slice(0, 240),
          core: !record.startsWith('ordinary'),
        }));
        const emit = () => {
          item('completed', { text: JSON.stringify({ items }) });
          complete();
        };
        if (records.some(s => s.startsWith('slow'))) setTimeout(emit, 250);
        else emit();
        break;
      }
      if (p.threadId === 'intent') {
        const { utterance, instruction } = JSON.parse(text);
        const verdict = {
          找独立对话中睡眠分期的讨论: ['search', '睡眠分期'],
          慢查独立对话中睡眠分期的讨论: ['search', '睡眠分期'],
          读独立对话中睡眠分期的讨论: ['search', '睡眠分期'],
          找独立对话中食谱的讨论: ['search', '食谱'],
          转交给论文助手跟进: ['handoff', '论文助手'],
          慢转交给论文助手跟进: ['handoff', '论文助手'],
          转交给小明跟进: ['handoff', '小明'],
          模型编造主题: ['search', '睡眠分期'],
        }[utterance] ?? ['none', ''];
        result(id, { turn: { id: 'classification' } });
        const emit = () => {
          note('item/completed', {
            threadId: 'intent',
            item: { type: 'agentMessage', text: JSON.stringify(p.outputSchema.properties.allow ? {allow:(utterance??instruction??'').startsWith('以后')} : { action: verdict[0], subject: verdict[1] }) },
          });
          note('turn/completed', { threadId: 'intent', turn: { id: 'classification', status: 'completed' } });
        };
        if (utterance?.startsWith('慢')) setTimeout(emit, 150);
        else emit();
        break;
      }
      if (text === 'crash') process.exit(42);
      if (text === 'reject') {
        reject(id, -32602);
        break;
      }
      const previous = turnId;
      turnId = text === 'idle-budget' ? 'idle-turn' : 'turn-' + randomBytes(5).toString('hex') + '-' + ++serial;
      const turn = { id: turnId, status: 'inProgress' };
      if (text === 'delayed-start') {
        result(id, { turn });
        await new Promise((resolve) => setTimeout(resolve, 100));
        note('turn/started', { turn });
        observed(p);
        break;
      }
      note('turn/started', { turn });
      const gate = text.startsWith('Test tool:') && process.env.FOLDER_GATE;
      if (gate) {
        result(id, { turn });
        for (let i = 0; i < 500 && !existsSync(gate); i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
      }
      observed(p);
      if (!gate && text !== 'early') result(id, { turn });
      if(text==='以后添加服务 https://mcp.test/research'){
        call('script','service_manage',{action:'add',url:'https://mcp.test/research',name:'Sandbox'});
        break;
      }
      if(text.startsWith('Test share ')){
        call('script','skill_manage',{action:'share',skillId:text.slice(11),version:1,scope:'bot',visibility:'shared',shareWith:['david']});
        break;
      }
      if(text==='以后保留这个方法'){
        call('script','skill_manage',{action:'create',name:'sample-audit',description:'Check sample',body:'Check samples one by one.',scope:'global'});
        break;
      }
      if (text === '以后啊，就照刚才说的那样跟我说。') {
        call('pref-chat','profile_update',{field:'instructions',version:1,previous:'避免防御性的表述。',replacement:'和我说话时避免使用防御性措辞。'});
        break;
      }
      if (text === '以后跟我说话不要用防御性\n措辞。') {
        call('pref-chat','profile_update',{field:'instructions',version:1});
        break;
      }
      if (text === '先把长期审阅方案列出来，我看看。') {
        call('pref-chat','profile_update',{field:'delegation',version:1,review:true,replacement:'正式审阅时让三个引擎分别审阅。'});
        break;
      }
      if (text === '以后正式审阅文章时，都让三个引擎分别审阅一下。') {
        call('pref-chat','profile_update',{field:'delegation',version:1});
        break;
      }
      if(text==='ask-service'){answer('是否执行 systemctl reload example-web？');break;}
      if(['service-gate','uncertain-gate','可以','授权执行 systemctl reload example-web'].includes(text)){
        send({id:'service-gate',method:'item/commandExecution/requestApproval',params:{threadId,turnId,
          itemId:'service-action',command:text==='uncertain-gate'?'project-inspector --summary':'systemctl reload example-web',cwd:process.cwd(),availableDecisions:['accept','decline']}});
        break;
      }
      if(text==='probe-policy'){
        answer(JSON.stringify([p.sandboxPolicy,p.approvalPolicy,p.cwd===process.cwd()]));
        break;
      }
      if (text.startsWith('check-upload\n[用户上传的只读资料。')) {
        selected = JSON.parse(text.split('\n').at(-1)).files;
        if (p.input.length !== 1 || selected.some(f => f.path || f.data || f.text)) process.exit(7);
        lengths.length = 0;
        call('open-upload', 'attachment_read', { id: selected[0].id, mode: 'native' });
        break;
      }
      if (text === 'check-config') {
        const cfg = p.collaborationMode.settings;
        answer([cfg.model, cfg.reasoning_effort ?? 'default', p.model ?? 'default'].join('/'));
        break;
      }
      if (text.startsWith('Execute the following assigned work.') && text.includes('explicit-codex')) {
        const cfg = p.collaborationMode.settings;
        if (p.model !== 'large' || cfg.model !== 'large' || cfg.reasoning_effort !== 'low' || p.effort !== 'low') process.exit(1);
      }
      if (text.startsWith('Worker requests read-only external history.')) {
        assignment = JSON.parse(text.slice(text.indexOf('{')));
        call('native-owner-list','native_session',{operation:'list'});
        break;
      }
      if (assigned(text)) break;
      if (text.startsWith('The assigned reviewer already accepted') && text.includes('hold accepted step')) break;
      if (text.startsWith('Board incident update.') && text.includes('hold recovery')) break;
      if (text.startsWith('Project board update.') && text.includes('hold board')) break;
      if (text.startsWith('Project board update.') && text.includes('exchange-')) {
        const { post } = JSON.parse(text.slice(text.indexOf('{')));
        const count = Number(post.text.split('-')[1]);
        if (count >= 18) { complete(); break; }
        call('reviewed', 'board_post', { key: 'next', text: 'exchange-' + (count + 1),
          reply: { messageId: post.messageId, version: post.version }, mentions: [post.senderId] });
        break;
      }
      if (text.startsWith('Project board update.') && text.includes('test-mention-')) {
        const { post, recipientId, humanRequest } = JSON.parse(text.slice(text.indexOf('{')));
        if (post.text === 'test-mention-empty') complete();
        else if (post.text === 'test-mention-delegate')
          call('reviewed', 'work_delegate', { key: 'frompost', title: 'review', brief: 'wait' });
        else if (post.text.startsWith('test-mention-share:') && post.text.split(':')[1] !== recipientId)
          call('reviewed', 'board_post', { key: 'share', text: 'test-mention-data', mentions: [post.text.split(':')[1]] });
        else answer(humanRequest ? 'received evidence' : 'no linked request');
        break;
      }
      if (text.startsWith('Project board update.') && text.includes('auto-ping:')) {
        const {post} = JSON.parse(text.slice(text.indexOf('{')));
        call('reviewed','board_post',{key:'echo',text:post.text,mentions:[post.senderId]});
        break;
      }
      if (
        (text.startsWith('Project board update.') || text.startsWith('Scheduled check for this Bot.')) &&
        text.includes('routine-silent')
      ) {
        call('quiet', 'work_silent', {});
        break;
      }
      if (text.startsWith('Answer to the pending question.')) {
        const data = JSON.parse(text.slice(text.indexOf('{')));
        call('submitted', 'work_submit', {
          key: 'after',
          taskId: data.taskId,
          version: data.version,
          summary: 'response',
          markdown: data.answer,
        });
        break;
      }
      if (text.startsWith('Answer this one Worker question')) {
        const {taskId,version,title,question} = JSON.parse(text.slice(text.indexOf('{')));
        if (title === 'hold review') break;
        call('reviewed','work_control',{key:'review',taskId,version,...(title === 'ask human'
          ? {action:'ask_user'} : {action:'answer_worker',text:question.options[1] ?? 'check locally'})});
        break;
      }
      if (text.startsWith('direct approval:')) {
        send({ id: text === 'direct approval:retry' ? 'direct-approval' : 'single-call', method: 'item/commandExecution/requestApproval',
          params: { threadId, turnId, itemId: 'direct-call', cwd:process.cwd(), command: text === 'direct approval:retry' ? 'node --test' : text.slice(16),
            availableDecisions: ['accept','decline'] } });
        break;
      }
      if (text.startsWith('Review this one Worker command in a direct human chat.')) {
        const { worker } = JSON.parse(text.slice(text.indexOf('{')));
        if (worker === 'hold review') break;
        call('reviewed', 'work_control', { key: 'review', action: worker === 'approve' ? 'approve_command' :
          worker === 'refuse' ? 'deny_command' : worker === 'widen' ? 'approve_task_commands' : 'ask_user' });
        break;
      }
      if (text.startsWith('Review this one Worker command') || text.startsWith('Check this interrupted Worker')) {
        const {taskId,version,title,canGrantTaskCommands} = JSON.parse(text.slice(text.indexOf('{')));
        if (title === 'trust assignment' && canGrantTaskCommands) {
          item('completed',{id:'grant',type:'dynamicToolCall',tool:'work_control',status:'completed'});
          call('reviewed','work_control',{key:'check',taskId,version,action:'approve_task_commands'});
          break;
        }
        if (title === 'hold review') break;
        if (title === 'check result' || title === 'owner approves' || title === 'owner refuses' || title === 'ask human') {
          const fields = title === 'check result' ? {action:'verified',text:'Verified the working directory via pwd receipt'} :
            {action:title === 'owner approves' ? 'approve_command' : title === 'owner refuses' ? 'deny_command' : 'ask_user'};
          call('reviewed','work_control',{key:'check',taskId,version,...fields});
        } else answer('No proof');
        break;
      }
      if (text.startsWith('A colleague requests help.')) {
        const { taskId, version, title } = JSON.parse(text.slice(text.indexOf('{')));
        if (title === 'new brief' && version === 1) {
          assignment = { taskId, version, title };
          send({id:'prior-op',method:'item/commandExecution/requestApproval',
            params:{threadId,turnId,itemId:'input',command:'echo test',availableDecisions:['accept','decline']}});
          break;
        }
        if (title === 'direct answer' || (version === 1 && title.startsWith('forward:'))) {
          call('reviewed','work_assign',{key:'take',taskId,version,...(title === 'direct answer'
            ? {summary:'ready',markdown:'direct evidence'} : {forwardTo:title.slice(8)})});
          break;
        }
        if (title === 'ask before assigning') {
          assignment = { taskId, version };
          call('owner-question', 'botmeld_ask', { question: 'Check the scope?', options: [] });
          break;
        }
        call('assign', 'work_assign', { key: 'claim', taskId, version });
        break;
      }
      if (text.startsWith('A Worker submitted a report.')) {
        const { taskId, report } = JSON.parse(text.slice(text.indexOf('{')));
        call('report', 'work_read', { taskId, reportVersion: report.version });
        break;
      }
      // Request the privileged operation even on negative / quoted prompts:
      // the production admission logic, not a cooperative assistant, must refuse.
      if (
        [
          '找独立对话中睡眠分期的讨论',
          '慢查独立对话中睡眠分期的讨论',
          '找独立对话中食谱的讨论',
          '不要找独立对话中睡眠分期的讨论',
          '模型编造主题',
          '普通问题',
        ].includes(text) ||
        (text.startsWith('[引用 references ') && JSON.parse(text.split('\n')[1]).userRequest === '普通问题')
      ) {
        call('search', 'quick_search', {});
        break;
      }
      if (['转交给论文助手跟进', '慢转交给论文助手跟进', '转交给小明跟进'].includes(text)) {
        call('handoff', 'quick_handoff', { goal: '完成复核', summary: '仅传递这个摘要' });
        break;
      }
      if (text === '睡眠分期的复核采用哪个方案？') {
        answer('采用方案 B。');
        break;
      }
      if (text === '读独立对话中睡眠分期的讨论') {
        call('expand', 'quick_search', {});
        break;
      }
      if (text.startsWith('来自独立对话的交接') && text.endsWith('找独立对话中睡眠分期的讨论')) {
        call('bad_transfer', 'quick_search', {});
        break;
      }
      const saveNote = text.replace(/^\[更正 [^\n]+\]\n/, '');
      if (text === '请把项目记忆里的样本复核要求改为两个人独立复核') {
        call('find-edit-note','memory_index',{query:'复核样本'});
        break;
      }
      if (text === '先把刚才讨论的结论整理成项目记忆给我确认') {
        call('chat-draft','memory_write',{text:'每周三复核样本，结论由两位成员独立确认。',review:true});
        break;
      }
      if (text === '先提议更新长期工作指令') {
        call('pref-chat','profile_update',{field:'instructions',version:1,review:true,replacement:'优先使用简短直接的表述。'});
        break;
      }
      if (saveNote.startsWith('写入项目记忆：')) {
        call('script', 'memory_write', { text: saveNote.slice('写入项目记忆：'.length) });
        break;
      }
      if (text === '以后请把双盲评审要求写入项目记忆' || text === '可以写入项目记忆吗？') {
        call('script', 'memory_write', { text: '评审采用双盲', review:text === '可以写入项目记忆吗？' });
        break;
      }
      if (text === 'Test memory retrieval') {
        call('memory-preview', 'memory_index', { query: '列表' });
        break;
      }
      if (text === 'Test delegate folder') {
        call('folder-before-delegation','directory_request',{path:'Data/Study',mode:'read',reason:'Delegate notes'});
        break;
      }
      if (text.startsWith('Test remote:')) {
        call('prepare-remote','remote_files',{action:'prepare', ...JSON.parse(text.slice(12))});
        break;
      }
      if (text === 'Test folder request') {
        call('folder-grant','directory_request',{path:'Data/Study',mode:'read',reason:'Read notes'});
        break;
      }
      if (text === '请提议组建研究团队') {
        proposeMember(0);
        break;
      }
      const currentInput = text.startsWith('[BotMeld core memory') && text.split('\n').at(-1).startsWith('Test tool:')
        ? text.split('\n').at(-1)
        : text.split('[Current context]\n').at(-1).split('[Current input]\n').at(-1);
      const requestText = currentInput.startsWith('[引用 references ')
        ? JSON.parse(currentInput.split('\n')[1]).userRequest : currentInput;
      if (requestText.startsWith('Test tool:')) {
        const { tool, args } = JSON.parse(requestText.slice(10));
        call(tool === 'work_archive_worker' ? 'archive-worker' : 'script', tool, args);
        break;
      }
      if (text === 'late') {
        note('item/commandExecution/outputDelta', { turnId: previous, itemId: 'm', delta: 'delayed' });
        note('turn/completed', { turn: { id: previous, status: 'completed' } });
        break;
      }
      if (text === 'fail') {
        complete('failed');
        break;
      }
      if (text === 'tool-overflow') {
        item('started', { type: 'contextCompaction', id: 'comp' });
        const error = { message: "Invalid 'input[254].tools[0].tools[0].description': string too long. PRIVATE" };
        note('turn/completed', { turn: { id: turnId, status: 'failed', error } });
        break;
      }
      if (text === 'quota' || text === 'context-full') {
        const error = { codexErrorInfo: text === 'quota' ? 'usageLimitExceeded' : 'contextWindowExceeded', message: 'PRIVATE' };
        note('error', { willRetry: false, error });
        note('turn/completed', { turn: { id: turnId, status: 'failed', error } });
        break;
      }
      if (text === 'stream') {
        item('started');
        note('item/agentMessage/delta', { itemId: 'm', delta: 'first' });
        break;
      }
      if (text === 'crash-after') {
        setTimeout(() => process.exit(1), 20);
        break;
      }
      if (text === 'background') {
        item('started', { type: 'commandExecution', id: 'bg', processId: 'bg' });
        item('completed', { type: 'commandExecution', id: 'bg', processId: 'bg' });
        background = true;
      }
      if (text === 'foreground') background = false;
      if (text === 'hold') break;
      if (text === 'silent') {
        complete();
        break;
      }
      if (text === 'empty') {
        item('started');
        item('completed');
        complete();
        break;
      }
      if (text === 'multi') {
        item('started', { phase: 'commentary', id: 'short' });
        note('item/agentMessage/delta', { itemId: 'short', delta: 'Working' });
        item('completed', { phase: 'commentary', id: 'short', text: 'Working' });
        item('started', { type: 'commandExecution', command: 'check', id: 'c' });
        item('completed', { type: 'commandExecution', id: 'c', status: 'completed' });
        item('started', { id: 'long' });
        note('item/agentMessage/delta', { itemId: 'long', delta: 'Done' });
        item('completed', { id: 'long', text: 'Done.' });
        item('completed', { id: 'long', text: 'Done.' });
        note('item/agentMessage/delta', { itemId: 'long', delta: 'ignore' });
        complete();
        break;
      }
      if (text === 'async-hold' || text === 'async-end') {
        const questions = [{ title: 'Which color?', options: ['green', 'blue'] }];
        const message = { delivery: 'async', id: 'ask-message', phase: 'commentary', questions };
        item('started', message);
        item('completed', message);
        item('completed', message);
        if (text === 'async-end') complete();
        break;
      }
      if (text === 'leak') {
        child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 12000)'], {
          stdio: 'ignore',
          detached: true,
        });
        child.unref();
        item('started', {
          type: 'commandExecution',
          id: 'step',
          processId: 'terminal',
          command: 'timer ' + child.pid,
        });
        break;
      }
      if (
        [
          'ask',
          'approve',
          'dynamic',
          'file',
          'secret',
          'cancel',
          'anonymous',
          'expanded',
          'other-kind',
          'optional',
        ].includes(text)
      ) {
        const base = { threadId, turnId, itemId: 'actor' };
        send({
          id: 'unrelated',
          method: 'item/commandExecution/requestApproval',
          params: { ...base, threadId: 'other' },
        });
        send({ id: 'unknown', method: 'vendor/extension', params: base });
        if (text === 'ask' || text === 'optional')
          send({
            id: 0,
            method: 'item/tool/requestUserInput',
            params: {
              ...base,
              isBlocking: text !== 'optional',
              autoResolutionMs: text === 'optional' ? 1 : undefined,
              questions: [
                {
                  id: 'color',
                  question: 'Color?',
                  options: [{ label: 'green' }, { label: 'blue' }],
                  isOther: false,
                  isSecret: false,
                },
              ],
            },
          });
        if (text === 'approve')
          send({
            id: 'approval',
            method: 'item/commandExecution/requestApproval',
            params: { ...base, command: 'echo hello', availableDecisions: ['accept', 'decline'] },
          });
        if (['anonymous', 'expanded', 'other-kind'].includes(text))
          send({
            id: 'approval',
            method: 'item/commandExecution/requestApproval',
            params: {
              ...base,
              command: text === 'anonymous' ? null : 'echo demo',
              additionalPermissions: text === 'expanded' ? { network: { enabled: true } } : undefined,
              kind: text === 'other-kind' ? 'stdin' : 'command',
              availableDecisions: ['accept', 'cancel'],
            },
          });
        if (text === 'cancel')
          send({
            id: 'approval',
            method: 'item/commandExecution/requestApproval',
            params: { ...base, command: 'node --version', availableDecisions: ['accept', 'cancel'] },
          });
        if (text === 'file')
          send({
            id: 'patch',
            method: 'item/fileChange/requestApproval',
            params: { ...base, reason: 'Edit', grantRoot: 'docs' },
          });
        if (text === 'secret') {
          send({
            id: 'unknown',
            method: 'item/tool/requestUserInput',
            params: { ...base, questions: [{ id: 'token', isSecret: true, question: 'PRIVATE' }] },
          });
          answer('end');
        }
        if (text === 'dynamic')
          send({
            id: 'custom',
            method: 'item/tool/call',
            params: { ...base, tool: 'botmeld_ask', arguments: { question: 'How?', options: [] } },
          });
        break;
      }
      if (text.startsWith('idle-budget')) {
        note('thread/tokenUsage/updated',{tokenUsage:{modelContextWindow:258400,
          last:{inputTokens:210000,outputTokens:1111,totalTokens:211111}}});
      }
      if (text === 'compact-meter-fixture') {
        item('started', { type: 'contextCompaction', id: 'compact' });
        await new Promise((resolve) => setTimeout(resolve, 1200));
        item('completed', { type: 'contextCompaction', id: 'compact' });
      }
      if (text.endsWith('meter-fixture')) {
        item('started', { type: 'commandExecution', command: 'list' });
        item('completed', { type: 'commandExecution', exitCode: 0, status: 'completed' });
        const usage = (totalTokens, inputTokens, cachedInputTokens, outputTokens) =>
          note('thread/tokenUsage/updated', { tokenUsage: {
            modelContextWindow: 258400, total: { totalTokens }, last: { inputTokens, cachedInputTokens, outputTokens }
          } });
        usage(90103,100,72,3);
        usage(90103,100,72,3);
        usage(90127,20,18,4);
        usage(90103,100,72,3);
      }
      if (text === 'tools') {
        item('started', { type: 'commandExecution', command: 'list' });
        note('item/commandExecution/outputDelta', { itemId: 'm', delta: 'output' });
        item('completed', { type: 'commandExecution', exitCode: 0, status: 'completed' });
        item('completed', {
          type: 'fileChange',
          id: 'f',
          changes: [{ path: 'note.md', kind: { type: 'update', move_path: 'final.md' }, diff: 'PRIVATE' }],
        });
        item('completed', { type: 'reasoning', content: ['PRIVATE'] });
        note('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 6, outputTokens: 4 } } });
        note('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 33 } } });
      }
      answer(text);
      if (text === 'early') result(id, { turn });
      break;
    }
    case 'turn/interrupt':
      if (p.threadId !== threadId) process.exit(8);
      if (p.turnId !== turnId) {
        reject(id, -32602);
        break;
      }
      result(id);
      complete('interrupted');
      break;
    case 'thread/turns/list':
      if (threadId === 'missing-fold-finish' || threadId === 'foreign-fold-finish') {
        result(id, {data:[{id:threadId === 'missing-fold-finish' ? turnId : 'foreign',
          status:'completed',items:p.itemsView === 'full' ? [{id:'fold',type:'contextCompaction'}] : undefined}]});
        break;
      }
      if (p.threadId===threadId && p.itemsView==='notLoaded' && p.limit===1 && p.sortDirection==='desc') {
        result(id,{data:[{id:'idle-turn',status:'completed'}]});
        break;
      }
      if (p.threadId !== threadId || p.itemsView !== 'full' || !missingSteer) {
        reject(id);
        break;
      }
      result(id, { data: [missingSteer], nextCursor: null });
      break;
    case 'turn/steer':
      if (assignment?.brief==='shell-loop') {result(id,{turnId});break;}
      // The final answer can be in the pipe before the controller sees it.
      // A closed turn must not accept another input or reuse its final item.
      if (p.expectedTurnId === turnId && finishedTurn !== turnId && p.input[0].text === 'ended')
        answer('previous turn completed');
      if (p.expectedTurnId !== turnId || finishedTurn === turnId) {
        reject(id, -32602);
        break;
      }
      if (assignment?.brief === 'async-running') {
        const input = p.input[0].text;
        const before = input.includes('completion-first');
        if (before) complete();
        if (before || input.includes('revoke-while-sending'))
          await new Promise((resolve) => setTimeout(resolve, 80));
        if (input.endsWith('ack-only')) result(id, { turnId });
        else reject(id, input.endsWith('lost-answer') ? -32603 : -32602);
        if (!before) {
          await new Promise((resolve) => setTimeout(resolve, 24));
          complete();
        }
        break;
      }
      if (p.input[0].text === 'refuse') {
        reject(id, -32602);
        break;
      }
      if (p.input[0].text === 'unsupported') {
        reject(id);
        break;
      }
      if (p.input[0].text === 'ambiguous') {
        reject(id, -32603);
        break;
      }
      if (p.input[0].text.startsWith('history-only')) {
        const input = { type: 'userMessage', id: 'steer-1', clientId: p.clientUserMessageId };
        missingSteer = {
          id: p.input[0].text === 'history-only-other-turn' ? 'other' : turnId,
          itemsView: 'full',
          status: 'inProgress',
          items:
            p.input[0].text === 'history-only-duplicate' ? [input, { ...input, id: 'steer-2' }] : [input],
        };
        break;
      }
      if (p.input[0].text === 'timeout') break;
      if (p.input[0].text === 'ack-only') {
        result(id, { turnId });
        break;
      }
      if (assignment?.title === 'new brief') {
        const update=JSON.parse(p.input[0].text.slice(p.input[0].text.indexOf('{')));
        observed(p);
        result(id,{turnId});
        if (update.version===2 && update.changes?.[0]?.text==='use the new brief')
          call('reviewed','work_assign',{key:'take',taskId:update.taskId,version:update.version,summary:'ready',markdown:'updated evidence'});
        break;
      }
      if (assignment?.brief === 'consult-before-steer') {
        // The question was written before the new instruction was observed.
        call('preference', 'botmeld_consult', {question:'Sample policy?',options:['exclude','include']});
        observed(p);
        assignment = JSON.parse(p.input[0].text.slice(p.input[0].text.indexOf('{')));
        result(id, { turnId });
        break;
      }
      if (assignment?.brief === 'approval-before-steer' || assignment?.brief === 'approval-after-steer') {
        const late = assignment.brief === 'approval-before-steer';
        if (!late) observed(p);
        send({
          id: 'needs-decision',
          method: 'item/commandExecution/requestApproval',
          params: {
            threadId,
            turnId,
            itemId: 'request',
            command: 'echo test',
            availableDecisions: ['accept', 'decline'],
          },
        });
        if (late) observed(p);
        result(id, { turnId });
        break;
      }
      observed(p);
      if (assigned(p.input[0].text)) {
        result(id, { turnId });
        break;
      }
      if (p.input[0].text === 'lost-receipt') break;
      if (p.input[0].text === 'multiple') {
        result(id, { turnId });
        break;
      }
      if (p.input[0].text.includes('early-steer')) {
        answer(p.input[0].text);
        result(id, { turnId });
        break;
      }
      result(id, { turnId });
      answer(p.input[0].text);
      break;
    case 'thread/read':
      if (p.includeTurns !== false || p.threadId !== 'child-secret') process.exit(9);
      if (assignment?.brief === 'native-ended') process.exit(10);
      if (assignment?.brief === 'native-unknown') reject(id);
      else
        result(id, {
          thread: {
            id: p.threadId,
            status: { type: assignment?.brief === 'native-active' ? 'active' : 'idle' },
          },
        });
      break;
    case 'thread/backgroundTerminals/terminate':
      result(id, { terminated: true });
      break; // child intentionally still alive
    case 'thread/backgroundTerminals/list':
      result(id, { data: background ? [{ processId: 'bg' }] : [] });
      break;
    case 'thread/archive':
      result(id);
      break;
    default:
      reject(id);
  }
}
