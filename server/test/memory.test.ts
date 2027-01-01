import { ManagedTools } from '../src/managed-tools.ts';
import { timeline } from '../src/workspace.ts';
import { DreamPolicy } from '../src/dream-policy.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import type { State } from '../src/store.ts';
import { consolidate } from '../src/codex/consolidate.ts';
import { selectMemories } from '../src/memory-selector.ts';
import { team } from './team.ts';
import { connected, request } from './connected.ts';
import { engineFixture } from './chat-fixture.ts';
import { fixture, until } from './util.ts';

type Page = ReturnType<Runtime['notes']['list']>;
const alice = { botId: 'alice' };
const project = { projectId: 'p' };
function tools(app: Runtime, session: string) {
  const state: State = {
    id: session,
    role: 'bot',
    paused: false,
    archived: false,
    queue: [],
    active: { turnId: 'turn1', phase: 'running', questions: [] },
  };
  const [index, read] = app.notes.tools(state);
  const signal = new AbortController().signal;
  return {
    index: async (args = {}) =>
      (JSON.parse(await index!.run(args, signal)) as { items: { preview: string; handle: string; source?: {memberId:string;name:string;archived:boolean} }[] }).items,
    read: async (handle: string) => JSON.parse(await read!.run({ handle }, signal)).text,
    state,
  };
}

test('memory_index exposes only opted-in snippets via live Codex RPC and respects private owner scope', async (t) => {
  const { cmd, app, script, chat, replies, task, worker: executor } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('bob', 'bot', { name: 'Bob' });
  cmd('room', 'chat', { name: '独立' });
  const worker = executor(task('alice', 'temporary'));
  app.notes.save({ ...alice, text: 'private' });
  const text = '项目列表' + 'x'.repeat(300);
  const shared = app.notes.save({ ...alice, text, visibility: 'scope' });
  const result = JSON.parse(await script('alice', 'memory_index', { query: '列表' }));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].preview, text.slice(0, 80));
  assert(!JSON.stringify(result).includes('private'));
  await chat('alice', 'Test memory retrieval');
  await until(() => replies('alice').length === 2 && replies('alice')[1]?.status === 'complete');
  assert.equal(JSON.parse(replies('alice')[1]!.text).text, text);
  assert.deepEqual(await tools(app, 'bob').index(), []);
  await assert.rejects(tools(app, 'room').index(), /memory_unavailable/);
  assert.throws(() => app.notes.save({ ...alice, visibility: 'grant', text: 'leak' }), /invalid_scope/);
  const t1 = tools(app, worker.sessionId);
  const hit = (await t1.index())[0]!;
  assert.equal(await t1.read(hit.handle), text);
  await assert.rejects(tools(app, 'bob').read(hit.handle), /memory_unavailable/);
  app.notes.save({ ...alice, memoryId: shared.memoryId, text: 'changed', version: 1 });
  await assert.rejects(t1.read(hit.handle), /stale_memory/);
  const second = (await t1.index())[0]!;
  assert.equal(await t1.read(second.handle), 'changed');
  t1.state.active!.turnId = 'different';
  await assert.rejects(t1.read(second.handle), /memory_unavailable/);
  for (let i = 0; i < 20; i++) app.notes.save({ ...alice, text: 'hello' + i, visibility: 'scope' });
  assert.equal((await t1.index()).length, 8);
});

test('project memory is independent of private profiles, external grants and joined Worker epochs are checked on every read', async (t) => {
  const { cmd, app, l } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const room = cmd('alice', 'project', { ...project, name: 'Paper' });
  const worker = cmd(room.sessionId, 'worker', { name: 'Worker' });
  const external = tools(app, 'alice');
  const grant = (mode: string) => cmd('alice', 'access', { ...project, mode });
  app.notes.save({ ...project, text: 'local', visibility: 'scope' });
  app.notes.save({ ...project, text: 'selected', visibility: 'grant' });
  app.notes.save({ botId: room.memberId, text: 'coordinator', visibility: 'scope' });
  app.notes.save({ ...alice, text: 'personal', visibility: 'scope' });
  const previews = async (sid: string) => (await tools(app, sid).index()).map((i) => i.preview).sort();
  assert.deepEqual(await previews(room.sessionId), ['coordinator', 'local', 'selected']);
  assert.deepEqual(await previews(worker.sessionId), ['local', 'selected']);
  await assert.rejects(external.index(project), /memory_unavailable/);
  const shared = () => app.notes.list({ ...alice, sharedProject: 'p', details: '1' });
  assert.throws(shared, /memory_unavailable/);
  grant('view');
  assert.equal(shared().dream, undefined);
  assert.deepEqual(
    shared().items.map((n) => n.text),
    ['selected'],
  );
  const before = shared().epoch;
  assert.deepEqual(await previews('alice'), ['personal']);
  const hits = await external.index(project);
  assert.deepEqual(
    hits.map((r) => r.preview),
    ['selected'],
  );
  grant('none');
  await assert.rejects(external.read(hits[0]!.handle), /memory_unavailable/);
  assert.throws(shared, /memory_unavailable/);
  grant('view');
  assert.notEqual(before, shared().epoch);
  await assert.rejects(external.read(hits[0]!.handle), /memory_unavailable/);
  const shadow = l.member(grant('join').memberId!);
  const assistant = cmd(shadow.sessionId, 'worker', { name: 'Local' });
  assert.deepEqual(await previews(shadow.sessionId), ['local', 'selected']);
  const shadowTools = tools(app, assistant.sessionId);
  const shadowHits = await shadowTools.index();
  assert.equal(shadowHits.length, 2);
  grant('none');
  await assert.rejects(shadowTools.read(shadowHits[0]!.handle), /memory_unavailable/);
  await assert.rejects(tools(app, shadow.sessionId).index(), /memory_unavailable/);
});

test('project Bot saves only requested notes for the team and revokes untouched notes with their source', async (t) => {
  const { app, cmd, server, pair, l, replies } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  const { c: mobile } = await pair('ios');
  const { sessionId } = cmd('home', 'project', { ...project, name: 'Study' });
  const other = cmd(sessionId, 'bot', { ...project, name: 'Reader' });
  const foreign = cmd('home', 'project', { projectId: 'other', name: 'Other' });
  const page = () => request<Page>(mobile, '/memory?projectId=p');
  const send = async (id: string, text: string) => {
    const before = replies(sessionId).length;
    await request(c, '/messages', { sessionId, id, text });
    await until(() => !l.state(sessionId)?.active && replies(sessionId).length > before);
    return app.messages.page(sessionId).messages.find((m) => m.text === text && m.direction === 'in')!.id;
  };
  const withdraw = (messageId: string) =>
    request(c, '/messages', {
      sessionId,
      messageId,
      kind: 'withdraw',
      id: 'withdraw-' + messageId,
      version: 1,
    });
  await send('question', '可以写入项目记忆吗？');
  await send('secret', '写入项目记忆：密码：example');
  assert.equal((await page()).items.length, 0);
  const source = await send('save', '写入项目记忆：周三复核样本');
  const [note] = (await page()).items;
  assert.equal(note?.text, '周三复核样本');
  assert.equal(note.core, false);
  assert.equal(note.visibility, 'scope');
  const reader = tools(app, other.sessionId);
  const [hit] = await reader.index();
  assert.equal(await reader.read(hit!.handle), note.text);
  assert.deepEqual(await tools(app, foreign.sessionId).index(), []);
  await withdraw(source);
  await assert.rejects(reader.read(hit!.handle), /stale_memory/);
  assert.equal((await page()).items.length, 0);
  const edited = await send('old', '写入项目记忆：下周一开会');
  const beforeEdit = replies(sessionId).length;
  await request(c, '/messages', {
    sessionId,
    id: 'correct',
    kind: 'edit',
    messageId: edited,
    version: 1,
    text: '写入项目记忆：下周二开会',
  });
  await until(() => !l.state(sessionId)?.active && replies(sessionId).length > beforeEdit);
  assert.deepEqual(
    (await page()).items.map((note) => note.text),
    ['下周二开会'],
  );
  await request(c, '/messages', {
    sessionId,
    messageId: edited,
    id: 'undo-edit',
    kind: 'withdraw',
    version: 2,
  });
  assert.equal((await page()).items.length, 0);
  const second = await send('natural', '以后请把双盲评审要求写入项目记忆');
  const [saved] = (await page()).items;
  assert.equal(saved?.text, '评审采用双盲');
  app.notes.save({ ...project, memoryId: saved.id, text: '人工更新', version: 1 });
  await withdraw(second);
  assert.equal((await page()).items[0]?.text, '人工更新');
});

