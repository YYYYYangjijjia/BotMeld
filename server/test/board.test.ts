import { timeline, workspace } from '../src/workspace.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { workTools } from '../src/work/tools.ts';
import { team } from './team.ts';
import { until } from './util.ts';

function setup(t: TestContext, options?: Parameters<typeof team>[1]) {
  const suite = team(t, options);
  const { cmd, w, l } = suite;
  const { sessionId: alice, memberId } = cmd('admin', 'project', {
    projectId: 'paper',
    name: 'Paper',
    coordinatorName: 'Alice',
  });
  const b = cmd(alice, 'bot', { projectId: 'paper', name: 'Bob' });
  const c = cmd(alice, 'bot', { projectId: 'paper', name: 'Carol' });
  const bob = b.sessionId,
    carol = c.sessionId;
  const board = w.board;
  let serial = 0;
  const send = (sessionId: string, kind: string, extra: Record<string, unknown> = {}) =>
    board.command({ sessionId, id: 'board' + ++serial, kind, ...extra });
  const page = () => board.page(memberId!, 'paper').items;
  const inbox = (sid: string) => board.inbox(l.actor(sid)!.id).items;
  return {
    ...suite,
    alice,
    bob,
    carol,
    a: memberId!,
    b: b.memberId!,
    c: c.memberId!,
    board,
    send,
    page,
    inbox,
  };
}

test('mentions bypass ordinary subscribers, delivery is deduplicated, autonomous subscriptions respect manual settings', async (t) => {
  const { alice, bob, carol, b, c, send, page, replies, script, board, inbox } = setup(t);
  send(bob, 'subscribe', { mode: 'once' });
  send(carol, 'subscribe', { mode: 'always' });
  const input = { id: 'mention', mentions: [b, b], text: 'Only Bob' };
  const one = send(alice, 'post', input);
  assert.deepEqual(send(alice, 'post', input), one);
  assert.throws(() => send(alice, 'post', { ...input, text: 'again' }), /command_id_conflict/);
  await until(() => replies(bob).length === 1);
  assert.equal(inbox(carol).length, 0);
  assert.equal(inbox(bob)[0]?.source, 'mention');
  assert.equal(page()[0]?.receipts?.length, 1);
  assert.equal(page()[0]?.receipts?.[0]?.state, 'delivered');
  const ack = await script(bob, 'board_ack', { key: 'ack', ...one.post });
  assert.equal(JSON.parse(ack).received, true);
  assert.equal(page()[0]?.receipts?.[0]?.state, 'applied');
  send(alice, 'post', { text: 'general', reply: one.post });
  send(alice, 'post', { text: 'second' });
  await until(() => replies(carol).length === 2 && replies(bob).length === 3);
  assert.equal(inbox(bob).length, 2);
  assert.equal(inbox(carol).length, 2);
  assert.equal(await script(bob, 'board_subscribe', { key: 'sub', mode: 'always' }), 'human_preference');
  assert.throws(() => board.page(c, 'other'), /project_not_found/);
});

test('Worker board receipts distinguish text from a directed wake and retries do not wake twice', async (t) => {
  const { w, l, alice, a, task, worker, inbox, page } = setup(t);
  const id = task(alice, 'audit');
  await until(() => l.task(id).progress);
  const m = worker(id);
  const tool = workTools(w, m, l.state(m.sessionId)!).find((x) => x.name === 'board_post')!;
  const post = async (key: string, mentions?: string[]) =>
    JSON.parse(await tool.run({ key, text: '@Alice please check access', mentions }, new AbortController().signal));
  const plain = await post('plain');
  assert.equal(plain.notification.status, 'no_recipients');
  assert.match(plain.notification.hint, /mentions/);
  assert.equal(inbox(alice).length, 0);
  const directed = await post('direct', [a, a]);
  assert.equal(directed.notification.status, 'wake_queued');
  assert.deepEqual(directed.notification.mentions, [{ memberId: a, status: 'wake_queued' }]);
  await until(() => inbox(alice)[0]?.state === 'delivered');
  assert.deepEqual(await post('direct', [a, a]), directed);
  assert.equal(inbox(alice).length, 1);
  assert.equal(page().length, 2);
});

test('Bot receipts summarize subscriber wakes without disclosing subscriber identities', async (t) => {
  const { alice, bob, carol, b, c, send, script } = setup(t);
  const post = async (key: string) => JSON.parse(await script(alice, 'board_post', { key, text: 'update' }));
  send(bob, 'subscribe', { mode: 'always', wake: false });
  const silent = await post('one');
  assert.equal(silent.notification.status, 'recorded_only');
  send(carol, 'subscribe', { mode: 'always' });
  const mixed = await post('two');
  assert.equal(mixed.notification.status, 'wake_queued');
  for (const receipt of [silent, mixed]) {
    assert.deepEqual(receipt.notification.mentions, []);
    assert.ok(!JSON.stringify(receipt).includes(b) && !JSON.stringify(receipt).includes(c));
  }
});

