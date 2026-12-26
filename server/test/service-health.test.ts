import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { outcome } from '../src/service-outcome.ts';
import { ManagedTools } from '../src/managed-tools.ts';
import { checkSpeech } from '../src/speech/doubao.ts';
import { speechAllowance, tikHubAccount, volcBalance } from '../src/monitors/accounts.ts';
import { SpeechService } from '../src/speech/service.ts';
import { team } from './team.ts';
import { connected, request } from './connected.ts';
import { administrator } from '../src/devices.ts';
import type { Monitors } from '../src/monitors/service.ts';
import { until } from './util.ts';

const url = 'https://mcp.tikhub.io/twitter/mcp';

test('speech allowance combines active hourly packs only and never queries daily history', async t => {
  const auth = { accessKey: 'fixture', secretKey: randomBytes(16).toString('hex') };
  const signal = AbortSignal.timeout(4000);
  const resource = 'volc.seedasr.sauc.duration';
  const pack = { ResourceID: resource, PackType:'prepaid', State:'active', Alias:'private',
    Harvest: { Unit:'小时', ResourceID:resource, CropType:'audio_duration', PurchasedAmount:20, CurrentUsage:1.75 } };
  let mode = 'normal';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (dest: string, opts: RequestInit) => {
    const url = new URL(dest);
    calls.push(url.searchParams.get('Action')!);
    assert.equal(url.origin, 'https://open.volcengineapi.com');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'POST');
    assert.match((opts.headers as Record<string,string>).Authorization!, /cn-beijing\/speech_saas_prod\/request/);
    const body = JSON.parse(String(opts.body));
    assert.equal(body.ProjectName,'speech-project');
    assert.equal(url.searchParams.get('Version'),'2025-05-20');
    assert.deepEqual(body.ResourceIDs,[resource]);
    assert.deepEqual(body.Types,['prepaid']);
    if (mode === 'timeout') throw new Error('timeout');
    if (mode === 'denied') return new Response(null,{ status:403 });
    if (mode === 'none') return Response.json({ Result:{ Packs:[], PageNumber:1, TotalCount:0 } });
    if (mode === 'free' || mode === 'mixed') return Response.json({ Result:{ TotalCount:1, PageNumber:1,
      TotalHarvests: mode === 'mixed' ? [{ ...pack.Harvest, GivenPurchasedAmount:5, GivenCurrentUsage:1 }] : [],
      Packs:[mode === 'free'
        ? { ...pack, Expires:'-', Code:'Free_API_Package_demo', ConfigurationCode:'Free_API_Package_demo' }
        : { ...pack, Expires:'2030-01-01T00:00:00Z' }] } });
    const next = { ...pack, Harvest:{ ...pack.Harvest, Unit:mode === 'wrong' ? '字数':'小时' } };
    return Response.json({ Result:{ TotalCount:3, PageNumber:body.PageNumber, TotalHarvests:[pack.Harvest],
      Packs:body.PageNumber === 1 ? [pack, { ...pack, State:'expired' }] : [next] } });
  });
  const read = () => speechAllowance(auth,'speech-project',signal);
  assert.deepEqual(await speechAllowance(undefined,'speech-project',signal), {state:'unconfigured'});
  assert.equal(calls.length,0);
  assert.deepEqual(await read(), {state:'verified', totalHours:40, usedHours:3.5});
  assert.deepEqual(calls,['ResourcePacksStatus','ResourcePacksStatus']);
  mode = 'free';
  assert.deepEqual(await read(), {state:'verified', totalHours:20, usedHours:1.75, free:{totalHours:20, usedHours:1.75}});
  mode = 'mixed';
  assert.deepEqual(await read(), {state:'verified', totalHours:20, usedHours:1.75, free:{totalHours:5, usedHours:1},
    expiresAt:Date.parse('2030-01-01T00:00:00Z')});
  for (mode of ['wrong','timeout','none','denied'])
    assert.deepEqual(await read(), {state:mode === 'wrong' || mode === 'timeout' ? 'failed' : mode});
});

