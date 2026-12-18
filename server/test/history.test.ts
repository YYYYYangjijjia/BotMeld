import { test } from 'node:test';
import assert from 'node:assert/strict';
import { team } from './team.ts';
import { dialog } from './dialog.ts';
import { History } from '../src/history.ts';
import { until } from './util.ts';

test('public history after compression: Unicode search, around, time, pagination, long answers and credential exclusion', async (t) => {
  const { app } = team(t);
  const { state, exchange } = dialog(app, 'alice');
  exchange('choices', '移动端的首页如何显示独立会话？', 'A 混排，B 单列，C 隐藏');
  exchange('confirm', '采用 B', '好的');
  exchange('private', 'password: abc123', '已收到');
  exchange('long', '详细说明', '开头' + '中'.repeat(3000) + '结束');
  for (let i = 0; i < 30; i++) exchange('question' + i, '讨论 ' + i, '结论 ' + i);
  dialog(app, 'bob').exchange('foreign', '别人的私聊', '禁止读取');
  state.active = { turnId: 'now', phase: 'running', questions: [] };
  const h = app.continuity.history;
  const read = async (args = {}) => JSON.parse(await h.tool(state).run(args, new AbortController().signal));
  const result = await read({ query: '移动端 首页 独立会话' });
  assert.equal(result.items.length, 1);
  const hit = result.items[0];
  assert.equal(hit.messageId, 'choices');
  assert.equal(hit.version, 1);
  const options = await read({ around: hit.messageId });
  assert.match(options.items[1].text, /B 单列/);
  assert.equal(options.items[2].text, '采用 B');
  assert.equal((await read({ to: hit.at - 1 })).items.length, 0);
  const recent = await read();
  assert.equal(recent.items.length, 10);
  assert.equal(recent.items.at(-1).text, '结论 29');
  assert.equal((await read({ beforeSeq: recent.beforeSeq })).items.at(-1).text, '结论 24');
  const long = (await read({ query: '结束' })).items[0];
  const chunk = (await read({ around: long.messageId, before: 0, after: 0 })).items[0];
  assert.equal(chunk.nextOffset, 2400);
  assert.ok(
    (await read({ around: long.messageId, offset: chunk.nextOffset, before: 0 })).items[0].text.endsWith(
      '结束',
    ),
  );
  assert.equal((await read({ query: 'abc123' })).items.length, 0);
  await assert.rejects(read({ around: 'foreign' }), /message_not_found/);
  await assert.rejects(read({ sessionId: 'bob' }), /unknown_field/);
  const older = new History(app.work, 1200).recent(app.work.ledger.actor('alice')!, 'other', 0);
  assert.ok(older.omitted);
  assert.ok(JSON.stringify(older.lines).length <= 1200);
  assert.equal(older.lines[0]?.role, 'user');
  assert.equal(older.lines.at(-1)?.text, '结论 29');
  exchange('escaped', '\\'.repeat(800), '\n'.repeat(800) + 'ok');
  const clipped = new History(app.work, 1000).recent(app.work.ledger.actor('alice')!, 'other', 0);
  assert.deepEqual(
    clipped.lines.slice(-2).map((x) => x.role),
    ['user', 'assistant'],
  );
  assert.ok(clipped.omitted && JSON.stringify(clipped.lines).length <= 1000);
  state.active = undefined;
  await assert.rejects(read(), /history_unavailable/);
});

test('a retrieved earlier reply, its original and its withdrawn input cannot be read again', async (t) => {
  const { app, cmd, chat, script, state } = team(t);
  cmd('a', 'bot', { name: 'Alice' });
  await chat('a', '原始方案内容', 'first');
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  const hit = JSON.parse(await script('a', 'history_read', { query: '原始方案内容' }));
  assert.equal(hit.items.length, 2);
  await app.command({ sessionId: 'a', id: 'remove', kind: 'withdraw', messageId: 'first', version: 1 });
  await until(() => !state('a')?.active && !state('a')?.queue.length);
  const response = await script('a', 'history_read', { around: hit.items[1].messageId });
  assert.match(response, /message_not_found/);
  const recent = await script('a', 'history_read', {});
  assert.doesNotMatch(recent, /原始方案内容.*原始方案内容/);
});

test('a joined Bot cannot query project history after revocation', async (t) => {
  const { app, cmd, l, chat, replies } = team(t);
  cmd('alice', 'bot', { name: 'Alice' });
  cmd('admin', 'project', { projectId: 'p', name: 'P' });
  const grant = cmd('alice', 'access', { projectId: 'p', mode: 'join' });
  const sid = l.member(grant.memberId!).sessionId;
  await chat(sid, 'private detail');
  await until(() => replies(sid).length === 1 && !l.state(sid)?.active);
  const state = { ...l.state(sid)!, active: { turnId: 'now', phase: 'running' as const, questions: [] } };
  const tool = app.continuity.history.tool(state);
  assert.match(await tool.run({}, new AbortController().signal), /private detail/);
  cmd('alice', 'access', { projectId: 'p', mode: 'none' });
  await assert.rejects(tool.run({}, new AbortController().signal), /memory_unavailable/);
});
