import {engineFixture} from './chat-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, symlinkSync } from 'node:fs';
import { team } from './team.ts';
import { until } from './util.ts';
import { listen } from '../src/http.ts';

test('an isolated first assignment uses a new Worker, without inventing a predecessor or silently reusing one', async (t) => {
  const { script, worker, cmd, l } = team(t);
  const first = JSON.parse(
    await script('alice', 'work_delegate', {
      key: 'new1',
      title: 'First',
      brief: 'review',
      mode: 'independent',
    }),
  );
  const other = JSON.parse(
    await script('alice', 'work_delegate', {
      key: 'new2',
      title: 'Second',
      brief: 'analysis',
      mode: 'independent',
    }),
  );
  assert.ok(first.workerId && other.workerId);
  assert.equal(l.task(first.taskId).maxReports, 10);
  assert.notEqual(worker(first.taskId).id, worker(other.taskId).id);
  assert.equal(l.task(first.taskId).previous, undefined);
  const invalid = { title: 'Fail', brief: 'review', mode: 'independent' };
  assert.throws(() => cmd('alice', 'delegate', invalid), /invalid_predecessor/);
  assert.match(
    await script('alice', 'work_delegate', { ...invalid, key: 'reuse', workerId: first.workerId }),
    /invalid_predecessor/,
  );
  assert.match(
    await script('alice', 'work_delegate', { ...invalid, key: 'cont', mode: 'continue' }),
    /invalid_predecessor/,
  );
});

test('real tool boundary: two delegates, targeted pause and change, direct follow-up, intake and acceptance', async (t) => {
  const { app, w, l, control, chat, script, replies, state, worker } = team(t);
  const a = JSON.parse(
    await script('alice', 'work_delegate', { key: 'a', title: '审稿', brief: 'review', prop: 'book' }),
  );
  const b = JSON.parse(await script('alice', 'work_delegate', { key: 'b', title: '调研', brief: 'search' }));
  const x = a.taskId,
    y = b.taskId;
  await until(() => l.task(x).progress && l.task(y).progress);
  const wx = worker(x),
    wy = worker(y);
  assert.notEqual(wx.id, wy.id);
  assert.equal(l.task(x).createdBy, 'alice');
  assert.equal(l.task(x).origin.basedOn.length, 1);
  assert.equal(l.task(x).reportTo.sessionId, 'alice');
  assert.equal(replies('alice').length, 2);
  const children = l.activity(l.task(y), 0).filter((e) => e.kind === 'subagent');
  assert.equal(children.length, 2);
  assert.deepEqual(children[0]!.agents, children[1]!.agents);
  assert.match(JSON.stringify(children), /"readOnly":true/);
  assert.doesNotMatch(JSON.stringify(app.store.after(0)), /SECRET|child-secret/);
  assert.equal(w.desk('alice').members.find((m) => m.id === wx.id)?.visible, false);
  assert.equal(w.desk('alice', wx.sessionId).members.find((m) => m.id === wx.id)?.displayTool, 'book');
  const clarification = JSON.parse(await script('alice', 'work_control', { key: 'stop', action: 'pause' }));
  assert.equal(clarification.clarificationRequired, true);
  assert.equal(clarification.choices.length, 2);
  await assert.rejects(
    app.command({
      id: 'bad',
      sessionId: wx.sessionId,
      kind: 'stop',
      turnId: state(wx.sessionId)!.active!.turnId,
    }),
    /use_task_control/,
  );
  const earlier = state(wy.sessionId)!.active!.turnId;
  const receipt = JSON.parse(
    await script('alice', 'work_control', { action: 'pause', taskId: x, version: 1, key: 'pause' }),
  );
  assert.equal(receipt.outcome, 'received');
  await until(() => l.task(x).status === 'paused');
  assert.equal(l.task(x).interventions[0]?.outcome, 'applied');
  control('alice', y, 'add', 'include multilingual studies');
  await until(() => l.task(y).progress === 'examined 2');
  assert.equal(state(wy.sessionId)!.active!.turnId, earlier);
  await chat('alice', 'another topic');
  await until(() => replies('alice').at(-1)?.text === 'another topic');
  assert.equal(l.task(x).status, 'paused');
  assert.equal(l.task(y).status, 'running');
  const direct = {
    kind: 'message',
    sessionId: wx.sessionId,
    id: 'direct',
    taskId: x,
    taskVersion: 2,
    text: 'deliver',
  };
  const added = await app.command(direct);
  assert.deepEqual(await app.command(direct), added);
  assert.equal(app.messages.page(wx.sessionId).messages[0]?.delivery, 'received');
  assert.equal(state(wx.sessionId)?.loaded, false);
  assert.throws(() => control('alice', x, 'resume', undefined, { version: 1 }), /stale_task/);
  control('alice', x, 'resume');
  control('alice', y, 'add', 'deliver');
  await until(() => replies('alice').filter((m) => m.text.includes('Report only')).length === 2);
  for (const [id, v] of [
    [x, 4],
    [y, 3],
  ] as const) {
    const job = l.task(id);
    assert.equal(job.status, 'submitted');
    assert.equal(job.version, v);
    assert.ok(job.interventions.every((i) => i.outcome === 'applied'));
    assert.equal(replies('alice').filter((m) => m.taskId === id).length, 1);
    assert.equal(w.read('alice', id, v).markdown, '## Evidence\nReport only ' + v);
    control('alice', id, 'accept');
  }
  await until(() => state(wx.sessionId)?.archived && state(wy.sessionId)?.archived);
  assert.equal(w.desk('alice').history.length, 2);
  assert.equal(l.task(x).interventions[1]?.from, 'worker');
  assert.equal(app.messages.page(wx.sessionId).messages[0]?.delivery, 'delivered');
  assert.equal(l.task(x).interventions[0]?.from, 'bot');
  assert.equal(l.task(y).interventions[0]?.from, 'panel');
});

