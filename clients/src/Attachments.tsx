import { streamable } from './media-range.ts';
import { StreamPlayer } from './StreamPlayer.tsx';
import { LocalCacheLink, LocalPreviews, useHasLocalCache } from './LocalPreviews.tsx';
import { tr } from './locale.ts';
import { useEffect, useRef, useState } from 'react';
import { Download, File, Image, Paperclip, Pin, PinOff, RefreshCw, Trash2, X } from 'lucide-react';
import { value } from './api.ts';
import { memberName, useAction, useRead, useUI } from './context.ts';
import { attachmentLimits, isChatPicture, maxFile, readFile, sizeLabel, type Part, type Picked, type Stored } from './files.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { FilePreview, useUrl } from './FilePreview.tsx';
import { ImageGroup } from './LinkedMedia.tsx';
import { mime } from './file-types.ts';

function Thumbnail({ file }: { file: File }) {
  const isPicture = file.size <= maxFile && mime(file.name)?.startsWith('image/');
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
        aria-label={tr("选择文件")}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length && !disabled) client.selectFiles(sid, files);
        }}
      />
      <Icon
        label={tr("添加附件")}
        title={tr("添加附件 · 可粘贴截图或拖入文件")}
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
          <div className="pick" key={p.id} data-hint={p.file.name}>
            <Thumbnail file={p.file} />
            <span className="item-copy">
              <span>{p.file.name}</span>
              <small>{sizeLabel(p.file.size)}</small>
            </span>
            <Icon
              label={tr('移除 ') + p.file.name}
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
          <small role="status">{tr("正在上传")} {progress}%</small>
        </div>
      )}
    </div>
  );
}
export function Chips({ files, pending, messageId }: { files?: Part[]; pending?: boolean; messageId?: string }) {
  const { open, current, data } = useUI();
  if (!files?.length) return null;
  const link = (f: Part, view?: () => void) => (
    <button
      key={f.id}
      className="file-link"
      aria-description={f.name}
      disabled={pending}
      onClick={view ?? (() => open({ kind: 'attachment', file: f }))}
    >
      {mime(f.name)?.startsWith('image/') ? <Image size={16} /> : <File size={16} />}
      <span className="clip">{f.name}</span>
      <small>{f.removed ? tr('已清理') : sizeLabel(f.bytes)}</small>
    </button>
  );
  if (!messageId || !current || pending) return files.map(f => link(f));
  const picture = (f: Part) => !f.removed && isChatPicture(f.name, f.bytes);
  // Keep one gallery per message even when documents are interleaved.
  const images = files.filter(picture).map(file => ({
    file, messageId, label: file.name, caption: (view?: () => void) => link(file, view),
  }));
  if (!images.length) return files.map(f => link(f));
  return <>
    <ImageGroup
      key={JSON.stringify([current.id, data.scopeVersion, messageId, images.map(t => t.file.id)])}
      files={images} current={current}
    />
    {files.filter(f => !picture(f)).map(f => link(f))}
  </>;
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
            {tr("返回附件列表")}
          </button>
        ) : (
          <h3>{tr("对话附件")}</h3>
        )}
        <button className="link" onClick={() => open({ kind: 'cache', sid })}>
          {tr("管理缓存")}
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
        <Empty>{tr("还没有上传附件")}</Empty>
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
  if (!item || !item.messageId) return <Empty>{file.name} {tr("· 原件已清理或不可用")}</Empty>;
  const large = item.bytes > maxFile;
  const stream = streamable(file.name,item.bytes);
  const saving = !large && api.platform.saveFile;
  const source = data.home?.members.find(m => m.sessionId === item.sessionId);
  const projectAsset = data.account?.manage && data.home?.attachmentSave && source?.scope.kind === 'project';
  const load = (save: boolean) =>
    void run(async () => {
      const valid = () => active.current && client.snapshot().account === data.account &&
        client.snapshot().scopeVersion === data.scopeVersion;
      const bytes = loaded ?? (await readFile(api, item, valid, update, source));
      if (!loaded) {
        set(bytes);
        query.retry();
      }
      if (save && saving && value(await saving(file.name, bytes))) say(tr('已保存副本'));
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
      {stream && !loaded && !busy && <StreamPlayer file={{attachment:item}} fallback={!large?()=>load(false):undefined}/>}
      {large ? !stream && <small>{tr('大文件不在客户端展开，仍可交给助手读取。')}</small> : loaded ? (
        <FilePreview name={file.name} bytes={loaded} />
      ) : busy ? (
        <progress aria-label={tr("正在读取附件")} value={progress} max={file.bytes} />
      ) : (
        !mime(file.name) && <small>{tr("此格式可保存到本机查看。Agent 能否读取取决于服务器上的工具和权限。")}</small>
      )}
      <div className="wrap">
        {!large && !loaded && !stream && mime(file.name) && (
          <button type="button" className="primary" disabled={!online || busy} onClick={() => load(false)}>
            {tr("预览附件")}
          </button>
        )}
        {projectAsset && (
          <button type="button" className="secondary" disabled={busy || !online}
            onClick={() => void run(async () => {
              const saved = await api.call('upload', { kind: 'save', id: item.id, version: item.version });
              if (!('path' in saved) || typeof saved.path !== 'string') throw Error('attachment_changed');
              say(tr('已保存到项目 · {0}', saved.path));
              query.retry();
            })}>{tr('转存项目')}</button>
        )}
        {saving && (
          <button
            type="button"
            className="secondary"
            disabled={busy || (!online && !loaded)}
            onClick={() => load(true)}
          >
            <Download size={15} />
            {tr("保存副本")}
          </button>
        )}
        <button className="link" onClick={() => open({ kind: 'cache', sid: item.sessionId })}>
          {tr("本对话的附件")}
        </button>
      </div>
    </div>
  );
}
const age = (item: Stored) => item.accessedAt ?? item.submittedAt ?? item.updated;
const old = (item: Stored) => !item.pinned && !!item.messageId && Date.now() - age(item) >= 30 * 86400000;
export function CacheManager() {
  const hasLocal = useHasLocalCache();
  const [server, setServer] = useState(false);
  if (!hasLocal) return <Cache embedded />;
  return (
    <div className="form sheet-sections">
      <div className="segments" data-page-tabs role="group" aria-label={tr('缓存位置')}>
        <button type="button" aria-pressed={!server} onClick={() => setServer(false)}>{tr('本机缓存')}</button>
        <button type="button" aria-pressed={server} onClick={() => setServer(true)}>{tr('服务器附件')}</button>
      </div>
      <div className="sheet-section scroll" key={server ? 'server' : 'device'}>
        {server ? <Cache embedded /> : <LocalPreviews />}
      </div>
    </div>
  );
}

