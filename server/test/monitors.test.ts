import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorTargets, probes, publicAddress, type Reading, type Target } from '../src/monitors/probes.ts';
import { Monitors } from '../src/monitors/service.ts';
import { administrator } from '../src/devices.ts';
import { connected, request } from './connected.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { until, fixture } from './util.ts';
import { team } from './team.ts';

type Page = ReturnType<Monitors['page']>;
const lab: Target = { id: 'lab', kind: 'gpu', name: '计算节点', snapshot: '/private/test-snapshot' };
const settings = { interval: 30, notify: true, paused: false };

test('monitor HTTP access, real host measurement, manager preferences, revision checks and replay', async (t) => {
  const { app, server, admin, pair, store } = await connected(t);
  t.after(() => server.close());
  const viewer = (await pair('android')).c;
  const manager = (await pair('windows', true)).c;
  await assert.rejects(request(admin, '/monitors', undefined, true), { code: 'unauthorized' });
  const get = () => request<Page>(viewer, '/monitors');
  const p = await get(),
    before = store.latest();
  assert.equal(p.manage, false);
  assert.equal(p.items.length, 1);
  await until(() => app.monitors.page(administrator).items[0]!.reading);
  const reading = (await get()).items[0]!.reading;
  assert.ok(reading?.kind === 'host' && reading.cpu >= 0 && reading.cpu <= 100);
  assert.ok(reading.memory.total > 0 && reading.disk.total > 0);
  assert.equal(before, store.latest());
  const update = {
    id: 'change',
    kind: 'save',
    revision: p.items[0]!.revision,
    target: 'host',
    ...settings,
    paused: true,
  };
  await assert.rejects(request(viewer, '/monitors', update), { code: 'device_admin_required' });
  await assert.rejects(request(manager, '/monitors', { ...update, command: 'disallowed' }), {
    code: 'unknown_field',
  });
  await assert.rejects(request(manager, '/monitors', { ...update, interval: 0 }), {
    code: 'invalid_monitor_settings',
  });
  await request(manager, '/monitors', update);
  const cursor = store.latest();
  await request(manager, '/monitors', update);
  assert.equal(store.latest(), cursor);
  await assert.rejects(request(manager, '/monitors', { ...update, id: 'stale' }), { code: 'stale_monitor' });
  const item = (await get()).items[0]!;
  assert.ok(item.settings?.paused && !item.reading && !item.checking);
  assert.notEqual(item.revision, update.revision);
  const restarted = new Monitors(app.work, [], probes('.'), Date.now);
  assert.deepEqual(restarted.page(administrator).items[0]?.settings, item.settings);
  restarted.close();
});

