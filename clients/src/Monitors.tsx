import { GPUReading } from './Compute.tsx';
import { amount, health, summary } from './serviceHealth.ts';
import { tr, translated, locale } from './locale.ts';
import { useState, useLayoutEffect, useRef } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  Globe,
  Monitor as Device,
  Pause,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
import { useAction, useUI } from './context.ts';
import { Empty, Field, Icon, Loading, Row, Time } from './shared.tsx';
import { useMonitors, useProposals, type Monitor, type Proposal } from './monitorState.tsx';
import type { Message } from './api.ts';
import './monitors.css';
import { VoiceLink } from './VoiceSettings.tsx';
import { ConnectionLink, ConnectionPin, connectionPinKey, useConnectionPins } from './Connections.tsx';
import { usePinOrder } from './usePinOrder.ts';

const monitorName=(m: {id:string;name:string})=>m.id==='host' ? tr('服务器') : m.name;
const icons = { service:Cloud, host: Server, https: Globe, gpu: Cpu };
const issues = translated({ service:'服务返回错误', unavailable: '未采集到数据', http: '响应异常', timeout: '检查超时', stale: '读数已过期' });
const pct = (part: number, total: number) => Math.round((100 * part) / total);
const giB = (mib: number) => (mib / 1024).toFixed(1) + ' GiB';
const every = (s: number) => (s === 3600 ? tr('1 小时') : s < 60 ? s + tr(' 秒') : s / 60 + tr(' 分钟'));
const usage = ({ total, available }: { total: number; available: number }) => pct(total - available, total);
const capacity = ({ total, available }: { total: number; available: number }) =>
  giB((total - available) / 1048576) + ' / ' + giB(total / 1048576);
function status(m: Monitor, error?: string) {
  if (error) return tr('暂不可用');
  if (m.settings?.paused) return tr('已暂停');
  if (m.reading?.kind === 'service') return health[m.reading.state];
  if (m.issue) return issues[m.issue];
  if (!m.reading) return tr('采集中…');
  if (m.reading.kind === 'gpu') return tr('采样正常');
  if (m.reading.kind === 'https' && m.reading.status >= 300) return tr('重定向');
  return tr('正常');
}
function source(m: Monitor) {
  if (m.kind === 'service') return tr('服务可用性检查');
  if (m.kind === 'https') return 'HTTPS · ' + m.hostname;
  if (m.kind === 'gpu') return m.remote ? tr('GPU · SSH 只读采样') : m.snapshot ? tr('GPU · 采集器快照') : tr('GPU · 本机 NVIDIA');
  return tr('Linux 主机 · 工作目录所在磁盘');
}
function Bar({ percent }: { percent: number }) {
  return (
    <span className="mon-track">
      <i style={{ width: percent + '%' }} />
    </span>
  );
}
function PinButton({ item: m }: { item: Monitor }) {
  const { prefs, setPrefs } = useMonitors();
  const { say } = useUI();
  const pinned = prefs.pins.includes(m.id);
  return (
    <Icon
      icon={Pin}
      label={(pinned ? tr('取消置顶') : tr('置顶到左栏')) + ' · ' + monitorName(m)}
      aria-pressed={pinned}
      size={15}
      className="mon-pin"
      onClick={() => {
        say(pinned ? tr('已取消置顶，监控设置不变') : tr('已置顶到此设备的左栏'));
        setPrefs({
          ...prefs,
          collapsed: pinned && prefs.collapsed,
          pins: pinned ? prefs.pins.filter((id) => id !== m.id) : [...prefs.pins, m.id],
        });
      }}
    />
  );
}

const warning = (m: Monitor) =>
  !!m.issue || (m.reading?.kind === 'service' && !['busy', 'verified'].includes(m.reading.state));