export function Cache({ sid, embedded }: { sid?: string; embedded?: boolean }) {
  const { current, home, data, api, open, online, say } = useUI();
  const [sessionId, scope] = useState(sid);
  const [capacity, setCapacity] = useState<{ value: string; revision: number }>();
  const query = useRead('cache/' + sessionId, () => api.call('attachments', { sessionId }), true);
  const [filter, setFilter] = useState<'all' | 'cold' | 'keep'>('all');
  const [selected, select] = useState<Record<string, number>>({});
  const { busy, run } = useAction();
  const local = !embedded && <LocalCacheLink sid={sessionId} />;
  if (!query.value) return <>{local}<Loading {...query} /></>;
  const { items, used, limit, revision } = query.value;
  const { fileLimit, countLimit } = attachmentLimits(home.attachmentLimits);
  const amount = Number(capacity?.value);
  const minimum = Math.max(1, Math.ceil(used / 1048576));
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
      title: tr('清理服务器上的附件？'),
      action: tr('确认清理'),
      danger: true,
      description:
        (files.length === 1 ? tr('「{0}」',files[0].name) : files.length + tr(' 份文件')) +
        tr('，可释放 ') +
        sizeLabel(files.reduce((n, f) => n + f.bytes, 0)) +
        tr('。清理后聊天仍保留文件名，已保存的副本和项目文件不受影响。'),
      onConfirm: async () => {
        let count = 0;
        try {
          for (const f of files) {
            await api.call('upload', { kind: 'remove', id: f.id, version: f.version });
            count++;
          }
        } finally {
          query.retry();
          if (count) say(tr('已清理 ') + count + tr(' 份附件'));
        }
      },
    });
  }
  return (
    <div className="form">
      {local}
      <div className="cache-summary">
        <div className="row">
          <strong>{tr("服务器附件缓存")}</strong>
          <span className="fill" />
          <small>
            {sizeLabel(used)} / {sizeLabel(limit)}
          </small>
          <Icon label={tr("刷新附件")} icon={RefreshCw} size={14} onClick={query.retry} />
        </div>
        <progress value={used} max={limit} />
        {data.account?.manage && revision != null && (capacity ? (
          <form className="row cache-limit" onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.call('upload', { kind: 'configure', limitMiB: amount, revision: capacity.revision });
              setCapacity(undefined);
              query.retry();
            }, tr('已保存服务器缓存上限'));
          }}>
            <label>{tr('上限')} <input type="number" required min={minimum} max={32768} step={1}
              value={capacity.value} onChange={e => setCapacity({ ...capacity, value: e.target.value })} /> MiB</label>
            <button type="button" className="link" onClick={() => setCapacity(undefined)}>{tr('取消')}</button>
            <button className="primary" disabled={busy || !online || !Number.isInteger(amount) ||
              amount < minimum || amount > 32768 || capacity.revision !== revision}>{tr('保存')}</button>
          </form>
        ) : <button className="link" onClick={() => setCapacity({value: String(limit / 1048576), revision})}>
          {tr('修改缓存上限')}</button>)}
        {capacity && <small>{capacity.revision !== revision ? tr('上限已由其他设备更改，请取消后重试。') :
          tr('所有设备共用，可设为 {0}–32768 MiB。单份最大 {1}，每次最多 {2} 份。', minimum, sizeLabel(fileLimit), countLimit)}</small>}
        <small>{tr("仅含用户上传。未发送的残片保留 24 小时。已发送的原件只在手动清理时移除。")}</small>
      </div>
      <div className="wrap">
        <select
          aria-label={tr("附件来源")}
          className="file-origin"
          value={sessionId ?? ''}
          onChange={(e) => {
            scope(e.target.value || undefined);
            select({});
          }}
        >
          <option value="">{tr("所有对话")}</option>
          {home.members
            .filter((m) => m.role === 'bot' || (home.workerResidency && m.pinned) || m.sessionId === sessionId)
            .map((m) => (
              <option key={m.sessionId} value={m.sessionId}>
                {m.name}
                {m.sessionId === current?.sessionId ? tr(' · 当前') : ''}
              </option>
            ))}
        </select>
        <select
          aria-label={tr("附件筛选")}
          className="file-origin"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as typeof filter);
            select({});
          }}
        >
          <option value="all">{tr("全部附件")}</option>
          <option value="cold">{tr("30 天未取回")}</option>
          <option value="keep">{tr("已保留")}</option>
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
                aria-label={tr('选择 ') + f.name}
                onChange={(e) => select({ ...selected, [f.id]: e.target.checked ? f.version : 0 })}
              />
              <Row
                titleText={f.name}
                disabled={!f.messageId}
                className="file-meta"
                detail={
                  <>
                    {sizeLabel(f.bytes)} · {memberName(home, f.sessionId)} · {f.messageId ? tr('提交') : tr('未发送')}{' '}
                    <Time at={f.submittedAt ?? f.updated} />
                    {f.accessedAt ? (
                      <>
                        <br />
                        {tr("最近取回")} <Time at={f.accessedAt} />
                      </>
                    ) : null}
                    {old(f) ? tr(' · 可清理') : ''}
                  </>
                }
                tail={null}
                onClick={() => open({ kind: 'attachment', file: { id: f.id, name: f.name, bytes: f.bytes } })}
              />
              {f.messageId && (
                <Icon
                  label={f.pinned ? tr('取消保留') : tr('保留附件')}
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
                      f.pinned ? tr('已取消保留') : tr('已保留此附件'),
                    )
                  }
                />
              )}
              <Icon
                label={tr('清理 ') + f.name}
                icon={Trash2}
                size={15}
                disabled={busy || !online || locked(f)}
                onClick={() => remove([f])}
              />
            </div>
          ))}
        </div>
      ) : (
        <Empty>{tr("此范围内没有附件")}</Empty>
      )}
      {visible.length > 0 && (
        <div className="actions">
          <button
            className="link"
            disabled={!visible.some(old)}
            onClick={() => select(Object.fromEntries(visible.filter(old).map((f) => [f.id, f.version])))}
          >
            {tr("选择 30 天未取回的附件")}
          </button>
          <span className="fill" />
          <button
            className="secondary danger"
            disabled={!online || !chosen.length}
            onClick={() => remove(chosen)}
          >
            {tr("清理所选")}{chosen.length ? ' · ' + chosen.length : ''}
          </button>
        </div>
      )}
    </div>
  );
}
