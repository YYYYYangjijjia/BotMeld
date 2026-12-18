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
    assert.equal(app.inbox.page(a.id).items.filter((i) => i.kind === 'result' && !i.closed).length, 1);
  } finally {
    await server.close();
  }
});
test('quota exhaustion is visible without a successful model turn, even after client reconnect', async (t) => {
  const { server, pair, app, state } = await connected(t);
  try {
    const { c, id } = await pair('windows');
    await c.post({ sessionId: 'alice', id: 'exhausted', text: 'quota' });
    await until(() => state('alice')?.review);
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
