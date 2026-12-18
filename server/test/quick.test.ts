import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { workspace, search, timeline } from '../src/workspace.ts';
import { delay } from '../src/common.ts';
import { connected, request } from './connected.ts';
import { team } from './team.ts';
import { fixture, until } from './util.ts';

const day = 86_400_000;
const chat = (sessionId: string) => ({
  kind: 'chat',
  name: '独立对话',
  id: 'create_' + sessionId,
  sessionId,
});
function target(app: Runtime, sessionId: string) {
  return { sessionId, version: app.quick.info(sessionId, 'server').quickVersion };
}
function submit(app: Runtime) {
  let n = 0;
  return (kind: string, sessions: string[], extra = {}) =>
    app.quick.command('server', {
      commandId: 'change_' + ++n,
      kind,
      targets: sessions.map((s) => target(app, s)),
      ...extra,
    });
}

test('paired clients share one topic and version, drafts are device-scoped, archive defers and is cancellable', async (t) => {
  const { app, server, admin, pair, l, chat: post, replies, state } = await connected(t);
  t.after(() => server.close());
  const win = await pair('windows'),
    phone = await pair('ios');
  const sid = 'quick',
    sid2 = 'other';
  await request(win.c, '/work', chat(sid));
  await request(win.c, '/work', chat(sid2));
  type Read = {
    quickArchiveDays: number;
    members: {
      sessionId: string;
      recent?: { text: string };
      name: string;
      draftBlocked: boolean;
      deviceDraft: boolean;
      hidden: boolean;
      archivePending: boolean;
      archived: boolean;
      quickVersion: number;
    }[];
  };
  const read = async (c = phone.c) => request<Read>(c, '/workspace');
  const info = async (c = phone.c) => (await read(c)).members.find((m) => m.sessionId === sid)!;
  assert.equal((await read()).quickArchiveDays, 7);
  assert.equal((await info()).recent, undefined);
  assert.equal(state(sid), undefined);
  await post(sid, '睡眠分期', 'first');
  await until(() => replies(sid).length && !state(sid)?.active);
  assert.equal((await info()).name, '睡眠分期');
  assert.ok((await info()).recent?.text);
  const old = target(app, sid);
  const rename = { kind: 'rename', name: '研究记录', commandId: 'title', targets: [old] };
  await assert.rejects(request(admin, '/quick', rename, true), /unauthorized/);
  assert.deepEqual(await request(win.c, '/quick', rename), { ok: true });
  assert.deepEqual(await request(win.c, '/quick', rename), { ok: true });
  assert.equal((await info()).name, '研究记录');
  await assert.rejects(request(phone.c, '/quick', rename), /command_id_conflict/);
  await assert.rejects(
    request(phone.c, '/quick', {
      kind: 'delete',
      confirmed: true,
      commandId: 'conflict',
      targets: [target(app, sid2), old],
    }),
    /stale_quick/,
  );
  assert.ok(l.actor(sid2));
  const draft = (commandId: string, present: boolean) => ({
    kind: 'draft',
    commandId,
    present,
    sessionId: sid,
  });
  await request(win.c, '/quick', draft('win', true));
  assert.ok((await info()).draftBlocked);
  assert.ok(!(await info()).deviceDraft);
  assert.ok((await info(win.c)).deviceDraft);
  await request(phone.c, '/quick', draft('phone', true));
  await request(win.c, '/quick', draft('win2', false));
  const change = submit(app);
  await change('archive', [sid]);
  assert.ok((await info()).archivePending);
  assert.ok(!(await info()).archived);
  await assert.rejects(change('delete', [sid], { confirmed: true }), /quick_busy/);
  await change('restore', [sid]);
  assert.ok(!(await info()).archivePending);
  await request(admin, '/devices', { kind: 'revoke', deviceId: phone.id });
  assert.ok(!(await info(win.c)).draftBlocked);
  await assert.rejects(request(phone.c, '/quick', draft('bad', true)), /unauthorized/);
  await change('hide', [sid, sid2]);
  assert.ok((await info(win.c)).hidden);
  await change('show', [sid, sid2]);
  assert.ok(!(await info(win.c)).hidden);
  await change('archive', [sid, sid2]);
  assert.ok((await info(win.c)).archived);
  assert.equal(state(sid)?.loaded, false);
  assert.equal((await request<{ items: unknown[] }>(win.c, '/search', { text: '睡眠' })).items.length, 2);
  assert.ok((await request<{ messages: unknown[] }>(win.c, '/timeline?sessionId=quick')).messages.length > 0);
  assert.equal(state(sid)?.loaded, false);
  assert.equal(state(sid)?.archived, true);
  await assert.rejects(post(sid, '', 'invalid'), /invalid_text/);
  await assert.rejects(
    app.command({
      id: 'bad_ref',
      kind: 'message',
      sessionId: sid,
      references: [{ messageId: 'missing', version: 1 }],
      text: 'wrong',
    }),
    /stale_reference/,
  );
  assert.equal(state(sid)?.archived, true);
  await request(win.c, '/messages', { id: 'continue', sessionId: sid, text: 'new question' });
  assert.ok(!(await info(win.c)).archived);
  assert.equal((await info(win.c)).name, '研究记录');
  await until(() => replies(sid).length === 2 && !state(sid)?.active);
  await change('delete', [sid, sid2], { confirmed: true });
  assert.deepEqual((await read(win.c)).members, []);
});