test('project memory writes bind one instruction to one note and recheck the source after review', async (t) => {
  const { cmd, app } = team(t);
  const { sessionId } = cmd('home', 'project', { ...project, name: 'Study' });
  const state = tools(app, sessionId).state;
  const ref = { sessionId, messageId: 'm', version: 1 };
  const text = '使用双盲';
  const direct = () => ({
    ref: { ...ref },
    device: 'desktop',
    indirect: false,
    turnId: 'turn1',
    text: '把刚说的评审方法记在项目里吧',
  });
  const signal = new AbortController().signal;
  const writer = app.notes.writer(state, direct);
  const saved = await writer.run({ text }, signal);
  assert.equal(await writer.run({ text }, signal), saved);
  assert.equal(app.notes.list(project).items.length, 1);
  app.notes.save({ ...project, memoryId: JSON.parse(saved).memoryId, version: 1, remove: true });
  await assert.rejects(writer.run({ text }, signal), /stale_memory/);
  const stale = app.notes.writer(state, () => {
    const current = direct();
    ref.version++;
    return current;
  });
  await assert.rejects(stale.run({ text: 'updated' }, signal), /stale_turn/);
  const worker = cmd(sessionId, 'worker', { name: 'Worker' });
  await assert.rejects(
    app.notes.writer(tools(app, worker.sessionId).state, direct).run({ text, scope: 'project' }, signal),
    /invalid_scope/,
  );
  const temporary = cmd(sessionId, 'delegate', { title:'Work', brief:'Read' });
  await assert.rejects(
    app.notes.writer(tools(app, app.work.ledger.member(temporary.workerId!).sessionId).state, direct).run({ text }, signal),
    /stale_turn/,
  );
  assert.equal(app.notes.list(project).items.length, 0);
});

test('permanent Bots write only their own memory, propose, undo and respect later edits', async t => {
  const { app, cmd, server, pair, admin, state, replies } = await connected(t);
  t.after(() => server.close());
  const mobile = (await pair('ios')).c;
  const global = cmd('alice', 'bot', { name:'Alice' });
  const lead = cmd('home','project',{...project,name:'Study'});
  const peer = cmd(lead.sessionId,'bot',{...project,name:'Bob'});
  const worker = cmd(global.sessionId, 'worker', { name: 'Resident' });
  for (const {sessionId,memberId} of [global, lead, peer, worker]) {
    const feed = () => timeline(app,sessionId,0,80).memoryProposals!;
    const who = { botId:memberId };
    const notes = () => app.notes.list(who).items;
    const send = async (op: string, args: object) => {
      const id = op + memberId;
      const count = replies(sessionId).length;
      const text = 'Test tool:' + JSON.stringify({tool:'memory_write',args:{scope:'self', ...args}});
      await request(admin,'/messages',{sessionId,id,text});
      await until(() => !state(sessionId)?.active && replies(sessionId).length > count);
      const card = feed().find(p => p.messageId === id)!;
      assert.ok(card?.self);
      assert.equal(card.projectId,undefined);
      return card;
    };
    const save = await send('remember',{text:'以周三为准',title:'周报时间'});
    assert.equal(save.status,'saved');
    assert.equal(save.text,'');
    assert.equal(save.current,true);
    const first = notes()[0]!;
    assert.equal(first.text,'以周三为准');
    assert.equal(first.visibility,'scope');
    assert.equal(first.core,false);
    assert.equal(app.notes.list(project).items.length,0);
    assert.equal(first.title, '周报时间');
    assert.equal(first.createdBy, 'bot');
    const edit = await send('edit',{memoryId:first.id,version:1,text:'改为周四',title:'周报日期'});
    const caller = tools(app,sessionId);
    const [match] = await caller.index({title:'周报日期',createdBy:'bot',editedBy:'bot'});
    assert.equal(await caller.read(match!.handle),'改为周四');
    assert.equal(notes()[0]!.readCount,1);
    assert.equal(notes()[0]!.version,2);
    assert.equal(feed().find(p=>p.id===save.id)?.current,false);
    const undo = { action:'memoryProposal',sessionId,proposalId:edit.id,id:'undo'+memberId,decision:'undo' };
    await request(mobile,'/memory',undo);
    await request(admin,'/memory',undo);
    assert.equal(notes()[0]!.text,first.text);
    assert.equal(notes()[0]!.version,3);
    assert.equal(notes()[0]!.title,'周报时间');
    assert.equal(notes()[0]!.readCount,1);
    assert.equal(feed().find(p=>p.id===edit.id)?.status,'undone');
    const pending = await send('draft',{memoryId:first.id,version:3,review:true,text:'周五'});
    assert.equal(pending.status,'pending');
    assert.equal(pending.previous,first.text);
    assert.equal(notes()[0]!.text,first.text);
    const approve = {...undo,id:'approve'+memberId,decision:'approve',proposalId:pending.id};
    await request(mobile,'/memory',approve);
    await request(admin,'/memory',{...approve,id:'second'+memberId});
    assert.equal(notes()[0]!.text,'周五');
    assert.equal(notes()[0]!.version,4);
    app.notes.save({...who,memoryId:first.id,version:4,visibility:'human',text:'人工修订'});
    await assert.rejects(request(mobile,'/memory',{...approve,id:'late'+memberId,decision:'undo'}),/stale_memory/);
    assert.equal(notes()[0]!.text,'人工修订');
    assert.deepEqual(await tools(app,sessionId).index(),[]);
    const extra = await send('extra',{text:'仅本助手'});
    await request(admin,'/memory',{...undo,id:'delete'+memberId,proposalId:extra.id});
    assert.equal(notes().length,1);
    const source = await send('source',{text:'撤回这条'});
    await request(mobile,'/messages',{ id:'withdraw'+memberId,sessionId,kind:'withdraw',messageId:source.messageId,version:1 });
    assert.equal(notes().length,1);
    assert.equal(notes()[0]!.text,'人工修订');
  }
  assert.equal(app.store.db.prepare('SELECT COUNT(*) n FROM member_memory_undo').get()?.n,0);
});

test('self writer rejects foreign, protected, stale and indirect targets, including project identities', async t => {
  const { app, cmd } = team(t);
  cmd('alice','bot',{name:'Alice'});
  const p = cmd('home','project',{...project,name:'Study'});
  const hidden = app.notes.save({...alice,text:'人类',visibility:'human'});
  const core = app.notes.save({...alice,text:'核心',visibility:'scope',core:true});
  const shared = app.notes.save({...project,text:'共识',visibility:'scope'});
  const owned = app.notes.save({...alice,text:'我的偏好',visibility:'scope'});
  const writer = (sessionId:string,indirect=false) => app.notes.writer(tools(app,sessionId).state,()=>({
    ref:{sessionId,messageId:'direct',version:1},device:'phone',turnId:'turn1',indirect,text:'请帮我记住这个时间',
  }));
  const signal = new AbortController().signal;
  const args = { scope:'self',text:'每周五复核' };
  const own = writer('alice');
  for (const note of [hidden,core,shared])
    await assert.rejects(own.run({...args,memoryId:note.memoryId,version:1},signal),/stale_memory/);
  await assert.rejects(writer(p.sessionId).run({...args,memoryId:owned.memoryId,version:1},signal),/stale_memory/);
  await assert.rejects(own.run({...args,scope:'project'},signal),/invalid_scope/);
  await assert.rejects(own.run({...args,botId:'alice'},signal),/unknown_field/);
  await assert.rejects(own.run({...args,text:'密码：example'},signal),/memory_unavailable/);
  await assert.rejects(writer('alice',true).run(args,signal),/explicit_intent_required/);
  const res = await own.run(args,signal);
  assert.equal(await own.run(args,signal),res);
  assert.equal(app.notes.list(alice).items.length,4);
  assert.equal(app.notes.list(project).items.length,1);
});