function Card({ item: m, compact = false }: { item: Monitor; compact?: boolean }) {
  const { open } = useUI();
  const { error } = useMonitors();
  const Glyph = icons[m.kind];
  const { reading: r } = m;
  const state = status(m, error);
  const idle = r?.kind === 'gpu' ? r.cards.filter(c => c.load === 'idle').length : 0;
  const free = r?.kind === 'gpu' ? giB(Math.max(...r.cards.map(c => c.totalMiB - c.usedMiB))) : undefined;
  const last = r?.kind === 'gpu' ? r.sampledAt : m.at;
  const tip = [monitorName(m), state, free && tr('单卡空余最多') + ' ' + free,
    last && new Date(last).toLocaleString(locale(), { hour12: false })]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="mon-cell" data-health={warning(m) || error ? 'warn' : r && !(r.kind==='service'&&r.state==='busy') ? 'ok' : 'unknown'}>
      <button
        type="button"
        className="mon-card"
        title={tip}
        aria-label={tr('查看监控详情 · ') + monitorName(m)}
        onClick={() => open({ kind: 'monitorDetail', id: m.id })}
      >
        <span className="mon-name">
          <Glyph size={compact ? 14 : 17} />
          <b className="clip">{monitorName(m)}</b>
          <span className="mon-dot" aria-label={state} />
        </span>
        {r?.kind === 'host' ? (
          <span className="mon-host">
            {(
              [
                ['CPU', r.cpu],
                [locale()==='en' ? 'RAM' : tr('内存'), usage(r.memory)],
                [tr('磁盘'), usage(r.disk)],
              ] as const
            ).map(([key, v]) => (
              <span key={key}>
                <small>{key}</small>
                <b>{v}%</b>
                <Bar percent={v} />
              </span>
            ))}
          </span>
        ) : r?.kind === 'service' ? (
          <span className="mon-stats">
            <b className="clip">{summary(r)}</b>
            {compact && summary(r)!==state && <small>{state}</small>}
          </span>
        ) : r?.kind === 'https' ? (
          <span className="mon-stats">
            <b>HTTP {r.status}</b>
            <small>{r.latencyMs} ms</small>
          </span>
        ) : r?.kind === 'gpu' ? (
          <>
            <span className="mon-stats">
              <b>{idle ? tr('空闲 {0}/{1} 张', idle, r.cards.length) : <>{r.cards.length} {tr('卡')}</>}</b>
              <small className="mon-free">
                <span>{compact ? tr('最大空余') : tr('单卡空余最多')}</span>
                {compact && <span>{tr('空余')}</span>}
                {' '}{free}
              </small>
            </span>
            <span className="mon-strips">
              {r.cards.map((c, i) => (
                <Bar key={i} percent={pct(c.usedMiB, c.totalMiB)} />
              ))}
            </span>
          </>
        ) : (
          <small>{state}</small>
        )}
        {!compact && r && (
          <span className="mon-time">
            <small>{state}</small>
            <Time at={last} />
          </span>
        )}
      </button>
      {!compact && <PinButton item={m} />}
    </div>
  );
}

// Two columns, 6px between rows and 2px padding on each side of the grid.
const gridHeight = (rows: number, rowHeight: number) => rows * rowHeight + (rows - 1) * 6 + 4;
const minRow = 54;

