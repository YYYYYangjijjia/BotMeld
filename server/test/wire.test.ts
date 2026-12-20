import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Wire } from '../src/codex/wire.ts';
import { Fault } from '../src/common.ts';

function channel(max = 1024) {
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    stderr = new PassThrough();
  const proc = Object.assign(new EventEmitter(), { stdin, stdout, stderr });
  const failures: Fault[] = [],
    messages: unknown[][] = [];
  const wire = new Wire(
    proc as unknown as ChildProcessWithoutNullStreams,
    (...args) => messages.push(args),
    (e) => failures.push(e),
    max,
  );
  return { wire, stdin, stdout, proc, failures, messages };
}
test('framing preserves UTF-8, notifications and numeric/string reverse IDs across chunks', () => {
  const { wire, stdin, stdout, messages } = channel();
  const bytes = Buffer.from(
    '\r\n{"method":"part","params":"中文😊"}\r\n{"method":"ask","id":0}\n{"method":"check","id":"0"}\n',
  );
  for (const b of bytes) stdout.write(Buffer.of(b));
  assert.deepEqual(messages, [
    ['part', '中文😊', undefined],
    ['ask', undefined, 0],
    ['check', undefined, '0'],
  ]);
  wire.respond(0, { decision: 'decline' });
  wire.decline('0');
  const lines = stdin.read().toString().trim().split('\n');
  assert.equal(JSON.parse(lines[0]).id, 0);
  assert.equal(JSON.parse(lines[1]).error.code, -32601);
  wire.end();
});
test('out of order replies, server errors, timeout and stale responses are isolated', async () => {
  const { wire, stdout } = channel();
  const first = wire.request('first', {}),
    second = wire.request('second', {});
  stdout.write('{"id":2,"result":false}\n{"id":1,"result":0}\n');
  assert.deepEqual(await Promise.all([first, second]), [0, false]);
  await assert.rejects(wire.request('expired', {}, 5), { code: 'engine_timeout' });
  const denied = wire.request('denied', {});
  stdout.write('{"id":3,"result":1}\n{"id":4,"error":{"code":-32602,"message":"private"}}\n');
  await assert.rejects(denied, { code: 'invalid_params', message: 'invalid_params' });
  await assert.rejects(wire.request('big', { text: '字'.repeat(1024) }), { code: 'request_too_large' });
  wire.end();
});
for (const [frame, code] of [
  ['{invalid}\n', 'invalid_frame'],
  ['[1]\n', 'invalid_frame'],
  ['{"id":{},"method":"q"}\n', 'invalid_rpc_id'],
  ['{"id":', 'truncated_frame'],
  ['x'.repeat(200), 'frame_too_large'],
  ['', 'engine_disconnected'],
] as const) {
  test(`fatal ${code} cancels every request and cannot be revived`, async () => {
    const { wire, stdout, failures, proc } = channel(128);
    const a = wire.request('a', {}),
      b = wire.request('b', {});
    stdout.end(frame);
    await Promise.all([a, b].map((call) => assert.rejects(call, { code })));
    proc.emit('close');
    await assert.rejects(wire.request('c', {}), { code });
    assert.equal(failures.length, 1);
  });
}

test('an ACP prompt survives a long approval and progress, but still expires when silent',async ()=>{
  const {wire,stdout} = channel();
  try {
    const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
    let waiting = true;
    const success = wire.request('session/prompt',{},300,()=>waiting);
    const hard = assert.rejects(wire.request('session/prompt',{},190),{code:'engine_timeout'});
    await wait(380);
    waiting = false;
    wire.activity('session/prompt');
    await wait(140);
    wire.activity('session/prompt');
    await wait(160);
    stdout.write('{"id":1,"result":"ok"}\n');
    assert.equal(await success,'ok');
    await hard;
    await assert.rejects(wire.request('session/prompt',{},10,()=>false),{code:'engine_timeout'});
  } finally {
    wire.end();
  }
});
