import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { workTools } from '../src/work/tools.ts';
import { team } from './team.ts';
import { until } from './util.ts';

function setup(t: TestContext, clock: () => number = Date.now, options?: Parameters<typeof team>[1]) {
  const suite = team(t, { ...options, clock });
  const { cmd, w, l } = suite;
  const projectId = 'lab';
  const alice = cmd('admin', 'project', { projectId, name: 'Lab', coordinatorName: 'Alice' }).sessionId;
  const bob = cmd(alice, 'bot', { projectId, name: 'Bob' }).sessionId;
  const carol = cmd(alice, 'bot', { projectId, name: 'Carol' }).sessionId;
  const board = w.board;
  let serial = 0;
  const member = (sid: string) => l.actor(sid)!.id;
  const send = (sessionId: string, kind: string, fields: Record<string, unknown> = {}) =>
    board.command({ sessionId, kind, id: 'test' + ++serial, ...fields });
  const subscribe = (sid: string, fields: Record<string, unknown>) =>
    send(sid, 'subscribe', { create: true, mode: 'always', ...fields }).subscriptionId!;
  const page = () => {
    const result = board.page(member(alice), projectId);
    assert.ok(result.rules && result.incidents);
    return { ...result, rules: result.rules, incidents: result.incidents };
  };
  const active = (id: string) => page().rules.find((r) => r.id === id)?.active;
  const inbox = (sid: string) => board.inbox(member(sid)).items;
  return { ...suite, alice, bob, carol, member, send, subscribe, page, active, inbox };
}

test('an exception can reach a specialist even when addressed to another Bot, without duplicate wakes', async (t) => {
  const { alice, bob, carol, subscribe, member, send, inbox, page, replies } = setup(t);
  const rule = {
    types: ['exception'],
    tags: ['GPU'],
    urgency: 'soon',
    importance: 'important',
    condition: 'blocked',
    needs: ['help'],
    role: 'lead',
    author: 'user',
  };
  subscribe(bob, rule);
  subscribe(bob, { ...rule, role: 'assist', tags: ['磁盘'] });
  const attributes = {
    category: 'exception',
    urgency: 'urgent',
    importance: 'critical',
    needs: ['help', 'review'],
    condition: 'blocked',
    tags: ['#gpu', '磁盘', 'ＧＰＵ'],
  };
  send(alice, 'post', { text: 'ordinary post', mentions: [member(carol)] });
  send(alice, 'post', { text: 'no match', attributes: { ...attributes, urgency: 'normal' } });
  assert.equal(inbox(bob).length, 0);
  const first = send(alice, 'post', { text: 'disk full', attributes, mentions: [member(carol)] }).post!;
  await until(() => replies(bob).length === 1 && replies(carol).length === 2);
  assert.equal(inbox(bob).length, 1);
  assert.equal(inbox(bob)[0]?.source, 'subscription');
  assert.equal(page().incidents.find((i) => i.id === first.messageId)?.leadId, member(bob));
  assert.equal(page().tags.length, 2);
  assert.equal(page().items.at(-1)?.attributes?.tags?.length, 2);
  send(alice, 'post', { text: 'second disk full', attributes, mentions: [member(bob), member(bob)] });
  await until(() => replies(bob).length === 2);
  assert.equal(inbox(bob).filter((n) => n.source === 'mention').length, 1);
  assert.equal(inbox(bob).length, 2);
});

test('legacy preferences coexist with new rules, while only the user controls a manual rule', async (t) => {
  const { alice, bob, member, send, subscribe, script, page, inbox, active } = setup(t);
  send(bob, 'subscribe', { mode: 'always', types: ['message'], wake: false });
  const ruleId = subscribe(bob, {
    types: ['risk'],
    purpose: 'watch storage',
    instructions: 'private-operating-notes',
    wake: false,
  });
  assert.ok(page().rules.some((r) => r.memberId === member(bob) && r.legacy));
  const listed = await script(alice, 'board_directory', {});
  assert.match(listed, /watch storage/);
  assert.doesNotMatch(listed, /private-operating-notes/);
  assert.doesNotMatch(await script(alice, 'board_read', {}), /private-operating-notes/);
  const edit = { ruleId, mode: 'off', types: ['risk'] };
  assert.match(await script(bob, 'board_subscribe', { ...edit, key: 'override' }), /human_preference/);
  assert.ok(active(ruleId));
  const stopped = send(bob, 'subscribe', edit);
  assert.equal(active(stopped.subscriptionId!), false);
  send(alice, 'post', { text: 'ordinary post' });
  assert.equal(inbox(bob).at(-1)?.state, 'recorded');
});