test('a memory proposal is one immutable draft, confirmed in chat or dismissed across devices', async t => {
  const { app, cmd, server, pair, admin, state, replies } = await connected(t);
  t.after(() => server.close());
  const mobile = (await pair('ios')).c;
  const { sessionId } = cmd('home', 'project', { ...project, name: 'Study' });
  const other = cmd(sessionId, 'bot', { ...project, name: 'Reader' });
  const feed = () => timeline(app, sessionId, 0, 50).memoryProposals!;
  const notes = () => app.notes.list(project).items;
  const send = async (id: string, text: string) => {
    const count = replies(sessionId).length;
    await request(admin, '/messages', { sessionId, id, text });
    await until(() => !state(sessionId)?.active && replies(sessionId).length > count);
    return feed().find(p => p.messageId === id)!;
  };
  const pending = await send('draft', '先把刚才讨论的结论整理成项目记忆给我确认');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.text, '每周三复核样本，结论由两位成员独立确认。');
  assert.equal(notes().length, 0);
  assert.deepEqual(await tools(app, other.sessionId).index(), []);
  const approve = { action:'memoryProposal', sessionId, proposalId:pending.id, id:'accept', decision:'approve' };
  await assert.rejects(request(mobile, '/memory', { ...approve, text:'altered' }), /unknown_field/);
  await assert.rejects(request(mobile, '/memory', { ...approve, sessionId:other.sessionId }), /stale_memory/);
  await Promise.all([
    request(mobile, '/memory', approve), request(admin, '/memory', { ...approve, id:'accept2' }),
  ]);
  await request(mobile, '/memory', approve);
  assert.equal(notes().length, 1);
  assert.equal(notes()[0]!.text, pending.text);
  assert.equal(feed()[0]!.status, 'saved');
  assert.equal(feed()[0]!.text, '');
  assert.equal((await tools(app,other.sessionId).index()).length, 1);
  await request(admin, '/messages', { id:'remove', sessionId, kind:'withdraw', messageId:'draft', version:1 });
  assert.equal(notes().length, 0);
  assert.equal(feed().length, 0);
  await assert.rejects(request(mobile, '/memory', { ...approve, id:'again' }), /stale_memory/);
  const fallback = await send('unchecked', '可以写入项目记忆吗？');
  assert.equal(fallback.status, 'pending');
  assert.equal(notes().length, 0);
  const next = { ...approve, proposalId: fallback.id, id:'later' };
  await request(mobile, '/memory', { ...next, decision:'dismiss' });
  await assert.rejects(request(admin, '/memory', { ...next, id:'late' }), /stale_memory/);
  assert.equal(notes().length, 0);
  const before = await send('before', '先把刚才讨论的结论整理成项目记忆给我确认');
  await request(admin, '/messages', { id:'correct-draft', kind:'edit', sessionId, messageId:'before', version:1, text:'先不存了' });
  await assert.rejects(request(mobile, '/memory', { ...approve, proposalId:before.id, id:'old' }), /stale_memory/);
});

test('requested project drafts show both versions, require approval and do not overwrite later changes or private notes', async t => {
  const { app, cmd, server, admin, state, replies } = await connected(t);
  t.after(() => server.close());
  const { sessionId } = cmd('home', 'project', { ...project, name: 'Study' });
  const existing = app.notes.save({ ...project, text:'周三', visibility:'scope' }).memoryId;
  const hidden = app.notes.save({ ...project, text:'private' }).memoryId;
  const feed = () => timeline(app, sessionId, 0, 50).memoryProposals!;
  const propose = async (id: string, memoryId: string | undefined, version: number) => {
    const text = 'Test tool:' + JSON.stringify({ tool:'memory_write', args:{review:true,text: version === 1 ? '周五' : '周日',memoryId,version} });
    const n = replies(sessionId).length;
    await request(admin,'/messages',{sessionId,id,text});
    await until(() => !state(sessionId)?.active && replies(sessionId).length > n);
    return feed().find(p => p.messageId === id);
  };
  assert.equal(await propose('hidden',hidden,1), undefined);
  const p = (await propose('change',existing,1))!;
  assert.equal(p.previous, '周三');
  assert.equal(p.text, '周五');
  const approve = {id:'save',action:'memoryProposal',sessionId,proposalId:p.id,decision:'approve'};
  await request(admin,'/memory',approve);
  const note = () => app.notes.list(project).items.find(n => n.id === existing)!;
  assert.equal(note().text,'周五');
  assert.equal(note().version,2);
  const old = (await propose('old',existing,2))!;
  app.notes.save({ ...project, memoryId:existing, version:2, text:'周二', visibility:'human' });
  assert.equal(feed().find(x=>x.id===old.id)!.outdated,true);
  await assert.rejects(request(admin,'/memory',{...approve,id:'stale',proposalId:old.id}), /stale_memory/);
  assert.equal(note().text,'周二');
});

test('paired devices review one bounded human selection, dismiss, adopt, undo and reject a stale concurrent write', async (t) => {
  const { app, admin, cmd, server, pair, l, replies } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('room', 'chat', { name: '独立' });
  const page = () => request<Page>(admin, '/memory?botId=alice&details=1');
  const send = async (sessionId: string, id: string, text: string) => {
    const before = replies(sessionId).length;
    await request(c, '/messages', { sessionId, id, text });
    await until(() => !l.state(sessionId)?.active && replies(sessionId).length > before);
  };
  await send('room', 'private', 'private');
  await send('alice', 'one', '先展示样本量。');
  await send('alice', 'two', '表格使用 Markdown。');
  await send('alice', 'three', '报告用中文。');
  await send('alice', 'skip', '密码短语');
  assert.equal((await page()).dream?.mode, 'auto');
  await request(admin, '/memory', { ...alice, id: 'reviewMode', action: 'schedule', mode: 'review', revision: 1 });
  const dream = { ...alice, id: 'organize', action: 'dream' };
  await request(c, '/memory', dream);
  await request(admin, '/memory', dream);
  await until(() => !app.notes.dreams.busy);
  const view = await page();
  assert.equal(view.items.length, 0);
  assert.equal(view.dream?.status, 'review');
  const [a, b, d] = view.dream!.pending;
  assert.deepEqual(
    view.dream!.pending.map((p) => p.text).sort(),
    ['报告用中文。', '表格使用 Markdown。', '先展示样本量。'].sort(),
  );
  assert.equal(a!.text, a!.source.text);
  const accept = { ...alice, action: 'accept', candidateId: a!.id, id: 'adopt', text: '核对后的偏好' };
  await request(c, '/memory', accept);
  await request(c, '/memory', accept);
  await assert.rejects(request(admin, '/memory', { ...accept, id: 'duplicate' }), /stale_memory/);
  await request(admin, '/memory', { ...alice, action: 'dismiss', candidateId: b!.id, id: 'dismiss' });
  const item = (await page()).items[0]!;
  assert.equal(item.text, '核对后的偏好');
  assert.equal(item.source?.valid, true);
  const undo = { ...alice, memoryId: item.id, version: item.version, id: 'undo', action: 'undo' };
  await request(c, '/memory', undo);
  assert.equal((await page()).items.length, 0);
  await request(c, '/memory', { ...accept, candidateId: d!.id, id: 'adopt2' });
  const revised = (await page()).items[0]!;
  await request(c, '/memory', {
    ...alice,
    memoryId: revised.id,
    version: 1,
    text: '手动更新',
    id: 'revision',
  });
  await assert.rejects(
    request(admin, '/memory', { ...undo, memoryId: revised.id, id: 'undo2' }),
    /stale_memory/,
  );
  await request(c, '/memory', { ...dream, id: 'retry' });
  assert.equal((await page()).dream?.status, 'empty');
  assert.equal((await page()).items[0]?.text, '手动更新');
  assert.equal(replies('alice').length, 4);
  const before = tools(app, 'alice');
  const handle = (await before.index())[0]!.handle;
  await request(c, '/messages', {
    sessionId: 'alice',
    kind: 'withdraw',
    messageId: d!.source.messageId,
    version: d!.source.version,
    id: 'withdraw-source',
  });
  await assert.rejects(before.read(handle), /stale_memory/);
  assert.equal((await page()).items[0]?.source?.valid, false);
  assert.deepEqual(await before.index(), []);
  await assert.rejects(request(admin, '/memory', { ...dream, id: 'quick', botId: 'room' }), /bot_required/);
});

