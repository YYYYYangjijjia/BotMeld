import assert from 'node:assert/strict';
import test from 'node:test';
import { timeline } from '../../server/src/workspace.ts';
import { team } from '../../server/test/team.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { until } from '../../server/test/util.ts';
import { projectEvents, receipt } from '../src/timeline.ts';
import { setLocale } from '../src/locale.ts';

test('Desktop and mobile distinguish sent, observed, following turn and queued receipts', async t => {
  const { app, state, cmd, chat, replies, store } = team(t, { chatEngines: engineFixture(t) });
  t.after(() => setLocale('zh-CN'));
  await app.inspect('claude');
  await app.inspect('antigravity');
  cmd('a', 'bot', { name: 'One', provider: 'claude' });
  cmd('b', 'bot', { name: 'Two', provider: 'antigravity' });
  const member = { sessionId: 'a', role: 'bot' as const };
  const history = () => timeline(app, 'a', 0, 50);
  const base = history();
  await chat('a', 'steer-race', 'first');
  await chat('a', 'more', 'second');
  await until(() => !state('a')?.active && replies('a').length === 2);
  const entries = store.after(base.cursor);
  const submit = entries.find(e => e.event.type === 'input.delivery' &&
    e.event.messageId === 'second' && e.event.delivery === 'submitted')!;
  const sent = projectEvents(base, entries.filter(e => e.seq <= submit.seq), member);
  const done = projectEvents(sent, entries, member);
  const follow = done.messages.find(m => m.id === 'second')!;
  const first = done.messages.find(m => m.id === 'first')!;
  assert.equal(receipt(first), '已送达引擎');
  assert.equal(receipt(sent.messages.find(m => m.id === 'second')!), '追加中，等待引擎确认');
  assert.equal(receipt(follow), '已送达下一轮');
  assert.equal(receipt(history().messages.find(m => m.id === 'second')!), receipt(follow));
  assert.equal(receipt({ ...follow, route: 'steer' }), '已追加至当前轮次');
  assert.deepEqual(projectEvents(done, entries, member), done);

  await chat('b', 'wait-next', 'third');
  await until(() => replies('b').length === 1);
  await chat('b', 'more', 'fourth');
  const msg = timeline(app, 'b', 0, 50).messages.find(m => m.id === 'fourth')!;
  const active = state('b');
  assert.equal(receipt(msg, active), '已排队，等待下一轮');
  assert.equal(receipt({ ...msg, sessionId: 'a' }, active), '服务器已接收');
  setLocale('en');
  assert.equal(receipt(follow), 'Delivered in the next turn');
  assert.equal(receipt(msg, active), 'Queued for next turn');
  await until(() => replies('b').length === 2);
  assert.equal(receipt(timeline(app, 'b', 0, 50).messages.find(m => m.id === 'fourth')!), 'Delivered to engine');
});
