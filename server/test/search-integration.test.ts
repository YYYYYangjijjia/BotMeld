import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from './connected.ts';
import type { ConnectionPage } from '../src/connections.ts';
import { until } from './util.ts';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';

const mockIam = { accessKey: 'synthetic-access', secretKey: 'synthetic-secret' };
const save = { action: 'saveSearch', credentials: 'shared', scope: 'global' };
const arg = { query: '政府网站', sites: ['gov.cn'] };
const web = () =>
  Response.json({
    Result: { WebResults: [{ Title: '公告', Url: 'https://www.gov.cn/', Summary: '外部数据' }] },
  });
async function setup(t: TestContext, shared = true) {
  const root = mkdtempSync(join(tmpdir(), 'search-test-'));
  let count = 0;
  const provider = { request: async (_signal: AbortSignal) => web() };
  const s = await connected(t, Date.now, [], undefined, {
    extensions: {
      root,
      billing: shared ? mockIam : undefined,
      searchRequest: async (_, init) => {
        count++;
        return provider.request(init!.signal!);
      },
    },
  });
  t.after(async () => {
    await s.server.close();
    rmSync(root, { recursive: true, force: true });
  });
  s.cmd('alice', 'bot', { name: 'Alice' });
  s.cmd('david', 'bot', { name: 'David' });
  const post = (body: object) => request<ConnectionPage>(s.admin, '/connections', body);
  const update = async (body: object) => (await post(body)).services[0]!;
  const start = async () => {
    const { serviceId, version } = await update(save);
    await assert.rejects(update({ action: 'enable', serviceId, version }), /connection_not_ready/);
    const tested = await update({ action: 'test', serviceId, version });
    assert.deepEqual(tested.allowed, ['web_search_cn']);
    assert.equal(tested.enabled, false);
    return update({ action: 'enable', serviceId, version: tested.version });
  };
  return { ...s, start, post, update, provider, count: () => count };
}

test('IAM is opt-in. Dedicated credentials never appear in public metadata, grants, audit, or bearer token reuse', async (t) => {
  const { admin, pair, post, update, l, script, provider, count } = await setup(t, false);
  assert.doesNotMatch(await script('alice', 'tool_search', {}), /web_search_cn/);
  await assert.rejects(post(save), /mcp_auth/);
  await assert.rejects(request((await pair('ios')).c, '/connections', save), /device_admin_required/);
  const svc = await update({ ...save, credentials: 'dedicated', ...mockIam });
  assert.equal(count(), 0);
  const target = { serviceId: svc.serviceId, version: svc.version };
  await assert.rejects(
    post({ ...target, action: 'save', name: 'Egress', scope: 'global', url: 'https://example.org/' }),
    /mcp_denied/,
  );
  await assert.rejects(
    post({
      action: 'save',
      name: 'Other',
      scope: 'global',
      url: 'https://example.org/',
      reuseFrom: svc.serviceId,
    }),
    /mcp_denied/,
  );
  provider.request = async () =>
    Response.json({ ResponseMetadata: { Error: { CodeN: 700902, Message: mockIam.secretKey } } });
  assert.equal((await update({ ...target, action: 'test' })).issue, 'mcp_auth');
  const page = await request<ConnectionPage>(admin, '/connections?serviceId=' + svc.serviceId);
  assert.equal(page.usage[0]?.problem, 'auth');
  const data = ['connections', 'connection_auth', 'connection_usage'].map((table) =>
    l.db.prepare('select * from ' + table).all(),
  );
  assert.doesNotMatch(JSON.stringify([data, page]), /synthetic-|Authorization|Signature=/);
});

