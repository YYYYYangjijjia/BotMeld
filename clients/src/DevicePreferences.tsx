import { isMobile } from './platform.ts';
import { Bell, PanelBottomClose, Pencil, QrCode } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { useUI, useAction, useRead } from './context.ts';
import { deviceActions, capability } from './deviceSync.ts';
import { tr, translated } from './locale.ts';
import { Field, Icon, Time, Loading } from './shared.tsx';
import type { Device } from './api.ts';
import './device.css';
import type { DeviceLevel } from '../../server/src/devices.ts';

const levels = translated({
  standard: '普通设备',
  manager: '管理设备',
  owner: '最高权限',
} satisfies Record<DeviceLevel, Parameters<typeof tr>[0]>);

export function DevicePermission({
  device,
  editable,
  retry,
}: {
  device: Device;
  editable: boolean;
  retry: () => void;
}) {
  const { api, online, open, say } = useUI();
  const level = device.owner ? 'owner' : device.manage ? 'manager' : 'standard';
  if (!editable || device.permissionRevision === undefined)
    return <span className={device.owner ? 'accent' : ''}>{levels[level]}</span>;
  function change(next: DeviceLevel) {
    if (next === level) return;
    const effect =
      next === 'owner'
        ? tr('可更改其他设备的权限、接入项目和管理服务。仅授予你信任的 Windows 电脑。')
        : next === 'manager'
          ? tr('可接入项目、管理服务和配对设备。更改设备权限仍需最高权限。')
          : tr('仍可聊天和使用已接入的项目。将失去项目接入和服务管理权限。');
    open({
      kind: 'confirm',
      title: tr('更改「{0}」的权限', device.name),
      description:
        levels[level] +
        ' → ' +
        levels[next] +
        '\n' +
        effect +
        '\n' +
        tr('该设备将自动重连，保留配对和草稿。它之前生成的配对码将失效。'),
      action: tr('确认更改权限'),
      danger: next === 'owner' || next === 'standard' || level === 'owner',
      onConfirm: async () => {
        try {
          await api.call('device', {
            kind: 'permission',
            deviceId: device.id,
            level: next,
            revision: device.permissionRevision,
          });
          say(tr('已将「{0}」设为{1}', device.name, levels[next]));
        } finally {
          retry();
        }
      },
    });
  }
  return (
    <select
      className="device-permission"
      aria-label={tr('设备权限 · {0}', device.name)}
      disabled={!online}
      value={level}
      onChange={(e) => change(e.target.value as DeviceLevel)}
    >
      <option value="standard">{levels.standard}</option>
      <option value="manager">{levels.manager}</option>
      {device.platform === 'windows' && <option value="owner">{levels.owner}</option>}
    </select>
  );
}

export function TrayControl() {
  const { api, say } = useUI();
  const preference = api.platform.closeToTray;
  const [enabled, set] = useState<boolean>();
  const [busy, pending] = useState(false);
  useEffect(() => {
    if (!preference) return;
    let current = true;
    void preference().then((reply) => {
      if (current && reply.ok) set(reply.data);
    });
    return () => { current = false; };
  }, [preference]);
  if (!preference) return null;
  async function change(next: boolean) {
    pending(true);
    try {
      const reply = await preference!(next);
      if (!reply.ok) throw Error();
      set(reply.data);
    } catch {
      say(tr('无法更改托盘设置，请重试。'));
    } finally {
      pending(false);
    }
  }
  const label = tr('点击关闭时最小化到托盘');
  return (
    <>
      <div className="setting">
        <label className="check" htmlFor="close-to-tray"><PanelBottomClose size={16} />{label}</label>
        <input id="close-to-tray" type="checkbox" role="switch" checked={!!enabled}
          disabled={enabled === undefined || busy} onChange={(e) => void change(e.target.checked)} />
      </div>
      <small>{tr('关闭窗口后保持连接。单击托盘图标打开窗口，右键可退出 BotMeld。')}</small>
    </>
  );
}

