import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from './connected.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { administrator } from '../src/devices.ts';
import { fixture, until } from './util.ts';
import type { Client } from '../scripts/client.ts';
import type { DeviceActions } from '../src/device-actions.ts';
import type { NotificationSettings } from '../src/devices.ts';

const api = '/device-actions';
const capability = 'notification.show';
type Registry = DeviceActions['registry'];
type Directory = { devices: ReturnType<Registry['directory']>; notifications: NotificationSettings | null };
type Row = ReturnType<DeviceActions['page']>['items'][number] & { execute?: { args: { label: string } } };
const directory = (c: Client) => request<Directory>(c, '/devices');
const notify = (c: Client, settings: NotificationSettings) =>
  request(c, '/devices', { kind: 'notifications', ...settings });
const register = (c: Client, system = 'granted') =>
  request(c, api, {
    kind: 'register',
    foreground: true,
    client: '0.3.7',
    offers: [
      { capability, implementation: 'native', version: 1, system, foreground: false, confirmation: false },
    ],
  });
const update = (c: Client, row: Row, kind: string, extra = {}) =>
  request<Row>(c, api, { kind, operationId: row.id, version: row.version, ...extra });

async function setup(t: TestContext) {
  const suite = await connected(t);
  const { pair, cmd, server, app } = suite;
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice' });
  const pc = await pair('windows', true);
  const se = await pair('ios', false, pc.c);
  const phone = await pair('ios', false, pc.c);
  const items = async (c: Client, after = 0) =>
    (await request<ReturnType<typeof app.inbox.page>>(c, '/inbox?messages=1&after=' + after)).items;
  const card = async (c: Client) => (await items(c)).find((x) => x.kind === 'message')!;
  return { ...suite, pc, se, phone, items, card };
}