test('board sources must have been seen, revisions notify readers and propagate only along declared links', async (t) => {
  const { alice, bob, b, send, script, task, l, worker, control, page, inbox, replies } = setup(t);
  const x = send(alice, 'post', { text: 'Use old criteria' }).post!;
  const y = send(alice, 'post', { text: 'Other guidance' }).post!;
  const args = { key: 'delegate', title: 'review', brief: 'wait', boardRefs: [x, y] };
  assert.equal(await script(bob, 'work_delegate', args), 'read_post_first');
  const read = await script(bob, 'board_read', {});
  assert.equal(JSON.parse(read).items.length, 2);
  const parent = JSON.parse(await script(bob, 'work_delegate', args)).taskId;
  const delegated = task(bob, 'separate', 'review', { parentTaskId: parent });
  const derived = task(bob, 'needs', 'review', { needs: [delegated] });
  const separate = task(bob, 'other', 'review', { boardRefs: [y] });
  assert.equal(l.task(derived).status, 'blocked');
  assert.deepEqual(l.task(delegated).boardRefs, [x, y]);
  await until(() => l.task(separate).progress && l.task(parent).progress && l.task(delegated).progress);
  const edited = send(alice, 'edit', { ...x, text: 'Updated criteria' }).post!;
  assert.notEqual(edited.version, x.version);
  assert.throws(() => task(bob, 'err', 'wrong', { boardRefs: [x] }), /stale_post/);
  await until(() => replies(worker(delegated).sessionId).length);
  for (const id of [parent, delegated, derived]) {
    assert.ok(l.task(id).stale);
    assert.equal(l.task(id).status, 'needs_check');
  }
  assert.equal(l.task(separate).status, 'running');
  assert.equal(inbox(bob).find((n) => n.post?.messageId === x.messageId)?.memberId, b);
  assert.equal(inbox(bob).find((n) => n.post?.messageId === x.messageId)?.source, 'change');
  control(bob, parent, 'cancel');
  send(alice, 'post', { text: 'Other reply', reply: edited });
  const drop = send(alice, 'withdraw', { ...edited });
  const posts = page();
  assert.equal(posts.find((p) => p.reply)?.reply?.valid, false);
  assert.equal(posts.find((p) => p.messageId === x.messageId)?.withdrawn, true);
  assert.equal(posts.find((p) => p.messageId === x.messageId)?.text, '');
  assert.equal(inbox(bob).filter((n) => n.post?.messageId === drop.post?.messageId).length, 1);
  assert.doesNotMatch(JSON.stringify(inbox(bob)), /old criteria|Updated criteria/);
});

test('waiting for two accepted upstream reports, manual pause wins, unblock once, no cycles or cross-scope IDs', async (t) => {
  const { alice, cmd, task, l, control } = setup(t);
  const first = task(alice, 'first', 'deliver');
  const second = task(alice, 'second', 'deliver');
  const downstream = task(alice, 'third', 'deliver', { needs: [first, second, second] });
  const held = task(alice, 'fourth', 'deliver', { needs: [first, second] });
  control(alice, held, 'pause', undefined, { from: 'board' });
  cmd('other', 'bot', { name: 'other' });
  assert.throws(() => task('other', 'illegal', 'deliver', { needs: [first] }), /task_not_found/);
  assert.throws(() => task(alice, 'bad', 'deliver', { needs: ['nonexistent'] }), /task_not_found/);
  await until(() => l.task(first).status === 'submitted' && l.task(second).status === 'submitted');
  assert.equal(l.task(downstream).status, 'blocked');
  assert.equal(l.task(downstream).executorId, undefined);
  control(alice, first, 'accept');
  assert.equal(l.task(downstream).status, 'blocked');
  const ack = {
    id: 'accept',
    kind: 'control',
    sessionId: alice,
    taskId: second,
    version: 1,
    action: 'accept',
    from: 'panel',
  };
  assert.deepEqual(
    l.store.transaction(() => cmd(alice, 'control', ack)),
    cmd(alice, 'control', ack),
  );
  await until(() => l.task(downstream).status === 'submitted');
  assert.equal(l.activity(l.task(downstream), 0).filter((r) => r.kind === 'assigned').length, 1);
  assert.equal(l.task(held).status, 'paused');
  control(alice, held, 'resume');
  await until(() => l.task(held).status === 'submitted');
});

test('one team decision reaches running and paused Workers, receipts track actual delivery separately from adoption', async (t) => {
  const { alice, task, control, l, worker, send, page, w, a } = setup(t);
  const finished = task(alice, 'history', 'deliver');
  const running = task(alice, 'active');
  const paused = task(alice, 'paused');
  await until(
    () => l.task(running).progress && l.task(paused).progress && l.task(finished).status === 'submitted',
  );
  control(alice, finished, 'accept');
  control(alice, paused, 'pause');
  await until(() => l.task(paused).status === 'paused');
  const wid = worker(paused).id;
  assert.throws(() => send(alice, 'decision', { text: 'metric B' }), /decision_confirmation_required/);
  const d = send(alice, 'decision', { confirmed: true, text: 'metric B' }).post!;
  const status = (id: string) =>
    page()
      .at(-1)
      ?.receipts?.find((n) => n.memberId === id)?.state;
  await until(() => l.task(running).progress === 'examined 2');
  assert.equal(status(worker(running).id), 'delivered');
  assert.equal(status(wid), 'held');
  assert.equal(l.task(paused).status, 'paused');
  assert.equal(l.task(finished).status, 'accepted');
  assert.equal(w.read(a, finished, 1).markdown, '## Evidence\nReport only 1');
  control(alice, running, 'add', 'deliver');
  control(worker(paused).sessionId, paused, 'add', 'deliver');
  control(alice, paused, 'resume');
  await until(() => status(wid) === 'applied' && status(worker(running).id) === 'applied');
  assert.throws(() => send(alice, 'decision', { confirmed: true, text: 'new' }), /stale_decision/);
  const next = send(alice, 'decision', { confirmed: true, text: 'metric C', replaces: d }).post!;
  assert.deepEqual(page().at(-1)?.replaces, d);
  assert.notEqual(next.messageId, d.messageId);
  assert.equal(l.task(running).version, 3);
});

