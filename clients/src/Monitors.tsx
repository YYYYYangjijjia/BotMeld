import { MonitorDisplay, cardIcons } from './MonitorDisplay.tsx';
import type { CustomCard } from './monitorState.tsx';
import { Reveal } from './Reveal.tsx';
import { GPUReading } from './Compute.tsx';
import { currency, health, searchMetrics, speechQuota, speechTime, summary } from './serviceHealth.ts';
import type { ServiceReading } from '../../server/src/monitors/accounts.ts';
import { tr, translated, locale } from './locale.ts';
import { useId, useState, useLayoutEffect, useRef } from 'react';
import {
  Activity,
  Check,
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
  Search,
  FolderKey,
  Server,
  Trash2,
} from 'lucide-react';
import { useAction, useUI } from './context.ts';
import { TextChevron, Empty, Field, Icon, Loading, ProjectIcon, Row, Time } from './shared.tsx';
import { connectionPinKey, useMonitors, useProposals, type Monitor, type Proposal } from './monitorState.tsx';
import type { Message, Project } from './api.ts';
import './monitors.css';
import { DeviceVoiceLink, VoiceLink } from './VoiceSettings.tsx';
import { ConnectionLink, ConnectionPin, SearchUsage } from './Connections.tsx';
import { usePinOrder } from './usePinOrder.ts';

type CardTitle = { id:string; name:string; provider?:Monitor['provider'] };
const monitorName=(m: CardTitle) =>
  m.id==='host' ? tr('服务器') : m.provider==='doubao-search' && m.name==='豆包搜索' ? tr('豆包搜索')
    : m.provider==='doubao' && m.name==='豆包语音' ? tr('豆包语音') : m.name;
