import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { inspectUpgrade } from '../scripts/upgrade-check.ts';
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { linuxRunner, jobProfiles, type Operation } from '../src/work/job-runner.ts';
import { fixture, until } from './util.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';

const project = { name: 'Research', projectId: 'study' };
const profile = {
  projectId: 'study',
  id: 'compute',
  name: 'compute',
  host: 'lab',
  cwd: '/work',
  argv: ['/bin/true'],
};
const running = {
  status: 'running',
  pid: 500,
  bootId: 'b'.repeat(36),
  startTicks: '42',
  started: 1,
  progress: { completed: 5, total: 10 },
};
const finished = { ...running, status: 'succeeded', finished: 100, exitCode: 0 };

for (const mode of ['manual', 'maintenance', 'checkpoint', 'idle-codex', 'legacy-codex', 'job', 'wait']) {
  const checkpoint = mode === 'checkpoint' || mode === 'idle-codex' || mode === 'legacy-codex';
  test(
    mode + ' resumes the same task and worker across two restarts, without repeating operations',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'bm-resume-'));
      const calls: string[] = [];
      let now = Date.now(),
        completed = false;
      const open = () =>
        new Runtime(new Store(join(root, 'local.db'), 'testing'), {
          clock: () => now,
          launch: { ...fixture, cwd: root },
          autoRegister: true,
          harness: {},
          jobs: {
            profiles: [profile],
            runner: async (op) => {
              calls.push(op.action);
              return completed ? finished : running;
            },
          },
        });
      let app = open();
      const shutdown = async () => {
        await app.shutdown();
        app.store.close();
      };
      t.after(async () => {
        await shutdown();
        rmSync(root, { recursive: true, force: true });
      });
      const restart = async () => {
        await shutdown();
        app = open();
      };
      const bot = app.work.command({
        kind: 'project',
        id: 'project',
        sessionId: 'entry',
        ...project,
      }).sessionId!;
      const brief =
        mode === 'maintenance' || checkpoint ? 'test-drain' : mode === 'manual' ? 'test-manual' : 'test-' + mode;
      const id = app.work.command({
        kind: 'delegate',
        id: 'delegate',
        sessionId: bot,
        brief,
        title: 'Study',
      }).taskId!;
      const task = () => app.work.ledger.task(id);
      const worker = task().executorId!;
      const control = (action: string) =>
        app.work.command({
          kind: 'control',
          id: action,
          sessionId: bot,
          from: 'panel',
          taskId: id,
          version: task().version,
          action,
        });
      if (mode === 'maintenance' || checkpoint) {
        await until(() => task().progress === 'saved');
        assert.equal(app.maintenance(true).ready, false);
        await until(() => app.maintenance().ready);
        assert.equal(task().status, 'queued');
        assert.equal(task().checkpoint?.next, 'wrap up');
        if (mode === 'legacy-codex') {
          const state = app.work.ledger.state(app.work.ledger.lookup(worker)!.sessionId)!;
          state.binding!.toolNames = ['tool_search'];
          app.store.record(state, { type: 'session.fixtureLegacy' });
        }
        if (checkpoint) {
          if (mode === 'checkpoint') {
            const scope = { projectId: project.projectId };
            const version = app.harness!.read(scope).compaction!.version;
            app.harness!.save({ ...scope, version, compaction: { codexRotation: 2 } }, 'server');
          }
          now+=25*60*60_000;
          const changed=app.store.db.prepare('UPDATE managed_threads SET used=220000,capacity=258400 WHERE session=?')
            .run(app.work.ledger.lookup(worker)!.sessionId);
          assert.equal(changed.changes,1);
        }
        await app.command({ kind: 'message', id: 'during', text: 'hi', sessionId: bot });
        assert.ok(app.maintenance().queued);
      } else {
        if (mode === 'manual') await until(() => task().progress);
        else await until(() => task().status === 'waiting');
        if (mode === 'job') {
          assert.equal(app.work.jobs!.bindings('study').length, 1);
          assert.deepEqual(app.work.jobs!.bindings('other'), []);
          assert.equal(app.work.jobs!.summary(task())?.completed, 5);
        }
        control('pause');
        await until(() => task().status === 'paused');
        if (mode === 'job') {
          const sessionId = app.work.ledger.lookup(worker)!.sessionId;
          const view = () => app.snapshot().sessions.find(s => s.id === sessionId)!;
          await until(() => !view().active && !view().background);
          assert.equal(view().threads!.workerBlocked, false);
          await app.command({ id: 'rotateJob', kind: 'rotate', sessionId, revision: view().threads!.revision });
          assert.equal(view().threads!.pending, 'manual');
        }
        const progress = task().progress;
        await restart();
        assert.equal(task().progress, progress);
        assert.equal(task().status, 'paused');
        completed = true;
        now += 90_000;
        await app.sweep();
        await until(() => !app.work.jobs?.inFlight);
        assert.equal(task().status, 'paused');
        assert.equal(task().run, 1);
        app.maintenance(true);
        control('resume');
      }
      await restart();
      assert.equal(app.maintenance().preparing, false);
      await app.sweep();
      await until(() => !!task().reports.length);
      await app.sweep();
      assert.equal(task().run, 2);
      const records=app.store.db.prepare("SELECT reason FROM managed_threads WHERE reason='checkpoint'").all();
      assert.equal(records.length,mode==='checkpoint'?1:0);
      assert.equal(app.store.db.prepare("SELECT count(*) n FROM managed_threads WHERE reason='tool_catalog'").get()?.n,
        mode === 'legacy-codex' ? 1 : 0);
      if (mode === 'job')
        assert.equal(app.store.db.prepare("SELECT count(*) n FROM managed_threads WHERE reason='manual'").get()?.n, 1);
      assert.equal(task().executorId, worker);
      assert.equal(task().reports.length, 1);
      assert.equal(calls.filter((a) => a === 'start').length, mode === 'job' ? 1 : 0);
    },
  );
}