test('silent subscriptions do not require a model, cancelled grants hide live links, timers expire or fire once', async (t) => {
  let clock = Date.now();
  const { alice, cmd, send, inbox, app, replies, chat, state, board, l } = setup(t, { clock: () => clock });
  cmd('global', 'bot', { name: 'paper' });
  const access = (mode: string) => cmd('global', 'access', { mode, projectId: 'paper' });
  access('view');
  send('global', 'subscribe', { mode: 'always', types: ['message'], projectId: 'paper' });
  send(alice, 'post', { text: 'shared' });
  assert.equal(inbox('global').length, 1);
  assert.equal(state('global'), undefined);
  assert.equal(board.page('global', 'paper').items.length, 1);
  access('none');
  assert.throws(() => board.page('global', 'paper'), /project_not_found/);
  assert.equal(inbox('global').length, 0);
  access('view');
  assert.equal(inbox('global').length, 0);
  const at = clock + 200;
  send('global', 'remind', { text: 'follow up', at });
  const cancel = send('global', 'remind', { text: 'cancelled', at });
  send('global', 'cancelReminder', { reminderId: cancel.reminderId });
  send('global', 'remind', { text: 'expired', at, expiresAt: at + 10 });
  await chat('global', 'a new reminder', 'basis');
  await until(() => replies('global').length);
  send('global', 'remind', { text: 'invalid source', at, basedOn: [{ messageId: 'basis', version: 1 }] });
  await app.command({
    kind: 'withdraw',
    id: 'withdraw',
    messageId: 'basis',
    sessionId: 'global',
    version: 1,
  });
  clock += 250;
  await app.sweep();
  await app.sweep();
  await until(() => replies('global').some((m) => m.text.includes('follow up')));
  assert.equal(timeline(app, 'global', 0, 50).reminders, undefined);
  assert.ok(timeline(app, 'global', 0, 50).messages.some(m => m.scheduled && m.text.includes('follow up')));
  assert.equal(inbox('global').length, 1);
  assert.equal(l.db.prepare("SELECT COUNT(*) AS n FROM timers WHERE status='fired'").get()?.n, 1);
  assert.deepEqual(board.reminderHistory('global').items.map(r => [r.text, r.expired]),
    [['expired', true], ['follow up', false]]);
});

test('reminder history pages stay scoped and a late bulk cancel cannot retract an alert', async t => {
  let clock = 1000;
  const { alice, bob, a, send, board, app } = setup(t, {clock: () => clock});
  const remind = (text: string) => send(alice, 'remind', { at: 1500, mode:'alert', text }).reminderId!;
  const id = remind('first');
  const dropped = remind('dropped');
  send(alice, 'cancelReminder', {reminderId:dropped, scheduledOnly:true});
  send(bob, 'remind', {at:1500, mode:'alert', text:'another Bot'});
  for (let i=0; i<100; i++) remind('other '+i);
  assert.deepEqual(board.reminderHistory(a).items, []);
  clock = 1600;
  await app.sweep();
  await app.sweep();
  assert.throws(() => send(alice, 'cancelReminder', {reminderId:id, scheduledOnly:true}), /reminder_not_found/);
  assert.equal(board.reminderHistory(a,0,true).items.length,3);
  const page = board.reminderHistory(a);
  assert.equal(page.items.length,100);
  assert.ok(page.before > 0);
  const last = board.reminderHistory(a,page.before);
  assert.deepEqual(last.items.map(r => r.id),[id]);
  assert.equal(last.before,0);
});

test('one-time titles stay separate from reminder text and respect cancellation', async t => {
  let clock = 1000;
  const { alice, send, app, board } = setup(t, {clock: () => clock});
  const text = '核对实验记录，确认复核意见后提交。\n仅提交最终版本。';
  const one = { at:1100, mode:'alert', text };
  assert.throws(() => send(alice,'remind',{...one,title:'x'.repeat(81)}), /invalid_text/);
  const alarm = send(alice,'remind',{...one,title:'  实验记录\n复核 '});
  const title = '实验记录 复核';
  assert.equal(workspace(app).reminderTitles,true);
  assert.equal(board.scheduled()[0]?.title,title);
  assert.equal(board.scheduled()[0]?.text,text);
  clock = 1200;
  await app.sweep();
  const inbox = () => app.inbox.page('phone').items.find(i => i.reminderId === alarm.reminderId);
  assert.equal(inbox()?.reminderTitle,title);
  assert.equal(inbox()?.reminder,text);
  const card = timeline(app,alice,0,50).reminders?.[0];
  assert.equal(card?.title,title);
  assert.equal(card?.text,text);
  assert.equal(card?.routineId,undefined);
  send(alice,'cancelReminder',{reminderId:alarm.reminderId});
  assert.equal(inbox()?.reminderTitle,undefined);
  assert.equal(timeline(app,alice,0,50).reminders,undefined);
});