const icons = { service:Cloud, host: Server, https: Globe, gpu: Cpu };
const issues = translated({ service:'服务返回错误', unavailable: '未采集到数据', http: '响应异常', timeout: '检查超时', stale: '读数已过期' });
const pct = (part: number, total: number) => Math.round((100 * part) / total);
const giB = (mib: number) => (mib / 1024).toFixed(1) + ' GiB';
const every = (s: number) => s === 86400 ? tr('24 小时') : s === 3600 ? tr('1 小时')
  : s < 60 ? s + tr(' 秒') : s / 60 + tr(' 分钟');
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
  if (m.provider === 'doubao-search') return tr('本地用量统计，不发起搜索');
  if (m.kind === 'service') return tr('服务可用性检查');
  if (m.kind === 'https') return 'HTTPS · ' + m.hostname;
  if (m.kind === 'gpu') return m.remote ? tr('GPU · SSH 只读采样') : m.snapshot ? tr('GPU · 采集器快照') : tr('GPU · 本机 NVIDIA');
  return tr('Linux 主机 · 工作目录所在磁盘');
}
function Bar({ percent, level }: { percent: number; level?: string }) {
  return (
    <span className="mon-track" data-level={level}>
      <i style={{ width: percent + '%' }} />
    </span>
  );
}
function PinButton({ item: m, mobile = false }: { item: CardTitle; mobile?: boolean }) {
  const { prefs, setPrefs } = useMonitors();
  const { say } = useUI();
  const pinned = prefs.pins.includes(m.id);
  return (
    <Icon
      icon={Pin}
      label={(pinned ? tr('取消置顶') : mobile ? tr('置顶到消息页速览') : tr('置顶到左栏')) + ' · ' + monitorName(m)}
      aria-pressed={pinned}
      size={15}
      className="mon-pin"
      onClick={() => {
        say(pinned ? tr('已取消置顶，监控设置不变')
          : mobile ? tr('已置顶到本机消息页速览') : tr('已置顶到此设备的左栏'));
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

export function MonitorSummary() {
  const { showOffline, open } = useUI();
  const { items, error } = useMonitors();
  const active = items.filter(m => !m.settings?.paused);
  const issue = active.some(warning);
  const available = !showOffline && !error && (issue || active.some(m => m.reading));
  const waiting = active.some(m => !m.reading || (m.reading.kind === 'service' && m.reading.state === 'busy'));
  const nodes = active.filter(m => m.kind === 'gpu');
  const cards = nodes.reduce((n, m) => n + (m.reading?.kind === 'gpu' ? m.reading.cards.length : 0), 0);
  const state = issue ? tr('监控异常') : waiting ? tr('采集中…') : tr('服务正常');
  const totals = nodes.length ? (nodes.length === 1 ? tr('1 节点') : tr('{0} 节点', nodes.length)) +
    (nodes.every(m => m.reading?.kind === 'gpu') ? ' · ' + cards + ' GPU' : '') : '';
  return (
    <button className="account-status" type="button" onClick={() => open({kind:'monitors'})}
      aria-label={tr('状态概览')} aria-description={available ? state + ' ' + totals : undefined}>
      {available ? <>
        <i className={issue ? 'warn' : waiting ? '' : 'ok'} />
        <strong>{state}</strong>
        <span className="clip">{totals}</span>
        <small>{tr('概览')}</small>
      </> : <><Activity size={15} /><span>{tr('状态概览')}</span></>}
      <ChevronRight size={14} />
    </button>
  );
}

function Card({ item: m, compact = false, mobile = false }: { item: Monitor; compact?: boolean; mobile?: boolean }) {
  const { open } = useUI();
  const { error } = useMonitors();
  const Glyph = icons[m.kind];
  const { reading: r } = m;
  const state = status(m, error);
  const idle = r?.kind === 'gpu' ? r.cards.filter(c => c.load === 'idle').length : 0;
  const free = r?.kind === 'gpu' ? giB(Math.max(...r.cards.map(c => c.totalMiB - c.usedMiB))) : undefined;
  const last = r?.kind === 'gpu' ? r.sampledAt : m.at;
  const metric = r?.kind === 'service' ? summary(r) : undefined;
  const quota = r?.kind === 'service' && r.state === 'verified' ? speechQuota(r.speechPack) : undefined;
  const note = quota?.label ?? (r?.kind === 'service' && r.account && r.state === 'verified' ? tr('账户余额') : state);
  const tip = [monitorName(m), state, metric !== state && metric, free && tr('单卡空余最多') + ' ' + free,
    last && new Date(last).toLocaleString(locale(), { hour12: false })]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="mon-cell" data-kind={m.kind}
      data-health={warning(m) || error ? 'warn' : r && !(r.kind==='service'&&r.state==='busy') ? 'ok' : 'unknown'}>
      <button
        type="button"
        className="mon-card"
        aria-description={tip}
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
            <b className="clip">{metric}</b>
            {compact && metric!==state && <small>{note}</small>}
            {quota && <Bar percent={quota.percent} level={quota.level} />}
            {!compact && !!r.search?.requests && <small>{searchMetrics(r.search).time}</small>}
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
                <span>{compact ? tr('最大空余') : mobile ? tr('空余') : tr('单卡空余最多')}</span>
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
            <small>{note}</small>
            <Time at={last} short={mobile} />
          </span>
        )}
      </button>
      {!compact && <PinButton item={m} mobile={mobile} />}
    </div>
  );
}

// Two columns, 6px between rows and 2px padding on each side of the grid.
const gridHeight = (rows: number, rowHeight: number) => rows * rowHeight + (rows - 1) * 6 + 4;
const minRow = 54;

function DisplayCard({ item, compact, mobile }: {item:CustomCard;compact?:boolean;mobile?:boolean}) {
  const {open}=useUI();
  const {error}=useMonitors();
  const Glyph=item.icon&&Object.hasOwn(cardIcons,item.icon)?cardIcons[item.icon]:Activity;
  return <div className="mon-cell" data-kind="custom">
    <button className="mon-card" type="button" aria-label={tr('查看监控详情 · ')+item.name}
      onClick={()=>open({kind:'monitorDetail',id:item.id})}>
      <span className="mon-name"><Glyph size={compact?14:17}/><b className="clip">{item.name}</b></span>
      {error?<small>{error}</small>:<MonitorDisplay language={locale()} card={item} size={compact?'compact':'standard'}/>}
    </button>
    {!compact&&<PinButton item={item} mobile={mobile}/>}
  </div>;
}

function usePinnedCards() {
  const { items, services, prefs, cards } = useMonitors();
  const pins = items.filter((m) => m.settings && prefs.pins.includes(m.id));
  const pinnedCards = new Map([
    ...cards.filter(c=>prefs.pins.includes(c.id)).map(c=>[c.id,<DisplayCard item={c} key={c.id} compact/>] as const),
    ...pins.map(m => [m.id, <Card key={m.id} item={m} compact />] as const),
    ...services.map(s => {
      const id = connectionPinKey(s.serviceId);
      return [id, <ConnectionPin key={id} service={s} />] as const;
    }),
  ]);
  const order = prefs.pins.filter(id => pinnedCards.has(id));
  const alerts = pins.filter(warning).length + services.filter((s) => s.status === 'error').length;
  return { order, cards: order.map(id => pinnedCards.get(id)), alerts };
}

export function PhonePins() {
  const { cards } = usePinnedCards();
  return cards.length ? <div className="mon-mini">{cards}</div> : null;
}

export function MonitorDock() {
  const { open, phone } = useUI();
  const { error, prefs, setPrefs } = useMonitors();
  const { order, cards, alerts } = usePinnedCards();
  const rows = Math.ceil(order.length / 2);
  const hasPins = order.length > 0;
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; y:number; height:number}>(undefined);
  const [moving, resize] = useState<number>();
  const [max, setMax] = useState(156);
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
      setMax(Math.max(gridHeight(1, minRow), Math.floor(cards.clientHeight + directory.clientHeight - 112)));
    });
    observer.observe(cards);
    observer.observe(directory);
    return () => { observer.disconnect(); drag.current=undefined; resize(undefined); };
  }, [adjustable]);
  // Only scroll when even the minimum rows would crowd out the chat list.
  const min = Math.min(max, gridHeight(rows, minRow));
  const clamp = (n:number) => Math.min(max, Math.max(min,Math.round(n)));
  const preferred = gridHeight(rows, rows === 1 ? 82 : rows === 2 ? 73 : 62);
  const height = clamp(moving ?? prefs.height ?? preferred);
  return (
    <section className="mon-dock" aria-label={tr("置顶监控")}>
      {adjustable && <div className="mon-resize" role="separator" aria-orientation="horizontal" tabIndex={0}
        aria-label={tr('调整状态概览高度')} data-hint={tr('上下拖动调整高度，双击恢复默认')}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={height}
        data-dragging={moving !== undefined || undefined}
        onPointerDown={e=>{
          if(e.button!==0 || drag.current) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={id:e.pointerId,y:e.clientY,height};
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
          const n = e.key==='Home'?min:e.key==='End'?max:height+(e.key==='ArrowUp'?20:-20);
          setPrefs({...prefs,height:e.key==='Enter'?undefined:clamp(n)});
        }} />}

      <div className="row">
        <button className="mon-entry" aria-haspopup="dialog" aria-label={tr("打开状态概览")}
          aria-description={adjustable && order.length > 1 ? tr('长按卡片并拖到另一张卡片上可交换位置') : undefined}
          onClick={() => open({ kind: 'monitors' })}>
          <Activity size={15} />
          {tr("状态概览")}
          {error ? (
            <span className="caution">{tr("未同步")}</span>
          ) : (
            alerts > 0 && <span className="caution">{alerts} {tr("项异常")}</span>
          )}
          <TextChevron size={13} />
        </button>
        {hasPins && (
          <Icon
            size={15}
            icon={ChevronRight}
            aria-expanded={!prefs.collapsed}
            label={prefs.collapsed ? tr('展开监控') : tr('收起监控')}
            onClick={() => setPrefs({ ...prefs, collapsed: !prefs.collapsed })}
          />
        )}
      </div>
      <Reveal open={hasPins && !prefs.collapsed}>
        <div className="mon-mini scroll" ref={list} data-fit={!phone || undefined} {...sort}
          style={!phone ? {height, maxHeight:'none', gridAutoRows:`minmax(${minRow}px, 1fr)`} : undefined}>
          {cards}
        </div>
      </Reveal>
    </section>
  );
}
function Problem() {
  const { error, refresh, sync } = useMonitors();
  const { online } = useUI();
  return <Loading error={sync?.busy ? undefined : error} retry={online && !sync ? refresh : undefined} />;
}
function SyncButton() {
  const { refresh, sync } = useMonitors();
  return <Icon className="mon-sync" icon={sync && !sync.busy ? Check : RefreshCw} size={15}
    label={tr('同步最新状态')} disabled={!!sync} aria-busy={!!sync?.busy} onClick={refresh} />;
}
function SyncStatus({ item }: { item?: Monitor }) {
  const { sync } = useMonitors();
  let text = item ? source(item) : '';
  if (sync?.busy) text = tr('正在同步');
  else if (sync) {
    text = tr('已同步');
    if (item?.checking) text = tr('服务器正在采样');
    else if (item?.reading) {
      // A GPU snapshot can be read several times without a new sample.
      const sampled = (m?: Monitor) => m?.reading?.kind === 'gpu' ? m.reading.sampledAt : m?.at;
      if (sampled(item) === sampled(sync.before.find(m => m.id === item.id)))
        text = tr('已同步，暂无新采样');
    }
  }
  return <small role="status" className={sync ? 'accent' : undefined}>{text}</small>;
}
function Connections() {
  const { home, data, open, showOffline } = useUI();
  return (
    <section>
      <h3>{tr("服务器连接")}</h3>
      <Row
        icon={Device}
        titleText={data.account?.name ?? tr('当前设备')}
        detail={!showOffline ? tr('已连接 · 设备管理') : tr('等待重连')}
        onClick={() => open({ kind: 'devices' })}
      />
      <Row
        icon={Cloud}
        titleText={home.chatEngines ? tr('引擎与用量') : 'Codex'}
        detail={home.chatEngines ? 'Codex · Claude Code · Antigravity' : tr('检查登录与用量')}
        onClick={() => open({ kind: 'engine', usageOnly:true })}
      />
      <ConnectionLink />
      {home.webSearchCn && home.connections && data.account?.manage && (
        <Row
          icon={Search}
          titleText={tr('豆包搜索')}
          detail={tr('中文网页搜索 · 凭据、权限与用量')}
          onClick={() => open({ kind: 'connections', search: true })}
        />
      )}
      <VoiceLink service/>
    </section>
  );
}

