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
import type { Monitors } from '../src/monitors/service.ts';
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
  assert.equal(sample.cards[0]?.temperatureC, 68);
  assert.equal(sample.cards[0]?.powerWatts, 64.13);
  assert.equal(sample.cards[1]?.utilization, null);
  assert.equal(sample.cards[1]?.temperatureC, undefined);
  assert.equal(sample.disk?.available, 77);
});

test('project GPU grants filter real HTTP reads and bind only this host, boot, process, task and run', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-sample-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'device.json');
  const { cmd, app, l, server, admin, task, pair } = await connected(t, Date.now, [
    { id: 'lab', kind: 'gpu', name: 'Node A', snapshot: path },
  ]);
  t.after(() => server.close());
  const guest = (await pair('ios')).c;
  const room = cmd('home', 'project', { name: 'Study', projectId: 'study' });
  cmd('home', 'project', { name: 'Other', projectId: 'other' });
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
  assert.doesNotMatch(JSON.stringify(globals), /"pid"|bootId|startTicks|Experiment|device.json/);
  assert.equal((await page('other')).items.length, 0);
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
  assert.equal((await page('study')).items.length, 0);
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
