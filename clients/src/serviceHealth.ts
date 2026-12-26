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
export function currency(n: number, unit: 'USD' | 'CNY', compact = false) {
  const digits = n.toLocaleString(locale(), { minimumFractionDigits: compact ? 0 : 2, maximumFractionDigits: 8 });
  return (compact ? '' : unit + ' ') + (unit === 'USD' ? '$' : '¥') + digits;
}

export function speechQuota(pack: ServiceReading['speechPack']) {
  if (pack?.state !== 'verified') return;
  const free = pack.free;
  const extra = free && pack.totalHours > free.totalHours ? {
    totalHours: pack.totalHours - free.totalHours,
    usedHours: pack.usedHours - free.usedHours,
  } : undefined;
  const useFree = free && (free.usedHours < free.totalHours || !extra);
  const current = useFree ? free : extra ?? pack;
  const left = Math.max(0, current.totalHours - current.usedHours);
  const ratio = left / current.totalHours;
  return {
    ...current, left, percent: Math.round(100 * ratio),
    label: useFree ? tr('免费时长剩余') : tr('语音包剩余'),
    additional: useFree && extra ? Math.max(0, extra.totalHours - extra.usedHours) : undefined,
    level: ratio < .05 ? 'low' : ratio < .2 ? 'warn' : undefined,
  };
}
export function speechTime(hours: number) {
  if (hours > 0 && hours < 1 / 60) return tr('不足 1 分钟');
  const minutes = Math.round(hours * 60);
  if (minutes < 60) return tr('{0} 分钟', minutes);
  if (minutes % 60 === 0) return tr('{0} 小时', minutes / 60);
  return tr('{0}小时{1}分', Math.floor(minutes / 60), minutes % 60);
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
  if (r.account) return currency(r.account.balance, 'USD', true);
  if (r.availableBytes !== undefined) return tr('可用 {0}', (r.availableBytes / 2 ** 30).toFixed(1) + ' GiB');
  if (r.state !== 'verified') return health[r.state];
  if (r.provider === 'doubao') {
    const pack = speechQuota(r.speechPack);
    if (pack) {
      const { left } = pack;
      if (left === 0) return tr('语音包已用完');
      return left < 1 / 60 ? tr('剩余不足 1 分钟') : tr('余 {0}', speechTime(left));
    }
    return tr('识别会话可用');
  }
  if (r.provider === 'github') return r.githubLogin ? '@' + r.githubLogin : tr('账号已验证');
  return health[r.state];
}