test('legacy Worker hands off on explicit resume after failed job follow-up, without restarting the job', async (t) => {
  let now = Date.now();
  const calls: string[] = [];
  const { app, cmd, control, l, task, worker } = team(t, {
    clock: () => now,
    harness: {},
    jobs: {
      profiles: [profile],
      runner: async (op) => {
        calls.push(op.action);
        return op.action === 'start' ? running : finished;
      },
    },
  });
  const bot = cmd('entry', 'project', project).sessionId!;
  const id = task(bot, 'study', 'test-catalog-recovery');
  await until(() => l.task(id).status === 'waiting');
  const { sessionId } = worker(id);
  const state = () => l.state(sessionId)!;
  await until(() => !state().active);
  now += 90_000;
  await app.sweep();
  await until(() => !!state().review && l.task(id).status === 'needs_check');
  assert.equal(state().review!.reason, 'tool_description_too_long');
  assert.ok(l.task(id).checkpoint!.run < l.task(id).run);
  const legacy = state().binding!;
  legacy.toolNames = ['botmeld_ask', 'tool_search'];
  app.store.record(state(), { type: 'session.fixtureLegacy' });
  assert.throws(() => control(bot, id, 'resume'), /review_required/);
  await app.command({ kind: 'confirm', sessionId, id: 'checked', reviewId: state().review!.id });
  await app.command({ kind: 'resume', sessionId, id: 'unpause' });
  assert.equal(state().queue.length, 0);
  assert.equal(l.task(id).status, 'needs_check');
  assert.equal(state().binding!.nativeId, legacy.nativeId);
  control(bot, id, 'resume');
  await until(() => !!l.task(id).reports.length);
  assert.notEqual(state().binding!.nativeId, legacy.nativeId);
  assert.ok(!state().binding!.toolNames!.includes('tool_search'));
  assert.equal(app.store.db.prepare("SELECT count(*) n FROM managed_threads WHERE reason='tool_catalog'").get()?.n, 1);
  assert.equal(l.task(id).reports.length, 1);
  assert.equal(calls.filter(a => a === 'start').length, 1);
});

test('lost receipt, probes, PID reuse, cancellation and authority do not restart a job', async (t) => {
  let now = Date.now();
  const ops: Operation[] = [];
  const { app, cmd, control, l, task } = team(t, {
    clock: () => now,
    harness: {},
    jobs: {
      profiles: [profile],
      runner: async (op) => {
        ops.push(op);
        if (op.action === 'start') throw Error('lost reply');
        if (op.action === 'cancel') return { ...finished, status: 'cancelled', exitCode: -15 };
        return ops.length === 2 ? running : { ...finished, startTicks: '99' };
      },
    },
  });
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'study', 'test-job');
  const read = () => app.work.jobs!.summary(l.task(id));
  await until(() => l.task(id).status === 'waiting');
  assert.equal(read()?.status, 'unknown');
  const tick = async () => {
    now += 60000;
    await app.sweep();
    await until(() => !app.work.jobs?.inFlight);
  };
  await tick();
  assert.equal(read()?.status, 'running');
  await tick();
  assert.equal(read()?.status, 'unknown');
  control(sid, id, 'cancel');
  await tick();
  assert.equal(l.task(id).status, 'cancelled');
  assert.deepEqual(
    ops.map((o) => o.action),
    ['start', 'status', 'status', 'cancel'],
  );
  assert.equal(new Set(ops.map((o) => o.id)).size, 1);
  assert.equal(ops[1]?.launch, undefined);
  const sid2 = cmd('entry', 'project', { ...project, projectId: 'untrusted' }).sessionId!;
  const denied = task(sid2, 'other', 'test-job');
  await until(() => l.task(denied).status === 'needs_check');
  assert.equal(read()?.status, 'cancelled');
  assert.equal(ops.length, 4);
});

