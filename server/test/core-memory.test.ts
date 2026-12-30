import assert from 'node:assert/strict';
import { test } from 'node:test';
import { team } from './team.ts';
import { until, fixture } from './util.ts';
import { Store, type State } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';

const alice = { botId: 'alice' };
const visible = { visibility: 'scope', core: true };

test('only explicit core notes load, once per confirmed target, and removal clears previous notes', async (t) => {
  const { app, cmd, state, replies, chat, store } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  app.notes.save({ ...alice, text: 'not for engines' });
  app.notes.save({ ...alice, text: 'on demand', visibility: 'scope' });
  const saved = app.notes.save({ ...alice, ...visible, text: 'use metric units' });
  const send = async (text: string) => {
    const count = replies('alice').length;
    await chat('alice', text);
    await until(() => replies('alice').length > count && !state('alice')?.active);
    return replies('alice').at(-1)!.text;
  };
  const first = await send('hello');
  assert.match(first, /use metric units/);
  assert.doesNotMatch(first, /on demand|not for engines/);
  assert.equal(await send('again'), 'again');
  await app.command({ id: 'release', kind: 'release', sessionId: 'alice' });
  assert.equal(await send('after release'), 'after release');
  const edit = { ...alice, memoryId: saved.memoryId };
  app.notes.save({ ...edit, ...visible, text: 'use SI units', version: 1 });
  const changed = await send('changed');
  assert.match(changed, /use SI units/);
  assert.doesNotMatch(changed, /metric units/);
  app.notes.save({ ...edit, text: 'legacy client text', version: 2 });
  const cleared = await send('updated');
  assert.match(cleared, /\[\]/);
  assert.doesNotMatch(cleared, /legacy client text|SI units/);
  assert.equal(await send('more'), 'more');
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM core_receipts').all()), /metric|units/);
  assert.doesNotMatch(JSON.stringify(store.after(0, 200).filter((e) => e.source === 'user')), /metric|units/);
  assert.equal(app.notes.list({ ...alice, details: '1' }).dream?.mode, 'auto');
});

test('scheduled and Worker turns do not auto-load. A revoked project cannot be reached through a global identity', (t) => {
  const { app, cmd, l, root } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const project = { projectId: 'p' };
  const room = cmd('admin', 'project', { ...project, name: 'Project' });
  const worker = cmd(room.sessionId, 'worker', { name: 'Project worker' });
  const grant = cmd('alice', 'access', { ...project, mode: 'join' });
  const joined = l.member(grant.memberId!).sessionId;
  app.notes.save({ ...project, text: 'project signal', visibility: 'grant', core: true });
  app.notes.save({ ...alice, ...visible, text: 'personal signal' });
  const prep = (sid: string, turnId: string, direct = true) => {
    const m = l.actor(sid)!;
    const s: State = {
      id: sid,
      role: m.role,
      paused: false,
      archived: false,
      queue: [],
      binding: { nativeId: 'thread', accountKey: 'me', model: 'test' },
      flight: { turnId, bindingKey: 'fixture' },
    };
    return app.continuity.prepare(m, s, root, false, direct);
  };
  assert.equal(prep('alice', 'notice_reminder'), '');
  assert.equal(prep('alice', 'dispatch', false), '');
  assert.equal(prep(worker.sessionId, 'worker'), '');
  assert.match(prep('alice', 'global'), /personal signal/);
  assert.doesNotMatch(prep('alice', 'global'), /project signal/);
  assert.match(prep(joined, 'joined'), /project signal/);
  assert.doesNotMatch(prep(joined, 'joined'), /personal signal/);
  cmd('alice', 'access', { ...project, mode: 'none' });
  assert.equal(prep(joined, 'blocked'), '');
});

test('idle resident Workers receive only their own core in a direct conversation', async (t) => {
  const { app, cmd, chat, state, replies } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const a = cmd('alice', 'worker', { name: 'A' });
  const b = cmd('alice', 'worker', { name: 'B' });
  app.notes.save({ ...alice, ...visible, text: 'owner-only' });
  app.notes.save({ botId: a.memberId, ...visible, text: 'desk-a' });
  app.notes.save({ botId: b.memberId, ...visible, text: 'desk-b' });
  for (const {sessionId} of [a, b]) {
    await chat(sessionId, 'hello');
    await until(() => !!replies(sessionId).length && !state(sessionId)?.active);
    const response = replies(sessionId).at(-1)!.text;
    assert.match(response, sessionId === a.sessionId ? /desk-a/ : /desk-b/);
    assert.doesNotMatch(response, sessionId === a.sessionId ? /desk-b|owner-only/ : /desk-a|owner-only/);
  }
});

