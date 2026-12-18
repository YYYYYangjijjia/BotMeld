import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type WebSocket from 'ws';
import { Fault, type Dict } from '../src/common.ts';
import { RpcFault } from '../src/codex/rpc-fault.ts';
import { Wire } from '../src/codex/wire.ts';

const privateText = 'PRIVATE_TEST_MARKER';
const threadId = 'private-thread_123';
const bridge = 'botmeld_0123456789abcdef';
const resume = { threadId, config: { ['mcp_servers.' + bridge]: { env: { secret: privateText } } } };

function channel() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const failures: Fault[] = [];
  const wire = new Wire(
    proc as unknown as ChildProcessWithoutNullStreams,
    () => {},
    (error) => failures.push(error),
    2048,
  );
  const reply = (frame: Dict) => proc.stdout.write(JSON.stringify(frame) + '\n');
  return { proc, wire, failures, reply };
}

async function fault(request: Promise<unknown>, method: string) {
  const error: unknown = await request.catch((e) => e);
  assert.ok(error instanceof RpcFault);
  assert.ok(error instanceof Fault);
  assert.equal(error.message, error.code);
  assert.equal(error.method, method);
  assert.equal(error.cause, undefined);
  const details = JSON.stringify(error, Object.getOwnPropertyNames(error));
  for (const value of [privateText, threadId, bridge]) assert.ok(!details.includes(value));
  return error;
}

test('active writer needs the exact thread, method and RPC refusal, even with reordered responses', async () => {
  const { wire, reply, failures } = channel();
  const owner = wire.request('thread/resume', resume);
  const input = wire.request('turn/start', { threadId, input: [{ text: privateText }] });
  const other = wire.request('thread/resume', { threadId: 'other' });
  const error = {
    code: -32600,
    message: 'invalid request: thread ' + threadId + ' already has an active writer',
    data: { privateText },
  };
  reply({ id: 3, error });
  reply({ id: 2, error });
  reply({ id: 1, error });
  const denied = await fault(owner, 'thread/resume');
  assert.equal(denied.reason, 'thread_busy');
  assert.equal(denied.code, 'engine_rpc_error');
  assert.equal(denied.rpcCode, -32600);
  assert.ok(denied.sent && denied.rejected);
  for (const e of [await fault(input, 'turn/start'), await fault(other, 'thread/resume')]) {
    assert.equal(e.reason, 'engine_rpc_error');
    assert.ok(e.sent && !e.rejected);
  }
  assert.deepEqual(failures, []);
  wire.end();
});

test('reason codes never expose error text, sibling data, or the per-thread MCP registration', async () => {
  const { wire, reply } = channel();
  const rows: [string, number, string, Dict, string, boolean][] = [
    [
      'thread/resume',
      -32600,
      'thread ' + threadId + ' already has an active writer',
      {},
      'thread_busy',
      true,
    ],
    ['thread/read', -32600, 'no rollout found for thread id ' + threadId, {}, 'thread_missing', true],
    [
      'thread/resume',
      -32600,
      'session ' + threadId + ' is archived. Run `codex unarchive ' + threadId + '` to unarchive it first.',
      {},
      'thread_archived',
      true,
    ],
    ['thread/resume', -32600, privateText, { type: 'modelProviderMismatch' }, 'profile_changed', true],
    [
      'thread/resume',
      -32603,
      'error resuming thread: required MCP servers failed to initialize: ' + bridge + ': ' + privateText,
      {},
      'resume_tools_unavailable',
      false,
    ],
    ['thread/start', -32603, 'failed to load configuration: ' + privateText, {}, 'invalid_config', false],
    [
      'thread/resume',
      -32603,
      'error resuming thread: Permission denied (os error 13)',
      {},
      'permission_denied',
      false,
    ],
    ['account/read', -32600, 'ChatGPT login is required', {}, 'login_required', false],
    ['turn/start', -32603, privateText, { codexErrorInfo: 'unauthorized' }, 'login_required', false],
    ['turn/start', -32603, privateText, { codexErrorInfo: 'usageLimitExceeded' }, 'quota_exhausted', false],
    ['turn/start', -32001, 'Server overloaded; retry later.', {}, 'engine_overloaded', true],
    [
      'turn/start',
      -32600,
      'Server is draining; retry after reconnecting',
      { reason: 'serverShuttingDown' },
      'engine_disconnected',
      true,
    ],
    ['turn/start', -32601, privateText, {}, 'unsupported_method', true],
    ['turn/start', -32602, privateText, {}, 'invalid_params', true],
  ];
  let id = 0;
  for (const [method, code, message, data, reason, rejected] of rows) {
    const pending = wire.request(method, resume);
    reply({ id: ++id, error: { code, message, data: { ...data, params: resume } } });
    const e = await fault(pending, method);
    assert.equal(e.rpcCode, code);
    assert.equal(e.reason, reason);
    assert.equal(e.sent, true);
    assert.equal(e.rejected, rejected);
    assert.equal(e.code, [-32601, -32602].includes(code) ? reason : 'engine_rpc_error');
  }
  wire.end();
});