test(
  'real Linux supervisor detaches, persists progress, deduplicates and cancels its child',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'bm-host-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const runner = linuxRunner(root);
    const file = join(root, 'profiles.json');
    writeFileSync(file, JSON.stringify([profile]), { mode: 0o600 });
    assert.deepEqual(jobProfiles(file, join(root, 'project')), [profile]);
    assert.throws(() => jobProfiles(file, root), /inside_workspace/);
    const run = async (op: Operation) => (await runner(op)) as Record<string, unknown>;
    for (const cancel of [false, true]) {
      const id = 'job_' + randomBytes(16).toString('hex');
      const op: Operation = {
        id,
        host: 'local',
        action: 'start',
        launch: {
          cwd: root,
          argv: [
            '/usr/bin/python3',
            '-c',
            'import os,time;open("count","a").write("x");open(os.environ["BOTMELD_PROGRESS_FILE"],"w").write(\'{"total":7,"completed":2}\');time.sleep(' +
              (cancel ? 10 : 0.5) +
              ')',
          ],
        },
      };
      const first = await run(op);
      assert.equal(first.status, 'running');
      const next = await run(op);
      assert.equal(first.pid, next.pid);
      if (cancel) {
        const expected = {pid:Number(first.pid),bootId:String(first.bootId),startTicks:String(first.startTicks)};
        const wrong = await run({id,host:'local',action:'cancel',expected:{...expected,pid:expected.pid+1}});
        assert.equal(wrong.status,'unknown');
        assert.equal((await run({id,host:'local',action:'status'})).status,'running');
        await run({ id,host:'local',action:'cancel',expected });
      }
      let last = next;
      for (let i = 0; i < 30 && last.status !== (cancel ? 'cancelled' : 'succeeded'); i++) {
        await new Promise((r) => setTimeout(r, 120));
        last = await run({ id, host: 'local', action: 'status' });
      }
      assert.equal(last.status, cancel ? 'cancelled' : 'succeeded');
      assert.deepEqual(last.progress, { total: 7, completed: 2 });
      assert.equal(readFileSync(join(root, 'count'), 'utf8'), cancel ? 'xx' : 'x');
    }
  },
);

test('maintenance status is operator-only and keeps chat open until released', async (t) => {
  const { admin, pair, server, cmd, chat, replies, app } = await connected(t);
  t.after(() => server.close());
  const paired = await pair('windows', true);
  cmd('b', 'bot', { name: 'Bee' });
  await assert.rejects(request(paired.c, '/maintenance', { action: 'prepare' }), /operator_required/);
  await assert.rejects(request(admin, '/maintenance', { action: 'restart' }), /invalid_command/);
  await request(admin, '/maintenance', { action: 'prepare' });
  await chat('b', 'saved during maintenance');
  await app.sweep();
  assert.equal(replies('b').length, 0);
  const status = await request<ReturnType<Runtime['maintenance']>>(admin, '/maintenance');
  assert.equal(status.queued, 1);
  assert.equal(status.ready, true);
  await request(admin, '/maintenance', { action: 'cancel' });
  await until(() => replies('b').length);
});

test('board change wakes a parked Worker only in its own project and only once', async (t) => {
  const { app, l, task, cmd } = team(t);
  const sid = cmd('entry', 'project', project).sessionId!;
  const other = cmd('entry', 'project', { ...project, projectId: 'other' }).sessionId!;
  const id = task(sid, 'study', 'test-board');
  const post = (sessionId: string) =>
    app.work.board.command({ id: 'post' + sessionId, sessionId, kind: 'post', text: 'update' });
  await until(() => l.task(id).status === 'waiting');
  post(other);
  await app.sweep();
  assert.equal(l.task(id).run, 1);
  post(sid);
  await app.sweep();
  await until(() => l.task(id).reports.length);
  await app.sweep();
  assert.equal(l.task(id).run, 2);
});

test('read-only upgrade check identifies active tasks and will not create or migrate a database', async (t) => {
  const { app, task, cmd, l, root } = team(t);
  const file = join(root, 'server.sqlite');
  assert.throws(() => inspectUpgrade(root));
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'private project task');
  await until(() => l.task(id).progress);
  app.store.db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
  const before = readFileSync(file);
  const result = inspectUpgrade(root);
  assert.equal(result.blocked, true);
  assert.equal(result.foreground, 1);
  assert.equal(result.tasks[0]?.number, l.task(id).number);
  assert.doesNotMatch(JSON.stringify(result), /private project task/);
  assert.deepEqual(readFileSync(file), before);
  chmodSync(file, 0o644);
  assert.throws(() => inspectUpgrade(root), /private_database/);
});

