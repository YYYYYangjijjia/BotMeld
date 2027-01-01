import assert from 'node:assert/strict';
import test from 'node:test';
import { connected, request } from './connected.ts';
import { until } from './util.ts';
import { timeline } from '../src/workspace.ts';

test('authors can list, withdraw and atomically revise only their own pending resident proposals', async t => {
  const {admin,server,app,cmd,replies,state,l} = await connected(t);
  t.after(() => server.close());
  cmd('alice','bot',{name:'Alice'});
  cmd('bob','bot',{name:'Bob'});
  let i = 0;
  async function ask(tool: string, args: object, sessionId = 'alice') {
    const n = replies(sessionId).length;
    await request(admin,'/messages',{sessionId,id:'call'+(++i),text:'Test tool:'+JSON.stringify({tool,args})});
    await until(() => replies(sessionId).length>n && !state(sessionId)?.active);
    return replies(sessionId).at(-1)!.text;
  }
  const profile = {name:'Vera',title:'Reviewer',instructions:'Review papers.'};
  const old = JSON.parse(await ask('bot_propose',profile)).proposalId;
  const pending = async () => JSON.parse(await ask('bot_proposals',{action:'list'})).items;
  assert.equal((await pending())[0].proposalId,old);
  const withdraw = {action:'withdraw',proposalId:old};
  assert.match(await ask('bot_proposals',withdraw,'bob'),/stale_bot_proposal/);
  assert.match(await ask('bot_propose',{...profile,replaces:old,pet:{kind:'invented'}}),/invalid_appearance/);
  assert.equal((await pending())[0].proposalId,old);
  const pet = {kind:'penguin',item:'feather',color:'#229991'};
  const next = JSON.parse(await ask('bot_propose',{...profile,replaces:old,pet})).proposalId;
  const cards = timeline(app,'alice',0,50).botProposals!;
  assert.equal(cards.find(p=>p.id === old)?.supersededBy,next);
  assert.equal((await pending()).length,1);
  assert.deepEqual(JSON.parse(await ask('bot_proposals',{action:'read',proposalId:next})).profile.pet,pet);
  assert.throws(() => cmd('alice','botProposal',{action:'approve',proposalId:old}), /stale_bot_proposal/);
  const created = cmd('alice','botProposal',{action:'approve',proposalId:next});
  assert.deepEqual(l.bot(created.memberId!).pet,pet);
  assert.match(await ask('bot_proposals',{action:'withdraw',proposalId:next}), /stale_bot_proposal/);
  const other = JSON.parse(await ask('bot_propose',{...profile,name:'Iris'})).proposalId;
  for (let n=0;n<2;n++)
    assert.equal(JSON.parse(await ask('bot_proposals',{action:'withdraw',proposalId:other})).status,'withdrawn');
  assert.equal((await pending()).length,0);
});

test('dictation can be rewritten in context or saved across line breaks, retaining the original message', async t => {
  const { admin, server, app, l, cmd, replies, state } = await connected(t);
  t.after(() => server.close());
  const send = async (sessionId: string, id: string, text: string) => {
    const n = replies(sessionId).length;
    await request(admin, '/messages', { sessionId, id, text });
    await until(() => replies(sessionId).length > n && !state(sessionId)?.active);
    return replies(sessionId).at(-1)!.text;
  };
  cmd('sophia','bot',{name:'Sophia', instructions:'first\n避免防御性的表述。'});
  await send('sophia','context','跟我说话时避免防御性措辞。');
  const spoken = '以后啊，就照刚才说的那样跟我说。';
  assert.equal(JSON.parse(await send('sophia','spoken',spoken)).status, 'applied');
  const page = timeline(app, 'sophia', 0, 50);
  assert.equal(page.messages.find(x => x.id === 'spoken')?.text, spoken);
  const change = page.profileChanges![0]!;
  assert.equal(change.messageId, 'spoken');
  assert.equal(change.replacement, '和我说话时避免使用防御性措辞。');
  assert.equal(l.bot('sophia').instructions, 'first\n' + change.replacement);
  cmd('sophia','profileChange',{action:'undo',messageId:'spoken',sourceVersion:1,version:2});
  assert.equal(l.bot('sophia').instructions, 'first\n避免防御性的表述。');
  cmd('vera','bot',{name:'Vera'});
  const raw = '以后跟我说话不要用防御性\n措辞。';
  assert.equal(JSON.parse(await send('vera','raw',raw)).status, 'applied');
  assert.equal(l.bot('vera').instructions, raw.replace('\n',''));
});

