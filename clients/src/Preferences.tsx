import { isMobile } from './platform.ts';
import { CacheSettingsLink } from './LocalPreviews.tsx';
import { ContextOverview } from './NativeContext.tsx';
import {NotificationControl,TrayControl,DeviceNotifications,DeviceOperations,InviteQR,DeviceName,DevicePermission} from './DevicePreferences.tsx';
import { EngineUsage } from './EngineUsage.tsx';
import { ResetCredits } from './ResetCredits.tsx';
import { TransportSwitch } from './Connect.tsx';
import { Language } from './Language.tsx';
import { sharedInfo } from './recovery.ts';
import { tr, translated } from './locale.ts';
import { copyText, connectionLabel } from './platform.ts';
import { UpdateEntry } from './Updates.tsx';
import { useEffect, useState } from 'react';
import {
  Activity,
  Package,
  CalendarClock,
  Clock,
  Cloud,
  Copy,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Settings2,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { chatProviders, operationId, providerName, type Engine, type Member } from './api.ts';
import { quotaGroup, remaining, selectedModel, validMeter } from './quota.ts';
import { HarnessLink } from './Harness.tsx';
import { LibraryLink } from './Connections.tsx';
import { AmbientOptions } from './Ambient.tsx';
import { VoiceLink } from './VoiceSettings.tsx';
import { inviteText } from './platform.ts';
import { useAction, useRead, useUI } from './context.ts';
import { NavArrow, Avatar, Empty, Field, Footer, Icon, Loading, ProjectIcon, Row, DisplayMode, Swatches, Time } from './shared.tsx';

function ArchivePolicy() {
  const { home, api, online } = useUI();
  const { run, busy } = useAction();
  const [value, set] = useState(String(home.quickArchiveDays));
  const days = Number(value);
  return (
    <section>
      <h3>{tr("独立对话")}</h3>
      <form
        className="row archive-policy"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () => api.call('quick', { commandId: operationId(), kind: 'settings', days }),
            tr('自动归档设置已保存'),
          );
        }}
      >
        <label className="fill" htmlFor="archive-days">
          {tr("闲置后自动归档")}
        </label>
        <input
          id="archive-days"
          aria-label={tr("自动归档天数")}
          type="number"
          min={0}
          max={3650}
          required
          value={value}
          onChange={(e) => set(e.target.value)}
        />{' '}
        {tr("天")}
        <button
          className="secondary"
          type="submit"
          disabled={busy || !online || !value || days === home.quickArchiveDays}
        >
          {tr("保存")}
        </button>
      </form>
      <small>{tr("设为 0 关闭。所有设备共用，跳过置顶、未完成的工作和未发内容。")}</small>
    </section>
  );
}

