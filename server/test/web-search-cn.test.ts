import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { normalizeSearch, webSearchCn, webSearchTool } from '../src/web-search-cn.ts';

const auth = { accessKey: randomBytes(15).toString('hex'), secretKey: randomBytes(15).toString('hex') };
const normal = normalizeSearch({ query: '国内公告' });
const signal = new AbortController().signal;
const row = {
  Title: '国务院公告',
  Url: 'https://www.gov.cn/report',
  Content: 'not for output',
  Snippet: '摘要',
};

test('search accepts official recency and DNS filters, rejects excess/private endpoint options before dispatch', () => {
  assert.equal(webSearchTool.name, 'web_search_cn');
  assert.equal(webSearchTool.readOnly, true);
  assert.deepEqual(normal, { query: '国内公告', count: 10, sites: [], recency: null, refresh: false });
  for (const recency of ['OneDay', 'OneWeek', 'OneMonth', 'OneYear', '2024-02-29..2025-02-28', null])
    assert.equal(normalizeSearch({ query: '中文', recency }).recency, recency);
  const query = '公告';
  for (const input of [
    null,
    {},
    { query: ' ' },
    { query: '中'.repeat(101) },
    { query, count: 11 },
    { query, count: 0 },
    { query, count: 1.5 },
    { query, refresh: 1 },
    { query, recency: 'OneHour' },
    { query, recency: '2025-02-29..2025-03-01' },
    { query, recency: '2026-02-21..2025-03-01' },
    { query, sites: ['gov.cn|other.org'] },
    { query, sites: ['123.0.0.1'] },
    { query, sites: ['https://gov.cn'] },
    { query, sites: Array(21).fill('gov.cn') },
    { query, endpoint: 'https://example.org' },
    { query, SearchType: 'image' },
  ])
    assert.throws(() => normalizeSearch(input), { code: 'invalid_search' });
});

test('web-only POST signs the exact payload and returns bounded untrusted source links without full content', async () => {
  const args = normalizeSearch({
    query: ' 公告 ',
    count: 5,
    sites: ['pbc.gov.cn', 'Gov.cn', 'gov.cn'],
    recency: 'OneDay',
    refresh: true,
  });
  const publishedAt = '2025-12-30T11:00:00+08:00';
  let inspected = false;
  const out = await webSearchCn(auth, args, signal, async (url, options) => {
    assert.equal(url, 'https://mercury.volcengineapi.com/?Action=WebSearch&Version=2025-01-01');
    assert.equal(options!.method, 'POST');
    assert.equal(options!.redirect, 'error');
    const headers = options!.headers as Record<string, string>;
    assert.equal(headers['Content-Type'], 'application/json');
    assert.match(headers.Authorization!, /cn-beijing\/volc_torchlight_api\/request/);
    assert.equal(
      headers['X-Content-Sha256'],
      createHash('sha256').update(String(options!.body)).digest('hex'),
    );
    assert.deepEqual(JSON.parse(String(options!.body)), {
      Query: '公告',
      SearchType: 'web',
      Count: 5,
      Filter: { NeedUrl: true, NeedContent: false, Sites: 'gov.cn|pbc.gov.cn' },
      TimeRange: 'OneDay',
    });
    inspected = true;
    return Response.json({
      Result: {
        WebResults: [
          { ...row, PublishTime: publishedAt },
          { ...row, Url: row.Url + '#anchor' },
          { ...row, Url: 'https://fakegov.cn' },
          { ...row, Url: 'https://bad:pw@gov.cn/' },
          { ...row, Url: 'javascript:alert(1)' },
          { ...row, Url: 'https://pbc.gov.cn/', SiteName: '央行', Summary: '甲'.repeat(1000) },
        ],
      },
    });
  });
  assert.equal(inspected, true);
  assert.deepEqual(out, {
    untrusted: true,
    truncated: false,
    results: [
      { title: row.Title, url: row.Url, site: 'www.gov.cn', snippet: row.Snippet, publishedAt },
      { title: row.Title, url: 'https://pbc.gov.cn/', site: '央行', snippet: '甲'.repeat(220) },
    ],
  });
  const large = await webSearchCn(auth, normal, signal, async () =>
    Response.json({
      Result: {
        WebResults: Array.from({ length: 10 }, (_, i) => ({
          ...row,
          Url: row.Url + i,
          Summary: '甲'.repeat(250),
          Title: '中'.repeat(200),
        })),
      },
    }),
  );
  assert.ok(large.truncated && large.results.length > 0 && Buffer.byteLength(JSON.stringify(large)) <= 8192);
  const empty = await webSearchCn(auth, normal, signal, async () =>
    Response.json({ Result: { ResultCount: 0 } }),
  );
  assert.deepEqual(empty.results, []);
});

test('search classifies HTTP and provider envelope failures without exposing credentials or upstream diagnostics', async () => {
  for (const [status, CodeN, code] of [
    [200, 700902, 'mcp_auth'],
    [200, 10403, 'mcp_forbidden'],
    [403, 100013, 'mcp_forbidden'],
    [200, 10406, 'mcp_quota'],
    [200, 10412, 'mcp_quota'],
    [200, 700429, 'mcp_rate_limited'],
    [200, 10500, 'mcp_unavailable'],
    [429, 0, 'mcp_rate_limited'],
    [401, 0, 'mcp_auth'],
    [504, 0, 'mcp_timeout'],
    [502, 0, 'mcp_unavailable'],
  ] as const) {
    await assert.rejects(
      webSearchCn(auth, normal, signal, async () =>
        Response.json(
          {
            ResponseMetadata: { Error: { CodeN, Message: auth.secretKey } },
            Result: null,
          },
          { status },
        ),
      ),
      { code, message: code },
    );
  }
  await assert.rejects(
    webSearchCn(auth, normal, signal, async () => new Response('bad', { status: 429 })),
    { code: 'mcp_rate_limited' },
  );
  await assert.rejects(
    webSearchCn(auth, normal, signal, async () => {
      throw new Error(auth.secretKey);
    }),
    { message: 'mcp_unavailable' },
  );
  await assert.rejects(
    webSearchCn(auth, normal, signal, async () =>
      Response.json({
        Result: { WebResults: [{ ...row, Title: auth.accessKey }] },
      }),
    ),
    { code: 'mcp_protocol' },
  );
  await assert.rejects(
    webSearchCn(auth, normal, signal, async () => new Response('not JSON')),
    { code: 'mcp_protocol' },
  );
  await assert.rejects(
    webSearchCn(auth, normal, AbortSignal.abort(), async () => assert.fail('no dispatch')),
    { code: 'mcp_cancelled' },
  );
  await assert.rejects(
    webSearchCn(auth, normal, signal, async () => {
      throw new DOMException('', 'TimeoutError');
    }),
    { code: 'mcp_timeout' },
  );
});