test(
  'an actual local process outlives Server shutdown, then its receipt wakes just the original Worker',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'bm-resume-host-'));
    let now = Date.now();
    const profileLocal = {
      ...profile,
      host: 'local',
      cwd: root,
      argv: [
        '/usr/bin/python3',
        '-c',
        'import time;open("runs","a").write("1");time.sleep(1);open("finished","w").write("ok")',
      ],
    };
    const open = () =>
      new Runtime(new Store(join(root, 'state.db'), 'testing'), {
        clock: () => now,
        launch: { ...fixture, cwd: root },
        autoRegister: true,
        harness: {},
        jobs: { profiles: [profileLocal], runner: linuxRunner(join(root, 'jobdir')) },
      });
    let app = open();
    const close = async () => {
      await app.shutdown();
      app.store.close();
    };
    t.after(async () => {
      await close();
      rmSync(root, { recursive: true, force: true });
    });
    const sid = app.work.command({
      kind: 'project',
      id: 'project',
      sessionId: 'entry',
      ...project,
    }).sessionId!;
    const id = app.work.command({
      kind: 'delegate',
      id: 'delegate',
      sessionId: sid,
      title: 'Study',
      brief: 'test-job',
    }).taskId!;
    const task = () => app.work.ledger.task(id);
    const worker = task().executorId;
    await until(() => task().status === 'waiting' && !!app.work.jobs?.bindings('study').length);
    await close();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(readFileSync(join(root, 'finished'), 'utf8'), 'ok');
    app = open();
    now += 30_000;
    await app.sweep();
    await until(() => task().reports.length);
    assert.equal(task().executorId, worker);
    assert.equal(task().run, 2);
    assert.equal(app.work.jobs?.summary(task())?.exitCode, 0);
    assert.equal(readFileSync(join(root, 'runs'), 'utf8'), '1');
  },
);

test('extended lost telemetry alerts the owner once, never assumes failure or restarts', async (t) => {
  let now = Date.now();
  const { app, l, cmd, task } = team(t, {
    clock: () => now,
    harness: {},
    jobs: { profiles: [profile], runner: async () => undefined },
  });
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'study', 'test-job');
  await until(() => l.task(id).status === 'waiting');
  for (let i = 0; i < 9; i++) {
    now += 360000;
    await app.sweep();
    await until(() => !app.work.jobs?.inFlight);
  }
  const rows = l.db
    .prepare("SELECT session FROM dispatches WHERE task=? AND json_extract(data,'$.reason')='job_unknown'")
    .all(id);
  assert.deepEqual(
    rows.map((r) => r.session),
    [sid],
  );
  assert.equal(l.task(id).run, 1);
  assert.equal(l.task(id).status, 'waiting');
});

test('maintenance counts live work, not a final reply on an already completed turn', async t => {
  const {app,cmd,chat,replies,state}=team(t);
  cmd('bot','bot',{name:'Helper'});
  await chat('bot','hello');
  await until(()=>!!replies('bot').length && !state('bot')?.active);
  await until(()=>app.maintenance().other===0);
  assert.equal(app.maintenance(true).active,0);
  assert.equal(app.maintenance().ready,true);
});