test('an ordinary alert belongs to the inbox, survives disconnect and never starts an engine', async (t) => {
  let clock = 1000;
  const { alice, send, state, app, store } = setup(t, { clock: () => clock });
  const alarm = send(alice, 'remind', { at: 1100, text: 'meeting', mode: 'alert' });
  clock = 1200;
  await app.sweep();
  await app.sweep();
  const items = app.inbox.page('windows').items;
  assert.equal(items.length, 1);
  assert.equal(items[0]?.reminderId, alarm.reminderId);
  assert.equal(items[0]?.reminder, 'meeting');
  assert.deepEqual(app.inbox.page('phone').items, items);
  assert.equal(store.after(0).filter((e) => e.event.type === 'turn.started').length, 0);
  assert.equal(state(alice), undefined);
  const history = () => timeline(app, alice, 0, 50);
  const card = history().reminders![0]!;
  const preview = () => workspace(app).members.find(m => m.sessionId === alice)?.recent;
  assert.equal(preview()?.text, 'meeting');
  assert.equal(card.seq, items[0]!.revision);
  assert.equal(card.text, 'meeting');
  assert.equal(history().messages.length, 0);
  assert.equal(timeline(app, alice, card.seq, 50).reminders, undefined);
  const refs = [{ itemId: items[0]!.id, revision: card.seq }];
  app.inbox.command('phone', {kind:'readMany', items:refs});
  app.inbox.command('phone', {kind:'clearProcessed', items:refs});
  assert.deepEqual(history().reminders, [card]);
  send(alice, 'cancelReminder', { reminderId: alarm.reminderId });
  assert.equal(history().reminders, undefined);
  assert.equal(preview(), undefined);
  assert.equal(app.inbox.page('windows').items[0]?.closed, true);
});

test('alert-only pages keep identical firings separate and page past the newest hundred', async t => {
  let clock = 1000;
  const { alice, bob, send, app } = setup(t, { clock: () => clock });
  for (let i = 0; i < 102; i++) send(alice, 'remind', { at:1100, text:'same', mode:'alert' });
  clock = 1200;
  await app.sweep();
  await app.sweep();
  clock += 86400000;
  const latest = timeline(app, alice, 0, 50);
  assert.ok(latest.more);
  assert.equal(latest.reminders?.length, 100);
  const prev = timeline(app, alice, latest.after, 50);
  assert.equal(prev.more, false);
  assert.equal(prev.reminders?.length, 2);
  assert.equal(new Set([...prev.reminders!, ...latest.reminders!].map(r => r.timerId)).size, 102);
  assert.equal(timeline(app, bob, 0, 50).reminders, undefined);
});

test('a Bot can explicitly end a background check silently without swallowing subsequent human input or a literal NO_REPLY', async (t) => {
  const { alice, bob, send, chat, replies, state, store, script } = setup(t);
  send(bob, 'subscribe', { mode: 'always' });
  send(alice, 'post', { text: 'routine-silent' });
  await until(() => state(bob)?.active?.silent);
  const check = state(bob)?.active?.turnId;
  await chat(bob, 'NO_REPLY', 'human');
  await until(() => replies(bob).some((m) => m.text === 'NO_REPLY'));
  assert.equal(replies(bob).length, 1);
  assert.notEqual(replies(bob)[0]?.turnId, check);
  assert.doesNotMatch(JSON.stringify(store.after(0, 256)), /hidden residual|must also be hidden/);
  assert.equal(await script(bob, 'work_silent', {}), 'not_background');
});

test('a human mention requires a chat response and only an inline board receipt per Bot and revision', async (t) => {
  const { alice, bob, carol, b, c, send, page, board, inbox, replies, store } = setup(t);
  const one = send(alice, 'post', { text: 'routine-silent', mentions: [b, c] }).post!;
  await until(() => page()[0]?.receipts?.filter(r => r.response?.state === 'replied').length === 2);
  const two = send(alice, 'edit', { ...one, text: 'routine-silent revised' }).post!;
  await until(() => page()[0]?.receipts?.filter(r => r.response?.state === 'replied').length === 2);
  for (const sid of [bob, carol]) {
    const current = inbox(sid).find(n => n.post?.version === two.version)!;
    assert.match(board.prompt(current.id)!, /directly mentioned you/);
    assert.equal(current.state, 'delivered');
    assert.deepEqual(replies(sid).map(r => r.text), Array(2).fill('Private answer after denied silence'));
  }
  assert.equal(store.after(0, 256).some(e => e.event.type === 'session.silent'), false);
  assert.equal(page().length, 1);
  assert.equal(page()[0]!.version, two.version);
  assert.deepEqual(page()[0]!.receipts!.map(r => r.memberId).sort(), [b,c].sort());
});

