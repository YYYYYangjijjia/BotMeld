import type { Health, SearchStats, ServiceReading } from '../../server/src/monitors/accounts.ts';
import { locale, tr, translated } from './locale.ts';

export const health = translated({
  verified: '验证通过',
  partial: '部分异常',
  auth: '认证失败',
  denied: '权限受限',
  quota: '额度不足',
  limited: '请求受限',
  request: '请求参数异常',
  upstream: '服务返回错误',
  invalid: '响应无法验证',
  unknown: '暂未验证',
  disabled: '未启用',
  busy: '听写中，稍后检查',
} satisfies Record<Health, Parameters<typeof tr>[0]>);

export function amount(n: number) {
  return n.toLocaleString(locale(), { maximumFractionDigits: 8 });
}
export function searchMetrics(s: SearchStats) {
  return {
    count: tr('本月 {0} 次', amount(s.requests)),
    rate: s.requests ? (100 * s.succeeded / s.requests).toFixed(1) + '%' : '—',
    time: !s.requests ? '—' : s.averageMs < 1000 ? Math.round(s.averageMs) + ' ms' : (s.averageMs / 1000).toFixed(1) + ' s',
  };
}
export function summary(r: ServiceReading) {
  if (r.search) return searchMetrics(r.search).count;
  if (r.account) return tr('余额 {0}', amount(r.account.balance));
  if (r.availableBytes !== undefined) return tr('可用 {0}', (r.availableBytes / 2 ** 30).toFixed(1) + ' GiB');
  if (r.state !== 'verified') return health[r.state];
  if (r.billing?.state === 'verified') {
    if (r.billing.arrears && r.billing.arrears > 0) return tr('欠费 ¥{0}', amount(r.billing.arrears));
    return tr('余额 ¥{0}', amount(r.billing.available));
  }
  if (r.provider === 'doubao') return tr('识别会话可用');
  if (r.provider === 'github') return r.githubLogin ? '@' + r.githubLogin : tr('账号已验证');
  return health[r.state];
}