test('auto-archive uses the last conversation, skips pinned subjects and work, and sending resumes the same thread', async (t) => {
  let now = Date.now();
  let blocked = true;
  const { app, state, chat: post, l, replies } = team(t, { clock: () => now, pressure: () => blocked });
  const change = submit(app);
  const sid = 'idle',
    sid2 = 'pending';
  app.work.command(chat(sid));
  app.work.command(chat(sid2));
  await post(sid, 'topic');
  await post(sid2, 'pending');
  await change('archive', [sid2]);
  now += 8 * day;
  await app.sweep();
  assert.equal(state(sid)?.archived, false);
  assert.equal(state(sid2)?.archived, false);
  blocked = false;
  await app.sweep();
  await until(
    () => replies(sid).length && replies(sid2).length && !state(sid)?.active && !state(sid2)?.active,
  );
  const native = l.state(sid)!.binding!.nativeId;
  await app.sweep();
  assert.equal(state(sid2)?.archived, true);
  assert.equal(state(sid)?.archived, false);
  await change('pin', [sid]);
  now += 8 * day;
  await app.sweep();
  assert.equal(state(sid)?.archived, false);
  await change('unpin', [sid]);
  await assert.rejects(
    app.quick.command('server', { commandId: 'no', kind: 'settings', days: 0.5 }),
    /invalid_quick/,
  );
  await app.quick.command('server', { commandId: 'off', kind: 'settings', days: 0 });
  await app.sweep();
  assert.equal(state(sid)?.archived, false);
  await app.quick.command('server', { commandId: 'on', kind: 'settings', days: 2 });
  await app.quick.command('server', { kind: 'draft', present: true, sessionId: sid, commandId: 'draft' });
  await app.sweep();
  assert.equal(state(sid)?.archived, false);
  await app.quick.command('server', { kind: 'draft', present: false, sessionId: sid, commandId: 'clear' });
  await app.sweep();
  assert.equal(state(sid)?.archived, true);
  await change('restore', [sid]);
  await app.sweep();
  assert.equal(state(sid)?.archived, false);
  now += 2 * day;
  await app.sweep();
  assert.equal(state(sid)?.archived, true);
  await app.command({ kind: 'send', id: 'again', sessionId: sid, text: 'resume' });
  await until(() => replies(sid).length === 2 && !state(sid)?.active);
  assert.equal(l.state(sid)?.binding?.nativeId, native);
  assert.equal(state(sid)?.archived, false);
});

