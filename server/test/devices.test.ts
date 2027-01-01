import { test } from 'node:test';
import { request, connected } from './connected.ts';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Offline } from '../scripts/offline.ts';
import assert from 'node:assert/strict';
import { until } from './util.ts';
import { Client } from '../scripts/client.ts';
import type { Device } from '../src/devices.ts';

test('one-time paired devices, instance checks before spend, no reusable secrets in journal, expiry and attempt limits', async (t) => {
  let clock = Date.now();
  const { admin, server, app, invite } = await connected(t, () => clock);
  try {
    const identity = await request(admin, '/identity', undefined, true);
    assert.deepEqual(identity, app.devices.identity);
    const make = async () => {
      const { inviteId, instanceId, protocol, code } = await invite();
      return { inviteId, instanceId, protocol, code, platform: 'ios', name: 'phone' };
    };
    const exchange = (payload: unknown) =>
      request<{ token: string; device: Device }>(admin, '/pair', payload, true);
    const first = await make();
    await assert.rejects(exchange({ ...first, instanceId: 'wrong' }), /different_server/);
    await assert.rejects(exchange({ ...first, protocol: 20 }), /different_server/);
    const result = await Promise.allSettled([exchange(first), exchange(first)]);
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
    const won = result.find((r) => r.status === 'fulfilled')!.value;
    const visible = JSON.stringify([await request(admin, '/devices'), await admin.page()]);
    assert.ok(!visible.includes(won.token) && !visible.includes(first.code));
    const second = await make();
    for (let i = 0; i < 5; i++)
      await assert.rejects(exchange({ ...second, code: 'incorrect' }), /invalid_invitation/);
    await assert.rejects(exchange(second), /invalid_invitation/);
    const third = await make();
    clock += 180000;
    await assert.rejects(exchange(third), /invalid_invitation/);
    assert.equal(app.devices.list().length, 1);
  } finally {
    await server.close();
  }
});

test('forwarded HTTP and WebSocket requests require a paired device, even with the local token', async (t) => {
  const { server, admin, pair } = await connected(t);
  try {
    const { c } = await pair('windows', true);
    for (const client of [admin, c]) client.headers['X-Forwarded-Proto'] = 'https';
    await assert.rejects(admin.device(), /unauthorized/);
    await assert.rejects(admin.stream(), /stream_failed/);
    await c.device();
    const stream = await c.stream();
    await stream.close();
  } finally {
    await server.close();
  }
});

test('Windows, iOS, Android receive a common cursor. Revoke one socket, preserve the other devices and live turn', async (t) => {
  const { server, pair, invite, app, state } = await connected(t);
  try {
    const pc = await pair('windows', true);
    const a = await pair('ios', false, pc.c);
    const b = await pair('android', false, pc.c);
    const apple = await a.c.stream(),
      droid = await b.c.stream();
    const payload = { sessionId: 'alice', id: 'question', text: 'hold' };
    await assert.rejects(pc.c.post({ ...payload, sourceDevice: b.id }), /unknown_field/);
    const sent = await pc.c.post(payload);
    await until(() => state('alice')?.active?.phase === 'running');
    assert.equal((await b.c.messages('alice')).messages[0]?.sourceDevice, pc.id);
    assert.equal(app.store.sourceDevice(sent.id), pc.id);
    await assert.rejects(invite(a.c), /device_admin_required/);
    await assert.rejects(
      request(a.c, '/devices', { kind: 'revoke', deviceId: b.id }),
      /device_admin_required/,
    );
    const closed = once(apple.ws, 'close');
    await request(pc.c, '/devices', { kind: 'revoke', deviceId: a.id });
    await closed;
    await assert.rejects(a.c.snapshot(), /unauthorized/);
    await assert.rejects(a.c.stream(), /stream_failed/);
    assert.equal(state('alice')?.active?.turnId, 'question');
    await b.c.post({ sessionId: 'alice', id: 'again', text: 'follow-up' });
    await until(() => droid.rows.some((r) => r.event.type === 'message.completed'));
    const cursor = droid.rows.at(-1)!.seq;
    assert.deepEqual(await request(b.c, '/devices', { kind: 'ack', cursor }), { cursor });
    assert.deepEqual(await request(b.c, '/devices', { kind: 'ack', cursor: 0 }), { cursor });
    await assert.rejects(request(b.c, '/devices', { kind: 'ack', cursor: 999999 }), /invalid_cursor/);
    assert.equal(app.devices.device(pc.id).cursor, 0);
    assert.equal(app.devices.device(b.id).cursor, cursor);
    await droid.close();
  } finally {
    await server.close();
  }
});

