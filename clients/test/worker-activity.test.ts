import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Desk, Member, Session, Task } from '../src/api.ts';
import { activityLookup, delegatedWorkers, workerRows, workerSummary } from '../src/context.ts';
import { setLocale } from '../src/locale.ts';

const worker = (id: string, extras?: Partial<Member>) => ({
  id, sessionId: 'session-' + id, role: 'worker', managerId: 'atlas', busy: true, ...extras,
} as Member);
const session = (m: Member, extras: Partial<Session> = {}) =>
  ({ id: m.sessionId, queue: [], ...extras } as Session);
const failed: NonNullable<Session['recovery']> = {
  id: 'resume', category: 'unknown', status: 'failed', method: 'thread/resume',
  stage: 'resume', reason: 'engine_rpc_error', retries: 3,
};

test('failed recovery with two managed notices stays visible after cancellation and counts as pending', () => {
  const retry = worker('95', { temporary:true });
  const check = worker('134', { taskId:'open', taskStatus:'needs_check', needsHuman:true });
  const members = [retry, check, worker('unrelated', {managerId:'other'}), worker('archived', {archived:true})];
  const queue = ['notice_a', 'notice_b'];
  const lookup = activityLookup(members, [session(retry, { recovery: failed, queue,
    queueItems: queue.map(id => ({id, managed:true, ref:undefined, taskId:undefined})),
  })]);
  const desk = {
    history:[{taskId:'closed', workerId:retry.id, status:'cancelled', updatedAt:1}],
    current:[{taskId:'open', workerId:check.id, status:'needs_check', updatedAt:2}],
  } as Desk;
  const rows = workerRows(members, lookup, desk, 'atlas');
  assert.deepEqual(rows.map(w => [w.m.id, w.status]), [['134','待检查'],['95','待重试']]);
  assert.equal(rows[1].task, undefined);
  assert.equal(lookup(retry).status, rows[1].status);
  assert.equal(workerSummary(rows).status, '0 个活跃 · 待处理 2');
  assert.equal(retry.busy, true);
  try {
    setLocale('en');
    assert.equal(lookup(retry).status, 'Retry needed');
    assert.equal(workerSummary(rows).status, '0 active · 2 pending');
  } finally { setLocale('zh-CN'); }
});

test('only live execution contributes to activity, with queue and inactive members sorted below', () => {
  const members = [worker('idle', {busy:false}), worker('pending'), worker('queued', {taskStatus:'queued'}),
    worker('live'), worker('hidden', {temporary:true,busy:false}), worker('submitted', {taskStatus:'submitted'})];
  const lookup = activityLookup(members, [
    session(members[1], {queue:['notice']}),
    session(members[3], {queue:['next'], active:{turnId:'a', phase:'running', questions:[]}}),
  ]);
  const rows = workerRows(members, lookup);
  assert.deepEqual(rows.map(w => w.status), ['运行中', '待投递', '排队中', '待负责人验收', '空闲']);
  assert.equal(workerSummary(rows).status, '1 个活跃');
  assert.equal(workerSummary(rows.slice(1)).status, '0 个活跃');
  assert.equal(workerSummary(rows.slice(-1)).status, '1 个空闲');
});

test('an assigned worker may be waiting, recovering or stopped between turns', () => {
  const m = worker('one', {taskId:'job', taskStatus:'running'});
  const read = (extras: Partial<Session>) => activityLookup([m], [session(m, extras)])(m);
  assert.equal(read({waiting:'capacity'}).status, '排队中');
  assert.equal(read({paused:true}).order, 3);
  assert.equal(read({}).order, 2);
  assert.equal(read({recovery:{...failed, category:'quota', reason:'quota_exhausted'}}).order, 0);
  for (const status of ['waiting','retrying','checking','running'] as const)
    assert.equal(read({recovery:{...failed, status}}).order, status === 'running' ? 1 : 2);
  for (const phase of ['starting','stopping','running'] as const)
    assert.equal(read({active:{phase, turnId:'a', questions:[]}}).order, phase === 'running' ? 1 : 2);
});

test('a waiting task only counts when there is a confirmed running background job', () => {
  const m = worker('job', {taskId:'job', taskStatus:'waiting', waitingForJob:true});
  const state = (job?: Partial<NonNullable<Task['backgroundJob']>>) => activityLookup([m], [],
    [{taskId:'job', backgroundJob:job} as Task])(m);
  assert.equal(state().order, 2);
  assert.equal(state({status:'running',wakeAt:42}).status, '定时等待');
  assert.equal(state({status:'running',stopRequestedAt:42}).order, 2);
  assert.equal(state({status:'running'}).order, 1);
});

test('delegated work uses session recovery when available and still supports a desk-only executor', () => {
  const m = worker('retry', {taskId:'retry', taskStatus:'running'});
  const lookup = activityLookup([m], [session(m, {recovery:failed})]);
  const current = ['other','retry'].map((id,i) => ({taskId:id, related:true, ownerId:'atlas',
    executor:{id}, status:'running', updatedAt:2-i} as Task));
  const desk = {botId:'lead',current} as Desk;
  const rows = delegatedWorkers({id:'lead'} as Member, [m], desk, lookup);
  assert.deepEqual(rows.map(t => lookup(undefined,t).status), ['待重试','运行中']);
});
