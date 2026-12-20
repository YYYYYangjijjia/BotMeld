import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canBorrow,
  canWrite,
  controlFor,
  draftKey,
  lostBinding,
  nativeTarget,
  reconcile,
  relayFrom,
  sending,
} from '../src/native-state.ts';
import type { Attention, Message, NativeRow, NativeRun } from '../src/api.ts';

const idle: NativeRow = {
  key: 'target',
  engine: 'codex',
  title: 'Sample',
  updatedAt: 1,
  state: 'idle',
  version: 'v1',
  features: {
    read: true,
    send: true,
    observe: true,
    interrupt: true,
    takeover: false,
    pause: false,
    convert: false,
  },
  linked: true,
  controller: 'none',
  writable: true,
  allowedBots: ['alice'],
  following: false,
  followers: [],
};
const run: NativeRun = {
  id: 'r1',
  commandId: 'send1',
  turnId: 't1',
  control: 4,
  at: 2,
  phase: 'running',
  received: true,
};

test('native control is bound to a real turn and cannot be inferred from access, ownership, or cancel support', () => {
  assert.ok(canWrite(idle, ''));
  assert.ok(canWrite(idle, 'alice'));
  assert.ok(!canWrite(idle, 'bob'));
  assert.equal(controlFor(idle), undefined);
  const live = { ...idle, run };
  assert.ok(!canWrite(live, 'alice'));
  assert.deepEqual(controlFor(live), { runId: 'r1', turnId: 't1', control: 4 });
  assert.equal(controlFor({ ...live, controller: 'other' }), undefined);
  assert.equal(controlFor({ ...live, run: { ...run, turnId: undefined } }), undefined);
  assert.equal(controlFor({ ...live, run: { ...run, phase: 'interrupting' } }), undefined);
  assert.equal(controlFor({ ...live, run: { ...run, phase: 'uncertain' } }), undefined);
  const denied: Partial<NativeRow>[] = [
    { writable: false },
    { linked: false },
    { state: 'unknown' },
    { state: 'busy' },
    { controller: 'other' },
    { managed: { sessionId: 'other', name: 'Other' } },
    { run: { ...run, phase: 'uncertain' } },
  ];
  for (const state of denied) assert.ok(!canWrite({ ...idle, ...state }, ''));
});

test('native sender drafts and exact source permissions are separate from model input', () => {
  const keys = [
    draftKey('p', 'k', ''),
    draftKey('p', 'k', 'alice'),
    draftKey('p', 'k', 'alice:1'),
    draftKey('p', 'k:alice', '1'),
    draftKey('other', 'k', 'alice'),
  ];
  assert.equal(new Set(keys).size, 5);
  const text = '  注释\nReview <notes> & files\n ';
  assert.deepEqual(sending({ text }, ''), { kind: 'send', text });
  const message = {
    id: 'm1',
    version: 2,
    sessionId: 'a',
    text,
    attachments: [
      { id: 'f1', name: 'preview.JPEG' },
      { id: 'f2', name: 'old.png', removed: true },
      { id: 'f3', name: 'data.txt' },
      { id: 'f4', name: 'other.png' },
    ],
  } as Message;
  const draft = relayFrom(message, 'alice');
  assert.deepEqual(
    draft.images.map((i) => i.id),
    ['f1', 'f4'],
  );
  assert.throws(() => sending(draft, ''), /native_source_changed/);
  assert.throws(() => sending({ text }, 'alice'), /native_source_changed/);
  assert.throws(() => sending({ ...draft, selected: ['f2'] }, 'alice'), /native_attachment_unavailable/);
  assert.deepEqual(sending({ ...draft, text: 'edited', selected: ['f1'] }, 'alice'), {
    kind: 'send',
    text: 'edited',
    botId: 'alice',
    source: { sessionId: 'a', messageId: 'm1', version: 2 },
    attachments: ['f1'],
  });
  assert.deepEqual(
    nativeTarget({ native: { projectId: 'p', key: 'k', kind: 'settings' } } as unknown as Attention),
    { projectId: 'p', key: 'k' },
  );
});

