import { copyText } from './platform.ts';
import { UpdateOnConnect } from './Updates.tsx';
import { useState } from 'react';
import { ArrowRight, ChevronRight, Clipboard, Link2, RefreshCw, ShieldCheck } from 'lucide-react';
import { loopbackOrigin } from './platform.ts';
import type { Client, Data } from './client.ts';
import { Companions, Field, Logo, Spin } from './shared.tsx';
const command = 'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:47380:127.0.0.1:47380 my-server';
function Instructions({ local }: { local: boolean }) {
  const [label, set] = useState('复制命令');
  return (
    <details className="connect-help">
      <summary>
        <ChevronRight size={15} /> 如何获取配对码？
      </summary>
      <p>在运行 BotMeld Server 的终端按回车，或在已配对的管理设备上打开「设置 → 服务器与设备」。</p>
      <p>复制以 BM1. 开头的完整配对码，三分钟内使用一次。每台设备需要单独的配对码。</p>
      {!local ? (
        <p>填写你部署的 HTTPS 地址，保留路径前缀。地址中无需追加 /v1。</p>
      ) : (
        <>
          <p>本机服务可直接连接。远程试用可打开「BotMeld SSH」或便携包中的 Connect.cmd。</p>
          <p>如需手动转发已运行的服务，请把 my-server 换成自己的 SSH 别名，保持终端打开。</p>
          <code>{command}</code>
          <button
            type="button"
            className="link"
            onClick={() =>
              void copyText(command).then(
                () => set('已复制'),
                () => set('请选中命令并手动复制'),
              )
            }
          >
            <Clipboard size={14} /> {label}
          </button>
        </>
      )}
    </details>
  );
}
export function Connect({ client, data }: { client: Client; data: Data }) {
  const [name, setName] = useState('我的电脑'),
    [local, setLocal] = useState(false),
    [remoteAddress, setRemoteAddress] = useState(''),
    [localAddress, setLocalAddress] = useState(loopbackOrigin),
    [invitation, setInvitation] = useState('');
  const origin = local ? localAddress : remoteAddress;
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
              void client.connect({
                origin: origin.trim(),
                name: name.trim(),
                invitation: invitation.trim(),
              });
            }}
          >
            <h1>连接你的工作台</h1>
            <p>{local ? '确认本机服务或 SSH 隧道已开启。' : '输入你自己的 HTTPS 地址和一次性配对码。'}</p>
            <div className="connection-method" role="group" aria-label="连接方式">
              <button type="button" aria-pressed={!local} onClick={() => setLocal(false)}>
                HTTPS 服务器
              </button>
              <button type="button" aria-pressed={local} onClick={() => setLocal(true)}>
                本机 / SSH
              </button>
            </div>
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
            {data.problem && (
              <div role="alert" className="problem">
                {data.problem}
              </div>
            )}
            <button
              type="submit"
              className="primary wide"
              disabled={!origin.trim() || !invitation.trim() || !name.trim() || data.status === 'connecting'}
            >
              {data.status === 'connecting' ? <Spin /> : <Link2 size={17} />}连接工作台
              <ArrowRight size={16} />
            </button>
            <Instructions local={local} />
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
            <Instructions local={data.account?.origin.startsWith('http:') ?? local} />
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