test('standing agreement is bound to the latest human input, shows a line diff and supports atomic undo', async (t) => {
  const { admin, server, app, l, cmd, replies, state, pair } = await connected(t);
  t.after(() => server.close());
  const other = (await pair('windows')).c;
  cmd('alice', 'bot', { name: 'Alice', instructions: 'keep', delegation: 'keep this too' });
  const send = async (id: string, text: string) => {
    const n = replies('alice').length;
    await request(admin, '/messages', { sessionId: 'alice', id, text });
    await until(() => replies('alice').length > n && !state('alice')?.active);
    return replies('alice').at(-1)!.text;
  };
  const preference = '以后正式审阅文章时，都让三个引擎分别审阅一下。';
  for (const [i, text] of ['这次让 Claude Code 审阅。', '我比较喜欢 Claude Code 给出的审稿意见。'].entries())
    assert.match(await send('once' + i, text), /explicit_intent_required/);
  assert.equal(l.bot('alice').delegation, 'keep this too');
  const updated = JSON.parse(await send('add', preference));
  assert.equal(updated.status, 'applied');
  assert.equal(l.bot('alice').delegation, 'keep this too\n' + preference);
  const change = timeline(app, 'alice', 0, 50).profileChanges![0]!;
  assert.equal(change.replacement, preference);
  assert.equal(change.messageId, 'add');
  assert.equal(change.version, 2);
  assert.equal(l.bot('alice').instructions, 'keep');
  const undo = {
    sessionId: 'alice',
    kind: 'profileChange',
    messageId: 'add',
    sourceVersion: 1,
    version: 2,
    action: 'undo',
  };
  await assert.rejects(
    request(other, '/work', {
      kind: 'profile',
      sessionId: 'alice',
      id: 'stale',
      profileVersion: 1,
      instructions: 'oops',
    }),
    /stale_profile/,
  );
  const outcomes = await Promise.allSettled([
    request(admin, '/work', { ...undo, id: 'undo1' }),
    request(other, '/work', { ...undo, id: 'undo2' }),
  ]);
  assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(l.bot('alice').delegation, 'keep this too');
  assert.equal(timeline(app, 'alice', 0, 50).profileChanges![0]!.status, 'undone');
});

test('only one exact line can change. Proposals need a matching revision, source and human action', async (t) => {
  const { app, l, cmd, server, admin, state } = await connected(t);
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice', instructions: 'first\nsecond' });
  await request(admin, '/messages', { sessionId: 'alice', id: 'original', text: 'delayed-start' });
  await until(() => state('alice')?.active && app.messages.deliveredInputs('alice', 'original').length > 0);
  const s = l.state('alice')!;
  const source = () => app.independent.direct(s);
  const args = { version: 1, field: 'instructions', previous: 'second' };
  const signal = new AbortController().signal;
  const update = (verify?: () => Promise<{ allow: boolean }>) =>
    app.work.preferences.tools(s, source, verify)[1]!.run;
  await assert.rejects(update()({ ...args, memberId: 'other' }, signal), /unknown_field/);
  await assert.rejects(update()({ ...args, field: 'write' }, signal), /invalid_option/);
  await assert.rejects(update()({ ...args, previous: 'second part' }, signal), /stale_profile/);
  await assert.rejects(update()({ ...args, replacement: 'new', remove:true }, signal), /explicit_intent_required/);
  await assert.rejects(update()({ ...args, replacement: 'new\u202e' }, signal), /explicit_intent_required/);
  await assert.rejects(update()({ ...args, replacement: 'api_key=test-value' }, signal), /explicit_intent_required/);
  const rejected = app.work.preferences.tools(s, source, async (input) => {
    assert.equal(input.utterance, 'delayed-start');
    assert.equal(input.replacement, 'unrelated');
    return {allow:false};
  })[1]!;
  await assert.rejects(rejected.run({...args, replacement:'unrelated'},signal), /explicit_intent_required/);
  await assert.rejects(
    update(() => Promise.resolve({ allow: false }))(args, signal),
    /explicit_intent_required/,
  );
  const pending = await update(async () => assert.fail('explicit review must not infer consent'))(
    { ...args, review: true }, signal,
  );
  assert.equal(await update()(args, signal), pending);
  assert.equal(JSON.parse(pending).status, 'pending');
  assert.equal(l.bot('alice').instructions, 'first\nsecond');
  cmd('alice', 'profileChange', { version: 1, messageId: 'original', sourceVersion: 1, action: 'apply' });
  assert.equal(l.bot('alice').instructions, 'first\ndelayed-start');
  cmd('alice', 'profile', { profileVersion: 2, instructions: 'later edit' });
  assert.throws(
    () =>
      cmd('alice', 'profileChange', { version: 2, messageId: 'original', sourceVersion: 1, action: 'undo' }),
    /stale_profile/,
  );
  await request(admin, '/messages', {
    sessionId: 'alice',
    kind: 'withdraw',
    id: 'cancel',
    messageId: 'original',
    version: 1,
  });
  assert.equal(l.bot('alice').instructions, 'later edit');
  assert.equal(timeline(app, 'alice', 0, 50).profileChanges!.length, 0);
});