test('shared read watermark, isolated preferences and per-device claims across Windows and two iPhones', async (t) => {
  const { pc, se, phone, items, card, app, replies } = await setup(t);
  const small = await se.c.stream(),
    large = await phone.c.stream();
  await register(se.c);
  await register(phone.c);
  await request(pc.c, '/devices', { kind: 'rename', deviceId: se.id, name: 'SE' });
  await assert.rejects(
    request(se.c, '/devices', { kind: 'rename', deviceId: phone.id, name: 'SE' }),
    /device_admin_required/,
  );
  const devices = (await directory(pc.c)).devices;
  const both = devices.filter((x) => x.platform === 'ios' && x.online);
  assert.equal(both.length, 2);
  assert.equal(both.find((x) => x.id === se.id)?.name, 'SE');
  assert.ok(
    both.every(
      (x) =>
        x.client === '0.3.7' && x.offers[0]?.implementation === 'native' && x.lastActiveAt >= x.createdAt,
    ),
  );
  const prefs = { enabled: true, defaultEnabled: true, bots: { alice: false } };
  await notify(se.c, prefs);
  await notify(phone.c, { enabled: false, defaultEnabled: true, bots: { alice: true } });
  assert.deepEqual((await directory(se.c)).notifications, prefs);
  assert.equal((await directory(pc.c)).notifications, null);
  await assert.rejects(
    request(phone.c, '/devices', { kind: 'notifications', ...prefs, deviceId: se.id }),
    /unknown_field/,
  );
  await assert.rejects(notify(phone.c, { ...prefs, bots: { missing: false } }), /invalid_permission/);

  await pc.c.post({ id: 'first', sessionId: 'alice', text: 'hello' });
  await until(() => replies('alice').at(-1)?.status === 'complete');
  await until(() =>
    [small, large].every((stream) => stream.rows.some((r) => r.event.type === 'message.completed')),
  );
  const first = await card(pc.c);
  assert.equal(first.botId, 'alice');
  assert.equal(first.messageId, replies('alice')[0]!.id);
  assert.equal(first.unreadCount, 1);
  assert.equal(first.notify, true);
  assert.equal((await card(phone.c)).notify, false);
  assert.equal((await card(se.c)).notify, false);
  assert.ok(
    !(await request<ReturnType<typeof app.inbox.page>>(pc.c, '/inbox')).items.some(
      (x) => x.kind === 'message',
    ),
  );
  const claim = { kind: 'claim', itemId: first.id, revision: first.revision };
  const submit = (c: Client) => request<{ claimed: boolean }>(c, '/inbox', claim);
  const bothClaims = await Promise.all([submit(pc.c), submit(pc.c)]);
  assert.equal(bothClaims.filter((x) => x.claimed).length, 1);
  assert.equal((await submit(se.c)).claimed, false);
  await notify(phone.c, { enabled: true, defaultEnabled: false, bots: { alice: true } });
  assert.equal((await submit(phone.c)).claimed, true);
  await request(phone.c, '/inbox', { ...claim, kind: 'ack' });
  assert.equal((await card(se.c)).unreadCount, 1);

  const cursor = large.rows.at(-1)!.seq;
  await large.close();
  await pc.c.post({ id: 'second', sessionId: 'alice', text: 'follow-up' });
  await until(() => replies('alice').length === 2 && replies('alice')[1]!.status === 'complete');
  const second = await card(pc.c);
  assert.equal(second.id, first.id);
  assert.equal(second.unreadCount, 2);
  assert.equal(second.notify, true);
  await request(pc.c, '/inbox', { ...claim, kind: 'ack' });
  await request(pc.c, '/inbox', { ...claim, kind: 'ack' });
  assert.equal((await card(pc.c)).notify, true);
  await assert.rejects(request(pc.c, '/inbox', { ...claim, kind: 'read' }), /stale_inbox_item/);
  assert.equal((await submit(pc.c)).claimed, false);
  const read = (through: number) =>
    request(se.c, '/inbox', { kind: 'readSession', sessionId: 'alice', through });
  assert.deepEqual(await read(first.revision), { read: 1 });
  assert.deepEqual(await read(first.revision), { read: 0 });
  assert.equal((await card(pc.c)).unreadCount, 1);
  const live = await request<ReturnType<typeof app.inbox.page>>(pc.c, '/inbox?messages=1&open=1');
  assert.ok(live.items.some(item => item.id === first.id && item.unreadCount === 1));
  assert.deepEqual(await read(second.revision), { read: 1 });
  const replay = await phone.c.stream(cursor);
  await until(() => replay.rows.some((r) => r.event.type === 'inbox.read'));
  const cleared = (await items(phone.c, cursor)).find((r) => r.id === first.id)!;
  assert.equal(cleared.closed, true);
  const open = await request<ReturnType<typeof app.inbox.page>>(phone.c, '/inbox?messages=1&open=1');
  assert.ok(!open.items.some(item => item.id === cleared.id));
  await assert.rejects(request(phone.c, '/inbox?open=2'), /invalid_query/);
  assert.equal(cleared.unreadCount, 0);
  assert.ok(cleared.readAt);
  await assert.rejects(read(1e9), /invalid_cursor/);
  await replay.close();
  await small.close();
  await until(() => !app.devices.online(se.id) && !app.devices.online(phone.id));
});

