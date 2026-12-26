import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { outcome } from '../src/service-outcome.ts';
import { ManagedTools } from '../src/managed-tools.ts';
import { checkSpeech } from '../src/speech/doubao.ts';
import { tikHubAccount, volcBalance } from '../src/monitors/accounts.ts';
import { connected, request } from './connected.ts';
import { administrator } from '../src/devices.ts';
import type { Monitors } from '../src/monitors/service.ts';
import { until } from './util.ts';

const url = 'https://mcp.tikhub.io/twitter/mcp';
test('top-level error envelopes, scoped platform rules, and empty data', () => {
  for (const [status, issue] of [
    [400, 'request'],
    [401, 'auth'],
    [402, 'quota'],
    [403, 'denied'],
    [429, 'limited'],
    [503, 'upstream'],
  ] as const) {
    assert.deepEqual(outcome(url, JSON.stringify({ status, error: 'unauthorized' }), false), {
      httpStatus: status,
      problem: issue,
    });
    assert.deepEqual(outcome(url, { code: status }, false), { httpStatus: status, problem: issue });
  }
  assert.deepEqual(outcome(url, { code: 200, data: { trends: [] } }, false), { empty: true });
  assert.deepEqual(outcome(url, { code: 200, data: { status: 403, error: true } }, false), {});
  assert.deepEqual(outcome('https://example.org/mcp', { code: 400 }, false), {});
  assert.deepEqual(outcome(url, 'a post says HTTP 403', false), {});
});
test('managed ACP refuses incomplete calls before dispatch and preserves idempotency aliases', async () => {
  const seen: unknown[] = [];
  const tools = new ManagedTools(
    {
      cwd: '/tmp',
      instructions: '',
      approvals: false,
      policy: { apps: false, write: false, web: false, subagents: false, memory: false, extensions: [] },
      tools: [
        {
          name: 'tool_call',
          description: 'test',
          inputSchema: {},
          run: async (args) => {
            seen.push(args);
            return 'ok';
          },
        },
      ],
    },
    () => 'turn',
    () => {},
  );
  const call = (args: Record<string, unknown>) =>
    new Promise<string>((resolve) => tools.call('tool_call', args, (_, reply) => resolve(reply)));
  const args = { toolId: 'fixture:read', version: 3, arguments: {} };
  for (const v of [
    args,
    { ...args, version: undefined, key: 'a' },
    { ...args, key: 'x', idempotencyKey: 'y' },
  ]) {
    assert.match(await call(v), /Not dispatched.*toolId.*version.*key.*arguments/);
  }
  assert.equal(seen.length, 0);
  assert.equal(await call({ ...args, idempotencyKey: 'a' }), 'ok');
  assert.deepEqual(seen, [{ ...args, key: 'a' }]);
  tools.end();
});
test('no credentials, raw profile or audio go into health readings', async (t) => {
  const key = randomBytes(15).toString('hex');
  const signal = AbortSignal.timeout(4000);
  t.mock.method(globalThis, 'fetch', async (dest: string, opts: RequestInit) => {
    assert.equal(opts.redirect, 'error');
    if (new URL(dest).hostname === 'api.tikhub.io') {
      assert.equal((opts.headers as Record<string, string>).Authorization, 'Bearer ' + key);
      return Response.json({ code: 200, user_data: { email: 'secret', balance: 0, free_credit: 1.25 } });
    }
    assert.equal(new URL(dest).searchParams.get('Action'), 'QueryBalanceAcct');
    assert.match((opts.headers as Record<string, string>).Authorization!, /cn-beijing\/billing\/request/);
    return Response.json({ Result: { AvailableBalance: '12.35', AccountID: 'private',
      CashBalance: '13.45', ArrearsBalance: '0', FreezeAmount: '1.10', CreditLimit: 'invalid' } });
  });
  assert.deepEqual(await tikHubAccount(key, signal), {
    state: 'verified',
    account: { balance: 0, freeCredit: 1.25 },
  });
  assert.deepEqual(await volcBalance(undefined, signal), { state: 'unconfigured' });
  assert.deepEqual(await volcBalance({ accessKey: 'fixture', secretKey: key }, signal), {
    state: 'verified',
    available: 12.35,
    cash: 13.45, arrears: 0, frozen: 1.1,
  });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const frames: string[] = [];
  server.on('connection', (socket) =>
    socket.on('message', (b) => {
      frames.push(b.toString());
      socket.send(JSON.stringify({ type: 'session.created' }));
    }),
  );
  assert.equal(
    await checkSpeech(() => new WebSocket('ws://127.0.0.1:' + address.port), key, 'medium', signal),
    'verified',
  );
  assert.equal(frames.length, 1);
  assert.doesNotMatch(frames[0]!, /keywords|audio_buffer/);
});
test('health negotiation shields old clients and hides account details from non-managers', async (t) => {
  const s = await connected(t, Date.now, [
    { kind: 'service', id: 'speech', provider: 'doubao', name: 'Speech' },
    { kind: 'service', id: 'code', provider: 'github', name: 'GitHub' },
  ]);
  t.after(() => s.server.close());
  const viewer = (await s.pair('ios')).c;
  const get = (c = s.admin) => request<ReturnType<Monitors['page']>>(c, '/monitors?services=1');
  const m = s.app.monitors;
  m.lastDictation = () => ({ at: Date.now(), durationMs: 4200 });
  let checks = 0;
  m.speechProbe = async () => {
    checks++;
    return {
      kind: 'service',
      provider: 'doubao',
      state: 'verified',
      billing: { state: 'verified', available: 123.4 },
    };
  };
  const p = await get(),
    target = p.items[1]!;
  assert.equal((await request<typeof p>(s.admin, '/monitors')).items.length, 1);
  const settings = {
    target: target.id,
    kind: 'save',
    revision: target.revision,
    interval: 300,
    notify: true,
    paused: false,
  };
  assert.deepEqual(target.intervals, [300, 900, 3600, 86400]);
  assert.deepEqual(p.items[2]!.intervals, [300, 900, 3600]);
  assert.throws(() => m.command(administrator, { ...settings, interval: 15, id: 'bad' }));
  m.command(administrator, { ...settings, id: 'valid' });
  await until(() => m.page(administrator).items[1]?.reading);
  assert.match(JSON.stringify((await get()).items[1]), /123\.4/);
  assert.match(JSON.stringify((await get()).items[1]), /"durationMs":4200/);
  assert.doesNotMatch(JSON.stringify((await get(viewer)).items[1]), /billing|123\.4|lastDictation/);
  assert.equal(checks, 1);
  m.invalidate('doubao');
  m.speechProbe = async () => ({ kind: 'service', provider: 'doubao', state: 'auth' });
  await until(() => m.page(administrator).items[1]?.issue === 'service');
});
