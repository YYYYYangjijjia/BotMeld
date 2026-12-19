import type { Health, ServiceReading } from '../../server/src/monitors/accounts.ts';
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
export function summary(r: ServiceReading) {
  if (r.account) return tr('余额 {0}', amount(r.account.balance));
  if (r.availableBytes !== undefined) return tr('可用 {0}', (r.availableBytes / 2 ** 30).toFixed(1) + ' GiB');
  if (r.billing?.state === 'verified') return tr('账户 ¥{0}', amount(r.billing.available));
  if (r.state !== 'verified') return health[r.state];
  if (r.provider === 'doubao') return tr('识别会话可用');
  if (r.provider === 'github') return tr('账号已验证');
  return health[r.state];
}
