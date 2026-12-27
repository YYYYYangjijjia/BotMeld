import { isMobile } from './platform.ts';
import {ScanInvite} from './DevicePreferences.tsx';
import { Language } from './Language.tsx';
import { tr } from './locale.ts';
import { explain } from './errors.ts';
import { UpdateOnConnect } from './Updates.tsx';
import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ChevronRight, Link2, RefreshCw, ShieldCheck } from 'lucide-react';
import { loopbackOrigin } from './platform.ts';
import type { Client, Data } from './client.ts';
import { Companions, Field, Logo, Spin } from './shared.tsx';
type Method = 'https' | 'auto' | 'ssh' | 'local';
function Instructions({ method }: { method: Method }) {
  return (
    <details className="connect-help">
      <summary>
        <ChevronRight size={15} /> {tr('如何获取配对码？')}
      </summary>
      <p>{tr('在运行 BotMeld Server 的终端按回车，或在已配对的管理设备上打开「设置 → 服务器与设备」。')}</p>
      <p>{tr('复制以 BM1. 开头的完整配对码，三分钟内使用一次。每台设备需要单独的配对码。')}</p>
      {method === 'https' && <p>{tr('填写你部署的 HTTPS 地址，保留路径前缀。地址中无需追加 /v1。')}</p>}
      {method === 'ssh' && (
        <p>
          {tr(
            'SSH 连接已启动的 Server。首次使用请先通过系统 OpenSSH 核对主机指纹，并配置可免交互使用的密钥。SSH 端口、密钥和跳板机可在系统 SSH 配置中设置。',
          )}
        </p>
      )}
      {method === 'local' && <p>{tr('适用于当前电脑上运行的服务或已手动建立的端口转发。')}</p>}
    </details>
  );
}
export function TransportSwitch({ client }: { client: Client }) {
  const [routes, show] = useState<import('./platform.ts').Routes>();
  const [host, setHost] = useState('');
  const [port, setPort] = useState('47380');
  const [busy, pending] = useState(false);
  const [error, warn] = useState('');
  const account = client.snapshot().account;
  useEffect(() => {
    let ignore = false;
    const bridge = window.botmeld;
    if (bridge?.transports)
      void bridge.transports().then(async (result) => {
        if (ignore || !result.ok || !result.data) return;
        const r = result.data;
        const saved = r.host ? undefined : await bridge.sshProfile?.();
        if (ignore) return;
        setHost(r.host ?? (saved?.ok ? saved.data : ''));
        setPort(String(r.port ?? 47380));
        show(r);
      });
    return () => {
      ignore = true;
    };
  }, [account?.sshHost, account?.origin]);
  if (!routes) return null;
  const canSwitch = routes.ssh ? !!routes.direct : !!host.trim() && +port >= 1 && +port <= 65535;
  return (
    <details className="notice" style={{ display: 'block' }}>
      <summary>
        {tr('切换连接')} ·{' '}
        {routes.ssh ? 'SSH' : routes.direct?.startsWith('https:') ? 'HTTPS' : tr('本地连接')}
      </summary>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !canSwitch) return;
          warn('');
          pending(true);
          try {
            await client.switchTransport(
              routes.ssh ? { kind: 'direct' } : { kind: 'ssh', host: host.trim(), port: +port },
            );
          } catch (e) {
            warn(explain(e));
          } finally {
            pending(false);
          }
        }}
      >
        {routes.ssh ? (
          <small>{routes.direct ?? tr('服务器尚未提供可切回的 HTTPS 地址。')}</small>
        ) : (
          <>
            <Field label={tr('SSH 主机')}>
              <input
                required
                disabled={busy}
                placeholder={tr('SSH 别名或 user@host')}
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
            </Field>
            <Field label={tr('远端 BotMeld 服务端口')}>
              <input
                required
                disabled={busy}
                type="number"
                min="1"
                max="65535"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </Field>
            <small>{tr('仅使用已核对主机指纹、配置好密钥的可信 SSH 主机。')}</small>
          </>
        )}
        <small>{tr('验证成功后才切换，保留配对和草稿。')}</small>
        {error && (
          <small role="alert" className="caution">
            {error}
          </small>
        )}
        <button className="primary" disabled={busy || !canSwitch}>
          {busy
            ? tr('正在检查连接…')
            : !routes.ssh
              ? tr('切换到 SSH')
              : routes.direct?.startsWith('http:')
                ? tr('切回本地连接')
                : tr('切换到 HTTPS')}
        </button>
      </form>
    </details>
  );
}