test('empty output is never reported as a reply, and receipts do not wake subscribers or crowd out recent posts', async (t) => {
  const { alice, bob, carol, b, send, page, inbox, replies, script } = setup(t);
  for (let i = 0; i < 14; i++) send(alice, 'post', { text: 'post-' + i });
  send(carol, 'subscribe', { mode: 'always' });
  const last = send(alice, 'post', { text: 'test-mention-empty', mentions: [b] }).post!;
  await until(() => page().at(-1)?.receipts?.[0]?.response?.state === 'incomplete');
  assert.equal(replies(bob).length, 0);
  assert.equal(page().length, 15);
  assert.equal(inbox(carol).length, 0);
  const recent = JSON.parse(await script(bob, 'board_read', {})).items;
  assert.equal(recent.length, 12);
  assert.equal(recent[0].text, 'post-3');
  assert.equal(recent.at(-1).messageId, last.messageId);
  assert.equal(JSON.parse(await script(bob, 'board_read', { after: 0 })).items[0].text, 'post-0');
});

test('a direct mention binds the live request to delegated work even without explicit boardRefs', async (t) => {
  const { alice, bob, b, send, page, replies, l } = setup(t);
  const post = send(alice, 'post', { text: 'test-mention-delegate', mentions: [b] }).post!;
  await until(() => page()[0]?.receipts?.[0]?.response?.state === 'replied');
  assert.equal(replies(bob)[0]?.text, 'reviewed');
  const work = l.list(l.bot(b));
  assert.equal(work.length, 1);
  assert.deepEqual(work[0]!.boardRefs, [post]);
  send(alice, 'withdraw', post);
  assert.ok(l.task(work[0]!.id).stale);
});

test('two independently addressed senders can both wake the same recipient with evidence', async t => {
  const { alice, carol, a, b, c, send, page, replies } = setup(t);
  const shared = send(alice, 'post', { text: 'test-mention-share:' + c, mentions: [a,b,c] }).post!;
  await until(() => replies(carol).filter(r => r.text === 'received evidence').length === 2, 6000);
  const posts = page();
  assert.equal(posts.length, 3);
  assert.equal(posts[0]!.receipts?.filter(r => r.response?.state === 'replied').length, 3);
  assert.ok(posts.slice(1).every(p => p.reply?.messageId === shared.messageId));
});

test('a handoff during the addressed turn carries the shared request, later quoted posts cannot impersonate it', async (t) => {
  const { alice, bob, carol, b, c, send, page, replies, script, board, inbox } = setup(t);
  const shared = send(alice, 'post', { text: 'test-mention-share:' + c, mentions: [b, c] }).post!;
  await until(() => replies(carol).some(r => r.text === 'received evidence') && page().length === 2);
  const data = page().find(p => p.text === 'test-mention-data')!;
  assert.equal(data.reply?.messageId, shared.messageId);
  assert.equal(page().filter(p => p.receiptOnly).length, 0);
  const turn = inbox(carol).find(n => n.post?.messageId === data.messageId)!;
  assert.match(board.prompt(turn.id)!, /"humanRequest"/);
  await script(bob, 'board_post', { key: 'imitate', text: 'test-mention-data', reply: shared, mentions: [c] });
  await until(() => replies(carol).length === 3);
  assert.equal(replies(carol).at(-1)!.text, 'no linked request');
  send(alice, 'withdraw', shared);
  assert.equal(board.prompt(turn.id), undefined);
});

test('report submission, subscription, mention and waiting review produce one review assignment and one verified report link', async (t) => {
  const { alice, bob, a, send, task, control, l, script, inbox, state, store } = setup(t);
  send(alice, 'subscribe', { mode: 'always', types: ['result', 'message'] });
  const upstream = task(bob, 'research', 'deliver');
  const review = task(alice, 'review', 'wait', { needs: [upstream] });
  await until(
    () => l.task(upstream).status === 'submitted' && !state(bob)?.active && !state(bob)?.queue.length,
  );
  const report = { taskId: upstream, version: 1 };
  await script(bob, 'board_post', { key: 'announcement', text: 'report attached', mentions: [a], report });
  assert.equal(l.task(review).status, 'blocked');
  assert.equal(inbox(alice).filter((n) => n.state !== 'recorded').length, 0);
  assert.equal(
    inbox(alice).some((n) => n.item?.report?.taskId === upstream),
    true,
  );
  control(bob, upstream, 'accept');
  await until(() => l.task(review).status === 'running');
  assert.equal(l.activity(l.task(review), 0).filter((i) => i.kind === 'assigned').length, 1);
  assert.equal(
    store.after(0, 256).filter((e) => e.sessionId === alice && e.event.type === 'turn.started').length,
    0,
  );
  assert.equal(l.task(review).needs?.[0], upstream);
  send(bob, 'post', { text: 'A real, separate human follow-up', mentions: [a], report });
  await until(() => state(alice)?.bound);
});