test('project script is delegated once, pause keeps monitoring, only confirmed stop addresses the bound job', async (t) => {
  let now = Date.now();
  const ops: Operation[] = [];
  const node = { projectId: 'study', nodeId: 'node1', host: 'lab', root: 'projects/study' };
  const { app, cmd, task, control, l } = team(t, {
    clock: () => now,
    harness: { network: true },
    jobs: {
      nodes: [node],
      runner: async (op) => {
        ops.push(op);
        return op.action === 'cancel' ? { ...finished, status: 'cancelled', exitCode: -15 } : running;
      },
    },
  });
  const jobs = app.work.jobs!;
  const sid = cmd('entry', 'project', project).sessionId!;
  const experiment = { nodeId: 'node1', script: 'scripts/train.py', args: ['--steps', '10'] };
  const delegate = (script = experiment.script) =>
    task(sid, 'run', 'test-experiment', { experiment: { ...experiment, script } });
  assert.throws(() => delegate(), /job_forbidden/);
  jobs.nodeAccess = () => ({ name: 'Lab', revision: 'first' });
  for (const script of ['../bad.sh', '/tmp/bad.sh', 'train.py;id', 'train.txt'])
    assert.throws(() => delegate(script), /invalid_job/);
  const id = delegate();
  const read = () => jobs.summary(l.task(id))!;
  await until(() => l.task(id).status === 'waiting' && read()?.status === 'running');
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0]!.launch, {
    rootDir: node.root,
    cwd: '',
    script: experiment.script,
    args: experiment.args,
    python: undefined,
  });
  assert.equal(read().nodeId, node.nodeId);
  assert.equal(l.task(id).experiment!.consumed, read().id);
  const tick = async () => {
    now += 60000;
    await app.sweep();
    await until(() => !jobs.inFlight);
  };
  control(sid, id, 'pause');
  await tick();
  assert.equal(l.task(id).status, 'paused');
  assert.equal(jobs.bindings('study')[0]?.completed, 5);
  assert.equal(ops.at(-1)?.action, 'status');
  control(sid, id, 'resume');
  await tick();
  assert.equal(l.task(id).status, 'waiting');
  assert.equal(ops.filter((op) => op.action === 'start').length, 1);
  control(sid, id, 'pause');
  const stop = { taskId: id, version: l.task(id).version, jobId: read().id, confirmed: true };
  assert.throws(() => cmd(sid, 'stopJob', { ...stop, confirmed: false }), /job_forbidden/);
  assert.throws(() => cmd(sid, 'stopJob', { ...stop, jobId: 'other' }), /job_unavailable/);
  cmd(sid, 'stopJob', stop);
  assert.equal(read().canStop, false);
  await tick();
  assert.equal(ops.at(-1)?.action, 'cancel');
  assert.deepEqual(ops.at(-1)?.expected, {
    pid: running.pid,
    bootId: running.bootId,
    startTicks: running.startTicks,
  });
  assert.equal(l.task(id).status, 'paused');
  assert.equal(read().status, 'cancelled');
  await tick();
  assert.equal(ops.filter((op) => op.action === 'cancel').length, 1);
  assert.equal(l.task(id).run, 1);
});

test(
  'node scripts use a fixed project root and literal arguments, even after detaching',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'bm-script-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const runner = linuxRunner(root);
    mkdirSync(join(root, 'lab'));
    writeFileSync(join(root, 'lab', 'work.sh'), 'printf "%s" "$1" >> result; sleep 0.2\n');
    symlinkSync(join(root, 'lab', 'work.sh'), join(root, 'lab', 'redirect.sh'));
    const start = async (script: string) => {
      const id = 'job_' + randomBytes(16).toString('hex');
      const op = {
        id,
        host: 'local',
        action: 'start' as const,
        launch: { rootDir: 'lab', script, cwd: '', args: ['$(echo unsafe)'] },
      };
      await runner(op);
      await runner(op);
      for (let i = 0; i < 20; i++) {
        const r = (await runner({ id, host: 'local', action: 'status' })) as { status: string };
        if (r.status !== 'running' && r.status !== 'unknown') return r.status;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    };
    assert.equal(await start('work.sh'), 'succeeded');
    assert.equal(await start('redirect.sh'), 'failed');
    assert.equal(readFileSync(join(root, 'lab', 'result'), 'utf8'), '$(echo unsafe)');
  },
);

test('Worker pause waits until an already running foreground command finishes', async (t) => {
  const { cmd, l, task, control, worker } = team(t);
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'foreground', 'foreground-command');
  const session = worker(id).sessionId;
  const emitted = (type: string) =>
    !!l.db
      .prepare("select 1 from events where session_id=? and json_extract(payload,'$.type')=?")
      .get(session, type);
  await until(() => emitted('tool.started'));
  control(sid, id, 'pause');
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(l.task(id).status, 'pausing');
  assert.equal(emitted('session.stopping'), false);
  await until(() => l.task(id).status === 'paused');
  assert.ok(emitted('tool.completed'));
});

