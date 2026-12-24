import { Reveal } from './Reveal.tsx';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Cpu } from 'lucide-react';
import { tr, translated } from './locale.ts';
import { useUI } from './context.ts';
import { useMonitors, type Monitor } from './monitorState.tsx';
import { Loading, Time } from './shared.tsx';
import type { Task } from './api.ts';
import './compute.css';

type Sample = Extract<Monitor['reading'], { kind: 'gpu' }>;
const gib = (mib: number) => (mib / 1024).toFixed(1) + ' GiB';
function elapsed(seconds?: number) {
  if (seconds == null) return '—';
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return tr('不足 1 分钟');
  if (minutes < 60) return tr('{0} 分钟', minutes);
  return tr('{0} 小时 {1} 分', Math.floor(minutes / 60), String(minutes % 60).padStart(2, '0'));
}

function vram(mib?: number, percent?: number) {
  if (mib == null || percent == null) return '—';
  const amount = mib < 1024 ? mib + ' MiB' : Number((mib / 1024).toFixed(2)) + ' GiB';
  const share = percent > 0 && percent < 0.1 ? '<0.1' : percent.toFixed(1);
  return amount + ' · ' + share + '%';
}
const loadLabels = translated({
  busy: '有计算活动',
  idle: '空闲',
  allocated: '显存已占用',
  unknown: '未知',
});
const phaseLabels = translated({
  computing: '计算中',
  initializing: '初始化',
  waiting: '等待资源',
  transition: '阶段切换',
  stalled: '疑似停滞',
});

type Card = Sample['cards'][number];
type Processes = NonNullable<Card['unlinked']>;

function ProcessDetails({
  index,
  count,
  summary,
  children,
}: {
  index: number;
  count?: number;
  summary?: string;
  children: ReactNode;
}) {
  const [expanded, toggle] = useState(false);
  const id = useId();
  const label = count ? tr('进程 · {0}', count) : tr('进程详情');
  return (
    <>
      <button
        type="button"
        className="compute-toggle"
        aria-label={['GPU ' + index, label, summary].filter(Boolean).join(' · ')}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => toggle((v) => !v)}
      >
        {label}
        <span className="clip" data-hint={summary}>
          {summary}
        </span>
        <ChevronDown size={15} aria-hidden />
      </button>
      <Reveal className="compute-process-body" open={expanded} id={id}>{children}</Reveal>
    </>
  );
}

function ProcessHeading() {
  return (
    <div className="compute-process compute-head">
      <span>{tr('进程用户')}</span>
      <span>{tr('显存 · 占整卡')}</span>
      <span>{tr('采样时已运行')}</span>
    </div>
  );
}

function ProcessRows({ rows }: { rows?: Processes }) {
  return rows?.map((row, i) => (
    <span className="compute-process" key={i}>
      <bdi className="clip" title={row.username}>
        {row.username ?? '—'}
      </bdi>
      <span data-hint={row.memoryMiB == null ? undefined : row.memoryMiB + ' MiB'}>
        {vram(row.memoryMiB, row.memoryPercent)}
      </span>
      <span>{elapsed(row.elapsedSeconds)}</span>
    </span>
  ));
}

function Occupants({ card, index }: { card: Card; index: number }) {
  const { open } = useUI();
  const rows = [...(card.unlinked ?? []), ...(card.activities?.flatMap((a) => a.processes ?? []) ?? [])];
  if (!rows.length && !card.activities?.length && !card.accounts?.length) return null;
  const names = new Set(rows.map((p) => p.username));
  const extra = card.accounts?.filter((a) => !names.has(a.name));
  const owners = new Set(card.activities?.map((a) => a.project ?? 'Global · ' + a.owner));
  const users = [...names, ...(extra ?? []).map((a) => a.name)].filter(Boolean).join(', ');
  const summary = [[...owners].join(' / '), users].filter(Boolean).join('  |  ');
  return (
    <ProcessDetails index={index} count={extra?.length ? undefined : rows.length} summary={summary}>
      {!!extra?.length && (
        <div className="compute-accounts">
          <small>{tr('进程用户')}</small>
          {extra.map((a) => (
            <span key={a.name ?? ''} data-login={a.login}>
              <bdi>{a.name ?? tr('用户名不可用')}</bdi>
            </span>
          ))}
        </div>
      )}
      {!!rows.length && <ProcessHeading />}
      {!!card.unlinked?.length && (
        <div className="compute-unlinked">
          <ProcessRows rows={card.unlinked} />
        </div>
      )}
      {card.activities?.map((a) => {
        const label = [a.project ?? 'Global', a.owner, a.number != null && 'T-' + a.number]
          .filter(Boolean)
          .join(' · ');
        const taskId = a.taskId;
        return taskId ? (
          <button
            className="compute-activity"
            type="button"
            key={taskId}
            aria-description={a.title}
            onClick={() => open({ kind: 'task', taskId, botId: a.ownerId })}
          >
            <strong>{label}</strong>
            <span className="clip">{a.title}</span>
            <ProcessRows rows={a.processes} />
          </button>
        ) : (
          <div className="compute-activity" key={a.ownerId}>
            <strong>{label}</strong>
            <ProcessRows rows={a.processes} />
          </div>
        );
      })}
    </ProcessDetails>
  );
}

