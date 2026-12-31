import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from './connected.ts';
import { workspace, timeline } from '../src/workspace.ts';
import { until } from './util.ts';

test('manual unread is one shared mark, scoped to a Bot and cleared only by a matching visit', async t => {
  const { app, admin, pair, server, w, cmd, l } = await connected(t);
  t.after(() => server.close());
  w.register('anna', 'Anna');
  const { c, id } = await pair('ios');
  const mark = async (peer: typeof c) => {
    const home = await request<ReturnType<typeof workspace>>(peer, '/workspace');
    assert.ok(home.conversationUnread);
    const member = home.members.find(m => m.sessionId === 'anna')!;
    return 'unreadMark' in member ? member.unreadMark : undefined;
  };
  const first = { id: 'firstMark', kind: 'markConversationUnread', sessionId: 'anna' };
  const second = { ...first, id: 'secondMark' };
  await request(c, '/work', first);
  assert.equal(await mark(admin), first.id);
  await request(admin, '/work', second);
  await request(c, '/work', first); // Lost acknowledgement, same operation.
  const clear = { id: 'olderVisit', kind: 'clearUnreadMark', sessionId: 'anna', mark: first.id };
  await request(c, '/work', clear);
  assert.equal(await mark(c), second.id);
  assert.equal(await mark(admin), second.id);
  assert.ok(!('unreadMark' in l.profile(l.member('anna'))));
  assert.equal(app.inbox.page(id).items.length, 0);
  assert.equal(app.messages.page('anna').messages.length, 0);
  await request(c, '/work', { ...clear, id: 'visit', mark: second.id });
  await request(admin, '/work', second);
  assert.equal(await mark(admin), undefined);
  const worker = cmd('anna', 'worker', { name: 'Reader' });
  assert.throws(() => cmd(worker.sessionId, first.kind), /invalid_member/);
  cmd('solo', 'chat', { name: 'Solo' });
  assert.throws(() => cmd('solo', first.kind), /bot_required/);
});

test('desktop quick chats stay outside the work directory and switch only to supported models at idle', async (t) => {
  const { app, admin, server } = await connected(t);
  t.after(() => server.close());
  const chat = { sessionId: 'quick', name: 'Chat', kind: 'chat', id: 'newchat' };
  await request(admin, '/work', chat);
  const l = app.work.ledger;
  app.work.register('teamlead');
  assert.ok(!app.work.desk('teamlead').directory.bots.some((m) => m.id === 'quick'));
  assert.throws(() => app.work.desk('quick'), /bot_required/);
  const choice = { kind: 'model', id: 'select', sessionId: 'quick', model: 'large', effort: 'low' };
  await request(admin, '/engine');
  const project = {
    kind: 'project',
    id: 'try',
    sessionId: 'home',
    projectId: 'test',
    name: 'Research',
    coordinator: { model: 'large', effort: 'low' },
    team: [{ name: 'reviewer', model: 'bogus' }],
  };
  await assert.rejects(request(admin, '/work', project), /unknown_model/);
  assert.equal(workspace(app).projects.length, 0);
  await request(admin, '/work', { ...project, id: 'real', team: [{ name: 'reviewer', model: 'large' }] });
  const group = workspace(app).members.filter((m) => m.scope.id === 'test');
  assert.equal(group.length, 2);
  assert.ok(group.every((m) => 'model' in m && m.model === 'large'));
  await assert.rejects(request(admin, '/work', { ...choice, id: 'bad', model: 'none' }), /unknown_model/);
  await assert.rejects(
    request(admin, '/work', { ...choice, id: 'bad2', effort: 'wrong' }),
    /unsupported_effort/,
  );
  await request(admin, '/work', choice);
  assert.equal(l.member('quick').model, 'large');
  const send = async (id: string, expected: string) => {
    await app.command({ id, sessionId: 'quick', kind: 'message', text: 'check-config' });
    await until(
      () => timeline(app, 'quick', 0, 30).messages.at(-1)?.text === expected && !l.state('quick')?.active,
    );
  };
  await send('test_a', 'large/low/large');
  const native = l.state('quick')?.binding?.nativeId;
  await request(admin, '/work', { ...choice, id: 'reset', model: null, effort: null });
  await send('test_b', 'small/default/default');
  assert.ok(native && native === l.state('quick')?.binding?.nativeId);
  await app.command({ id: 'done_chat', kind: 'archive', sessionId: 'quick' });
  assert.equal(l.state('quick')?.archived, true);
});

