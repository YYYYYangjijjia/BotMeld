import { useEffect, useState } from 'react';
import { Cpu, RefreshCw, Settings2 } from 'lucide-react';
import { tr, translated } from './locale.ts';
import { useUI } from './context.ts';
import { useMonitors, type Monitor } from './monitorState.tsx';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import type { Task } from './api.ts';
import './compute.css';

type Sample = Extract<Monitor['reading'], { kind: 'gpu' }>;
const gib = (mib: number) => (mib / 1024).toFixed(1) + ' GiB';
const elapsed = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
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

export function GPUReading({
  reading,
  task,
  project = false,
}: {
  reading: Sample;
  task?: Task;
  project?: boolean;
}) {
  const { open } = useUI();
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
        if (task && !allocations.length) return null;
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
            {allocations.map((a) => (
              <div key={a.taskId + '/' + a.pid} className="compute-task">
                {!task && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => open({ kind: 'task', taskId: a.taskId, botId: a.ownerId })}
                  >
                    {a.owner} · T-{a.number} {a.title}
                  </button>
                )}
                <div className="compute-meta">
                  <small className={a.phase === 'stalled' ? 'caution' : ''}>
                    {a.phase
                      ? phaseLabels[a.phase]
                      : a.utilization === 0
                        ? tr('当前未采到计算活动')
                        : tr('计算活动未知')}
                  </small>
                  <small>
                    PID {a.pid} · {elapsed(a.elapsedSeconds)}
                  </small>
                </div>
                <div className="compute-meta">
                  <small>
                    {tr('进程启动')} <Time at={a.startedAt} full />
                  </small>
                  {a.memoryMiB !== undefined && (
                    <small>
                      {tr('进程显存')} {gib(a.memoryMiB)}
                    </small>
                  )}
                  {a.utilization !== undefined && <small>SM {a.utilization}%</small>}
                  {a.total !== undefined && <small>{a.completed} / {a.total}</small>}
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
            {project && !task && card.other && <small>{tr('其他任务')}</small>}
          </section>
        );
      })}
    </div>
  );
}

function allowed(items: Monitor[], projectId: string) {
  return items.filter((m) => m.kind === 'gpu' && m.settings && m.projectIds?.includes(projectId));
}

export function ProjectComputeLink({ projectId }: { projectId: string }) {
  const { open } = useUI();
  const { items, manage } = useMonitors();
  const visible = allowed(items, projectId);
  if (!visible.length && !(manage && items.some((m) => m.kind === 'gpu' && m.projectIds))) return null;
  return (
    <Row
      icon={Cpu}
      titleText={tr('计算资源')}
      detail={visible.length ? visible.map((m) => m.name).join(' · ') : tr('选择可用节点')}
      onClick={() => open({ kind: 'compute', projectId })}
    />
  );
}

// Status reads share the existing monitor poll. Only a visible project or
// expanded task asks for task attribution, once per new sample or ACL change.
function Nodes({ projectId, task }: { projectId: string; task?: Task }) {
  const { api, open, online, home, data } = useUI();
  const { items, error, manage, refresh, ready } = useMonitors();
  const [page, setPage] = useState<{ key: string; nodes?: Monitor[] }>();
  const [retry, setRetry] = useState(0);
  const project = home.projects.find((p) => p.id === projectId);
  const visible = allowed(items, projectId);
  const stamp = JSON.stringify(visible.map((m) => m.at));
  const key =
    project && online && !error && visible.length
      ? JSON.stringify([
          projectId,
          data.scopeVersion,
          data.monitorRevision,
          retry,
          visible.map((m) => [m.id, m.revision, m.issue, m.reading?.kind]),
        ])
      : '';
  useEffect(() => {
    if (!key) {
      setPage(undefined);
      return;
    }
    let cancelled = false;
    api
      .call('monitors', { projectId })
      .then((r) => {
        if (!cancelled) setPage({ key, nodes: allowed(r.items, projectId) });
      })
      .catch(() => {
        if (!cancelled) setPage({ key });
      });
    return () => {
      cancelled = true;
    };
  }, [key, stamp, projectId, api]);
  const reload = () => {
    refresh();
    setRetry((x) => x + 1);
  };
  if (!project) return <Empty>{tr('项目不可用')}</Empty>;
  if (!ready || !online || error) return <Loading error={error} retry={online ? reload : undefined} />;
  if (!visible.length)
    return (
      <Empty>
        {manage ? (
          <button className="link" onClick={() => open({ kind: 'monitors' })}>
            {tr('在监控详情中为项目授权 GPU')}
          </button>
        ) : (
          tr('此项目暂无已授权的计算节点')
        )}
      </Empty>
    );
  if (page?.key !== key) return <Loading />;
  if (!page.nodes) return <Loading error={tr('暂时无法读取监控')} retry={reload} />;
  const matches = page.nodes
    .filter((m) => visible.some((g) => g.id === m.id && g.revision === m.revision))
    .filter(
      (m) =>
        !task ||
        (m.reading?.kind === 'gpu' &&
          m.reading.cards.some((c) =>
            c.allocations?.some((a) => a.taskId === task.taskId && a.run === task.run),
          )),
    );
  return (
    <div className="form compute-nodes">
      {!task && (
        <div className="row">
          <strong className="fill clip">{project.name}</strong>
          <Icon icon={RefreshCw} size={15} label={tr('同步最新状态')} onClick={reload} />
        </div>
      )}
      {matches.map((m) => (
        <section key={m.id}>
          <div className="row">
            <h3 className="fill clip">{m.name}</h3>
            <small>
              {m.settings?.interval}
              {tr(' 秒')}
            </small>
            {!task && (
              <Icon
                icon={Settings2}
                label={tr('监控详情') + ' · ' + m.name}
                size={15}
                onClick={() => open({ kind: 'monitorDetail', id: m.id })}
              />
            )}
          </div>
          {m.reading?.kind === 'gpu' ? (
            <GPUReading reading={m.reading} project task={task} />
          ) : (
            <small>{m.settings?.paused ? tr('已暂停') : m.issue ? tr('未采集到数据') : tr('采集中…')}</small>
          )}
        </section>
      ))}
      {!matches.length && <small>{tr('暂无可核实的 GPU 进程关联')}</small>}
      {task && (
        <button type="button" className="link" onClick={() => open({ kind: 'compute', projectId })}>
          {tr('查看项目计算资源')}
        </button>
      )}
      {!task && <small>{tr('整卡繁忙不代表当前任务正在计算。进程活动以 SM 采样为准。')}</small>}
    </div>
  );
}

export function ComputePanel({ projectId }: { projectId: string }) {
  return <Nodes projectId={projectId} />;
}

export function TaskCompute({ task }: { task: Task }) {
  const { items } = useMonitors();
  const [expanded, expand] = useState(false);
  if (task.stale || task.scope.kind !== 'project' || !allowed(items, task.scope.id).length) return null;
  return (
    <details className="compute-section" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>{tr('计算资源')}</summary>
      {expanded && <Nodes projectId={task.scope.id} task={task} />}
    </details>
  );
}