export function MonitorDock() {
  const { open, phone } = useUI();
  const { items, error, prefs, setPrefs } = useMonitors();
  const pins = items.filter((m) => m.settings && prefs.pins.includes(m.id));
  const services = useConnectionPins(prefs.pins);
  const pinnedCards = new Map([
    ...pins.map(m => [m.id, <Card key={m.id} item={m} compact />] as const),
    ...services.map(s => {
      const id = connectionPinKey(s.serviceId);
      return [id, <ConnectionPin key={id} service={s} />] as const;
    }),
  ]);
  const order = prefs.pins.filter(id => pinnedCards.has(id));
  const rows = Math.ceil(order.length / 2);
  const hasPins = order.length > 0;
  const alerts = pins.filter(warning).length + services.filter((s) => s.status === 'error').length;
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; y:number; height:number}>(undefined);
  const [moving, resize] = useState<number>();
  const [bounds, measure] = useState({height:0,max:156});
  const adjustable = hasPins && !prefs.collapsed && !phone;
  const sort = usePinOrder(adjustable ? order : [], (a, b) => {
    setPrefs({...prefs, pins:prefs.pins.map(id => id === a ? b : id === b ? a : id)});
  });
  useLayoutEffect(() => {
    const cards = list.current;
    const directory = cards?.closest('nav')?.querySelector<HTMLElement>('.directory');
    if (!adjustable || !cards || !directory) return;
    const observer = new ResizeObserver(() => {
      // Leave room for the conversation list, even with update notices visible.
      const max = Math.max(gridHeight(1, minRow), Math.floor(cards.clientHeight + directory.clientHeight - 112));
      measure({ height:cards.clientHeight, max });
    });
    observer.observe(cards);
    observer.observe(directory);
    return () => { observer.disconnect(); drag.current=undefined; resize(undefined); };
  }, [adjustable]);
  // Only scroll when even the minimum rows would crowd out the chat list.
  const min = Math.min(bounds.max, gridHeight(rows, minRow));
  const clamp = (n:number) => Math.min(bounds.max, Math.max(min,Math.round(n)));
  const preferred = gridHeight(rows, rows === 1 ? 82 : rows === 2 ? 73 : 62);
  const height = clamp(moving ?? prefs.height ?? preferred);
  return (
    <section className="mon-dock" aria-label={tr("置顶监控")}>
      {adjustable && <div className="mon-resize" role="separator" aria-orientation="horizontal" tabIndex={0}
        aria-label={tr('调整状态概览高度')} title={tr('上下拖动调整高度，双击恢复默认')}
        aria-valuemin={min} aria-valuemax={bounds.max} aria-valuenow={clamp(bounds.height)}
        data-dragging={moving !== undefined || undefined}
        onPointerDown={e=>{
          if(e.button!==0 || drag.current) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={id:e.pointerId,y:e.clientY,height:bounds.height};
        }}
        onPointerMove={e=>{
          const start=drag.current;
          if(start?.id===e.pointerId) resize(clamp(start.height+start.y-e.clientY));
        }}
        onPointerUp={e=>{
          const start=drag.current;
          if(start?.id!==e.pointerId) return;
          if(e.clientY!==start.y) setPrefs({...prefs,height:clamp(start.height+start.y-e.clientY)});
          drag.current=undefined;
          resize(undefined);
        }}
        onLostPointerCapture={()=>{drag.current=undefined;resize(undefined);}}
        onDoubleClick={()=>setPrefs({...prefs,height:undefined})}
        onKeyDown={e=>{
          if(!['ArrowUp','ArrowDown','Home','End','Enter'].includes(e.key)) return;
          e.preventDefault();
          const n = e.key==='Home'?min:e.key==='End'?bounds.max:bounds.height+(e.key==='ArrowUp'?20:-20);
          setPrefs({...prefs,height:e.key==='Enter'?undefined:clamp(n)});
        }} />}

      <div className="row">
        <button className="mon-entry" aria-label={tr("打开状态概览")}
          title={adjustable && order.length > 1 ? tr('长按卡片并拖到另一张卡片上可交换位置') : undefined}
          onClick={() => open({ kind: 'monitors' })}>
          <Activity size={15} />
          {tr("状态概览")}
          {error ? (
            <span className="caution">{tr("未同步")}</span>
          ) : (
            alerts > 0 && <span className="caution">{alerts} {tr("项异常")}</span>
          )}
          <ChevronRight size={13} />
        </button>
        {hasPins && (
          <Icon
            size={15}
            icon={prefs.collapsed ? ChevronRight : ChevronDown}
            aria-expanded={!prefs.collapsed}
            label={prefs.collapsed ? tr('展开监控') : tr('收起监控')}
            onClick={() => setPrefs({ ...prefs, collapsed: !prefs.collapsed })}
          />
        )}
      </div>
      {hasPins && !prefs.collapsed && (
        <div className="mon-mini scroll" ref={list} data-fit={adjustable || undefined} {...sort}
          style={adjustable ? {height, maxHeight:'none', gridAutoRows:`minmax(${minRow}px, 1fr)`} : undefined}>
          {order.map(id => pinnedCards.get(id))}
        </div>
      )}
    </section>
  );
}
function Problem() {
  const { error, refresh } = useMonitors();
  const { online } = useUI();
  return <Loading error={error} retry={online ? refresh : undefined} />;
}
function Connections() {
  const { home, data, open, online } = useUI();
  return (
    <section>
      <h3>{tr("服务器连接")}</h3>
      <Row
        icon={Device}
        titleText={data.account?.name ?? tr('当前设备')}
        detail={online ? tr('已连接 · 设备管理') : tr('等待重连')}
        onClick={() => open({ kind: 'devices' })}
      />
      <Row
        icon={Cloud}
        titleText={home.chatEngines ? tr('引擎与用量') : 'Codex'}
        detail={home.chatEngines ? 'Codex · Claude Code · Antigravity' : tr('检查登录与用量')}
        onClick={() => open({ kind: 'engine', usageOnly:true })}
      />
      <ConnectionLink />
      <VoiceLink service/>
    </section>
  );
}
export function MonitorCenter({ connections = false }: { connections?: boolean }) {
  const { open } = useUI();
  const { items, ready, manage, error, refresh } = useMonitors();
  const [services, switchTo] = useState(connections);
  const live = items.filter((m) => m.settings);
  return (
    <div className="form">
      <div className="segments">
        <button aria-pressed={!services} onClick={() => switchTo(false)}>
          {tr("状态概览")}
        </button>
        <button aria-pressed={services} onClick={() => switchTo(true)}>
          {tr("服务连接")}
        </button>
      </div>
      {services ? (
        <Connections />
      ) : !ready || error ? (
        <Problem />
      ) : (
        <>
          <div className="row">
            <h3 className="fill">
              {tr("监控项")} <small>{live.length}</small>
            </h3>
            {manage && (
              <button className="link" onClick={() => open({ kind: 'monitorAdd' })}>
                <Plus size={14} />
                {tr("添加监控")}
              </button>
            )}
            <Icon icon={RefreshCw} size={15} label={tr("同步最新状态")} onClick={refresh} />
          </div>
          <div className="mon-grid" data-count={Math.min(4, live.length)}>
            {live.map((m) => (
              <Card item={m} key={m.id} />
            ))}
          </div>
          <small>{tr("图钉只影响此设备的左栏显示。")}{!manage && tr('请使用管理设备更改监控设置。')}</small>
        </>
      )}
    </div>
  );
}