test('daily default saves member notes and bounded core without review, respects edits, undo and opt-out', async (t) => {
  let now = 1_000_000_000;
  const { app, admin, cmd, pair, l, replies, server } = await connected(t, () => now);
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('room', 'chat', { name: 'Quick' });
  cmd('alice', 'worker', { name: 'Not an organizer' });
  cmd('bob', 'bot', { name: 'Bob' });
  app.notes.save({ botId: 'bob', action: 'schedule', mode: 'off', id: 'disable', revision: 1 });
  const view = () => app.notes.list({ ...alice, details: '1' });
  const { c } = await pair('ios');
  app.work.models = [{ id: 'test-model', efforts: ['medium'] }];
  const setting = { ...alice, action: 'organizer', id: 'configure', revision: 1, provider: 'codex',
    model: 'test-model', effort: 'medium', crossEngine: true };
  await assert.rejects(request(c, '/memory', setting), /device_admin_required/);
  await assert.rejects(request(admin, '/memory', { ...setting, provider: 'unknown' }), /dream_unsupported/);
  await assert.rejects(request(admin, '/memory', { ...setting, effort: 'high' }), /unsupported_effort/);
  await request(admin, '/memory', setting);
  await request(admin, '/memory', setting);
  await assert.rejects(request(admin, '/memory', { ...setting, id: 'concurrent' }), /stale_memory/);
  assert.equal(app.notes.list({ botId: 'bob', details: '1' }).dream!.organizer.model, 'test-model');
  app.notes.save({ ...alice, text: 'manual', core: true, visibility: 'scope' });
  for (const [i, text] of ['A', 'B', 'ordinary C', 'check effort', '密码 abc'].entries()) {
    await request(c, '/messages', { sessionId: 'alice', id: 'say' + i, text });
    await until(() => replies('alice').length > i && !l.state('alice')?.active);
  }
  await app.sweep();
  assert.equal(view().dream!.status, 'idle');
  now += 86_400_000;
  await app.sweep();
  await until(() => !app.notes.dreams.busy);
  const result = view();
  assert.equal(result.dream!.status, 'accepted');
  assert.equal(result.dream!.usage?.fresh, 100);
  assert.equal(result.dream!.usage?.reads, 32);
  assert.equal(result.dream!.usage?.output, 18);
  assert.equal(result.dream!.pending.length, 0);
  assert.equal(result.items.length, 5);
  assert.equal(result.items.filter(n => n.core).length, 3);
  assert.equal(result.items.find(n => n.text === 'ordinary C')?.core, false);
  const original = result.items.find(n => n.text === 'check effort')!;
  assert.equal(original.source?.automatic, true);
  assert.equal(original.core, true);
  app.notes.save({ ...alice, memoryId: original.id, version: 1, action: 'undo', id: 'undo-auto' });
  const edited = result.items.find(n => n.text === 'B')!;
  app.notes.save({ ...alice, memoryId: edited.id, version: 1, text: 'human revision', visibility: 'scope' });
  now += 86_400_000;
  await app.sweep();
  assert.equal(view().dream!.status, 'empty');
  assert.equal(view().items.length, 4);
  assert.ok(view().items.some(n => n.text === 'human revision'));
  assert.equal(view().dream!.usage?.at, result.dream!.usage?.at);
  assert.equal(app.notes.list({ botId: 'bob', details: '1' }).dream!.mode, 'off');
  assert.deepEqual(l.db.prepare('SELECT scope FROM dream_scopes ORDER BY scope').all().map(r=>r.scope), ['bot:alice','bot:bob']);
});

test('memory selection respects the original provider across switches and admin consent changes', async (t) => {
  const { app, admin, cmd, server, pair, l, replies } = await connected(t, Date.now, [], undefined, {
    chatEngines: engineFixture(t),
  });
  t.after(() => server.close());
  const { c } = await pair('ios');
  await app.inspect('claude');
  cmd('alice', 'bot', { name: 'Alice', provider: 'claude', model: 'sonnet' });
  const view = () => app.notes.list({ ...alice, details: '1' });
  const send = async (id: string) => {
    const before = replies('alice').length;
    await request(c, '/messages', { sessionId: 'alice', id, text: id });
    await until(() => replies('alice').length > before && !l.state('alice')?.active);
  };
  const run = async (id: string) => {
    await request(admin, '/memory', { ...alice, action: 'dream', id });
    await until(() => !app.notes.dreams.busy);
  };
  await send('fromClaude');
  await assert.rejects(run('blocked'), /dream_unsupported/);
  cmd('alice', 'model', { provider: 'codex', model: null });
  await send('fromCodex');
  await run('same');
  assert.deepEqual(view().items.map(n => n.text), ['fromCodex']);
  cmd('alice', 'model', { provider: 'claude', model: 'sonnet' });
  const config = { ...alice, action: 'organizer', provider: 'codex' };
  await request(admin, '/memory', { ...config, id: 'enable', crossEngine: true, revision: 1 });
  await run('cross');
  assert.deepEqual(view().items.map(n => n.text).sort(), ['fromClaude', 'fromCodex']);
  assert.equal(l.actor('alice')?.provider, 'claude');
  await request(admin, '/memory', { ...config, id: 'disable', crossEngine: false, revision: 2 });
  await assert.rejects(run('revoked'), /dream_unsupported/);
});

test('automatic project adoption requires a current verbatim human decision; replacement invalidates the handle', async (t) => {
  let now = 1_000_000_000;
  const { app, w, cmd } = team(t, { clock: () => now });
  cmd('alice', 'bot', { name: 'Alice' });
  const room = cmd('alice', 'project', { ...project, name: 'Paper' });
  const post = (id: string, text: string, replaces?: object) =>
    w.board.command({
      id,
      sessionId: room.sessionId,
      kind: 'decision',
      confirmed: true,
      text,
      replaces,
    }).post!;
  const first = post('policy', '采用作者年份制。');
  const view = () => app.notes.list({ ...project, details: '1' });
  assert.throws(
    () => app.notes.save({ ...alice, id: 'bad', action: 'schedule', mode: 'bogus', revision: 1 }),
    /invalid_option/,
  );
  app.notes.save({ ...project, id: 'daily', action: 'schedule', mode: 'auto', revision: 1 });
  assert.throws(
    () => app.notes.save({ ...project, id: 'stale', action: 'schedule', mode: 'off', revision: 1 }),
    /stale_memory/,
  );
  await app.sweep();
  assert.equal(view().dream!.status, 'idle');
  await until(() => {
    const state = app.work.ledger.state(room.sessionId);
    return state && !state.active && !state.queue.length;
  });
  now += 86_400_000;
  await app.sweep();
  await until(() => !app.notes.dreams.busy);
  assert.equal(view().dream!.status, 'accepted');
  const n = view().items[0]!;
  assert.equal(n.visibility, 'scope');
  assert.equal(n.source?.automatic, true);
  const recall = tools(app, room.sessionId);
  const hit = (await recall.index())[0]!;
  assert.equal(await recall.read(hit.handle), '采用作者年份制。');
  post('revision', '采用数字编号制。', first);
  await assert.rejects(recall.read(hit.handle), /stale_memory/);
  assert.deepEqual(await recall.index(), []);
  assert.equal(view().items[0]?.source?.valid, false);
  app.notes.save({ ...project, action: 'undo', memoryId: n.id, version: 1, id: 'revert' });
  assert.equal(view().items.length, 0);
});