test('repeated automated mentions are rate limited per sender and target, never human messages', async (t) => {
  let now = 30_000;
  const { alice, bob, b, send, script, inbox, replies } = setup(t, { clock: () => now });
  const post = (i: number) =>
    script(alice, 'board_post', { key: 'note' + i, text: 'note ' + i, mentions: [b] });
  for (let i = 0; i < 10; i++) {
    const { notification } = JSON.parse(await post(i));
    const status = i < 8 ? 'wake_queued' : 'recorded_only';
    assert.equal(notification.status, status);
    assert.deepEqual(notification.mentions, [{ memberId: b, status }]);
  }
  await until(() => replies(bob).length === 8);
  assert.equal(inbox(bob).filter((n) => n.state === 'recorded').length, 2);
  send(alice, 'post', { text: 'human', mentions: [b] });
  await until(() => replies(bob).length === 9);
  now += 300_000;
  await post(11);
  await until(() => replies(bob).length === 10);
});

test('a later project regrant cannot revive a follow-up registered under the old grant', async (t) => {
  let now = 1000;
  const { alice, cmd, task, send, board, app, inbox, l, state } = setup(t, { clock: () => now });
  const id = task(alice, 'active', 'wait');
  await until(() => l.task(id).progress);
  cmd('paperbot', 'bot', { name: 'Global' });
  const access = (mode: string) => cmd('paperbot', 'access', { mode, projectId: 'paper' });
  access('view');
  const timer = send('paperbot', 'remind', { taskId: id, version: 1, text: 'bring a summary', at: now + 50 });
  access('none');
  access('view');
  now += 100;
  await app.sweep();
  assert.equal(board.notices.timer(timer.reminderId!)?.status, 'expired');
  assert.equal(inbox('paperbot').length, 0);
  assert.equal(state('paperbot'), undefined);
  assert.equal(l.task(id).status, 'running');
});

test('a teammate may answer the sender, repeated identical echoes are only recorded', async (t) => {
  const { alice, bob, b, script, inbox, replies, send, page } = setup(t);
  await script(alice, 'board_post', { key: 'initial', text: 'auto-ping:loop', mentions: [b] });
  await until(() => inbox(bob).some((n) => n.state === 'recorded'));
  assert.equal(page().length, 3);
  assert.equal(inbox(alice)[0]?.state, 'delivered');
  assert.equal(replies(bob).length, 1);
  send(alice, 'post', { text: 'fresh', mentions: [b] });
  await until(() => replies(bob).length === 2);
});

test('distinct peer questions can go back and forth but even slow automated chains stop', async (t) => {
  let now = 5_000;
  const { alice, b, script, page } = setup(t, { clock: () => (now += 300_001) });
  await script(alice, 'board_post', { key: 'start', text: 'exchange-1', mentions: [b] });
  await until(() => page().length >= 17, 6000);
  const posts = page();
  assert.equal(posts.length, 17);
  assert.ok(posts.slice(0, 16).every((p) => p.receipts?.[0]?.response?.state === 'replied'));
  assert.equal(posts.at(-1)?.receipts?.[0]?.state, 'recorded');
  assert.equal(posts.at(-1)?.receipts?.[0]?.response, undefined);
});

test('silent receipt is visible on the original post to its sender without a reply or false execution claim', async (t) => {
  const { alice, bob, carol, b, script, page, inbox, state, replies, board } = setup(t);
  const { post } = JSON.parse(
    await script(alice, 'board_post', { key: 'update', text: 'routine-silent', mentions: [b] }),
  );
  await until(() => page()[0]?.receipts?.[0]?.state === 'suppressed' && !state(bob)?.active);
  const read = page()[0]!.receipts![0]!;
  assert.ok(read.readAt);
  assert.equal(read.response, undefined);
  assert.equal(replies(bob).length, 0);
  assert.equal(page().length, 1);
  assert.match(board.prompt(inbox(bob)[0]!.id)!, /fallback handoff/);
  const [receipt] = JSON.parse(await script(alice, 'board_read', {})).items[0].receipts;
  assert.equal(receipt.memberId, b);
  assert.equal(receipt.state, 'suppressed');
  assert.equal(receipt.readAt, read.readAt);
  assert.equal(JSON.parse(await script(carol, 'board_read', {})).items[0].receipts, undefined);
  await script(bob, 'board_ack', { key: 'applied', ...post });
  assert.equal(page()[0]?.receipts?.[0]?.state, 'applied');
  assert.equal(page().length, 1);
});

test('a peer fallback can start ordinary work with the live post as its source, without human authority', async (t) => {
  const { alice, bob, b, script, page, l, replies, board, inbox } = setup(t);
  const { post } = JSON.parse(
    await script(alice, 'board_post', { key: 'request', text: 'test-mention-delegate', mentions: [b] }),
  );
  await until(() => page()[0]?.receipts?.[0]?.response?.state === 'replied');
  assert.equal(replies(bob)[0]?.text, 'reviewed');
  const turn = inbox(bob)[0]!.id;
  assert.deepEqual(board.mentionSources(l.bot(b), turn), []);
  const [task] = l.list(l.bot(b));
  assert.deepEqual(task!.boardRefs, [post]);
  assert.deepEqual(task!.origin.basedOn, []);
  assert.equal(task!.ownerId, b);
});