test('notification acknowledgment is per device, read is shared, two approvals execute at most once', async (t) => {
  const { server, pair, app, cmd, task, worker, l, replies, state } = await connected(t);
  try {
    const a = await pair('ios'),
      b = await pair('android');
    cmd('alice', 'bot', { name: 'Alice' });
    const id = task('alice', 'Review', 'decision');
    await until(() => l.task(id).status === 'waiting');
    const sid = worker(id).sessionId;
    const receipt = state(sid)!.active!.questions[0]!;
    const get = async (c: Client) =>
      (await request<ReturnType<typeof app.inbox.page>>(c, '/inbox')).items.find(
        (x) => x.requestId === receipt.requestId,
      )!;
    const first = await get(a.c);
    assert.equal(first.notify, true);
    const link = '/requests?sessionId=alice&requestId=' + receipt.requestId;
    const cards = (path: string) => request<ReturnType<typeof app.decisions.list>>(a.c, path);
    const before = await cards(link);
    assert.equal(before.items[0]?.revision, first.requestRevision);
    assert.equal(before.more, false);
    assert.equal((await cards(link + '&taskId=unrelated')).items.length, 0);
    assert.equal(
      (await cards('/requests?sessionId=someone-else&scope=history&requestId=' + receipt.requestId)).items
        .length,
      0,
    );
    const ack = { itemId: first.id, revision: first.revision, kind: 'ack' };
    await request(a.c, '/inbox', ack);
    await request(a.c, '/inbox', ack);
    assert.equal((await get(a.c)).notify, false);
    assert.equal((await get(b.c)).notify, true);
    await request(b.c, '/inbox', { ...ack, kind: 'read' });
    assert.ok((await get(a.c)).readAt);
    assert.equal((await get(a.c)).closed, false);
    assert.equal(state(sid)!.active!.questions.length, 1);
    assert.equal(first.sessionId, 'alice');
    assert.equal(replies('alice').length, 0);
    assert.equal(state('alice')?.loaded ?? false, false);
    await a.c.post({ id: 'talk', sessionId: 'alice', text: 'still here' });
    await until(() => replies('alice').some((m) => m.text === 'still here'));
    const answer = {
      sessionId: 'alice',
      kind: 'answer',
      requestId: receipt.requestId,
      revision: first.requestRevision,
      answer: { decision: 'accept' },
    };
    const result = await Promise.allSettled([
      a.c.send({ ...answer, id: 'phone1' }),
      b.c.send({ ...answer, id: 'phone2', sessionId: sid }),
    ]);
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
    await until(() => l.task(id).status === 'submitted');
    assert.equal((await get(a.c)).closed, true);
    assert.equal((await cards(link)).items.length, 0);
    const history = await cards(link + '&scope=history');
    assert.equal(history.items[0]?.phase, 'applied');
    assert.equal(history.items[0]?.requestId, receipt.requestId);
    assert.equal((await cards(link + '&scope=history&after=' + history.after)).items.length, 0);
    assert.equal(app.store.after(0, 256).filter((e) => e.event.type === 'input.answered').length, 1);
    assert.equal(app.inbox.page(a.id).items.filter((i) => i.kind === 'result' && !i.closed).length, 0);
  } finally {
    await server.close();
  }
});
test('quota exhaustion is visible without a successful model turn, even after client reconnect', async (t) => {
  const { server, pair, app, state } = await connected(t);
  try {
    const { c, id } = await pair('windows');
    await c.post({ sessionId: 'alice', id: 'exhausted', text: 'quota' });
    await until(() => state('alice')?.recovery?.reason === 'quota_exhausted');
    assert.equal(state('alice')?.queue.length,1);
    assert.equal(state('alice')?.review,undefined);
    const items = app.inbox.page(id).items;
    assert.equal(items.filter((i) => i.kind === 'quota').length, 1);
    assert.equal(items.find((i) => i.kind === 'quota')?.notify, true);
    assert.equal((await c.messages('alice')).messages.filter((m) => m.direction === 'out').length, 0);
    assert.deepEqual(app.inbox.page(id).items, items);
    assert.equal(app.inbox.page(id, app.store.latest()).items.length, 0);
  } finally {
    await server.close();
  }
});