test('desktop can retire an unused worker and list and cancel scheduled follow-ups', async (t) => {
  const { app, server } = await connected(t);
  t.after(() => server.close());
  app.work.register('first');
  const w = app.work.command({ kind: 'worker', id: 'idle', sessionId: 'first', name: 'Idle' });
  await app.command({ kind: 'archive', sessionId: w.sessionId, id: 'hide' });
  assert.equal(workspace(app).members.find((m) => m.id === w.memberId)?.archived, true);
  const timer = app.work.board.command({
    kind: 'remind',
    id: 'alarm',
    sessionId: 'first',
    at: Date.now() + 60000,
    text: 'contact',
  });
  assert.equal(workspace(app).reminders[0]?.text, 'contact');
  app.work.board.command({
    kind: 'cancelReminder',
    id: 'stop',
    sessionId: 'first',
    reminderId: timer.reminderId,
  });
  assert.deepEqual(workspace(app).reminders, []);
});

test('paired human directory includes unloaded teams, atomic templates, and profile changes without starting a model', async (t) => {
  const { app, admin, pair, server } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  const directory = () => request<ReturnType<typeof workspace>>(c, '/workspace');
  const template = {
    id: 'one',
    kind: 'project',
    sessionId: 'home',
    projectId: 'sample',
    name: 'Research',
    icon: 'lab',
    color: '#225577',
    coordinatorName: 'Alice',
    coordinator: { pet: { kind: 'cat', color: '#ad7242' } },
    team: [{ name: 'Bob', title: '分析', instructions: 'Check the samples.' }],
  };
  await assert.rejects(request(c, '/work', { ...template, team: [...template.team, { name: '' }] }));
  assert.deepEqual((await directory()).members, []);
  const result = await request<{ sessionId: string }>(c, '/work', template);
  assert.deepEqual(await request(c, '/work', template), result);
  const { members, projects, sessions } = await directory();
  assert.equal(sessions.length, 0);
  assert.equal(projects[0]?.name, 'Research');
  assert.equal(members.length, 2);
  const bob = members[1]!;
  assert.equal('instructions' in bob && bob.instructions, 'Check the samples.');
  assert.ok(!JSON.stringify(app.work.desk(members[0]!.id)).includes('Check the samples.'));
  const change = { kind: 'projectSettings', id: 'proj', name: '新名字' };
  await assert.rejects(request(c, '/work', { ...change, sessionId: bob.sessionId }), /coordinator_required/);
  await request(c, '/work', { ...change, sessionId: result.sessionId });
  await request(c, '/work', {
    id: 'modify',
    sessionId: bob.sessionId,
    kind: 'profile',
    name: 'Robert',
    title: '统计',
  });
  const fresh = await directory();
  assert.equal(fresh.projects[0]?.name, '新名字');
  assert.equal(fresh.projects[0]?.color, template.color);
  assert.equal(fresh.members[1]?.name, 'Robert');
  assert.equal(fresh.members[1]?.sessionId, bob.sessionId);
  assert.equal(fresh.sessions.length, 0);
  await assert.rejects(request(admin, '/workspace', undefined, true), /unauthorized/);
});

test('history loads newest visible versions first, and search never reveals superseded text', async (t) => {
  const { app, admin, server, cmd, chat, replies } = await connected(t);
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice' });
  await chat('alice', 'simple');
  await until(
    () => replies('alice').length > 0 && !app.snapshot().sessions.find((m) => m.id === 'alice')?.active,
  );
  await app.command({ id: 'pause', sessionId: 'alice', kind: 'pause' });
  await chat('alice', 'secret-draft', 'original');
  await app.command({
    id: 'edited',
    kind: 'edit',
    sessionId: 'alice',
    messageId: 'original',
    version: 1,
    text: 'Current draft',
  });
  await chat('alice', 'another');
  const read = (before = 0) =>
    request<ReturnType<typeof timeline>>(admin, '/timeline?sessionId=alice&limit=2&before=' + before);
  const newest = await read();
  assert.equal(newest.more, true);
  assert.deepEqual(
    newest.messages.map((m) => m.text),
    ['Current draft', 'another'],
  );
  const older = await read(newest.after);
  assert.ok(older.messages.every((m) => m.seq < newest.after));
  assert.equal(older.more, false);
  const find = (text: string) => request<{ items: { messageId: string }[] }>(admin, '/search', { text });
  assert.equal((await find('secret-draft')).items.length, 0);
  assert.equal((await find('current')).items[0]?.messageId, 'original');
  const scoped = (text:string) => request<{items:{messageId:string}[]}>(admin,'/search',{text,sessionId:'alice'});
  assert.equal((await scoped('secret-draft')).items.length,0);
  assert.equal((await scoped('current')).items[0]?.messageId,'original');
  await app.command({
    id: 'remove',
    kind: 'withdraw',
    sessionId: 'alice',
    messageId: 'original',
    version: 2,
  });
  assert.equal((await find('current')).items.length, 0);
  assert.ok(!JSON.stringify(await read()).includes('Current draft'));
  assert.equal((await scoped('current')).items.length,0);
  await assert.rejects(read(9999), /invalid_cursor/);
});