test('tag aliases remain valid for one-shot rules and expiring a rule does not suppress a direct request', async (t) => {
  let now = Date.now();
  const { alice, bob, subscribe, active, send, inbox, replies, member } = setup(t, () => now);
  send(alice, 'post', { text: 'existing tag', attributes: { tags: ['GPU'] } });
  const once = subscribe(bob, { types: ['progress'], mode: 'once', tags: ['gpu'], wake: false });
  send(alice, 'tag', { action: 'rename', name: 'GPU', target: '加速卡' });
  send(alice, 'post', { text: 'unrelated', attributes: { category: 'progress', tags: ['disk'] } });
  assert.ok(active(once));
  for (const text of ['one', 'two'])
    send(alice, 'post', { text, attributes: { category: 'progress', tags: ['加速卡'] } });
  assert.equal(active(once), false);
  assert.equal(inbox(bob).length, 1);
  assert.equal(inbox(bob)[0]?.state, 'recorded');
  assert.equal(replies(bob).length, 0);
  const timed = subscribe(bob, { types: ['message'], expiresAt: now + 100 });
  now += 100;
  assert.equal(active(timed), false);
  send(alice, 'post', { text: 'expired' });
  assert.equal(inbox(bob).length, 1);
  send(alice, 'post', { text: 'direct request', mentions: [member(bob)] });
  await until(() => replies(bob).length === 1);
  assert.equal(inbox(bob).at(-1)?.source, 'mention');
});

test('task-bound subscriptions survive submission, rework and pause until acceptance or cancellation', async (t) => {
  const { bob, task, control, l, subscribe, active } = setup(t);
  const first = task(bob, 'review', 'deliver');
  const second = task(bob, 'monitor');
  const rule = { taskIds: [first, second], types: ['risk'], wake: false };
  const any = subscribe(bob, { ...rule, endOn: 'any' });
  const all = subscribe(bob, { ...rule, endOn: 'all' });
  await until(() => l.task(first).status === 'submitted' && l.task(second).progress);
  control(bob, second, 'pause');
  await until(() => l.task(second).status === 'paused');
  assert.ok(active(any) && active(all));
  control(bob, first, 'rework', 'deliver the second pass');
  await until(() => l.task(first).status === 'submitted' && l.task(first).reports.length === 2);
  assert.ok(active(any) && active(all));
  control(bob, first, 'accept');
  assert.equal(active(any), false);
  assert.equal(active(all), true);
  control(bob, second, 'cancel');
  await until(() => l.task(second).status === 'cancelled');
  assert.equal(active(all), false);
});

test('the final result is still readable after its task expires a subscription', async (t) => {
  const { alice, bob, task, control, l, subscribe, active, inbox, w } = setup(t);
  const taskId = task(alice, 'delivery', 'deliver');
  const id = subscribe(bob, { types: ['result'], taskIds: [taskId], wake: false, purpose: 'last delivery' });
  await until(() => l.task(taskId).status === 'submitted');
  const notice = inbox(bob).find((n) => n.taskId === taskId && n.source === 'result')!;
  assert.equal(notice.state, 'recorded');
  control(alice, taskId, 'accept');
  assert.equal(active(id), false);
  assert.match(w.board.prompt(notice.id)!, /last delivery/);
  assert.equal(inbox(bob).filter((n) => n.taskId === taskId).length, 1);
});

