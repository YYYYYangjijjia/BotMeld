import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { Ledger } from '../src/work/ledger.ts';
import { Incidents } from '../src/work/incidents.ts';
import { Notices } from '../src/work/notices.ts';
import { Subscriptions } from '../src/work/subscriptions.ts';
import { Tags } from '../src/work/tags.ts';
import type { Rule } from '../src/work/coordination.ts';
import type { Member } from '../src/work/model.ts';

function setup(t: TestContext) {
  let now = 10;
  const clock = () => now;
  const store = new Store(':memory:', 'team', clock);
  t.after(() => store.close());
  const ledger = new Ledger(store, () => undefined);
  const notices = new Notices(ledger);
  const board = new Incidents(ledger, clock, notices);
  store.transaction(() => {
    store.db
      .prepare('INSERT INTO projects VALUES(?,?)')
      .run('paper', JSON.stringify({ id: 'paper', coordinatorId: 'alice' }));
    for (const id of ['alice', 'bob', 'carol', 'dave', 'worker', 'other']) {
      ledger.putMember({
        id,
        sessionId: 's-' + id,
        name: id,
        role: id === 'worker' ? 'worker' : 'bot',
        scope: { kind: 'project', id: id === 'other' ? 'external' : 'paper' },
        tool: 'auto',
        archived: false,
        pinned: false,
      });
    }
  });
  const change = (id: string, fields: Partial<Member>) =>
    store.transaction(() => ledger.putMember({ ...ledger.member(id), ...fields }));
  const send = (id: string, action: string, version: number, args = {}, human = false) =>
    board.command('paper', ledger.member(id), { eventId: 'disk', version, action, ...args }, human);
  const open = (...rules: Rule[]) => board.open('paper', 'disk', 'Disk full', 'worker', rules, 'experiment');
  return {
    board,
    send,
    open,
    store,
    change,
    notices,
    ledger,
    clock,
    later: () => (now += 600_000),
    restart: () => new Incidents(ledger, clock, notices),
  };
}

const sub = (memberId: string, opts: Partial<Rule> = {}): Rule => ({
  id: memberId + '-sub',
  memberId,
  projectId: 'paper',
  mode: 'always',
  types: ['exception'],
  owner: 'agent',
  role: 'lead',
  wake: true,
  ...opts,
});

test('project subscriptions elect one lead, prefer narrower rules and keep silent subscribers passive', (t) => {
  const { open, board, restart } = setup(t);
  const event = open(
    sub('alice', { priority: 'high', wake: false }),
    sub('bob'),
    sub('other', { priority: 'high' }),
    sub('dave', { role: 'assist' }),
    sub('dave', { id: 'more', role: 'assist' }),
    sub('carol', { tags: ['storage'] }),
  );
  assert.equal(event.leadId, 'carol');
  assert.equal(event.state, 'open');
  assert.deepEqual(event.helpers, ['dave']);
  assert.equal(board.fallback('paper', 'disk'), 'bob');
  assert.equal(open(sub('alice', { priority: 'high' })).leadId, 'carol');
  assert.equal(restart().get('paper', 'disk')?.taskId, 'experiment');
  assert.equal(restart().fallback('paper', 'disk'), 'bob');
  assert.equal(board.get('external', 'disk'), undefined);
  assert.ok(!JSON.stringify(board.list('paper')).includes('bob'));
  assert.equal(
    board.open('paper', 'new', 'More', 'worker', [
      sub('bob', { priority: 'high' }),
      sub('carol', { tags: ['storage'] }),
    ]).leadId,
    'bob',
  );
});