export function Settings() {
  const { data, open, home, api, ambient, titlePet } = useUI();
  const pocket = titlePet?.pocket;
  return (
    <div className="form">
      <section><Language /></section>
      <section>
        <h3>{tr("服务器与工作台")}</h3>
        <Row
          icon={Monitor}
          titleText={tr("服务器与设备")}
          detail={data.account && connectionLabel(data.account)}
          onClick={() => open({ kind: 'devices' })}
        />
        <Row
          icon={Activity}
          titleText={tr("服务与状态")}
          detail={tr("状态概览、监控提醒与服务连接")}
          onClick={() => open({ kind: 'monitors' })}
        />
        <Row
          icon={Cloud}
          titleText={home.chatEngines ? tr('引擎与用量') : tr('Codex 与用量')}
          detail={home.chatEngines ? 'Codex · Claude Code · Antigravity' : tr('查看登录状态与模型')}
          onClick={() => open({ kind: 'engine', usageOnly:true })}
        />
        <CacheSettingsLink />
        <HarnessLink />
        {data.account?.manage && home.dreamPolicy && (
          <Row icon={Moon} titleText={tr('批量管理记忆整理')} detail={tr('Dreaming · 全局、项目和成员')}
            onClick={() => open({ kind: 'dreamPolicy' })} />
        )}
        <LibraryLink />
        {home.resourceBundles && data.account?.manage && <Row icon={Package} titleText={tr('自定义资源')}
          detail={tr('导出、导入与迁移')} onClick={()=>open({kind:'resources'})}/>}
      </section>
      <ArchivePolicy key={home.quickArchiveDays} />
      <section>
        <h3>{tr("此设备")}</h3>
        <VoiceLink/>
        {api.platform.kind!=='android' && <UpdateEntry />}
        <NotificationControl/>
        <TrayControl />
        {titlePet && (
          <>
            <h3>{tr('外观')}</h3>
            <div className="setting">
              <label htmlFor="title-pet">{tr('顶栏陪伴小宠')}</label>
              <input id="title-pet" type="checkbox" role="switch" checked={titlePet.enabled}
                onChange={event => titlePet.set(event.target.checked)} />
            </div>
            {pocket && titlePet.enabled && <>
              <div className="setting">
                {tr('小球尺寸')}
                <div className="ambient-choices pocket-sizes" role="group" aria-label={tr('小球尺寸')}>
                  {([22,26,30] as const).map(size=><button key={size} type="button" aria-pressed={pocket.size===size}
                    onClick={()=>pocket.change(size,pocket.tilt)}>{size===22?tr('小号'):size===26?tr('中号'):tr('大号')}</button>)}
                </div>
              </div>
              <div className="setting">
                <label htmlFor="pocket-tilt">{tr('重力感应')}</label>
                <input id="pocket-tilt" type="checkbox" role="switch" checked={pocket.tilt}
                  onChange={e=>pocket.change(pocket.size,e.target.checked)}/>
              </div>
              <small>{tr('小宠只在主页活动。若系统需要授权，轻点小宠开启重力感应。')}</small>
            </>}
          </>
        )}
        <Swatches layout="settings" />
        {home.visuals?.workshop && <button type="button" className="link" onClick={()=>open({kind:'visualWorkshop'})}>{tr('形象与主题包')}</button>}
        {ambient && (
          <div className="setting">
            {tr('聊天背景')}
            <div className="ambient-choices" role="group" aria-label={tr('聊天背景')}>
              <AmbientOptions {...ambient} />
            </div>
          </div>
        )}
        <div className="setting">
          {tr("显示模式")}
          <DisplayMode />
        </div>
      </section>
      {!isMobile(api.platform.kind)&&<section>
        <h3>{tr("键盘操作")}</h3>
        {[
          [tr('全局搜索'), 'Ctrl K'],
          [tr('新建对话'), 'Ctrl N'],
          [tr('打开收件箱'), 'Ctrl I'],
          [tr('切换导航栏'), 'Ctrl B'],
          [tr('输入换行'), 'Shift Enter'],
        ].map(([k, v]) => (
          <div className="setting" key={k}>
            {k}
            <kbd>{v}</kbd>
          </div>
        ))}
      </section>}
    </div>
  );
}
export function Devices() {
  const { api, client, open, data, say, home } = useUI(),
    { run, busy } = useAction();
  const { value: info, error, retry } = useRead('devices', () => api.call('devices'), true);
  const [invite, set] = useState('');
  const [grant, setGrant] = useState('standard');
  const owner = !!info?.self?.owner;
  useEffect(() => {
    set('');
    setGrant('standard');
  }, [info?.self?.permissionRevision]);
  useEffect(() => {
    if (invite) {
      const t = setTimeout(() => set(''), 180000);
      return () => clearTimeout(t);
    }
  }, [invite]);
  const self = data.account!;
  const disconnect = () =>
    open({
      kind: 'confirm',
      title: tr('清除此设备的连接'),
      description:
        tr('本机配对记录、本地草稿和未发送的消息会被清除。服务器上的会话会保留。如需撤销设备权限，请从另一台管理设备移除这台电脑。'),
      action: tr('清除连接'),
      danger: true,
      allowOffline: true,
      onConfirm: () => client.forget(),
    });
  return (
    <div className="form">
      <div className="notice">
        <Monitor size={18} />
        <div>
          {info?.devices.find(d=>d.id===self.deviceId)?.name??self.name}
          <small>{connectionLabel(self)}{home.serverVersion && ' · Server ' + home.serverVersion}</small>
        </div>
      </div>
      <TransportSwitch client={client} />
      {!self.persistent && (
        <small className="caution">{tr("系统安全存储不可用。配对、草稿和离线消息仅在本次运行期间保留。")}</small>
      )}
      <Row icon={Activity} titleText={tr("服务连接")} onClick={() => open({ kind: 'monitors', connections: true })} />
      <DeviceOperations/>
      <h3>{tr("已连接设备")}</h3>
      {info ? (
        info.devices.map((d) => (
          <div key={d.id} className="row device">
            {d.platform === 'windows' ? <Monitor size={18} /> : <Smartphone size={18} />}
            <div className="fill">
              <strong>{d.name}</strong>
              {(!d.owner || owner) && <DeviceName device={d} retry={retry}/>}
              {self.deviceId === d.id && <small> {tr("· 当前设备")}</small>}
              <small className="block">
                {d.platform==='ios'?'iOS':d.platform==='windows'?'Windows':'Android'} {d.client} · {d.online===undefined?'':d.online?tr('在线'):tr('离线')}
              </small>
              {d.lastActiveAt&&<small className="block">{tr('最近活跃')} <Time at={d.lastActiveAt}/></small>}
              {d.offers?.map(o=><small key={o.capability} className="block">
                {o.capability==='notification.show'?tr('系统通知'):o.capability} · {o.implementation==='native'?tr('原生'):tr('模拟')} · {o.system==='granted'?tr('可用'):o.system==='ask'?tr('等待系统授权'):tr('系统不可用或已拒绝')}
              </small>)}
              <div className="device-role">
                <DevicePermission device={d} editable={owner && self.deviceId !== d.id} retry={retry} />
                {owner && info.ownerTransfer && d.platform === 'windows' && !d.owner && d.id !== self.deviceId &&
                  <button type="button" className="link danger" disabled={!d.online} onClick={() => open({
                    kind:'confirm', title:tr('移交最高权限'), danger:true,
                    description:tr('确认将最高权限移交给「{0}」？本机将降为管理设备。两台设备会重新连接，之前生成的配对码全部失效。',d.name),
                    action:tr('确认移交'),
                    onConfirm:async () => {
                      try {
                        await api.call('device', {kind:'transferOwner', deviceId:d.id,
                          revision:d.permissionRevision, ownerRevision:info.self.permissionRevision});
                        set('');
                        setGrant('standard');
                      } finally { retry(); }
                    },
                  })}>{tr('移交最高权限')}</button>}
                <small>{tr("· 配对于")} <Time at={d.createdAt} /></small>
              </div>
            </div>
            {self.manage && self.deviceId !== d.id && (!d.owner || owner) && (
              <button
                type="button"
                className="link danger"
                onClick={() =>
                  open({
                    kind: 'confirm',
                    title: tr('移除 ') + d.name,
                    description: tr('此设备将断开连接，已有凭据失效。需要重新配对才能再次访问。'),
                    action: tr('撤销访问'),
                    danger: true,
                    onConfirm: async () => {
                      await api.call('device', { kind: 'revoke', deviceId: d.id });
                      retry();
                    },
                  })
                }
              >
                {tr("移除")}
              </button>
            )}
          </div>
        ))
      ) : (
        <Loading error={error} retry={retry} />
      )}
      {self.manage && (
        <section className="form">
          <h3>{tr("配对另一台设备")}</h3>
          <Field label={tr('新设备权限')}>
            <select value={grant} disabled={busy || !info}
              onChange={e => { set(''); setGrant(e.target.value); }}>
              <option value="standard">{tr('普通设备')}</option>
              <option value="manager">{tr('管理设备')}</option>
              {owner && <option value="windows">{tr('Windows 电脑 · 最高权限')}</option>}
            </select>
          </Field>
          <small>{grant === 'windows'
            ? tr('仅限受信任的 Windows 电脑，可更改其他设备的权限。')
            : grant === 'manager'
              ? tr('可接入项目、管理服务和配对设备。更改设备权限仍需最高权限。')
              : tr('可聊天和使用已接入的项目。')}</small>
          {invite ? (
            <>
              {grant !== 'windows' && <InviteQR origin={self.origin.startsWith('https://')?self.origin:info?.publicOrigin??''} invitation={invite}/>}
              <small>{tr("三分钟内可用一次。仅在你自己的设备上输入。")}</small>
              <div className="row">
                <input
                  aria-label={tr("新配对码")}
                  readOnly
                  type="password"
                  value={invite}
                  onClick={(e) => e.currentTarget.select()}
                />
                <Icon
                  label={tr("复制配对码")}
                  icon={Copy}
                  onClick={() =>
                    void copyText(invite).then(
                      () => say(tr('配对码已复制')),
                      () => say(tr('复制失败，可选中后手动复制')),
                    )
                  }
                />
              </div>
            </>
          ) : null}
          <button
            type="button"
            className="secondary"
            disabled={busy || !info}
            onClick={() =>
              void run(async () => {
                set(inviteText(await api.call('device', {
                  kind: 'invite', manage: grant !== 'standard', ...(grant === 'windows' && { windowsOnly: true }),
                })));
              })
            }
          >
            {tr("生成一次性配对码")}
          </button>
        </section>
      )}
      <DeviceNotifications/>
      <button type="button" className="link danger" onClick={disconnect}>
        <LogOut size={15} />
        {tr("清除本机连接")}
      </button>
    </div>
  );
}
type Quota = NonNullable<Engine['quota']>['primary'];
function Meter({ q, label }: { q: Quota; label: string }) {
  if (!q || !validMeter(q)) return null;
  const period = q.minutes
    ? q.minutes % 1440 === 0
      ? q.minutes / 1440 + tr(' 天')
      : q.minutes % 60 === 0
        ? q.minutes / 60 + tr(' 小时')
        : q.minutes + tr(' 分钟')
    : label;
  return (
    <div className="meter">
      <div className="row">
        <strong>{period}</strong>
        <span className="fill" />
        <span>{tr("剩余")} {q.remainingPercent}%</span>
      </div>
      <progress max={100} value={q.remainingPercent} />
      {q.resetsAt != null ? (
        <small>
          <Time at={q.resetsAt * 1000} full /> {tr("重置")}
        </small>
      ) : <small>{tr('未提供重置时间')}</small>}
    </div>
  );
}
const levels: Record<string, string> = translated({
  none: '无',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
});
import type { Choice } from './presets.ts';
export function ModelPicker({
  engine,
  value,
  change,
}: {
  engine: Engine;
  value: Choice;
  change: (v: Choice) => void;
}) {
  const { model = '', effort = '' } = value;
  const current = engine.models.find((v) => v.id === model);
  return (
    <div className="fields model-fields">
      <Field label={tr("模型")}>
        <select
          aria-label={tr("模型")}
          value={model}
          onChange={(e) => {
            change({ model: e.target.value || undefined });
          }}
        >
          <option value="">{tr("跟随引擎")}</option>
          {model && !current && (
            <option value={model} disabled>
              {model} {tr("· 暂不可用")}
            </option>
          )}
          {engine.models.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.isDefault ? tr(' · 默认') : ''}
            </option>
          ))}
        </select>
      </Field>
      {!!current?.efforts.length && (
        <Field label={tr("推理强度")}>
          <select value={effort} onChange={(e) => change({ model, effort: e.target.value || undefined })}>
            <option value="">{tr("默认")}</option>
            {current.efforts.map((l) => (
              <option key={l} value={l}>
                {levels[l] ?? l}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}
function ProviderPicker({ provider, change }: { provider: Member['provider']; change: (p: Member['provider']) => void }) {
  const { home } = useUI();
  if (!home.chatEngines) return null;
  return (
    <Field label={tr('对话引擎')}>
      <select value={provider ?? 'codex'} onChange={e => change(e.target.value === 'codex'
          ? undefined : e.target.value as Member['provider'])}>
        {chatProviders.map(p => <option key={p ?? 'codex'} value={p ?? 'codex'}>{providerName(p)}</option>)}
      </select>
      {provider && <small>{home.managedAttachments ? tr('常驻助手支持上传附件，实际解析能力因引擎而异。此引擎的独立对话仅支持文字。') : home.managedEngines ? tr('Bot 和 Worker 用所选引擎执行工作。独立对话仅支持文字，附件请使用 Codex。') : tr('文字私聊使用独立的引擎上下文。附件和派工工具仅在 Codex 可用，后台任务仍由 Codex 处理。')}</small>}
    </Field>
  );
}

export function ChatChoice({ value, change, ready }: {
  value: Choice; change: (v: Choice) => void; ready: (enabled: boolean) => void;
}) {
  const { data, client } = useUI();
  const provider = value.provider;
  const query = useRead('create-engine:' + provider, () => client.inspect(provider), false, !!provider);
  const engine = provider ? query.value : data.engine;
  useEffect(() => ready(!provider || !!engine?.signedIn), [engine, provider, ready]);
  return <>
    <ProviderPicker provider={provider} change={p => { ready(!p); change({ provider: p }); }} />
    {provider && !engine && <Loading {...query} />}
    {engine && !engine.signedIn && <small>{tr('未登录')}</small>}
    {engine && <ModelPicker engine={engine} value={value} change={v => change({ ...v, provider })} />}
  </>;
}

export function Models({usageOnly = false, initialProvider}: {usageOnly?: boolean; initialProvider?: Member['provider']}) {
  const { data, client, current: selectedMember, api, session, back, home, phone, online, answer, audience, project } = useUI();
  const m = usageOnly ? undefined : selectedMember;
  const [provider, pick] = useState(usageOnly ? initialProvider : m?.provider);
  const { busy, run } = useAction();
  const [model, setModel] = useState(m?.model ?? ''),
    [effort, setEffort] = useState(m?.effort ?? '');
  const { value, error, retry } = useRead('engine:' + provider, () => client.inspect(provider));
  const engine = (provider ? data.engines?.[provider] : data.engine) ?? value;
  const shared = !m || provider ? undefined : sharedInfo(session);
  const credit = engine?.quota?.credits;
  const plan = engine?.quota?.plan || engine?.plan;
  const current = engine?.models.find((v) => v.id === model);
  const pool = m && quotaGroup(engine, model);
  const showContext = m && !m.quick && !m.direct && !answer && !(audience.team && project) &&
    provider === m.provider && model === (m.model ?? '');
  const sameChoice = provider === m?.provider && model === (m?.model ?? '');
  const exhausted = session?.recovery?.category === 'quota' && sameChoice;
  const balance = online ? (exhausted ? 0 : remaining(engine, model || (sameChoice ? session?.model : undefined))) : undefined;
  const groups = phone && pool
    ? [pool, ...(engine?.groups ?? []).filter(g => g !== pool)]
    : engine?.groups;
  const picker = engine && m && !m.direct && (
    <ModelPicker engine={engine} value={{ model, effort }} change={v => {
      setModel(v.model ?? '');
      setEffort(v.effort ?? '');
    }} />
  );
  const quotaHold = session?.recovery?.status === 'failed' && session.recovery.reason === 'quota_exhausted';
  const blocked = !!(
    session?.active || session?.review || m?.nativeAway || data.staged[m?.sessionId ?? '']?.length ||
    (session?.queue.length && !quotaHold) ||
    session?.background ||
    session?.followups.length
  );
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (!m || m.direct || blocked || !engine?.signedIn || (provider && !value)) return;
          await api.post('work', {
            kind: 'model',
            provider: home.chatEngines ? provider ?? 'codex' : undefined,
            sessionId: m?.sessionId,
            model: model || null,
            effort: effort || null,
          });
          back();
        }, tr('已保存，下轮执行生效'));
      }}
    >
      {!m?.direct && (home.managedEngines || m?.role !== 'worker') && <ProviderPicker provider={provider} change={p => {
        pick(p); setModel(''); setEffort('');
      }} />}
      <div className="row">
        <Cloud size={19} />
        <strong>{providerName(provider)}</strong>
        <small>{engine && (engine.signedIn ? tr('已登录') : tr('未登录'))}</small>
        <span className="fill" />
        <Icon label={tr("刷新引擎")} icon={RefreshCw} onClick={retry} />
      </div>
      {showContext && <ContextOverview m={m} balance={balance}/>}
      {phone && picker}
      {shared && <small className="notice">{shared.text}</small>}
      {engine && !engine.signedIn && <small>{tr('在服务器登录 {0} 后，请刷新引擎。',providerName(provider))}</small>}
      {(!engine || error) && <Loading error={error} retry={retry} />}
      {error && provider && <small>{tr('请检查 Server 上的 {0} 是否已安装并登录。', providerName(provider))}</small>}
      {home.usageStats && <EngineUsage provider={provider ?? 'codex'} />}
      {engine && (
        <>
          {phone && m && !model && selectedModel(engine)?.name &&
            <small>{tr('跟随引擎')} · {selectedModel(engine)?.name}</small>}
          <div className="engine-balance">
            <div><small>{tr('套餐')}</small><strong>{plan?.replaceAll('_', ' ') || tr('未提供')}</strong></div>
            <div><small>{tr('剩余 credits')}</small><strong>{credit?.unlimited ? tr('不限量') : credit?.balance ?? tr('未提供')}</strong></div>
          </div>
          {!provider && <ResetCredits engine={engine} ready={!!value && !error} />}
          {provider === 'claude' && <small>{tr('免费重置次数 · 暂不支持查询和使用')}</small>}
          {groups?.map((group,i) => <section key={i}>
            <h3><span>{group.label}</span>{group === pool && <small className="accent"> · {tr('所选模型')}</small>}</h3>
            <div className="quota">
              <Meter q={group.primary} label={tr('主要额度')} />
              <Meter q={group.secondary} label={tr('次要额度')} />
              {!validMeter(group.primary) && !validMeter(group.secondary) && <small>{tr('本次未获得用量信息')}</small>}
            </div>
          </section>)}
          {engine.measuredAt && <small>{tr('用量更新于')} <Time at={engine.measuredAt} full /></small>}
          {!engine.groups?.length && <div className="quota">
            <Meter q={engine.quota?.primary ?? null} label={tr("主要额度")} />
            <Meter q={engine.quota?.secondary ?? null} label={tr("次要额度")} />
            {!validMeter(engine.quota?.primary) && !validMeter(engine.quota?.secondary) &&
              <small>{tr('本次未获得用量信息')}</small>}
          </div>}
          {phone && <small>{tr('额度耗尽时会通知你并保留消息。可等待恢复或手动切换引擎。')}</small>}
          {m && !m.direct ? (
            <>
              <div className="row">
                {!m.quick && <Avatar member={m} />}
                <b className="clip">{m.name}</b>
                <small>{m.quick ? tr('独立对话') : tr('当前会话')}</small>
              </div>
              {!phone && picker}
              <small>
                {blocked ? tr('请在当前任务和待处理请求结束后更改模型。') : quotaHold ? tr('切换到其他模型后继续未完成的回复，已暂停的会话仍保持暂停。') : provider !== m.provider && !m.quick && !m.direct ? tr('切换后恢复该引擎的会话，补充近期问答与工作变化。') : provider !== m.provider ? tr('下轮切换引擎。切回来时恢复各自的会话，跨引擎请引用需要的原文。') : tr('下轮生效，沿用当前引擎的会话。')}
              </small>
              <Footer busy={busy} disabled={blocked || (!!model && !current) || !engine.signedIn || (!!provider && !value)} />
            </>
          ) : (
            <div className="wrap">
              {engine.models.map((v) => (
                <span className="chip" key={v.id}>
                  {v.name}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </form>
  );
}

export function Access({ member }: { member?: Member }) {
  const { api, home, bot, open, online, go, data } = useUI();
  const b = (member ?? bot)!;
  const { value, error, retry } = useRead('grants' + b.id, () => api.call('desk', { botId: b.id }), true);
  const locked = !online || !data.account?.manage;
  const usage: Record<string, string> = {
    matters: tr('跟进事项'),
    board: tr('查阅共享板'),
    tasks: tr('查阅任务'),
    report: tr('读取报告'),
    contact: tr('联系项目成员'),
    delegate: tr('委派项目工作'),
  };
  const change = (
    projectId: string,
    title: string,
    description: string,
    kind: 'access' | 'channels' | 'subscribe',
    fields: Record<string, unknown>,
  ) => {
    open({
      kind: 'confirm',
      title,
      description,
      action: tr('确认更改'),
      onConfirm: async () => {
        await api.post(kind === 'subscribe' ? 'postBoard' : 'work', {
          kind,
          sessionId: b.sessionId,
          projectId,
          ...fields,
        });
        retry();
      },
    });
  };
  const policy = (label: string, mode: string, projectId?: string) => (
    <label className="row">
      <small className="fill">{label}</small>
      <select
        disabled={!online || !data.account?.manage}
        value={mode}
        onChange={(e) => {
          const next = e.target.value;
          open({
            kind: 'confirm',
            title: label,
            description: tr('此策略影响所有全局助手。手动授权会停止相应的自动访问、订阅和关联跟进。'),
            action: tr('确认更改'),
            onConfirm: async () => {
              await api.post('work', { kind: 'visitPolicy', mode: next, sessionId: b.sessionId, projectId });
              retry();
            },
          });
        }}
      >
        {projectId && <option value="inherit">{tr('跟随全局')}</option>}
        {value?.visits?.projects.some((p) => p.recent) && (
          <option value="collaborate">{tr('自主协作')}</option>
        )}
        <option value="visit">{tr('自主访问')}</option>
        <option value="manual">{tr('手动授权')}</option>
      </select>
    </label>
  );
  return (
    <div className="form">
      <div className="row">
        <Avatar member={b} />
        <b>{b.name}</b>
        <Settings2 size={15} />
      </div>
      {value?.visits && policy(tr('全局默认访问策略'), value.visits.policy)}
      {!home.projects.length && <Empty>{tr('创建项目后，可以在这里授权。')}</Empty>}
      {!value ? (
        <Loading error={error} retry={retry} />
      ) : (
        home.projects.map((project) => {
          const grant = value.directory.projects.find((p) => p.id === project.id);
          const rules = value.visits?.projects.find((p) => p.id === project.id);
          const joined = home.members.find((m) => m.id === (rules?.localId ?? grant?.memberId));
          const channels = rules?.automatic
            ? (rules.policy ?? value.visits?.policy) === 'collaborate'
            : grant?.mode === 'join' || grant?.mode === 'delegate';
          const scope = b.name + ' · ' + project.name;
          const sub = rules?.subscription;
          const labels: Record<string, string> = {
            message: tr('普通消息'),
            decision: tr('全队决定'),
            result: tr('成果'),
            exception: tr('异常'),
          };
          return (
            <section key={project.id}>
              <div className="setting">
                <ProjectIcon p={project} />
                <b className="clip fill">{project.name}</b>
                {joined && (
                  <Icon label={tr('进入项目会话')} icon={NavArrow} onClick={() => go(joined.sessionId)} />
                )}
                <select
                  disabled={locked}
                  value={rules?.automatic ? 'inherit' : (grant?.mode ?? 'none')}
                  aria-label={project.name + tr(' 的访问范围')}
                  onChange={(e) => {
                    const mode = e.target.value;
                    const perform = async () => {
                      await api.post('work', {
                        kind: 'access',
                        sessionId: b.sessionId,
                        projectId: project.id,
                        mode,
                      });
                      retry();
                    };
                    open({
                      kind: 'confirm',
                      title: e.target.selectedOptions[0].textContent ?? tr('更改权限'),
                      description:
                        b.name + ' · ' + project.name + tr('。权限调整后会重新核对任务和订阅的可见范围。'),
                      action: tr('确认更改'),
                      onConfirm: perform,
                      danger: mode === 'none',
                    });
                  }}
                >
                  {rules && <option value="inherit">{tr('跟随策略')}</option>}
                  <option value="none">{tr('无权限')}</option>
                  <option value="view">{tr('只读访问')}</option>
                  <option value="delegate">{tr('访问并委派')}</option>
                  <option value="join">{tr('加入项目')}</option>
                </select>
              </div>
              {rules?.automatic && grant && (
                <small>
                  {rules.temporary
                    ? tr('本轮只读访问')
                    : grant.mode === 'join'
                      ? tr('已自主加入')
                      : grant.mode === 'delegate'
                        ? tr('可请协调者派工')
                        : tr('正在自主跟进')}
                </small>
              )}
              {rules && policy(tr('本项目访问策略'), rules.policy ?? 'inherit', project.id)}
              {rules?.recent && (
                <>
                  {rules.localId && rules.departure !== 'left' && (
                    <div className="row">
                      <small className="fill">
                        {rules.departure === 'pending'
                          ? tr('正在交接，暂不接收新工作')
                          : tr('保留独立项目会话')}
                      </small>
                      <button
                        disabled={locked}
                        onClick={() => {
                          const pending = rules.departure === 'pending';
                          change(
                            project.id,
                            pending ? tr('取消退出') : tr('退出项目'),
                            scope +
                              ' · ' +
                              (pending
                                ? tr('恢复项目成员身份与全局访问。')
                                : tr('立即关闭全局访问，完成在手工作后将直属 Worker 交给协调者。')),
                            'access',
                            { mode: pending ? 'join' : 'leave' },
                          );
                        }}
                      >
                        {rules.departure === 'pending' ? tr('取消退出') : tr('退出项目')}
                      </button>
                    </div>
                  )}
                  <details>
                    <summary>{tr('协作权限与访问记录')}</summary>
                    {channels &&
                      (['contact', 'proxy'] as const).map((key) => {
                        if (key === 'proxy' && !rules.automatic) return null;
                        const label = key === 'contact' ? tr('允许向共享板发消息') : tr('允许请协调者派工');
                        return (
                          <label key={key} className="check">
                            <input
                              type="checkbox"
                              disabled={locked}
                              checked={rules[key]}
                              onChange={(e) =>
                                change(
                                  project.id,
                                  label,
                                  scope + ' · ' + (e.target.checked ? tr('启用') : tr('关闭')),
                                  'channels',
                                  { [key]: e.target.checked },
                                )
                              }
                            />
                            {label}
                          </label>
                        );
                      })}
                    {grant && !rules.temporary && (
                      <label className="row">
                        <small className="fill">
                          {tr('订阅')}
                          {sub?.active && ' · ' + sub.types.map((v) => labels[v]).join(' / ')}
                          {sub?.active && sub.wake && ' · ' + tr('有匹配消息时唤醒')}
                          {sub?.active && sub.expiresAt && <Time at={sub.expiresAt} full />}
                        </small>
                        <select
                          disabled={locked}
                          value={sub?.owner === 'user' ? (sub.active ? sub.mode : 'off') : 'inherit'}
                          onChange={(e) =>
                            change(
                              project.id,
                              tr('更新订阅'),
                              scope + ' · ' + e.target.selectedOptions[0].textContent,
                              'subscribe',
                              {
                                mode: e.target.value,
                                types: ['message', 'decision', 'result', 'exception'],
                                wake: false,
                              },
                            )
                          }
                        >
                          <option value="inherit">
                            {sub?.active && sub.owner === 'agent' ? tr('已自动订阅') : tr('跟随策略')}
                          </option>
                          <option value="once">{tr('仅下一次')}</option>
                          <option value="always">{tr('持续订阅')}</option>
                          <option value="off">{tr('关闭订阅')}</option>
                        </select>
                      </label>
                    )}
                    {rules.recent.length === 0 && <small>{tr('暂无访问记录')}</small>}
                    {rules.recent.map((r, i) => (
                      <div key={i} className="row">
                        <small className="fill">{usage[r.operation]}</small>
                        <Time at={r.at} full />
                      </div>
                    ))}
                  </details>
                </>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
const localTime = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function Reminders({ member }: { member?: Member }) {
  const { home, api, bot: active, back, open, phone } = useUI(),
    { busy, run } = useAction();
  const bot = member ?? active;
  const [when, schedule] = useState(() => localTime(Date.now() + 60 * 60 * 1000)),
    [title, setTitle] = useState(''),
    [text, edit] = useState(''),
    [follow, activate] = useState(false);
  const sessionId = bot!.sessionId;
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api.post('postBoard', {
            kind: 'remind',
            sessionId,
            ...(home.reminderTitles && title.trim() && { title: title.trim() }),
            at: new Date(when).getTime(),
            text,
            mode: follow ? 'followup' : 'alert',
          });
          back();
        }, tr('提醒已保存'));
      }}
    >
      <div className="row">
        <Avatar member={bot} />
        {bot?.name} <span className="fill" />
        {!phone && bot?.scope.kind === 'project' && <button type="button" className="link"
          onClick={()=>open({kind:'scheduleList',member:bot})}>{tr('查看全部')}</button>}
        <CalendarClock size={17} />
      </div>
      {!member && bot?.scope.kind === 'private' && (
        <Row
          icon={CalendarClock}
          titleText={tr("周期任务")}
          detail={tr("每日、每周或跨项目简报")}
          onClick={() => open({ kind: 'routines', member: bot })}
        />
      )}
      <Field label={tr("时间")} hint={tr("使用本机时区。到时由服务器触发，提醒可在收件箱和对应会话中查看。")}>
        <input type="datetime-local" required value={when} onChange={(e) => schedule(e.target.value)} />
      </Field>
      {home.reminderTitles && <Field label={tr('任务名称')}>
        <input maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder={tr('选填，建议 8–16 字')} />
      </Field>}
      <Field label={tr("内容")}>
        <textarea maxLength={600} rows={3} required value={text} onChange={(e) => edit(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={follow} onChange={(e) => activate(e.target.checked)} />
        {tr("到时唤醒")} {bot?.name} {tr("跟进")}
      </label>
      {home.reminders
        .filter((t) => t.sessionId === sessionId)
        .map((t) => (
          <div className="row" key={t.id}>
            <Clock size={14} />
            <div className="fill clip">
              {t.title && t.title !== t.text && <strong className="clip">{t.title}</strong>}
              <div className="clip">{t.text}</div>
            </div>
            <Time at={t.at} />
            <Icon
              label={tr("取消提醒")}
              icon={Trash2}
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: tr('取消提醒'),
                  description: t.text,
                  action: tr('取消提醒'),
                  onConfirm: () =>
                    api.post('postBoard', { kind: 'cancelReminder', sessionId, reminderId: t.id }),
                })
              }
            />
          </div>
        ))}
      <Footer busy={busy} label={tr("添加提醒")} disabled={!text.trim()} />
    </form>
  );
}
