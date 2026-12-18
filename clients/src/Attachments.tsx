import { useEffect, useRef, useState } from 'react';
import { Download, File, Image, Paperclip, Pin, PinOff, RefreshCw, Trash2, X } from 'lucide-react';
import { value } from './api.ts';
import { memberName, useAction, useRead, useUI } from './context.ts';
import { readFile, sizeLabel, type Part, type Picked, type Stored } from './files.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { Rich } from './Rich.tsx';

function mime(name: string) {
  const extension = name.toLowerCase().split('.').pop();
  if (extension === 'png' || extension === 'gif' || extension === 'webp') return 'image/' + extension;
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (/\.(md|txt|log|csv|tsv|json|ya?ml|toml|ts|tsx|js|py|rs|c|h|css|html|xml|sql)$/i.test(name))
    return 'text/plain';
}
function useUrl(source?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!source) return;
    const src = URL.createObjectURL(source);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [source]);
  return url;
}
function Thumbnail({ file }: { file: File }) {
  const isPicture = mime(file.name)?.startsWith('image/');
  const url = useUrl(isPicture ? file : undefined);
  return url ? <img src={url} alt={file.name} /> : <File size={21} />;
}
export function Picker({ sid, disabled }: { sid: string; disabled: boolean }) {
  const { client } = useUI();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        aria-label="选择文件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length && !disabled) client.selectFiles(sid, files);
        }}
      />
      <Icon
        label="添加附件"
        title="添加附件 · 可粘贴截图或拖入文件，单份最大 32 MiB"
        icon={Paperclip}
        disabled={disabled}
        onClick={() => input.current?.click()}
      />
    </>
  );
}
export function Picks({ sid, files, progress }: { sid: string; files: Picked[]; progress?: number }) {
  const { client } = useUI();
  return (
    <div className="staged">
      <div className="pick-strip scroll">
        {files.map((p) => (
          <div className="pick" key={p.id} title={p.file.name}>
            <Thumbnail file={p.file} />
            <span className="item-copy">
              <span>{p.file.name}</span>
              <small>{sizeLabel(p.file.size)}</small>
            </span>
            <Icon
              label={'移除 ' + p.file.name}
              icon={X}
              size={13}
              disabled={progress !== undefined}
              onClick={() => client.unselect(sid, p.id)}
            />
          </div>
        ))}
      </div>
      {progress !== undefined && (
        <div className="row">
          <progress value={progress} max={100} />
          <small role="status">正在上传 {progress}%</small>
        </div>
      )}
    </div>
  );
}
export function Chips({ files, pending }: { files?: Part[]; pending?: boolean }) {
  const { open } = useUI();
  return files?.map((f) => (
    <button
      key={f.id}
      className="file-link"
      title={f.name}
      disabled={pending}
      onClick={() => open({ kind: 'attachment', file: f })}
    >
      {mime(f.name)?.startsWith('image/') ? <Image size={16} /> : <File size={16} />}
      <span className="clip">{f.name}</span>
      <small>{f.removed ? '已清理' : sizeLabel(f.bytes)}</small>
    </button>
  ));
}

