import { streamable } from './media-range.ts';
import { StreamPlayer } from './StreamPlayer.tsx';
import { tr } from './locale.ts';
import { ArrowLeft, ArrowUpRight, SlidersHorizontal, Download, FileText, Folder, FolderLock, Paperclip, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { value, type Member } from './api.ts';
import { useAction, useRead, useUI, type PanelRoute } from './context.ts';
import { explain } from './errors.ts';
import { canAttach, childPath, maxFile, readProjectFile, sizeLabel, type FileLocation, type ProjectEntry } from './files.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { FileManager } from './FileManager.tsx';
import { FilePreview } from './FilePreview.tsx';

type Source = { location: FileLocation; path: string; item: ProjectEntry; speaker?: Member };

export function Document({ source }: { source: Source }) {
  const { api, client, data, current, audience, say, home } = useUI();
  const { busy, run } = useAction();
  const { name, bytes: size } = source.item;
  const stream=streamable(name,size) && !!source.item.revision;
  const [load, start] = useState(!stream && size <= 8 * 1024 * 1024);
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
  if (stream && !load) return <>
    <div className="wrap"><small className="push">{tr('流式播放')} · {sizeLabel(size)}</small>
      {size<=maxFile && <button className="link" onClick={()=>start(true)}>{tr('完整读取')}</button>}
    </div>
    <StreamPlayer file={source} fallback={size<=maxFile?()=>start(true):undefined}/>
  </>;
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
        {!('server' in source.location && source.location.server !== '1') && current?.sessionId === data.selected && current && canAttach(current, home) && !audience.team && !!size && (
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
      <FilePreview name={name} bytes={bytes} source={{location:source.location,path:source.path}} />
    </>
  );
}

function HostPath({path, home, go}: {path:string; home:string; go:(path:string)=>void}) {
  const [value,set] = useState(path);
  return <form className="file-options" onSubmit={e => {
    e.preventDefault();
    if (value.startsWith('/')) go(value.replace(/\/+$/, '') || '/');
  }}>
    <div className="wrap">
      <button type="button" className="link" onClick={()=>go(home)}>{tr('服务器主目录')}</button>
      <button type="button" className="link" onClick={()=>go('/')}>{tr('文件系统 /')}</button>
      {path && <button type="button" className="link" onClick={()=>go('')}>{tr('已开放目录')}</button>}
    </div>
    <div className="host-path">
      <input aria-label={tr('服务器绝对路径')} placeholder={tr('粘贴服务器绝对路径')} value={value}
        spellCheck={false} autoComplete="off" onChange={e=>set(e.target.value)}/>
      <button className="secondary" disabled={!value.startsWith('/')}>{tr('前往目录')}</button>
    </div>
    <small>{tr('按服务器运行账户的权限访问。不会授权给助手。')}</small>
  </form>;
}

export function ProjectFiles({ projectId, children, directory, browse }: {
  projectId?: string;
  children: ReactNode;
  directory?: PanelRoute['directory'];
  browse: (view: NonNullable<PanelRoute['directory']>) => void;
}) {
  const { api, data, current, home, open, linkedFile } = useUI();
  const scope = projectId ?? (current?.scope.kind==='project' ? current.scope.id : undefined);
  const folders = scope ? home.projectFolders?.[scope] : undefined;
  const speaker = home.members.find(m => m.id === linkedFile?.memberId);
  const same = speaker && (scope ? speaker.scope.kind === 'project' && speaker.scope.id === scope
    : speaker.scope.kind === 'private' && speaker.scope.id === current?.scope.id);
  const link = useRead('file-link:' + JSON.stringify(linkedFile),
    () => api.call('fileLink', { memberId: linkedFile!.memberId, path: linkedFile!.path, preview: false }), false, !!same);
  const resolved = same ? link.value : undefined;
  const folder = resolved?.folder ?? directory?.folder ?? '';
  const path = resolved ? resolved.path.split('/').slice(0, -1).join('/') : directory?.path ?? '';
  const remote = directory?.remote ?? false;
  const admin = home.serverFolders && data.account?.manage;
  const member = scope ? undefined : current;
  const work = useMemo<FileLocation | undefined>(() => {
    if (scope) return { projectId: scope, ...(folder && { folder }) };
    if (member && !member.direct && home.memberFiles) return { memberId: member.id };
  }, [scope, folder, member?.direct, member?.id, home.memberFiles]);
  const server = admin && (remote || !work);
  const [options, configure] = useState(false);
  const [hidden, reveal] = useState(false);
  const [editing, edit] = useState(false);
  const management = server && home.serverFileMode === 'manage' && editing;
  const extra = !!home.serverFileMode && hidden;
  const hostHome = server && home.serverFileMode === 'manage' && home.serverHome;
  const host = !!hostHome && path.startsWith('/');
  const goHost = (next:string) => {
    if (next === path) result.retry();
    else browse({folder, remote:true, path:next});
  };
  const [page,setPage] = useState<{key:string; offsets:number[]}>();
  const pageKey = JSON.stringify([path,extra]);
  const offsets = host && page?.key === pageKey ? page.offsets : [];
  const start = offsets.at(-1) ?? 0;
  const location = useMemo<FileLocation | undefined>(() => server ? { server: host ? 'host' : extra ? 'hidden' : '1' } : work,
    [server, work, extra, host]);
  useEffect(() => { configure(false); reveal(false); edit(false); },[server, data.scopeVersion, home.serverFileMode]);
  // Navigation retains only the path and revision. Reads still go through
  // readProjectFile and its normal access and revision checks on every visit.
  const source = useMemo<Source | undefined>(() => {
    if (resolved && speaker) return { location: scope ? { projectId: scope, folder: resolved.folder } :
      { memberId: speaker.id }, path: resolved.path, item: resolved.item, speaker };
    const item = directory?.item;
    if (location && item) return { location, path: childPath(path,item.name),
      item, speaker: 'memberId' in location ? member : undefined };
  }, [resolved, speaker?.id, scope, directory, location, path, member?.id]);
  const follow = !!linkedFile && !source;
  const result = useRead(
    'files:' + JSON.stringify([location,path,extra,start]),
    async () => host ? api.call('hostFiles',{server:'host',action:'list',path,hidden:extra,start})
      : api.call('projectFiles', { ...location, path }),
    false,
    !!location && !source && !follow,
  );
  const v = result.value;
  const heading = source?.path || path;
  const up = path.split('/').slice(0, -1).join('/') || (host && path !== '/' ? '/' : '');
  const parent = v && 'parent' in v && typeof v.parent === 'string' ? v.parent : undefined;
  const nextPage = v && 'next' in v && typeof v.next === 'number' ? v.next : undefined;
  if (follow) return <section className="group">
    <button className="link" onClick={() => browse({ folder: '', path: '', remote: false })}><ArrowLeft size={15} />{tr('返回文件列表')}</button>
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
                onClick={() => browse({ folder, path: '', remote: false })}
              >
                {tr('工作目录')}
              </button>
              <button
                aria-pressed={remote}
                onClick={() => browse({ folder, path: '', remote: true })}
              >
                {tr('服务器目录')}
              </button>
            </div>
          )}
          {!server && !source && !!folders?.length && (
            <select aria-label={tr('工作目录')} value={folder} onChange={e => browse({ folder: e.target.value, path: '', remote: false })}>
              <option value="">{tr('主工作目录')}</option>
              {folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
          <div className="section-title">
            {heading && (
              <Icon
                label={source ? tr('返回文件列表') : tr('上一级目录')}
                icon={ArrowLeft}
                onClick={() => browse({ folder, remote, path: source ? path : up })}
              />
            )}
            <h3 className="clip fill" title={heading}>
              {host && heading !== '/' ? <bdi>{heading.split('/').at(-1)}</bdi> : heading ||
                (server ? (management ? tr('管理服务器文件') : tr('服务器文件 · 只读')) : projectId ? tr('项目文件') : tr('服务器工作目录'))}
            </h3>
            {server && !host && home.directoryAccess && path && !source && current?.role==='bot' && !current.quick && !current.direct && (
              <Icon label={tr('为 {0} 设置此目录权限',current.name)} icon={FolderLock}
                onClick={()=>open({kind:'directories',memberId:current.id,path})} />
            )}
            {server && home.serverFileMode && !source &&
              <Icon label={tr('文件浏览选项')} icon={SlidersHorizontal} aria-expanded={options} onClick={() => configure(!options)} />}
            {!source && <Icon label={tr('刷新文件列表')} icon={RefreshCw} onClick={result.retry} />}
          </div>
          {hostHome && !source && (!path || options || !!result.error) &&
            <HostPath key={path} path={host ? path : ''} home={hostHome} go={goHost}/>}
          {server && home.serverFileMode && !source && options && <div className="file-options">
            <label className="setting"><span className="fill">{host ? tr('显示隐藏项') : tr('显示普通隐藏项')}</span>
              <input type="checkbox" checked={extra} onChange={e => {
                reveal(e.target.checked);
                if (!e.target.checked && path.split('/').some(n => n.startsWith('.'))) browse({ folder, remote, path:'' });
              }}/></label>
            {home.serverFileMode === 'manage' && <label className="setting"><span className="fill">{tr('管理服务器文件')}</span>
              <input type="checkbox" checked={!!management} onChange={e => edit(e.target.checked)}/></label>}
          </div>}
          {source ? (
            <div className="project-file">
              <Document key={source.path} source={source} />
            </div>
          ) : !v ? (
            <Loading error={result.error} retry={result.retry} />
          ) : 'text' in v ? (
            <FilePreview name={path} bytes={new TextEncoder().encode(v.text)} />
          ) : (
            'items' in v && (
              <>
                {management && path && (!host || parent) && <FileManager key={JSON.stringify([path,extra,parent,start])}
                  path={path} parent={parent} items={v.items.filter(item=>!('link' in item && item.link))}
                  hidden={extra} refresh={result.retry}/>}
                {hostHome && !path && !!v.items.length && <small>{tr('已开放目录')}</small>}
                {v.items.map((i) => (
                  <Row
                    key={i.name}
                    icon={'link' in i && i.link ? ArrowUpRight : i.folder ? Folder : FileText}
                    titleText={i.name}
                    detail={
                      !i.folder ? (
                        <>
                          {sizeLabel(i.bytes)} · <Time at={i.updatedAt} />
                        </>
                      ) : undefined
                    }
                    onClick={() => {
                      const next = childPath(path,i.name);
                      if (i.folder || !i.revision) browse({ folder, remote, path: next });
                      else browse({ folder, remote, path, item: i });
                    }}
                  />
                ))}
                {!v.items.length && !v.limited && !(hostHome && !path) && <Empty>{tr('此目录暂无可查看的文件。')}</Empty>}
                {host && (!!offsets.length || nextPage !== undefined) && <div className="wrap">
                  <button className="link" disabled={!offsets.length}
                    onClick={()=>setPage({key:pageKey,offsets:offsets.slice(0,-1)})}>{tr('上一页')}</button>
                  <button className="link" disabled={nextPage === undefined}
                    onClick={()=>nextPage !== undefined && setPage({key:pageKey,offsets:[...offsets,nextPage]})}>{tr('下一页')}</button>
                </div>}
                {!host && v.limited && <small>{tr('仅展示部分条目。可在服务器上查看完整目录。')}</small>}
              </>
            )
          )}
        </section>
      )}
      {!source && !server && children}
    </>
  );
}
