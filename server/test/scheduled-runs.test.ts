import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { workTools } from '../src/work/tools.ts';
import { fixture, until } from './util.ts';
import { team } from './team.ts';

const start = Date.parse('2026-01-05T00:00Z');
const day = 86400000;
const daily = {
  text: 'research',
  title: 'Review',
  mode: 'worker',
  time: '08:01',
  timeZone: 'Asia/Shanghai',
  weekdays: [1, 2, 3, 4, 5, 6, 7],
};
function setup(t: TestContext) {
  let now = start;
  const s = team(t, { clock: () => now });
  const m = s.w.register('papers', 'Research');
  const b = s.w.board;
  let serial = 0;
  const command = (action: string, extra: Record<string, unknown> = {}) =>
    b.command({ kind: 'routine', id: 'plan' + ++serial, sessionId: m.sessionId, action, ...extra }).routine!;
  const create = (extra?: Record<string, unknown>) => command('create', { ...daily, ...extra });
  const plan = () => s.w.desk(m.id).routines[0]!;
  const last = () => plan().runs[0]!;
  const advance = (ms: number) => {
    now += ms;
    b.due();
  };
  const call = async (id: string, name: string, a: Record<string, unknown> = {}) => {
    const w = s.worker(id);
    const tool = workTools(s.w, w, s.l.state(w.sessionId)!).find((x) => x.name === name)!;
    return JSON.parse(await tool.run(a, new AbortController().signal));
  };
  const accept = async (id: string) => {
    await until(() => s.l.task(id).status === 'submitted');
    s.control(m.sessionId, id, 'accept');
    await until(() => s.worker(id).archived);
  };
  return { ...s, m, b, command, create, plan, last, advance, call, accept };
}

test('editing only the title keeps the running Worker and its assignment', async t => {
  const s = setup(t);
  const r = s.create();
  s.advance(60000);
  const task = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(task).progress);
  const before = s.plan();
  const renamed = s.command('edit',{...daily,routineId:r.id,revision:r.revision,title:'Literature review'});
  assert.deepEqual(s.plan(),{...before,revision:renamed.revision,title:'Literature review'});
  assert.equal(s.l.task(task).status,'running');
  assert.equal(s.worker(task).routineId,r.id);
});

test('each heavy slot dispatches once without the Bot, keeps chat responsive, and verifies prior results and identifiers on demand', async (t) => {
  const s = setup(t);
  const r = s.create();
  s.advance(60000);
  const first = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(first).progress);
  assert.equal(s.worker(first).routineId, r.id);
  assert.equal(s.l.state('papers')?.active, undefined);
  await s.chat('papers', 'Hello');
  await until(() => s.replies('papers').length);
  assert.equal(s.l.task(first).status, 'running');
  assert.throws(() => s.command('run', { routineId: r.id, revision: 1 }), /routine_busy/);
  s.advance(day);
  assert.equal(s.last().state, 'skipped');
  assert.equal(s.plan().runs.length, 2);
  assert.deepEqual(await s.call(first, 'work_routine_read'), { reports: [] });
  s.control('papers', first, 'add', 'deliver-with-items');
  await s.accept(first);
  s.advance(day);
  const second = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(second).progress);
  assert.notEqual(s.worker(first).sessionId, s.worker(second).sessionId);
  assert.doesNotMatch(JSON.stringify(s.w.context(s.l.task(second))), /Report only/);
  const { reports } = await s.call(second, 'work_routine_read');
  assert.equal(reports[0].taskId, first);
  const args = { taskId: first, reportVersion: reports[0].reportVersion };
  assert.match((await s.call(second, 'work_routine_read', args)).text, /Report only/);
  await assert.rejects(
    s.call(second, 'work_routine_read', { ...args, reportVersion: 99 }),
    /routine_evidence_unavailable/,
  );
  const items = ['doi:example', 'another'];
  assert.deepEqual((await s.call(second, 'work_routine_read', { items })).seen, [true, false]);
  await assert.rejects(
    s.call(second, 'work_submit', {
      key: 'retry',
      taskId: second,
      version: 1,
      summary: 'done',
      markdown: 'doc',
      items,
    }),
    /duplicate_routine_item/,
  );
  assert.equal(s.l.task(second).reports.length, 0);
  s.command('pause', { routineId: r.id, revision: 1 });
  await until(() => s.l.task(second).status === 'cancelled');
  assert.equal(s.plan().status, 'paused');
});