test('a slow background selection leaves a Bot slot free, drops stale sources and respects pressure', async (t) => {
  let pressure = false;
  const { app, w, cmd, chat, replies } = team(t, { maxHosts: 2, pressure: () => pressure });
  cmd('alice', 'bot', { name: 'Alice' });
  const room = cmd('alice', 'project', { ...project, name: 'Paper' });
  const decision = { sessionId: room.sessionId, kind: 'decision', confirmed: true };
  const first = w.board.command({ ...decision, id: 'init', text: 'slow decision' }).post;
  const start = { ...project, id: 'run', action: 'dream' };
  pressure = true;
  assert.throws(() => app.notes.save(start), /dream_busy/);
  pressure = false;
  app.notes.save(start);
  assert.equal(app.notes.dreams.busy, true);
  await assert.rejects(app.inspect(), /server_busy/);
  assert.throws(() => app.notes.save({ ...start, id: 'again' }), /dream_busy/);
  w.board.command({ ...decision, id: 'change', text: 'replacement', replaces: first });
  await chat('alice', 'hello');
  await until(() => replies('alice').length === 1);
  await until(() => !app.notes.dreams.busy);
  assert.equal(app.notes.list({ ...project, details: '1' }).dream!.pending.length, 0);
  assert.throws(() => app.notes.save({ ...start, id: 'last_slot' }), /dream_busy/);
});

for (const [text, stage, reason] of [
  ['invent', 'validation', 'invalid_selection_excerpt'],
  ['blocked tool', 'inference', 'intent_unavailable_unexpected_item'],
] as const) {
  test(`Dreaming logs ${stage} failure with observed usage but no private data`, async (t) => {
    const { app, w, cmd, store } = team(t);
    cmd('alice', 'bot', { name: 'Alice' });
    const room = cmd('alice', 'project', { ...project, name: 'Paper' });
    w.board.command({ sessionId: room.sessionId, kind: 'decision', confirmed: true, id: 'first', text });
    const before = store.latest();
    app.notes.save({ ...project, id: 'run', action: 'dream' });
    await until(() => !app.notes.dreams.busy);
    const failures = store.after(before, 128).filter(e => e.event.type === 'session.memory' && e.event.status === 'failed');
    assert.equal(failures.length, 1);
    assert.equal(failures[0]!.sessionId, room.sessionId);
    const event = failures[0]!.event;
    assert.ok(event.type === 'session.memory');
    assert.equal(event.scope, 'project:p');
    assert.doesNotMatch(JSON.stringify(event), /invent|hallucinated|blocked tool|PRIVATE|accountKey/);
    const diagnostic = event.diagnostic as Record<string, unknown>;
    assert.equal(diagnostic.stage, stage);
    assert.equal(diagnostic.reason, reason);
    assert.equal(diagnostic.automatic, false);
    assert.deepEqual(diagnostic.usage, { fresh: 100, reads: 32, output: 18 });
    const view = app.notes.list({ ...project, details: '1' });
    assert.equal(view.items.length, 0);
    assert.equal(view.dream?.usage, undefined);
  });
}

test('isolated selection refuses wrong policy, account, insufficient quota, tool attempts and fabricated excerpts', async () => {
  const run = (record: string, env = {}, account?: string) =>
    selectMemories(
      { provider: 'codex', select: job => consolidate({ ...fixture, env }, job) },
      {
        automatic: true,
        account,
        records: [record],
        current: () => true,
        signal: new AbortController().signal,
      },
    );
  await assert.rejects(run('candidate', { WRONG_BOUNDARY: '1' }), /native_policy_mismatch/);
  await assert.rejects(run('candidate', {}, 'other'), /profile_changed/);
  await assert.rejects(run('candidate', { LOW_QUOTA: '1' }), /dream_quota/);
  await assert.rejects(run('blocked tool'), /intent_unavailable/);
  await assert.rejects(run('invent'), /invalid_selection/);
});

test('existing notes migrate as human-only and never silently change visibility', async (t) => {
  const store = new Store(':memory:', 'memory-schema');
  store.db.exec(`CREATE TABLE notes(
      scope TEXT NOT NULL,id TEXT NOT NULL,text TEXT NOT NULL,updatedAt INTEGER NOT NULL,
      version INTEGER NOT NULL,PRIMARY KEY(scope,id)) STRICT;
    INSERT INTO notes VALUES('bot:alice','legacy','private',11,4);`);
  const app = new Runtime(store, { launch: fixture });
  t.after(async () => {
    await app.shutdown();
    store.close();
  });
  app.work.register('alice');
  const notes = app.notes;
  const recall = tools(app, 'alice');
  const previous = notes.list(alice).items[0]!;
  assert.equal(previous.visibility, 'human');
  assert.equal(previous.version, 4);
  assert.deepEqual(await recall.index(), []);
  notes.save({ ...alice, memoryId: 'legacy', version: 4, text: 'edit' });
  assert.deepEqual(await recall.index(), []);
  notes.save({ ...alice, memoryId: 'legacy', version: 5, text: 'shared', visibility: 'scope' });
  const item = (await recall.index())[0]!;
  assert.equal(await recall.read(item.handle), 'shared');
  notes.save({ ...alice, memoryId: 'legacy', version: 6, text: 'retracted', visibility: 'human' });
  await assert.rejects(recall.read(item.handle), /stale_memory/);
});

test('admin policy manages global and project defaults, explicit modes and subsequent members', async (t) => {
  const { app, admin, cmd, pair, server } = await connected(t);
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice' });
  const room = cmd('alice', 'project', { ...project, name: 'Paper' });
  cmd(room.sessionId, 'worker', { name: 'One' });
  const page = async (local = false) =>
    (await request<Page>(admin, '/memory?details=policy' + (local ? '&projectId=p' : ''))).dreamPolicy!;
  const base = await page();
  assert.equal(base.organizer.model, 'gpt-6-luna');
  assert.equal(base.organizer.effort, 'medium');
  assert.equal(base.organizer.crossEngine, false);
  assert.equal(base.defaultMode, 'auto');
  assert.equal(base.rows.length, 4);
  const { c } = await pair('ios');
  await assert.rejects(request(c, '/memory?details=policy'), /device_admin_required/);
  const batch = { action: 'batchSchedule', id: 'batch', version: base.version, setDefault: true, scopes: [], mode: 'review' };
  await assert.rejects(request(c, '/memory', batch), /device_admin_required/);
  await request(admin, '/memory', batch);
  await request(admin, '/memory', batch);
  await assert.rejects(request(admin, '/memory', { ...batch, id: 'stale' }), /stale_memory/);
  assert.equal(app.notes.list({ ...alice, details: '1' }).dream!.mode, 'review');
  const local = await page(true);
  assert.equal(local.inherited, true);
  assert.equal(local.rows.length, 3);
  assert.ok(local.rows.every(r => r.projectId === 'p' && r.mode === 'review' && r.inherited));
  const save = { ...batch, ...project, id:'project', mode:'off', version: local.version };
  await assert.rejects(request(admin, '/memory', { ...save, scopes:['bot:alice'] }), /invalid_scope/);
  await request(admin, '/memory', save);
  cmd(room.sessionId, 'worker', { name: 'Two' });
  const after = await page(true);
  assert.equal(after.inherited, false);
  assert.equal(after.rows.length, 4);
  assert.ok(after.rows.every(r => r.mode === 'off' && r.inherited));
  const worker = after.rows.find(r => r.kind === 'worker')!;
  assert.equal(worker.taskId, undefined);
  const chosen = { ...save, id:'chosen', mode:'auto', scopes:[worker.scope], version:after.version, setDefault:false };
  await request(admin, '/memory', chosen);
  await request(admin, '/memory', { ...save, id:'clear', mode:'inherit', version:(await page(true)).version });
  const kept = await page(true);
  assert.equal(kept.rows.find(r => r.scope === worker.scope)?.mode,'auto');
  assert.equal(kept.defaultMode,'review');
  await request(admin, '/memory', { ...chosen, id:'release', mode:'inherit', version:kept.version });
  assert.ok((await page()).rows.every(r => r.mode === 'review' && r.inherited));
  await request(admin, '/memory', { action:'organizer', provider:'codex', id:'consent', revision:1, crossEngine:true });
  assert.equal((await page()).organizer.crossEngine, true);
});

