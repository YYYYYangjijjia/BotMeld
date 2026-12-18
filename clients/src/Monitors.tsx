import { useState } from 'react';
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

const icons = { host: Server, https: Globe, gpu: Cpu };
const issues = { unavailable: '未采集到数据', http: '响应异常', timeout: '检查超时', stale: '读数已过期' };
const pct = (part: number, total: number) => Math.round((100 * part) / total);
const giB = (mib: number) => (mib / 1024).toFixed(1) + ' GiB';
const every = (s: number) => (s === 3600 ? '1 小时' : s < 60 ? s + ' 秒' : s / 60 + ' 分钟');
const usage = ({ total, available }: { total: number; available: number }) => pct(total - available, total);
const capacity = ({ total, available }: { total: number; available: number }) =>
  giB((total - available) / 1048576) + ' / ' + giB(total / 1048576);
function status(m: Monitor, error?: string) {
  if (error) return '暂不可用';
  if (m.settings?.paused) return '已暂停';
  if (m.issue) return issues[m.issue];
  if (!m.reading) return '采集中…';
  if (m.reading.kind === 'gpu') return '采样正常';
  if (m.reading.kind === 'https' && m.reading.status >= 300) return '重定向';
  return '正常';
}
function source(m: Monitor) {
  if (m.kind === 'https') return 'HTTPS · ' + m.hostname;
  if (m.kind === 'gpu') return m.snapshot ? 'GPU · 采集器快照' : 'GPU · 本机 NVIDIA';
  return 'Linux 主机 · 工作目录所在磁盘';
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
      label={(pinned ? '取消置顶' : '置顶到左栏') + ' · ' + m.name}
      aria-pressed={pinned}
      size={15}
      className="mon-pin"
      onClick={() => {
        say(pinned ? '已取消置顶，监控设置不变' : '已置顶到此设备的左栏');
        setPrefs({
          collapsed: pinned && prefs.collapsed,
          pins: pinned ? prefs.pins.filter((id) => id !== m.id) : [...prefs.pins, m.id],
        });
      }}
    />
  );
}