function Concurrency() {
  const { concurrency, manage, invalidate, error } = useMonitors();
  const { api, online } = useUI();
  const { run, busy } = useAction(false);
  const [draft, edit] = useState<{ revision: string; value: string }>();
  if (!concurrency) return null;
  const { occupied, limit, waiting, workerLimit, revision } = concurrency;
  const next = Number(draft?.value);
  const stale = draft && draft.revision !== revision;
  const valid = draft && /^\d+$/.test(draft.value) && Number.isSafeInteger(next) && next > 0;
  const disabled = !online || !!error || busy || stale || !valid || next === limit;
  return (
    <section className="field">
      <div className="row wrap">
        <strong className="push">{tr('会话并行上限')}</strong>
        <small>{tr('已占用 {0}/{1} · 排队 {2}', occupied, limit, waiting)}</small>
        {manage && !draft && (
          <button type="button" className="link" onClick={() => edit({ revision, value: String(limit) })}>
            {tr('调整')}
          </button>
        )}
      </div>
      {manage && draft && (
        <form className="row" onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          void run(async () => {
            try {
              await api.post('monitor', { kind: 'concurrency', revision: draft.revision, limit: next });
              edit(undefined);
            } finally {
              invalidate();
            }
          }, tr('并行上限已更新'));
        }}>
          <input aria-label={tr('会话并行上限')} className="fill" inputMode="numeric" required
            disabled={busy || stale} value={draft.value} onChange={e => edit({ ...draft, value: e.target.value })} />
          <button type="button" className="link" disabled={busy} onClick={() => edit(undefined)}>{tr('取消')}</button>
          <button className="primary" disabled={disabled}>{tr('保存')}</button>
        </form>
      )}
      {stale && <small className="caution">{tr('其他设备已更新此监控，请按最新设置重新确认。')}</small>}
      {draft && !stale && !valid && <small className="caution">{tr('请输入大于零的整数。')}</small>}
      <small>
        {tr('全服务器共享，Worker 最多占 {0} 路。', workerLimit)}
        {draft && tr('调整后立即生效，正在运行的会话会继续完成。')}
      </small>
    </section>
  );
}

