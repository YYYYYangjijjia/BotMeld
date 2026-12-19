import { createHash, createHmac } from 'node:crypto';
import { record, codeOf } from '../common.ts';
import { problem, type Problem } from '../service-outcome.ts';

export type Provider = 'tikhub' | 'github' | 'onedrive' | 'doubao';
export type Health = Problem | 'verified' | 'partial' | 'disabled' | 'busy';
export type Account = { balance: number; freeCredit: number };
export type ServiceReading = {
  kind: 'service';
  state: Health;
  provider: Provider;
  account?: Account;
  availableBytes?: number;
  totalBytes?: number;
  billing?: { state: 'unconfigured' | 'failed' } | { state: 'verified'; available: number };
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
const query = 'Action=QueryBalanceAcct&Version=2022-01-01';
const host = 'billing.volcengineapi.com';
export function billingRequest(auth: BillingAuth, now: Date) {
  const date = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = [date.slice(0, 8), 'cn-beijing', 'billing', 'request'];
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const canonical = [
    'GET',
    '/',
    query,
    'host:' + host + '\nx-date:' + date + '\n',
    'host;x-date',
    sha(''),
  ].join('\n');
  const content = ['HMAC-SHA256', date, scope.join('/'), sha(canonical)].join('\n');
  let key: Uint8Array = Buffer.from(auth.secretKey);
  for (const part of scope) key = createHmac('sha256', key).update(part).digest();
  const signature = createHmac('sha256', key).update(content).digest('hex');
  return {
    url: 'https://' + host + '/?' + query,
    headers: {
      'X-Date': date,
      Authorization:
        'HMAC-SHA256 Credential=' +
        auth.accessKey +
        '/' +
        scope.join('/') +
        ', SignedHeaders=host;x-date, Signature=' +
        signature,
    },
  };
}
export async function volcBalance(
  auth: BillingAuth | undefined,
  signal: AbortSignal,
): Promise<ServiceReading['billing']> {
  if (!auth) return { state: 'unconfigured' };
  try {
    const req = billingRequest(auth, new Date());
    const { body } = await accountRequest(req.url, req.headers, signal);
    if (
      record(body) &&
      record(body.Result) &&
      typeof body.Result.AvailableBalance === 'string' &&
      /^-?\d{1,14}(\.\d+)?$/.test(body.Result.AvailableBalance)
    )
      return { state: 'verified', available: Number(body.Result.AvailableBalance) };
  } catch {
    /* Billing failure must not downgrade a working speech session. */
  }
  return { state: 'failed' };
}
