import { copyText, connectionLabel } from './platform.ts';
import { UpdateEntry } from './Updates.tsx';
import { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CalendarClock,
  ChevronRight,
  Clock,
  Cloud,
  Copy,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Settings2,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { operationId, type Engine, type Member } from './api.ts';
import { HarnessLink } from './Harness.tsx';
import { VoiceLink } from './VoiceSettings.tsx';
import { inviteText } from './platform.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Avatar, Empty, Field, Footer, Icon, Loading, ProjectIcon, Row, Swatches, Time } from './shared.tsx';

function ArchivePolicy() {
  const { home, api, online } = useUI();
  const { run, busy } = useAction();
  const [value, set] = useState(String(home.quickArchiveDays));
  const days = Number(value);
  return (
    <section>
      <h3>独立对话</h3>
      <form
        className="row archive-policy"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () => api.call('quick', { commandId: operationId(), kind: 'settings', days }),
            '自动归档设置已保存',
          );
        }}
      >
        <label className="fill" htmlFor="archive-days">
          闲置后自动归档
        </label>
        <input
          id="archive-days"
          aria-label="自动归档天数"
          type="number"
          min={0}
          max={3650}
          required
          value={value}
          onChange={(e) => set(e.target.value)}
        />{' '}
        天
        <button
          className="secondary"
          type="submit"
          disabled={busy || !online || !value || days === home.quickArchiveDays}
        >
          保存
        </button>
      </form>
      <small>设为 0 关闭。所有设备共用，跳过置顶、未完成的工作和未发内容。</small>
    </section>
  );
}