test('simultaneous claims expose the winner, helpers can join in parallel, progress cannot undo a handoff', (t) => {
  const { open, send, board, store } = setup(t);
  const { version } = open();
  const first = send('bob', 'claim', version);
  assert.equal(first.state, 'handling');
  assert.equal(send('alice', 'claim', version).leadId, 'bob');
  assert.equal(send('alice', 'claim', first.version).leadId, 'bob');
  assert.equal(send('carol', 'transfer', first.version, { targetId: 'alice' }).version, first.version);
  send('carol', 'assist', first.version);
  const joined = send('dave', 'assist', first.version);
  assert.deepEqual(joined.helpers, ['carol', 'dave']);
  assert.equal(send('dave', 'assist', first.version).version, joined.version);
  const reassigned = send('bob', 'transfer', joined.version, { targetId: 'carol' });
  assert.equal(reassigned.leadId, 'carol');
  assert.deepEqual(reassigned.helpers, ['dave']);
  assert.equal(send('bob', 'release', joined.version).leadId, 'carol');
  const user = send('alice', 'transfer', reassigned.version, { targetId: 'dave' }, true);
  assert.equal(user.leadId, 'dave');
  assert.equal(user.history.at(-1)?.memberId, 'user');
  assert.throws(
    () =>
      store.transaction(() => {
        send('dave', 'release', user.version);
        throw new Error('cancelled');
      }),
    /cancelled/,
  );
  assert.equal(board.get('paper', 'disk')?.leadId, 'dave');
});

test('an idle owner is never replaced by a timeout, exit triggers one fallback without cycling', (t) => {
  const { open, send, change, board, later } = setup(t);
  open(
    sub('bob'),
    sub('carol', { role: 'backup' }),
    sub('dave', { role: 'backup', priority: 'high', expiresAt: 20 }),
  );
  assert.equal(board.fallback('paper', 'disk'), 'dave');
  later();
  assert.deepEqual(board.reconcile(), []);
  change('bob', { departure: 'pending' });
  const [next] = board.reconcile('paper');
  assert.equal(next!.leadId, 'carol');
  assert.equal(next!.history.at(-1)?.action, 'fallback');
  assert.deepEqual(board.reconcile(), []);
  change('bob', { departure: undefined });
  const coordinator = send('carol', 'release', next!.version);
  assert.equal(coordinator.leadId, 'alice');
  assert.equal(board.fallback('paper', 'disk'), undefined);
  assert.equal(send('alice', 'release', coordinator.version).leadId, undefined);
});

test('collaboration does not invalidate a pending claim or the recovery update', (t) => {
  const { open, send } = setup(t);
  const initial = open(sub('bob'));
  send('carol', 'assist', initial.version);
  const claimed = send('bob', 'claim', initial.version);
  assert.equal(claimed.state, 'handling');
  send('carol', 'update', claimed.version, { note: 'disk looks healthy' });
  const recovered = send('bob', 'restore', claimed.version, { note: 'resources restored' });
  assert.equal(recovered.state, 'restored');
  assert.equal(send('bob', 'release', claimed.version).leadId, 'bob');
  assert.equal(send('carol', 'release', recovered.version, {}, true).leadId, 'bob');
});

test('revoked standby rules are skipped and archiving the lead falls back to the coordinator', (t) => {
  const { open, board, change } = setup(t);
  open(sub('bob'), sub('carol', { role: 'backup' }));
  board.availableRule = (_, ruleId) => ruleId !== 'carol-sub';
  assert.equal(board.fallback('paper', 'disk'), 'alice');
  change('bob', { archived: true });
  assert.equal(board.reconcile('paper')[0]?.leadId, 'alice');
});