function Preview({ name, bytes }: { name: string; bytes: Uint8Array<ArrayBuffer> }) {
  const type = mime(name);
  const [image] = useState(() => (type?.startsWith('image/') ? new Blob([bytes], { type }) : undefined));
  const url = useUrl(image);
  const [broken, fail] = useState(false);
  if (image && !broken) return <img className="file-view" src={url} alt={name} onError={() => fail(true)} />;
  if (type === 'text/plain') {
    const text = new TextDecoder().decode(bytes.subarray(0, 64000));
    if (!text.includes('\0'))
      return (
        <>
          {name.toLowerCase().endsWith('.md') && text.length < 20000 ? (
            <Rich text={text} />
          ) : (
            <pre className="file-view scroll">{text}</pre>
          )}
          {bytes.length > 64000 && <small>仅展示开头约 64 KB，保存副本可查看全文。</small>}
        </>
      );
  }
  return <Empty>当前格式请保存副本后查看</Empty>;
}
export function AttachmentShelf({ sid }: { sid: string }) {
  const { api, open } = useUI();
  const [part, select] = useState<Part>();
  const list = useRead('shelf/' + sid, () => api.call('attachments', { sessionId: sid }), true);
  const items = list.value?.items.filter((f) => f.messageId);
  return (
    <section className="group">
      <div className="section-title">
        {part ? (
          <button className="link" onClick={() => select(undefined)}>
            返回附件列表
          </button>
        ) : (
          <h3>对话附件</h3>
        )}
        <button className="link" onClick={() => open({ kind: 'cache', sid })}>
          管理缓存
        </button>
      </div>
      {part ? (
        <AttachmentView file={part} />
      ) : !items ? (
        <Loading {...list} />
      ) : items.length ? (
        items.map((i) => (
          <Row
            key={i.id}
            icon={File}
            titleText={i.name}
            detail={
              <>
                {sizeLabel(i.bytes)} · <Time at={i.submittedAt ?? undefined} />
              </>
            }
            onClick={() => select(i)}
          />
        ))
      ) : (
        <Empty>还没有上传附件</Empty>
      )}
    </section>
  );
}
export function AttachmentView({ file }: { file: Part }) {
  const { api, client, data, online, open, say } = useUI();
  const query = useRead('attachment/' + file.id, () => api.call('attachments', { id: file.id }));
  const { busy, run } = useAction();
  const [loaded, set] = useState<Uint8Array<ArrayBuffer>>();
  const [progress, update] = useState(0);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  if (!query.value) return <Loading {...query} />;
  const item = query.value.items[0];
  if (!item || !item.messageId) return <Empty>{file.name} · 原件已清理或不可用</Empty>;
  const saving = api.platform.saveFile;
  const load = (save: boolean) =>
    void run(async () => {
      const valid = () => active.current && client.snapshot().account === data.account;
      const bytes = loaded ?? (await readFile(api, item, valid, update));
      if (!loaded) {
        set(bytes);
        query.retry();
      }
      if (save && saving && value(await saving(file.name, bytes))) say('已保存副本');
    });
  return (
    <div className="form">
      <div className="file-heading">
        <File size={24} />
        <div>
          <strong>{file.name}</strong>
          <small>
            {sizeLabel(file.bytes)} · {memberName(data.home!, item.sessionId)} ·{' '}
            <Time at={item.submittedAt ?? undefined} full />
          </small>
        </div>
      </div>
      {loaded ? (
        <Preview name={file.name} bytes={loaded} />
      ) : busy ? (
        <progress aria-label="正在读取附件" value={progress} max={file.bytes} />
      ) : (
        !mime(file.name) && <small>此格式可保存到本机查看。Agent 能否读取取决于服务器上的工具和权限。</small>
      )}
      <div className="wrap">
        {!loaded && mime(file.name) && (
          <button type="button" className="primary" disabled={!online || busy} onClick={() => load(false)}>
            预览附件
          </button>
        )}
        {saving && (
          <button
            type="button"
            className="secondary"
            disabled={busy || (!online && !loaded)}
            onClick={() => load(true)}
          >
            <Download size={15} />
            保存副本
          </button>
        )}
        <button className="link" onClick={() => open({ kind: 'cache', sid: item.sessionId })}>
          本对话的附件
        </button>
      </div>
    </div>
  );
}
const age = (item: Stored) => item.accessedAt ?? item.submittedAt ?? item.updated;
const old = (item: Stored) => !item.pinned && !!item.messageId && Date.now() - age(item) >= 30 * 86400000;
export function Cache({ sid }: { sid?: string }) {
  const { current, home, data, api, open, online, say } = useUI();
  const [sessionId, scope] = useState(sid);
  const query = useRead('cache/' + sessionId, () => api.call('attachments', { sessionId }), true);
  const [filter, setFilter] = useState<'all' | 'cold' | 'keep'>('all');
  const [selected, select] = useState<Record<string, number>>({});
  const { busy, run } = useAction();
  if (!query.value) return <Loading {...query} />;
  const { items, used, limit } = query.value;
  const visible = items.filter((i) => (filter === 'keep' ? i.pinned : filter === 'cold' ? old(i) : true));
  const locked = (f: Stored) =>
    f.pinned ||
    (!f.messageId &&
      (!!data.staged[f.sessionId]?.some((p) => p.id === f.id) ||
        data.outbox.some((m) => m.attachments?.some((a) => a.id === f.id))));
  const chosen = visible.filter((i) => selected[i.id] === i.version && !locked(i));
  function remove(files: Stored[]) {
    open({
      kind: 'confirm',
      title: '清理服务器上的附件？',
      action: '确认清理',
      danger: true,
      description:
        (files.length === 1 ? '「' + files[0].name + '」' : files.length + ' 份文件') +
        '，可释放 ' +
        sizeLabel(files.reduce((n, f) => n + f.bytes, 0)) +
        '。清理后聊天仍保留文件名，已保存的副本和项目文件不受影响。',
      onConfirm: async () => {
        let count = 0;
        try {
          for (const f of files) {
            await api.call('upload', { kind: 'remove', id: f.id, version: f.version });
            count++;
          }
        } finally {
          query.retry();
          if (count) say('已清理 ' + count + ' 份附件');
        }
      },
    });
  }
  return (
    <div className="form">
      <div className="cache-summary">
        <div className="row">
          <strong>服务器附件缓存</strong>
          <span className="fill" />
          <small>
            {sizeLabel(used)} / {sizeLabel(limit)}
          </small>
          <Icon label="刷新附件" icon={RefreshCw} size={14} onClick={query.retry} />
        </div>
        <progress value={used} max={limit} />
        <small>仅含用户上传。未发送的残片保留 24 小时。已发送的原件只在手动清理时移除。</small>
      </div>
      <div className="wrap">
        <select
          aria-label="附件来源"
          className="file-origin"
          value={sessionId ?? ''}
          onChange={(e) => {
            scope(e.target.value || undefined);
            select({});
          }}
        >
          <option value="">所有对话</option>
          {home.members
            .filter((m) => m.role === 'bot' || m.sessionId === sessionId)
            .map((m) => (
              <option key={m.sessionId} value={m.sessionId}>
                {m.name}
                {m.sessionId === current?.sessionId ? ' · 当前' : ''}
              </option>
            ))}
        </select>
        <select
          aria-label="附件筛选"
          className="file-origin"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as typeof filter);
            select({});
          }}
        >
          <option value="all">全部附件</option>
          <option value="cold">30 天未取回</option>
          <option value="keep">已保留</option>
        </select>
      </div>
      {visible.length ? (
        <div>
          {visible.map((f) => (
            <div className="row cache-entry" key={f.id}>
              <input
                type="checkbox"
                checked={selected[f.id] === f.version && !locked(f)}
                disabled={locked(f)}
                aria-label={'选择 ' + f.name}
                onChange={(e) => select({ ...selected, [f.id]: e.target.checked ? f.version : 0 })}
              />
              <Row
                titleText={f.name}
                disabled={!f.messageId}
                className="file-meta"
                detail={
                  <>
                    {sizeLabel(f.bytes)} · {memberName(home, f.sessionId)} · {f.messageId ? '提交' : '未发送'}{' '}
                    <Time at={f.submittedAt ?? f.updated} />
                    {f.accessedAt ? (
                      <>
                        <br />
                        最近取回 <Time at={f.accessedAt} />
                      </>
                    ) : null}
                    {old(f) ? ' · 可清理' : ''}
                  </>
                }
                tail={null}
                onClick={() => open({ kind: 'attachment', file: { id: f.id, name: f.name, bytes: f.bytes } })}
              />
              {f.messageId && (
                <Icon
                  label={f.pinned ? '取消保留' : '保留附件'}
                  icon={f.pinned ? PinOff : Pin}
                  className={f.pinned ? 'accent' : ''}
                  size={15}
                  disabled={!online || busy}
                  onClick={() =>
                    void run(
                      async () => {
                        await api.call('upload', {
                          kind: 'pin',
                          id: f.id,
                          version: f.version,
                          pinned: !f.pinned,
                        });
                        query.retry();
                      },
                      f.pinned ? '已取消保留' : '已保留此附件',
                    )
                  }
                />
              )}
              <Icon
                label={'清理 ' + f.name}
                icon={Trash2}
                size={15}
                disabled={busy || !online || locked(f)}
                onClick={() => remove([f])}
              />
            </div>
          ))}
        </div>
      ) : (
        <Empty>此范围内没有附件</Empty>
      )}
      {visible.length > 0 && (
        <div className="actions">
          <button
            className="link"
            disabled={!visible.some(old)}
            onClick={() => select(Object.fromEntries(visible.filter(old).map((f) => [f.id, f.version])))}
          >
            选择 30 天未取回的附件
          </button>
          <span className="fill" />
          <button
            className="secondary danger"
            disabled={!online || !chosen.length}
            onClick={() => remove(chosen)}
          >
            清理所选{chosen.length ? ' · ' + chosen.length : ''}
          </button>
        </div>
      )}
    </div>
  );
}