function Metric({ label, percent, detail }: { label: string; percent: number; detail?: string }) {
  return (
    <div className="mon-metric">
      <div className="row">
        <span className="fill">{label}</span>
        {detail && <small>{detail}</small>}
        <b>{percent}%</b>
      </div>
      <Bar percent={percent} />
    </div>
  );
}
function Measurements({ m }: { m: Monitor }) {
  const r = m.reading;
  if (!r)
    return (
      <Empty>
        {m.issue === 'unavailable' && m.kind === 'gpu' ? tr('无法读取 GPU 数据，请检查采集器。') : status(m)}
      </Empty>
    );
  if (r.kind === 'host')
    return (
      <>
        <Metric label="CPU" percent={r.cpu} />
        <Metric label={tr("内存")} percent={usage(r.memory)} detail={capacity(r.memory)} />
        <Metric label={tr("磁盘")} percent={usage(r.disk)} detail={capacity(r.disk)} />
        <small>{tr("按 Linux 主机统计。内存按可用内存折算，磁盘按工作目录所在文件系统的可用空间折算。")}</small>
      </>
    );
  if (r.kind === 'service')
    return (
      <div className="mon-service">
        {r.provider === 'tikhub' && (
          <>
            {r.account && (
              <div className="mon-response">
                <b>{summary(r)}</b>
                <span>{tr('免费额度 {0}', amount(r.account.freeCredit))}</span>
              </div>
            )}
            <small>{tr('核验 TikHub 账户和已授权平台的工具列表。后台不发起计费搜索。')}</small>
          </>
        )}
        {r.provider === 'doubao' && (
          <>
            <small>{tr('验证实时识别会话，不上传音频。')}</small>
            {r.billing && (
              <b>
                {r.billing.state === 'verified'
                  ? tr('火山引擎账户可用余额 ¥{0}', amount(r.billing.available))
                  : r.billing.state === 'unconfigured'
                    ? tr('未配置账单查询权限')
                    : tr('账户余额读取失败')}
              </b>
            )}
            <small>{tr('语音资源包剩余时长请在豆包语音控制台查看。')}</small>
          </>
        )}
        {r.provider === 'github' && (
          <small>{tr('使用 GitHub 当前登录查询账号，不验证单个仓库的写入权限。')}</small>
        )}
        {r.provider === 'onedrive' && (
          <>
            {r.totalBytes !== undefined && r.availableBytes !== undefined && (
              <Metric
                label={tr('云端存储')}
                percent={usage({ total: r.totalBytes, available: r.availableBytes })}
                detail={summary(r)}
              />
            )}
            <small>{tr('检查同步进程和云端配额。文件传输可能仍在进行。')}</small>
          </>
        )}
        {r.lastCall && (
          <small>
            {tr('最近调用')} <Time at={r.lastCall} full />
          </small>
        )}
        {!!r.failures?.length && (
          <>
            <b>{tr('近 24 小时仍未恢复的调用')}</b>
            {/* Multiple connections can report the same tool at the same time. These rows have no local state. */}
            {r.failures.map((f, index) => (
              <div key={index}>
                <small className="caution">
                  {f.tool} · {health[f.problem]} {f.httpStatus}
                </small>{' '}
                <Time at={f.at} full />
              </div>
            ))}
          </>
        )}
      </div>
    );
  if (r.kind === 'https')
    return (
      <>
        <div className="mon-response">
          <b>HTTP {r.status}</b>
          <span>{r.latencyMs} ms</span>
        </div>
        <small>
          {tr("检查 HTTPS HEAD 的首次响应，包含域名解析和 TLS 握手耗时。重定向后的页面与业务功能需另行确认。")}
        </small>
      </>
    );
  return (
    <>
      <GPUReading key={m.id} reading={r} />
      <small>{tr("采样只反映当时的资源占用。运行前请另行确认节点连通性、使用权限和调度队列。")}</small>
    </>
  );
}