test('a disconnected phone persists edits and unsent drafts. Lost ACKs resend one exact command, only to the paired instance', async (t) => {
  const { server, app, pair, root, replies } = await connected(t);
  const phone = await pair('ios'),
    other = await pair('android');
  const path = join(root, 'cache.db');
  let db = new DatabaseSync(path);
  try {
    const owner = { ...app.devices.identity, deviceId: phone.id };
    let local = new Offline(db, owner);
    const first = { id: 'one', kind: 'message' as const, sessionId: 'alice', text: 'draft' };
    local.save(first);
    local.save({ ...first, text: 'edited' });
    local.save({ ...first, id: 'two', sessionId: 'bob' });
    local.send('one');
    assert.throws(() => local.save(first), /already_queued/);
    assert.throws(() => local.save({ ...first, kind: 'answer' } as never), /unsafe_draft/);
    assert.throws(() => new Offline(db, { ...owner, deviceId: other.id }), /different_device/);
    await assert.rejects(local.sync(other.c), /different_device/);
    const wrong = Object.create(phone.c) as Client;
    wrong.identity = async () => ({ ...owner, instanceId: 'wrong' });
    wrong.device = async () => assert.fail('sent credentials before verifying instance');
    await assert.rejects(local.sync(wrong), /different_server/);
    const crash = Object.create(phone.c) as Client;
    crash.post = async (input) => {
      await phone.c.post(input);
      throw new Error('lost');
    };
    await assert.rejects(local.sync(crash), /lost/);
    db.close();
    db = new DatabaseSync(path);
    local = new Offline(db, owner);
    await until(() => replies('alice').length === 1);
    await local.sync(phone.c);
    assert.deepEqual(
      local.list().map((d) => [d.state, d.draft.id]),
      [['draft', 'two']],
    );
    assert.equal(
      app.messages.page('alice').messages.filter((m) => m.text === 'edited' && m.direction === 'in').length,
      1,
    );
    assert.equal(app.messages.page('bob').messages.length, 0);
    assert.equal(app.devices.device(phone.id).cursor, local.cursor());
    const before = local.cursor();
    const gap = Object.create(phone.c) as Client;
    gap.page = async () => ({
      cursor: before + 3,
      latest: before + 3,
      entries: [{ ...app.store.after(0)[0]!, seq: before + 3 }],
    });
    await assert.rejects(local.sync(gap), /replay_gap/);
    assert.equal(local.cursor(), before);
    assert.equal(app.devices.device(phone.id).cursor, before);
  } finally {
    db.close();
    await server.close();
  }
});

test('a reply drafted offline never binds to a different question, and cannot approve any operation', async (t) => {
  const { server, cmd, task, pair, app, l } = await connected(t);
  const pc = await pair('windows'),
    phone = await pair('android');
  const db = new DatabaseSync(':memory:');
  try {
    const local = new Offline(db, { ...app.devices.identity, deviceId: phone.id });
    cmd('alice', 'bot', { name: 'Alice' });
    const a = task('alice', 'one', 'personal');
    const b = task('alice', 'two', 'decision');
    await until(() => app.decisions.counts().total === 2);
    const offer = (await pc.c.requests('alice')).items;
    for (const q of offer) {
      const d = {
        kind: 'reply' as const,
        id: 'draft' + q.requestId,
        sessionId: 'alice',
        text: 'yes',
        requestId: q.requestId,
        revision: q.revision,
      };
      local.save(d);
      local.send(d.id);
    }
    const first = offer.find((q) => q.taskId === a)!;
    await pc.c.post({
      id: 'here',
      kind: 'reply',
      sessionId: 'alice',
      text: 'answered',
      requestId: first.requestId,
      revision: first.revision,
    });
    await until(() => l.task(a).status === 'submitted');
    task('alice', 'three', 'personal');
    await until(() => app.decisions.counts().total === 2);
    await local.sync(phone.c);
    assert.deepEqual(
      local.list().map((i) => i.state),
      ['review', 'review'],
    );
    assert.equal(app.decisions.counts().total, 2);
    assert.equal(l.task(b).status, 'waiting');
    assert.equal(app.store.after(0, 256).filter((e) => e.event.type === 'input.answered').length, 1);
  } finally {
    db.close();
    await server.close();
  }
});