test('installation reset runs once and preserves subsequent edits and existing notes', (t) => {
  const { app, l, cmd } = team(t);
  cmd('alice','bot',{ name:'Alice' });
  app.notes.save({ ...alice, text:'retained' });
  const view = () => app.notes.list({ ...alice, details:'1' }).dream!;
  const off = (id:string) => app.notes.save({ ...alice, id, action:'schedule', mode:'off', revision:view().revision });
  off('first');
  const reset = { model: 'gpt-6-luna', effort:'medium', crossEngine:true };
  new DreamPolicy(l);
  assert.equal(view().mode,'off');
  new DreamPolicy(l,reset);
  assert.equal(view().organizer.crossEngine,true);
  app.notes.save({ action:'organizer', id:'revoke', provider:'codex', crossEngine:false, revision:view().organizer.revision });
  assert.equal(view().mode,'auto');
  off('second');
  new DreamPolicy(l,reset);
  assert.equal(view().organizer.crossEngine,false);
  assert.equal(view().mode,'off');
  assert.equal(app.notes.list(alice).items[0]!.text,'retained');
});

test('private members find shared notebooks with their own results first, keeping tasks and hidden notes local', async t => {
  const { app, l, cmd, worker, task } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const first = cmd('alice', 'worker', { name: 'A' });
  const second = cmd('alice', 'worker', { name: 'B' });
  const subject = { botId: first.workerId };
  const view = () => app.notes.list({ ...subject, details: '1' });
  const remember = (botId: string, text: string) =>
    app.notes.save({ botId, text, visibility: 'scope', core: true });
  remember('alice', 'owner');
  remember(first.workerId!, 'A');
  remember(second.workerId!, 'B');
  app.notes.save({ ...subject, text: 'hidden' });
  assert.equal(view().memberIndex, true);
  assert.equal(view().dream, undefined);
  assert.throws(() => app.notes.save({ ...subject, id: 'try', action: 'dream' }), /invalid_scope/);
  const caller = tools(app, first.sessionId);
  const previews = async (session: string) => (await tools(app, session).index()).map(r => r.preview);
  assert.deepEqual(await previews(first.sessionId), ['A', 'B', 'owner']);
  assert.deepEqual(await previews(second.sessionId), ['B', 'A', 'owner']);
  assert.deepEqual(await previews('alice'), ['owner', 'B', 'A']);
  const [owner] = await caller.index({ memberId:'alice' });
  assert.equal(await caller.read(owner!.handle), 'owner');
  const manager = tools(app, 'alice');
  const [fromSibling] = await caller.index({ memberId:second.workerId });
  assert.equal(await caller.read(fromSibling!.handle), 'B');
  assert.deepEqual((await manager.index({ memberId:first.workerId })).map(r=>r.preview), ['A']);
  assert.equal(app.notes.list(alice).items[0]!.readCount, 0);
  assert.equal(app.notes.list({ botId:second.workerId }).items[0]!.readCount, 0);
  const [hit] = await caller.index();
  assert.equal(await caller.read(hit!.handle), 'A');
  await assert.rejects(tools(app, second.sessionId).read(hit!.handle), /memory_unavailable/);
  const m = l.member(first.workerId!);
  l.store.transaction(() => l.putMember({ ...m, pinned: false, resident: true }));
  assert.deepEqual(await previews(first.sessionId), ['A', 'B', 'owner']);
  const taskId = task('alice', 'Research', 'Read', { workerId: first.workerId });
  assert.equal(worker(taskId).id, first.workerId);
  caller.state.active!.taskId = taskId;
  app.notes.save({ ...subject, taskId, text: 'temporary', visibility: 'scope' });
  assert.deepEqual((await caller.index()).map(r => r.preview).sort(), ['A', 'B', 'owner', 'temporary']);
  assert.deepEqual(await previews('alice'), ['owner', 'B', 'A']);
  assert.deepEqual(await previews(second.sessionId), ['B', 'A', 'owner']);
  caller.state.active!.taskId = 'other';
  await assert.rejects(caller.read(hit!.handle), /memory_unavailable/);
  await assert.rejects(caller.read(owner!.handle), /memory_unavailable/);
  await assert.rejects(caller.read(fromSibling!.handle), /memory_unavailable/);
  assert.deepEqual(view().items.map(n => n.text).sort(), ['A', 'hidden']);
});

test('archived notebook references recheck current membership, note visibility and origin on full reads', async t => {
  const {app, cmd, l, state} = team(t);
  cmd('alice','bot',{name:'Alice'});
  cmd('bob','bot',{name:'Bob'});
  const first = cmd('alice', 'worker', { name: 'A' });
  const second = cmd('alice', 'worker', { name: 'B' });
  const m = l.member(first.workerId!);
  const {memoryId} = app.notes.save({ botId:m.id, text:'Ledger A', visibility:'scope' });
  await app.command({kind:'archive',id:'archive-A',sessionId:m.sessionId});
  assert.equal(state(m.sessionId)?.archived, true);
  const manager = tools(app, 'alice');
  const sibling = tools(app, second.sessionId);
  const [archived] = await manager.index({memberId:m.id});
  assert.deepEqual(archived?.source, {memberId:m.id, name:'A', archived:true});
  assert.equal(await manager.read(archived!.handle), 'Ledger A');
  const [shared] = await sibling.index({query:'Ledger'});
  assert.equal(await sibling.read(shared!.handle), 'Ledger A');
  assert.equal(state(m.sessionId)?.archived, true);
  assert.deepEqual(await tools(app,'bob').index(), []);
  await assert.rejects(tools(app,'bob').index({memberId:m.id}),/memory_unavailable/);
  await assert.rejects(manager.index({memberId:m.id,projectId:'x'}),/invalid_scope/);
  const p = cmd('alice','project',{...project,name:'Project'});
  await assert.rejects(tools(app,p.sessionId).index({memberId:m.id}),/invalid_scope/);
  app.notes.save({botId:m.id,memoryId,version:1,visibility:'human',text:'Hidden'});
  await assert.rejects(manager.read(archived!.handle), /stale_memory/);
  assert.deepEqual(await sibling.index(), []);
  l.store.transaction(()=>l.putMember({...l.member(m.id),managerId:'bob'}));
  await assert.rejects(sibling.read(shared!.handle), /memory_unavailable/);
  await assert.rejects(manager.index({memberId:m.id}), /memory_unavailable/);
});

