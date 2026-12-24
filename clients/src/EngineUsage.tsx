import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Results } from './api.ts';
import { useUI, useRead } from './context.ts';
import { tr } from './locale.ts';
import { Icon, Loading } from './shared.tsx';
import { Reveal } from './Reveal.tsx';
import './usage.css';

type Totals = Results['usage']['total'];
const fmt = (n: number | null) => (n == null ? '—' : n.toLocaleString());

function Counters({ values: v }: { values: Totals }) {
  return (
    <>
      <dl className="usage-counters">
        <div>
          <dt>{tr('非缓存输入')}</dt>
          <dd>{fmt(v.fresh)}</dd>
        </div>
        <div>
          <dt>{tr('输出 Token')}</dt>
          <dd>{fmt(v.output)}</dd>
        </div>
        <div>
          <dt>{tr('缓存读取')}</dt>
          <dd>{fmt(v.reads)}</dd>
        </div>
        <div>
          <dt>{tr('缓存写入')}</dt>
          <dd>{fmt(v.writes)}</dd>
        </div>
      </dl>
      <small>
        {tr('有用量记录 {0}/{1} 轮 · 工具启动 {2} 次', fmt(v.metered), fmt(v.turns), fmt(v.tools))}
      </small>
    </>
  );
}

function Breakdown({ provider }: { provider: string }) {
  const { api } = useUI();
  const [days, setDays] = useState(7);
  const result = useRead('usage:' + provider + ':' + days, () => api.call('usage', { provider, days }));
  const data = result.value;
  return (
    <div className="usage-report">
      <div className="row">
        <select
          aria-label={tr('用量统计周期')}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          <option value="1">{tr('过去 24 小时')}</option>
          <option value="7">{tr('过去 7 天')}</option>
          <option value="30">{tr('过去 30 天')}</option>
        </select>
        <Icon label={tr('刷新用量统计')} icon={RefreshCw} onClick={result.retry} />
      </div>
      {!data ? (
        <Loading {...result} />
      ) : !data.total.turns ? (
        <small>{tr('这段时间没有受管会话的执行记录。')}</small>
      ) : (
        <>
          <Counters values={data.total} />
          <small>
            {tr('仅统计受管 Bot 和 Worker 已上报的 Token。缺失项显示为 —，无法据此换算套餐扣费。')}
          </small>
          {data.resumed.turns > 0 && (
            <details>
              <summary>{tr('恢复原生会话后的首轮 · {0} 轮', fmt(data.resumed.turns))}</summary>
              <Counters values={data.resumed} />
            </details>
          )}
          {data.wakes.turns > 0 && (
            <details>
              <summary>{tr('后台唤醒 · {0} 轮', fmt(data.wakes.turns))}</summary>
              <Counters values={data.wakes} />
            </details>
          )}
          {data.resumed.turns + data.wakes.turns > 0 && (
            <small>{tr('恢复和唤醒可能重叠，已计入总量。')}</small>
          )}
          <strong>{tr('按成员和任务查看')}</strong>
          {data.rows.map((row) => (
            <details key={row.memberId + ':' + row.taskId}>
              <summary>
                <b>{row.member}</b> · {row.role === 'worker' ? 'Worker' : 'Bot'}
                {row.project && ' · ' + row.project}
                {row.task != null && (
                  <span>
                    {' '}
                    · T-{row.task} {row.title}
                  </span>
                )}
                <small>
                  {tr('非缓存输入')} {fmt(row.fresh)} · {tr('输出 Token')} {fmt(row.output)}
                </small>
              </summary>
              <Counters values={row} />
              <small>{tr('恢复 {0} 轮 · 后台唤醒 {1} 轮', fmt(row.resumed), fmt(row.wakes))}</small>
            </details>
          ))}
          {data.truncated && <small>{tr('仅列出 Token 用量最高的 50 组，总量包含全部记录。')}</small>}
        </>
      )}
    </div>
  );
}

export function EngineUsage({ provider }: { provider: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="engine-usage" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{tr('Bot 与 Worker 用量明细')}</summary>
      <Reveal open={open}><Breakdown provider={provider} /></Reveal>
    </details>
  );
}
