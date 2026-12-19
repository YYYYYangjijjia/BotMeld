import assert from 'node:assert/strict';
import test from 'node:test';
import { connected, request } from './connected.ts';
import { until } from './util.ts';
import { timeline } from '../src/workspace.ts';

test('standing agreement is bound to the latest human input, shows a line diff and supports atomic undo', async (t) => {
  const { admin, server, app, l, cmd, replies, state, pair } = await connected(t);
  t.after(() => server.close());
  const other = (await pair('windows')).c;
  cmd('alice', 'bot', { name: 'Alice', instructions: 'keep', delegation: 'keep this too' });
  const send = async (id: string, text: string) => {
    const n = replies('alice').length;
    await request(admin, '/messages', { sessionId: 'alice', id, text });
    await until(() => replies('alice').length > n && !state('alice')?.active);
    return replies('alice').at(-1)!.text;
  };
  const preference = '以后正式审阅文章时，都让三个引擎分别审阅一下。';
  for (const [i, text] of ['这次让 Claude Code 审阅。', '我比较喜欢 Claude Code 给出的审稿意见。'].entries())
    assert.match(await send('once' + i, text), /explicit_intent_required/);
  assert.equal(l.bot('alice').delegation, 'keep this too');
  const updated = JSON.parse(await send('add', preference));
  assert.equal(updated.status, 'applied');
  assert.equal(l.bot('alice').delegation, 'keep this too\n' + preference);
  const change = timeline(app, 'alice', 0, 50).profileChanges![0]!;
  assert.equal(change.replacement, preference);
  assert.equal(change.messageId, 'add');
  assert.equal(change.version, 2);
  assert.equal(l.bot('alice').instructions, 'keep');
  const undo = {
    sessionId: 'alice',
    kind: 'profileChange',
    messageId: 'add',
    sourceVersion: 1,
    version: 2,
    action: 'undo',
  };
  await assert.rejects(
    request(other, '/work', {
      kind: 'profile',
      sessionId: 'alice',
      id: 'stale',
      profileVersion: 1,
      instructions: 'oops',
    }),
    /stale_profile/,
  );
  const outcomes = await Promise.allSettled([
    request(admin, '/work', { ...undo, id: 'undo1' }),
    request(other, '/work', { ...undo, id: 'undo2' }),
  ]);
  assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(l.bot('alice').delegation, 'keep this too');
  assert.equal(timeline(app, 'alice', 0, 50).profileChanges![0]!.status, 'undone');
});

test('only one exact line can change. Proposals need a matching revision, source and human action', async (t) => {
  const { app, l, cmd, server, admin, state } = await connected(t);
  t.after(() => server.close());
  cmd('alice', 'bot', { name: 'Alice', instructions: 'first\nsecond' });
  await request(admin, '/messages', { sessionId: 'alice', id: 'original', text: 'delayed-start' });
  await until(() => state('alice')?.active && app.messages.deliveredInputs('alice', 'original').length > 0);
  const s = l.state('alice')!;
  const source = () => app.independent.direct(s);
  const args = { version: 1, field: 'instructions', previous: 'second' };
  const signal = new AbortController().signal;
  const update = (verify?: () => Promise<{ allow: boolean }>) =>
    app.work.preferences.tools(s, source, verify)[1]!.run;
  await assert.rejects(update()({ ...args, memberId: 'other' }, signal), /unknown_field/);
  await assert.rejects(update()({ ...args, field: 'write' }, signal), /invalid_option/);
  await assert.rejects(update()({ ...args, previous: 'second part' }, signal), /stale_profile/);
  await assert.rejects(
    update(() => Promise.resolve({ allow: false }))(args, signal),
    /explicit_intent_required/,
  );
  const pending = await update()(args, signal);
  assert.equal(await update()(args, signal), pending);
  assert.equal(JSON.parse(pending).status, 'pending');
  assert.equal(l.bot('alice').instructions, 'first\nsecond');
  cmd('alice', 'profileChange', { version: 1, messageId: 'original', sourceVersion: 1, action: 'apply' });
  assert.equal(l.bot('alice').instructions, 'first\ndelayed-start');
  cmd('alice', 'profile', { profileVersion: 2, instructions: 'later edit' });
  assert.throws(
    () =>
      cmd('alice', 'profileChange', { version: 2, messageId: 'original', sourceVersion: 1, action: 'undo' }),
    /stale_profile/,
  );
  await request(admin, '/messages', {
    sessionId: 'alice',
    kind: 'withdraw',
    id: 'cancel',
    messageId: 'original',
    version: 1,
  });
  assert.equal(l.bot('alice').instructions, 'later edit');
  assert.equal(timeline(app, 'alice', 0, 50).profileChanges!.length, 0);
});

for (const remove of [false, true]) {
  test(
    'one standing line can be ' +
      (remove ? 'removed' : 'replaced') +
      ' and withdrawal restores it atomically',
    async (t) => {
      const { app, l, cmd, server, admin, state } = await connected(t);
      t.after(() => server.close());
      cmd('alice', 'bot', { name: 'Alice', instructions: 'first\nsecond\nthird' });
      await request(admin, '/messages', { sessionId: 'alice', id: 'source', text: 'delayed-start' });
      await until(() => state('alice')?.active && app.messages.deliveredInputs('alice', 'source').length > 0);
      const s = l.state('alice')!;
      const update = app.work.preferences.tools(
        s,
        () => app.independent.direct(s),
        async () => ({ allow: true }),
      )[1]!;
      await update.run(
        { version: 1, field: 'instructions', previous: 'second', remove },
        new AbortController().signal,
      );
      assert.equal(l.bot('alice').instructions, remove ? 'first\nthird' : 'first\ndelayed-start\nthird');
      await request(admin, '/messages', {
        sessionId: 'alice',
        kind: 'withdraw',
        id: 'cancel',
        messageId: 'source',
        version: 1,
      });
      assert.equal(l.bot('alice').instructions, 'first\nsecond\nthird');
      assert.equal(l.bot('alice').profileVersion, 3);
    },
  );
}