export function MonitorCenter({ connections = false }: { connections?: boolean }) {
  const { open, phone } = useUI();
  // The monitor grid switches to desktop columns before the navigation does.
  const mobile = phone && window.innerWidth < 760;
  const { items, ready, manage, error, cards } = useMonitors();
  const [services, switchTo] = useState(connections);
  const overview = !services && ready && !error;
  const live = items.filter((m) => m.settings);
  return (
    <div className="form monitor-center">
      <div className="segments" data-page-tabs>
        <button aria-pressed={!services} onClick={() => switchTo(false)}>
          {tr("状态概览")}
        </button>
        <button aria-pressed={services} onClick={() => switchTo(true)}>
          {tr("服务连接")}
        </button>
      </div>
      {(!phone || overview) && (
        <div className="form scroll monitor-overview" inert={!overview}>
          {ready && <>
            <div className="row">
              <h3 className="fill">
                {tr("监控项")} <small>{live.length+cards.length}</small>
                <SyncStatus />
              </h3>
              {manage && (
                <button className="link" onClick={() => open({ kind: 'monitorAdd' })}>
                  <Plus size={14} />
                  {tr("添加监控")}
                </button>
              )}
              <SyncButton />
            </div>
            <div className="mon-grid" data-count={Math.min(4, live.length+cards.length)} data-mobile={mobile || undefined}>
              {live.map((m) => (
                <Card item={m} key={m.id} mobile={mobile} />
              ))}
              {cards.map(item=><DisplayCard key={item.id} item={item} mobile={mobile}/>)}
            </div>
            <Concurrency />
            <small>{mobile ? tr('在「消息」页右滑查看置顶项，仅在本机生效。') : tr('图钉只影响此设备的左栏显示。')}
              {!manage && tr('请使用管理设备更改监控设置。')}</small>
          </>}
        </div>
      )}
      {!overview && (
        <div className="form scroll monitor-overlay" key={services ? 'services' : 'problem'}>
          {services ? <Connections /> : <Problem />}
        </div>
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
function SpeechDetails({ m, reading: r }: { m: Monitor; reading: ServiceReading }) {
  const { api, online } = useUI();
  const { manage, invalidate } = useMonitors();
  const { busy, run } = useAction();
  const { speechPack: pack, speechPlan: plan } = r;
  const quota = speechQuota(pack);
  const refresh = () => void run(async () => {
    await api.post('monitor', { kind: 'refreshBill', target: m.id, revision: m.revision });
    invalidate();
  });
  return <>
    {quota ? (
      <div className="mon-speech-pack">
        <span>{quota.label}</span>
        <b>{speechTime(quota.left)}</b>
        <Bar percent={quota.percent} level={quota.level} />
        <small>{tr('已用 {0} / 共 {1}', speechTime(quota.usedHours), speechTime(quota.totalHours))}</small>
        {!!quota.additional && <small>{tr('其他语音包剩余 {0}', speechTime(quota.additional))}</small>}
        {pack?.state === 'verified' && pack.expiresAt && <small>{tr('有效期至')} <Time at={pack.expiresAt} full /></small>}
      </div>
    ) : pack && (
      <small>{pack.state === 'none' ? tr('未查到有效的语音时长包')
        : pack.state === 'denied' ? tr('缺少语音包查询权限')
        : pack.state === 'failed' ? tr('语音包余量暂不可用')
        : tr('配置火山引擎 IAM 后可查看语音包余量和账户余额。')}</small>
    )}
    {plan && <>
      {plan.payable !== undefined ? (
        <div className="mon-billing">
          <span><small>{tr('本月语音应付')}</small><strong>{currency(plan.payable, 'CNY')}</strong></span>
          {plan.hourlyPrice !== undefined && <span><small>{tr('按量单价')}</small>
            <strong>{tr('{0}/小时', currency(plan.hourlyPrice, 'CNY'))}</strong></span>}
        </div>
      ) : <small>{tr('本月语音账单暂不可用')}</small>}
      <div className="row">
        <small className="fill"><Time at={plan.checkedAt} full /></small>
        {manage && !m.settings?.paused && <button className="link" disabled={busy || !online || m.checking}
          onClick={refresh}>{tr('刷新账单')}</button>}
      </div>
    </>}
    {r.speechModel && <small>{tr('识别模型')} · {r.speechModel}</small>}
    {plan?.concurrency !== undefined && <small>{tr('并发上限 {0}', plan.concurrency)}</small>}
  </>;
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
              <div className="mon-billing">
                <span><small>{tr('账户余额')}</small><strong>{currency(r.account.balance, 'USD')}</strong></span>
                <span><small>{tr('免费额度')}</small><strong>{currency(r.account.freeCredit, 'USD')}</strong></span>
              </div>
            )}
            {!!r.platforms?.length && <small>{tr('已验证平台')} · {r.platforms.map(p =>
              p === 'xiaohongshu' ? tr('小红书') : p === 'weibo' ? tr('微博') : 'X / Twitter').join(' · ')}</small>}
            {!!r.account?.freeCredit && <small>{tr('部分接口仅支持余额支付。')}</small>}
            <small>{tr('核验 TikHub 账户和已授权平台的工具列表。后台不发起计费搜索。')}</small>
          </>
        )}
        {r.search && <SearchUsage stats={r.search} />}
        {r.provider === 'doubao' && <SpeechDetails m={m} reading={r} />}
        {r.provider === 'github' && (
          <>
            {r.state === 'verified' && r.githubLogin && <b>{summary(r)}</b>}
            <small>{tr('使用 GitHub 当前登录查询账号，不验证单个仓库的写入权限。')}</small>
          </>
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

function ProjectAccess({ m, projects, projectIds, selfRegister, disabled, permissionsChanged, onChange }: {
  m: Monitor;
  projects: Project[];
  projectIds: string[];
  selfRegister: string[];
  disabled: boolean;
  permissionsChanged: boolean;
  onChange: (project: string, mode: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const [query, search] = useState('');
  const [filter, select] = useState('all');
  const panel = useId();
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (expanded) section.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  const roots = new Map(m.nodeWorkspaces?.roots.map(r => [r.projectId, '~/' + r.root]));
  const many = projects.length > 4;
  const mode = (id: string) => selfRegister.includes(id) ? 'self' : projectIds.includes(id) ? 'access' : 'view';
  const granted = projects.filter(p => projectIds.includes(p.id));
  const term = many ? query.trim().toLowerCase() : '';
  // Keep the saved order while editing so that a row never jumps under the pointer.
  const matches = () => projects.filter(p =>
    (!term || p.name.toLowerCase().includes(term) || roots.get(p.id)?.toLowerCase().includes(term)) &&
    (!many || filter === 'all' || (filter === 'access' ? projectIds.includes(p.id) : mode(p.id) === filter))
  ).sort((a, b) => Number(!!m.projectIds?.includes(b.id)) - Number(!!m.projectIds?.includes(a.id)));
  return (
    <section ref={section} className="compute-grants">
      <button type="button" className="grant-summary" aria-expanded={expanded} aria-controls={panel}
        onClick={() => expand(!expanded)}>
        <FolderKey size={18} aria-hidden />
        <span>
          <strong>{tr('远程作业与文件访问')}</strong>
          <small>
            {tr('已授权 {0}/{1} 个项目', granted.length, projects.length)}
            {m.nodeWorkspaces && tr(' · 自助登记 {0}', granted.filter(p => selfRegister.includes(p.id)).length)}
            {permissionsChanged && <span className="caution">{tr(' · 未保存')}</span>}
          </small>
        </span>
        <ChevronDown size={16} aria-hidden />
      </button>
      <Reveal id={panel} open={expanded}>{() => {
        const rows = matches();
        return <>
        {many && <div className="grant-filters">
          <label>
            <Search size={15} aria-hidden />
            <input type="search" aria-label={tr('搜索项目或目录')} placeholder={tr('搜索项目或目录')}
              value={query} onChange={e => search(e.target.value)} />
          </label>
          <select aria-label={tr('筛选项目权限')} value={filter} onChange={e => select(e.target.value)}>
            <option value="all">{tr('全部项目')}</option>
            <option value="access">{tr('已授权')}</option>
            {m.nodeWorkspaces && <option value="self">{tr('Bot 自助登记')}</option>}
            <option value="view">{tr('仅查看 GPU')}</option>
          </select>
        </div>}
        <div className="grant-list">
          {rows.map(p => (
            <div key={p.id} className="compute-workspace" role="group" aria-label={p.name}>
              <ProjectIcon p={p} size={16} />
              <div>
                <b>{p.name}</b>
                {m.nodeWorkspaces && <small>{roots.get(p.id) ?? tr('未登记工作目录')}</small>}
              </div>
              <select aria-label={tr('{0} 的远程权限', p.name)} disabled={disabled} value={mode(p.id)}
                onChange={e => onChange(p.id, e.target.value)}>
                <option value="view">{tr('仅查看 GPU')}</option>
                <option value="access">{tr('远程访问')}</option>
                {m.nodeWorkspaces && <option value="self">{tr('Bot 自助登记')}</option>}
              </select>
            </div>
          ))}
          {!rows.length && <small className="grant-empty" role="status">{tr('没有匹配的项目')}</small>}
        </div>
        <small>{m.nodeWorkspaces
          ? tr('远程访问需已绑定目录。Bot 自助登记包含远程访问，允许项目 Bot 自主管理此节点的目录绑定。文件和作业仍按原权限执行。')
          : tr('所有项目均可查看 GPU。远程访问仍需已有文件和作业权限。')}</small>
      </>;
      }}</Reveal>
    </section>
  );
}

// Same validator, editor and confirmation path for a catalog entry and a Bot draft.
type Initial = Pick<Proposal, 'interval' | 'notify'>;
function Editor({ m, proposal, initial }: { m: Monitor; proposal?: Proposal; initial?: Initial }) {
  const { api, open, back, online, home } = useUI();
  const { manage, invalidate, error } = useMonitors();
  const cfg = m.settings;
  const { busy, run } = useAction();
  const start = proposal ?? initial ?? cfg;
  const [interval, setInterval] = useState(start?.interval ?? (
    m.provider==='doubao' && m.intervals.includes(86400) ? 86400 : m.kind === 'gpu' && m.intervals.includes(15) ? 15 : 300));
  const workspaces = m.nodeWorkspaces;
  const projects = workspaces ? home.projects : home.projects.filter(p => m.nodeProjects?.includes(p.id));
  const canGrant = projects.length > 0 && !proposal;
  const [projectIds, setProjectIds] = useState(() => m.projectIds ?? []);
  const [selfRegister, setSelfRegister] = useState(() => workspaces?.selfRegister ?? []);
  const change = (ids: string[], id: string, on: boolean) =>
    on ? [...new Set([...ids, id])] : ids.filter(v => v !== id);
  const permissionsChanged = projects.some(p => projectIds.includes(p.id) !== !!m.projectIds?.includes(p.id) ||
    selfRegister.includes(p.id) !== !!workspaces?.selfRegister.includes(p.id));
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
        ...(kind === 'save' && canGrant && {
          projectIds: projectIds.filter(id => home.projects.some(p => p.id === id)),
          ...(workspaces && { selfRegister: selfRegister.filter(id => home.projects.some(p => p.id === id)) }),
        }),
      });
    } finally {
      invalidate();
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
    (canGrant && permissionsChanged);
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
        <ProjectAccess m={m} projects={projects} disabled={disabled} projectIds={projectIds}
          selfRegister={selfRegister} permissionsChanged={permissionsChanged} onChange={(id, mode) => {
            setProjectIds(change(projectIds, id, mode !== 'view'));
            setSelfRegister(change(selfRegister, id, mode === 'self'));
          }} />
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
  const { items, ready, error, manage, cards } = useMonitors();
  const { open, home, phone } = useUI();
  const [picked, pick] = useState<string>();
  const entry = items.find(i => i.id === id);
  if (!ready || error) return <Problem />;
  const custom=cards.find(c=>c.id===id);
  if(custom) return <div className="form monitor-detail">
    <div className="row"><h3 className="fill">{custom.name}</h3><PinButton item={custom} mobile={phone}/><SyncButton /></div>
    {custom.sampledAt!==undefined&&<small><Time at={custom.sampledAt} /></small>}
    <div className="scroll form"><MonitorDisplay language={locale()} card={custom} size="detail"/></div>
  </div>;
  if (!entry?.settings) return <Empty>{tr("该监控已移除")}</Empty>;
  const paired = entry.provider === 'doubao' || entry.provider === 'doubao-search';
  const voice = paired ? items.find(i => i.settings && i.provider === 'doubao') : undefined;
  const search = paired ? items.find(i => i.settings && i.provider === 'doubao-search') : undefined;
  const tabs = voice && search ? [voice, search] : [];
  const m = tabs.find(i => i.id === picked) ?? entry;
  if (!m.settings) return <Empty>{tr("该监控已移除")}</Empty>;
  const speech = voice?.reading?.kind === 'service' ? voice.reading : undefined;
  const shared = speech?.sharedIam && search?.reading?.kind === 'service' && search.reading.sharedIam;
  const billing = (m === voice || shared) && speech?.billing;
  return (
    <div className="form monitor-detail">
      {!!tabs.length && <div className="segments" data-page-tabs>
        {tabs.map(item => <button key={item.id} aria-pressed={item.id === m.id}
          onClick={() => pick(item.id)}>{monitorName(item)}</button>)}
      </div>}
      {billing && billing.state !== 'unconfigured' && (
        <small className="mon-account">{billing.state === 'verified'
          ? tr(shared ? '共享火山账户余额 {0}' : '火山引擎账户可用余额 {0}', currency(billing.available, 'CNY'))
          : tr('账户余额读取失败')}</small>
      )}
      <div className="row">
        <div className="fill">
          <h3>
            {!tabs.length && monitorName(m)} <small className={warning(m) ? 'caution' : ''}>{status(m)}</small>
          </h3>
          <SyncStatus item={m} />
        </div>
        <PinButton item={m} />
        <SyncButton />
      </div>
      <Measurements key={m.id} m={m} />
      {home.speech && m.provider === 'doubao' && <>
        <DeviceVoiceLink />
        {manage && <section>
          <h3>{tr('服务器配置')}</h3>
          <Row icon={Cloud} titleText={tr('配置语音与火山引擎凭据')}
            onClick={() => open({kind:'voice',service:true})} />
        </section>}
      </>}
      {manage && home.webSearchCn && home.connections && m.provider === 'doubao-search' && (
        <Row icon={Search} titleText={tr('配置搜索与授权')}
          onClick={() => open({kind:'connections',search:true})} />
      )}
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
        <Editor key={m.id + ':' + m.revision} m={m} />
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
              interval: choices[0]?.provider==='doubao' && choices[0].intervals.includes(86400) ? 86400 : 300,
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
