import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  collectionCommand,
  collectorScript,
  gpuSample,
  projectSample,
  trackInactivity,
} from '../src/monitors/gpu.ts';
import { monitorTargets } from '../src/monitors/probes.ts';
import { matchLaunches } from '../src/monitors/ssh-gpu.ts';
import { Monitors } from '../src/monitors/service.ts';
import { administrator } from '../src/devices.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';
import { until } from './util.ts';

const bootId = 'a'.repeat(32);
const rootPid = { pid: 4213, startTicks: '332' };
const child = { pid: 4214, startTicks: '393', elapsedSeconds: 103, memoryMiB: 512, ancestors: [rootPid] };
const gpu = { name: 'GPU', totalMiB: 4096, usedMiB: 3072, utilization: 99, temperatureC: 64, powerWatts: 90 };
const now = Date.now();

test('only server catalog can choose a fixed SSH target, with no credentials or commands', (t) => {
  const { root } = team(t);
  const path = join(root, 'targets.json');
  const node = { id: 'lab', name: 'Node', kind: 'gpu', ssh: 'node-a', diskPath: '/data' };
  const parse = (extra: object) => {
    writeFileSync(path, JSON.stringify({ version: 1, targets: [{ ...node, ...extra }] }), { mode: 0o600 });
    return monitorTargets(path, join(root, 'project'));
  };
  assert.equal(parse({})[0]?.kind, 'gpu');
  for (const bad of [
    { ssh: '-Fconfig' },
    { ssh: 'x;y' },
    { ssh: 'x@y' },
    { ssh: 'local' },
    { ssh: '127.0.0.1' },
    { diskPath: 'relative' },
    { ssh: null },
    { command: 'run' },
    { kind: 'https' },
    { snapshot: '/tmp/s.json' },
  ])
    assert.throws(() => parse(bad), { code: 'invalid_monitor_catalog' });
  const ssh = collectionCommand('node-a');
  assert.equal(ssh.bin, '/usr/bin/ssh');
  assert.ok(
    ssh.args.includes('-oStrictHostKeyChecking=yes') && ssh.args.includes('-oClearAllForwardings=yes'),
  );
  assert.deepEqual(ssh.args.slice(-6), ['--', 'node-a', '/usr/bin/python3', '-I', '-B', '-']);
  assert.throws(() => collectionCommand('bad host'));
  assert.throws(() =>
    gpuSample({ sampledAt: now, cards: [{ ...gpu, processes: [{ ...child, command: 'private' }] }] }),
  );
  assert.throws(() => gpuSample({ sampledAt: now, cards: [{ ...gpu, powerWatts: -1 }] }));
  assert.throws(() => gpuSample({ sampledAt: now, cards: [{ ...gpu, processes: [child, child] }] }));
  assert.throws(() =>
    gpuSample({
      sampledAt: now,
      cards: [
        { ...gpu, index: 0 },
        { ...gpu, index: 0 },
      ],
    }),
  );
});