test('a retired quick ID cannot be recycled or expose raw replay, while sent files keep their cache lifecycle', async (t) => {
  const { app, pair, server, admin, state, store, replies } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  const sid = 'erase';
  await request(c, '/work', chat(sid));
  const id = '4'.repeat(32);
  const bytes = Buffer.from('file remains');
  await request(c, '/attachments', {
    kind: 'begin',
    id,
    sessionId: sid,
    name: 'file.txt',
    bytes: bytes.length,
    hash: createHash('sha256').update(bytes).digest('hex'),
  });
  const change = submit(app);
  await assert.rejects(change('delete', [sid], { confirmed: true }), /quick_busy/);
  await request(c, '/attachments', { kind: 'append', id, offset: 0, content: bytes.toString('base64') });
  await request(c, '/messages', { id: 'text', text: 'to_be_erased', sessionId: sid, attachments: [id] });
  await until(() => replies(sid).length && !state(sid)?.active);
  assert.ok(search(app, { text: 'to_be_erased' }).items.length > 0);
  const cursor = store.latest();
  const command = { kind: 'delete', commandId: 'yes', targets: [target(app, sid)], confirmed: true };
  await assert.rejects(request(admin, '/quick', { ...command, confirmed: false }), /confirmation_required/);
  await Promise.all([request(admin, '/quick', command), request(admin, '/quick', command)]);
  await request(admin, '/quick', command);
  const stream = await c.stream(1, sid);
  try {
    await until(() => stream.rows.at(-1)?.event.type === 'session.deleted');
    assert.equal(stream.rows.filter((e) => e.event.type === 'session.deleted').length, 1);
    assert.ok(stream.rows.every((e, i) => e.seq === i + 2));
    assert.doesNotMatch(JSON.stringify(stream.rows), /to_be_erased/);
  } finally {
    await stream.close();
  }
  assert.equal(state(sid), undefined);
  assert.equal(search(app, { text: 'to_be_erased' }).items.length, 0);
  assert.deepEqual(timeline(app, sid, 0, 20).messages, []);
  assert.ok(!app.work.ledger.actor(sid));
  const events = store.after(0);
  assert.ok(events.every((e, i) => e.seq === i + 1));
  assert.doesNotMatch(JSON.stringify(events), /to_be_erased/);
  assert.equal(store.after(cursor).at(-1)?.event.type, 'session.deleted');
  assert.ok(store.after(cursor).at(-1)?.sessionId === sid);
  assert.equal(app.uploads.list('server').items[0]?.id, id);
  await assert.rejects(
    request(c, '/messages', { sessionId: sid, text: 'offline delivery', id: 'lost' }),
    /quick_not_found/,
  );
  await assert.rejects(request(c, '/work', { ...chat(sid), id: 'recreate' }), /quick_not_found/);
  assert.equal(state(sid), undefined);
});

test('normal members cannot address a private subject and Worker logs do not create contacts', async (t) => {
  const { app, cmd, chat: post, task, worker, replies } = team(t);
  const sid = 'private';
  app.work.command(chat(sid));
  app.work.register('alice');
  assert.throws(() => task('alice', 'private task', 'try', { ownerId: sid }), /bot_required/);
  assert.throws(() => cmd(sid, 'worker', { name: 'ghost' }), /bot_required/);
  assert.throws(
    () =>
      app.work.board.command({
        kind: 'remind',
        sessionId: sid,
        id: 'alarm',
        text: 'wake',
        at: Date.now() + 9000,
      }),
    /bot_required/,
  );
  const w = worker(task('alice', 'real task', 'hold'));
  await post(sid, 'first');
  await until(() => replies(sid).length && app.snapshot().sessions.some((s) => s.role === 'worker'));
  await assert.rejects(
    app.report({ sessionId: sid, senderId: w.sessionId, id: 'push', taskId: 'task', text: 'incoming' }),
    /invalid_report_target/,
  );
  const members = workspace(app).members;
  assert.equal(members.find((m) => m.sessionId === w.sessionId)?.recent, undefined);
  assert.equal(members.find((m) => m.id === 'alice')?.recent, undefined);
  assert.ok(members.find((m) => m.id === sid)?.recent);
});

test('auto-generated titles follow edits and withdrawal without preserving obsolete excerpts', async (t) => {
  const { app, chat: post, l } = team(t, { pressure: () => true });
  app.work.command(chat('q'));
  await post('q', 'remove me', 'm');
  const c = { sessionId: 'q', messageId: 'm' };
  await app.command({ ...c, kind: 'edit', id: 'edit', version: 1, text: 'updated' });
  assert.equal(l.actor('q')?.name, 'updated');
  await app.command({ ...c, kind: 'withdraw', id: 'remove', version: 2 });
  assert.equal(l.actor('q')?.name, '独立对话');
  assert.equal(workspace(app).members[0]?.recent, undefined);
});

