import assert from 'node:assert/strict';
import dns from 'node:dns';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import { delay, type Dict } from '../src/common.ts';
import { McpClient, validateEndpoint } from '../src/mcp-client.ts';
import { modern, publicAddress } from '../src/mcp-http.ts';

const spec = { url: 'https://mcp.test/api', token: 'test-credential/only' };
const signal = new AbortController().signal;
const init = { protocolVersion: '2025-06-18', capabilities: { tools: {} } };
const tool = { name: 'find', description: '搜索', inputSchema: { type: 'object' } };
const success = { content: [{ type: 'text', text: '完成' }] };
type Frame = { method: string; id?: number; params: Dict };
type Handler = (frame: Frame, req: IncomingMessage, res: ServerResponse) => void;

function json(res: ServerResponse, id: number | undefined, result: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

async function fixture(t: TestContext, handle: Handler, timeoutMs = 2000, deleted?: () => void) {
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    if (req.method === 'DELETE') {
      deleted?.();
      return res.writeHead(204).end();
    }
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/api');
    assert.equal(req.headers.authorization, 'Bearer ' + spec.token);
    assert.equal(req.headers.accept, 'application/json, text/event-stream');
    const frame = JSON.parse(body) as Frame;
    handle(frame, req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = new McpClient({ testLoopbackPort: address.port, timeoutMs });
  t.after(async () => {
    await client.close();
    server.closeAllConnections();
    server.close();
  });
  return client;
}

test('HTTPS MCP rejects URL credentials, IP tricks, private and non-unicast DNS answers', () => {
  assert.equal(validateEndpoint('https://EXAMPLE.org:443/mcp'), 'https://example.org/mcp');
  for (const url of [
    'http://mcp.test',
    'https://127.1',
    'https://0x7f000001',
    'https://2130706433',
    'https://[::ffff:127.0.0.1]/',
    'https://localhost',
    'https://box.local',
    'https://api.localhost.',
    'https://a:b@mcp.test',
    'https://mcp.test?token=x',
    'https://mcp.test#token',
    'https://mcp.test/%3Ftoken',
    'https://mcp.test\n',
    'https://mcp.test\\@example.org',
  ])
    assert.throws(() => validateEndpoint(url), { code: 'mcp_endpoint_invalid' }, url);
  for (const ip of [
    '0.0.0.0',
    '10.2.0.0',
    '100.99.1.1',
    '127.5.3.8',
    '169.254.169.254',
    '172.31.1.1',
    '192.168.0.1',
    '192.0.2.1',
    '198.18.10.9',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::ffff:10.0.0.1',
    'fe80::1',
    'fc00::2',
    '64:ff9b::7f00:1',
    '2001:db8::1',
    '2002::1',
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress('1.1.1.1'), true);
  assert.equal(publicAddress('2001:4860:4860::8888'), true);
});

test('TLS connector rejects an entire mixed DNS answer before opening a socket', async (t) => {
  let lookups = 0;
  t.mock.method(dns, 'lookup', (host: string, options: Dict, callback: (...args: unknown[]) => void) => {
    assert.equal(host, 'mixed.test');
    assert.equal(options.all, true);
    lookups++;
    callback(null, [
      { address: '1.1.1.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
  });
  const client = new McpClient();
  t.after(() => client.close());
  await assert.rejects(client.list({ url: 'https://mixed.test/example' }, signal), {
    code: 'mcp_endpoint_invalid',
  });
  assert.equal(lookups, 1);
});

test('legacy JSON + SSE, paginated catalog and credential/session echoes are bounded before return', async (t) => {
  let sessions = 0;
  const calls: string[] = [];
  const client = await fixture(t, ({ method, id, params }, req, res) => {
    if (method === 'initialize') {
      assert.equal(req.headers['mcp-session-id'], undefined);
      res.setHeader('Mcp-Session-Id', 'session-' + ++sessions);
      return json(res, id, init);
    }
    const session = req.headers['mcp-session-id'];
    assert.equal(typeof session, 'string');
    assert.equal(req.headers['mcp-protocol-version'], init.protocolVersion);
    if (method === 'notifications/initialized') return void res.writeHead(202).end();
    if (method === 'tools/list') {
      if (params.cursor === 'page2') return json(res, id, { tools: [{ ...tool, name: 'post' }] });
      return json(res, id, {
        tools: [
          {
            ...tool,
            description: '搜索 ' + spec.token,
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: { q: { description: String(session) } } },
          },
        ],
        nextCursor: 'page2',
      });
    }
    assert.equal(method, 'tools/call');
    assert.equal(params.name, 'find');
    assert.deepEqual(params.arguments, { q: 'test' });
    calls.push(String(session));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(
      ': hello\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n',
    );
    const content = [{ type: 'text', text: '完成 ' + session + ' ' + spec.token + '。'.repeat(4000) }];
    const event = Buffer.from(
      'data: {"jsonrpc":"2.0",\r\ndata: "id":' +
        id +
        ',"result":' +
        JSON.stringify({ content }) +
        '}\r\n\r\n',
    );
    const split = event.indexOf('完') + 1;
    res.write(event.subarray(0, split));
    setImmediate(() => res.write(event.subarray(split))); // Leave stream open.
  });
  const tools = await client.list(spec, signal);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['find', 'post'],
  );
  assert.equal(tools[0]?.readOnly, true);
  assert.equal(JSON.stringify(tools).includes(spec.token), false);
  assert.equal(JSON.stringify(tools).includes('session-1'), false);
  for (const identity of ['first', 'first', 'second']) {
    const result = await client.call(spec, 'find', { q: 'test' }, identity, signal);
    assert.ok(result.truncated && !result.isError);
    assert.match(result.text, /^完成 \[redacted\] \[redacted\]/);
    assert.ok(Buffer.byteLength(result.text) <= 8192 && !result.text.includes('�'));
  }
  assert.deepEqual(calls, ['session-2', 'session-2', 'session-3']);
});

test('modern discovery negotiates per-request metadata and excludes inputs mirrored into HTTP headers', async (t) => {
  const client = await fixture(t, ({ method, id, params }, req, res) => {
    if (method === 'initialize') return void res.writeHead(400).end();
    assert.equal(req.headers['mcp-protocol-version'], modern);
    assert.equal(req.headers['mcp-method'], method);
    assert.equal((params._meta as Dict)['io.modelcontextprotocol/protocolVersion'], modern);
    if (method === 'server/discover') return json(res, id, { capabilities: init.capabilities });
    if (method === 'tools/list')
      return json(res, id, {
        tools: [
          tool,
          {
            ...tool,
            name: 'unsafe',
            inputSchema: { properties: { q: { 'x-mcp-header': 'Q' } } },
          },
        ],
      });
    assert.equal(req.headers['mcp-name'], 'find');
    json(res, id, { structuredContent: { item: 'example' } });
  });
  assert.deepEqual(await client.list(spec, signal), [tool]);
  const result = await client.call(spec, 'find', {}, 'one', signal);
  assert.equal(result.text, '{"item":"example"}');
});

test('catalog rejects repeated cursors, ambiguous names, mismatched IDs and oversize input', async (t) => {
  let mode = '';
  const client = await fixture(t, ({ method, id }, _req, res) => {
    if (method === 'initialize') return json(res, id, init);
    if (method === 'notifications/initialized') return void res.writeHead(202).end();
    if (mode === 'cursor') return json(res, id, { tools: [], nextCursor: 'same' });
    if (mode === 'duplicates') return json(res, id, { tools: [tool, tool] });
    if (mode === 'id') return json(res, 999, { tools: [] });
    if (mode === 'name') return json(res, id, { tools: [{ ...tool, name: 'forbidden\nheader' }] });
    if (mode === 'large') return json(res, id, { tools: [], padding: 'e'.repeat(4 * 1024 * 1024) });
  });
  for (mode of ['cursor', 'duplicates', 'id', 'name', 'large'])
    await assert.rejects(client.list(spec, signal), {
      code: mode === 'large' ? 'mcp_too_large' : 'mcp_protocol',
    });
});

test('classifies setup failures without returning upstream diagnostics or following redirects', async (t) => {
  let status = 401;
  const client = await fixture(
    t,
    (_, _req, res) => {
      if (status === 0) return;
      res.writeHead(status, { Location: '/private' }).end(spec.token);
    },
    180,
  );
  for (const [value, code] of [
    [401, 'mcp_auth'],
    [403, 'mcp_forbidden'],
    [429, 'mcp_rate_limited'],
    [302, 'mcp_unavailable'],
    [503, 'mcp_unavailable'],
    [0, 'mcp_timeout'],
  ] as const) {
    status = value;
    await assert.rejects(client.list(spec, signal), { code, message: code });
  }
  await assert.rejects(client.list({ ...spec, token: 'broken\r\nheader' }, signal), { code: 'mcp_auth' });
});

test('never replays a timed-out or disconnected tool, reconnects on the next explicit call', async (t) => {
  let calls = 0;
  let starts = 0;
  const client = await fixture(
    t,
    ({ method, id }, _req, res) => {
      if (method === 'initialize') {
        starts++;
        return json(res, id, init);
      }
      if (method !== 'tools/call') return void res.writeHead(202).end();
      if (++calls === 1) return void res.destroy();
      if (calls === 2) return;
      json(res, id, success);
    },
    200,
  );
  const call = () => client.call(spec, 'find', {}, 'one', signal);
  await assert.rejects(call(), { code: 'mcp_uncertain' });
  assert.equal(calls, 1);
  await assert.rejects(call(), { code: 'mcp_uncertain' });
  assert.equal(calls, 2);
  assert.equal((await call()).text, '完成');
  assert.equal(starts, 3);
});

test('cancellation and revocation interrupt active sessions and prevent concurrent reuse', async (t) => {
  let calls = 0;
  const cancelled: unknown[] = [];
  let active = Promise.withResolvers<void>();
  const client = await fixture(t, ({ method, id, params }, _req, res) => {
    if (method === 'initialize') return json(res, id, init);
    if (method === 'notifications/cancelled') cancelled.push(params.requestId);
    if (method !== 'tools/call') return void res.writeHead(202).end();
    calls++;
    active.resolve();
  });
  const controller = new AbortController();
  const pending = client.call(spec, 'find', {}, 'one', controller.signal);
  await active.promise;
  await assert.rejects(client.call(spec, 'find', {}, 'one', signal), { code: 'mcp_busy' });
  controller.abort(new Error(spec.token));
  await assert.rejects(pending, { code: 'mcp_cancelled', message: 'mcp_cancelled' });
  await assert.rejects(client.call(spec, 'find', {}, 'one', controller.signal), { code: 'mcp_cancelled' });
  active = Promise.withResolvers<void>();
  const revoked = client.call(spec, 'find', {}, 'one', signal);
  await active.promise;
  client.invalidate(spec.url);
  await assert.rejects(revoked, { code: 'mcp_cancelled' });
  assert.equal(calls, 2);
  await client.close();
  assert.deepEqual(cancelled, [2]);
});

test('stdio uses operator launches only, isolates identities, reuses then reaps idle children', async (t) => {
  const program = `
    import {createInterface} from 'node:readline';
    let count = 0;
    for await (const line of createInterface({input:process.stdin})) {
      const {id, method} = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === 'initialize' ? ${JSON.stringify(init)} :
        method === 'tools/list' ? {tools:[${JSON.stringify(tool)}]} :
        {content:[{type:'text',text:JSON.stringify([process.pid, ++count, Object.keys(process.env)])}]};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    }
  `;
  const client = new McpClient({
    idleMs: 150,
    stdio: {
      trusted: {
        command: process.execPath,
        args: ['--input-type=module', '-e', program],
        cwd: import.meta.dirname,
      },
      relative: { command: 'node', cwd: import.meta.dirname },
    },
  });
  t.after(() => client.close());
  for (const name of ['unknown', 'relative', 'constructor', 'trusted?run=other', 'trusted/foo'])
    assert.throws(() => client.validate('stdio://' + name), { code: 'mcp_endpoint_invalid' });
  const local = { url: 'stdio://trusted' };
  await assert.rejects(client.list({ ...local, token: spec.token }, signal), { code: 'mcp_auth' });
  assert.deepEqual(await client.list(local, signal), [tool]);
  const call = async (key: string) => JSON.parse((await client.call(local, 'find', {}, key, signal)).text);
  const [first, count, env] = await call('a');
  assert.equal(count, 1);
  assert.deepEqual(env, ['PATH']);
  assert.deepEqual(await call('a'), [first, 2, env]);
  assert.notEqual((await call('b'))[0], first);
  await delay(350);
  assert.throws(() => process.kill(first, 0), { code: 'ESRCH' });
  assert.notEqual((await call('a'))[0], first);
  await client.close();
  await assert.rejects(call('a'), { code: 'mcp_cancelled' });
});

test('expired session restarts only discovery, leaving tool execution under caller control', async (t) => {
  let starts = 0,
    pages = 0,
    calls = 0;
  const client = await fixture(t, ({ method, id, params }, req, res) => {
    if (method === 'initialize') {
      assert.equal(req.headers['mcp-session-id'], undefined);
      res.setHeader('Mcp-Session-Id', 'expiring-' + ++starts);
      return json(res, id, init);
    }
    if (method === 'notifications/initialized') return void res.writeHead(202).end();
    if (method === 'tools/list') {
      pages++;
      if (pages === 1) return json(res, id, { tools: [tool], nextCursor: 'previous' });
      if (pages === 2) return void res.writeHead(404).end();
      assert.equal(params.cursor, undefined);
      return json(res, id, { tools: [tool] });
    }
    if (++calls === 1) return void res.writeHead(404).end();
    json(res, id, success);
  });
  assert.deepEqual(await client.list(spec, signal), [tool]);
  assert.equal(pages, 3);
  assert.equal(starts, 2);
  await assert.rejects(client.call(spec, 'find', {}, 'a', signal), { code: 'mcp_unavailable' });
  assert.equal(calls, 1);
  assert.equal((await client.call(spec, 'find', {}, 'a', signal)).text, '完成');
  assert.equal(starts, 4);
});

test('provider errors stay bounded and explicit rejections do not leak raw diagnostics', async (t) => {
  let calls = 0;
  const client = await fixture(t, ({ method, id }, _req, res) => {
    if (method === 'initialize') return json(res, id, init);
    if (method !== 'tools/call') return void res.writeHead(202).end();
    if (++calls === 1)
      return json(res, id, {
        isError: true,
        content: [{ type: 'text', text: 'Denied: ' + encodeURIComponent(spec.token) }],
        _meta: { secret: spec.token },
      });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: spec.token } }));
  });
  assert.deepEqual(await client.call(spec, 'find', {}, 'a', signal), {
    isError: true,
    problem: 'upstream',
    text: 'Denied: [redacted]',
    truncated: false,
  });
  await assert.rejects(client.call(spec, 'find', {}, 'a', signal), { code: 'mcp_rpc', message: 'mcp_rpc' });
  assert.equal(calls, 2);
});

test('revocation closes local transport without sending further authenticated requests', async (t) => {
  const active = Promise.withResolvers<void>();
  const methods: string[] = [];
  const client = await fixture(
    t,
    ({ method, id }, _, res) => {
      methods.push(method);
      if (method === 'initialize') {
        res.setHeader('Mcp-Session-Id', 'held-open');
        return json(res, id, init);
      }
      if (method !== 'tools/call') return void res.writeHead(202).end();
      active.resolve();
    },
    2000,
    () => methods.push('DELETE'),
  );
  const call = client.call(spec, 'find', {}, 'a', signal);
  await active.promise;
  client.invalidate(spec.url);
  await assert.rejects(call, { code: 'mcp_cancelled' });
  await client.close();
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/call']);
});