export function NotificationControl() {
  const { data, client, say, api } = useUI();
  const { busy, run } = useAction();
  const test = api.platform.testNotification;
  const mobileShell = isMobile(api.platform.kind);
  const label = mobileShell ? tr('本机通知') : tr('桌面通知');
  const check = () =>
    void run(async () => {
      const ack = await test?.();
      if (ack && !ack.ok) throw Error(ack.error);
      if (ack && !ack.data) {
        if (mobileShell) say(api.platform.kind === 'android' ? tr('请在 Android 设置中允许 BotMeld 发送通知') : tr('请在 iOS 设置中允许 BotMeld 发送通知'));
        return;
      }
      if (data.account === client.snapshot().account) {
        await client.setNotify(true);
        if (test) say(tr('系统已接受测试通知'));
      }
    });
  const disabled = busy || data.savingNotifications;
  return (
    <>
      <div className="setting">
        <label className="check">
          <Bell size={16} />
          {label}
        </label>
        <div className="row">
          {data.notify && test && (
            <button type="button" className="link" disabled={disabled} onClick={check}>
              {tr('测试通知')}
            </button>
          )}
          <input
            aria-label={label}
            type="checkbox"
            role="switch"
            disabled={disabled}
            checked={data.notify}
            onChange={(e) => (e.target.checked ? check() : void run(() => client.setNotify(false)))}
          />
        </div>
      </div>
      <small>
        {mobileShell
          ? tr('仅在应用运行且已连接时提醒。应用挂起或退出后，重新打开可同步未读。')
          : tr('查看当前对话时不重复提醒。系统通知不显示聊天正文。退出后停止提醒。')}
      </small>
    </>
  );
}
const permission = translated({
  ask: '等待系统授权',
  denied: '系统不可用或已拒绝',
  granted: '已授权',
  unknown: '尚未确认',
});
export function BotPreference({ id, name }: { id: string; name?: string }) {
  const { data, client, online } = useUI();
  const { run, busy } = useAction();
  const prefs = data.notificationSettings;
  if (!prefs) return null;
  const choice = Object.hasOwn(prefs.bots, id) ? String(prefs.bots[id]) : '';
  return (
    <label className="setting alert-preference">
      <span>{name ?? tr('在此设备接收通知')}</span>
      <select
        value={choice}
        disabled={busy || !online || data.savingNotifications}
        onChange={(e) => {
          const bots = { ...prefs.bots };
          if (!e.target.value) delete bots[id];
          else bots[id] = e.target.value === 'true';
          void run(() => client.changeNotifications({ ...prefs, bots }));
        }}
      >
        <option value="">{tr('跟随本机默认')}</option>
        <option value="true">{tr('本机接收')}</option>
        <option value="false">{tr('本机静音')}</option>
      </select>
      {!name && !prefs.enabled && <small>{tr('本机通知总开关已关闭')}</small>}
    </label>
  );
}
export function DeviceNotifications() {
  const { data, client, api, members, online } = useUI();
  const { busy, run } = useAction();
  const prefs = data.notificationSettings;
  const status = data.systemPermission ?? 'unknown';
  return (
    <section>
      <NotificationControl />
      {prefs && (
        <>
          <small className="block">
            {api.platform.kind === 'windows' && status === 'granted'
              ? tr('Windows 支持通知，实际显示取决于系统设置')
              : permission[status]}
          </small>
          <label className="setting">
            {tr('默认接收 Bot 通知')}
            <input
              type="checkbox"
              role="switch"
              checked={prefs.defaultEnabled}
              disabled={!online || busy || data.savingNotifications}
              onChange={(e) => {
                const defaultEnabled = e.target.checked;
                void run(() => client.changeNotifications({ ...prefs, defaultEnabled }));
              }}
            />
          </label>
          <details className="device-prefs">
            <summary>{tr('按 Bot 设置本机通知')}</summary>
            {members
              .filter((m) => m.role === 'bot' && !m.quick && !m.direct && !m.departure)
              .map((m) => (
                <BotPreference key={m.id} id={m.id} name={m.name} />
              ))}
          </details>
        </>
      )}
    </section>
  );
}
export function DeviceName({ device, retry }: { device: Device; retry: () => void }) {
  const { data, api, online } = useUI();
  const { busy, run } = useAction();
  const [name, edit] = useState<string>();
  if (!data.notificationSettings || (!data.account?.manage && device.id !== data.account?.deviceId))
    return null;
  if (name === undefined)
    return <Icon icon={Pencil} label={tr('修改设备名称')} size={14} onClick={() => edit(device.name)} />;
  return (
    <div className="row rename-device">
      <input aria-label={tr('设备名称')} value={name} maxLength={48} onChange={(e) => edit(e.target.value)} />
      <button
        type="button"
        className="link"
        disabled={!name.trim() || busy || !online}
        onClick={() =>
          void run(async () => {
            await api.call('device', { kind: 'rename', deviceId: device.id, name: name.trim() });
            retry();
            edit(undefined);
          })
        }
      >
        {tr('保存')}
      </button>
      <button type="button" className="link" onClick={() => edit(undefined)}>
        {tr('取消')}
      </button>
    </div>
  );
}
export function InviteQR({ origin, invitation }: { origin: string; invitation: string }) {
  const [url, show] = useState('');
  useEffect(() => {
    let active = true;
    show('');
    if (origin.startsWith('https://'))
      void Promise.all([import('qrcode'), import('./mobile.ts')])
        .then(async ([qr, m]) => {
          const text = JSON.stringify(m.phoneInvitation(JSON.stringify({ origin, invitation })));
          const img = await qr.default.toDataURL(text, { width: 440, margin: 4 });
          if (active) show(img);
        })
        .catch(() => {
          if (active) show('');
        });
    return () => {
      active = false;
    };
  }, [origin, invitation]);
  return url ? (
    <figure className="pair-qr">
      <img alt={tr('一次性配对二维码')} src={url} />
      <figcaption>{origin}</figcaption>
    </figure>
  ) : (
    <small>{tr('手机配对需要可访问的 HTTPS 地址。也可手动输入地址和配对码。')}</small>
  );
}
function readFrame(source: ImageBitmap | HTMLVideoElement, width: number, height: number,
    canvas: HTMLCanvasElement, decode: typeof import('jsqr').default, limit: number) {
  const scale = Math.min(1, limit / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d', {willReadFrequently:true})!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return decode(data, canvas.width, canvas.height)?.data;
}

export function ScanInvite({
  fill,
  disabled,
}: {
  fill: (origin: string, invitation: string) => void;
  disabled: boolean;
}) {
  const android = window.botmeld?.kind === 'android';
  const picker = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!camera) return;
    const preview = video.current!;
    const dialog = preview.closest('dialog')!;
    dialog.showModal();
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let closed = false;
    const stop = () => {
      closed = true;
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      preview.srcObject = null;
    };
    const cancel = () => { stop(); setCamera(false); return true; };
    const off = window.botmeld?.onBack?.(cancel);
    // The Android permission prompt can pause the activity before permission is granted.
    const hide = () => { if (document.hidden && stream) cancel(); };
    const pause = () => { if (stream) cancel(); };
    document.addEventListener('visibilitychange', hide);
    document.addEventListener('pause', pause);
    async function start() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio:false, video:{facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:720}},
      });
      if (closed) return stop();
      if (document.hidden) { cancel(); return; }
      preview.srcObject = stream;
      await preview.play();
      const [{default:decode}, {phoneInvitation}] = await Promise.all([import('jsqr'), import('./mobile.ts')]);
      const canvas = document.createElement('canvas');
      const scan = () => {
        if (closed) return;
        const text = preview.readyState >= 2 &&
          readFrame(preview, preview.videoWidth, preview.videoHeight, canvas, decode, 960);
        if (text) {
          cancel();
          try {
            const pair = phoneInvitation(text);
            fill(pair.origin, pair.invitation);
          } catch {
            setError(tr('未识别到有效的 BotMeld 配对码'));
          }
          return;
        }
        timer = window.setTimeout(scan, 160);
      };
      scan();
    }
    void start().catch(() => {
      if (closed) return;
      cancel();
      setError(tr('无法打开相机。请检查相机权限，或从相册选择二维码。'));
    });
    return () => {
      stop();
      off?.();
      document.removeEventListener('visibilitychange', hide);
      document.removeEventListener('pause', pause);
      dialog.close();
    };
  }, [camera, fill]);

  async function scan(file: File) {
    setBusy(true);
    setError('');
    try {
      const [{ default: decode }, { phoneInvitation }] = await Promise.all([
        import('jsqr'), import('./mobile.ts'),
      ]);
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement('canvas');
        // Screen photos can have moiré at full resolution. Retry at a smaller scale.
        const text = readFrame(bitmap, bitmap.width, bitmap.height, canvas, decode, 1920)
          || (android ? readFrame(bitmap, bitmap.width, bitmap.height, canvas, decode, 960) : undefined);
        const pair = phoneInvitation(text ?? '');
        fill(pair.origin, pair.invitation);
      } finally {
        bitmap.close();
      }
    } catch {
      setError(tr('未识别到有效的 BotMeld 配对码'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <input type="file" hidden ref={picker} accept="image/*" onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void scan(file);
      }} />
      {android ? <div className="pair-actions">
        <button data-pair-camera type="button" className="secondary" disabled={busy || disabled}
          onClick={() => { setError(''); setCamera(true); }}>
          <QrCode size={18} />{tr('扫描配对二维码')}
        </button>
        <button type="button" className="secondary" disabled={busy || disabled}
            onClick={() => picker.current?.click()}>{tr('从相册选择')}</button>
      </div> : <button type="button" className="secondary wide" disabled={busy || disabled}
        onClick={() => picker.current?.click()}>
        <QrCode size={18} />{tr('拍摄或选择配对二维码')}
      </button>}
      {camera && <dialog className="pair-camera" aria-label={tr('扫描配对二维码')} onCancel={() => setCamera(false)}>
        <video ref={video} muted playsInline />
        <p>{tr('将 Windows 上的配对二维码对准取景框')}</p>
        <button type="button" className="secondary wide" onClick={() => setCamera(false)}>{tr('取消')}</button>
      </dialog>}
      {error && <small role="alert">{error}</small>}
    </>
  );
}
const actionLabels = translated({
  waiting: '等待设备上线',
  choose: '请选择设备',
  permission: '等待授权',
  ready: '等待执行',
  attention: '请检查目标设备与通知权限',
  uncertain: '执行结果待核对',
  executing: '正在发送',
  done: '系统已接收',
  failed: '发送失败',
  cancelled: '已取消',
  expired: '已过期',
});
export function DeviceOperations() {
  const { api, data, online, members } = useUI();
  const { run, busy } = useAction();
  const { value, error, retry } = useRead(
    'device-operations',
    () => deviceActions(api),
    true,
    !!data.notificationSettings,
  );
  if (!data.notificationSettings) return null;
  if (!value) return <Loading error={error} retry={retry} />;
  const { items, preference } = value;
  const candidates = value.candidates?.filter((d) => d.implementation === 'native') ?? [];
  const active = items.filter((o) => !['done', 'failed', 'cancelled', 'expired'].includes(o.state));
  const send = (params: Record<string, unknown>) =>
    void run(async () => {
      await api.call('operation', params);
      retry();
    });
  const disabled = busy || !online;
  return (
    <section className="device-actions">
      <h3>
        {tr('设备操作')} · {tr('系统通知')}
      </h3>
      {data.account?.manage && (
        <Field label={tr('从本机发起时的目标')}>
          <select
            disabled={disabled}
            value={
              preference?.mode === 'ask'
                ? 'ask'
                : preference?.targetId
                  ? preference.mode + ':' + preference.targetId
                  : 'auto'
            }
            onChange={(e) => {
              const [mode, targetId] = e.target.value.split(':');
              send({ kind: 'prefer', sourceId: data.account!.deviceId, capability, mode, targetId });
            }}
          >
            <option value="auto">{tr('优先当前设备')}</option>
            <option value="ask">{tr('每次询问')}</option>
            {candidates.map((d) => (
              <option key={d.id} value={'auto:' + d.id}>
                {tr('本机不可用时选 {0}', d.name)}
              </option>
            ))}
            {candidates.map((d) => (
              <option key={d.id} value={'fixed:' + d.id}>
                {tr('固定使用 {0}', d.name)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {active.map((o) => {
        const target = candidates.find((c) => c.id === o.targetId);
        const source = members.find((m) => m.id === o.memberId);
        const params = { operationId: o.id, version: o.version };
        return (
          <div className="device-action" key={o.id}>
            <small>
              {source?.name} → {target?.name ?? tr('请选择设备')} ·{' '}
              {o.reason === 'no_available_device'
                ? tr('没有可用的在线设备，请先开启系统通知')
                : o.reason === 'notifications_disabled'
                  ? tr('这台设备已静音')
                  : actionLabels[o.state]}
            </small>
            <p>{o.args.label}</p>
            {!o.claimedAt && (
              <div className="row">
                {o.state === 'permission' && (
                  <button
                    type="button"
                    className="primary"
                    disabled={disabled}
                    onClick={() => send({ ...params, kind: 'authorize', allow: true })}
                  >
                    {tr('允许本次通知')}
                  </button>
                )}
                {['attention', 'choose', 'waiting', 'permission'].includes(o.state) && (
                  <select
                    value=""
                    disabled={disabled}
                    aria-label={tr('请选择设备')}
                    onChange={(e) => send({ ...params, kind: 'select', targetId: e.target.value })}
                  >
                    <option value="" disabled>
                      {tr('请选择设备')}
                    </option>
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {permission[c.system]}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="link danger"
                  disabled={disabled}
                  onClick={() => send({ ...params, kind: 'cancel' })}
                >
                  {tr('取消')}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {items.length > 0 && (
        <details className="device-prefs">
          <summary>{tr('最近的设备操作')}</summary>
          {items.slice(0, 10).map((o) => (
            <small className="block" key={o.id}>
              <Time at={o.updatedAt} /> · {o.args.label} · {actionLabels[o.state]}
            </small>
          ))}
        </details>
      )}
    </section>
  );
}