for (const remove of [false, true]) {
  test(
    'one standing line can be ' +
      (remove ? 'removed' : 'replaced') +
      ' and withdrawal restores it atomically',
    async (t) => {
      const { app, l, cmd, server, admin, state } = await connected(t);
      t.after(() => server.close());
      cmd('alice', 'bot', { name: 'Alice', instructions: 'first\nsecond\nthird' });
      await request(admin, '/messages', { sessionId: 'alice', id: 'source', text: 'delayed-start' });
      await until(() => state('alice')?.active && app.messages.deliveredInputs('alice', 'source').length > 0);
      const s = l.state('alice')!;
      const update = app.work.preferences.tools(
        s,
        () => app.independent.direct(s),
        async () => ({ allow: true }),
      )[1]!;
      await update.run(
        { version: 1, field: 'instructions', previous: 'second', remove },
        new AbortController().signal,
      );
      assert.equal(l.bot('alice').instructions, remove ? 'first\nthird' : 'first\ndelayed-start\nthird');
      await request(admin, '/messages', {
        sessionId: 'alice',
        kind: 'withdraw',
        id: 'cancel',
        messageId: 'source',
        version: 1,
      });
      assert.equal(l.bot('alice').instructions, 'first\nsecond\nthird');
      assert.equal(l.bot('alice').profileVersion, 3);
    },
  );
}

test('quoted requests can propose a polished rule or note but never commit the quote as authority', async t => {
  const { app, l, cmd, server, admin, state, replies } = await connected(t);
  t.after(() => server.close());
  const { sessionId } = cmd('home', 'project', {projectId:'study', name:'Study'});
  const send = async (id: string, text: string, quote = true) => {
    const n = replies(sessionId).length;
    await request(admin, '/messages', {sessionId, id, text,
      ...(quote && { references:[{messageId:'context', version:1}] })});
    await until(() => !state(sessionId)?.active && replies(sessionId).length > n);
    return replies(sessionId).at(-1)!.text;
  };
  await send('context','参考材料，不应自动写入',false);
  const rule = '主动维护成员记忆，保存前先检查重复内容。';
  const tool = (tool:string, args:object) => 'Test tool:'+JSON.stringify({tool,args});
  const page = () => timeline(app,sessionId,0,50);
  const before = l.actor(sessionId)!.instructions;
  assert.match(await send('unchecked',tool('profile_update',{
    field:'instructions',version:1,replacement:rule,
  })), /pending/);
  assert.equal(l.actor(sessionId)!.instructions,before);
  assert.match(await send('rule',tool('profile_update',{
    field:'instructions',version:1,replacement:rule,review:true,
  })), /pending/);
  assert.equal(page().profileChanges!.find(p=>p.messageId==='rule')!.replacement,rule);
  assert.equal(l.actor(sessionId)!.instructions,before);
  cmd(sessionId,'profileChange',{version:1,messageId:'rule',sourceVersion:1,action:'apply'});
  assert.match(l.actor(sessionId)!.instructions!,/主动维护成员记忆/);
  for (const scope of ['self','project']) {
    const text = '每周三检查一次进度。';
    assert.match(await send('note'+scope,tool('memory_write',{scope,text,review:scope==='self'})),/pending/);
    const proposal = page().memoryProposals!.find(p=>p.messageId==='note'+scope)!;
    assert.equal(proposal.text,text);
    assert.equal(proposal.status,'pending');
    const target = scope==='self' ? {botId:l.actor(sessionId)!.id} : {projectId:'study'};
    assert.equal(app.notes.list(target).items.length,0);
    await request(admin,'/memory',{action:'memoryProposal',sessionId,proposalId:proposal.id,id:'approve'+scope,decision:'approve'});
    assert.equal(app.notes.list(target).items[0]!.text,text);
  }
});