test('Bot routes a notification from the authenticated human device with one authorized native execution', async (t) => {
  const { pc, se, phone, replies } = await setup(t);
  const streams = await Promise.all([se.c.stream(), phone.c.stream(), pc.c.stream()]);
  await register(se.c);
  await register(phone.c);
  const issue = (id: string, targetId?: string) =>
    request<Row>(pc.c, api, {
      kind: 'request',
      id,
      capability,
      sessionId: 'alice',
      expiresAt: Date.now() + 120000,
      args: { label: 'Hello' },
      targetId,
    });
  assert.equal((await issue('pick')).state, 'choose');
  await request(pc.c, api, { kind: 'prefer', capability, mode: 'auto', targetId: se.id });
  await pc.c.post({
    id: 'fromPC',
    sessionId: 'alice',
    text:
      'Test tool:' +
      JSON.stringify({
        tool: 'device_notify',
        args: { action: 'request', label: 'From the managed assistant' },
      }),
  });
  await until(() => replies('alice').at(-1)?.status === 'complete');
  const result = JSON.parse(replies('alice')[0]!.text);
  const page = await request<ReturnType<DeviceActions['page']>>(se.c, api);
  const operation = page.items.find((item) => item.id === result.operationId)!;
  assert.equal(operation.sourceId, pc.id);
  assert.equal(operation.targetId, se.id);
  assert.equal(operation.state, 'permission');
  assert.ok(operation.source?.messageId);
  const ready = await update(pc.c, operation, 'authorize', { allow: true });
  assert.equal(ready.state, 'ready');
  await assert.rejects(update(phone.c, ready, 'claim'), /not_executor/);
  const claimed = await update(se.c, ready, 'claim');
  assert.equal(claimed.execute?.args.label, 'From the managed assistant');
  await assert.rejects(update(se.c, ready, 'claim'), /stale_operation/);
  const receipt = { outcome: 'done', resourceId: claimed.id };
  const done = await update(se.c, claimed, 'result', receipt);
  assert.equal(done.state, 'done');
  assert.deepEqual(await update(se.c, claimed, 'result', receipt), done);

  await register(pc.c);
  assert.equal((await issue('local')).targetId, pc.id);
  const explicit = await issue('target', phone.id);
  assert.equal(explicit.targetId, phone.id);
  const approved = await update(pc.c, explicit, 'authorize', { allow: true });
  await notify(phone.c, { enabled: false, defaultEnabled: true, bots: { alice: true } });
  await assert.rejects(update(phone.c, approved, 'claim'), /stale_operation/);
  assert.equal((await issue('muted', phone.id)).reason, 'notifications_disabled');
  await register(se.c, 'denied');
  assert.equal((await issue('denied', se.id)).reason, 'system_denied');
  await Promise.all(streams.map((x) => x.close()));
});

test('one Worker request is routed to the entry Bot, handled once and never re-notified after an answer', async (t) => {
  const { pc, se, phone, task, l, items, worker } = await setup(t);
  await notify(phone.c, { enabled: true, defaultEnabled: false, bots: { alice: true } });
  const id = task('alice', 'Review', 'decision');
  await until(() => l.task(id).status === 'waiting');
  const pending = (await items(phone.c)).filter((item) => item.taskId === id && item.requestId);
  assert.equal(pending.length, 1);
  const item = pending[0]!;
  assert.equal(item.botId, 'alice');
  assert.equal(item.notify, true);
  const answer = {
    kind: 'answer',
    requestId: item.requestId,
    revision: item.requestRevision,
    answer: { decision: 'accept' },
  };
  const result = await Promise.allSettled([
    pc.c.send({ ...answer, id: 'one', sessionId: 'alice' }),
    phone.c.send({ ...answer, id: 'two', sessionId: worker(id).sessionId }),
  ]);
  assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1);
  await until(() => l.task(id).status === 'submitted');
  assert.equal((await items(se.c)).find((x) => x.id === item.id)?.closed, true);
  assert.deepEqual(
    await request(se.c, '/inbox', { kind: 'claim', itemId: item.id, revision: item.revision }),
    { claimed: false },
  );
});
test('native routing never silently forwards a denied or muted request, ignores simulated offers, and survives watch changes', async (t) => {
  const { pc, se, phone, app } = await setup(t);
  const ws = await pc.c.stream();
  const watch = await pc.c.stream(0, 'alice');
  const other = await se.c.stream();
  const third = await phone.c.stream();
  await register(pc.c, 'denied');
  await register(se.c);
  await request(phone.c, api, {
    kind: 'register',
    client: 'fixture',
    foreground: true,
    offers: [
      {
        capability,
        implementation: 'simulation',
        version: 1,
        foreground: false,
        confirmation: false,
        system: 'granted',
      },
    ],
  });
  const issue = (id: string, targetId?: string) =>
    request<Row>(pc.c, api, {
      kind: 'request',
      id,
      capability,
      sessionId: 'alice',
      expiresAt: Date.now() + 120000,
      args: { label: 'Hello' },
      targetId,
    });
  assert.equal((await issue('denied')).reason, 'system_denied');
  assert.equal((await issue('simulated', phone.id)).reason, 'capability_missing');
  await register(pc.c, 'ask');
  assert.equal((await issue('unconfigured')).targetId, se.id);
  await register(pc.c);
  await ws.close();
  assert.ok(app.devices.online(pc.id));
  assert.equal((await issue('overlap')).targetId, pc.id);
  await notify(pc.c, { enabled: true, defaultEnabled: true, bots: { alice: false } });
  assert.equal((await issue('muted')).reason, 'notifications_disabled');
  await request(pc.c, '/devices', { kind: 'revoke', deviceId: se.id });
  assert.deepEqual((await directory(pc.c)).devices.map((x) => x.id).sort(), [pc.id, phone.id].sort());
  await assert.rejects(directory(se.c), /unauthorized/);
  await watch.close();
  await other.close();
  await third.close();
});