export function Connect({ client, data }: { client: Client; data: Data }) {
  const [customName, setName] = useState<string>(),
    [method, setMethod] = useState<Method>('https'),
    [sshHost, setHost] = useState<string>(),
    [profileError, setProfileError] = useState(''),
    [serverPort, setPort] = useState('47380'),
    [remoteAddress, setRemoteAddress] = useState(''),
    [localAddress, setLocalAddress] = useState(loopbackOrigin),
    [invitation, setInvitation] = useState('');
  const fillInvite = useCallback((address:string, code:string) => {
    setRemoteAddress(address);
    setInvitation(code);
    setSubmitted(undefined);
  }, []);
  const mobile=isMobile(client.api.platform.kind);
  const name = customName ?? (client.api.platform.kind === 'android' ? 'Android' : mobile ? 'iPhone' : tr('我的电脑'));
  const ssh = method === 'ssh';
  const auto = method === 'auto';
  const needsHost = ssh || auto;
  const local = method === 'local';
  const origin = ssh ? 'http://127.0.0.1:' + serverPort : local ? localAddress : remoteAddress;
  const connecting = data.status === 'connecting';
  const submitLabel = auto ? tr('自动配对并连接') : tr('连接工作台');
  const progressLabel = auto ? tr('正在验证并配对…') : ssh ? tr('正在通过 SSH 连接…') : tr('正在连接…');
  const [submitted, setSubmitted] = useState<Method>();
  useEffect(() => {
    if (!needsHost || sshHost !== undefined || !window.botmeld?.sshProfile) return;
    let ignore = false;
    void window.botmeld.sshProfile().then((result) => {
      if (ignore) return;
      if (result.ok) setHost((previous) => previous ?? result.data);
      else setProfileError(explain(result.error));
    });
    return () => {
      ignore = true;
    };
  }, [needsHost, sshHost]);
  const pairing = data.status === 'pair' || (connecting && !!submitted && !data.account);
  const [confirm, ask] = useState(false);
  return (
    <main className="welcome">
      <div className="connect">
        <header className="connect-title">
          <Logo />
          <Language compact />
        </header>
        <Companions />
        {!pairing && !submitted && <TransportSwitch client={client} />}
        {pairing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(method);
              const base = { origin: origin.trim(), name: name.trim() };
              const host = sshHost?.trim() ?? '';
              void client.connect(
                auto
                  ? { ...base, pairViaSsh: host }
                  : {
                      ...base,
                      ...(ssh ? { sshHost: host } : {}),
                      invitation: invitation.trim(),
                    },
              );
            }}
          >
            <h1>{tr('连接你的工作台')}</h1>
            <p>
              {auto
                ? tr('SSH 只用于首次验证。配对后通过 HTTPS 连接。')
                : ssh
                  ? tr('使用系统 OpenSSH 密钥，客户端自动建立并维护隧道。')
                  : local
                    ? tr('连接本机服务或已有的端口转发。')
                    : tr('输入你自己的 HTTPS 地址和一次性配对码。')}
            </p>
            {mobile?<ScanInvite disabled={connecting} fill={fillInvite}/>:<div className="connection-method" role="group" aria-label={tr('连接方式')}>
              <button
                type="button"
                disabled={connecting}
                aria-pressed={method === 'https' || auto}
                onClick={() => setMethod('https')}
              >
                {tr('HTTPS 服务器')}
              </button>
              {window.botmeld?.sshProfile && (
                <button
                  type="button"
                  disabled={connecting}
                  aria-pressed={ssh}
                  onClick={() => setMethod('ssh')}
                >
                  SSH
                </button>
              )}
              <button
                type="button"
                disabled={connecting}
                aria-pressed={local}
                onClick={() => setMethod('local')}
              >
                {tr('本机')}
              </button>
            </div>}
            {window.botmeld?.sshProfile && !local && (
              <button
                type="button"
                className="link pair-method"
                disabled={connecting}
                onClick={() => setMethod(auto ? 'https' : 'auto')}
              >
                {auto ? tr('手动输入配对码') : tr('通过 SSH 自动配对')}
              </button>
            )}
            {needsHost && (
              <>
                <Field label={tr('SSH 主机')}>
                  <input
                    value={sshHost ?? ''}
                    required
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={255}
                    disabled={connecting}
                    placeholder={tr('SSH 别名或 user@host')}
                    onChange={(e) => {
                      setHost(e.target.value);
                      setProfileError('');
                    }}
                  />
                </Field>
                {profileError && <small>{profileError}</small>}
                {ssh && (
                  <details className="connect-help">
                    <summary>
                      <ChevronRight size={15} /> {tr('远端 BotMeld 端口 ·')} {serverPort}
                    </summary>
                    <Field label={tr('BotMeld 服务端口')}>
                      <input
                        type="number"
                        value={serverPort}
                        min={1}
                        max={65535}
                        required
                        disabled={connecting}
                        onChange={(e) => setPort(e.target.value)}
                      />
                    </Field>
                  </details>
                )}
              </>
            )}
            {!ssh && (
              <Field label={auto ? tr('HTTPS 地址（可选）') : tr('服务器地址')}>
                <input
                  type="url"
                  autoComplete="off"
                  required={!auto}
                  disabled={connecting}
                  value={origin}
                  autoFocus={!mobile && !matchMedia('(pointer: coarse), (max-width:759px)').matches}
                  placeholder={
                    auto
                      ? tr('从服务器自动读取')
                      : local
                        ? loopbackOrigin
                        : 'https://server.example.com/botmeld'
                  }
                  onChange={(e) => (local ? setLocalAddress : setRemoteAddress)(e.target.value)}
                />
              </Field>
            )}
            <Field label={tr('设备名称')}>
              <input
                disabled={connecting}
                maxLength={48}
                required
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            {auto ? (
              <p className="pair-note">{tr('请用运行 Server 的账户登录，配对后可管理其他设备。')}</p>
            ) : (
              <Field label={tr('一次性配对码')}>
                <input
                  disabled={connecting}
                  type="password"
                  required
                  autoComplete="off"
                  value={invitation}
                  maxLength={150}
                  placeholder={tr('粘贴以 BM1. 开头的配对码')}
                  onChange={(e) => setInvitation(e.target.value)}
                />
              </Field>
            )}
            {data.problem && submitted === method && (
              <div role="alert" className="problem">
                {data.problem}
              </div>
            )}
            <button
              type="submit"
              className="primary wide"
              disabled={
                (!auto && (!origin.trim() || !invitation.trim())) ||
                (needsHost && !sshHost?.trim()) ||
                (ssh && !serverPort) ||
                !name.trim() ||
                connecting
              }
            >
              {connecting ? <Spin /> : <Link2 size={17} />}
              {connecting ? progressLabel : submitLabel}
              <ArrowRight size={16} />
            </button>
            {!auto && <Instructions method={method} />}
          </form>
        ) : data.status === 'locked' || data.status === 'offline' ? (
          <>
            <h1>{data.status === 'offline' ? tr('暂时连不上服务器') : tr('设备连接需要更新')}</h1>
            <p role="alert">{data.problem}</p>
            <button className="primary wide" onClick={() => void client.connect()}>
              <RefreshCw size={16} />
              {tr('重新连接')}
            </button>
            {confirm ? (
              <div className="notice">
                <span>{tr('将清除此设备的连接和本地草稿。')}</span>
                <button className="link" onClick={() => ask(false)}>
                  {tr('取消')}
                </button>
                <button className="link danger" onClick={() => void client.forget().catch(client.warn)}>
                  {tr('确认清除')}
                </button>
              </div>
            ) : (
              <button className="link" onClick={() => ask(true)}>
                {tr('重新配对')}
              </button>
            )}
            <Instructions
              method={
                data.account?.sshHost ? 'ssh' : data.account?.origin.startsWith('http:') ? 'local' : method
              }
            />
          </>
        ) : (
          <div className="center">
            <Spin /> {tr('正在连接工作台…')}
          </div>
        )}
        <UpdateOnConnect client={client} />
        <div className="footnote">
          <ShieldCheck size={14} />
          {tr('仅连接你信任的服务器')}
        </div>
      </div>
    </main>
  );
}