function matches(card: Card, task: Task) {
  const same = (a: { taskId?: string; run?: number }) => a.taskId === task.taskId && a.run === task.run;
  return card.allocations?.some(same) || card.activities?.some(same);
}

export function GPUReading({ reading, task }: { reading: Sample; task?: Task }) {
  return (
    <div className="compute-grid">
      <div className="compute-meta">
        <small>
          {tr('采集时间')} <Time at={reading.sampledAt} full />
        </small>
        {reading.disk && (
          <small>
            {tr('磁盘可用')} {gib(reading.disk.available / 1048576)}
          </small>
        )}
      </div>
      {reading.cards.map((card, i) => {
        const allocations = (card.allocations ?? []).filter(
          (a) => !task || (a.taskId === task.taskId && a.run === task.run),
        );
        if (task && !matches(card, task)) return null;
        const summary =
          task && !allocations.length
            ? card.activities?.find((a) => a.taskId === task.taskId && a.run === task.run)?.processes
            : undefined;
        return (
          <section key={card.index ?? i} className="compute-card">
            <div className="compute-meta">
              <strong>
                GPU {card.index ?? i} · {card.name}
              </strong>
              {card.load && <small data-load={card.load}>{loadLabels[card.load]}</small>}
            </div>
            <div className="compute-meta">
              <small>
                {tr('显存')} {gib(card.usedMiB)} / {gib(card.totalMiB)}
              </small>
              <small>
                {tr('剩余')} {gib(card.totalMiB - card.usedMiB)}
              </small>
            </div>
            <span className="mon-track">
              <i style={{ width: (100 * card.usedMiB) / card.totalMiB + '%' }} />
            </span>
            <div className="compute-meta">
              <span>
                {tr('整卡利用率')} <b>{card.utilization === null ? '—' : card.utilization + '%'}</b>
              </span>
              {card.temperatureC != null && (
                <span>
                  {tr('温度')} <b>{card.temperatureC} °C</b>
                </span>
              )}
              {card.powerWatts != null && (
                <span>
                  {tr('功耗')} <b>{Math.round(card.powerWatts)} W</b>
                </span>
              )}
            </div>
            {!task && <Occupants card={card} index={card.index ?? i} />}
            {task && !!(allocations.length || summary?.length) && (
              <ProcessDetails index={card.index ?? i} count={allocations.length || summary?.length}>
                {!!summary?.length && (
                  <>
                    <ProcessHeading />
                    <ProcessRows rows={summary} />
                  </>
                )}
                {allocations.map((a) => (
                  <div key={a.taskId + '/' + a.pid} className="compute-task">
                    <div className="compute-meta">
                      <small className={a.phase === 'stalled' ? 'caution' : ''}>
                        {a.phase
                          ? phaseLabels[a.phase]
                          : a.utilization === 0
                            ? tr('当前未采到计算活动')
                            : tr('计算活动未知')}
                      </small>
                      <small>
                        PID {a.pid} · {tr('采样时已运行')} {elapsed(a.elapsedSeconds)}
                      </small>
                    </div>
                    <div className="compute-meta">
                      <small>
                        {tr('进程启动')} <Time at={a.startedAt} full />
                      </small>
                      <small>
                        {tr('进程显存')}{' '}
                        {vram(
                          a.memoryMiB,
                          a.memoryMiB == null ? undefined : (a.memoryMiB / card.totalMiB) * 100,
                        )}
                      </small>
                      {a.utilization !== undefined && <small>SM {a.utilization}%</small>}
                      {a.total !== undefined && (
                        <small>
                          {a.completed} / {a.total}
                        </small>
                      )}
                      {a.workerPaused && <small>{tr('Worker 已暂停')}</small>}
                      {a.stopping && <small>{tr('等待停止确认')}</small>}
                      {a.lastProgressAt && (
                        <small>
                          {tr('最近进展')} <Time at={a.lastProgressAt} full />
                        </small>
                      )}
                    </div>
                  </div>
                ))}
              </ProcessDetails>
            )}
          </section>
        );
      })}
    </div>
  );
}

