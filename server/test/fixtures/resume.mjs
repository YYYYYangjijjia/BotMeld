// Minimal app-server double. It launches the actual private relay and exchanges
// MCP frames with it. The ordinary Codex peer is deliberately unchanged.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

let threadId, server, relay, info, tools, turnId;
let serial = 0;
const pending = new Map();
const output = (event) => console.log(JSON.stringify(event));
const event = (method, data) => output({ method, params: { threadId, turnId, ...data } });
function rpc(method, params = {}) {
  const id = ++serial;
  const result = Promise.withResolvers();
  pending.set(id, result.resolve);
  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return result.promise;
}
async function mount(config) {
  const keys = Object.keys(config);
  assert.equal(keys.length, 1);
  const key = keys[0],
    spec = config[key];
  assert.match(key, /^mcp_servers\.botmeld_[a-f0-9]+$/);
  server = key.slice('mcp_servers.'.length);
  const { BOTMELD_PIPE: path, BOTMELD_ONCE: nonce } = spec.env;
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.ok(!JSON.stringify(spec.args).includes(nonce));
  // Even knowing the temporary nonce, this process is the host itself,
  // not one of its MCP children. It must not be able to occupy the channel.
  const other = connect(path);
  other.write(JSON.stringify({ pid: process.pid, nonce }) + '\n');
  await once(other, 'close');
  relay = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env });
  assert.ok(!readFileSync('/proc/' + relay.pid + '/cmdline').includes(nonce));
  createInterface({ input: relay.stdout }).on('line', (line) => {
    const { id, result } = JSON.parse(line);
    pending.get(id)?.(result);
    pending.delete(id);
  });
  info = (await rpc('initialize', { protocolVersion: '2025-06-18' })).serverInfo;
  tools = Object.fromEntries((await rpc('tools/list')).tools.map((t) => [t.name, t]));
  assert.ok(!existsSync(dirname(path)));
}

async function turn(mode, id) {
  turnId = 'turn' + ++serial;
  event('turn/started', { turn: { id: turnId } });
  output({ id, result: { turn: { id: turnId } } });
  let text = '';
  if (mode === 'disconnect') return relay.kill();
  if (mode === 'alias') text = server;
  else if (mode === 'list')
    text = Object.keys(tools ?? {})
      .sort()
      .join();
  else {
    const tool =
      mode === 'ask'
        ? 'botmeld_ask'
        : mode === 'consult'
          ? 'botmeld_consult'
          : mode === 'duplicate'
            ? 'old'
            : 'memory_index';
    const args = tool.startsWith('botmeld_') ? { question: 'Which?', options: ['A', 'B'] } : { mode };
    const item = {
      type: 'mcpToolCall',
      id: 'call' + id,
      server,
      tool,
      arguments: args,
      status: 'inProgress',
    };
    const request = {
      name: tool,
      arguments: mode === 'mismatch' ? { mode: 'wrong' } : args,
      _meta: {
        threadId: mode === 'helper' ? 'other' : threadId,
        callId: item.id,
        'x-codex-turn-metadata': { thread_id: threadId, turn_id: mode === 'stale' ? 'old' : turnId },
      },
    };
    if (mode !== 'socket-first') event('item/started', { item });
    const call = rpc('tools/call', request);
    if (mode === 'socket-first') setTimeout(() => event('item/started', { item }), 30);
    const response = await call;
    if (mode === 'slow') return;
    text = response.content[0].text;
    if (mode === 'replay') text += '|' + (await rpc('tools/call', request)).content[0].text;
    event('item/completed', { item: { ...item, status: 'completed' } });
  }
  event('item/completed', { item: { id: 'message', type: 'agentMessage', text } });
  event('turn/completed', { turn: { id: turnId, status: 'completed' } });
}
const input = createInterface({ input: process.stdin });
input.on('close', () => relay?.stdin.end());
input.on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const ok = (result = {}) => output({ id, result });
  switch (method) {
    case 'initialize':
      return ok();
    case 'account/read':
      return ok({ account: { type: 'chatgpt', email: 'fixture@example.invalid' } });
    case 'thread/inject_items':
      assert.equal(params.threadId, threadId);
      return ok();
    case 'thread/read':
      return output({ id, error: { code: -32601, message: 'unsupported' } });
    case 'thread/start':
    case 'thread/resume':
      threadId = params.threadId ?? 'fresh';
      if (params.dynamicTools?.some(t => t.name === 'botmeld_tool_search')) {
        const search = params.dynamicTools.find(t => t.name === 'botmeld_tool_search');
        assert.equal(search.description, 'Use botmeld_tool_search');
        assert.equal(search.inputSchema.properties.query.description, 'from botmeld_tool_search');
        assert.deepEqual(search.inputSchema.properties.query.enum, ['tool_search']);
        assert.match(params.developerInstructions, /Test profile: tool_search$/);
      }
      if (method === 'thread/start') assert.equal(params.config, undefined);
      else assert.equal(params.dynamicTools, undefined);
      if (params.config) {
        assert.equal(params.excludeTurns, true);
        await mount(params.config);
      }
      return ok({ thread: { id: threadId }, model: 'fixture' });
    case 'mcpServerStatus/list':
      assert.equal(params.threadId, threadId);
      assert.equal(params.serverName, server);
      return ok({
        data: [
          {
            name: server,
            runtimeStatus: 'connected',
            tools,
            serverInfo: threadId === 'forged' ? { ...info, version: 'wrong' } : info,
          },
        ],
      });
    case 'turn/start':
      return turn(params.input[0].text, id);
    case 'turn/interrupt':
      ok();
      return event('turn/completed', { turn: { id: turnId, status: 'interrupted' } });
    default:
      throw new Error('unexpected RPC');
  }
});
