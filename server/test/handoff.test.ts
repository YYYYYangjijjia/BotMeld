import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Store, type State } from '../src/store.ts';
import { Handoffs, type Target } from '../src/handoff.ts';

function fixture(t: TestContext) {
  const store = new Store(':memory:', 'scope');
  t.after(() => store.close());
  const alice: State = { id: 'alice', role: 'bot', archived: false, paused: false, queue: [] };
  store.record(alice, { type: 'session.created' });
  store.record({ ...alice, id: 'bob' }, { type: 'session.created' });
  const handoff = new Handoffs(store);
  const target: Target = { sessionId: 'alice', engine: 'claude', accountKey: 'profile', nativeId: 'old' };
  return { handoff, target, store, alice };
}
const allow = () => true;
test('restore old thread at 105, carry only effective facts through 128, do not advance on a lost ACK', (t) => {
  const { handoff: h, target, store, alice } = fixture(t);
  const pad = (to: number) => {
    while (store.latest() < to)
      store.record(alice, { type: 'input.accepted', text: 'private' }, 'user', false);
  };
  pad(104);
  h.publish('alice', { key: 'rule', kind: 'decision', summary: 'old instruction' });
  const initial = h.prepare(target, allow);
  assert.equal(initial.status, 'ready');
  h.settle(target, initial.id, 'received');
  assert.equal(h.cursor(target), 105);
  h.publish('alice', { key: 'rule', kind: 'withdrawn' });
  h.publish('alice', { key: 'new', kind: 'decision', replaces: 'rule', summary: 'superseded' });
  h.publish('bob', { key: 'private', kind: 'goal', summary: 'confidential' });
  h.publish('alice', { key: 'new', kind: 'decision', replaces: 'rule', summary: 'do this' });
  h.publish('alice', { key: 'file', kind: 'artifact', fileId: 'report', version: 'v1' });
  h.publish('alice', { key: 'result', kind: 'result', summary: 'done' });
  pad(127);
  h.publish('alice', { key: 'file', kind: 'artifact', fileId: 'report', version: 'v2' });
  const delivery = h.prepare(target, allow);
  assert.equal(delivery.status, 'ready');
  assert.equal(delivery.after, 105);
  assert.equal(delivery.through, 128);
  assert.deepEqual(
    delivery.changes.map((e) => e.kind),
    ['withdrawn', 'decision', 'result', 'artifact'],
  );
  assert.doesNotMatch(JSON.stringify(delivery), /private|old instruction|superseded|confidential|v1/);
  assert.equal(h.cursor(target), 105);
  h.publish('alice', { key: 'more', kind: 'task', summary: 'arrived during handoff' });
  const reconnected = new Handoffs(store);
  assert.deepEqual(reconnected.prepare(target, allow), { status: 'check', id: delivery.id });
  assert.equal(reconnected.settle(target, delivery.id, 'received'), 128);
  const next = h.prepare(target, allow);
  assert.equal(next.status, 'ready');
  assert.deepEqual(
    next.changes.map((f) => f.key),
    ['more'],
  );
  assert.equal(h.settle(target, delivery.id, 'received'), 128);
  assert.deepEqual(h.prepare(target, allow), { status: 'check', id: next.id });
  h.settle(target, next.id, 'received');
  assert.equal(h.cursor(target), 129);
  assert.equal(h.prepare(target, allow).status, 'current');
});
test('a verified negative rechecks grants; other accounts, engines and replacement threads have independent cursors', (t) => {
  const { handoff: h, target } = fixture(t);
  h.publish('alice', { key: 'doc', kind: 'artifact', fileId: 'file', version: 'v1' });
  const sent = h.prepare(target, allow);
  assert.equal(sent.status, 'ready');
  h.settle(target, sent.id, 'not_received');
  const retry = h.prepare(target, allow);
  assert.deepEqual(retry, sent);
  h.settle(target, sent.id, 'not_received');
  const filtered = h.prepare(target, () => false);
  assert.equal(filtered.status, 'ready');
  assert.deepEqual(filtered.changes, []);
  assert.notEqual(filtered.id, sent.id);
  assert.throws(() => h.settle(target, sent.id, 'received'), { code: 'wrong_batch' });
  h.settle(target, filtered.id, 'received');
  for (const change of [{ engine: 'codex' }, { nativeId: 'replacement' }, { accountKey: 'other' }]) {
    const different = { ...target, ...change };
    assert.equal(h.cursor(different), 0);
    assert.throws(() => h.settle(different, filtered.id, 'received'), { code: 'wrong_batch' });
    assert.equal(h.prepare(different, allow).status, 'ready');
  }
});
test('withdrawals and permission checks apply before the batch size cutoff', (t) => {
  const { handoff: h, target } = fixture(t);
  for (let i = 0; i < 30; i++) h.publish('alice', { key: 'f' + i, kind: 'task', summary: 'item' + i });
  h.publish('alice', { key: 'f0', kind: 'withdrawn' });
  const first = h.prepare(target, allow);
  assert.equal(first.status, 'ready');
  assert.equal(first.changes.length, 24);
  assert.ok(!first.changes.some((f) => f.key === 'f0'));
  h.settle(target, first.id, 'received');
  const rest = h.prepare(target, allow);
  assert.equal(rest.status, 'ready');
  assert.equal(rest.changes.length, 6);
  assert.equal(rest.changes.at(-1)?.kind, 'withdrawn');
});