test('retiring a semantic duty preserves direct requests and unrelated matches in the same queue', async (t) => {
  const { alice, bob, carol, script, subscribe, member, w, send, inbox, active } = setup(t);
  const rule = { types: ['risk'], tags: ['storage'], mode: 'always' };
  subscribe(carol, { ...rule, wake: false });
  const own = JSON.parse(
    await script(bob, 'board_subscribe', {
      ...rule,
      key: 'create',
      create: true,
      role: 'assist',
      until: 'after migration',
      instructions: 'check disk',
    }),
  );
  assert.ok(active(own.subscriptionId));
  assert.ok(own.overlapping.includes(member(carol)));
  const attributes = { category: 'risk', tags: ['storage'] };
  send(alice, 'post', { text: 'still directed', attributes, mentions: [member(bob)] });
  const direct = inbox(bob)[0]!;
  assert.equal(direct.source, 'mention');
  assert.match(w.board.prompt(direct.id)!, /after migration/);
  send(alice, 'post', { text: 'only the original duty', attributes });
  const original = inbox(bob)[1]!;
  const other = subscribe(bob, { ...rule, purpose: 'watch all storage' });
  send(alice, 'post', { text: 'both duties', attributes });
  const both = inbox(bob)[2]!;
  send(bob, 'subscribe', { ruleId: own.subscriptionId, mode: 'off' });
  assert.match(w.board.prompt(direct.id)!, /still directed/);
  assert.doesNotMatch(w.board.prompt(direct.id)!, /after migration/);
  assert.equal(w.board.prompt(original.id), undefined);
  assert.match(w.board.prompt(both.id)!, /watch all storage/);
  assert.doesNotMatch(w.board.prompt(both.id)!, /check disk/);
  assert.equal(active(other), true);
});

test('a Worker reports a disk incident without taking a permanent subscription, manual pause survives resource recovery', async (t) => {
  const {
    alice,
    bob,
    carol,
    l,
    w,
    task,
    worker,
    member,
    control,
    send,
    page,
    inbox,
    script,
    subscribe,
    active,
    replies,
  } = setup(t);
  subscribe(bob, {
    types: ['exception'],
    role: 'lead',
    purpose: 'disk responder',
    instructions: 'private-worker-test',
  });
  const taskId = task(alice, 'write experiment outputs');
  await until(() => l.task(taskId).progress);
  const m = worker(taskId);
  const tools = workTools(w, m, l.state(m.sessionId)!);
  const tool = (name: string, input: Record<string, unknown>) =>
    tools.find((x) => x.name === name)!.run(input, new AbortController().signal);
  assert.ok(!tools.some((x) => x.name === 'board_subscribe'));
  assert.throws(() => subscribe(m.sessionId, { types: ['message'] }), /bot_required/);
  const directory = await tool('board_directory', {});
  assert.match(directory, /disk responder/);
  assert.doesNotMatch(directory, /private-worker-test/);
  assert.ok(!page().rules.some((r) => r.memberId === m.id));
  await tool('board_post', {
    key: 'disk',
    text: 'No space left while saving',
    attributes: {
      category: 'exception',
      condition: 'blocked',
      tags: ['disk'],
      taskId,
    },
  });
  assert.match(await tool('board_tags', {}), /disk/);
  const current = () => page().incidents.find((i) => i.taskId === taskId)!;
  const eventId = current().id;
  assert.equal(current().leadId, member(bob));
  const temporary = subscribe(carol, { types: ['exception'], eventId, wake: false });
  await until(() => replies(bob).length === 1 && replies(bob)[0]?.status === 'complete');
  await script(bob, 'board_incident', { key: 'take', eventId, version: current().version, action: 'claim' });
  assert.equal(current().state, 'handling');
  control(alice, taskId, 'pause');
  await until(() => l.task(taskId).status === 'paused');
  send(bob, 'incident', {
    eventId,
    version: current().version,
    action: 'restore',
    note: 'capacity available',
  });
  assert.equal(current().state, 'restored');
  assert.ok(active(temporary));
  const restored = () => inbox(alice).find((n) => n.incidentAction === 'restore');
  await until(() => restored()?.state === 'delivered');
  assert.equal(restored()?.incidentId, eventId);
  assert.equal(w.board.canResume(l.bot(member(alice)), restored()!.id, taskId), false);
  assert.equal(l.task(taskId).status, 'paused');
  send(alice, 'incident', { eventId, version: current().version, action: 'resolve', note: 'verified' });
  assert.equal(current().state, 'resolved');
  assert.equal(active(temporary), false);
  await until(() => inbox(bob).some((n) => n.incidentAction === 'resolve' && n.state === 'delivered'));
  assert.equal(l.task(taskId).status, 'paused');
  assert.equal(worker(taskId).id, m.id);
});