test('tracking reuses an authorized Worker after archive, leaves unrelated work alone and refuses foreign Workers', async (t) => {
  const s = setup(t);
  s.w.register('other');
  const foreign = s.cmd('other', 'worker', { name: 'Mira' }).workerId!;
  assert.throws(() => s.create({ mode: 'track', workerId: foreign }), /invalid_worker/);
  const workerId = s.cmd('papers', 'worker', { name: 'Specialist' }).workerId!;
  s.cmd(s.l.member(workerId).sessionId, 'profile', { pinned: false });
  const r = s.create({ mode: 'track', workerId, text: 'deliver' });
  s.command('run', { routineId: r.id, revision: 1 });
  const first = s.last().taskId!;
  assert.equal(s.last().trial, true);
  await s.accept(first);
  assert.equal(s.worker(first).id, workerId);
  assert.equal(s.worker(first).routineId, undefined);
  s.advance(60000);
  const second = s.last().taskId!;
  await s.app.sweep();
  await s.accept(second);
  assert.notEqual(first, second);
  assert.equal(s.worker(second).id, workerId);
  const own = s.task('papers', 'Unrelated', 'research', { workerId });
  await until(() => s.l.task(own).progress);
  s.advance(day);
  assert.equal(s.last().state, 'worker_busy');
  s.command('cancel', { routineId: r.id, revision: 2 });
  assert.equal(s.l.task(own).status, 'running');
});

test('missing web capability is reported before dispatch, and an edit replaces pending work and invalidates old evidence', async (t) => {
  const s = setup(t);
  const r = s.create({ needsWeb: true });
  assert.equal(s.plan().missingSearch, true);
  s.advance(60000);
  assert.equal(s.last().state, 'web_unavailable');
  assert.ok(s.app.inbox.page('test').items.some((i) => i.reason === 'routine_blocked' && !i.closed));
  assert.equal(s.last().taskId, undefined);
  assert.equal(s.app.snapshot().sessions.length, 0);
  s.command('edit', { routineId: r.id, revision: 1, ...daily, text: 'deliver' });
  s.advance(day);
  const prior = s.last().taskId!;
  await s.app.sweep();
  await s.accept(prior);
  s.advance(day);
  const pending = s.last().taskId!;
  s.command('edit', { routineId: r.id, revision: 2, ...daily });
  assert.equal(s.l.task(pending).status, 'cancelled');
  s.advance(day);
  const current = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(current).progress);
  assert.deepEqual(await s.call(current, 'work_routine_read'), { reports: [] });
  await assert.rejects(
    s.call(current, 'work_routine_read', { taskId: prior, reportVersion: 1 }),
    /routine_evidence_unavailable/,
  );
  s.command('cancel', { routineId: r.id, revision: 3 });
  await until(() => s.l.task(current).status === 'cancelled');
});

test('a Worker sees only selected project updates and revoking access invalidates previous reports and in-flight work', async (t) => {
  const s = setup(t);
  for (const projectId of ['alpha', 'beta']) {
    s.cmd('home', 'project', { projectId, name: projectId });
    s.cmd('papers', 'access', { projectId, mode: 'view' });
  }
  s.create({ projectIds: ['alpha'] });
  s.advance(60000);
  const first = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(first).progress);
  assert.deepEqual(await s.call(first, 'work_routine_read', { projectId: 'alpha' }), { posts: [] });
  await assert.rejects(
    s.call(first, 'work_routine_read', { projectId: 'beta' }),
    /routine_evidence_unavailable/,
  );
  s.control('papers', first, 'add', 'deliver-with-items');
  await s.accept(first);
  s.advance(day);
  const next = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(next).progress);
  s.cmd('papers', 'access', { projectId: 'alpha', mode: 'none' });
  s.cmd('papers', 'access', { projectId: 'alpha', mode: 'view' });
  assert.equal(s.plan().status, 'invalid');
  assert.equal(s.l.task(first).stale, true);
  assert.equal(s.l.task(next).stale, true);
  assert.throws(() => s.w.read('papers', first, 2), /report_not_found/);
  await until(() => s.l.task(next).status === 'cancelled');
});

