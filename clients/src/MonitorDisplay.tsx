import { memo } from 'react';
import { Activity, Cloud, Cpu, Globe, Server, Users, Wallet } from 'lucide-react';
import { locale, translated, tr } from './locale.ts';
import type { Display } from '../../server/src/monitors/card-format.ts';
import type { CustomCard } from './monitorState.tsx';

export const cardIcons = {
  activity: Activity,
  cloud: Cloud,
  cpu: Cpu,
  globe: Globe,
  server: Server,
  team: Users,
  wallet: Wallet,
};
const issueText = translated({
  missing: '待配置',
  unavailable: '暂不可用',
  unknown: '未知',
  empty: '没有匹配数据',
  paused: '已暂停',
  noHistory: '暂无可比历史',
  stale: '读数已过期',
  restricted: '当前无可见读数',
  invalid: '无法显示此组件',
});
function spark(values: number[]) {
  const low = Math.min(...values),
    high = Math.max(...values);
  const points = values
    .map((v, i) =>
      [(100 * i) / (values.length - 1), high === low ? 12 : 22 - (20 * (v - low)) / (high - low)].join(','),
    )
    .join(' ');
  return (
    <svg aria-hidden="true" viewBox="0 0 100 24" preserveAspectRatio="none" className="mc-spark">
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Widget({ w, detail }: { w: Display; detail: boolean }) {
  const { type, values, tone, label, children } = w;
  if (type === 'divider') return <span className="mc-divider" />;
  if (type === 'row' || type === 'grid')
    return (
      <span
        className="mc-row"
        style={{
          gridTemplateColumns:
            'repeat(' +
            Math.min(w.columns ?? (type === 'grid' ? 2 : (children?.length ?? 1)), detail ? 4 : 2) +
            ',minmax(0,1fr))',
        }}
      >
        {children?.map((child, i) => (
          <Widget key={i} w={child} detail={detail} />
        ))}
      </span>
    );
  if (!['metric', 'status', 'text', 'list', 'trend', 'bars', 'ring', 'progress'].includes(type))
    return <small>{issueText.invalid}</small>;
  const limit = detail ? 64 : 3;
  const data = type === 'trend' ? values?.slice(-1) : values?.slice(0, limit);
  const maximum =
    w.max ?? (type === 'bars' ? Math.max(1, ...(values ?? []).map((v) => Number(v.value) || 0)) : 100);
  return (
    <span className="mc-widget" data-tone={tone} data-widget={type}>
      {label && (type === 'text' ? <span>{label}</span> : <small>{label}</small>)}
      {w.issue && <small className="caution">{issueText[w.issue] ?? issueText.invalid}</small>}
      {data?.map(({ label, value }, i) => {
        const numeric = typeof value === 'number';
        const percent = numeric ? Math.min(100, Math.max(0, (100 * value) / maximum)) : 0;
        return (
          <span key={i} className="mc-value">
            {label && <span>{label}</span>}
            {numeric && type === 'ring' && (
              <i
                className="mc-ring"
                style={{ background: 'conic-gradient(currentColor ' + percent + '%, var(--active) 0)' }}
              />
            )}
            <b>
              {numeric ? value.toLocaleString(locale(), { maximumFractionDigits: w.precision ?? 2 }) : value}
              {w.unit && <small> {w.unit}</small>}
            </b>
            {numeric && (type === 'progress' || type === 'bars') && (
              <span className="mon-track">
                <i style={{ width: percent + '%', background: 'currentColor' }} />
              </span>
            )}
          </span>
        );
      })}
      {type === 'trend' && values && values.length > 1 && spark(values.map((v) => Number(v.value)))}
      {!detail && type !== 'trend' && values && values.length > limit && (
        <small>+{values.length - limit}</small>
      )}
    </span>
  );
}

function compact(widgets: Display[]): Display[] {
  return widgets.flatMap((w) => (w.children ? compact(w.children) : w.type === 'divider' ? [] : [w]));
}

// Do not rebuild charts or format numbers on unrelated chat events. A hash
// covers only this projection; timestamps and other cards can change freely.
export const MonitorDisplay = memo(
  function MonitorDisplay({
    card,
    size,
  }: {
    card: CustomCard;
    size: 'compact' | 'standard' | 'detail';
    language: string;
  }) {
    const layouts = card.layouts;
    const items = layouts?.[size] ?? layouts?.standard ?? layouts?.detail ?? layouts?.compact;
    if (!Array.isArray(items)) return <small>{tr('无法显示此组件')}</small>;
    if (size === 'compact') {
      const rows = compact(items);
      return (
        <span className="mc-summary">
          {rows.slice(0, 4).map((w, i) => {
            const v = w.type === 'trend' ? w.values?.at(-1) : w.values?.[0];
            const value =
              typeof v?.value === 'number'
                ? v.value.toLocaleString(locale(), { maximumFractionDigits: w.precision ?? 1 })
                : v?.value;
            return (
              <span key={i} data-tone={w.tone}>
                <small className="clip">{w.label ?? v?.label}</small>
                <b>
                  {w.issue ? issueText[w.issue] : value}
                  {!w.issue && w.unit}
                </b>
              </span>
            );
          })}
        </span>
      );
    }
    return (
      <span className="mc-display" data-detail={size === 'detail' || undefined}>
        {items.map((w, i) => (
          <Widget w={w} key={i} detail={size === 'detail'} />
        ))}
      </span>
    );
  },
  (a, b) =>
    a.language === b.language && a.size === b.size && a.card.hash === b.card.hash && a.card.id === b.card.id,
);