test('core revision waits for an input receipt, survives restart, and reloads after rotation', async (t) => {
  const { app, l, cmd, root, store } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  const m = l.bot('alice');
  app.notes.save({ ...alice, ...visible, text: 'preferred wording' });
  const prepare = (a: Runtime, nativeId: string, turnId: string) => {
    const s: State = {
      id: 'alice',
      role: 'bot',
      paused: false,
      archived: false,
      queue: [],
      binding: { nativeId, accountKey: 'user', model: 'model' },
      flight: { turnId, bindingKey: 'fixture' },
    };
    return { s, context: a.continuity.prepare(m, s, root) };
  };
  const single = prepare(app, 'one', 'first');
  assert.match(single.context, /preferred wording/);
  app.continuity.refused(single.s);
  const retry = prepare(app, 'one', 'retry');
  assert.match(retry.context, /preferred wording/);
  app.continuity.received(retry.s);
  assert.equal(prepare(app, 'one', 'next').context, '');
  const rotated = prepare(app, 'two', 'rotated');
  assert.match(rotated.context, /preferred wording/);
  app.continuity.received(rotated.s);
  const file = root + '/resume.sqlite';
  store.db.prepare('VACUUM INTO ?').run(file);
  const resumed = new Runtime(new Store(file, 'testing'), { launch: fixture });
  t.after(async () => {
    await resumed.shutdown();
    resumed.store.close();
  });
  assert.doesNotMatch(prepare(resumed, 'one', 'restored').context, /preferred wording/);
});

test('legacy search-only notes stay searchable and core bounds are enforced atomically', async (t) => {
  const store = new Store(':memory:', 'legacy');
  store.db.exec(`CREATE TABLE notes(
      scope TEXT NOT NULL,id TEXT NOT NULL,text TEXT NOT NULL,updatedAt INTEGER NOT NULL,
      version INTEGER NOT NULL,visibility TEXT NOT NULL,origin TEXT,PRIMARY KEY(scope,id)) STRICT;
    INSERT INTO notes VALUES('bot:alice','old','search',11,4,'scope',NULL);`);
  const app = new Runtime(store, { launch: fixture });
  t.after(async () => {
    await app.shutdown();
    store.close();
  });
  app.work.register('alice');
  const old = app.notes.list({ ...alice, details: '1' });
  assert.equal(old.items[0]?.core, false);
  assert.equal(old.items[0]?.visibility, 'scope');
  assert.throws(() => app.notes.save({ ...alice, text: 'private', core: true }), /invalid_scope/);
  assert.throws(
    () => app.notes.save({ ...alice, ...visible, text: 'password: denied' }),
    /invalid_core_note/,
  );
  assert.throws(() => app.notes.save({ ...alice, ...visible, text: 'x'.repeat(201) }), /invalid_core_note/);
  for (let i = 0; i < old.coreBudget!.count; i++)
    app.notes.save({ ...alice, ...visible, text: 'short ' + i });
  assert.throws(() => app.notes.save({ ...alice, ...visible, text: 'overflow' }), /core_note_limit/);
  assert.equal(app.notes.list(alice).items.filter((n) => n.core).length, old.coreBudget!.count);
});

test('core loading is opt-in after adoption, and rechecks the source even with Dreaming off', async (t) => {
  const { app, cmd } = team(t);
  const project = { projectId: 'p' };
  const room = cmd('admin', 'project', { ...project, name: 'Project' });
  const sid = room.sessionId;
  const decision = { sessionId: sid, kind: 'decision', confirmed: true };
  const first = app.work.board.command({ ...decision, id: 'planA', text: 'Use A' }).post!;
  app.notes.save({ ...project, id: 'manual', action: 'schedule', mode: 'off', revision: 1 });
  app.notes.save({ ...project, id: 'review', action: 'dream' });
  await until(() => !app.notes.dreams.busy);
  const view = () => app.notes.list({ ...project, details: '1' });
  const candidate = view().dream!.pending[0]!;
  app.notes.save({
    ...project,
    action: 'accept',
    candidateId: candidate.id,
    text: candidate.text,
    id: 'accept',
  });
  const note = view().items[0]!;
  assert.equal(note.core, false);
  const owner = app.work.ledger.bot(room.memberId!);
  const pending = { turnId: 'old', bindingKey: 'test', core: undefined as string | undefined };
  assert.equal(app.notes.core(owner, 'thread', pending), '');
  app.notes.save({ ...project, ...visible, memoryId: note.id, version: 1, text: 'Use A' });
  assert.match(app.notes.core(owner, 'thread', pending), /Use A/);
  app.notes.receivedCore('thread', pending.core!);
  app.work.board.command({ ...decision, id: 'planB', text: 'Use B', replaces: first });
  const reset = app.notes.core(owner, 'thread', { turnId: 'new', bindingKey: 'test' });
  assert.match(reset, /\[\]/);
  assert.doesNotMatch(reset, /Use [AB]/);
  assert.equal(view().items[0]!.source?.valid, false);
});