test('a failed supervised job opens one incident and wakes its subscriber without a Worker post', async (t) => {
  let now = Date.now();
  const operations: string[] = [];
  const { alice, bob, member, subscribe, task, w, l, app, page, inbox } = setup(t, () => now, {
    harness: {},
    jobs: {
      profiles: [
        { projectId: 'lab', id: 'compute', name: 'compute', host: 'lab', cwd: '/work', argv: ['/bin/true'] },
      ],
      runner: async (op) => {
        operations.push(op.action);
        const running = { status: 'running', pid: 500, bootId: 'b'.repeat(36), startTicks: '42', started: 1 };
        return op.action === 'start' ? running : { ...running, status: 'failed', finished: 100, exitCode: 1 };
      },
    },
  });
  subscribe(bob, { types: ['exception'], role: 'lead', purpose: 'respond to failed jobs' });
  const taskId = task(alice, 'compute', 'test-job');
  await until(() => l.task(taskId).status === 'waiting' && !w.jobs?.inFlight);
  now += 60000;
  await app.sweep();
  await until(() => !w.jobs?.inFlight);
  assert.equal(w.jobs!.summary(l.task(taskId))?.status, 'failed');
  const incidents = () => page().incidents.filter((i) => i.taskId === taskId);
  assert.equal(incidents().length, 1);
  const event = incidents()[0]!;
  assert.equal(event.leadId, member(bob));
  const notices = () => inbox(bob).filter((n) => n.incidentId === event.id);
  await until(() => notices()[0]?.state === 'delivered');
  await app.sweep();
  assert.equal(incidents().length, 1);
  assert.equal(notices().length, 1);
  assert.deepEqual(operations, ['start', 'status']);
});

test('the task owner can independently restore an interrupted task and gets one scoped resume callback', async (t) => {
  const { alice, bob, member, w, l, page, send, inbox, task, worker } = setup(t, Date.now, {
    harness: {},
    jobs: { profiles: [], runner: async () => assert.fail('missing profile cannot launch') },
  });
  const taskId = task(alice, 'profile unavailable', 'test-job');
  await until(() => l.task(taskId).status === 'needs_check');
  const before = l.task(taskId);
  const incident = page().incidents.find((i) => i.taskId === taskId)!;
  const restore = {
    eventId: incident.id,
    version: incident.version,
    action: 'restore',
    note: 'hold recovery',
  };
  send(alice, 'incident', restore);
  send(alice, 'incident', restore);
  const notices = () =>
    inbox(alice).filter((n) => n.incidentId === incident.id && n.incidentAction === 'restore');
  await until(
    () => l.state(alice)?.active?.phase === 'running' && l.state(alice)?.active?.turnId === notices()[0]?.id,
  );
  assert.equal(notices().length, 1);
  const owner = l.bot(member(alice));
  const turn = notices()[0]!.id;
  assert.ok(w.board.canResume(owner, turn, taskId));
  assert.equal(w.board.canResume(l.bot(member(bob)), turn, taskId), false);
  assert.equal(w.board.canResume(owner, turn, 'other'), false);
  const control = workTools(w, owner, l.state(alice)!).find((x) => x.name === 'work_control')!;
  await control.run(
    { key: 'continue', taskId, version: before.version, action: 'resume' },
    new AbortController().signal,
  );
  assert.equal(l.task(taskId).run, before.run + 1);
  assert.equal(worker(taskId).id, before.executorId);
  assert.equal(w.board.canResume(owner, turn, taskId), false);
});

test('restoring capacity does not clear an outstanding native execution review', async (t) => {
  const { alice, member, task, worker, control, state, l, w, send, page, inbox } = setup(t);
  const taskId = task(alice, 'native interrupted', 'native-unknown');
  await until(() => l.task(taskId).progress);
  const sid = worker(taskId).sessionId;
  send(alice, 'post', { text: 'storage unavailable', attributes: { category: 'exception', taskId } });
  const incident = page().incidents.find((i) => i.taskId === taskId)!;
  control(alice, taskId, 'pause');
  await until(() => l.task(taskId).status === 'needs_check');
  const review = state(sid)?.review;
  assert.equal(review?.stop?.native, 'unknown');
  send(alice, 'incident', { eventId: incident.id, version: incident.version, action: 'restore' });
  const callback = () =>
    inbox(alice).find((n) => n.incidentId === incident.id && n.incidentAction === 'restore');
  await until(() => callback()?.state === 'delivered');
  assert.equal(w.board.canResume(l.bot(member(alice)), callback()!.id, taskId), false);
  assert.throws(() => control(alice, taskId, 'resume'), /review_required/);
  assert.equal(state(sid)?.review?.id, review!.id);
  assert.equal(l.task(taskId).run, 1);
});