test('new input wins when archiving or deleting while the native host exits', async (t) => {
  let now = Date.now();
  const {
    app,
    chat: post,
    replies,
    state,
  } = team(t, { clock: () => now, launch: { ...fixture, env: { SLOW_EXIT: '1' } } });
  const sid = 'race';
  app.work.command(chat(sid));
  await post(sid, 'one');
  await until(() => replies(sid).length && !state(sid)?.active);
  now += 8 * day;
  const sweep = app.sweep();
  await delay(40);
  await post(sid, 'two');
  await sweep;
  await until(() => replies(sid).length === 2 && !state(sid)?.active);
  const rejected = assert.rejects(submit(app)('delete', [sid], { confirmed: true }), /stale_quick/);
  await delay(40);
  await post(sid, 'three');
  await rejected;
  await until(() => replies(sid).length === 3 && !state(sid)?.active);
  assert.equal(state(sid)?.archived, false);
});

test('independent thread, archive settings, tombstones and draft flags survive a Server restart', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-quick-'));
  const db = join(root, 'local.db');
  const open = () =>
    new Runtime(new Store(db, 'test'), { launch: { ...fixture, cwd: root }, autoRegister: true });
  let app = open();
  const close = async () => {
    await app.shutdown();
    app.store.close();
  };
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  const sid = 'topic';
  app.work.command(chat(sid));
  app.work.command(chat('draft'));
  await app.command({ id: 'post', sessionId: sid, text: 'first', kind: 'message' });
  await until(() => timeline(app, sid, 0, 20).messages.length === 2 && !app.work.ledger.state(sid)?.active);
  const native = app.work.ledger.state(sid)!.binding!.nativeId;
  await submit(app)('archive', [sid]);
  await app.quick.command('server', { commandId: 'policy', kind: 'settings', days: 21 });
  await app.quick.command('server', {
    commandId: 'unsent',
    kind: 'draft',
    sessionId: 'draft',
    present: true,
  });
  await close();
  app = open();
  assert.equal(workspace(app).quickArchiveDays, 21);
  assert.equal(app.quick.draftBlocked('draft'), true);
  assert.ok(app.work.ledger.state(sid)?.archived);
  await app.command({ id: 'resume', sessionId: sid, kind: 'message', text: 'second' });
  await until(() => timeline(app, sid, 0, 20).messages.length === 4 && !app.work.ledger.state(sid)?.active);
  assert.equal(app.work.ledger.state(sid)?.binding?.nativeId, native);
  await app.quick.command('server', {
    commandId: 'remove',
    kind: 'delete',
    targets: [target(app, sid)],
    confirmed: true,
  });
  await close();
  app = open();
  assert.ok(!app.work.ledger.actor(sid));
  assert.equal(search(app, { text: 'first' }).items.length, 0);
  await assert.rejects(
    app.command({ kind: 'message', id: 'late', sessionId: sid, text: 'late' }),
    /quick_not_found/,
  );
});

test('an asynchronous native question prevents archival until the user replies and its inbox entry disappears on delete', async (t) => {
  const { app, chat: post, state, store } = team(t);
  const sessionId = 'question';
  app.work.command(chat(sessionId));
  await post(sessionId, 'async-end');
  await until(() => state(sessionId)?.followups.length);
  const requestId = state(sessionId)!.followups[0]!.requestId;
  const change = submit(app);
  assert.ok(app.inbox.page('server').items.some((n) => n.requestId === requestId));
  await change('archive', [sessionId]);
  await app.sweep();
  assert.ok(!state(sessionId)?.archived);
  await assert.rejects(change('delete', [sessionId], { confirmed: true }), /quick_busy/);
  await app.command({
    id: 'answer',
    kind: 'answer',
    sessionId,
    requestId,
    answer: { answers: { 0: ['blue'] } },
  });
  await until(() =>
    store.after(0).some(({ event: e }) => e.type === 'turn.completed' && e.turnId === 'answer'),
  );
  await app.sweep();
  assert.equal(state(sessionId)?.archived, true);
  await change('delete', [sessionId], { confirmed: true });
  assert.ok(!app.inbox.page('server').items.some((n) => n.requestId === requestId));
  assert.equal(app.decisions.records.get(requestId), undefined);
});
