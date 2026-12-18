import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Client } from '../scripts/client.ts';
import type { DeviceActions } from '../src/device-actions.ts';
import { connected, request } from './connected.ts';
import { until } from './util.ts';

const api = '/device-actions';
const cap = 'alarm.create';
type Row = ReturnType<DeviceActions['page']>['items'][number] & { execute?: { args: { fireAt: number } } };
const update = (c: Client, kind: string, o: Row, extra = {}) =>
  request<Row>(c, api, { kind, operationId: o.id, version: o.version, ...extra });
async function setup(t: TestContext) {
  let now = 1000;
  const suite = await connected(t, () => now);
  const { admin, pair, cmd, server } = suite;
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice' });
  const pc = await pair('windows', true),
    phone = await pair('ios'),
    ipad = await pair('ios'),
    android = await pair('android');
  const offer = { capability: cap, version: 1, system: 'granted', confirmation: false, foreground: false };
  const register = (c: Client, offers: object[] = [offer], foreground = true) =>
    request(c, api, { kind: 'register', client: 'test', foreground, offers });
  await register(pc.c, []);
  for (const d of [phone, ipad, android]) await register(d.c);
  const page = (c = admin) => request<ReturnType<DeviceActions['page']>>(c, api + '?capability=' + cap);
  const get = async (id: string) => (await page()).items.find((x) => x.id === id)!;
  const prefer = (mode: string, targetId?: string, sourceId?: string) =>
    request(pc.c, api, { kind: 'prefer', capability: cap, mode, targetId, sourceId });
  const grant = (targetId: string, mode = 'allow', memberId = 'alice') =>
    request(admin, api, { kind: 'grant', memberId, capability: cap, mode, targetId });
  let serial = 0;
  const alarm = (c: Client, extra = {}) =>
    request<Row>(c, api, {
      kind: 'request',
      id: 'alarm' + ++serial,
      capability: cap,
      sessionId: 'alice',
      expiresAt: now + 180_000,
      args: { label: 'wake up', fireAt: now + 360_000 },
      ...extra,
    });
  return {
    ...suite,
    pc,
    phone,
    ipad,
    android,
    alarm,
    prefer,
    grant,
    register,
    offer,
    page,
    get,
    advance: (dt: number) => {
      now += dt;
    },
  };
}

test('four paired clients. Current device before backup, explicit once, fixed, per-source and ask. Names never identify devices', async (t) => {
  const { app, pc, phone, ipad, android, alarm, grant, prefer, page } = await setup(t);
  assert.equal((await page()).candidates?.length, 3);
  const one = await alarm(pc.c);
  assert.equal(one.state, 'choose');
  assert.equal(app.inbox.page(phone.id).items.find((x) => x.operationId === one.id)?.reason, 'choose');
  const selected = await update(phone.c, 'select', one, { targetId: android.id });
  assert.equal(selected.state, 'permission');
  assert.equal(selected.sourceId, pc.id);
  await assert.rejects(update(pc.c, 'authorize', one, { allow: true }), /stale_operation/);
  const yes = await update(pc.c, 'authorize', selected, { allow: true });
  assert.equal(yes.state, 'ready');
  await assert.rejects(update(ipad.c, 'claim', yes), /not_executor/);
  const claim = await update(android.c, 'claim', yes);
  assert.equal(claim.execute?.args.fireAt, 361000);
  await assert.rejects(update(android.c, 'claim', yes), /stale_operation/);
  const done = { outcome: 'done', resourceId: 'alarm-local' };
  const result = await update(android.c, 'result', claim, done);
  assert.deepEqual(await update(android.c, 'result', claim, done), result);
  assert.equal(result.state, 'done');
  assert.equal((await alarm(pc.c)).state, 'choose');
  await prefer('auto', android.id, pc.id);
  await grant(android.id);
  assert.equal((await alarm(pc.c)).targetId, android.id);
  assert.equal((await alarm(phone.c)).targetId, phone.id);
  assert.equal((await alarm(pc.c, { targetId: ipad.id })).targetId, ipad.id);
  assert.equal((await alarm(pc.c)).state, 'ready');
  await prefer('fixed', android.id);
  assert.equal((await alarm(ipad.c)).targetId, android.id);
  await prefer('ask');
  assert.equal((await alarm(phone.c)).state, 'choose');
  assert.equal((await alarm(phone.c, { targetId: ipad.id })).targetId, ipad.id);
  await assert.rejects(alarm(pc.c, { sourceId: phone.id }), /unknown_field/);
  await assert.rejects(alarm(pc.c, { args: { command: 'shell' } }), /unknown_field/);
  await assert.rejects(alarm(pc.c, { capability: 'shell' }), /invalid_option/);
});