export function Settings() {
  const { data, client, open, dark, setDark, say, home } = useUI();
  const { busy, run } = useAction();
  const test = client.api.platform.testNotification;
  const check = () =>
    void run(async () => {
      const ack = await test?.();
      if (ack && !ack.ok) throw Error(ack.error);
      if (ack && !ack.data) return;
      if (data.account === client.snapshot().account) {
        client.setNotify(true);
        if (test) say('系统已接受测试通知');
      }
    });
  return (
    <div className="form">
      <section>
        <h3>连接</h3>
        <Row
          icon={Monitor}
          titleText="服务器与设备"
          detail={data.account && connectionLabel(data.account)}
          onClick={() => open({ kind: 'devices' })}
        />
        <Row
          icon={Activity}
          titleText="服务与状态"
          detail="状态概览、监控提醒与服务连接"
          onClick={() => open({ kind: 'monitors' })}
        />
        <Row
          icon={Cloud}
          titleText="Codex 与用量"
          detail={data.engine ? (data.engine.signedIn ? '服务器已登录' : '未登录') : '查看登录状态与模型'}
          onClick={() => open({ kind: 'engine' })}
        />
        <HarnessLink />
      </section>
      <ArchivePolicy key={home.quickArchiveDays} />
      <section>
        <h3>此设备</h3>
        <VoiceLink/>
        <UpdateEntry />
        <div className="setting">
          <label className="check">
            <Bell size={16} />
            桌面通知
          </label>
          <div className="row">
            {data.notify && test && (
              <button className="link" disabled={busy} onClick={check}>
                测试通知
              </button>
            )}
            <input
              aria-label="桌面通知"
              type="checkbox"
              role="switch"
              disabled={busy}
              checked={data.notify}
              onChange={(e) => (e.target.checked ? check() : client.setNotify(false))}
            />
          </div>
        </div>
        <small>窗口不在前台时提醒待办，不显示消息正文。退出应用后将停止通知。</small>
        <div className="setting">
          配色
          <Swatches />
        </div>
        <div className="setting">
          显示模式
          <button className="secondary" onClick={() => setDark(!dark)}>
            {dark ? <Moon size={14} /> : <Sun size={14} />}
            {dark ? '深色' : '浅色'}
          </button>
        </div>
      </section>
      <section>
        <h3>键盘操作</h3>
        {[
          ['全局搜索', 'Ctrl K'],
          ['新建对话', 'Ctrl N'],
          ['打开收件箱', 'Ctrl I'],
          ['切换导航栏', 'Ctrl B'],
          ['输入换行', 'Shift Enter'],
        ].map(([k, v]) => (
          <div className="setting" key={k}>
            {k}
            <kbd>{v}</kbd>
          </div>
        ))}
      </section>
    </div>
  );
}
export function Devices() {
  const { api, client, open, data, say } = useUI(),
    { run, busy } = useAction();
  const { value: info, error, retry } = useRead('devices', () => api.call('devices'), true);
  const [invite, set] = useState(''),
    [manage, setManage] = useState(false);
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
      title: '清除此设备的连接',
      description:
        '本机配对记录、本地草稿和未发送的消息会被清除。服务器上的会话会保留。如需撤销设备权限，请从另一台管理设备移除这台电脑。',
      action: '清除连接',
      danger: true,
      allowOffline: true,
      onConfirm: () => client.forget(),
    });
  return (
    <div className="form">
      <div className="notice">
        <Monitor size={18} />
        <div>
          {self.name}
          <small>{connectionLabel(self)}</small>
        </div>
      </div>
      {!self.persistent && (
        <small className="caution">系统安全存储不可用。配对、草稿和离线消息仅在本次运行期间保留。</small>
      )}
      <Row icon={Activity} titleText="服务连接" onClick={() => open({ kind: 'monitors', connections: true })} />
      <h3>已连接设备</h3>
      {info ? (
        info.devices.map((d) => (
          <div key={d.id} className="row device">
            {d.platform === 'windows' ? <Monitor size={18} /> : <Smartphone size={18} />}
            <div className="fill">
              <strong>{d.name}</strong>
              {self.deviceId === d.id && <small> · 当前设备</small>}
              <small className="block">
                {d.manage ? '管理设备' : '普通设备'} · 配对于 <Time at={d.createdAt} />
              </small>
            </div>
            {self.manage && self.deviceId !== d.id && (
              <button
                type="button"
                className="link danger"
                onClick={() =>
                  open({
                    kind: 'confirm',
                    title: '移除 ' + d.name,
                    description: '此设备将断开连接，已有凭据失效。需要重新配对才能再次访问。',
                    action: '撤销访问',
                    danger: true,
                    onConfirm: async () => {
                      await api.call('device', { kind: 'revoke', deviceId: d.id });
                      retry();
                    },
                  })
                }
              >
                移除
              </button>
            )}
          </div>
        ))
      ) : (
        <Loading error={error} retry={retry} />
      )}
      {self.manage && (
        <section className="form">
          <h3>配对另一台设备</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={manage}
              onChange={(e) => {
                set('');
                setManage(e.target.checked);
              }}
            />
            允许新设备管理其他设备
          </label>
          {invite ? (
            <>
              <small>三分钟内可用一次。仅在你自己的设备上输入。</small>
              <div className="row">
                <input
                  aria-label="新配对码"
                  readOnly
                  type="password"
                  value={invite}
                  onClick={(e) => e.currentTarget.select()}
                />
                <Icon
                  label="复制配对码"
                  icon={Copy}
                  onClick={() =>
                    void copyText(invite).then(
                      () => say('配对码已复制'),
                      () => say('复制失败，可选中后手动复制'),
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
                set(inviteText(await api.call('device', { kind: 'invite', manage })));
              })
            }
          >
            生成一次性配对码
          </button>
        </section>
      )}
      <button type="button" className="link danger" onClick={disconnect}>
        <LogOut size={15} />
        清除本机连接
      </button>
    </div>
  );
}
type Quota = NonNullable<Engine['quota']>['primary'];
function Meter({ q, label }: { q: Quota; label: string }) {
  if (!q) return null;
  const period = q.minutes
    ? q.minutes % 1440 === 0
      ? q.minutes / 1440 + ' 天'
      : q.minutes % 60 === 0
        ? q.minutes / 60 + ' 小时'
        : q.minutes + ' 分钟'
    : label;
  return (
    <div className="meter">
      <div className="row">
        <strong>{period}</strong>
        <span className="fill" />
        <span>剩余 {Math.floor(q.remainingPercent)}%</span>
      </div>
      <progress max={100} value={q.remainingPercent} />
      {q.resetsAt && (
        <small>
          <Time at={q.resetsAt * 1000} /> 重置
        </small>
      )}
    </div>
  );
}
const levels: Record<string, string> = {
  none: '无',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
};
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
      <Field label="模型">
        <select
          aria-label="模型"
          value={model}
          onChange={(e) => {
            change({ model: e.target.value || undefined });
          }}
        >
          <option value="">跟随引擎</option>
          {model && !current && (
            <option value={model} disabled>
              {model} · 暂不可用
            </option>
          )}
          {engine.models.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.isDefault ? ' · 默认' : ''}
            </option>
          ))}
        </select>
      </Field>
      {!!current?.efforts.length && (
        <Field label="推理强度">
          <select value={effort} onChange={(e) => change({ model, effort: e.target.value || undefined })}>
            <option value="">默认</option>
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
export function Models() {
  const { data, client, current: m, api, session, back } = useUI();
  const { busy, run } = useAction();
  const [model, setModel] = useState(m?.model ?? ''),
    [effort, setEffort] = useState(m?.effort ?? '');
  const { value, error, retry } = useRead('engine', async () => {
    await client.inspect();
    return client.snapshot().engine!;
  });
  const engine = data.engine ?? value;
  const current = engine?.models.find((v) => v.id === model);
  const blocked = !!(
    session?.active ||
    session?.queue.length ||
    session?.background ||
    session?.followups.length
  );
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api.post('work', {
            kind: 'model',
            sessionId: m?.sessionId,
            model: model || null,
            effort: effort || null,
          });
          back();
        }, '已保存，下轮执行生效');
      }}
    >
      <div className="row">
        <Cloud size={19} />
        <strong>Codex</strong>
        <small>{engine && (engine.signedIn ? '已登录' : '未登录')}</small>
        <span className="fill" />
        <Icon label="刷新引擎" icon={RefreshCw} onClick={retry} />
      </div>
      {(!engine || error) && <Loading error={error} retry={retry} />}
      {engine && (
        <>
          <div className="quota">
            <Meter q={engine.quota?.primary ?? null} label="主要额度" />
            <Meter q={engine.quota?.secondary ?? null} label="次要额度" />
            {!engine.quota && <small>本次未获得用量信息</small>}
          </div>
          {m && !m.direct ? (
            <>
              <div className="row">
                {!m.quick && <Avatar member={m} />}
                <b className="clip">{m.name}</b>
                <small>{m.quick ? '独立对话' : '当前会话'}</small>
              </div>
              <ModelPicker
                engine={engine}
                value={{ model, effort }}
                change={(v) => {
                  setModel(v.model ?? '');
                  setEffort(v.effort ?? '');
                }}
              />
              <small>
                {blocked ? '请在当前任务和待处理请求结束后更改模型。' : '下轮生效，沿用当前 Codex 会话。'}
              </small>
              <Footer busy={busy} disabled={blocked || (!!model && !current) || !engine.signedIn} />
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
  const { api, home, bot, open, online, go } = useUI();
  const b = (member ?? bot)!;
  const { value, error, retry } = useRead('grants' + b.id, () => api.call('desk', { botId: b.id }), true);
  return (
    <div className="form">
      <div className="row">
        <Avatar member={b} />
        <b>{b.name}</b>
        <Settings2 size={15} />
      </div>
      {!home.projects.length && <Empty>创建项目后，可以在这里授权。</Empty>}
      {!value ? (
        <Loading error={error} retry={retry} />
      ) : (
        home.projects.map((project) => {
          const grant = value.directory.projects.find((p) => p.id === project.id);
          const joined = home.members.find((m) => m.id === grant?.memberId);
          return (
            <div key={project.id} className="setting">
              <ProjectIcon p={project} />
              <b className="clip fill">{project.name}</b>
              {joined && (
                <Icon label="进入项目会话" icon={ChevronRight} onClick={() => go(joined.sessionId)} />
              )}
              <select
                disabled={!online}
                value={grant?.mode ?? 'none'}
                aria-label={project.name + ' 的访问范围'}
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
                    title: e.target.selectedOptions[0].textContent ?? '更改权限',
                    description:
                      b.name + ' · ' + project.name + '。权限调整后会重新核对任务和订阅的可见范围。',
                    action: '确认更改',
                    onConfirm: perform,
                    danger: mode === 'none',
                  });
                }}
              >
                <option value="none">无权限</option>
                <option value="view">只读访问</option>
                <option value="delegate">访问并委派</option>
                <option value="join">加入项目</option>
              </select>
            </div>
          );
        })
      )}
    </div>
  );
}
const localTime = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function Reminders({ member }: { member?: Member }) {
  const { home, api, bot: active, back, open } = useUI(),
    { busy, run } = useAction();
  const bot = member ?? active;
  const [when, schedule] = useState(() => localTime(Date.now() + 60 * 60 * 1000)),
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
            at: new Date(when).getTime(),
            text,
            mode: follow ? 'followup' : 'alert',
          });
          back();
        }, '提醒已保存');
      }}
    >
      <div className="row">
        <Avatar member={bot} />
        {bot?.name} <span className="fill" />
        <CalendarClock size={17} />
      </div>
      {!member && bot?.scope.kind === 'private' && (
        <Row
          icon={CalendarClock}
          titleText="周期任务"
          detail="每日、每周或跨项目简报"
          onClick={() => open({ kind: 'routines', member: bot })}
        />
      )}
      <Field label="时间" hint="使用本机时区。到时由服务器触发，客户端关闭期间的提醒可以在收件箱查看。">
        <input type="datetime-local" required value={when} onChange={(e) => schedule(e.target.value)} />
      </Field>
      <Field label="内容">
        <textarea maxLength={600} rows={3} required value={text} onChange={(e) => edit(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={follow} onChange={(e) => activate(e.target.checked)} />
        到时唤醒 {bot?.name} 跟进
      </label>
      {home.reminders
        .filter((t) => t.sessionId === sessionId)
        .map((t) => (
          <div className="row" key={t.id}>
            <Clock size={14} />
            <span className="clip">{t.text}</span>
            <span className="fill" />
            <Time at={t.at} />
            <Icon
              label="取消提醒"
              icon={Trash2}
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: '取消提醒',
                  description: t.text,
                  action: '取消提醒',
                  onConfirm: () =>
                    api.post('postBoard', { kind: 'cancelReminder', sessionId, reminderId: t.id }),
                })
              }
            />
          </div>
        ))}
      <Footer busy={busy} label="添加提醒" disabled={!text.trim()} />
    </form>
  );
}