test('reuse wakes the original archived member, independent review uses a clean thread, duplicate IDs are stable', async (t) => {
  const { w, l, control, task, worker, state, cmd, store } = team(t);
  cmd('a', 'bot', { name: 'Alice' });
  const first = task('a', 'paper', 'deliver', { id: 'initial' });
  assert.equal(task('a', 'paper', 'deliver', { id: 'initial' }), first);
  assert.throws(() => task('a', 'other', 'deliver', { id: 'initial' }), /command_id_conflict/);
  await until(() => l.task(first).status === 'submitted');
  assert.throws(() => task('a', 'v2', 'read', { previousTaskId: first, mode: 'continue' }), /not_reusable/);
  const prev = worker(first);
  const binding = () => store.sessions().find((s) => s.id === prev.sessionId)?.binding?.nativeId;
  const thread = binding();
  control('a', first, 'accept');
  await until(() => state(prev.sessionId)?.archived);
  const next = task('a', 'paper v2', 'read', { previousTaskId: first, mode: 'continue' });
  const independent = task('a', 'paper verify', 'fresh', { previousTaskId: first, mode: 'independent' });
  await until(() => l.task(next).progress && l.task(independent).progress);
  assert.equal(worker(next).id, prev.id);
  assert.equal(binding(), thread);
  assert.equal(state(prev.sessionId)?.archived, false);
  assert.notEqual(worker(independent).id, prev.id);
  assert.throws(() => task('a', 'duplicate', 'read', { workerId: prev.id }), /worker_busy/);
  assert.deepEqual(
    w
      .desk('a')
      .current.map((r) => r.taskId)
      .sort(),
    [next, independent].sort(),
  );
});

