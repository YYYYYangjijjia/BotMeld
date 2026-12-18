import { useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Download, ExternalLink, RefreshCw } from 'lucide-react';
import type { UpdateCommand, UpdateStatus } from './platform.ts';
import type { Client } from './client.ts';
import { useUI } from './context.ts';
import { Row } from './shared.tsx';

function useUpdateStatus() {
  const [state, set] = useState<UpdateStatus>();
  useEffect(() => {
    const bridge = window.botmeld;
    if (!bridge?.update) return;
    const receive = (next: UpdateStatus) =>
      set((previous) => (previous && previous.revision >= next.revision ? previous : next));
    const off = bridge.onUpdate?.(receive);
    void bridge.update('status').then((r) => {
      if (r.ok) receive(r.data);
    });
    return off;
  }, []);
  return state;
}
function headline(s: UpdateStatus) {
  return {
    idle: '尚未检查更新',
    current: '已是最新版本',
    checking: '正在检查更新…',
    available: '发现新版本 v' + s.next,
    downloading: '正在下载 · ' + s.percent + '%',
    ready: '可重启更新至 v' + s.next,
    installing: '正在准备重启…',
    error: '更新未完成',
  }[s.phase];
}
export function UpdateEntry({ compact = false }: { compact?: boolean }) {
  const { open } = useUI();
  const s = useUpdateStatus();
  if (!s) return null;
  const show = () => open({ kind: 'updates' });
  if (compact)
    return ['available', 'downloading', 'ready'].includes(s.phase) ? (
      <button className="update-pill" onClick={show}>
        <ArrowUpCircle size={15} />
        {headline(s)}
      </button>
    ) : null;
  return (
    <Row
      icon={ArrowUpCircle}
      titleText="关于与更新"
      detail={`v${s.version}` + (s.next ? ' · ' + headline(s) : '')}
      onClick={show}
    />
  );
}
const modes = {
  development: '开发环境已关闭自动更新。',
  portable: '便携版只支持手动升级。安装正式发布的 Windows 安装版后可自动更新。',
  local: '本地安装包尚未绑定发布源。首次正式发布后，请手动安装一次以启用自动更新。',
  installed: '',
};
export function UpdatesPanel({ client }: { client: Client }) {
  const s = useUpdateStatus();
  const [message, show] = useState('');
  const [pending, wait] = useState(false);
  if (!s) return null;
  const frozen = pending || ['checking', 'downloading', 'installing'].includes(s.phase);
  const send = async (command: UpdateCommand) => {
    wait(true);
    show('');
    try {
      if (command === 'install') {
        const warning = await client.prepareUpdate();
        if (warning) return show(warning);
      }
      const result = await client.api.platform.update!(command);
      if (!result.ok) show('操作失败，请重试。');
    } catch {
      show('无法完成操作，请检查本机存储后重试。');
    } finally {
      wait(false);
    }
  };
  const { channel, autoDownload, autoCheck } = s;
  const prefs = { channel, autoDownload, autoCheck };
  const ready = s.phase === 'ready',
    available = s.phase === 'available';
  const Action = available ? Download : ready ? ArrowUpCircle : RefreshCw;
  return (
    <div className="form update-panel">
      <section>
        <div className="setting">
          <strong>BotMeld</strong>
          <small>
            v{s.version} ·{' '}
            {s.mode === 'portable' ? '便携版' : s.mode === 'development' ? '开发版' : 'Windows x64'}
          </small>
        </div>
        {s.mode !== 'installed' ? (
          <p>{modes[s.mode]}</p>
        ) : (
          <>
            <div className="notice" role="status">
              {s.phase === 'current' || ready ? <CheckCircle2 size={18} /> : <ArrowUpCircle size={18} />}
              <div>
                {headline(s)}
                {s.checked && <small>上次检查 · {new Date(s.checked).toLocaleString()}</small>}
              </div>
            </div>
            {s.phase === 'downloading' && <progress max={100} value={s.percent} aria-label="下载进度" />}
            {(message || s.problem) && (
              <p role="alert" className="caution">
                {message || s.problem}
              </p>
            )}
            <div className="setting">
              <button
                className="link"
                disabled={pending}
                onClick={() =>
                  void client.api.platform.external(`https://github.com/${s.repository}/releases`)
                }
              >
                版本记录 <ExternalLink size={13} />
              </button>
              <button
                className="primary"
                disabled={frozen}
                onClick={() => void send(ready ? 'install' : available ? 'download' : 'check')}
              >
                <Action size={15} />
                {ready
                  ? '重启并安装'
                  : available
                    ? '下载更新'
                    : s.phase === 'error'
                      ? '重新检查'
                      : '检查更新'}
              </button>
            </div>
          </>
        )}
      </section>
      {s.mode === 'installed' && (
        <section>
          <label className="setting">
            更新通道
            <select
              value={channel}
              disabled={frozen}
              onChange={(e) =>
                void send({ ...prefs, channel: e.target.value === 'beta' ? 'beta' : 'stable' })
              }
            >
              <option value="stable">稳定版</option>
              <option value="beta">测试版 Beta</option>
            </select>
          </label>
          {(channel === 'beta' || s.version.includes('-beta')) && (
            <small>测试版可能不稳定。切回稳定版后会等待更高版本，不会降级。</small>
          )}
          <label className="setting">
            自动检查更新
            <input
              type="checkbox"
              role="switch"
              checked={autoCheck}
              disabled={frozen}
              onChange={(e) => void send({ ...prefs, autoCheck: e.target.checked })}
            />
          </label>
          <label className="setting">
            发现新版本时自动下载
            <input
              type="checkbox"
              role="switch"
              checked={autoDownload}
              disabled={frozen}
              onChange={(e) => void send({ ...prefs, autoDownload: e.target.checked })}
            />
          </label>
          <small>仅在确认重启后安装。更新客户端不会重启服务器。</small>
        </section>
      )}
    </div>
  );
}
export function UpdateOnConnect({ client }: { client: Client }) {
  const s = useUpdateStatus();
  return s ? (
    <details className="connect-help">
      <summary>
        关于与更新 · v{s.version}
        {s.next ? ' · ' + headline(s) : ''}
      </summary>
      <UpdatesPanel client={client} />
    </details>
  ) : null;
}