function Card({ item: m, compact = false }: { item: Monitor; compact?: boolean }) {
  const { open } = useUI();
  const { error } = useMonitors();
  const Glyph = icons[m.kind];
  const { reading: r } = m;
  const state = status(m, error);
  const last = r?.kind === 'gpu' ? r.sampledAt : m.at;
  const tip = [m.name, state, last && new Date(last).toLocaleString('zh-CN', { hour12: false })]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="mon-cell" data-health={m.issue || error ? 'warn' : r ? 'ok' : 'unknown'}>
      <button
        type="button"
        className="mon-card"
        title={tip}
        aria-label={'查看监控详情 · ' + m.name}
        onClick={() => open({ kind: 'monitorDetail', id: m.id })}
      >
        <span className="mon-name">
          <Glyph size={compact ? 14 : 17} />
          <b className="clip">{m.name}</b>
          <span className="mon-dot" aria-label={state} />
        </span>
        {r?.kind === 'host' ? (
          <span className="mon-host">
            {(
              [
                ['CPU', r.cpu],
                ['内存', usage(r.memory)],
                ['磁盘', usage(r.disk)],
              ] as const
            ).map(([key, v]) => (
              <span key={key}>
                <small>{key}</small>
                <b>{v}%</b>
                <Bar percent={v} />
              </span>
            ))}
          </span>
        ) : r?.kind === 'https' ? (
          <span className="mon-stats">
            <b>HTTP {r.status}</b>
            <small>{r.latencyMs} ms</small>
          </span>
        ) : r?.kind === 'gpu' ? (
          <>
            <span className="mon-stats">
              <b>{r.cards.length} 卡</b>
              <small>单卡空余最多 {giB(Math.max(...r.cards.map((c) => c.totalMiB - c.usedMiB)))}</small>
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

export function MonitorDock() {
  const { open } = useUI();
  const { items, error, prefs, setPrefs } = useMonitors();
  const pins = items.filter((m) => m.settings && prefs.pins.includes(m.id));
  const alerts = pins.filter((m) => m.issue).length;
  return (
    <section className="mon-dock" aria-label="置顶监控">
      <div className="row">
        <button className="mon-entry" aria-label="打开状态概览" onClick={() => open({ kind: 'monitors' })}>
          <Activity size={15} />
          状态概览
          {error ? (
            <span className="caution">未同步</span>
          ) : (
            alerts > 0 && <span className="caution">{alerts} 项异常</span>
          )}
          <ChevronRight size={13} />
        </button>
        {!!pins.length && (
          <Icon
            size={15}
            icon={prefs.collapsed ? ChevronRight : ChevronDown}
            aria-expanded={!prefs.collapsed}
            label={prefs.collapsed ? '展开监控' : '收起监控'}
            onClick={() => setPrefs({ ...prefs, collapsed: !prefs.collapsed })}
          />
        )}
      </div>
      {!!pins.length && !prefs.collapsed && (
        <div className="mon-mini scroll">
          {pins.map((m) => (
            <Card key={m.id} item={m} compact />
          ))}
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
  const { data, open, online } = useUI();
  return (
    <section>
      <h3>服务器连接</h3>
      <Row
        icon={Device}
        titleText={data.account?.name ?? '当前设备'}
        detail={online ? '已连接 · 设备管理' : '等待重连'}
        onClick={() => open({ kind: 'devices' })}
      />
      <Row
        icon={Cloud}
        titleText="Codex"
        detail={data.engine ? (data.engine.signedIn ? '已登录 · 模型与用量' : '未登录') : '检查登录与用量'}
        onClick={() => open({ kind: 'engine' })}
      />
      {/* Additional server-authorized service adapters share this view. */}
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
          状态概览
        </button>
        <button aria-pressed={services} onClick={() => switchTo(true)}>
          服务连接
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
              监控项 <small>{live.length}</small>
            </h3>
            {manage && (
              <button className="link" onClick={() => open({ kind: 'monitorAdd' })}>
                <Plus size={14} />
                添加监控
              </button>
            )}
            <Icon icon={RefreshCw} size={15} label="同步最新状态" onClick={refresh} />
          </div>
          <div className="mon-grid" data-count={Math.min(4, live.length)}>
            {live.map((m) => (
              <Card item={m} key={m.id} />
            ))}
          </div>
          <small>图钉只影响此设备的左栏显示。{!manage && '请使用管理设备更改监控设置。'}</small>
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
        {m.issue === 'unavailable' && m.kind === 'gpu' ? '无法读取 GPU 数据，请检查采集器。' : status(m)}
      </Empty>
    );
  if (r.kind === 'host')
    return (
      <>
        <Metric label="CPU" percent={r.cpu} />
        <Metric label="内存" percent={usage(r.memory)} detail={capacity(r.memory)} />
        <Metric label="磁盘" percent={usage(r.disk)} detail={capacity(r.disk)} />
        <small>按 Linux 主机统计。内存按可用内存折算，磁盘按工作目录所在文件系统的可用空间折算。</small>
      </>
    );
  if (r.kind === 'https')
    return (
      <>
        <div className="mon-response">
          <b>HTTP {r.status}</b>
          <span>{r.latencyMs} ms</span>
        </div>
        <small>
          检查 HTTPS HEAD 的首次响应，包含域名解析和 TLS 握手耗时。重定向后的页面与业务功能需另行确认。
        </small>
      </>
    );
  return (
    <>
      <small>
        采集时间 <Time at={r.sampledAt} full /> · {r.cards.length} 张卡
      </small>
      {r.cards.map((card, i) => (
        <div key={i} className="mon-gpu">
          <h3>
            GPU {i} · {card.name}
          </h3>
          <Metric
            label="显存"
            percent={pct(card.usedMiB, card.totalMiB)}
            detail={giB(card.usedMiB) + ' / ' + giB(card.totalMiB)}
          />
          <small>
            剩余 {giB(card.totalMiB - card.usedMiB)} · 利用率{' '}
            {card.utilization === null ? '未知' : card.utilization + '%'}
          </small>
        </div>
      ))}
      <small>采样只反映当时的资源占用。运行前请另行确认节点连通性、使用权限和调度队列。</small>
    </>
  );
}

// Same validator, editor and confirmation path for a catalog entry and a Bot draft.
type Initial = Pick<Proposal, 'interval' | 'notify'>;
function Editor({ m, proposal, initial }: { m: Monitor; proposal?: Proposal; initial?: Initial }) {
  const { api, open, back, online } = useUI();
  const { manage, refresh, error } = useMonitors();
  const cfg = m.settings;
  const { busy, run } = useAction();
  const start = proposal ?? initial ?? cfg;
  const [interval, setInterval] = useState(start?.interval ?? 300);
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
      cfg ? (paused ? '监控已暂停' : '监控设置已更新') : '已添加监控 · ' + m.name,
    );
  const dirty = !cfg || cfg.interval !== interval || cfg.notify !== notify;
  return (
    <div className="mon-editor">
      <div className="setting">
        <label className="check">
          检查间隔
          <select
            aria-label={'检查间隔 · ' + m.name}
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
          异常与恢复提醒
        </label>
      </div>
      <small>服务器全局 · 所有已配对设备可见{notify && '，状态变化时发送收件箱提醒'}</small>
      {stale && <small className="caution">设置已有变化，请返回后重新打开。</small>}
      <div className="row">
        {proposal && (
          <button className="link" disabled={disabled} onClick={() => void run(() => send('dismiss'))}>
            忽略
          </button>
        )}
        {cfg && m.kind !== 'host' && (
          <Icon
            icon={Trash2}
            label="移除监控"
            disabled={disabled}
            onClick={() =>
              open({
                kind: 'confirm',
                title: '移除监控',
                action: '确认移除',
                danger: true,
                description: '停止所有设备对「' + m.name + '」的监控和提醒。服务器保留已授权的目标。',
                onConfirm: () => send('remove'),
              })
            }
          />
        )}
        <span className="fill" />
        {cfg && (
          <button className="secondary" disabled={disabled} onClick={() => save(!cfg.paused)}>
            {cfg.paused ? <Play size={14} /> : <Pause size={14} />}
            {cfg.paused ? '恢复监控' : '暂停监控'}
          </button>
        )}
        <button className="primary" disabled={disabled || !dirty} onClick={() => save(cfg?.paused ?? false)}>
          {cfg ? '保存' : '确认添加'}
        </button>
      </div>
    </div>
  );
}

export function MonitorDetail({ id }: { id: string }) {
  const { items, ready, error, manage, refresh } = useMonitors();
  const m = items.find((i) => i.id === id);
  if (!ready || error) return <Problem />;
  if (!m?.settings) return <Empty>该监控已移除</Empty>;
  return (
    <div className="form">
      <div className="row">
        <div className="fill">
          <h3>
            {m.name} <small className={m.issue ? 'caution' : ''}>{status(m)}</small>
          </h3>
          <small>{source(m)}</small>
        </div>
        <PinButton item={m} />
        <Icon icon={RefreshCw} size={15} label="同步最新状态" onClick={refresh} />
      </div>
      <Measurements m={m} />
      <small>
        {m.at ? (
          <>
            最近检查 <Time at={m.at} full />
          </>
        ) : (
          <>
            设置更新 <Time at={m.updatedAt} full />
          </>
        )}
        {m.nextAt && m.issue && !m.checking ? (
          <>
            {' '}
            · 重试 <Time at={m.nextAt} />
          </>
        ) : null}
      </small>
      {manage ? (
        <Editor key={m.revision} m={m} />
      ) : (
        <small>
          每 {every(m.settings.interval)} 检查一次 · {m.settings.notify ? '已开启' : '未开启'}异常提醒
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
    return '请检查 JSON 格式';
  }
  if (!x || x.version !== 1 || !['https', 'gpu'].includes(x.kind)) return '此协议需要兼容的服务器采集适配器';
  if (Object.keys(x).some((k) => !['version', 'kind', 'target', 'interval', 'notify'].includes(k)))
    return '描述仅接受已有目标 ID 和监控偏好，不能指定地址、文件或脚本';
  const m = items.find((t) => t.id === x.target && t.kind === x.kind);
  if (!m) return '请先在服务器登记目标，或检查是否已经添加';
  if (!m.intervals.includes(x.interval) || typeof x.notify !== 'boolean') return '检查间隔或提醒选项无效';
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
  if (!manage) return <Empty>请在管理设备添加监控</Empty>;
  return (
    <div className="form">
      {choices.length ? (
        <Field label="服务器已授权的目标">
          <select
            value={key}
            onChange={(e) => {
              select(e.target.value);
              set(undefined);
              warn('');
            }}
          >
            <option value="">选择一个目标</option>
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {source(m)}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p>没有可添加的目标。可请管理员在服务器的监控目录登记 HTTPS 网站或 GPU 采集器。</p>
      )}
      <details>
        <summary>粘贴监控描述</summary>
        <Field label="JSON · 版本 1">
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
          预览配置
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
    if (!m || m.settings) return null;
    return (
      <section className="mon-proposal" key={p.id}>
        <h3>
          <Activity size={16} />
          添加监控 · {m.name}
        </h3>
        <small>
          {source(m)} · <Time at={p.at} />
        </small>
        <Editor m={m} proposal={p} />
      </section>
    );
  });
}