test('one canonical task per request across peers and projects, revocation removes all result links', async (t) => {
  const { w, l, task, cmd, replies, control } = team(t);
  for (const sid of ['alice', 'bob', 'carol']) cmd(sid, 'bot', { name: sid });
  const project = cmd('alice', 'project', { projectId: 'sleep', name: '睡眠' });
  const access = (mode: string) => cmd('alice', 'access', { mode, projectId: 'sleep' });
  access('view');
  assert.throws(() => task('alice', 'no', 'deliver', { projectId: 'sleep' }), /delegation_denied/);
  access('delegate');
  const p = task('alice', 'study', 'deliver', { projectId: 'sleep' });
  const other = task('alice', 'review', 'deliver', { ownerId: 'bob' });
  const own = task('alice', 'figures', 'deliver');
  await until(() => ['alice','bob',project.sessionId].every(sid =>
    replies(sid).some((m) => m.text.includes('Report only'))));
  assert.equal(replies('alice').filter(m => m.text.includes('Report only')).length,1);
  const desk = w.desk('alice');
  assert.deepEqual(
    desk.current.map((c) => c.number),
    [1, 1, 1],
  );
  assert.deepEqual(desk.current.map((c) => c.taskId).sort(), [p, other, own].sort());
  assert.equal(w.desk('bob').current[0]?.taskId, other);
  assert.equal(w.desk('carol').current.length, 0);
  assert.equal(w.desk(project.memberId!).current[0]?.taskId, p);
  assert.equal(l.task(other).ownerId, 'bob');
  assert.equal(l.task(other).origin.botId, 'alice');
  assert.equal(l.task(other).reportTo.sessionId, 'alice');
  assert.ok(!('brief' in w.detail('alice', other)));
  assert.ok(!w.detail('alice', other).summary.executor?.sessionId);
  assert.throws(() => control('alice', p, 'accept'), /action_unavailable/);
  assert.throws(() => w.detail('carol', p), /task_not_found/);
  assert.match(w.read('alice', p, 1).markdown, /Report only/);
  access('none');
  assert.equal(w.desk('alice').current.length, 2);
  assert.throws(() => w.detail('alice', p), /task_not_found/);
  assert.throws(() => w.read('alice', p, 1), /task_not_found/);
  assert.equal(w.changes('alice', desk.cursor).reset, true);
  assert.ok(!JSON.stringify(w.changes('alice', 0)).includes(p));
  control(project.sessionId, p, 'accept');
  const joined = access('join');
  assert.equal(joined.memberId, access('join').memberId);
  assert.notEqual(joined.memberId, project.memberId);
  assert.equal(w.desk('alice').history[0]?.taskId, p);
  assert.notEqual(l.member(joined.memberId!).sessionId, 'alice');
});

test('interruption after a native delegation demands explicit verification, no replay', async (t) => {
  const { app, l, cmd, task, control, worker, state } = team(t);
  cmd('lead', 'bot', { name: 'lead' });
  const id = task('lead', 'subagent', 'native-unknown');
  await until(() => l.task(id).progress);
  const sid = worker(id).sessionId;
  control('lead', id, 'pause');
  await until(() => l.task(id).status === 'needs_check');
  const review = state(sid)?.review;
  assert.equal(review?.stop?.native, 'unknown');
  assert.equal(review?.stop?.effects, 'none');
  assert.equal(l.task(id).interventions.at(-1)?.outcome, 'uncertain');
  assert.throws(() => control('lead', id, 'resume'), /review_required/);
  await app.command({ id: 'confirm', kind: 'confirm', sessionId: sid, reviewId: review!.id });
  await app.command({ id: 'res', kind: 'resume', sessionId: sid });
  assert.equal(l.task(id).run, 1);
  control('lead', id, 'cancel');
  assert.equal(l.task(id).status, 'cancelled');
});

test('manual creation pins visibility, inheritance and props have no effect on authority or host lifetime', async (t) => {
  const { l, cmd, task, control, w, state } = team(t);
  const pet = { kind: 'rabbit', color: '#abcd11' };
  const red = { kind: 'cat', color: '#dd0022' };
  cmd('a', 'bot', { name: 'A', pet });
  cmd('b', 'bot', { name: 'B' });
  const { sessionId, workerId } = cmd('a', 'worker', { name: 'Mira' });
  const profile = () => w.desk('a').members.find((m) => m.id === workerId)!;
  assert.equal(profile().visible, true);
  assert.equal(state(sessionId), undefined);
  assert.deepEqual(profile().pet, pet);
  cmd('a', 'profile', { pet: red });
  assert.deepEqual(profile().pet, red);
  cmd(sessionId, 'profile', { pet, tool: 'lens' });
  assert.deepEqual(profile().pet, pet);
  assert.equal(profile().inherits, false);
  cmd(sessionId, 'profile', { pet: null });
  assert.deepEqual(profile().pet, red);
  assert.equal(profile().inherits, true);
  assert.throws(() => task('b', 'borrow', 'deliver', { workerId }), /worker_out_of_scope/);
  assert.throws(() => cmd(sessionId, 'profile', { role: 'bot' }), /unknown_field/);
  const id = task('a', 'new', 'deliver', { workerId, prop: 'graph' });
  assert.equal(profile().displayTool, 'lens');
  await until(() => l.task(id).status === 'submitted');
  control('a', id, 'accept');
  await until(() => !state(sessionId)?.active);
  assert.equal(profile().archived, false);
  assert.equal(profile().visible, true);
  assert.equal(profile().busy, false);
  cmd(sessionId, 'profile', { pinned: false });
  assert.equal(profile().archived, false);
  assert.equal(profile().visible, false);
  assert.equal(state(sessionId)?.loaded, true);
});