test('a one-shot backup held on multiple incidents is consumed only by a committed handoff', (t) => {
  const { board, send, open, store, change, ledger, clock } = setup(t);
  // Normally created by Board for pre-0.6 subscriptions.
  store.db.exec(
    'CREATE TABLE subscriptions(project TEXT, member TEXT, data TEXT, PRIMARY KEY(project,member))',
  );
  const subscriptions = new Subscriptions(ledger, new Tags(ledger, clock), board, clock);
  const standby = store.transaction(() =>
    subscriptions.change(
      ledger.member('carol'),
      'paper',
      {
        id: 'standby',
        mode: 'once',
        create: true,
        role: 'backup',
        types: ['exception'],
      },
      true,
    ),
  );
  const rules = [sub('bob'), ...subscriptions.match('paper', 'worker', { category: 'exception' })];
  const claimed = () => subscriptions.current('paper', 'carol', [standby.id])[0]?.claimed;
  const i = open(...rules);
  board.open('paper', 'other-event', 'Network issue', 'worker', rules);
  assert.equal(board.fallback('paper', 'disk'), 'carol');
  assert.equal(board.fallback('paper', 'other-event'), 'carol');
  assert.equal(claimed(), undefined);
  assert.throws(
    () =>
      store.transaction(() => {
        send('bob', 'release', i.version);
        throw new Error('rollback');
      }),
    /rollback/,
  );
  assert.equal(claimed(), undefined);
  assert.equal(send('bob', 'release', i.version).leadId, 'carol');
  assert.equal(claimed(), 'disk');
  assert.equal(board.fallback('paper', 'other-event'), 'alice');
  change('bob', { departure: 'left' });
  assert.equal(board.reconcile('paper')[0]?.leadId, 'alice');
});

test('post corrections preserve unrelated progress and retire callbacks tied to a replaced task', (t) => {
  const { board, send, open, notices, ledger, store } = setup(t);
  const i = open(sub('bob'));
  const restored = send('bob', 'restore', i.version, { note: 'old resources' });
  const signal = (id: string, action: string) =>
    store.transaction(() =>
      notices.deliver(ledger.member('alice'), id, {
        source: 'change',
        projectId: 'paper',
        incidentId: 'disk',
        incidentAction: action,
      }),
    );
  const old = signal('a', 'restore');
  board.redact('paper', 'disk', 'Corrected wording', 'experiment');
  assert.equal(board.get('paper', 'disk')?.state, restored.state);
  assert.equal(notices.item(old)?.state, 'pending');
  board.redact('paper', 'disk', 'Another assignment', 'replacement');
  const edited = board.get('paper', 'disk')!;
  assert.equal(edited.taskId, 'replacement');
  assert.equal(edited.note, undefined);
  assert.equal(edited.state, 'open');
  assert.equal(edited.leadId, 'bob');
  assert.equal(notices.item(old)?.state, 'superseded');
  assert.equal(send('worker', 'resolve', restored.version).state, 'open');
  const latest = signal('b', 'resolve');
  board.redact('paper', 'disk', 'No related task');
  assert.equal(board.get('paper', 'disk')?.taskId, undefined);
  assert.equal(notices.item(latest)?.state, 'superseded');
  const withdrawn = signal('c', 'transfer');
  board.redact('paper', 'disk');
  assert.equal(notices.item(withdrawn)?.state, 'superseded');
  assert.equal(board.get('paper', 'disk'), undefined);
});

test('restored and resolved are distinct; a Worker can report recovery, no command executes a task', (t) => {
  const { open, board, send, store } = setup(t);
  open(sub('bob'));
  assert.throws(() => send('other', 'update', 1, { note: 'other project' }), /incident_not_found/);
  assert.throws(() => send('bob', 'transfer', 1, { targetId: 'other' }), /member_not_found/);
  const note = send('worker', 'update', 1, { note: 'checking outputs' });
  assert.equal(note.note, 'checking outputs');
  const restored = send('bob', 'restore', note.version, { note: 'space available' });
  assert.equal(restored.state, 'restored');
  const end = send('worker', 'resolve', restored.version, { note: 'save succeeded' });
  assert.equal(end.state, 'resolved');
  assert.equal(board.fallback('paper', 'disk'), undefined);
  assert.equal(send('bob', 'claim', end.version).version, end.version);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get()?.n, 0);
  board.redact('paper', 'disk', 'Corrected');
  assert.equal(board.list('paper')[0]?.title, 'Corrected');
  board.redact('paper', 'disk');
  assert.deepEqual(board.list('paper'), []);
});