test('a human steer during a peer notice starts fresh routing and cannot be silenced', async (t) => {
  const { alice, bob, a, b, script, inbox, l, w, chat } = setup(t);
  const { post } = JSON.parse(
    await script(alice, 'board_post', { key: 'start', text: 'hold board', mentions: [b] }),
  );
  await until(() => inbox(bob)[0]?.state === 'delivered');
  const turn = inbox(bob)[0]!.id;
  const run = (tool: string, args: Record<string, unknown>) =>
    workTools(w, l.bot(b), l.state(bob)!)
      .find((x) => x.name === tool)!
      .run(args, new AbortController().signal);
  await chat(bob, 'multiple');
  await until(() => w.messages.deliveredInputs(bob, turn).length === 1);
  await assert.rejects(run('work_silent', {}), /conversation_active/);
  const reply = JSON.parse(
    await run('board_post', { key: 'answer', text: 'hold board', reply: post, mentions: [a] }),
  );
  assert.equal(reply.notification.status, 'wake_queued');
  await until(() => inbox(alice)[0]?.state === 'delivered');
  const next = workTools(w, l.bot(a), l.state(alice)!).find((x) => x.name === 'board_post')!;
  const result = JSON.parse(
    await next.run({ key: 'again', text: 'hold board', mentions: [b] }, new AbortController().signal),
  );
  assert.equal(result.notification.status, 'wake_queued');
});

for (const inherit of [true, false])
  test(
    'accepted peer result supports a new assignment with ' + (inherit ? 'implicit' : 'original') + ' sources',
    async (t) => {
      const { alice, bob, a, b, c, script, l, w, control, app } = setup(t);
      const { taskId } = JSON.parse(
        await script(alice, 'work_delegate', {
          key: 'initial',
          title: 'hold accepted step',
          brief: 'deliver',
          ownerId: b,
        }),
      );
      await until(() => l.task(taskId).status === 'submitted');
      control(bob, taskId, 'accept');
      await until(() => l.state(alice)?.active && w.acceptedStep(l.bot(a), l.state(alice)!.active!.turnId));
      const run = (tool: string, args: Record<string, unknown>) =>
        workTools(w, l.bot(a), l.state(alice)!)
          .find((x) => x.name === tool)!
          .run(args, new AbortController().signal);
      const { inputs, followUp } = JSON.parse(await run('work_list', {}));
      assert.deepEqual(inputs, []);
      assert.equal(followUp.taskId, taskId);
      assert.equal(followUp.sources.length, 1);
      const args = { key: 'follow', title: 'next', brief: 'wait', ownerId: c };
      await assert.rejects(
        run('work_delegate', { ...args, basedOn: [{ messageId: 'other', version: 1 }] }),
        /invalid_source/,
      );
      const result = JSON.parse(
        await run('work_delegate', inherit ? args : { ...args, basedOn: followUp.sources }),
      );
      const next = l.task(result.taskId);
      assert.deepEqual(next.needs, [taskId]);
      assert.equal(next.parentTaskId, undefined);
      assert.equal(next.ownerId, c);
      assert.deepEqual(next.origin.basedOn, l.task(taskId).origin.basedOn);
      assert.equal(l.task(taskId).status, 'accepted');
      await assert.rejects(run('work_delegate', { ...args, key: 'another' }), /duplicate_assignment/);
      await app.command({ sessionId: alice, kind: 'withdraw', id: 'retract', ...followUp.sources[0] });
      assert.ok(l.task(next.id).stale);
      assert.equal(JSON.parse(await run('work_list', {})).followUp, undefined);
    },
  );

test('engine sees actionable advice for a bad source without creating work', async (t) => {
  const { alice, a, script, l } = setup(t);
  const failure = await script(alice, 'work_delegate', {
    key: 'bad',
    title: 'review',
    brief: 'wait',
    basedOn: [{ messageId: 'unrelated', version: 1 }],
  });
  assert.match(failure, /invalid_source.*work_list.*followUp/);
  assert.equal(l.list(l.bot(a)).length, 0);
});

test('a direct post satisfies an author-specific wait exactly once, unrelated mentions do not consume it', async (t) => {
  const { alice, bob, carol, a, b, c, script, board, inbox, replies, page } = setup(t);
  const post = (key: string, mentions: string[]) => script(alice, 'board_post', { key, text: key, mentions });
  await script(bob, 'board_subscribe', { key: 'wait', mode: 'once', author: a });
  await post('unrelated', [c]);
  assert.ok(board.subscriptionState(b, 'paper')?.active);
  assert.equal(inbox(bob).length, 0);
  await post('requested', [b, b]);
  await until(() => replies(bob).length === 2);
  assert.equal(board.subscriptionState(b, 'paper')?.active, false);
  assert.equal(page()[1]?.receipts?.length, 1);
  assert.equal(inbox(bob)[0]?.source, 'mention');
  await post('later', []);
  assert.equal(inbox(bob).length, 1);
  assert.equal(inbox(carol).length, 1);
  await script(bob, 'board_subscribe', { key: 'watch', mode: 'always', author: a });
  await post('direct', [b]);
  await post('general', []);
  await until(() => replies(bob).length === 5);
  assert.ok(board.subscriptionState(b, 'paper')?.active);
  assert.deepEqual(
    inbox(bob).map((n) => n.source),
    ['mention', 'mention', 'subscription'],
  );
});