test('permission changes, foreground, offline and expiry never silently retarget a locked operation', async (t) => {
  const { pc, phone, android, register, alarm, offer, grant, get, advance, prefer } = await setup(t);
  await prefer('auto', android.id);
  await grant(phone.id);
  await register(phone.c, [{ ...offer, system: 'denied' }]);
  const denied = await alarm(phone.c);
  assert.equal(denied.reason, 'system_denied');
  assert.equal(denied.targetId, phone.id);
  await register(phone.c, [{ ...offer, foreground: true }], false);
  assert.equal((await get(denied.id)).reason, 'foreground_required');
  await register(phone.c, [{ ...offer, confirmation: true }]);
  const local = await get(denied.id);
  assert.equal(local.reason, 'local_confirmation');
  await assert.rejects(update(phone.c, 'claim', local), /operation_not_ready/);
  const running = await update(phone.c, 'claim', local, { confirmed: true });
  assert.equal(running.state, 'executing');
  const open = await update(phone.c, 'result', running, { outcome: 'opened' });
  assert.equal(open.state, 'uncertain');
  await assert.rejects(update(pc.c, 'select', open, { targetId: android.id }), /already_claimed/);
  const late = await alarm(pc.c, { targetId: phone.id, expiresAt: 95_000 });
  advance(61_000);
  await register(android.c);
  const offline = await get(late.id);
  assert.equal(offline.targetId, phone.id);
  assert.equal(offline.state, 'waiting');
  advance(34_000);
  await register(phone.c);
  assert.equal((await get(late.id)).state, 'expired');
  await assert.rejects(update(phone.c, 'claim', await get(late.id)), /operation_closed/);
  await register(phone.c, []);
  assert.equal((await alarm(pc.c, { targetId: phone.id })).reason, 'capability_missing');
  await assert.rejects(register(phone.c, [{ ...offer, version: 2 }]), /unsupported_version/);
});

test('a borrowed Worker uses the original source and a distinct grant, the operation becomes invalid when the assignment changes', async (t) => {
  const { pc, phone, android, grant, alarm, l, worker, control, get, prefer, cmd } = await setup(t);
  await prefer('auto', android.id, pc.id);
  const project = cmd('alice', 'project', { projectId: 'sleep', name: 'Study' });
  const bob = cmd(project.sessionId, 'bot', { projectId: 'sleep', name: 'Bob' });
  const job = await pc.c.work({
    kind: 'delegate',
    id: 'analysis',
    sessionId: project.sessionId,
    ownerId: bob.memberId,
    title: 'Study',
    brief: 'test',
  });
  const taskId = job.taskId!;
  await until(() => l.task(taskId).status === 'running');
  const w = worker(taskId);
  const input = { sessionId: w.sessionId, taskId, taskVersion: 1 };
  await grant(android.id, 'allow', bob.memberId);
  const denied = await alarm(phone.c, input);
  assert.equal(denied.state, 'permission');
  assert.equal(denied.sourceId, pc.id);
  assert.equal(denied.targetId, android.id);
  assert.equal(denied.sessionId, project.sessionId);
  await grant(android.id, 'allow', w.id);
  const ready = await get(denied.id);
  assert.equal(ready.state, 'ready');
  await grant(android.id, 'deny', bob.memberId);
  assert.equal((await get(denied.id)).state, 'cancelled');
  await grant(android.id, 'allow', bob.memberId);
  assert.equal((await get(denied.id)).state, 'cancelled');
  const next = await alarm(phone.c, input);
  assert.equal(next.state, 'ready');
  control(project.sessionId, taskId, 'pause');
  await assert.rejects(update(android.c, 'claim', next), /stale_operation/);
  assert.equal((await get(next.id)).reason, 'task_changed');
});

test('time out after claim, late reconciliation, source withdrawal and unpairing never recreate a remote alarm', async (t) => {
  const { pc, phone, ipad, admin, android, advance, get, grant, prefer, alarm, register } = await setup(t);
  await grant(phone.id);
  const first = await alarm(phone.c, { id: 'same' });
  const a = await update(phone.c, 'claim', first);
  const retry = await alarm(phone.c, { id: 'same' });
  assert.equal(retry.execute, undefined);
  assert.equal(retry.id, first.id);
  advance(60_000);
  await register(phone.c);
  const unknown = await get(first.id);
  assert.equal(unknown.reason, 'receipt_missing');
  await assert.rejects(update(phone.c, 'claim', unknown), /already_claimed/);
  await assert.rejects(update(ipad.c, 'result', a, { outcome: 'done', resourceId: 'wrong' }), /not_executor/);
  const real = await update(phone.c, 'result', a, { outcome: 'done', resourceId: 'one' });
  assert.equal(real.state, 'done');
  const message = { sessionId: 'alice', id: 'alarmMessage', text: 'remind' };
  await phone.c.post(message);
  const fromChat = await alarm(pc.c, { source: { messageId: message.id, version: 1 } });
  assert.equal(fromChat.targetId, phone.id);
  await phone.c.post({
    kind: 'withdraw',
    id: 'remove',
    sessionId: 'alice',
    messageId: message.id,
    version: 1,
  });
  assert.equal((await get(fromChat.id)).reason, 'source_changed');
  await prefer('fixed', phone.id);
  const claimed = await update(phone.c, 'claim', await alarm(pc.c));
  const pending = await alarm(pc.c);
  await request(admin, '/devices', { kind: 'revoke', deviceId: phone.id });
  assert.equal((await get(claimed.id)).state, 'uncertain');
  assert.equal((await get(pending.id)).state, 'cancelled');
  assert.equal((await alarm(pc.c)).state, 'choose');
  assert.equal((await alarm(android.c)).targetId, android.id);
  assert.equal((await get(real.id)).state, 'done');
});