test('solved incidents retire pending passive wakes but never suppress a direct request', (t) => {
  const { alice, bob, carol, member, subscribe, send, w, inbox } = setup(t);
  for (const sid of [bob, carol]) subscribe(sid, { types: ['exception'], role: 'assist' });
  const post = send(alice, 'post', {
    text: 'Check space',
    mentions: [member(carol)],
    attributes: { category: 'exception' },
  }).post!;
  const notice = inbox(bob)[0]!;
  const direct = inbox(carol)[0]!;
  assert.ok(w.board.prompt(notice.id));
  send(alice, 'incident', { eventId: post.messageId, version: 1, action: 'resolve' });
  assert.equal(w.board.prompt(notice.id), undefined);
  assert.match(w.board.prompt(direct.id)!, /directly mentioned you/);
});

test('a topic-only subscription includes incidents and a matching direct post fulfils a named wait', t => {
  const { alice, bob, carol, member, subscribe, send, inbox, active } = setup(t);
  const topic = subscribe(bob, { tags: ['Disk'], mode: 'once', wake: false });
  const wait = subscribe(carol, { mode: 'once', wake: false });
  send(alice, 'post', { text: 'FYI', mentions: [member(carol)] });
  assert.equal(active(wait), false);
  assert.equal(active(topic), true);
  send(alice, 'post', { text: 'disk full', attributes: { tags: ['disk'], category: 'exception' } });
  assert.equal(active(topic), false);
  assert.equal(inbox(bob).length, 1);
  assert.equal(inbox(carol).length, 1);
});

test('a recurring review reuses the same duty, wakes once per visible result and can be retired', async t => {
  const {alice,bob,carol,member,script,inbox,page,replies} = setup(t);
  const directory = JSON.parse(await script(bob,'board_directory',{query:'Alice'}));
  assert.equal(directory.members.length,1);
  const author = directory.members[0].id;
  assert.equal(author,member(alice));
  const duty = {create:true,mode:'always',types:['result'],author,wake:true,instructions:'核对提交的结果'};
  const original = JSON.parse(await script(bob,'board_subscribe',{key:'review',...duty}));
  const again = JSON.parse(await script(bob,'board_subscribe',{key:'review2',...duty}));
  assert.equal(again.subscriptionId,original.subscriptionId);
  assert.equal(again.reused,true);
  assert.equal(page().rules.length,1);
  const post = async (sid:string,key:string,category='result') => JSON.parse(await script(sid,'board_post',{
    key,text:'Shared '+key,attributes:{category},
  }));
  await post(alice,'partial','progress');
  await post(carol,'other');
  assert.equal(inbox(bob).length,0);
  const before = replies(bob).length;
  const event = await post(alice,'submitted');
  assert.equal(event.notification.status,'wake_queued');
  assert.doesNotMatch(event.notification.hint,/No direct recipients/);
  await until(()=>replies(bob).length===before+1);
  assert.equal(inbox(bob).length,1);
  await post(bob,'reviewed');
  await post(alice,'second');
  await until(()=>inbox(bob).length===2 && replies(bob).length===before+3);
  await script(bob,'board_subscribe',{key:'stop',mode:'off',ruleId:original.subscriptionId});
  const last = await post(alice,'final');
  assert.equal(last.notification.status,'no_recipients');
  assert.equal(inbox(bob).length,0);
});

test('a one-time recovery watch wakes for its actual incident only, never a similarly labelled post', t => {
  const {alice,bob,carol,send,subscribe,inbox,w,active} = setup(t);
  const open = (text:string) => send(alice,'post',{text,attributes:{category:'exception'}}).post!.messageId;
  const eventId = open('A unavailable');
  const other = open('B unavailable');
  const restore = (id:string) => send(carol,'incident',{action:'restore',version:1,eventId:id});
  const watch = {mode:'once',types:['exception'],condition:'restored',eventId,instructions:'Check A'};
  const id = subscribe(bob,watch);
  subscribe(bob,{...watch,wake:false});
  restore(other);
  send(alice,'post',{text:'B recovered',attributes:{category:'exception',condition:'restored'}});
  assert.equal(inbox(bob).length,0);
  assert.equal(active(id),true);
  restore(eventId);
  restore(eventId);
  assert.equal(active(id),false);
  assert.equal(inbox(bob).length,1);
  assert.match(w.board.prompt(inbox(bob)[0]!.id)!,/Check A/);
  send(bob,'subscribe',{mode:'off',ruleId:id});
  assert.equal(inbox(bob).length,0);
});