test('unrecognized, malformed and quoted errors do not prove non-delivery', async () => {
  const { wire, reply } = channel();
  const busy = 'thread ' + threadId + ' already has an active writer';
  const rows: Dict[] = [
    { error: { code: -32600, message: 'user input: ' + busy } },
    {
      error: {
        code: -32600,
        message: 'You must sign in. Check permission denied and usageLimitExceeded',
        data: { input: busy, reason: privateText },
      },
    },
    { error: { code: -32603, message: busy } },
    {
      error: {
        code: -32603,
        message: 'required MCP servers failed to initialize: botmeld_1111111111111111: ' + privateText,
      },
    },
    { error: { code: -32001, message: privateText } },
    { error: { code: -32199, message: busy, data: { codexErrorInfo: 'usageLimitExceeded' } } },
    { error: { code: -32600, message: busy }, result: { accepted: true } },
    { error: { code: '-32600', message: busy } },
    { error: { code: -32600, message: busy }, jsonrpc: '1.0' },
    { error: { code: -32601 } },
    { error: { code: -32602, message: privateText }, params: {} },
  ];
  let id = 0;
  for (const row of rows) {
    const request = wire.request('thread/resume', resume);
    reply({ id: ++id, ...row });
    const e = await fault(request, 'thread/resume');
    assert.ok(e.sent && !e.rejected);
    assert.equal(e.reason, e.code);
  }
  wire.end();
});

test('timeouts, late responses, disconnects and a subsequent failed request keep separate send evidence', async () => {
  const { proc, wire, failures, reply } = channel();
  const timeout = await fault(wire.request('turn/start', {}, 5), 'turn/start');
  assert.equal(timeout.reason, 'engine_timeout');
  assert.equal(timeout.status, 504);
  assert.ok(timeout.sent && !timeout.rejected);
  const first = wire.request('turn/steer', {}),
    second = wire.request('account/read', {});
  reply({ id: 1, error: { code: -32602, message: privateText } });
  proc.emit('close');
  for (const e of [await fault(first, 'turn/steer'), await fault(second, 'account/read')]) {
    assert.ok(e.sent && !e.rejected);
    assert.equal(e.reason, 'engine_disconnected');
    assert.equal(e.rpcCode, undefined);
  }
  const closed = await fault(wire.request('turn/start', {}), 'turn/start');
  assert.ok(!closed.sent && !closed.rejected);
  assert.equal(closed.code, 'engine_disconnected');
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.constructor, Fault);
});

test('serialization, frame and queue limits precede transport writes', async () => {
  const { wire, proc } = channel();
  for (const params of [
    { input: privateText.repeat(150) },
    {
      toJSON() {
        throw new Error(privateText);
      },
    },
  ]) {
    const e = await fault(wire.request('turn/start', params), 'turn/start');
    assert.ok(!e.sent && !e.rejected);
  }
  assert.equal(proc.stdin.readableLength, 0);
  const outstanding = Array.from({ length: 128 }, () =>
    fault(wire.request('thread/read', {}), 'thread/read'),
  );
  const busy = await fault(wire.request('turn/start', {}), 'turn/start');
  assert.equal(busy.reason, 'engine_overloaded');
  assert.equal(busy.status, 503);
  assert.ok(!busy.sent && !busy.rejected);
  wire.end();
  for (const e of await Promise.all(outstanding))
    assert.ok(e.sent && !e.rejected && e.code === 'engine_closed');
});

test('a synchronous stdio error after attempting a write cannot certify refusal', async () => {
  const { wire, proc } = channel();
  proc.stdin.write = () => {
    throw new Error(privateText);
  };
  const e = await fault(wire.request('turn/start', { input: privateText }), 'turn/start');
  assert.equal(e.code, 'engine_pipe_error');
  assert.ok(e.sent && !e.rejected);
  await fault(wire.request('turn/start?token=' + privateText, {}), 'unknown');
  wire.end();
});

test('WebSocket preflight and synchronous send failures stay distinct and secret-free', async () => {
  const socket = Object.assign(new EventEmitter(), {
    OPEN: 1,
    readyState: 0,
    bufferedAmount: 0,
    send() {
      throw new Fault(privateText);
    },
    terminate() {},
  });
  const wire = new Wire(
    socket as unknown as WebSocket,
    () => {},
    () => {},
  );
  const closed = await fault(wire.request('thread/resume', resume), 'thread/resume');
  assert.ok(!closed.sent && !closed.rejected);
  socket.readyState = 1;
  const attempted = await fault(wire.request('thread/resume', resume), 'thread/resume');
  assert.ok(attempted.sent && !attempted.rejected);
  assert.equal(attempted.code, 'engine_pipe_error');
  wire.end();
});
