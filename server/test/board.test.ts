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
  assert.equal(inbox('global').length, 1);
  assert.equal(l.db.prepare("SELECT COUNT(*) AS n FROM timers WHERE status='fired'").get()?.n, 1);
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
  send(alice, 'cancelReminder', { reminderId: alarm.reminderId });
  assert.equal(app.inbox.page('windows').items[0]?.closed, true);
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

test('automatic board mentions cannot wake a previous sender again, but a new human message can', async t=>{
  const {alice,bob,a,b,script,inbox,replies,send,page} = setup(t);
  await script(alice,'board_post',{key:'initial',text:'auto-ping:'+a,mentions:[b]});
  await until(()=>inbox(alice).some(n=>n.state==='recorded'));
  assert.deepEqual(page().map(p=>p.text),['auto-ping:'+a,'reply to sender']);
  assert.equal(replies(alice).length,1);
  send(bob,'post',{text:'fresh',mentions:[a]});
  await until(()=>replies(alice).length===2);
});