test('a paired pet edit crosses project and Worker inheritance without changing authority or task tools', async (t) => {
  const { cmd, l, pair, server } = await connected(t);
  t.after(() => server.close());
  const desktop = await pair('windows');
  const phone = await pair('android');
  const directory = () => request<ReturnType<typeof workspace>>(phone.c, '/workspace');
  const original = { kind: 'rabbit', color: '#a4D3d8' };
  cmd('assistant', 'bot', { name: 'Alice', pet: original });
  cmd('home', 'project', { projectId: 'study', name: 'Study' });
  const joined = cmd('assistant', 'access', { projectId: 'study', mode: 'join' });
  const delegate = l.member(joined.memberId!);
  const child = cmd(delegate.sessionId, 'worker', { name: 'Review', tool: 'book' });
  const profile = () => l.profile(l.member(child.workerId!));
  const before = await directory();
  assert.equal(before.petAccessories, true);
  assert.equal(before.petItemColors, true);
  assert.deepEqual(profile().pet, original);
  const flower = { kind: 'bear', color: '#6EC8C5', item: 'bloom' };
  const update = (id: string, pet: unknown, sessionId = 'assistant') =>
    request(desktop.c, '/work', { id, sessionId, kind: 'profile', pet });
  const tinted = { ...flower, itemColor: '#C36792' };
  await update('apply', tinted);
  const changed = await directory();
  for (const id of [delegate.id, child.workerId]) {
    assert.deepEqual(changed.members.find((m) => m.id === id)?.pet, tinted);
  }
  const override = { ...flower, item: 'none' };
  await update('override', override, child.sessionId);
  await update('edit', { ...flower, item: 'star', itemFollow: true });
  assert.deepEqual(profile().pet, override);
  assert.equal(profile().inherits, false);
  await update('restore', null, child.sessionId);
  assert.deepEqual(profile().pet, { ...flower, item: 'star', itemFollow: true });
  assert.equal(profile().inherits, true);
  assert.equal(profile().displayTool, 'book');
  assert.equal(profile().creatorId, delegate.id);
  await assert.rejects(update('unknown', { ...flower, item: 'wrench' }), /invalid_option/);
  await assert.rejects(update('badColor', { ...flower, color: 'red' }), /invalid_appearance/);
  await assert.rejects(update('badName', { ...flower, name: 'private' }), /unknown_field/);
  assert.deepEqual((await directory()).members.find((m) => m.id === child.workerId)?.pet, {
    ...flower,
    item: 'star',
    itemFollow: true,
  });
  assert.deepEqual((await directory()).sessions, before.sessions);
});

test('conversation search scopes before limiting and pages by visible message sequence',async t=>{
  const {app,server,admin,cmd,chat}=await connected(t);
  t.after(()=>server.close());
  for (const id of ['anna','bruno']) {
    cmd(id,'bot',{name:id});
    await chat(id,'start');
    await until(()=>!app.snapshot().sessions.find(m=>m.id===id)?.active);
    await app.command({id:'pause-'+id,sessionId:id,kind:'pause'});
    for(let n=0;n<61;n++) await chat(id,'needle '+n,id+n);
  }
  const read=(params:object)=>request<{items:{sessionId:string;messageId:string}[];nextBefore?:number}>(
    admin,'/search',{text:'needle',...params});
  const global=await read({});
  assert.equal(global.items.length,60);
  assert.ok(global.items.every(m=>m.sessionId==='bruno'));
  const first=await read({sessionId:'anna'});
  assert.equal(first.items.length,60);
  assert.ok(first.items.every(m=>m.sessionId==='anna'));
  assert.ok(first.nextBefore);
  const last=await read({sessionId:'anna',before:first.nextBefore});
  assert.deepEqual(last.items.map(m=>m.messageId),['anna0']);
  assert.equal(last.nextBefore,undefined);
  await assert.rejects(read({sessionId:''}),/invalid_id/);
  await assert.rejects(read({sessionId:'anna',before:-1}),/invalid_cursor/);
});