// Same validator, editor and confirmation path for a catalog entry and a Bot draft.
type Initial = Pick<Proposal, 'interval' | 'notify'>;
function Editor({ m, proposal, initial }: { m: Monitor; proposal?: Proposal; initial?: Initial }) {
  const { api, open, back, online, home } = useUI();
  const { manage, refresh, error } = useMonitors();
  const cfg = m.settings;
  const { busy, run } = useAction();
  const start = proposal ?? initial ?? cfg;
  const [interval, setInterval] = useState(start?.interval ?? (m.kind === 'gpu' && m.intervals.includes(15) ? 15 : 300));
  const registered = home.projects.filter(p => m.nodeProjects?.includes(p.id));
  const canGrant = registered.length > 0 && !proposal;
  const [projectIds, setProjectIds] = useState(() => m.projectIds ?? []);
  const [notify, setNotify] = useState(start?.notify ?? false);
  const [revision] = useState(m.revision);
  if (!manage) return null;
  const stale = revision !== m.revision;
  const disabled = !!error || busy || !online || stale;
  const send = async (kind: 'save' | 'remove' | 'dismiss', paused = false) => {
    try {
      await api.post('monitor', {
        kind,
        target: m.id,
        revision,
        proposalId: proposal?.id,
        ...(kind === 'save' && { interval, notify, paused }),
        ...(kind === 'save' && canGrant && { projectIds: projectIds.filter(id => home.projects.some(p => p.id === id)) }),
      });
    } finally {
      refresh();
    }
  };
  const save = (paused: boolean) =>
    void run(
      async () => {
        await send('save', paused);
        if (!proposal && !cfg) back();
      },
      cfg ? (paused ? tr('监控已暂停') : tr('监控设置已更新')) : tr('已添加监控 · ') + monitorName(m),
    );
  const paused = proposal?.paused ?? cfg?.paused ?? false;
  const dirty = !cfg || cfg.interval !== interval || cfg.notify !== notify || paused !== cfg.paused ||
    (canGrant && JSON.stringify(m.projectIds) !== JSON.stringify(projectIds));
  return (
    <div className="mon-editor">
      <div className="setting">
        <label className="check">
          {tr("检查间隔")}
          <select
            aria-label={tr('检查间隔 · ') + monitorName(m)}
            value={interval}
            onChange={(e) => setInterval(Number(e.target.value))}
            disabled={disabled}
          >
            {m.intervals.map((v) => (
              <option value={v} key={v}>
                {every(v)}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={notify}
            onChange={(e) => setNotify(e.target.checked)}
            disabled={disabled}
          />
          {tr("异常与恢复提醒")}
        </label>
      </div>
      {canGrant && (
        <>
          <strong>{tr('远程作业与文件访问')}</strong>
          <small>{tr('所有项目均可查看 GPU 占用。仅勾选的项目可按已有权限使用远程作业和文件工具。')}</small>
          <div className="setting compute-grants">
            {registered.map(p => (
              <label key={p.id} className="check">
                <input type="checkbox" disabled={disabled} checked={projectIds.includes(p.id)}
                  onChange={e => setProjectIds(e.target.checked ? [...projectIds, p.id] : projectIds.filter(id => id !== p.id))} />
                {p.name}
              </label>
            ))}
          </div>
        </>
      )}
      <small>{tr("服务器全局 · 所有已配对设备可见")}{notify && tr('，状态变化时发送收件箱提醒')}</small>
      {stale && <small className="caution">{tr("设置已有变化，请返回后重新打开。")}</small>}
      <div className="row">
        {proposal && (
          <button className="link" disabled={disabled} onClick={() => void run(() => send('dismiss'))}>
            {tr("忽略")}
          </button>
        )}
        {cfg && !proposal && m.kind !== 'host' && (
          <Icon
            icon={Trash2}
            label={tr("移除监控")}
            disabled={disabled}
            onClick={() =>
              open({
                kind: 'confirm',
                title: tr('移除监控'),
                action: tr('确认移除'),
                danger: true,
                description: tr('停止所有设备对「') + monitorName(m) + tr('」的监控和提醒。服务器保留已授权的目标。'),
                onConfirm: () => send('remove'),
              })
            }
          />
        )}
        <span className="fill" />
        {cfg && !proposal && (
          <button className="secondary" disabled={disabled} onClick={() => save(!cfg.paused)}>
            {cfg.paused ? <Play size={14} /> : <Pause size={14} />}
            {cfg.paused ? tr('恢复监控') : tr('暂停监控')}
          </button>
        )}
        <button className="primary" disabled={disabled || !dirty} onClick={() => save(paused)}>
          {!cfg ? tr('确认添加') : !proposal ? tr('保存') : paused === cfg.paused ? tr('确认修改') : paused ? tr('确认暂停') : tr('确认恢复')}
        </button>
      </div>
    </div>
  );
}

export function MonitorDetail({ id }: { id: string }) {
  const { items, ready, error, manage, refresh } = useMonitors();
  const m = items.find((i) => i.id === id);
  if (!ready || error) return <Problem />;
  if (!m?.settings) return <Empty>{tr("该监控已移除")}</Empty>;
  return (
    <div className="form">
      <div className="row">
        <div className="fill">
          <h3>
            {monitorName(m)} <small className={warning(m) ? 'caution' : ''}>{status(m)}</small>
          </h3>
          <small>{source(m)}</small>
        </div>
        <PinButton item={m} />
        <Icon icon={RefreshCw} size={15} label={tr("同步最新状态")} onClick={refresh} />
      </div>
      <Measurements m={m} />
      <small>
        {m.at ? (
          <>
            {tr("最近检查")} <Time at={m.at} full />
          </>
        ) : (
          <>
            {tr("设置更新")} <Time at={m.updatedAt} full />
          </>
        )}
        {m.nextAt && m.issue && !m.checking ? (
          <>
            {' '}
            {tr("· 重试")} <Time at={m.nextAt} />
          </>
        ) : null}
      </small>
      {manage ? (
        <Editor key={m.revision} m={m} />
      ) : (
        <small>
          {tr("每")} {every(m.settings.interval)} {tr("检查一次 ·")} {m.settings.notify ? tr('已开启') : tr('未开启')}{tr("异常提醒")}
        </small>
      )}
    </div>
  );
}

function parseDescription(raw: string, items: Monitor[]) {
  let x;
  try {
    x = JSON.parse(raw);
  } catch {
    return tr('请检查 JSON 格式');
  }
  if (!x || x.version !== 1 || !['https', 'gpu', 'service'].includes(x.kind)) return tr('此协议需要兼容的服务器采集适配器');
  if (Object.keys(x).some((k) => !['version', 'kind', 'target', 'interval', 'notify'].includes(k)))
    return tr('描述仅接受已有目标 ID 和监控偏好，不能指定地址、文件或脚本');
  const m = items.find((t) => t.id === x.target && t.kind === x.kind);
  if (!m) return tr('请先在服务器登记目标，或检查是否已经添加');
  if (!m.intervals.includes(x.interval) || typeof x.notify !== 'boolean') return tr('检查间隔或提醒选项无效');
  return { target: m.id, interval: Number(x.interval), notify: Boolean(x.notify) };
}
export function MonitorAdd() {
  const { items, ready, manage, error } = useMonitors();
  const choices = items.filter((m) => !m.settings);
  const [key, select] = useState('');
  const [text, input] = useState('');
  const [preset, set] = useState<Initial>();
  const [warning, warn] = useState('');
  const selected = choices.find((m) => m.id === key);
  if (!ready || error) return <Problem />;
  if (!manage) return <Empty>{tr("请在管理设备添加监控")}</Empty>;
  return (
    <div className="form">
      {choices.length ? (
        <Field label={tr("服务器已授权的目标")}>
          <select
            value={key}
            onChange={(e) => {
              select(e.target.value);
              set(undefined);
              warn('');
            }}
          >
            <option value="">{tr("选择一个目标")}</option>
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {monitorName(m)} · {source(m)}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p>{tr("没有可添加的目标。可请管理员在服务器的监控目录登记 HTTPS 网站或 GPU 采集器。")}</p>
      )}
      <details>
        <summary>{tr("粘贴监控描述")}</summary>
        <Field label={tr("JSON · 版本 1")}>
          <textarea
            value={text}
            maxLength={1024}
            rows={4}
            onChange={(e) => {
              input(e.target.value);
              warn('');
            }}
            placeholder={JSON.stringify({
              version: 1,
              kind: choices[0]?.kind ?? 'https',
              target: choices[0]?.id ?? 'site',
              interval: 300,
              notify: false,
            })}
          />
        </Field>
        <button
          className="link"
          onClick={() => {
            const result = parseDescription(text, choices);
            if (typeof result === 'string') {
              select('');
              warn(result);
              return;
            }
            warn('');
            select(result.target);
            set(result);
          }}
        >
          {tr("预览配置")}
        </button>
        {warning && (
          <small className="caution" role="alert">
            {warning}
          </small>
        )}
      </details>
      {selected && <Editor key={key + JSON.stringify(preset)} m={selected} initial={preset} />}
    </div>
  );
}
export function MonitorProposals({ message }: { message: Message }) {
  const drafts = useProposals(message);
  return drafts.length ? <ProposalCards drafts={drafts} /> : null;
}
function ProposalCards({ drafts }: { drafts: Proposal[] }) {
  const { items } = useMonitors();
  return drafts.map((p) => {
    const m = items.find((t) => t.id === p.target);
    if (!m || m.revision !== p.revision) return null;
    return (
      <section className="mon-proposal" key={p.id}>
        <h3>
          <Activity size={16} />
          {m.settings ? tr('调整监控 ·') : tr("添加监控 ·")} {monitorName(m)}
        </h3>
        <small>
          {source(m)} · <Time at={p.at} />
        </small>
        {m.settings && <small>{tr('当前设置')} · {m.settings.paused ? tr('已暂停') : tr('运行中')} · {every(m.settings.interval)} · {m.settings.notify ? tr('提醒已开启') : tr('提醒已关闭')}</small>}
        <Editor m={m} proposal={p} />
      </section>
    );
  });
}