test('team schedule listing stays in scope, Lead edits and cancels atomically with a fresh ID', async t => {
  const { alice, bob, carol, b, send, script, cmd, board, app } = setup(t);
  const at = Date.now() + 3600000;
  const reminderId = send(bob, 'remind', { at, mode: 'alert', title: 'Review', text: 'Read the proof' }).reminderId!;
  const other = cmd('admin', 'project', { projectId: 'other', name: 'Other', coordinatorName: 'Dan' });
  const outside = send(other.sessionId, 'remind', { at, text: 'Other project only' }).reminderId!;
  const list = (sid: string) => script(sid, 'work_list', { schedules: true }).then(JSON.parse);
  const peer = await list(carol);
  assert.deepEqual(peer.schedules, [{
    ownerId: b, name: 'Bob', canManage: false, reminderId, title: 'Review', text: 'Read the proof',
    mode: 'alert', at, status: 'scheduled',
  }]);
  assert.equal(await script(alice, 'work_list', { schedules: true, projectId: 'other' }), 'project_not_found');
  const cancel = { key: 'cancel', action: 'cancel', ownerId: b, reminderId };
  assert.equal(await script(carol, 'work_remind', cancel), 'delegation_denied');
  assert.equal(await script(alice, 'work_remind', { ...cancel, ownerId: other.memberId, reminderId: outside }), 'delegation_denied');
  assert.throws(() => send(alice, 'manageReminder', { action: 'cancel', ownerId: b, reminderId }), /not_allowed/);
  assert.equal((await list(alice)).schedules[0].canManage, true);

  const edit = { ...cancel, key: 'edit', action: 'edit', title: 'Recheck', text: 'Read section 3' };
  assert.equal(await script(alice, 'work_remind', { ...edit, at: 1 }), 'invalid_time');
  assert.equal(board.notices.timer(reminderId)?.status, 'scheduled');
  const changed = JSON.parse(await script(alice, 'work_remind', { ...edit, at: at + 1000 })).reminderId;
  assert.notEqual(changed, reminderId);
  assert.equal(await script(alice, 'work_remind', cancel), 'reminder_not_found');
  assert.deepEqual((await list(bob)).schedules, [{
    ownerId: b, name: 'Bob', canManage: true, reminderId: changed, title: 'Recheck', text: 'Read section 3',
    mode: 'alert', at: at + 1000, status: 'scheduled',
  }]);
  const source = board.notices.timer(changed)!.managers![0]!.source;
  await app.command({ kind: 'withdraw', sessionId: alice, id: 'undo_edit', ...source });
  assert.deepEqual((await list(bob)).schedules, []);
  assert.equal(await script(alice, 'work_remind', { ...cancel, reminderId: changed }), 'reminder_not_found');

  const created = JSON.parse(await script(alice, 'work_remind', {
    key: 'create', ownerId: b, at, text: 'Second reminder', mode: 'alert',
  })).reminderId;
  await script(alice, 'work_remind', { ...cancel, reminderId: created });
  assert.equal(board.notices.timer(created)?.status, 'cancelled');
});

test('global schedule grants use view, delegate and join without access to other private chats', async t => {
  const { b, bob, w, cmd, board, script, send } = setup(t);
  const sid = w.register('papers', 'Research').sessionId;
  const other = w.register('secret').sessionId;
  const at = Date.now() + 3600000;
  const privateId = send(other, 'remind', { at, text: 'Never share' }).reminderId;
  const reminderId = send(bob, 'remind', { at, text: 'Project reminder' }).reminderId;
  const list = () => script(sid, 'work_list', { schedules: true, projectId: 'paper' });
  const grant = (mode: string) => cmd(sid, 'access', { projectId: 'paper', mode });
  assert.equal(await list(), 'project_not_found');
  grant('view');
  const plans = JSON.parse(await list());
  assert.equal(plans.schedules.length, 1);
  assert.equal(plans.schedules[0].text, 'Project reminder');
  assert.equal(plans.schedules[0].canManage, false);
  assert.deepEqual(JSON.parse(await script(sid, 'work_list', { schedules: true })).schedules, []);
  const edit = { key: 'move', action: 'edit', reminderId, ownerId: b, at: at + 2000 };
  assert.equal(await script(sid, 'work_remind', edit), 'delegation_denied');
  grant('delegate');
  assert.equal(await script(sid, 'work_remind', {
    ...edit, ownerId: other, reminderId: privateId,
  }), 'delegation_denied');
  const moved = JSON.parse(await script(sid, 'work_remind', edit)).reminderId;
  assert.equal(board.notices.timer(moved)?.sessionId, bob);
  assert.equal(JSON.parse(await list()).schedules[0].canManage, true);
  grant('none');
  assert.equal(await list(), 'project_not_found');
  grant('join');
  assert.deepEqual(JSON.parse(await list()).schedules, []);
  const fresh = send(bob, 'remind', { text: 'New plan', at }).reminderId!;
  await script(sid, 'work_remind', { key: 'cancel', action: 'cancel', ownerId: b, reminderId: fresh });
  assert.equal(board.notices.timer(fresh)?.status, 'cancelled');
  assert.equal(board.notices.timer(privateId!)?.status, 'scheduled');
});