test('voice bill is instance scoped, shared across probes and refreshed on demand or at a Shanghai month boundary', async t => {
  const { app } = team(t);
  const billing = { accessKey:'fixture', secretKey:randomBytes(16).toString('hex') };
  const s = new SpeechService(app.devices, app.work.ledger, { billing });
  t.after(() => s.close());
  let now = Date.parse('2026-11-30T15:00:00Z');
  t.mock.method(Date, 'now', () => now);
  let calls = 0, mode = 'ok';
  t.mock.method(globalThis, 'fetch', async (dest:string, opts:RequestInit) => {
    const u = new URL(dest);
    const data = JSON.parse(String(opts.body));
    assert.equal(u.origin,'https://open.volcengineapi.com');
    if (u.searchParams.get('Action') === 'ServiceStatus') {
      assert.equal(data.ProjectName,'default');
      return Response.json({Result:{ ResourceID:data.ResourceID, InstanceNumber:'test-instance', Status:'active',
        QuotaResource:{Name:'concurrency',Limit:'50'} }});
    }
    calls++;
    assert.equal(u.searchParams.get('Action'),'ListBillDetail');
    assert.equal(data.InstanceNo,'test-instance');
    assert.deepEqual(data.Project,['default']);
    assert.match((opts.headers as Record<string,string>).Authorization!, /cn-beijing\/billing\/request/);
    if (mode === 'denied') return new Response(null, {status:403});
    return Response.json({Result:{Total:mode === 'partial' ? 2 : 1,List:[{
      InstanceNo:mode === 'other' ? 'elsewhere' : data.InstanceNo, BillPeriod:data.BillPeriod,
      BillingMode:'按量计费', PriceUnit:'小时', Price:'1.00', Currency:'CNY', PayableAmount:'0.00',
    }]}});
  });
  const [plan] = await Promise.all([s.plan(),s.plan(true)]);
  assert.deepEqual(plan,{month:'2026-11',checkedAt:now,concurrency:50,hourlyPrice:1,payable:0});
  now += 300_000;
  await s.plan();
  assert.equal(calls,1);
  await s.plan(true);
  assert.equal(calls,2);
  now += 3600_000;
  assert.equal((await s.plan())?.month,'2026-12');
  now += 86400_000;
  await s.plan();
  assert.equal(calls,4);
  for (mode of ['other','partial','denied']) {
    now += 6000;
    assert.deepEqual(await s.plan(true),{month:'2026-12',checkedAt:now,concurrency:50});
  }
});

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
  let checks = 0;
  m.speechProbe = async () => {
    checks++;
    return {
      kind: 'service',
      provider: 'doubao',
      state: 'verified',
      billing: { state: 'verified', available: 123.4 },
      speechPack: { state: 'verified', totalHours: 20, usedHours: 1.75 },
      speechPlan: { month:'2026-12', checkedAt:Date.now(), payable:0 },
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
  assert.match(JSON.stringify((await get()).items[1]), /"usedHours":1.75/);
  assert.doesNotMatch(JSON.stringify((await get(viewer)).items[1]), /billing|123\.4|speechPack|speechPlan/);
  const saved = (await get()).items[1]!;
  const refresh = { kind:'refreshBill', target:saved.id, revision:saved.revision };
  await assert.rejects(request(viewer, '/monitors', refresh), /device_admin_required/);
  await m.refreshSpeechBill(administrator, refresh, async () => ({month:'2026-12',checkedAt:Date.now(),payable:1}));
  assert.match(JSON.stringify((await get()).items[1]), /"payable":1/);
  assert.equal(checks, 1);
  m.invalidate('doubao');
  m.speechProbe = async () => ({ kind: 'service', provider: 'doubao', state: 'auth' });
  await until(() => m.page(administrator).items[1]?.issue === 'service');
});
