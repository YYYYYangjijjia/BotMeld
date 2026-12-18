import { explain } from './errors.ts';
import { UpdateOnConnect } from './Updates.tsx';
import { useEffect, useState } from 'react';
import { ArrowRight, ChevronRight, Link2, RefreshCw, ShieldCheck } from 'lucide-react';
import { loopbackOrigin } from './platform.ts';
import type { Client, Data } from './client.ts';
import { Companions, Field, Logo, Spin } from './shared.tsx';
type Method = 'https' | 'ssh' | 'local';
function Instructions({ method }: { method: Method }) {
  return (
    <details className="connect-help">
      <summary>
        <ChevronRight size={15} /> 如何获取配对码？
      </summary>
      <p>在运行 BotMeld Server 的终端按回车，或在已配对的管理设备上打开「设置 → 服务器与设备」。</p>
      <p>复制以 BM1. 开头的完整配对码，三分钟内使用一次。每台设备需要单独的配对码。</p>
      {method === 'https' && <p>填写你部署的 HTTPS 地址，保留路径前缀。地址中无需追加 /v1。</p>}
      {method === 'ssh' && (
        <p>
          SSH 连接已启动的 Server。首次使用请先通过系统 OpenSSH 核对主机指纹，并配置可免交互使用的密钥。SSH
          端口、密钥和跳板机可在系统 SSH 配置中设置。
        </p>
      )}
      {method === 'local' && <p>适用于当前电脑上运行的服务或已手动建立的端口转发。</p>}
    </details>
  );
}
export function Connect({ client, data }: { client: Client; data: Data }) {
  const [name, setName] = useState('我的电脑'),
    [method, setMethod] = useState<Method>('https'),
    [sshHost, setHost] = useState<string>(),
    [profileError, setProfileError] = useState(''),
    [serverPort, setPort] = useState('47380'),
    [remoteAddress, setRemoteAddress] = useState(''),
    [localAddress, setLocalAddress] = useState(loopbackOrigin),
    [invitation, setInvitation] = useState('');
  const ssh = method === 'ssh';
  const local = method === 'local';
  const origin = ssh ? 'http://127.0.0.1:' + serverPort : local ? localAddress : remoteAddress;
  const connecting = data.status === 'connecting';
  const [submitted, setSubmitted] = useState<Method>();
  useEffect(() => {
    if (!ssh || sshHost !== undefined || !window.botmeld?.sshProfile) return;
    let ignore = false;
    void window.botmeld.sshProfile().then((result) => {
      if (ignore) return;
      if (result.ok) setHost((previous) => previous ?? result.data);
      else setProfileError(explain(result.error));
    });
    return () => {
      ignore = true;
    };
  }, [ssh, sshHost]);
  const pairing = data.status === 'pair' || (data.status === 'connecting' && !!invitation);
  const [confirm, ask] = useState(false);
  return (
    <main className="welcome">
      <div className="connect">
        <Logo />
        <Companions />
        {pairing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(method);
              void client.connect({
                ...(ssh ? { sshHost: sshHost?.trim() ?? '' } : {}),
                origin: origin.trim(),
                name: name.trim(),
                invitation: invitation.trim(),
              });
            }}
          >
            <h1>连接你的工作台</h1>
            <p>
              {ssh
                ? '使用系统 OpenSSH 密钥，客户端自动建立并维护隧道。'
                : local
                  ? '连接本机服务或已有的端口转发。'
                  : '输入你自己的 HTTPS 地址和一次性配对码。'}
            </p>
            <div className="connection-method" role="group" aria-label="连接方式">
              <button
                type="button"
                disabled={connecting}
                aria-pressed={method === 'https'}
                onClick={() => setMethod('https')}
              >
                HTTPS 服务器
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
                本机
              </button>
            </div>
            {ssh ? (
              <>
                <Field label="SSH 主机">
                  <input
                    value={sshHost ?? ''}
                    required
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={255}
                    disabled={connecting}
                    placeholder="SSH 别名或 user@host"
                    onChange={(e) => {
                      setHost(e.target.value);
                      setProfileError('');
                    }}
                  />
                </Field>
                {profileError && <small>{profileError}</small>}
                <details className="connect-help">
                  <summary>
                    <ChevronRight size={15} /> 远端 BotMeld 端口 · {serverPort}
                  </summary>
                  <Field label="BotMeld 服务端口">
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
              </>
            ) : (
              <Field label="服务器地址">
                <input
                  type="url"
                  autoComplete="off"
                  required
                  value={origin}
                  autoFocus={!matchMedia('(pointer: coarse), (max-width:759px)').matches}
                  placeholder={local ? loopbackOrigin : 'https://server.example.com/botmeld'}
                  onChange={(e) => (local ? setLocalAddress : setRemoteAddress)(e.target.value)}
                />
              </Field>
            )}
            <Field label="设备名称">
              <input
                maxLength={48}
                required
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="一次性配对码">
              <input
                type="password"
                required
                autoComplete="off"
                value={invitation}
                maxLength={150}
                placeholder="粘贴以 BM1. 开头的配对码"
                onChange={(e) => setInvitation(e.target.value)}
              />
            </Field>
            {data.problem && submitted === method && (
              <div role="alert" className="problem">
                {data.problem}
              </div>
            )}
            <button
              type="submit"
              className="primary wide"
              disabled={
                !origin.trim() ||
                (ssh && (!sshHost?.trim() || !serverPort)) ||
                !invitation.trim() ||
                !name.trim() ||
                connecting
              }
            >
              {connecting ? <Spin /> : <Link2 size={17} />}
              {connecting ? (ssh ? '正在通过 SSH 连接…' : '正在连接…') : '连接工作台'}
              <ArrowRight size={16} />
            </button>
            <Instructions method={method} />
          </form>
        ) : data.status === 'locked' || data.status === 'offline' ? (
          <>
            <h1>{data.status === 'offline' ? '暂时连不上服务器' : '设备连接需要更新'}</h1>
            <p role="alert">{data.problem}</p>
            <button className="primary wide" onClick={() => void client.connect()}>
              <RefreshCw size={16} />
              重新连接
            </button>
            {confirm ? (
              <div className="notice">
                <span>将清除此设备的连接和本地草稿。</span>
                <button className="link" onClick={() => ask(false)}>
                  取消
                </button>
                <button className="link danger" onClick={() => void client.forget().catch(client.warn)}>
                  确认清除
                </button>
              </div>
            ) : (
              <button className="link" onClick={() => ask(true)}>
                重新配对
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
            <Spin /> 正在连接工作台…
          </div>
        )}
        <UpdateOnConnect client={client} />
        <div className="footnote">
          <ShieldCheck size={14} />
          仅连接你信任的服务器
        </div>
      </div>
    </main>
  );
}
