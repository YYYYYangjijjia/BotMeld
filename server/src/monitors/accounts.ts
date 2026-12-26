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
export type SpeechPlan = {
  month: string;
  checkedAt: number;
  concurrency?: number;
  hourlyPrice?: number;
  payable?: number;
};
export type ServiceReading = {
  kind: 'service';
  state: Health;
  provider: Provider;
  githubLogin?: string;
  search?: SearchStats;
  account?: Account;
  platforms?: string[];
  sharedIam?: boolean;
  speechPlan?: SpeechPlan;
  availableBytes?: number;
  totalBytes?: number;
  billing?: { state: 'unconfigured' | 'failed' } | {
    state: 'verified'; available: number;
  };
  speechModel?: string;
  speechPack?: SpeechPack;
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
async function accountRequest(url: string, headers: Record<string, string>, signal: AbortSignal, body?: string) {
  const res = await fetch(url, { headers, signal, redirect: 'error', method: body ? 'POST' : 'GET', body });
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
type Allowance = { totalHours: number; usedHours: number };
type SpeechPack = { state: 'unconfigured' | 'denied' | 'failed' | 'none' }
  | ({ state: 'verified'; free?: Allowance; expiresAt?: number } & Allowance);
export function volcRequest(
  auth: BillingAuth,
  now: Date,
  op: { service: 'billing' } | { service: 'billing'; body: string }
    | { service: 'volc_torchlight_api'; body: string }
    | { service: 'speech_saas_prod'; action?: 'ServiceStatus'; body: string },
) {
  const post = 'body' in op;
  const [host, query] = op.service === 'billing'
    ? post ? ['open.volcengineapi.com', 'Action=ListBillDetail&Version=2022-01-01']
      : ['billing.volcengineapi.com', 'Action=QueryBalanceAcct&Version=2022-01-01']
    : op.service === 'volc_torchlight_api'
      ? ['mercury.volcengineapi.com', 'Action=WebSearch&Version=2025-01-01']
      : ['open.volcengineapi.com', 'Action=' + (op.action ?? 'ResourcePacksStatus') + '&Version=2025-05-20'];
  const date = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = [date.slice(0, 8), 'cn-beijing', op.service, 'request'];
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const payload = sha(post ? op.body : '');
  const headers: Record<string, string> = { 'X-Date': date };
  if (post) {
    headers['Content-Type'] = 'application/json';
    headers['X-Content-Sha256'] = payload;
  }
  const signed = Object.entries({ ...headers, host })
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const names = signed.map(([key]) => key).join(';');
  const canonical = [
    post ? 'POST' : 'GET',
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

// The hourly streaming ASR resource, distinct from concurrent and file recognition plans.
const speechResource = 'volc.seedasr.sauc.duration';
const hours = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

export async function speechAllowance(
  auth: BillingAuth | undefined, project: string, signal: AbortSignal,
): Promise<SpeechPack> {
  if (!auth) return { state: 'unconfigured' };
  // Count active hourly packs only. Never add TotalHarvests again or report a partial page as a total.
  let totalHours = 0, usedHours = 0, count = 0, expected: number | undefined;
  let freeTotal = 0, freeUsed = 0, expiresAt: number | undefined;
  try {
    for (let page = 1; page <= 5; page++) {
      const body = JSON.stringify({
        ProjectName: project, ResourceIDs: [speechResource], Types: ['prepaid'],
        DisplayRule: 'by_expire', PageSize: 20, PageNumber: page,
      });
      const req = volcRequest(auth, new Date(), { service: 'speech_saas_prod', body });
      const reply = await accountRequest(req.url, req.headers, signal, body);
      if (reply.failure === 'denied' || reply.failure === 'auth') return { state: 'denied' };
      const data = record(reply.body) && reply.body.Result;
      if (!record(data) || data.PageNumber !== page || typeof data.TotalCount !== 'number' ||
          !Number.isSafeInteger(data.TotalCount) || !Array.isArray(data.Packs) || data.Packs.length > 20)
        return { state: 'failed' };
      expected ??= data.TotalCount;
      if (data.TotalCount !== expected) return { state: 'failed' };
      for (const p of data.Packs) {
        if (!record(p) || p.ResourceID !== speechResource || p.PackType !== 'prepaid' ||
            typeof p.State !== 'string') return { state: 'failed' };
        if (p.State !== 'active') continue;
        const h = p.Harvest;
        if (!record(h) || h.ResourceID !== speechResource || h.CropType !== 'audio_duration' ||
            h.Unit !== '小时' || !hours(h.PurchasedAmount) || !hours(h.CurrentUsage) ||
            h.PurchasedAmount === 0 || h.CurrentUsage > h.PurchasedAmount) return { state: 'failed' };
        totalHours += h.PurchasedAmount;
        usedHours += h.CurrentUsage;
        if ([p.Code, p.ConfigurationCode].every(code =>
          typeof code === 'string' && code.startsWith('Free_API_Package_'))) {
          freeTotal += h.PurchasedAmount;
          freeUsed += h.CurrentUsage;
        }
        if (expected === 1 && typeof p.Expires === 'string' &&
            /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(p.Expires) && Date.parse(p.Expires) > 0)
          expiresAt = Date.parse(p.Expires);
      }
      count += data.Packs.length;
      if (count === expected) {
        if (!totalHours) return { state: 'none' };
        // The aggregate includes gifts. Use its breakdown only if it reconciles with active packs.
        const h = Array.isArray(data.TotalHarvests) && data.TotalHarvests.length === 1 && data.TotalHarvests[0];
        if (record(h) && h.ResourceID === speechResource && h.Unit === '小时' &&
            h.PurchasedAmount === totalHours && h.CurrentUsage === usedHours &&
            hours(h.GivenPurchasedAmount) && hours(h.GivenCurrentUsage) &&
            h.GivenPurchasedAmount >= freeTotal && h.GivenCurrentUsage >= freeUsed &&
            h.GivenCurrentUsage <= h.GivenPurchasedAmount && h.GivenCurrentUsage <= usedHours &&
            h.GivenPurchasedAmount - h.GivenCurrentUsage <= totalHours - usedHours) {
          freeTotal = h.GivenPurchasedAmount;
          freeUsed = h.GivenCurrentUsage;
        }
        return { state: 'verified', totalHours, usedHours,
          ...(freeTotal > 0 && { free: { totalHours: freeTotal, usedHours: freeUsed } }),
          ...(expiresAt && { expiresAt }) };
      }
      if (!data.Packs.length || count > expected) break;
    }
  } catch {
    // A timeout or invalid payload must not turn a working ASR session into an outage.
  }
  return { state: 'failed' };
}

function money(value: unknown) {
  return typeof value === 'string' && /^-?\d{1,14}(\.\d+)?$/.test(value) ? Number(value) : undefined;
}
export const billMonth = (now: number) => new Date(now + 8 * 3600_000).toISOString().slice(0, 7);

// Resolve the instance server-side. Never issue an unfiltered account bill query.
export async function speechPlan(auth: BillingAuth, project: string, signal: AbortSignal, now: number): Promise<SpeechPlan> {
  const plan: SpeechPlan = { month: billMonth(now), checkedAt: now };
  try {
    const body = JSON.stringify({ ProjectName: project, ResourceID: speechResource });
    const req = volcRequest(auth, new Date(), { service: 'speech_saas_prod', action: 'ServiceStatus', body });
    const info = (await accountRequest(req.url, req.headers, signal, body)).body;
    const service = record(info) && info.Result;
    if (!record(service) || service.ResourceID !== speechResource || service.Status !== 'active') return plan;
    const quota = service.QuotaResource;
    if (record(quota) && quota.Name === 'concurrency' && /^[1-9]\d{0,7}$/.test(String(quota.Limit)))
      plan.concurrency = Number(quota.Limit);
    const instance = service.InstanceNumber;
    if (typeof instance !== 'string' || !/^[a-zA-Z0-9_.:-]{5,160}$/.test(instance)) return plan;
    const query = JSON.stringify({
      InstanceNo: instance, Project: [project], Limit: 30, Offset: 0, GroupTerm: 0, GroupPeriod: 0,
      IgnoreZero: 0, BillPeriod: plan.month, NeedRecordNum: 1,
    });
    const bill = volcRequest(auth, new Date(), { service: 'billing', body: query });
    const data = (await accountRequest(bill.url, bill.headers, signal, query)).body;
    const result = record(data) && data.Result;
    if (!record(result) || !Array.isArray(result.List) || !result.List.length || result.Total !== result.List.length)
      return plan;
    const prices = new Set<number>();
    let payable = 0;
    for (const row of result.List) {
      if (!record(row) || row.InstanceNo !== instance || row.Currency !== 'CNY' ||
          (row.BillPeriod !== undefined && row.BillPeriod !== plan.month)) return plan;
      const due = money(row.PayableAmount);
      if (due === undefined) return plan;
      payable += due;
      const price = money(row.Price);
      if (row.BillingMode === '按量计费' && row.PriceUnit === '小时' && price !== undefined && price >= 0)
        prices.add(price);
    }
    plan.payable = payable;
    if (prices.size === 1) plan.hourlyPrice = [...prices][0];
  } catch {
    // Keep any verified concurrency limit, never infer a zero bill from missing data.
  }
  return plan;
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
      return { state: 'verified', available };
    }
  } catch {
    /* Billing failure must not downgrade a working speech session. */
  }
  return { state: 'failed' };
}
