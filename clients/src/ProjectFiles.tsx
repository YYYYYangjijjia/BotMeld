import { tr } from './locale.ts';
import { ArrowLeft, Download, FileText, Folder, FolderOpen, Paperclip, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { value } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { explain } from './errors.ts';
import { maxFile, readProjectFile, sizeLabel, type ProjectEntry } from './files.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { FilePreview } from './FilePreview.tsx';

type Source = { file: File } | { projectId: string; path: string; item: ProjectEntry };

function Document({ source }: { source: Source }) {
  const { api, client, data, current, audience, say } = useUI();
  const { busy, run } = useAction();
  const { name } = 'file' in source ? source.file : source.item;
  const size = 'file' in source ? source.file.size : source.item.bytes;
  const [load, start] = useState(size <= 8 * 1024 * 1024);
  const [bytes, loaded] = useState<Uint8Array<ArrayBuffer>>();
  const [error, fail] = useState('');
  const [progress, update] = useState(0);
  const [staged, remember] = useState<File>();
  const added = !!current && data.staged[current.sessionId]?.some((entry) => entry.file === staged);
  useEffect(() => {
    if (!load || size > maxFile) return;
    let active = true;
    const valid = () =>
      active &&
      client.snapshot().account === data.account &&
      client.snapshot().scopeVersion === data.scopeVersion;
    const request =
      'file' in source
        ? source.file.arrayBuffer().then((buffer) => new Uint8Array(buffer))
        : readProjectFile(api, source.projectId, source.path, source.item, valid, update);
    void request.then(
      (result) => {
        if (valid()) loaded(result);
      },
      (e) => {
        if (valid()) fail(explain(e));
      },
    );
    return () => {
      active = false;
    };
  }, [source, size, load, api, client, data.account, data.scopeVersion]);
  if (size > maxFile) return <Empty>{tr("文件超过 32 MiB，暂不支持在这里打开。")}</Empty>;
  if (error) return <Empty>{error}</Empty>;
  if (!load)
    return (
      <button type="button" className="secondary" onClick={() => start(true)}>
        {tr("读取文件 ·")} {sizeLabel(size)}
      </button>
    );
  if (!bytes) return <progress aria-label={tr("正在读取文件")} max={size || 1} value={progress} />;
  const save = api.platform.saveFile;
  return (
    <>
      <div className="wrap">
        <small className="push">{sizeLabel(size)}</small>
        {save && !('file' in source) && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if (value(await save(name, bytes))) say(tr('已保存副本'));
              })
            }
          >
            <Download size={14} />
            {tr("保存副本")}
          </button>
        )}
        {current?.sessionId === data.selected && current && !audience.team && !!size && (
          <button
            type="button"
            className="link"
            disabled={added || Object.hasOwn(data.transfers, current.sessionId)}
            title={tr('添加到与 ') + current.name + tr(' 的对话草稿')}
            onClick={() => {
              const file = 'file' in source ? source.file : new File([bytes], name);
              remember(file);
              client.selectFiles(current.sessionId, [file]);
            }}
          >
            <Paperclip size={14} />
            {added ? tr('已添加到草稿') : tr('添加到消息')}
          </button>
        )}
      </div>
      <FilePreview name={name} bytes={bytes} />
    </>
  );
}

export function ProjectFiles({ projectId, children }: { projectId?: string; children: ReactNode }) {
  const { api, data } = useUI();
  const [path, set] = useState('');
  const [source, choose] = useState<Source>();
  const local = useRef<HTMLInputElement>(null);
  const result = useRead(
    'files:' + projectId + ':' + path,
    () => api.call('projectFiles', { projectId, path }),
    false,
    !!projectId,
  );
  const v = result.value;
  const heading = source ? ('file' in source ? source.file.name : source.path) : path;
  return (
    <>
      <section className="group">
        <div className="section-title">
          {heading && (
            <Icon
              label={source ? tr('返回文件列表') : tr('上一级目录')}
              icon={ArrowLeft}
              onClick={() => {
                if (source) {
                  choose(undefined);
                  result.retry();
                } else set(path.split('/').slice(0, -1).join('/'));
              }}
            />
          )}
          <h3 className="clip fill" title={heading}>
            {heading || (projectId ? tr('项目文件') : tr('查看文件'))}
          </h3>
          {!source && (
            <>
              <input
                type="file"
                hidden
                aria-label={tr("选择本地预览文件")}
                ref={local}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) choose({ file });
                  e.target.value = '';
                }}
              />
              <button type="button" className="link" onClick={() => local.current?.click()}>
                <FolderOpen size={15} />
                {tr("本地预览")}
              </button>
              {projectId && <Icon label={tr("刷新项目文件")} icon={RefreshCw} onClick={result.retry} />}
            </>
          )}
        </div>
        {source ? (
          <div className="project-file">
            <Document key={data.scopeVersion} source={source} />
          </div>
        ) : !projectId ? null : !v ? (
          <Loading error={result.error} retry={result.retry} />
        ) : 'text' in v ? (
          <FilePreview name={path} bytes={new TextEncoder().encode(v.text)} />
        ) : (
          'items' in v && (
            <>
              {v.items.map((i) => (
                <Row
                  key={i.name}
                  icon={i.folder ? Folder : FileText}
                  titleText={i.name}
                  detail={
                    !i.folder ? (
                      <>
                        {sizeLabel(i.bytes)} · <Time at={i.updatedAt} />
                      </>
                    ) : undefined
                  }
                  onClick={() => {
                    const next = path ? path + '/' + i.name : i.name;
                    if (i.folder || !i.revision) set(next);
                    else choose({ projectId, path: next, item: i });
                  }}
                />
              ))}
              {!v.items.length && <Empty>{tr("此目录暂无可查看的文件。")}</Empty>}
              {v.limited && <small>{tr("仅展示部分条目。可在服务器上查看完整目录。")}</small>}
            </>
          )
        )}
      </section>
      {!source && children}
    </>
  );
}