test('upgrade skips historical replies, restart preserves settings, claims and shared read state without phantom presence', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-mobile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = async (action: (app: Runtime) => Promise<void>) => {
    const store = new Store(join(root, 'test.db'), 'mobile');
    const app = new Runtime(store, { autoRegister: true, launch: { ...fixture, cwd: root } });
    try {
      await action(app);
    } finally {
      await app.shutdown();
      store.close();
    }
  };
  const send = async (app: Runtime, id: string) => {
    await app.command({ id, sessionId: 'alice', kind: 'message', text: id });
    // Persist a fully ended turn. A completed response can precede turn end.
    await until(
      () =>
        !app.snapshot().sessions.find((s) => s.id === 'alice')?.active &&
        app.messages
          .page('alice')
          .messages.some((m) => m.direction === 'out' && m.status === 'complete' && m.turnId === id),
    );
  };
  let device = '';
  const settings = { enabled: true, defaultEnabled: false, bots: { alice: true } };
  const cards = (app: Runtime) => app.inbox.page(device, 0, true).items.filter((x) => x.kind === 'message');
  await run(async (app) => {
    app.work.register('alice');
    const invite = app.devices.command(administrator, { kind: 'invite' }) as {
      code: string;
      inviteId: string;
    };
    const paired = app.devices.pair({
      ...app.devices.identity,
      platform: 'ios',
      name: 'SE',
      code: invite.code,
      inviteId: invite.inviteId,
    });
    device = paired.device.id;
    await send(app, 'historical');
    app.store.db.exec("DELETE FROM meta WHERE key='messageNotificationsStart'");
  });
  await run(async (app) => {
    assert.deepEqual(cards(app), []);
    app.devices.connect(device);
    app.devices.command({ id: device, manage: false }, { kind: 'notifications', ...settings });
    await send(app, 'newReply');
    const card = cards(app)[0]!;
    assert.equal(card.unreadCount, 1);
    assert.deepEqual(app.inbox.command(device, { kind: 'claim', itemId: card.id, revision: card.revision }), {
      claimed: true,
    });
  });
  await run(async (app) => {
    assert.equal(app.devices.online(device), false);
    assert.deepEqual(app.devices.notifications(device), settings);
    const card = cards(app)[0]!;
    assert.equal(card.notify, false);
    assert.equal(card.unreadCount, 1);
    app.inbox.command(device, { kind: 'readSession', sessionId: 'alice', through: card.revision });
  });
  await run(async (app) => {
    assert.ok(cards(app)[0]!.closed);
    assert.equal(cards(app)[0]!.unreadCount, 0);
  });
});
