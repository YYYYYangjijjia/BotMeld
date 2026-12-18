import { copyText } from './platform.ts';
import { UpdateOnConnect } from './Updates.tsx';
import { useState } from 'react';
import { ArrowRight, ChevronRight, Clipboard, Link2, RefreshCw, Terminal } from 'lucide-react';
import { defaultOrigin } from './platform.ts';
import type { Client, Data } from './client.ts';
import { Companions, Field, Logo, Spin } from './shared.tsx';
const command = 'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:47380:127.0.0.1:47380 my-server';
function Instructions() {
  const [label, set] = useState('复制命令');
  return (
    <details className="connect-help">
      <summary>
        <ChevronRight size={15} /> 如何获取配对码？
      </summary>
      <p>
        首次启动可用「BotMeld SSH」或便携包中的 Connect.cmd，输入 SSH 主机名和远端 server 目录的绝对路径。
      </p>
      <p>如果 Server 已运行，只需建立转发。把 my-server 换成自己的 SSH 别名，保持终端打开。</p>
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
      <p>
        复制服务器显示的完整 BM1
        配对码。配对码可用一次，过期后在终端按回车生成新的。如果服务已在运行，可由已配对设备在「设置 ›
        设备」中生成。
      </p>
    </details>
  );
}
export function Connect({ client, data }: { client: Client; data: Data }) {
  const [name, setName] = useState('我的电脑'),
    [origin, setOrigin] = useState(defaultOrigin),
    [invitation, setInvitation] = useState('');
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
            <p>连接一次，即可在这台设备上继续所有对话。</p>
            <Field label="服务器地址">
              <input
                type="url"
                autoComplete="off"
                required
                value={origin}
                placeholder={defaultOrigin}
                onChange={(e) => setOrigin(e.target.value)}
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
                autoFocus={!matchMedia('(pointer: coarse), (max-width:759px)').matches}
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
              disabled={!invitation.trim() || !name.trim() || data.status === 'connecting'}
            >
              {data.status === 'connecting' ? <Spin /> : <Link2 size={17} />}连接工作台
              <ArrowRight size={16} />
            </button>
            <Instructions />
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
            <Instructions />
          </>
        ) : (
          <div className="center">
            <Spin /> 正在连接工作台…
          </div>
        )}
        <UpdateOnConnect client={client} />
        <div className="footnote">
          <Terminal size={14} />
          本机隧道或 HTTPS · 仅连接你信任的服务器
        </div>
      </div>
    </main>
  );
}
