import type { Member, Session } from './api.ts';
import { locale, tr } from './locale.ts';

export type NativeThread = NonNullable<Session['threads']>['recent'][number];

// Match the actual binding. Never fall back to a resumable thread, an
// account-wide counter, or an engine's advertised default window.
export function currentThread(m: Member, session: Session | undefined, online: boolean) {
  if (
    !online ||
    m.quick ||
    m.direct ||
    m.nativeAway ||
    m.sessionId !== session?.id ||
    session.threads?.pending
  )
    return;
  const current = session.threads?.recent.find((v) => v.current && !v.archived);
  if (current?.engine !== (m.provider ?? 'codex')) return;
  if (m.model && session.model && m.model !== session.model) return;
  if (
    current.measuredModel &&
    (m.model ?? session.model) &&
    current.measuredModel !== (m.model ?? session.model)
  )
    return;
  return current;
}

export function tokens(value?: number, brief = false) {
  if (value == null) return '—';
  if (!brief || value < 1000) return value.toLocaleString(locale());
  const millions = value >= 1_000_000;
  return (
    (value / (millions ? 1_000_000 : 1000)).toLocaleString(locale(), {
      maximumFractionDigits: millions ? 2 : value < 10000 ? 1 : 0,
    }) + (millions ? 'M' : 'K')
  );
}

export function windowUsage(thread?: NativeThread) {
  const used = thread?.unknown ? undefined : thread?.used;
  const capacity = thread?.capacity;
  const percent = used !== undefined && capacity ? (100 * used) / capacity : undefined;
  const label = percent === undefined ? '—' : percent > 0 && percent < 1 ? '<1%' : Math.round(percent) + '%';
  const threshold = thread?.threshold;
  const near = !!threshold && used !== undefined && used >= threshold * 0.9;
  const text = (short = false) => tokens(used, short) + ' / ' + tokens(capacity, short);
  return {
    percent,
    label,
    near,
    exact: text(),
    short: text(true),
    hint:
      percent === undefined
        ? tr('当前上下文') + ' · ' + text()
        : tr('上下文已用 {0} tokens（{1}）', text(), label),
  };
}

export function changeLabel(before: number, after: number) {
  if (before === after) return tr('无变化');
  const diff = Math.abs(before - after);
  const amount =
    before && diff * 100 >= before ? Math.round((100 * diff) / before) + '%' : tokens(diff) + ' tokens';
  return before > after ? tr('减少 {0}', amount) : tr('增加 {0}', amount);
}