test('only a confirmed live binding can be borrowed, and only an invalid binding may bypass review', () => {
  const busy: NativeRow = {
    ...idle,
    state: 'busy',
    features: { ...idle.features, takeover: true, send: false },
  };
  assert.ok(canBorrow(busy));
  assert.ok(!canBorrow({ ...busy, controller: 'other' }));
  assert.ok(!canBorrow({ ...busy, features: { ...busy.features, takeover: false } }));
  const borrowed: NativeRow = { ...busy, run: { ...run, external: true } };
  assert.ok(!canBorrow(borrowed));
  assert.equal(controlFor(borrowed), undefined);
  assert.ok(controlFor({ ...borrowed, controller: 'mine' }));
  const uncertain: NativeRow = { ...busy, run: { ...run, phase: 'uncertain', reason: 'native_changed' } };
  assert.ok(!lostBinding(uncertain));
  const invalid = { ...uncertain, reason: 'native_not_found', features: { ...busy.features, read: false } };
  assert.ok(lostBinding(invalid));
  assert.ok(!lostBinding({ ...invalid, reason: 'native_unavailable' }));
});

test('acknowledgments never consume a different draft or retry an uncertain native submission', () => {
  const draft = { text: 'keep', pending: 'send1' };
  assert.equal(reconcile(draft, { items: [{ ...idle, run }] }), draft);
  assert.equal(reconcile(draft, { items: [{ ...idle, run: { ...run, phase: 'uncertain' } }] }), draft);
  assert.deepEqual(reconcile(draft, { items: [idle], receipts: [{ ...run, phase: 'uncertain' }] }), {
    text: 'keep',
    pending: undefined,
  });
  assert.equal(
    reconcile(draft, { items: [{ ...idle, run: { ...run, phase: 'completed', commandId: 'other' } }] }),
    draft,
  );
  assert.deepEqual(reconcile(draft, { items: [idle], receipts: [{ ...run, phase: 'failed' }] }), {
    text: 'keep',
    pending: undefined,
  });
  assert.equal(reconcile(draft, { items: [idle], receipts: [{ ...run, phase: 'completed' }] }), undefined);
});

test('native links resolve offline to project and engine scoped directory keys', async () => {
  const { nativeKeys } = await import('../src/native-link.ts');
  const { bindingKey } = await import('../../server/src/native/journal.ts');
  const { randomUUID } = await import('node:crypto');
  const id = randomUUID();
  for (const [engine, link] of [
    ['codex', 'codex://threads/' + id + '?utm_medium=app'],
    ['claude', 'https://claude.ai/code/' + id],
    ['antigravity', 'antigravity://conversation/' + id],
    ['claude', 'claude-code://open?sessionId=' + id],
    ['antigravity', 'agy://open?conversationId=' + id],
  ] as const) {
    const key = bindingKey('project', { id, engine });
    assert.deepEqual([...nativeKeys('project', link)!], [key]);
    assert.ok(nativeKeys('project', id)!.has(key));
    assert.ok(!nativeKeys('other', link)!.has(key));
  }
  for (const link of [
    'https://claude.ai/code/session_remote',
    'https://foreign.invalid/' + id,
    'codex://threads/' + id + '?sessionId=' + randomUUID(),
    'file:///tmp/' + id,
    'https://user@claude.ai/code/' + id,
  ])
    assert.equal(nativeKeys('project', link)?.size, 0);
  assert.equal(nativeKeys('project', ' '), undefined);
});

test('an explicit native link lookup only sends one engine and one ID, including a copied Markdown link', async () => {
  const { nativeReference } = await import('../src/native-link.ts');
  const { randomUUID } = await import('node:crypto');
  const id = randomUUID();
  const uri = 'codex://threads/' + id + '?hostId=remote-ssh-discovered%3Atest';
  assert.deepEqual(nativeReference('[Example · office](' + uri + ')'), { id, engine: 'codex' });
  assert.equal(nativeReference(uri + ' ' + uri), undefined);
  assert.equal(nativeReference(uri + '&threadId=' + randomUUID()), undefined);
});