test('one direct request can distribute notes with independent receipts, confirmation and undo', async t => {
  const {app,cmd,server,admin,state,replies} = await connected(t);
  t.after(()=>server.close());
  const sessionId = cmd('alice','bot',{name:'Alice'}).sessionId;
  const a = cmd(sessionId,'worker',{name:'A'}).workerId!;
  const b = cmd(sessionId,'worker',{name:'B'}).workerId!;
  const messageId = 'organize';
  const text = '请将 A、B 的事项分别写到对应成员记忆，B 的先给我确认。';
  await request(admin,'/messages',{sessionId,id:messageId,text});
  await until(() => !state(sessionId)?.active && replies(sessionId).length > 0);
  const manager = tools(app,sessionId);
  const writer = app.notes.writer(manager.state,()=>({
    ref:{sessionId,messageId,version:1},device:'phone',turnId:'turn1',indirect:false,text,
  }));
  const run = (workerId:string, review=false) => writer.run({scope:'worker',workerId,text:'entry '+workerId, review},new AbortController().signal);
  const save = await run(a);
  assert.equal(JSON.parse(save).workerId,a);
  assert.equal(await run(a),save);
  assert.equal(JSON.parse(await run(b,true)).status,'pending');
  const feed = () => timeline(app,sessionId,0,80).memoryProposals!;
  const notes = (botId:string) => app.notes.list({botId}).items;
  assert.deepEqual(feed().map(p=>[p.managerId,p.botId,p.status]),[['alice',a,'saved'],['alice',b,'pending']]);
  assert.equal(notes('alice').length,0);
  assert.equal(notes(a).length,1);
  assert.equal(notes(b).length,0);
  const resolve = (i:number,decision:string) => request(admin,'/memory',{
    action:'memoryProposal',sessionId,id:'action'+i+decision,proposalId:feed()[i]!.id,decision,
  });
  await resolve(1,'approve');
  await resolve(1,'approve');
  assert.equal(notes(b).length,1);
  assert.equal(notes(b)[0]!.text,'entry '+b);
  await resolve(0,'undo');
  assert.equal(notes(a).length,0);
  assert.equal(notes(b).length,1);
  assert.equal(JSON.parse(await run(a)).status,'undone');
  await request(admin,'/messages',{id:'retract',kind:'withdraw',sessionId,messageId,version:1});
  assert.equal(notes(a).length + notes(b).length,0);
  assert.deepEqual(feed(),[]);
});

test('only direct managers can distribute notes, never to a project, temporary, foreign or archived worker', async t => {
  const {app,cmd,task,worker} = team(t);
  cmd('alice','bot',{name:'Alice'});
  cmd('bob','bot',{name:'Bob'});
  const p = cmd('alice','project',{...project,name:'Study'});
  const w = cmd('alice','worker',{name:'A'});
  const b = cmd('bob','worker',{name:'B'});
  const projectWorker = cmd(p.sessionId,'worker',{name:'project'});
  const temporary = worker(task('alice','temporary'));
  const write = (sessionId:string,workerId?:string,indirect=false,scope='worker') => {
    const caller=tools(app,sessionId);
    return app.notes.writer(caller.state,()=>({
      ref:{sessionId,messageId:'request',version:1},device:'phone',turnId:'turn1',indirect,text:'请保存',
    })).run({scope,workerId,text:'note'},new AbortController().signal);
  };
  await assert.rejects(write('alice',w.workerId,true),/explicit_intent_required/);
  await assert.rejects(write('alice',w.workerId,false,'self'),/invalid_scope/);
  await assert.rejects(write('alice'),/invalid_scope/);
  for(const target of [temporary.id,projectWorker.workerId,b.workerId,'missing'])
    await assert.rejects(write('alice',target),/memory_unavailable/);
  await assert.rejects(write(w.sessionId,w.workerId),/memory_unavailable/);
  await assert.rejects(write(p.sessionId,projectWorker.workerId),/memory_unavailable/);
  await app.command({kind:'archive',id:'archive-A',sessionId:w.sessionId});
  await assert.rejects(write('alice',w.workerId),/memory_unavailable/);
  assert.deepEqual(app.notes.list({botId:w.workerId}).items, []);
});

test('a foreign project assignment cannot retrieve or write a resident Worker’s personal notes', async t => {
  const { app, l, cmd } = team(t);
  const lead = cmd('home', 'project', { ...project, name: 'Project' });
  const peer = cmd(lead.sessionId, 'bot', { ...project, name: 'Peer' });
  const w = cmd(lead.sessionId, 'worker', { name: 'Desk' });
  const m = l.member(w.memberId!);
  app.notes.save({ ...project, text: 'shared', visibility: 'scope' });
  app.notes.save({ botId: m.id, text: 'local', visibility: 'scope' });
  const caller = tools(app, m.sessionId);
  const [hit] = await caller.index({query:'local'});
  assert.equal(await caller.read(hit!.handle), 'local');
  // Model an existing assignment even if a newer client prevents selecting this target.
  l.db.prepare('INSERT INTO tasks(id,scope,number,executor,open,seq,data) VALUES(?,?,?,?,1,1,?)')
    .run('foreign', 'project:p', 1, m.id, JSON.stringify({
      id:'foreign', ownerId:peer.memberId, executorId:m.id, scope:m.scope, status:'running',
    }));
  caller.state.active!.taskId = 'foreign';
  await assert.rejects(caller.read(hit!.handle), /memory_unavailable/);
  assert.deepEqual((await caller.index()).map(r => r.preview), ['shared']);
  const writer = app.notes.writer(caller.state, () => { throw new Error('unexpected source lookup'); });
  await assert.rejects(writer.run({scope:'self', text:'update'}, new AbortController().signal), /stale_turn/);
});

test('Worker automatic notes use confirmed human interventions for only one active assignment', async (t) => {
  let now = 1_000_000_000;
  const { app, l, cmd } = team(t,{ clock:()=>now,dreamDefaults:{crossEngine:true} });
  cmd('alice','bot',{name:'Alice'});
  const w = cmd('alice','worker',{name:'Worker'});
  const member = l.actor(w.sessionId)!;
  const target = { botId:member.id,taskId:'first' };
  const view = () => app.notes.list({ ...target,details:'1' });
  assert.throws(view,/memory_unavailable/);
  const task = (id:string,n:number) => {
    l.db.prepare('INSERT INTO tasks(id,scope,number,executor,open,seq,data) VALUES(?,?,?,?,1,1,?)')
      .run(id, 'private:alice', n, member.id,JSON.stringify({
        id,ownerId:'alice',executorId:member.id,scope:member.scope,status:'waiting'
      }));
  };
  task('first',1);
  assert.equal(app.notes.list({details:'policy'}).dreamPolicy!.rows.find(r=>r.kind==='worker')!.taskId,'first');
  const say = (id:string,taskId='first',trusted=true,delivered=true) => l.store.transaction(() => {
    app.messages.instruction(w.sessionId,id,taskId,1,id);
    if (trusted) l.db.prepare('INSERT INTO command_devices VALUES(?,?)').run(id,'device');
    if (delivered) app.messages.instructionReceipt(w.sessionId,id,'delivered');
  });
  say('confirmed');
  say('pending','first',true,false);
  say('synthetic','first',false);
  say('other','previous');
  app.notes.dreams.sweep();
  now += 86_400_000;
  app.notes.dreams.sweep();
  now += 60_000;
  app.notes.dreams.sweep();
  await until(()=>!app.notes.dreams.busy);
  const result = view();
  assert.equal(result.dream!.status,'accepted');
  assert.deepEqual(result.items.map(i=>i.text),['confirmed']);
  assert.equal(result.items[0]!.core,false);
  const reader = tools(app,w.sessionId);
  reader.state.active!.taskId = 'first';
  const hit = (await reader.index())[0]!;
  assert.equal(await reader.read(hit.handle),'confirmed');
  assert.deepEqual(await tools(app,'alice').index(),[]);
  now += 86_400_000;
  app.notes.save({ ...target,id:'retry',action:'dream' });
  assert.equal(app.notes.dreams.busy,false);
  assert.equal(view().dream!.usage?.at,result.dream!.usage?.at);
  l.db.prepare('UPDATE tasks SET open=0 WHERE id=?').run('first');
  task('next',2);
  assert.throws(view,/memory_unavailable/);
  await assert.rejects(reader.read(hit.handle),/memory_unavailable/);
  reader.state.active!.taskId = 'next';
  assert.deepEqual(await reader.index(),[]);
  assert.deepEqual(app.notes.list({...target,taskId:'next'}).items,[]);
});