test('restart coalesces missed days and keeps a single durable execution and assignment per slot', async (t) => {
  let now = start;
  const root = mkdtempSync(join(tmpdir(), 'bm-slots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let taskId: string | undefined;
  for (let i = 0; i < 3; i++) {
    const store = new Store(join(root, 'state.db'), 'schedules', () => now);
    const app = new Runtime(store, {
      autoRegister: true,
      launch: { ...fixture, cwd: root },
      clock: () => now,
    });
    try {
      if (!i) {
        app.work.register('owner');
        app.work.board.command({
          kind: 'routine',
          id: 'create',
          sessionId: 'owner',
          action: 'create',
          ...daily,
        });
      } else {
        app.work.board.due();
        app.work.board.due();
        const runs = app.work.desk('owner').routines[0]!.runs;
        assert.equal(runs.length, 1);
        taskId ??= runs[0]!.taskId;
        assert.ok(taskId);
        assert.equal(runs[0]!.taskId, taskId);
        assert.equal(runs[0]!.at, start + 8 * day + 60000);
      }
    } finally {
      await app.shutdown();
      store.close();
    }
    now = start + 8 * day + 90000;
  }
});

test('a scheduled approval is routed to its owner and closing the schedule cannot replay it', async (t) => {
  const s = setup(t);
  const { routine } = JSON.parse(
    await s.script('papers', 'work_routine', {
      key: 'schedule',
      action: 'create',
      ...daily,
      text: 'decision',
    }),
  );
  s.advance(60000);
  const id = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.app.decisions.list('papers').items.length === 1);
  const request = s.app.decisions.list('papers').items[0]!;
  assert.equal(request.request.kind, 'approval');
  assert.deepEqual(request.path, [s.worker(id).sessionId, 'papers']);
  assert.equal(s.l.task(id).status, 'waiting');
  s.advance(day);
  assert.equal(s.last().state, 'skipped');
  s.command('cancel', { routineId: routine.id, revision: 1 });
  await until(() => s.l.task(id).status === 'cancelled');
  assert.equal(s.app.decisions.list('papers').items.filter((i) => i.available).length, 0);
  s.advance(day);
  assert.equal(s.plan(), undefined);
});

test('a board withdrawal invalidates the run that saw that exact post without stopping the schedule', async (t) => {
  const s = setup(t);
  const { sessionId } = s.cmd('home', 'project', { projectId: 'alpha', name: 'Team' });
  s.cmd('papers', 'access', { projectId: 'alpha', mode: 'view' });
  const post = s.b.command({ sessionId, kind: 'post', id: 'announce', text: 'Conference update' }).post!;
  s.create({ projectIds: ['alpha'] });
  s.advance(60000);
  const id = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(id).progress);
  const result = await s.call(id, 'work_routine_read', { projectId: 'alpha' });
  assert.equal(result.posts[0].text, 'Conference update');
  s.b.command({ sessionId, kind: 'withdraw', id: 'withdraw', ...post });
  assert.equal(s.l.task(id).stale, true);
  await until(() => s.l.task(id).status === 'cancelled');
  assert.equal(s.plan().status, 'active');
  s.advance(day);
  const next = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(next).progress);
  assert.deepEqual(await s.call(next, 'work_routine_read', { projectId: 'alpha' }), { posts: [] });
});

test('scheduled project updates are single-project, reviewed, optional, and recheck permission before acceptance', async (t) => {
  const s = setup(t);
  const projectId = 'paper';
  const p = s.cmd('admin', 'project', { projectId, name: 'Paper' });
  await s.script('papers', 'project_visit', { action: 'follow', projectId });
  const params = { projectIds: [projectId], notifyCoordinator: true };
  assert.throws(() => s.create(params), /human_preference/);
  const contact = (contact: boolean) => s.cmd('papers', 'channels', { projectId, contact });
  contact(true);
  s.create(params);
  s.advance(60000);
  const taskId = s.last().taskId!;
  await s.app.sweep();
  await until(() => s.l.task(taskId).progress);
  s.control('papers', taskId, 'add', 'deliver-with-items');
  await until(
    () =>
      s.l.task(taskId).status === 'submitted' &&
      !s.l.state('papers')?.active &&
      !s.l.state('papers')?.queue.length,
  );
  const version = s.l.task(taskId).version;
  const accept = (key: string) =>
    s.script('papers', 'work_control', {
      key,
      taskId,
      version,
      action: 'accept',
      projectUpdate: 'Review method B',
    });
  contact(false);
  assert.equal(await accept('first'), 'human_preference');
  assert.equal(s.l.task(taskId).status, 'submitted');
  contact(true);
  await accept('second');
  assert.equal(s.l.task(taskId).status, 'accepted');
  const posts = s.b.page(p.memberId!, projectId).items;
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]!.mentions, [p.memberId]);
  assert.equal(posts[0]!.text, 'Review method B');
});
