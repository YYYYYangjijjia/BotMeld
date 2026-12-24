import { tr } from './locale.ts';
import { ArrowLeft, Download, FileText, Folder, FolderLock, Paperclip, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { value, type Member } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { explain } from './errors.ts';
import { maxFile, readProjectFile, sizeLabel, type FileLocation, type ProjectEntry } from './files.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { FilePreview } from './FilePreview.tsx';

type Source = { location: FileLocation; path: string; item: ProjectEntry; speaker?: Member };

function Document({ source }: { source: Source }) {
  const { api, client, data, current, audience, say } = useUI();
  const { busy, run } = useAction();
  const { name, bytes: size } = source.item;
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
      client.snapshot().directoryRevision === data.directoryRevision &&
      client.snapshot().scopeVersion === data.scopeVersion;
    const request = readProjectFile(api, source.location, source.path, source.item, valid, update, { source: source.speaker });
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
  }, [source, size, load, api, client, data.account, data.scopeVersion, data.directoryRevision]);
  if (size > maxFile) return <Empty>{tr('文件超过 32 MiB，暂不支持在这里打开。')}</Empty>;
  if (error) return <Empty>{error}</Empty>;
  if (!load)
    return (
      <button type="button" className="secondary" onClick={() => start(true)}>
        {tr('读取文件 ·')} {sizeLabel(size)}
      </button>
    );
  if (!bytes) return <progress aria-label={tr('正在读取文件')} max={size || 1} value={progress} />;
  const save = api.platform.saveFile;
  return (
    <>
      <div className="wrap">
        <small className="push">{sizeLabel(size)}</small>
        {save && (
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
            {tr('保存副本')}
          </button>
        )}
        {current?.sessionId === data.selected && current && !audience.team && !!size && (
          <button
            type="button"
            className="link"
            disabled={added || Object.hasOwn(data.transfers, current.sessionId)}
            aria-description={tr('添加到与 ') + current.name + tr(' 的对话草稿')}
            onClick={() => {
              const file = new File([bytes], name);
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
  const { api, data, current, home, open, linkedFile } = useUI();
  const [path, set] = useState('');
  const [source, choose] = useState<Source>();
  const [folder, setFolder] = useState('');
  const scope = projectId ?? (current?.scope.kind==='project' ? current.scope.id : undefined);
  const folders = scope ? home.projectFolders?.[scope] : undefined;
  const [remote, switchTo] = useState(false);
  const [follow, setFollow] = useState(!!linkedFile);
  const speaker = home.members.find(m => m.id === linkedFile?.memberId);
  const same = speaker && (scope ? speaker.scope.kind === 'project' && speaker.scope.id === scope
    : speaker.scope.kind === 'private' && speaker.scope.id === current?.scope.id);
  const link = useRead('file-link:' + JSON.stringify(linkedFile),
    () => api.call('fileLink', { memberId: linkedFile!.memberId, path: linkedFile!.path, preview: false }), false, follow && !!same);
  useEffect(() => {
    if (!follow || !link.value || !same) return;
    const { folder, path, item } = link.value;
    const location = scope ? { projectId:scope, folder } : { memberId: speaker.id };
    setFolder(folder ?? '');
    set(path.split('/').slice(0,-1).join('/'));
    choose({ location, path, item, speaker });
    setFollow(false);
  }, [follow, link.value, same, scope, speaker]);
  const admin = home.serverFolders && data.account?.manage;
  const work: FileLocation | undefined = scope
    ? { projectId:scope, ...(folder && { folder }) }
    : current && !current.direct && home.memberFiles
      ? { memberId: current.id }
      : undefined;
  const server = admin && (remote || !work);
  const location: FileLocation | undefined = server ? { server: '1' } : work;
  const result = useRead(
    'files:' + JSON.stringify(location) + ':' + path,
    () => api.call('projectFiles', { ...location, path }),
    false,
    !!location && !source && !follow,
  );
  const v = result.value;
  const heading = source?.path || path;
  if (follow) return <section className="group">
    <button className="link" onClick={() => setFollow(false)}><ArrowLeft size={15} />{tr('返回文件列表')}</button>
    <h3>{linkedFile?.path.split('/').at(-1)}</h3>
    {same ? <Loading error={link.error} retry={link.retry} /> : <Empty>{tr('来源已不可用')}</Empty>}
  </section>;
  return (
    <>
      {location && (
        <section className="group">
          {admin && work && !source && (
            <div className="segments">
              <button
                aria-pressed={!remote}
                onClick={() => {
                  switchTo(false);
                  set('');
                }}
              >
                {tr('工作目录')}
              </button>
              <button
                aria-pressed={remote}
                onClick={() => {
                  switchTo(true);
                  set('');
                }}
              >
                {tr('服务器目录')}
              </button>
            </div>
          )}
          {!server && !source && !!folders?.length && (
            <select aria-label={tr('工作目录')} value={folder} onChange={e=>{ setFolder(e.target.value); set(''); }}>
              <option value="">{tr('主工作目录')}</option>
              {folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
          <div className="section-title">
            {heading && (
              <Icon
                label={source ? tr('返回文件列表') : tr('上一级目录')}
                icon={ArrowLeft}
                onClick={() => {
                  if (source) choose(undefined);
                  else set(path.split('/').slice(0, -1).join('/'));
                }}
              />
            )}
            <h3 className="clip fill" title={heading}>
              {heading ||
                (server ? tr('服务器文件 · 只读') : projectId ? tr('项目文件') : tr('服务器工作目录'))}
            </h3>
            {server && home.directoryAccess && path && !source && current?.role==='bot' && !current.quick && !current.direct && (
              <Icon label={tr('为 {0} 设置此目录权限',current.name)} icon={FolderLock}
                onClick={()=>open({kind:'directories',memberId:current.id,path})} />
            )}
            {!source && <Icon label={tr('刷新文件列表')} icon={RefreshCw} onClick={result.retry} />}
          </div>
          {source ? (
            <div className="project-file">
              <Document key={data.scopeVersion} source={source} />
            </div>
          ) : !v ? (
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
                      else choose({ location, path: next, item: i, speaker: 'memberId' in location ? current : undefined });
                    }}
                  />
                ))}
                {!v.items.length && <Empty>{tr('此目录暂无可查看的文件。')}</Empty>}
                {v.limited && <small>{tr('仅展示部分条目。可在服务器上查看完整目录。')}</small>}
              </>
            )
          )}
        </section>
      )}
      {!source && !server && children}
    </>
  );
}