function auditProject(t: Parameters<typeof team>[0]) {
  const starts: Operation[] = [];
  const suite = team(t, {
    harness: { network: true },
    projectCommandReviewer: true,
    jobs: {
      runner: async (op) => {
        if (op.action === 'start') starts.push(op);
        return running;
      },
    },
  });
  const sid = suite.cmd('entry', 'project', project).sessionId!;
  const dir = suite.w.files.workspace({ kind: 'project', id: 'study' });
  mkdirSync(join(dir, '实验报告'));
  const file = join(dir, '实验报告', 'audit.py');
  writeFileSync(file, 'print(42)');
  const brief = 'local-job:python3 实验报告/audit.py';
  return { ...suite, starts, sid, file, brief };
}
test('one owner decision launches the exact Chinese-path script once without persistent project trust', async (t) => {
  const { starts, app, sid, brief, task, l } = auditProject(t);
  const id = task(sid, 'owner approves', brief);
  await until(
    () => starts.length === 1 && l.task(id).status === 'waiting' && !l.task(id).pendingQuestions.length,
  );
  const [q] = app.decisions.records.recent(id);
  assert.equal(q!.actor, 'member');
  assert.equal(q!.phase, 'applied');
  assert.equal(q!.referral?.choice, 'accept');
  assert.equal(app.harness!.read({ projectId: 'study' }).commandTrust!.enabled, false);
  assert.equal(
    starts[0]!.launch && 'argv' in starts[0]!.launch && starts[0]!.launch.argv[1],
    '实验报告/audit.py',
  );
  await app.sweep();
  assert.equal(starts.length, 1);
});
test('a job can fall back to a single human approval, and an edited script cannot use an earlier decision', async (t) => {
  const { starts, app, sid, brief, file, task } = auditProject(t);
  const id = task(sid, 'ask human', brief);
  await until(() =>
    app.decisions.list().items.some((c) => c.taskId === id && c.reason === 'manual_required'),
  );
  const [q] = app.decisions.list().items;
  assert.equal(q!.commandGrant, undefined);
  writeFileSync(file, 'print(73)');
  const reply = {
    kind: 'answer',
    id: 'late',
    sessionId: sid,
    requestId: q!.requestId,
    revision: q!.revision,
    answer: { decision: 'accept' },
  };
  await assert.rejects(app.command({ ...reply, id: 'no-device' }), /device_admin_required/);
  await app.store.fromDevice('server', () => app.command(reply));
  assert.equal(starts.length, 0);
  assert.notEqual(app.decisions.records.get(q!.requestId)?.phase, 'applied');
});

test('an unresolved detached script needs a single owner decision even with project trust', async (t) => {
  const { starts, app, sid, brief, file, task } = auditProject(t);
  const { version } = app.harness!.read({ projectId: 'study' }).commandTrust!;
  app.harness!.save({ projectId: 'study', version, commandTrust: true }, 'server');
  writeFileSync(file, 'import os\nprint(os.environ.get("LANG"))');
  const id = task(sid, 'owner approves', brief);
  await until(() => starts.length === 1);
  const [q] = app.decisions.records.recent(id);
  assert.equal(q!.referral?.choice, 'accept');
  assert.ok(q!.request.kind === 'approval' && q!.request.job?.reviewable && !q!.request.humanOnly);
});

test('a sensitive script is held for a human even with project trust', async (t) => {
  const { starts, app, sid, brief, file, task } = auditProject(t);
  const { version } = app.harness!.read({ projectId: 'study' }).commandTrust!;
  app.harness!.save({ projectId: 'study', version, commandTrust: true }, 'server');
  writeFileSync(file, 'print("sudo")');
  const id = task(sid, 'owner approves', brief);
  await until(() => app.decisions.list().items.some((c) => c.taskId === id));
  const [card] = app.decisions.list().items;
  assert.equal(app.decisions.records.get(card!.requestId)?.referral, undefined);
  assert.equal(card!.commandGrant, undefined);
  assert.equal(starts.length, 0);
});

test(
  'Linux runner checks approved bytes again before launching a script',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { root, starts, sid, brief, file, task } = auditProject(t);
    task(sid, 'owner approves', brief);
    await until(() => starts.length === 1);
    const run = linuxRunner(join(root, 'supervisor'));
    const op = starts[0]!;
    const status = async (op: Operation) => ((await run(op)) as { status: string }).status;
    let current = await status(op);
    for (let n = 0; n < 20 && ['running', 'unknown'].includes(current); n++) {
      await new Promise((r) => setTimeout(r, 80));
      current = await status({ ...op, action: 'status', launch: undefined });
    }
    assert.equal(current, 'succeeded');
    writeFileSync(file, 'print(731)');
    assert.equal(await status({ ...op, id: 'job_' + randomBytes(16).toString('hex') }), 'failed');
  },
);

