import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { connected, request } from './connected.ts';
import { engineFixture } from './chat-fixture.ts';
import { parseIntent } from '../src/codex/intent.ts';
import { until } from './util.ts';

test('Claude uses one stateless, tool-free classifier only on explicit lookup and never sends chat history to it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-intent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, 'trace');
  const { app, admin, server, cmd, replies, state } = await connected(t, Date.now, [], undefined, {
    chatEngines: engineFixture(t, trace),
  });
  t.after(() => server.close());
  await app.inspect('claude');
  const profile = { provider: 'claude', model: 'sonnet' };
  cmd('alice', 'bot', { ...profile, name: 'Alice', instructions: 'private-role' });
  cmd('room', 'chat', { ...profile, name: 'Research' });
  let next = 0;
  const send = async (sessionId: string, text: string) => {
    const prev = replies(sessionId).length;
    await request(admin, '/messages', { sessionId, text, id: 'say' + ++next });
    await until(() => !state(sessionId)?.active && replies(sessionId).length > prev);
    return replies(sessionId).at(-1)!.text;
  };
  await send('room', '睡眠分期 REM');
  await send('alice', 'unrelated private discussion');
  const records = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records().length, 2);
  const text = 'mock-quick 找独立对话中睡眠分期的讨论';
  const result = JSON.parse(await send('alice', text));
  assert.equal(result.status, 'found');
  assert.match(result.excerpt, /REM/);
  const rows = records();
  assert.equal(rows.length, 4);
  assert.notEqual(rows[3].sid, rows[2].sid);
  assert.deepEqual(JSON.parse(rows[3].text), { utterance: text });
  assert.equal(await send('alice', '不要' + text), 'explicit_intent_required');
  assert.equal(await send('alice', 'mock-quick 模型编造主题'), 'explicit_intent_required');
  assert.equal(await send('alice', 'invalid ' + text), 'intent_unavailable');
  assert.equal(await send('alice', 'missing-init ' + text), 'intent_unavailable');
  assert.equal(records().filter((r) => r.sid === rows[2].sid).length, 6);
});

test('isolated classification cannot expand, replace or decorate the human-selected topic', () => {
  const input = '独立对话里的睡眠分期 研究';
  for (const subject of ['睡眠分期  ', '睡眠分期 ', '未授权', '分']) {
    assert.throws(() => parseIntent({ action: 'search', subject }, input), /explicit_intent_required/);
  }
  assert.throws(() => parseIntent({ action: 'search', subject: '睡眠分期', list: true }, input), /explicit_intent_required/);
});
