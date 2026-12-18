import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { reconcileCodex, type NativeReceipt } from '../src/codex/reconcile.ts';
import { digest, type Dict } from '../src/common.ts';

// A private stdio fixture, never the user's CLI. Record just the method names
// so even tests for lost responses can assert that no work was dispatched.
const peer = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const f = JSON.parse(process.env.FIXTURE);
let accountReads = 0, threadReads = 0, index = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  appendFileSync("calls", method + "\n");
  if(method==="initialized") continue;
  let result;
  if(method==="initialize") result={};
  else if(method==="account/read" && params.refreshToken===false)
    result={account:{type:'chatgpt',email:++accountReads===f.switchAt?'different@example.invalid':'test@example.invalid'}};
  else if(method==="thread/read" && params.threadId==="selected" && params.includeTurns===false)
    result={thread:{id:'selected', cwd:process.cwd(),status:{type:'notLoaded'},...f.thread,...(++threadReads===2?f.late:{})}};
  else if(method==="thread/turns/list" && params.threadId==="selected" && params.itemsView==="full" &&
     params.sortDirection==="desc" && params.cursor===(index?'page'+index:undefined)) {
    if (f.error) {
      console.log(JSON.stringify({id,error:{code:-32603,message:'private diagnostic'}}));
      continue;
    }
    const data=f.pages[index++];
    result={data,nextCursor:index<f.pages.length?'page'+index:null};
  } else process.exit(2);
  console.log(JSON.stringify({id,result}));
}
`;
const key = {
  threadId: 'selected',
  accountKey: digest(['chatgpt', 'test@example.invalid', null]),
  clientId: 'input',
};
const user = {
  type: 'userMessage',
  id: 'in',
  clientId: 'input',
  content: [{ type: 'text', text: 'private question' }],
};
const assistant = { type: 'agentMessage', id: 'out', text: 'answer', phase: 'final_answer' };
const turn = {
  id: 'turn1',
  itemsView: 'full',
  status: 'completed',
  completedAt: 20,
  error: null,
  items: [user, assistant],
};
const other = {
  ...turn,
  id: 'another',
  items: [
    { ...user, clientId: 'different' },
    { ...assistant, text: 'unrelated' },
  ],
};

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'bm-reconcile-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const check = async (f: Dict = {}, nativeTurnId?: string, withSocket = false, steerIds?: string[]) => {
    const config = { pages: [[turn]], ...f };
    const launch = {
      cwd,
      bin: process.execPath,
      args: ['--input-type=module', '-e', peer],
      env: { FIXTURE: JSON.stringify(config) },
    };
    const result = await reconcileCodex(
      launch,
      { ...key, nativeTurnId, steerIds },
      withSocket ? join(cwd, 'missing') : undefined,
    );
    const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n');
    assert.ok(
      calls.every((method) =>
        ['initialize', 'initialized', 'account/read', 'thread/read', 'thread/turns/list'].includes(method),
      ),
    );
    return result;
  };
  const count = (method: string) =>
    readFileSync(join(cwd, 'calls'), 'utf8')
      .split('\n')
      .filter((x) => x === method).length;
  return { check, count };
}
function verified(result: NativeReceipt) {
  assert.notEqual(result.status, 'unknown');
  if (result.status === 'unknown') throw new Error('unverified');
  return result;
}

test('lost ACK: a unique clientId may be on a later page, never assume the tail is ours', async (t) => {
  const { check, count } = fixture(t);
  const r = verified(await check({ pages: [[other], [turn]] }, undefined, true));
  assert.equal(r.status, 'completed');
  assert.equal(r.nativeTurnId, 'turn1');
  assert.equal(r.unsafe, false);
  assert.deepEqual(r.events, [
    { type: 'input.observed', turnId: 'turn1', itemId: 'in', clientId: 'input' },
    { type: 'message.completed', turnId: 'turn1', itemId: 'out', phase: 'final_answer', text: 'answer' },
  ]);
  assert.equal(count('thread/turns/list'), 2);
  assert.equal(count('account/read'), 2);
});
test('a known native turn can recover a reply with no client ID, never a synthetic delivery', async (t) => {
  const { check } = fixture(t);
  const legacy = { ...turn, items: [{ ...user, clientId: null }, assistant] };
  const r = verified(await check({ pages: [[legacy]] }, 'turn1'));
  assert.deepEqual(
    r.events.map((e) => e.type),
    ['message.completed'],
  );
  assert.equal((await check({ pages: [[{ ...legacy, clientTurnId: key.clientId }]] })).status, 'unknown');
  const silent = verified(await check({ pages: [[{ ...turn, items: [user] }]] }));
  assert.deepEqual(
    silent.events.map((e) => e.type),
    ['input.observed'],
  );
});
test('restart checks each outstanding steer on the selected turn and ignores unrelated native inputs', async (t) => {
  const { check } = fixture(t);
  const extra = { ...user, id: 'other', clientId: 'follow' };
  const items = [user, { ...user, id: 'peer-item', clientId: 'peer' }, extra, assistant];
  const r = verified(await check({ pages: [[{ ...turn, items }]] }, turn.id, false, ['follow', 'absent']));
  assert.deepEqual(
    r.events.flatMap((e) => (e.type === 'input.observed' ? [e.clientId] : [])),
    ['input', 'follow'],
  );
  items.push({ ...extra, id: 'duplicate' });
  assert.equal(
    (await check({ pages: [[{ ...turn, items }]] }, turn.id, false, ['follow'])).status,
    'unknown',
  );
});

test('duplicates, conflicting native IDs and unavailable history are never treated as a refusal', async (t) => {
  const { check } = fixture(t);
  for (const pages of [
    [[turn], [{ ...turn, id: 'turn2' }]],
    [[{ ...turn, items: [user, { ...user, id: 'second' }] }]],
    [[{ ...turn, items: [user, assistant, assistant] }]],
    [[{ ...turn, itemsView: 'summary' }]],
    [[turn], ...Array.from({ length: 32 }, () => [])], // can't prove uniqueness if a cursor remains
    [[other]],
    [[]],
  ])
    assert.equal((await check({ pages })).status, 'unknown');
  assert.equal((await check({}, 'different')).status, 'unknown');
  assert.equal((await check({ pages: [[other]] }, other.id)).status, 'unknown');
  const error = await check({ error: true });
  assert.deepEqual(error, { status: 'unknown', reason: 'native_unavailable' });
  assert.doesNotMatch(JSON.stringify(error), /private|answer/);
});
test('account, directory, thread and parent are checked before history and again before returning it', async (t) => {
  const { check, count } = fixture(t);
  for (const change of [
    { switchAt: 1 },
    { thread: { id: 'not-selected' } },
    { thread: { cwd: 'elsewhere' } },
    { thread: { parentThreadId: 'parent' } },
    { thread: { ephemeral: true } },
    { thread: { attachedToThreadId: 'other' } },
  ])
    assert.equal((await check(change)).status, 'unknown');
  assert.equal(count('thread/turns/list'), 0);
  for (const change of [{ switchAt: 2 }, { late: { cwd: 'new' } }, { late: { sessionId: 'new' } }])
    assert.equal((await check(change)).status, 'unknown');
});
test('interruption, error, and an unowned in-progress snapshot cannot finalize partial text', async (t) => {
  const { check } = fixture(t);
  for (const status of ['failed', 'interrupted']) {
    const r = verified(await check({ pages: [[{ ...turn, status, error: { message: 'raw' } }]] }));
    assert.equal(r.status, status);
    assert.equal(r.unsafe, true);
    assert.deepEqual(
      r.events.map((e) => e.type),
      ['input.observed'],
    );
  }
  for (const patch of [
    { status: 'inProgress' },
    { status: 'new' },
    { error: { message: 'raw' } },
    { completedAt: null },
    { completedAt: 'invalid' },
  ])
    assert.equal((await check({ pages: [[{ ...turn, ...patch }]] })).status, 'unknown');
});
test('recover terminal tools only; waiting questions, child turns and unknown effects require review', async (t) => {
  const { check } = fixture(t);
  const done = { type: 'commandExecution', id: 'tool', status: 'completed', exitCode: 0 };
  const one = async (item: Dict) =>
    verified(await check({ pages: [[{ ...turn, items: [user, item, assistant] }]] }));
  const clear = await one(done);
  assert.equal(clear.unsafe, false);
  assert.deepEqual(
    clear.events.map((e) => e.type),
    ['input.observed', 'tool.completed', 'message.completed'],
  );
  const pending = await one({ ...done, status: 'inProgress' });
  assert.equal(pending.unsafe, true);
  assert.deepEqual(
    pending.events.map((e) => e.type),
    ['input.observed', 'message.completed'],
  );
  for (const item of [
    { ...done, exitCode: null },
    { ...done, exitCode: 1 },
    { ...done, status: 'failed' },
    { type: 'agentMessage', id: 'ask', delivery: 'async', questions: [{ title: 'choose' }] },
    { type: 'dynamicToolCall', id: 'question', status: 'completed', success: true, tool: 'botmeld_ask' },
    { type: 'mcpToolCall', id: 'call', status: 'completed', result: null },
    { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed' },
    { type: 'subAgentActivity', id: 'sub', kind: 'started' },
    { type: 'unrecognized', id: 'unknown' },
  ]) {
    const r = await one(item);
    assert.equal(r.unsafe, true);
    assert.equal(
      r.events.some((e) => e.type === 'request.opened'),
      false,
    );
  }
});