test('an owner can change a paired phone in place. Existing credentials, notification choices and other streams survive', async (t) => {
  const { app, admin, server, pair, invite } = await connected(t);
  t.after(() => server.close());
  const pc = await pair('windows', true);
  const phone = await pair('ios');
  const other = await pair('android');
  const device = () => app.devices.device(phone.id);
  const role = (level: string, revision: number, deviceId = phone.id) => ({
    kind: 'permission',
    deviceId,
    level,
    revision,
  });
  const before = device();
  assert.ok(app.devices.device(pc.id).owner);
  assert.equal(before.manage, false);
  const settings = { enabled: true, defaultEnabled: false, bots: {} };
  await request(phone.c, '/devices', { kind: 'notifications', ...settings });
  await assert.rejects(request(phone.c, '/devices', role('manager', 0)), /device_owner_required/);
  await assert.rejects(request(pc.c, '/devices', role('owner', 0)), /invalid_permission/);
  await assert.rejects(request(pc.c, '/devices', role('standard', 0, pc.id)), /device_self_permission/);
  const stream = await phone.c.stream();
  const watching = await other.c.stream();
  const closed = once(stream.ws, 'close');
  await request(pc.c, '/devices', role('manager', 0));
  await closed;
  assert.equal(device().manage, true);
  assert.equal((await phone.c.device()).self.id, before.id);
  assert.equal(device().createdAt, before.createdAt);
  assert.equal(device().cursor, before.cursor);
  assert.deepEqual(app.devices.notifications(phone.id), settings);
  assert.equal((await request<{ self: Device }>(phone.c, '/devices')).self.manage, true);
  await until(() => watching.rows.some((e) => e.event.type === 'device.permission'));
  assert.equal(watching.ws.readyState, 1);
  const manager = device();
  await assert.rejects(request(phone.c, '/devices', role('manager', 0, other.id)), /device_owner_required/);
  await assert.rejects(
    request(phone.c, '/devices', { kind: 'revoke', deviceId: pc.id }),
    /device_owner_required/,
  );
  await assert.rejects(
    request(phone.c, '/devices', { kind: 'invite', manage: true, windowsOnly: true }),
    /device_owner_required/,
  );
  const { inviteId, code, instanceId, protocol } = await invite(phone.c, true);
  await request(pc.c, '/devices', role('standard', 1));
  await assert.rejects(invite(phone.c, true), /device_admin_required/);
  await assert.rejects(
    request(admin, '/pair', { inviteId, code, instanceId, protocol, name: 'old', platform: 'windows' }, true),
    /invalid_invitation/,
  );
  assert.throws(() => app.devices.command(manager, { kind: 'invite' }), /stale_device_permission/);
  assert.equal((await request<{ self: Device }>(phone.c, '/devices')).self.manage, false);
  assert.deepEqual(app.devices.notifications(phone.id), settings);
  const races = await Promise.allSettled([
    request(pc.c, '/devices', role('manager', 2)),
    request(pc.c, '/devices', role('manager', 2)),
  ]);
  assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(device().permissionRevision, 3);
  assert.ok(!app.devices.current(manager));
  await assert.rejects(request(pc.c, '/devices', role('standard', 1)), /stale_device_permission/);
  await request(pc.c, '/devices', { kind: 'revoke', deviceId: phone.id });
  await assert.rejects(request(pc.c, '/devices', role('standard', 3)), /device_not_found/);
  await watching.close();
});

test('Windows trust comes from the issuing authority, never a client platform claim', async (t) => {
  const { app, admin, server, pair } = await connected(t);
  t.after(() => server.close());
  const pc = await pair('windows', true);
  const mobile = await pair('ios', true, pc.c);
  const guest = await pair('windows', false, pc.c);
  const delegated = await pair('windows', true, mobile.c);
  assert.equal(app.devices.device(mobile.id).owner, false);
  assert.equal(app.devices.device(guest.id).manage, false);
  assert.equal(app.devices.device(delegated.id).owner, false);
  await assert.rejects(
    request(delegated.c, '/devices', { kind: 'revoke', deviceId: pc.id }),
    /device_owner_required/,
  );
  const { inviteId, instanceId, protocol, code } = await request<{
    inviteId: string;
    instanceId: string;
    protocol: number;
    code: string;
  }>(pc.c, '/devices', { kind: 'invite', manage: true, windowsOnly: true });
  const claim = (platform: string) =>
    request<{ device: Device }>(
      admin,
      '/pair',
      { inviteId, instanceId, protocol, code, platform, name: 'workstation' },
      true,
    );
  await assert.rejects(claim('ios'), /windows_invite_only/);
  const second = (await claim('windows')).device;
  assert.ok(second.owner && second.manage);
  await request(pc.c, '/devices', { kind: 'permission', deviceId: second.id, revision: 0, level: 'manager' });
  assert.equal(app.devices.device(second.id).owner, false);
  assert.equal(app.devices.device(second.id).manage, true);
});