test('report bytes must verify before use, rework retains older versions, no symlink traversal', async (t) => {
  const { root, l, cmd, task, control, w } = team(t);
  cmd('a', 'bot', { name: 'A' });
  const id = task('a', 'new', 'deliver');
  await until(() => l.task(id).status === 'submitted');
  const before = w.read('a', id, 1);
  control('a', id, 'rework', 'revise');
  await until(() => l.task(id).status === 'submitted');
  assert.equal(l.task(id).reports.length, 2);
  assert.equal(w.read('a', id, 1).markdown, before.markdown);
  const current = w.read('a', id, 2);
  assert.notEqual(current.report.digest, before.report.digest);
  const dir = w.files.workspace(l.task(id).scope);
  writeFileSync(join(dir, 'reports', current.report.name), current.markdown.replace('2', '3'));
  assert.throws(() => w.read('a', id, 2), /report_changed/);
  assert.throws(() => control('a', id, 'accept'), /report_changed/);
  assert.equal(l.task(id).status, 'submitted');
  symlinkSync(dir, join(root, 'bots', 'alias'));
  assert.throws(() => w.files.workspace({ kind: 'private', id: 'alias' }), /unsafe_work_directory/);
});

test('withdraw or edit only invalidates dependent work and prevents delivery even at cold startup', async (t) => {
  let waiting = false;
  const { app, chat, task, control, l, replies, worker } = team(t, { pressure: () => waiting });
  await chat('alice', 'original', 'source');
  await until(() => replies('alice').length);
  waiting = true;
  const basedOn = [{ messageId: 'source', version: 1 }];
  const affected = task('alice', 'linked', 'deliver', { basedOn });
  const unrelated = task('alice', 'unlinked', 'deliver');
  await app.command({
    sessionId: 'alice',
    kind: 'edit',
    id: 'edit',
    messageId: 'source',
    text: 'new',
    version: 1,
  });
  assert.throws(() => task('alice', 'invalid', 'deliver', { basedOn }), /stale_reference/);
  assert.ok(l.task(affected).stale);
  assert.throws(() => control('alice', affected, 'resume'), /action_unavailable/);
  waiting = false;
  await app.sweep();
  await until(() => l.task(unrelated).status === 'submitted');
  assert.equal(l.task(affected).reports.length, 0);
  assert.equal(l.task(affected).status, 'needs_check');
  assert.ok(!l.activity(l.task(affected), 0).some((e) => e.kind === 'started'));
  assert.ok(!replies(worker(affected).sessionId).length);
  control('alice', affected, 'cancel');
  const second = task('alice', 'linked', 'deliver', { basedOn: [{ messageId: 'source', version: 2 }] });
  await until(() => l.task(second).status === 'submitted');
  await app.command({ sessionId: 'alice', kind: 'withdraw', id: 'drop', messageId: 'source', version: 2 });
  assert.throws(() => app.work.read('alice', second, 1), /report_not_found/);
});

test('revoke before model delivery blocks old notifications even after regrant, project still finishes', async (t) => {
  const { app, l, w, cmd, task, replies, state, chat } = team(t);
  await chat('alice', 'hold', 'held');
  await until(() => state('alice')?.active?.phase === 'running');
  const p = cmd('alice', 'project', { projectId: 'study', name: 'Study' });
  const access = (mode: string) => cmd('alice', 'access', { projectId: 'study', mode });
  access('delegate');
  const id = task('alice', 'study task', 'deliver', { projectId: 'study' });
  await until(() => l.task(id).status === 'submitted' && !!replies(p.sessionId).length);
  cmd(p.sessionId,'control',{taskId:id,action:'accept',version:l.task(id).version,from:'panel'});
  await until(() => state('alice')?.queue.length);
  const before = app.inbox.page('phone');
  const result = before.items.find((i) => i.kind === 'result' && i.taskId === id)!;
  assert.equal(result.sessionId, 'alice');
  app.inbox.command('phone', { kind: 'ack', itemId: result.id, revision: result.revision });
  access('none');
  const changed = app.inbox.page('phone', before.cursor).items.find((i) => i.id === result.id);
  assert.equal(changed,undefined); // Already closed upon acceptance, no new alert on revoke.
  assert.equal(result.closed,true);
  assert.equal(result.notify,false);
  assert.equal(w.desk('alice').current.length, 0);
  access('view');
  await chat('alice', 'next');
  await app.command({ sessionId: 'alice', id: 'end', kind: 'stop', turnId: 'held' });
  await until(() => replies('alice').some((m) => m.text === 'next'));
  assert.equal(
    replies('alice').some((m) => m.text.includes('Report only')),
    false,
  );
  assert.equal(w.desk(p.memberId!).history[0]?.status, 'accepted');
});