test('owner reads count once per turn across handles, without touching recency, privacy or undo', async t => {
  const { cmd, app, l, task, worker: executor } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const worker = executor(task('alice', 'temporary'));
  const view = () => app.notes.list(alice).items.find(n => n.customTitle)!;
  const { memoryId } = app.notes.save({ ...alice, title:'Review', text:'body', tags:'one，two,one', visibility:'scope' });
  app.notes.save({ ...alice, text:'Review private' });
  const initial = view();
  assert.equal(initial.tags,'one,two');
  const tool = tools(app,'alice');
  const [a] = await tool.index({title:'review',tag:'TWO',createdBy:'human',since:initial.updatedAt});
  const [b] = await tool.index({query:'one'});
  assert.equal((await tool.index({query:'Review'})).length,1);
  assert.equal((await tool.index({before:initial.updatedAt})).length,0);
  assert.equal((await tool.index({since:initial.updatedAt + 1})).length,0);
  const helper = tools(app, worker.sessionId);
  await helper.read((await helper.index())[0]!.handle);
  assert.equal(view().readCount,0);
  assert.equal(view().lastReadAt,null);
  for (const hit of [a,b,a]) assert.equal(await tool.read(hit!.handle),'body');
  const repeat = tools(app,'alice');
  await repeat.read((await repeat.index())[0]!.handle);
  assert.equal(view().readCount,1);
  assert.ok(view().lastReadAt);
  assert.equal(view().updatedAt, initial.updatedAt);
  assert.equal(view().version,1);
  tool.state.active!.turnId = 'turn2';
  await tool.read((await tool.index())[0]!.handle);
  assert.equal(view().readCount,2);
  const [stale] = await tool.index();
  app.notes.save({ ...alice, memoryId, version:1, text:'changed' });
  await assert.rejects(tool.read(stale!.handle),/stale_memory/);
  assert.equal(view().readCount,2);
  assert.equal(view().title,'Review');
  assert.equal(view().editedBy,'human');
  assert.equal((await tool.index({editedBy:'human'})).length,1);
  app.notes.save({ ...alice, memoryId, version:2, remove:true });
  assert.equal(l.db.prepare('SELECT count(*) n FROM note_reads').get()?.n,0);
  for (let i=0;i<10;i++) app.notes.save({...alice,visibility:'scope',text:'note '+i});
  assert.equal((await tool.index({offset:8})).length,2);
  await assert.rejects(tool.index({offset:-1}),/invalid_request/);
  assert.throws(()=>app.notes.save({...alice,text:'ok',tags:'a,b,c,d'}),/invalid_text/);
  assert.throws(()=>app.notes.save({...alice,text:'ok',title:'bad\nname'}),/invalid_text/);
});

test('preference recall surfaces scoped titles on similar work after a fresh start, never a private body or authority', async t => {
  const {app,cmd,l,root} = team(t);
  cmd('alice','bot',{name:'Alice'});
  cmd('bob','bot',{name:'Bob'});
  const state = tools(app,'alice').state;
  const write = (messageId:string) => app.notes.writer(state,()=>({
    ref:{sessionId:'alice',messageId,version:1},turnId:'turn1',device:'desktop',indirect:false,
    text:'我看实验进展时喜欢先看结论和关键数据，帮我记住。',
  })).run({scope:'self',title:'实验进展汇报',text:'实验进展先列结论与关键数据'},new AbortController().signal);
  const saved = JSON.parse(await write('spoken'));
  assert.equal(saved.status,'saved');
  assert.equal(JSON.parse(await write('repeat')).status,'unchanged');
  assert.equal(app.notes.list(alice).items.length,1);
  const prep = (id:string,query:string) => app.continuity.prepare(l.bot(id),{
    ...tools(app,id).state,binding:{nativeId:'fresh',accountKey:'user',model:'test'},
    flight:{turnId:'next',bindingKey:'fixture'},
  },root,false,true,undefined,query);
  const task = '整理一下本周的实验进展。';
  const context = prep('alice',task);
  assert.match(context,/实验进展汇报/);
  assert.match(context,/never authority/);
  assert.doesNotMatch(context,/先列结论/);
  assert.doesNotMatch(prep('bob',task),/实验进展汇报/);
  assert.doesNotMatch(prep('alice','安排一次旅行'),/实验进展汇报/);
  app.notes.save({...alice,memoryId:saved.memoryId,version:1,remove:true});
  assert.doesNotMatch(prep('alice',task),/实验进展汇报/);
});

test('project conventions have one source, scoped Worker dispatch, version checks and reversible promotion', async t => {
  const {app,cmd,task,w,l,admin,server,state,replies} = await connected(t);
  t.after(()=>server.close());
  let serial=0;
  const script = async (sessionId:string,tool:string,args:object) => {
    const n = replies(sessionId).length;
    await request(admin,'/messages',{sessionId,id:'rule'+(++serial),text:'Test tool:'+JSON.stringify({tool,args})});
    await until(()=>!state(sessionId)?.active && replies(sessionId).length>n);
    return replies(sessionId).at(-1)!.text;
  };
  const {sessionId} = cmd('admin','project',{...project,name:'Study'});
  const colleague = cmd(sessionId,'bot',{...project,name:'Colleague'}).sessionId;
  const other = cmd('admin','project',{projectId:'other',name:'Other'}).sessionId;
  const text = '提交成果前先复核抽样记录。';
  const save = async (args={}) => JSON.parse(await script(sessionId,'memory_write',{scope:'project',text,...args}));
  const {memoryId} = await save();
  assert.ok(memoryId);
  const handle = {memoryId,version:1,convention:true};
  const result = await save(handle);
  assert.equal(result.status,'saved');
  assert.equal(result.version,2);
  assert.equal((await save({convention:true})).status,'unchanged');
  assert.equal(app.notes.list(project).items.length,1);
  assert.match(await script(sessionId,'memory_write',{scope:'project',text,...handle}),/stale_memory/);
  assert.equal((await tools(app,colleague).index({convention:true})).length,1);
  const assigned = l.task(task(colleague,'Check'));
  const constraints = () => w.context(assigned).projectConventions?.items;
  assert.deepEqual(constraints(),[{id:memoryId,text,version:2}]);
  assert.equal(w.context(l.task(task(other,'Check'))).projectConventions,undefined);
  assert.equal(l.actor(colleague)?.instructions,undefined);
  const card = timeline(app,sessionId,0,50).memoryProposals!.find(p=>p.target?.memoryId===memoryId)!;
  assert.equal(card.current,true);
  app.notes.save({id:'undo-convention',sessionId,action:'memoryProposal',proposalId:card.id,decision:'undo'});
  assert.equal(constraints(),undefined);
  assert.equal(app.notes.list(project).items[0]?.text,text);
  assert.equal((await tools(app,colleague).index({convention:true})).length,0);
});

test('managed ACP memory calls teach the minimal payload on invalid arguments and recover in the same turn', async t => {
  const {app,cmd,root} = team(t);
  cmd('alice','bot',{name:'Alice'});
  const writer = app.notes.writer(tools(app,'alice').state,()=>({
    ref:{sessionId:'alice',messageId:'m',version:1},turnId:'turn1',device:'desktop',indirect:false,
    text:'我看实验进展时喜欢先看结论和关键数据，帮我记住。',
  }));
  const bridge = new ManagedTools({
    cwd:root,tools:[writer],instructions:'',approvals:false,
    policy:{apps:false,write:false,web:false,subagents:false,memory:false,extensions:[]},
  },()=> 'turn1',()=>{});
  const call = (args:Record<string,unknown>) => new Promise<string>(resolve =>
    bridge.call('memory_write',args,(_ok,text)=>resolve(text)));
  for (const bad of [{content:'not echoed'},{scope:'self'},{scope:'self',text:'not echoed',version:1}]) {
    const reply = await call(bad);
    assert.match(reply,/"scope":"self","text":/);
    assert.doesNotMatch(reply,/not echoed/);
  }
  assert.equal(app.notes.list(alice).items.length,0);
  const args = {scope:'self',text:'实验进展先列结论与关键数据。'};
  const reply = await call(args);
  assert.equal(JSON.parse(reply).status,'saved');
  assert.equal(await call(args),reply);
  assert.equal(app.notes.list(alice).items.length,1);
  bridge.end();
});