test('only managers can persist a versioned server limit, with replay across restart', async t => {
  const { server, admin, store, pair, root } = await connected(t);
  t.after(() => server.close());
  const viewer = (await pair('android')).c;
  const manager = (await pair('ios', true)).c;
  const get = async () => (await request<Page>(viewer, '/monitors')).concurrency!;
  const before = await get();
  assert.equal(before.limit, 8);
  const save = { id: 'resize', kind: 'concurrency', revision: before.revision, limit: 7 };
  await assert.rejects(request(viewer, '/monitors', save), { code: 'device_admin_required' });
  await assert.rejects(request(manager, '/monitors', { ...save, target: 'host' }), { code: 'unknown_field' });
  for (const limit of [0, -1, 2.5, null, '7', Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(request(manager, '/monitors', { ...save, limit }), { code: 'invalid_host_limit' });
  const cursor = store.latest();
  await request(manager, '/monitors', save);
  const changed = await get();
  assert.equal(changed.limit, 7);
  assert.equal(changed.workerLimit, 6);
  assert.notEqual(changed.revision, before.revision);
  await request(manager, '/monitors', save);
  await request(manager, '/monitors', { ...save, id: 'same', revision: changed.revision });
  await assert.rejects(request(manager, '/monitors', { ...save, limit: 6 }), { code: 'command_id_conflict' });
  await assert.rejects(request(admin, '/monitors', { ...save, id: 'stale', limit: 6 }), {
    code: 'stale_monitor', status: 409,
  });
  assert.deepEqual(await get(), changed);
  assert.equal(store.latest(), cursor + 1);
  const copy = join(root, 'restart.db');
  store.db.prepare('VACUUM INTO ?').run(copy);
  const db = new Store(copy, 'testing');
  const restarted = new Runtime(db, { launch: fixture, maxHosts: 4 });
  try {
    assert.deepEqual(restarted.monitors.page(administrator).concurrency, changed);
    restarted.monitors.command({ id: store.sourceDevice('resize')!, manage: true }, save);
    assert.equal(db.latest(), cursor + 1);
  } finally {
    await restarted.shutdown();
    db.close();
  }
});

test('daily speech monitor schedules the next check at the end of its 24 hour reading', async t => {
  const {w} = team(t);
  const now = Date.now();
  const m = new Monitors(w,[{id:'speech',kind:'service',provider:'doubao',name:'Speech'}],
    async()=>{throw Error('unused');},()=>now);
  t.after(()=>m.close());
  m.speechProbe = async()=>({kind:'service',provider:'doubao',state:'verified'});
  const item = () => m.page(administrator).items.find(i=>i.id==='speech')!;
  m.command(administrator,{kind:'save',id:'enable',target:'speech',revision:item().revision,...settings,interval:86400});
  m.tick();
  await until(()=>!item().checking);
  assert.equal(item().nextAt,now+86_400_000);
  assert.equal(item().expiresAt,item().nextAt);
});

test('deferred speech probes retain only unexpired evidence and retry without a full interval', async t => {
  const { w } = team(t);
  let now = Date.now(), busy = true;
  const m = new Monitors(w,[{id:'speech',kind:'service',provider:'doubao',name:'Speech'}],
    async () => { throw Error('unused'); }, () => now);
  t.after(() => m.close());
  m.speechProbe = async () => ({kind:'service',provider:'doubao',state:busy ? 'busy' : 'verified'});
  const item = () => m.page(administrator).items.find(i=>i.id==='speech')!;
  m.command(administrator,{kind:'save',id:'enable',target:'speech',revision:item().revision,...settings,interval:300});
  m.tick();
  await until(()=>!item().checking);
  assert.equal(item().nextAt,now+30_000);
  busy = false;
  now += 30_000;
  m.tick();
  await until(()=>!item().checking);
  const verified = item();
  assert.equal(verified.at,now);
  assert.equal(verified.nextAt,now+300_000);
  busy = true;
  now += 300_000;
  m.tick();
  await until(()=>!item().checking);
  assert.deepEqual(item().reading,verified.reading);
  assert.equal(item().at,verified.at);
  assert.equal(item().expiresAt,verified.expiresAt);
  assert.equal(item().nextAt,now+30_000);
  now += 310_000;
  m.tick();
  await until(()=>!item().checking);
  assert.deepEqual(item().reading,{kind:'service',provider:'doubao',state:'busy'});
});

test('catalog rejects credential fields, arbitrary command fields, ambiguous destinations and unsafe files', (t) => {
  const { root } = team(t);
  const cwd = join(root, 'workspace');
  const file = join(root, 'targets.json');
  const write = (targets: unknown[]) =>
    writeFileSync(file, JSON.stringify({ version: 1, targets }), { mode: 0o600 });
  const site = { id: 'docs', name: '资料站', kind: 'https', url: 'https://example.com/health' };
  const service = { id: 'speech', name: 'Speech', kind: 'service', provider: 'doubao' };
  write([site, lab, service]);
  assert.deepEqual(monitorTargets(file, cwd), [site, lab, service]);
  write([service, { ...service, id: 'duplicate' }]);
  assert.throws(() => monitorTargets(file, cwd));
  assert.throws(() => monitorTargets(file, root));
  for (const invalid of [
    { ...service, url: site.url },
    { ...service, provider: 'unsupported' },
    { ...lab, command: 'unsupported' },
    { ...site, token: 'unsupported' },
    { ...site, kind: 'script' },
    { ...site, url: 'http://example.com/' },
    { ...site, url: 'https://127.0.0.1/' },
    { ...site, url: 'https://example.com/?auth=invalid' },
    { ...site, url: 'https://user@example.com/' },
    { ...site, url: 'https://example.com:8443/' },
    { ...site, id: 'host' },
    { ...lab, snapshot: cwd + '/a' },
  ]) {
    write([invalid]);
    assert.throws(() => monitorTargets(file, cwd), { code: 'invalid_monitor_catalog' });
  }
  write([site, site]);
  assert.throws(() => monitorTargets(file, cwd));
  write([site]);
  symlinkSync(file, join(root, 'link'));
  assert.throws(() => monitorTargets(join(root, 'link'), cwd));
  chmodSync(file, 0o666);
  assert.throws(() => monitorTargets(file, cwd));
  for (const bad of [
    '0.0.0.0',
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '::1',
    '172.31.2.3',
    '192.168.1.2',
    '::ffff:127.0.0.1',
    '192.0.2.12',
    '224.1.2.3',
    '255.255.255.255',
  ])
    assert.equal(publicAddress(bad), false);
  assert.equal(publicAddress('93.184.216.34'), true);
});

test('real GPU snapshot validates every card, suppresses stale metrics and never returns paths', async (t) => {
  let now = Date.now();
  const { app, root } = team(t, { clock: () => now });
  const path = join(root, 'node.json');
  const m = new Monitors(app.work, [{ ...lab, snapshot: path }], probes(root), () => now);
  t.after(() => m.close());
  const item = () => m.page(administrator).items[1]!;
  const card = { name: 'test GPU', totalMiB: 4096, usedMiB: 2048, utilization: 45 };
  const write = (usedMiB: number) =>
    writeFileSync(
      path,
      JSON.stringify({
        sampledAt: now,
        cards: [card, { ...card, usedMiB, utilization: null }],
      }),
      { mode: 0o600 },
    );
  write(2048);
  assert.ok(!item().settings && !item().reading && !item().checking);
  assert.ok(!JSON.stringify(item()).includes(path));
  m.command(administrator, {
    kind: 'save',
    id: 'gpu',
    target: 'lab',
    revision: item().revision,
    ...settings,
  });
  await until(() => item().reading);
  const reading = item().reading;
  assert.ok(reading?.kind === 'gpu' && reading.cards.length === 2 && reading.cards[1]?.utilization === null);
  now += 66_000;
  assert.equal(item().issue, 'stale');
  assert.equal(item().reading, undefined);
  await until(() => !item().checking);
  assert.equal(item().issue, 'stale');
  write(4097);
  now += 30_000;
  await until(() => !item().checking);
  assert.equal(item().issue, 'unavailable');
  assert.equal(item().reading, undefined);
});

test('one active probe, bounded retries, deduplicated incident/recovery and invalidation on remove or replacement', async (t) => {
  let now = Date.now();
  const { app, store } = team(t, { clock: () => now });
  const site: Target = { id: 'site', kind: 'https', name: '资料站', url: 'https://example.com/private-path' };
  const queue: { resolve: (value: Reading) => void; signal: AbortSignal }[] = [];
  const m = new Monitors(
    app.work,
    [site],
    (target, signal) => {
      if (target.kind === 'host') return Promise.reject();
      return new Promise((resolve) => queue.push({ resolve, signal }));
    },
    () => now,
  );
  t.after(() => m.close());
  const item = () => m.page(administrator).items[1]!;
  const notice = () => app.inbox.page('server').items.filter((i) => i.kind === 'monitor' && !i.closed);
  const cmd = (kind: string, id: string) =>
    m.command(administrator, { kind, id, target: 'site', revision: item().revision, ...settings });
  cmd('save', 'activate');
  m.tick();
  assert.equal(item().hostname, 'example.com');
  assert.ok(!JSON.stringify(item()).includes('private-path'));
  assert.equal(queue.length, 1);
  const finish = async (status: number) => {
    queue.shift()!.resolve({ kind: 'https', status, latencyMs: 71 });
    await until(() => !item().checking);
  };
  await finish(503);
  assert.equal(item().issue, 'http');
  assert.equal(notice()[0]?.reason, 'unavailable');
  const seq = store.latest();
  now += 30_000;
  m.tick();
  await finish(504);
  assert.equal(item().nextAt, now + 60_000);
  assert.equal(seq, store.latest());
  now += 60_000;
  m.tick();
  await finish(200);
  assert.equal(notice().length, 1);
  assert.equal(notice()[0]?.reason, 'recovered');
  now += 30_000;
  m.tick();
  cmd('remove', 'remove');
  assert.ok(queue[0]!.signal.aborted);
  await finish(503);
  assert.ok(!item().checking && !item().reading && !item().settings);
  assert.equal(notice().length, 0);
  cmd('save', 'again');
  m.close();
  const changed = new Monitors(
    app.work,
    [{ ...site, url: 'https://example.com/new' }],
    probes('.'),
    () => now,
  );
  assert.equal(changed.page(administrator).items[1]!.settings, undefined);
  changed.close();
});

test('a Bot can only propose an approved target based on actual input, withdrawal voids pending drafts', async (t) => {
  const { cmd, chat, app, replies } = team(t, { monitorTargets: [lab] });
  cmd('alice', 'bot', { name: 'Alice' });
  const m = app.monitors,
    page = () => m.page(administrator);
  const propose = async (id: string, target = 'lab') => {
    const n = replies('alice').length;
    await chat(
      'alice',
      'Test tool:' +
        JSON.stringify({
          tool: 'monitor_propose',
          args: { target, interval: 60, notify: true, messageId: id },
        }),
      id,
    );
    await until(() => replies('alice').length > n && replies('alice').at(-1)?.status === 'complete');
    return replies('alice').at(-1)!.text;
  };
  assert.equal(await propose('no', 'unknown'), 'unknown_monitor');
  assert.equal(JSON.parse(await propose('first')).awaitingHumanConfirmation, true);
  assert.equal(m.page({ id: 'viewer', manage: false }).proposals.length, 0);
  const draft = page().proposals[0]!;
  assert.ok(draft && !page().items[1]?.settings);
  const confirm = (proposalId: string) =>
    m.command(administrator, {
      kind: 'save',
      target: 'lab',
      revision: draft.revision,
      id: 'confirm',
      proposalId,
      ...settings,
    });
  await app.command({ id: 'retract', kind: 'withdraw', sessionId: 'alice', messageId: 'first', version: 1 });
  assert.equal(page().proposals.length, 0);
  assert.throws(() => confirm(draft.id), { code: 'expired_monitor_proposal' });
  await until(() => {
    const s = app.work.ledger.state('alice');
    return s && !s.active && !s.queue.length;
  });
  assert.equal(JSON.parse(await propose('second')).awaitingHumanConfirmation, true);
  const p = page().proposals[0]!;
  confirm(p.id);
  confirm(p.id);
  assert.equal(page().proposals.length, 0);
  assert.equal(page().items[1]?.settings?.interval, 30);
  await app.command({
    id: 'retract2',
    kind: 'withdraw',
    sessionId: 'alice',
    messageId: 'second',
    version: 1,
  });
  assert.ok(page().items[1]?.settings);
});

test('host-only catalog accepts a revision-bound proposal without changing live sampling', async (t) => {
  const { cmd, app } = team(t);
  cmd('home', 'bot', { name: 'Home' });
  const page = () => app.monitors.page(administrator);
  const before = page().items[0]!;
  const messageId = 'changeHost';
  const args = { messageId, target: 'host', paused: true, notify: true, interval: 60 };
  await app.command({
    sessionId: 'home',
    id: messageId,
    kind: 'message',
    text: 'Test tool:' + JSON.stringify({ tool: 'monitor_propose', args }),
  });
  await until(() => page().proposals.length === 1);
  const p = page().proposals[0]!;
  assert.equal(p.paused, true);
  assert.deepEqual(page().items[0]!.settings, before.settings);
  const save = {
    id: 'edit',
    kind: 'save',
    target: 'host',
    revision: before.revision,
    proposalId: p.id,
    interval: 60,
    notify: true,
    paused: true,
  };
  assert.throws(() => app.monitors.command({ id: 'guest', manage: false }, save), /device_admin_required/);
  app.monitors.command(administrator, save);
  assert.equal(page().items[0]!.settings?.paused, true);
  assert.equal(page().proposals.length, 0);
  assert.throws(() => app.monitors.command(administrator, { ...save, id: 'late' }), /stale_monitor/);
});