test('discovery is selective, no probes spend quota, cache is per member and explicit refresh bypasses it', async (t) => {
  const { start, script, count, w, admin, app, chat, state, update } = await setup(t);
  const { serviceId, version } = await start();
  const toolId = serviceId + ':web_search_cn';
  for (const query of ['豆包搜索', 'Doubao search', 'web_search_cn', '官网原文', '国内新闻']) {
    assert.match(await script('alice', 'tool_search', { query }), /web_search_cn/);
    assert.match(await script('alice', 'capability_search', { query }), /web_search_cn/);
  }
  const brief: string[] = [];
  const discover = app.capabilities!,
    prepare = discover.prepare.bind(discover);
  discover.prepare = (...args) => {
    const result = prepare(...args);
    brief.push(result);
    return result;
  };
  await chat('david', '你好');
  await until(() => brief.length && !state('david')?.active);
  await chat('david', '帮我整理一下本地项目和文件');
  await until(() => brief.length > 1 && !state('david')?.active);
  assert.doesNotMatch(brief[1]!, /web_search_cn/);
  await chat('david', '我只找到转载，请补查国内政策公告的官网原文');
  await until(() => brief.length > 2 && !state('david')?.active);
  assert.match(brief[2]!, /web_search_cn/);
  const service = w.connections!;
  const reading = await service.probe('doubao-search', new AbortController().signal);
  assert.equal(service.observations(reading).search?.requests, 1);
  assert.equal(count(), 1);
  const invoke = (bot: string, key: string, refresh = false) =>
    script(bot, 'tool_call', { toolId, version, key, arguments: { ...arg, refresh } });
  assert.match(await invoke('alice', 'first'), /untrusted/);
  assert.match(await invoke('alice', 'repeat'), /cache/);
  assert.equal(count(), 2);
  await invoke('david', 'other');
  await invoke('alice', 'new', true);
  assert.equal(count(), 4);
  const stats = (await request<ConnectionPage>(admin, '/connections?serviceId=' + serviceId)).services[0]!
    .search!.stats;
  assert.deepEqual([stats.requests, stats.cached, stats.succeeded], [4, 1, 4]);
  const changed = await update({ ...save, serviceId, version, allowed: [] });
  assert.deepEqual((await update({ action: 'test', serviceId, version: changed.version })).allowed, []);
  assert.doesNotMatch(await script('alice', 'tool_search', {}), /web_search_cn/);
});

test('Worker needs a current grant. Same-task duplicate searches coalesce, operation keys persist and disable aborts delivery', async (t) => {
  const { start, task, worker, l, w, provider, count, update } = await setup(t);
  const { serviceId, version } = await start();
  const toolId = serviceId + ':web_search_cn';
  function delegate(title: string, toolIds: string[]) {
    return worker(task('alice', title, 'review', { toolIds }));
  }
  const noAccess = delegate('No grant', []);
  await until(() => l.state(noAccess.sessionId)?.active?.phase === 'running');
  assert.equal(w.connections!.discover(noAccess).length, 0);
  const m = delegate('With grant', [toolId]);
  await until(() => l.state(m.sessionId)?.active?.phase === 'running');
  const tool = w
    .connections!.tools(
      l.state(m.sessionId)!,
      () => {
        throw Error();
      },
      async () => false,
    )
    .find((t) => t.name === 'tool_call')!;
  const call = (key: string, refresh = false) =>
    tool.run({ key, version, toolId, arguments: { ...arg, refresh } }, new AbortController().signal);
  const page = Promise.withResolvers<Response>();
  provider.request = () => page.promise;
  const one = call('first'),
    two = call('second');
  await assert.rejects(call('first'), /mcp_already_attempted/);
  assert.equal(count(), 2);
  page.resolve(web());
  assert.match(await one, /api/);
  assert.match(await two, /merged/);
  assert.match(await call('third'), /cache/);
  provider.request = (signal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const pending = assert.rejects(call('fourth', true), /mcp_cancelled|mcp_denied/);
  await until(() => count() === 3);
  await update({ action: 'disable', serviceId, version });
  await pending;
  await assert.rejects(call('fifth'), /mcp_denied/);
  assert.equal(count(), 3);
});