test('ownership handover validates both revisions, expires grants and changes both peers atomically', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const pc = await s.pair('windows', true);
  const target = await s.pair('windows', true, pc.c);
  const phone = await s.pair('android', true, pc.c);
  const devices = s.app.devices;
  const transfer = {kind:'transferOwner', deviceId:target.id, revision:0, ownerRevision:0};
  const send = (args: object) => request(pc.c, '/devices', {...transfer, ...args});
  await assert.rejects(request(target.c, '/devices', transfer), /device_owner_required/);
  await assert.rejects(send({deviceId:phone.id}), /invalid_permission/);
  await assert.rejects(send({deviceId:pc.id}), /device_self_permission/);
  await assert.rejects(send({revision:1}), /stale_device_permission/);
  await assert.rejects(send({ownerRevision:1}), /stale_device_permission/);
  const grants = await Promise.all([pc,target].map(d => request<Device & {inviteId:string; code:string}>(
    d.c, '/devices', {kind:'invite', manage:true})));
  const observed: boolean[][] = [];
  const off = devices.onPermission(() => observed.push([!!devices.device(pc.id).owner, !!devices.device(target.id).owner]));
  await send({});
  off();
  assert.deepEqual(observed, [[false,true],[false,true]]);
  for (const d of [pc,target]) {
    assert.equal(devices.device(d.id).manage, true);
    assert.equal(devices.device(d.id).permissionRevision, 1);
  }
  for (const g of grants) assert.throws(() => devices.pair({...devices.identity, inviteId:g.inviteId,
    code:g.code, name:'expired', platform:'windows'}), /invalid_invitation/);
  await assert.rejects(send({}), /device_owner_required/);
  await request(target.c, '/devices', {...transfer, deviceId:pc.id, revision:1, ownerRevision:1});
  assert.ok(devices.device(pc.id).owner && !devices.device(target.id).owner);
});

test('legacy Windows manager preserves its credential and cursor through migration and explicit promotion', async () => {
  const { Store } = await import('../src/store.ts');
  const { Devices, administrator } = await import('../src/devices.ts');
  const { digest } = await import('../src/common.ts');
  const store = new Store(':memory:', 'old-db');
  try {
    const token = 'x'.repeat(43);
    store.db.exec(`CREATE TABLE devices(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,platform TEXT NOT NULL,manage INTEGER NOT NULL,
      credential TEXT UNIQUE,created INTEGER NOT NULL,revoked INTEGER,cursor INTEGER NOT NULL DEFAULT 0
    ) STRICT`);
    store.db.prepare("INSERT INTO devices VALUES('old','My PC','windows',1,?,1,NULL,42)").run(digest(token));
    const d = new Devices(store, Date.now);
    const peer = d.authenticate('Bearer ' + token);
    assert.equal(peer.owner, false);
    assert.equal(peer.manage, true);
    d.command(administrator, { kind: 'permission', deviceId: peer.id, revision: 0, level: 'owner' });
    assert.equal(d.current(peer), false);
    const restored = new Devices(store, Date.now);
    assert.ok(restored.authenticate('Bearer ' + token).owner);
    assert.equal(restored.device(peer.id).cursor, 42);
  } finally {
    store.close();
  }
});

test('inbox batch reads and clears are revision scoped and never resolve pending decisions', async t => {
  const {server, app, pair, cmd} = await connected(t);
  try {
    const { c } = await pair('ios');
    cmd('alice','bot',{name:'Alice'});
    const add = (key: string, reason: string) =>
      app.store.transaction(() => app.store.append('alice', { type:'inbox.native', projectId:'test', key, reason }));
    add('passive','native_changed');
    add('active','uncertain');
    add('newer','updated');
    const page = async () => (await request<ReturnType<typeof app.inbox.page>>(c,'/inbox')).items.filter(i=>i.kind==='native');
    const refs = (await page()).map(a=>({itemId:a.id,revision:a.revision}));
    assert.equal(refs.length,3);
    add('newer','completed');
    const mark = (kind:string) => request<{changed:string[]}>(c,'/inbox',{kind,items:refs});
    assert.equal((await mark('clearProcessed')).changed.length,0);
    assert.equal((await mark('readMany')).changed.length,1);
    assert.equal((await page()).filter(i=>i.readAt).length,1);
    assert.equal((await mark('clearProcessed')).changed.length,1);
    assert.equal((await mark('clearProcessed')).changed.length,0);
    assert.deepEqual((await page()).filter(i=>!i.closed).map(i=>i.reason).sort(),['completed','uncertain']);
  } finally { await server.close(); }
});
