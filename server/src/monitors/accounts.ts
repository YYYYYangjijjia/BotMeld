import { createHash, createHmac } from 'node:crypto';
import { record, codeOf } from '../common.ts';
import { problem, type Problem } from '../service-outcome.ts';

export type Provider = 'tikhub' | 'github' | 'onedrive' | 'doubao' | 'doubao-search';
export type SearchStats = {
  month: string;
  requests: number;
  succeeded: number;
  averageMs: number;
  cached: number;
  merged: number;
};
export type Health = Problem | 'verified' | 'partial' | 'disabled' | 'busy';
export type Account = { balance: number; freeCredit: number };
export type ServiceReading = {
  kind: 'service';
  state: Health;
  provider: Provider;
  githubLogin?: string;
  search?: SearchStats;
  account?: Account;
  availableBytes?: number;
  totalBytes?: number;
  billing?: { state: 'unconfigured' | 'failed' } | {
    state: 'verified'; available: number; cash?: number; arrears?: number; frozen?: number; creditLimit?: number;
  };
  speechModel?: string;
  lastDictation?: { at: number; durationMs: number };
  lastCall?: number;
  failures?: { tool: string; problem: Problem; at: number; httpStatus?: number }[];
};

export function serviceError(e: unknown): Problem {
  switch (codeOf(e)) {
    case 'mcp_auth':
      return 'auth';
    case 'mcp_forbidden':
      return 'denied';
    case 'mcp_rate_limited':
      return 'limited';
    default:
      return 'unknown';
  }
}
async function accountRequest(url: string, headers: Record<string, string>, signal: AbortSignal) {
  const res = await fetch(url, { headers, signal, redirect: 'error' });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    return { failure: problem(res.status) } as const;
  }
  let n = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of res.body) {
    n += chunk.byteLength;
    if (n > 65536) throw Error('invalid_response');
    chunks.push(chunk);
  }
  return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown } as const;
}
export async function tikHubAccount(
  token: string,
  signal: AbortSignal,
): Promise<Pick<ServiceReading, 'state' | 'account'>> {
  // Only credentials already tied to the official TikHub MCP endpoints are eligible.
  const result = await accountRequest(
    'https://api.tikhub.io/api/v1/tikhub/user/get_user_info',
    { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    signal,
  );
  if (result.failure) return { state: result.failure };
  const b = result.body;
  if (record(b) && typeof b.code === 'number' && b.code >= 400 && b.code < 600)
    return { state: problem(b.code) };
  if (!record(b) || b.code !== 200 || !record(b.user_data)) return { state: 'invalid' };
  const u = b.user_data;
  if (u.account_disabled === true || u.is_active === false) return { state: 'denied' };
  const balance = u.balance,
    freeCredit = u.free_credit;
  if (
    typeof balance !== 'number' ||
    !Number.isFinite(balance) ||
    typeof freeCredit !== 'number' ||
    !Number.isFinite(freeCredit)
  )
    return { state: 'invalid' };
  return { state: balance <= 0 && freeCredit <= 0 ? 'quota' : 'verified', account: { balance, freeCredit } };
}

// Optional, separate billing credential. No user-controlled host, redirect or action.
export type BillingAuth = { accessKey: string; secretKey: string };
export function volcRequest(
  auth: BillingAuth,
  now: Date,
  op: { service: 'billing' } | { service: 'volc_torchlight_api'; body: string },
) {
  const search = op.service === 'volc_torchlight_api';
  const query = search ? 'Action=WebSearch&Version=2025-01-01' : 'Action=QueryBalanceAcct&Version=2022-01-01';
  const host = search ? 'mercury.volcengineapi.com' : 'billing.volcengineapi.com';
  const date = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = [date.slice(0, 8), 'cn-beijing', op.service, 'request'];
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const payload = sha(search ? op.body : '');
  const headers: Record<string, string> = { 'X-Date': date };
  if (search) {
    headers['Content-Type'] = 'application/json';
    headers['X-Content-Sha256'] = payload;
  }
  const signed = Object.entries({ ...headers, host })
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const names = signed.map(([key]) => key).join(';');
  const canonical = [
    search ? 'POST' : 'GET',
    '/',
    query,
    signed.map(([key, value]) => key + ':' + value + '\n').join(''),
    names,
    payload,
  ].join('\n');
  const content = ['HMAC-SHA256', date, scope.join('/'), sha(canonical)].join('\n');
  let key: Uint8Array = Buffer.from(auth.secretKey);
  for (const part of scope) key = createHmac('sha256', key).update(part).digest();
  const signature = createHmac('sha256', key).update(content).digest('hex');
  headers.Authorization =
    `HMAC-SHA256 Credential=${auth.accessKey}/${scope.join('/')}, SignedHeaders=${names}, Signature=${signature}`;
  return { url: 'https://' + host + '/?' + query, headers };
}
export function billingRequest(auth: BillingAuth, now: Date) {
  return volcRequest(auth, now, { service: 'billing' });
}
function money(value: unknown) {
  return typeof value === 'string' && /^-?\d{1,14}(\.\d+)?$/.test(value) ? Number(value) : undefined;
}
export async function volcBalance(
  auth: BillingAuth | undefined,
  signal: AbortSignal,
): Promise<ServiceReading['billing']> {
  if (!auth) return { state: 'unconfigured' };
  try {
    const req = billingRequest(auth, new Date());
    const { body } = await accountRequest(req.url, req.headers, signal);
    if (record(body) && record(body.Result)) {
      const result = body.Result;
      const available = money(result.AvailableBalance);
      if (available === undefined) return { state: 'failed' };
      const balance: Extract<ServiceReading['billing'], { state: 'verified' }> = { state: 'verified', available };
      for (const [key, value] of [
        ['cash', result.CashBalance], ['arrears', result.ArrearsBalance],
        ['frozen', result.FreezeAmount], ['creditLimit', result.CreditLimit],
      ] as const) {
        const n = money(value);
        if (n !== undefined) balance[key] = n;
      }
      return balance;
    }
  } catch {
    /* Billing failure must not downgrade a working speech session. */
  }
  return { state: 'failed' };
}