test('HTTP work commands are validated, durable, and a client cannot forge submissions', async (t) => {
  const { app } = team(t);
  const token = 'local'.repeat(8);
  const server = await listen(app, { token });
  const request = async (path: string, input?: unknown) => {
    const response = await fetch('http://127.0.0.1:' + server.port + '/v1/work' + path, {
      method: input ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: input ? JSON.stringify(input) : undefined,
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  try {
    const s = 'alice';
    const body = { id: 'initialize', sessionId: s, kind: 'bot', name: 'Alice' };
    const init = await request('', body);
    assert.equal(init.status, 200);
    assert.deepEqual(await request('', body), init);
    assert.equal((await request('', { ...body, name: 'Other' })).status, 409);
    assert.equal((await request('?botId=alice&user=bob')).status, 400);
    assert.equal((await request('?botId=alice')).status, 200);
    const run = await request('', {
      id: 'job',
      kind: 'delegate',
      sessionId: s,
      title: 'review',
      brief: 'deliver',
    });
    const id = String(run.body.taskId);
    assert.equal(run.status, 200);
    const worker = app.work.ledger.member(String(run.body.workerId));
    const forged = await request('', {
      id: 'forged',
      kind: 'submit',
      sessionId: worker.sessionId,
      taskId: id,
      version: 1,
      summary: 'report',
      markdown: 'forged',
    });
    assert.equal(forged.status, 403);
    await until(() => app.work.ledger.task(id).status === 'submitted');
    const query = '?botId=alice&taskId=' + id;
    assert.equal((await request('/task' + query)).status, 200);
    assert.equal(
      (await request('/report' + query + '&version=1')).body.markdown,
      '## Evidence\nReport only 1',
    );
    assert.equal((await request('/changes?botId=alice&after=0')).status, 200);
    assert.equal((await request('/changes?botId=alice&after=999999')).status, 409);
  } finally {
    await server.close();
  }
});

for (const example of ['ended', 'idle', 'active']) {
  test('parent interrupt delegates native lifecycle to Codex: ' + example, async (t) => {
    const { l, cmd, task, worker, state, control, store } = team(t);
    cmd('lead', 'bot', { name: 'lead' });
    const id = task('lead', 'test', 'native-' + example);
    await until(() => l.task(id).progress);
    const sid = worker(id).sessionId;
    control('lead', id, 'pause');
    await until(() => l.task(id).status !== 'pausing');
    assert.equal(l.task(id).status, example === 'active' ? 'needs_check' : 'paused');
    assert.equal(state(sid)?.review?.stop?.native, example === 'active' ? 'busy' : undefined);
    assert.equal(store.after(0).filter((x) => x.event.type === 'session.stopping').length, 1);
    assert.equal(l.roster(l.bot('lead')).length, 2);
    assert.doesNotMatch(JSON.stringify(store.after(0)), /child-secret/);
  });
}

test('ten distinct versions by default, with no extra Worker run on final review', async t => {
  const { cmd, task, l, script, replies, state } = team(t);
  cmd('owner', 'bot', { name:'Owner' });
  const id = task('owner','iterations','deliver');
  for (let version = 1; version <= 10; version++) {
    await until(() => replies('owner').some(m => m.text.endsWith('Report only ' + version)) &&
      !state('owner')?.active);
    const current = l.task(id);
    assert.equal(current.reports.length, version);
    assert.equal(current.reviewStop, version === 10 ? 'budget' : undefined);
    const answer = await script('owner','work_control',{
      key:'revise'+version, action:'rework', taskId:id, version, text:'new evidence '+version,
    });
    assert.equal(answer === 'review_limit', version === 10);
  }
  await script('owner','work_control',{ key:'review', action:'accept', taskId:id, version:10 });
  assert.equal(l.task(id).status,'accepted');
  assert.equal(l.task(id).run,10);
});

test('budget and unchanged content stop automatic rework but still permit owner acceptance', async (t) => {
  const { cmd, task, control, l, w, app, script, state, replies } = team(t);
  const reviewed = (n: number) => replies('alice').filter(m => m.status === 'complete').length === n &&
    !state('alice')?.active;
  cmd('alice', 'bot', { name: 'Alice' });
  const id = task('alice', 'paper', 'deliver', { maxReports: 1 });
  await until(() => l.task(id).status === 'submitted' && reviewed(1));
  const status = () => w.detail('alice', id).summary.review;
  assert.deepEqual(status(), { maxReports: 1, submitted: 1, stopped: 'budget' });
  const get = () => app.inbox.page('phone').items.filter((i) => i.taskId === id && !i.closed);
  assert.deepEqual(get(), []);
  const attempt = await script('alice', 'work_control', {
    key: 'next',
    action: 'rework',
    taskId: id,
    version: 1,
    text: 'go on',
  });
  assert.equal(attempt, 'review_limit');
  assert.equal(l.task(id).version, 1);
  control('alice', id, 'rework', 'second check');
  await until(() => l.task(id).reports.length === 2 && reviewed(3));
  assert.deepEqual(status(), { maxReports: 2, submitted: 2, stopped: 'budget' });
  await script('alice', 'work_control', {
    key: 'accept-last', action: 'accept', taskId: id, version: l.task(id).version,
  });
  assert.equal(l.task(id).status, 'accepted');
  assert.equal(status().stopped, undefined);
  assert.equal(get().length, 0);
  const repeat = task('alice', 'fixed', 'repeat', { maxReports: 4 });
  await until(() => l.task(repeat).status === 'submitted' && reviewed(5));
  control('alice', repeat, 'rework', 'revise');
  await until(() => l.task(repeat).reports.length === 2 && reviewed(6));
  assert.equal(l.task(repeat).reviewStop, 'unchanged');
  const revision = { taskId: repeat, version: l.task(repeat).version };
  assert.equal(await script('alice','work_control',{
    ...revision, key:'again', action:'rework', text:'retry'
  }), 'review_limit');
  await script('alice','work_control',{ ...revision, key:'verified', action:'accept' });
  assert.equal(l.task(repeat).status,'accepted');
  assert.equal(l.task(repeat).reports.length, 2);
  assert.throws(() => task('alice', 'too big', 'repeat', { maxReports: 200 }), /invalid_review_budget/);
});

test('the last report goes to its owner and only returns to the entry Bot after acceptance', async t => {
  const { cmd, task, l, script, replies, state } = team(t);
  for (const name of ['entry','owner']) cmd(name,'bot',{ name });
  const id = task('entry','last review','deliver',{ ownerId:'owner', maxReports:1 });
  await until(() => replies('owner').some(m => m.text.includes('Report only')) && !state('owner')?.active);
  const latest = l.task(id);
  assert.equal(latest.reviewStop, 'budget');
  assert.equal(replies('entry').length,0);
  const accept = { key:'verify', action:'accept', taskId:id, version:latest.version };
  assert.equal(await script('entry','work_control',accept),'action_unavailable');
  await script('owner','work_control',accept);
  await until(() => l.task(id).status === 'accepted' && replies('entry').length === 2);
  assert.equal(l.task(id).reports.length, 1);
});

test('a named exclusive resource remains unavailable after an uncertain stop, until the executor is reconciled', async (t) => {
  const { cmd, task, control, worker, l, app, state } = team(t);
  cmd('lead', 'bot', { name: 'lead' });
  cmd('other', 'bot', { name: 'other' });
  const claim = { resourceId: 'report' };
  const id = task('lead', 'check', 'native-unknown', claim);
  await until(() => l.task(id).progress);
  const sid = worker(id).sessionId;
  const competing = () => task('lead', 'replacement', 'deliver', claim);
  assert.throws(competing, /resource_busy/);
  const other = task('other', 'unrelated', 'deliver', claim);
  control('lead', id, 'pause');
  await until(() => l.task(id).status === 'needs_check');
  control('lead', id, 'cancel');
  assert.throws(competing, /resource_busy/);
  await until(() => l.task(other).status === 'submitted');
  await app.command({ id: 'checked', kind: 'confirm', sessionId: sid, reviewId: state(sid)!.review!.id });
  const fresh = competing();
  await until(() => l.task(fresh).status === 'submitted');
  assert.equal(l.task(fresh).number, 2);
  assert.equal(l.task(fresh).run, 1);
});

test('when several human inputs reach one turn only local short previews help the model select its sources', async (t) => {
  const { app, chat, state } = team(t);
  await chat('alice', 'hold', 'first');
  await until(() => state('alice')?.active?.phase === 'running');
  const label = 'review this material ';
  await chat('alice', label + 'X'.repeat(300), 'second');
  await until(() => !state('alice')?.active);
  const hints = () => app.messages.deliveredInputs('alice', 'first', true);
  const ids = [
    { messageId: 'first', version: 1 },
    { messageId: 'second', version: 1 },
  ];
  assert.deepEqual(app.messages.deliveredInputs('alice', 'first'), ids);
  assert.deepEqual(hints(), [
    { ...ids[0], preview: 'hold' },
    { ...ids[1], preview: label + 'X'.repeat(160 - label.length) },
  ]);
  assert.deepEqual(app.messages.deliveredInputs('other', 'first', true), []);
  await app.command({
    kind: 'withdraw',
    id: 'remove-second',
    sessionId: 'alice',
    messageId: 'second',
    version: 1,
  });
  assert.deepEqual(hints(), [ids[0]]);
});

test('duplicate assignment keys follow the goal and engine, and only humans can explicitly start more copies',async t=>{
  const {cmd,w,chat,l,state,task,control} = team(t,{chatEngines:engineFixture(t)});
  cmd('owner','bot',{name:'Owner'});
  const parentTaskId = task('owner','review','research');
  await chat('owner','hold','lead');
  await until(()=>state('owner')?.active?.phase==='running');
  const run = (id:string, extra: Record<string,unknown>={}) => w.command({
    sessionId:'owner',kind:'delegate',id,title:id,brief:'review results',parentTaskId,...extra
  },{turnId:'lead',member:l.bot('owner'),basedOn:[]}).taskId!;
  const first=run('one');
  assert.equal(run('one'),first);
  assert.throws(()=>run('two',{brief:'review   results'}),/duplicate_assignment/);
  assert.notEqual(run('three',{workerProvider:'claude'}),first);
  control('owner',first,'cancel');
  await until(()=>l.task(first).status==='cancelled');
  const second=run('retry');
  control('owner',second,'cancel');
  await until(()=>l.task(second).status==='cancelled');
  assert.throws(()=>run('again'),/duplicate_assignment/);
  assert.ok(task('owner','explicit','review results',{parentTaskId}));
});

test('repeated revision pauses the same instruction only, without blocking acceptance',async t=>{
  const {cmd,task,l,state,replies,script} = team(t);
  cmd('owner','bot',{name:'Owner'});
  const taskId = task('owner','recheck','deliver');
  for(let version=1;version<=3;version++){
    await until(()=>replies('owner').some(m=>m.text.endsWith('Report only '+version)) && !state('owner')?.active);
    const result=await script('owner','work_control',{key:'retry'+version,action:'rework',taskId,version,
      text:version===2?'check   again':'check again'});
    assert.equal(result==='repeated_revision',version===3);
  }
  assert.equal(l.task(taskId).run,3);
  await script('owner','work_control',{key:'accept',action:'accept',taskId,version:3});
  assert.equal(l.task(taskId).status,'accepted');
});

test('failed shell loop pauses a single Worker and leaves the other task running',async t=>{
  const {cmd,task,l,worker,state} = team(t);
  cmd('owner','bot',{name:'Owner'});
  const other = task('owner','other','research');
  const id = task('owner','loop','shell-loop');
  // A failed command can still have side effects. Preserve the native review.
  await until(()=>l.task(id).status==='needs_check');
  const slot=state(worker(id).sessionId);
  assert.equal(slot?.paused,true);
  assert.equal(slot?.review?.reason,'check_interruption');
  assert.equal(l.task(other).status,'running');
  assert.equal(l.db.prepare("SELECT count(*) n FROM dispatches WHERE task=? AND json_extract(data,'$.reason')='repeated_failure'").get(id)!.n,1);
  assert.equal(l.activity(l.task(id),0).filter(e=>e.kind==='repeated_failure').length,1);
  assert.equal(l.task(id).checkpoint?.reason,'pause');
});