test('only the owning Bot stops its job, and only a terminal receipt wakes the same Worker', async (t) => {
  const ops: Operation[] = [];
  let now = Date.now(),
    stopped = false;
  const { app, cmd, l, task, script, worker } = team(t, {
    clock: () => now,
    harness: {},
    jobs: {
      profiles: [profile],
      runner: async (op) => {
        ops.push(op);
        if (op.action === 'cancel')
          return stopped ? { ...finished, status: 'cancelled', exitCode: -15 } : { status: 'unknown' };
        return running;
      },
    },
  });
  const sid = cmd('entry', 'project', project).sessionId!;
  const peer = cmd(sid, 'bot', { name: 'Another', projectId: 'study' }).sessionId!;
  const id = task(sid, 'change batch', 'test-job');
  const job = () => app.work.jobs!.summary(l.task(id))!;
  await until(() => l.task(id).status === 'waiting' && job()?.status === 'running');
  const original = worker(id).id;
  const read = JSON.parse(await script(sid, 'work_job', { action: 'status', taskId: id }));
  assert.equal(read.job.id, job().id);
  const stop = {
    action: 'stop',
    key: 'switch',
    next: 'verify prior outputs before switching',
    taskId: id,
    jobId: job().id,
    version: read.version,
  };
  assert.match(await script(peer, 'work_job', stop), /job_forbidden|task_not_found/);
  assert.equal(JSON.parse(await script(sid, 'work_job', { ...stop, jobId: 'other' })).reason, 'job_changed');
  assert.match(await script(sid, 'work_job', { ...stop, version: read.version + 1 }), /stale|version/);
  assert.ok(job().canStop);
  const receipt = JSON.parse(await script(sid, 'work_job', stop));
  assert.equal(receipt.outcome, 'received');
  assert.equal(receipt.state, 'stop_requested');
  assert.equal(receipt.job.afterStop, stop.next);
  assert.ok(job().stopRequestedAt);
  assert.equal(l.task(id).status, 'waiting');
  const tick = async () => {
    now += 60000;
    await app.sweep();
    await until(() => !app.work.jobs!.inFlight);
  };
  await tick();
  assert.equal(job().status, 'unknown');
  assert.equal(l.task(id).status, 'waiting');
  assert.ok(app.work.jobs!.pending(l.task(id)));
  assert.ok(ops.filter((op) => op.action === 'cancel').every((op) => op.expected?.pid === running.pid));
  stopped = true;
  await tick();
  await until(() => l.task(id).status === 'submitted');
  assert.equal(job().status, 'cancelled');
  assert.equal(worker(id).id, original);
  assert.equal(l.task(id).run, 2);
  assert.equal(ops.filter((op) => op.action === 'start').length, 1);
});

test('owner chooses a one-time progress review, keep or timed review without automatic cancellation', async (t) => {
  let now = Date.now(),
    completed = 5;
  const ops: Operation[] = [];
  const { app, cmd, script, l, task } = team(t, {
    clock: () => now,
    harness: {},
    jobs: {
      profiles: [profile],
      runner: async (op) => {
        ops.push(op);
        return { ...running, progress: { completed, total: 10, phase: 'computing' } };
      },
    },
  });
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'choose milestone', 'test-job');
  const jobs = app.work.jobs!;
  await until(() => l.task(id).status === 'waiting' && jobs.summary(l.task(id))?.status === 'running');
  const tick = async () => {
    now += 30000;
    await app.sweep();
    await until(() => !jobs.inFlight);
  };
  const args = { taskId: id, version: l.task(id).version, jobId: l.task(id).jobId };
  const invoke = async (action: string, more = {}) =>
    JSON.parse(await script(sid, 'work_job', { ...args, action, key: 'choose', ...more }));
  assert.equal((await invoke('watch', { completed: 5 })).reason, 'already_reached');
  assert.equal((await invoke('watch', { seconds: 30, reviewNote: 'old checkpoint' })).job.watch.at, now + 30000);
  assert.equal((await invoke('keep')).job.watch, undefined);
  await tick();
  const reminders = () =>
    l.db
      .prepare("SELECT data FROM dispatches WHERE task=? AND json_extract(data,'$.reason')='job_checkpoint'")
      .all(id);
  assert.equal(reminders().length, 0);
  assert.equal((await invoke('watch', { completed: 7, reviewNote: 'Check the index and decoded files' })).job.watch.completed, 7);
  completed = 6;
  await tick();
  assert.equal(reminders().length, 0);
  completed = 8;
  await tick();
  assert.equal(reminders().length, 1);
  const notification = JSON.parse(String(reminders()[0]!.data));
  assert.equal(notification.targetId, l.task(id).ownerId);
  const prompt = app.work.prompt(notification.id)!;
  assert.match(prompt, /owner decide/);
  assert.match(prompt, /Check the index and decoded files/);
  assert.doesNotMatch(prompt, /old checkpoint/);
  await tick();
  assert.equal(reminders().length, 1);
  assert.equal(jobs.summary(l.task(id))?.watch, undefined);
  assert.equal(l.task(id).status, 'waiting');
  assert.equal(
    ops.some((op) => op.action === 'cancel'),
    false,
  );
});