function gpuNodes(items: Monitor[]) {
  return items.filter((m) => m.kind === 'gpu' && m.settings);
}

function ResourceRow({ children, label }: { children: ReactNode; label: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = row.current!;
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 18 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientWidth : 1;
      const before = el.scrollLeft;
      el.scrollLeft += event.deltaY * unit;
      // Return vertical scrolling to the inspector at either end.
      if (el.scrollLeft !== before) event.preventDefault();
    }
    el.addEventListener('wheel', scroll, { passive: false });
    return () => el.removeEventListener('wheel', scroll);
  }, []);
  return (
    <details className="compute-shortcuts" open>
      <summary>{label}<ChevronRight size={15} aria-hidden /></summary>
      <div className="compute-links scroll" ref={row}>{children}</div>
    </details>
  );
}

export function ComputeLinks({ inline = false }: {inline?: boolean}) {
  const { open, phone } = useUI();
  const { items } = useMonitors();
  const nodes = gpuNodes(items);
  if (!nodes.length) return null;
  const header = <><Cpu size={17} />{tr('计算资源')}</>;
  const buttons = nodes.map(m => (
    <button type="button" key={m.id} onClick={() => open({ kind: 'monitorDetail', id: m.id })}
      aria-label={tr('查看监控详情 · ') + m.name} data-hint={m.name}>
      {m.name}
    </button>
  ));
  if (phone || inline) return <div className="compute-links"><span>{header}</span>{buttons}</div>;
  return <ResourceRow label={<>{header}<small>{nodes.length}</small></>}>{buttons}</ResourceRow>;
}

// Only a task drill-down needs project-specific per-process telemetry. The
// monitor detail and project shortcuts share the normal device poll.
function TaskNodes({ task }: { task: Task }) {
  const { api, open, online, data } = useUI();
  const { items, error, ready, refresh } = useMonitors();
  const [page, setPage] = useState<{ key: string; nodes?: Monitor[] }>();
  const projectId = task.scope.kind === 'project' ? task.scope.id : undefined;
  const visible = gpuNodes(items);
  const key = JSON.stringify([
    projectId,
    data.scopeVersion,
    data.monitorRevision,
    visible.map((m) => [m.id, m.revision, m.at, m.issue, m.reading?.kind]),
  ]);
  useEffect(() => {
    if (!projectId || !ready || !online || error) return;
    let cancelled = false;
    api
      .call('monitors', { projectId })
      .then((r) => {
        if (!cancelled) setPage({ key, nodes: gpuNodes(r.items) });
      })
      .catch(() => {
        if (!cancelled) setPage({ key });
      });
    return () => {
      cancelled = true;
    };
  }, [key, projectId, api, ready, online, error]);
  if (!ready || !online || error) return <Loading error={error} retry={online ? refresh : undefined} />;
  const nodes = projectId && page?.key === key && page.nodes ? page.nodes : visible;
  const attached = nodes.filter(
    (m) => m.reading?.kind === 'gpu' && m.reading.cards.some((c) => matches(c, task)),
  );
  if (!attached.length && projectId && page?.key !== key) return <Loading />;
  return (
    <div className="form compute-nodes">
      {attached.map((m) => (
        <section key={m.id}>
          <button type="button" className="link" onClick={() => open({ kind: 'monitorDetail', id: m.id })}>
            {tr('监控详情')} · {m.name}
          </button>
          {m.reading?.kind === 'gpu' && <GPUReading reading={m.reading} task={task} />}
        </section>
      ))}
      {!attached.length && <ComputeLinks inline />}
    </div>
  );
}

export function TaskCompute({ task }: { task: Task }) {
  const { items } = useMonitors();
  const [expanded, expand] = useState(false);
  if (task.stale || !gpuNodes(items).length) return null;
  return (
    <details className="compute-section" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>{tr('计算资源')}</summary>
      <Reveal open={expanded}><TaskNodes task={task} /></Reveal>
    </details>
  );
}