test('isolated NVIDIA collector parses telemetry, drops private strings, tolerates missing optional data', () => {
  const mock = `import os,subprocess,shutil
def fake(args,**kwargs):
    assert args[0]=='/usr/bin/nvidia-smi'
    if args[1]=='pmon': return "# gpu pid type sm\\n  1   %s   C   57   99   private_process"%os.getpid()
    if args[1].startswith('--query-compute-apps='): return 'abc, %s, 900'%os.getpid()
    return 'abc, 1, RTX Test, 1000, 2048, 90, 68, 64.13\\ndef, 3, Test, 0, 1024, [N/A], N/A, N/A'
subprocess.check_output=fake
shutil.disk_usage=lambda path:shutil._ntuple_diskusage(200,123,77)
`;
  const { bin, args } = collectionCommand();
  const output = execFileSync(bin, args, {
    input: mock + collectorScript('/disk'),
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.doesNotMatch(output, /private_process|abc,|\/disk/);
  const sample = gpuSample({ ...JSON.parse(output), sampledAt: now });
  assert.equal(sample.cards[0]?.index, 1);
  assert.equal(sample.cards[0]?.processes?.[0]?.utilization, 57);
  assert.equal(sample.cards[0]?.processes?.[0]?.memoryMiB, 900);
  assert.equal(sample.cards[0]?.accounts?.[0]?.login, true);
  assert.ok(sample.cards[0]?.accounts?.[0]?.name);
  assert.deepEqual(sample.cards[1]?.accounts, []);
  assert.equal(sample.cards[0]?.temperatureC, 68);
  assert.equal(sample.cards[0]?.powerWatts, 64.13);
  assert.equal(sample.cards[1]?.utilization, null);
  assert.equal(sample.cards[1]?.temperatureC, undefined);
  assert.equal(sample.disk?.available, 77);
  // Simulate a different login using the test process. Device memory and age
  // are still visible, but this branch must never return identity or ancestry.
  const foreign = execFileSync(bin, args, {
    input: mock + 'os.geteuid=lambda: -1\n' + collectorScript('/disk'),
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.doesNotMatch(foreign, /"pid"|startTicks|ancestors|private_process/);
  const row = gpuSample({ ...JSON.parse(foreign), sampledAt: now }).cards[0]?.unlinked?.[0];
  assert.equal(row?.username, sample.cards[0]?.accounts?.[0]?.name);
  assert.equal(row?.memoryMiB, 900);
  assert.ok(row?.elapsedSeconds != null && row.elapsedSeconds >= 0);
});

test('shared GPU samples need no grant, process metrics stay scoped and gpu_usage works for all members', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-sample-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'device.json');
  const { cmd, app, l, w, worker, server, admin, task, pair, script } = await connected(t, Date.now, [
    { id: 'lab', kind: 'gpu', name: 'Node A', snapshot: path },
  ]);
  t.after(() => server.close());
  const guest = (await pair('ios')).c;
  const room = cmd('home', 'project', { name: 'Study', projectId: 'study' });
  const other = cmd('home', 'project', { name: 'Other', projectId: 'other' });
  w.register('my-bot', 'Demo');
  const taskId = task(room.sessionId, 'Experiment');
  const job = { taskId, run: l.task(taskId).run, host: 'lab', bootId, ...rootPid };
  let match = job;
  app.monitors.jobBindings = () => [match];
  writeFileSync(
    path,
    JSON.stringify({
      sampledAt: Date.now(),
      bootId,
      cards: [
        {
          ...gpu,
          accounts: [{ name: 'alex' }, { name: 'zoe', login: true }, { name: 'zoe' }],
          unlinked: [
            { username: 'alex', memoryMiB: 768, elapsedSeconds: 90061 },
            { username: 'alex', memoryMiB: 0 },
          ],
          processes: [
            { ...child, utilization: 60 },
            { ...child, pid: 13454, ancestors: [] },
          ],
        },
        { ...gpu, processes: [], utilization: 0, usedMiB: 0 },
      ],
    }),
    { mode: 0o600 },
  );
  const page = (projectId?: string) =>
    request<ReturnType<Monitors['page']>>(guest, '/monitors' + (projectId ? '?projectId=' + projectId : ''));
  const save = (id: string, projectIds?: string[]) => ({
    kind: 'save',
    id,
    target: 'lab',
    interval: 15,
    notify: false,
    paused: false,
    projectIds,
    revision: app.monitors.page(administrator).items[1]!.revision,
  });
  await assert.rejects(request(guest, '/monitors', save('x', ['study'])), { code: 'device_admin_required' });
  await assert.rejects(request(admin, '/monitors', { ...save('x', ['study']), ssh: 'bad' }), {
    code: 'unknown_field',
  });
  await assert.rejects(request(admin, '/monitors', save('x', ['invalid'])));
  await request(admin, '/monitors', save('grant', ['study', 'study']));
  await until(() => app.monitors.page(administrator).items[1]?.reading);
  const globals = await page();
  assert.deepEqual(globals.items[1]?.projectIds, ['study']);
  assert.doesNotMatch(JSON.stringify(globals), /"pid"|bootId|startTicks|device.json/);
  const summary = globals.items[1]?.reading;
  assert.ok(summary?.kind === 'gpu');
  assert.deepEqual(summary.cards[0]?.accounts, [{ name: 'zoe', login: true }, { name: 'alex' }]);
  assert.equal(summary.cards[0]?.activities?.[0]?.title, 'Experiment');
  assert.deepEqual(summary.cards[0]?.activities?.[0]?.processes, [
    { username: 'zoe', memoryMiB: 512, memoryPercent: 12.5, elapsedSeconds: 103 },
  ]);
  assert.deepEqual(summary.cards[0]?.unlinked, [
    { username: 'alex', memoryMiB: 768, memoryPercent: 18.75, elapsedSeconds: 90061 },
    { username: 'alex', memoryMiB: 0, memoryPercent: 0 },
    { username: 'zoe', memoryMiB: 512, memoryPercent: 12.5, elapsedSeconds: 103 },
  ]);
  assert.deepEqual(summary.cards[0]?.allocations, []);
  const outside = (await page('other')).items[0]?.reading;
  assert.ok(outside?.kind === 'gpu');
  assert.deepEqual(outside.cards[0]?.accounts, summary.cards[0]?.accounts);
  assert.deepEqual(outside.cards[0]?.allocations, []);
  // Exercise tool discovery and invocation through the isolated engine fixture.
  assert.match(await script(other.sessionId, 'gpu_usage', {}), /Study/);
  assert.match(await script('my-bot', 'gpu_usage', {}), /Study/);
  for (const id of [room.sessionId, worker(taskId).sessionId, other.sessionId, 'my-bot']) {
    const state = {
      ...l.state(id)!,
      id,
      active: { turnId: 'now', phase: 'running' as const, questions: [] },
    };
    const tool = app.monitors.gpuTools(state)[0]!;
    assert.equal(tool.name, 'gpu_usage');
    const result = (await tool.run({}, new AbortController().signal)) as string;
    assert.match(result, /Study/);
    assert.match(result, /alex/);
    const card = JSON.parse(result)[0].cards[0];
    assert.deepEqual(card.unlinked, summary.cards[0]?.unlinked);
    assert.deepEqual(card.activities[0].processes, summary.cards[0]?.activities?.[0]?.processes);
    assert.doesNotMatch(result, /pid|bootId|taskId|ownerId|startTicks|device.json/);
    assert.equal(result.includes('Experiment'), id === room.sessionId || id === worker(taskId).sessionId);
  }
  const cards = async () => {
    const r = (await page('study')).items[0]?.reading;
    assert.ok(r?.kind === 'gpu');
    return r.cards;
  };
  const [first, second] = await cards();
  assert.equal(first?.allocations.length, 1);
  assert.equal(first?.allocations[0]?.taskId, taskId);
  assert.equal(first?.allocations[0]?.phase, 'computing');
  assert.equal(first?.allocations[0]?.pid, child.pid);
  assert.equal(first?.other, true);
  assert.equal(second?.load, 'idle');
  assert.doesNotMatch(JSON.stringify(first), /"pid":13454|startTicks|ancestors|bootId/);
  for (const bad of [
    { run: job.run + 1 },
    { startTicks: '222' },
    { bootId: 'b'.repeat(32) },
    { host: 'local' },
  ]) {
    match = { ...job, ...bad };
    assert.equal((await cards())[0]?.allocations.length, 0);
  }
  await request(admin, '/monitors', save('legacy'));
  assert.deepEqual((await page()).items[1]?.projectIds, ['study']);
  await request(admin, '/monitors', save('revoke', []));
  assert.equal((await page('study')).items.length, 1);
  assert.deepEqual((await page()).items[1]?.projectIds, []);
});

test('a single GPU can host multiple projects and Global, and a task may span multiple cards', (t) => {
  const { cmd, task, w, l } = team(t);
  const first = cmd('home', 'project', { projectId: 'one', name: 'First' });
  const second = cmd('home', 'project', { projectId: 'two', name: 'Second' });
  w.register('global', 'Helper');
  const a = task(first.sessionId, 'A'),
    b = task(second.sessionId, 'B'),
    g = task('global', 'G');
  const root = { host: 'lab', bootId, ...rootPid };
  const jobs = [
    { ...root, taskId: a, run: l.task(a).run },
    { ...root, taskId: b, run: l.task(b).run, pid: 5091 },
    { ...root, taskId: g, run: l.task(g).run, pid: 5092 },
  ];
  const sample = gpuSample({
    bootId,
    sampledAt: now,
    cards: [
      {
        ...gpu,
        processes: [
          child,
          { ...child, pid: 4314, memoryMiB: undefined },
          ...jobs.slice(1).map((j) => ({ ...child, pid: j.pid, startTicks: j.startTicks, ancestors: [] })),
        ],
      },
      { ...gpu, totalMiB: 8192, processes: [child] },
    ],
  });
  const cards = projectSample(sample, w, 'lab', undefined, jobs, true).cards;
  assert.deepEqual(
    cards[0]?.activities?.map((a) => a.project ?? a.owner),
    ['First', 'Second', 'Helper'],
  );
  assert.equal(cards[0]?.activities?.[2]?.title, 'G');
  assert.deepEqual(
    cards[0]?.activities?.[0]?.processes.map((p) => p.memoryPercent),
    [12.5, undefined],
  );
  assert.deepEqual(
    cards[1]?.activities?.[0]?.processes.map((p) => p.memoryPercent),
    [6.25],
  );
  assert.deepEqual(
    cards[1]?.activities?.map((a) => a.title),
    ['A'],
  );
  assert.doesNotMatch(JSON.stringify(cards), /pid|startTicks|ancestors|bootId/);
  assert.deepEqual(
    projectSample(sample, w, 'lab', 'two', jobs).cards[0]?.allocations.map((a) => a.pid),
    [5091],
  );
  assert.equal(projectSample(sample, w, 'lab').cards[0]?.activities, undefined);
});

test('SSH association is summary-only and disappears when the originating turn or run changes', (t) => {
  const { cmd, task, w, l } = team(t);
  const room = cmd('home', 'project', { projectId: 'one', name: 'Group' });
  const id = task(room.sessionId, 'Batch');
  const job = { host: 'local', bootId, ...rootPid, taskId: id, run: l.task(id).run, turnId: 'original' };
  const raw = {
    bootId: 'b'.repeat(32),
    sampledAt: now,
    cards: [{ ...gpu, processes: [{ ...child, relay: ['tag', 100, 30] }] }],
  };
  assert.throws(() => gpuSample(raw));
  const sample = gpuSample(raw, {
    nonce: 'test',
    match: (rs) => matchLaunches([job], [[0, 'tag', 101]], rs, 2),
  });
  const read = (extra: object) => projectSample(sample, w, 'lab', 'one', [{ ...job, ...extra }]).cards[0]!;
  assert.equal(read({}).activities?.[0]?.title, 'Batch');
  assert.equal(read({}).activities?.[0]?.processes[0]?.memoryPercent, 12.5);
  assert.equal(read({}).activities?.[0]?.processes[0]?.elapsedSeconds, 103);
  assert.deepEqual(read({}).allocations, []);
  assert.doesNotMatch(JSON.stringify(read({})), /relay|tag|pid|startTicks|original/);
  for (const stale of [{ pid: 111 }, { turnId: 'later' }, { run: job.run + 1 }, { host: 'different' }])
    assert.deepEqual(read(stale).activities, []);
});

test('SSH attribution needs an unambiguous launch and controller, even when sharing cards', () => {
  const job = { host: 'local', bootId, ...rootPid, taskId: 'one', run: 1 };
  const second = { ...job, taskId: 'two', pid: 9021 };
  const match = (...relays: unknown[]) =>
    matchLaunches(
      [job, second],
      [
        [0, 'same', 101],
        [1, 'same', 107],
      ],
      relays,
      2,
    );
  assert.deepEqual(match(['same', 100, 10]), [undefined]);
  assert.deepEqual(match(['same', 108, 10], ['same', 108, 10]), [second, second]);
  assert.deepEqual(match(['same', 108, 10], ['same', 108, 11]), [undefined, undefined]);
  assert.deepEqual(match(['same', 1, 10], ['other', 101, 11]), [undefined, undefined]);
});

test('a GPU read does not grant access to registered remote job or file roots', async (t) => {
  const node = { nodeId: 'gpu', host: 'lab', projectId: 'study', root: 'Lab/Study' };
  const { cmd, w } = team(t, { jobs: { nodes: [node] } });
  cmd('home', 'project', { name: 'Study', projectId: 'study' });
  cmd('home', 'project', { name: 'Other', projectId: 'other' });
  const m = new Monitors(
    w,
    [{ id: 'gpu', kind: 'gpu', name: 'Node', ssh: 'lab' }],
    async (target) => {
      if (target.kind !== 'gpu') throw Error('not configured');
      return gpuSample({ sampledAt: Date.now(), cards: [{ ...gpu, accounts: [{ name: 'lab_user' }] }] });
    },
    Date.now,
  );
  t.after(() => m.close());
  w.jobs!.nodeAccess = (n) => m.jobNode(n.projectId, n.nodeId, n.host);
  const item = () => m.page(administrator).items[1]!;
  const configure = (id: string, projectIds?: string[]) =>
    m.command(administrator, {
      kind: 'save',
      target: 'gpu',
      revision: item().revision,
      id,
      interval: 15,
      notify: false,
      paused: false,
      projectIds,
    });
  configure('enable');
  await until(() => item().reading);
  assert.deepEqual(item().nodeProjects, ['study']);
  assert.deepEqual(w.jobs!.fileNodes('study'), []);
  assert.equal(m.jobNode('study', 'gpu', 'lab'), undefined);
  configure('allow', ['study']);
  assert.equal(w.jobs!.fileNodes('study').length, 1);
  assert.equal(m.jobNode('other', 'gpu', 'lab'), undefined);
  configure('revoke', []);
  await until(() => item().reading);
  assert.deepEqual(w.jobs!.fileNodes('study'), []);
  for (const id of ['other', 'study']) {
    const reading = m.page(administrator, true, id).items[0]?.reading;
    assert.ok(reading?.kind === 'gpu');
    assert.equal(reading.cards[0]?.accounts?.[0]?.name, 'lab_user');
  }
});

test('cached local GPU activity is not inherited by another turn of a long-lived engine', async (t) => {
  const { w } = team(t);
  w.register('global', 'Local');
  const m = new Monitors(
    w,
    [{ id: 'here', kind: 'gpu', name: 'Local Node' }],
    async (target) => {
      if (target.kind !== 'gpu') throw Error('not configured');
      return gpuSample({ sampledAt: Date.now(), bootId, cards: [{ ...gpu, processes: [child] }] });
    },
    Date.now,
  );
  t.after(() => m.close());
  let turnId = 'first';
  m.jobBindings = () => [{ host: 'local', bootId, ...rootPid, memberId: 'global', turnId }];
  const item = () => m.page(administrator).items[1]!;
  m.command(administrator, {
    kind: 'save',
    id: 'enable',
    target: 'here',
    revision: item().revision,
    interval: 15,
    notify: false,
    paused: false,
  });
  await until(() => item().reading);
  const activities = () => {
    const reading = item().reading;
    assert.ok(reading?.kind === 'gpu');
    return reading.cards[0]?.activities;
  };
  assert.equal(activities()?.[0]?.owner, 'Local');
  turnId = 'next';
  assert.deepEqual(activities(), []);
});

test('a busy GPU and reserved memory never prove this process is computing or stalled', (t) => {
  const { w, l, task, cmd } = team(t);
  const room = cmd('home', 'project', { name: 'Study', projectId: 'study' });
  const taskId = task(room.sessionId, 'Job');
  const job = {
    taskId,
    run: l.task(taskId).run,
    host: 'lab',
    bootId,
    ...rootPid,
    phase: 'computing' as const,
  };
  const sample = (seconds: number, utilization?: number) =>
    gpuSample({
      sampledAt: now + seconds * 1000,
      bootId,
      cards: [{ ...gpu, processes: [{ ...child, utilization }] }],
    });
  const zero = sample(0, 0),
    later = sample(601, 0);
  trackInactivity(zero);
  trackInactivity(later, zero);
  const phase = (reading: ReturnType<typeof sample>, lastProgressAt?: number) =>
    projectSample(reading, w, 'lab', 'study', [{ ...job, lastProgressAt }]).cards[0]?.allocations[0]?.phase;
  assert.equal(phase(zero, now), undefined);
  assert.equal(phase(later), undefined);
  assert.equal(phase(later, now), 'stalled');
  assert.equal(phase(later, now + 2000), undefined);
  assert.equal(phase(sample(700, 2), now), 'computing');
  assert.equal(phase(sample(800), now), undefined);
  assert.equal(projectSample(later, w, 'lab', 'other', [job]).cards[0]?.allocations.length, 0);
});