test('competing launch reports current job and alerts the assigning Bot once without a second approval', async (t) => {
  const ops: Operation[] = [];
  const { app, cmd, task, worker, l } = team(t, {
    harness: {},
    jobs: {
      profiles: [profile],
      runner: async (op) => {
        ops.push(op);
        return running;
      },
    },
  });
  const sid = cmd('entry', 'project', project).sessionId!;
  const id = task(sid, 'one job', 'test-job');
  const jobs = app.work.jobs!;
  await until(() => l.task(id).status === 'waiting' && jobs.summary(l.task(id))?.status === 'running');
  const turn = String(
    l.db.prepare("SELECT turn FROM dispatches WHERE task=? AND json_extract(data,'$.kind')='brief'").get(id)!
      .turn,
  );
  const tool = jobs.tools(worker(id), () => turn)[0]!;
  for (const key of ['change', 'change2']) {
    const args = {
      taskId: id,
      version: l.task(id).version,
      key,
      action: 'start',
      command: 'python3 next.py',
      next: 'review outputs',
    };
    assert.equal(tool.reviewJob!(args), undefined);
    const answer = JSON.parse(await tool.run(args, new AbortController().signal));
    assert.equal(answer.launched, false);
    assert.equal(answer.outcome, 'existing_job');
    assert.equal(answer.job.completed, 5);
    assert.equal(answer.job.id, l.task(id).jobId);
    assert.equal(answer.finishTurn, true);
  }
  const notices = l.db
    .prepare("SELECT data FROM dispatches WHERE task=? AND json_extract(data,'$.reason')='job_conflict'")
    .all(id);
  assert.equal(notices.length, 1);
  assert.equal(JSON.parse(String(notices[0]!.data)).targetId, l.task(id).ownerId);
  assert.equal(ops.filter((op) => op.action === 'start').length, 1);
  assert.equal(
    ops.some((op) => op.action === 'cancel'),
    false,
  );
});

for (const mode of ['script', 'profile', 'remote', 'management']) {
  test(
    'a deliberate ' + mode + ' rerun is reviewed before launch and the approval works exactly once',
    async (t) => {
      let now = Date.now();
      const starts: Operation[] = [];
      const { app, cmd, task, l, w } = team(t, {
        harness: { network: true },
        projectCommandReviewer: true,
        clock: () => now,
        jobs: {
          profiles: [profile],
          nodes: [{ projectId: 'study', nodeId: 'lab', root: 'study', host: 'compute' }],
          runner: async (op) => {
            if (op.action === 'start') starts.push(op);
            return op.action === 'status' && starts.length === 1 ? finished : running;
          },
        },
      });
      const sid = cmd('entry', 'project', project).sessionId!;
      app.work.jobs!.nodeAccess = () => ({ name: 'compute', revision: '1' });
      const dir = w.files.workspace({ kind: 'project', id: 'study' });
      writeFileSync(join(dir, 'train.py'), 'print(42)');
      const trust = app.harness!.read({ projectId: 'study' }).commandTrust!;
      app.harness!.save({ projectId: 'study', commandTrust: true, version: trust.version }, 'server');
      const manual = mode === 'management';
      const brief = 'repeat-job:' + (mode === 'profile' || mode === 'remote' ? mode : 'python3 train.py');
      const id = task(
        sid,
        manual ? 'ask human' : 'owner approves',
        brief,
        mode === 'remote' ? { experiment: { nodeId: 'lab', script: 'train.py' } } : {},
      );
      await until(() => starts.length === 1 && l.task(id).status === 'waiting');
      const prior = starts[0]!.id;
      now += 30000;
      await app.sweep();
      if (manual) {
        await until(() =>
          app.decisions.list().items.some((q) => q.taskId === id && q.reason === 'manual_required'),
        );
        const card = app.decisions.list().items.find((q) => q.taskId === id)!;
        assert.equal(starts.length, 1);
        if (card.request.kind !== 'approval') assert.fail();
        assert.equal(card.request.job?.repeat?.id, prior);
        assert.match(card.request.detail, /重新运行/);
        const answer = {
          kind: 'answer',
          id: 'rerun_once',
          requestId: card.requestId,
          sessionId: sid,
          revision: card.revision,
          answer: { decision: 'accept' },
        };
        await app.store.fromDevice('server', () => app.command(answer));
        await app.store.fromDevice('server', () => app.command(answer));
      }
      await until(
        () => starts.length === 2 && l.task(id).status === 'waiting' && !l.task(id).pendingQuestions.length,
      );
      assert.notEqual(starts[1]!.id, prior);
      const reviews = app.decisions.records.recent(id);
      assert.equal(reviews.length, 1);
      assert.equal(reviews[0]!.phase, 'applied');
      assert.equal(reviews[0]!.actor, manual ? 'user' : 'member');
      await app.sweep();
      assert.equal(starts.length, 2);
    },
  );
}
