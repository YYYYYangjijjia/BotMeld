import { ArrowLeft, FileText, Folder, Link2, Paperclip, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Member, Results } from './api.ts';
import { AttachmentView } from './Attachments.tsx';
import { useAction, useRead, useUI } from './context.ts';
import { childPath, sizeLabel, type FileLocation } from './files.ts';
import { tr } from './locale.ts';
import { Document } from './ProjectFiles.tsx';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';

type Item = Results['workspaceFiles']['items'][number];
type Link = Exclude<Item, {kind: 'upload'}>;
const kinds = { upload:'对话附件', result:'工作成果', reference:'参考资料', folder:'文件夹' } as const;

function Preview({ member, path, revision }: {member:Member; path:string; revision?:string}) {
  const {api, data} = useUI();
  const [accepted, accept] = useState(revision);
  const link = useRead('workspace-preview:' + JSON.stringify([member.id,path,data.directoryRevision]),
    () => api.call('fileLink',{memberId:member.id,path,preview:false}));
  const value = link.value;
  const projectId = member.scope.kind === 'project' ? member.scope.id : undefined;
  const source = useMemo(() => value && ({
    location:projectId ? {projectId,folder:value.folder} : {memberId:member.id},
    speaker:member, path:value.path, item:value.item,
  }), [member.id,projectId,value]);
  if (!source) return <Loading {...link}/>;
  if (revision && accepted !== source.item.revision) return <>
    <small>{tr('原文件已变更，索引未保存旧副本。')}</small>
    <button className="link" onClick={()=>accept(source.item.revision)}>{tr('查看当前版本')}</button>
  </>;
  return <div className="project-file"><Document key={source.item.revision} source={source}/></div>;
}

function Directory({member, root, choose}: {member:Member; root?:string; choose?:(path:string,folder:boolean)=>void}) {
  const {api, home} = useUI();
  const prefix = member.scope.kind==='project' && root?.match(/^(dir_[0-9a-f]{18})\//)?.[1] || '';
  const base = root?.slice(prefix ? prefix.length+1 : 0) ?? '';
  const [folder, switchFolder] = useState(prefix);
  const [path, go] = useState(base);
  const [file, open] = useState('');
  const projectId = member.scope.kind==='project' ? member.scope.id : undefined;
  const folders = projectId && home.projectFolders?.[projectId];
  const location:FileLocation = projectId ? {projectId,...(folder && {folder})} : {memberId:member.id};
  const list = useRead('workspace-browse:'+JSON.stringify([location,path]),
    () => api.call('projectFiles',{...location,path}),false,!file);
  const page = list.value;
  const full = (part:string) => folder ? childPath(folder,part) : part;
  return <>
    {!root && folders && !!folders.length && <select aria-label={tr('工作目录')} value={folder}
      onChange={e=>{switchFolder(e.target.value);go('');}}>
      <option value="">{tr('主工作目录')}</option>
      {folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
    </select>}
    {(path!==base || file) && <button className="link" onClick={()=>file ? open('') : go(path.split('/').slice(0,-1).join('/'))}>
      <ArrowLeft size={14}/>{tr('上一级')}</button>}
    {file ? <Preview member={member} path={full(file)}/> : !page ? <Loading {...list}/> : 'items' in page && <>
      {path && <small>{path}</small>}
      {choose && path && <button className="link" onClick={()=>choose(full(path),true)}>{tr('关联此文件夹')}</button>}
      {page.items.map(i=><Row key={i.name} icon={i.folder ? Folder : FileText} titleText={i.name}
        detail={i.folder ? undefined : sizeLabel(i.bytes)} onClick={()=>{
          const next = childPath(path,i.name);
          if (i.folder) go(next);
          else if (choose) choose(full(next),false);
          else open(next);
        }}/>)}
      {!page.items.length && <Empty>{tr('此目录暂无可查看的文件。')}</Empty>}
      {page.limited && <small>{tr('仅列出部分文件')}</small>}
    </>}
  </>;
}

function Editor({member,previous,done}: {member:Member;previous?:Link;done:()=>void}) {
  const {api} = useUI();
  const {run,busy} = useAction();
  const [path, set] = useState(previous?.path);
  const [folder, mark] = useState(previous?.kind==='folder');
  const [note, change] = useState(previous?.note ?? '');
  const [kind, select] = useState(previous?.kind==='result' ? 'result' : 'reference');
  if (!path) return <Directory member={member} choose={(p,f)=>{set(p);mark(f);}}/>;
  return <form className="form" onSubmit={e=>{
    e.preventDefault();
    void run(async()=>{
      await api.call('workspaceLink',{memberId:member.id,path,note:note.trim(),kind,seq:previous?.seq,action:'link'});
      done();
    });
  }}>
    <strong>{member.name}</strong><small>{path}</small>
    {!folder && <select value={kind} aria-label={tr('资料类型')} onChange={e=>select(e.target.value)}>
      <option value="reference">{tr('参考资料')}</option><option value="result">{tr('工作成果')}</option>
    </select>}
    <input aria-label={tr('资料备注')} placeholder={tr('资料备注')} maxLength={240} value={note} onChange={e=>change(e.target.value)}/>
    <small>{tr('仅关联原路径，文件变更后可更新索引。')}</small>
    <button className="primary" disabled={busy}>{previous ? tr('更新关联') : tr('关联文件')}</button>
  </form>;
}

function Detail({item,member,done}:{item:Item;member:Member;done:()=>void}) {
  const {api,jump} = useUI();
  const {run,busy} = useAction();
  const [edit, set] = useState(false);
  if (item.kind==='upload') return <>
    <button className="link" onClick={()=>jump(member.sessionId,item.messageId)}>{tr('定位到原消息')}</button>
    <AttachmentView file={{id:item.attachmentId,name:item.name,bytes:item.bytes}}/>
  </>;
  if (edit) return <Editor member={member} previous={item} done={done}/>;
  return <>
    <small>{item.path}</small>
    {item.note && <p>{item.note}</p>}
    {!member.archived && !item.archived && <>
      <div className="wrap">
        <button className="link" onClick={()=>set(true)}>{tr('更新关联')}</button>
        <button className="link" disabled={busy} onClick={()=>void run(async()=>{
          await api.call('workspaceLink',{memberId:member.id,path:item.path,seq:item.seq,action:'unlink'});
          done();
        })}>{tr('移除关联')}</button>
      </div>
      <small>{tr('移除关联会保留原文件。')}</small>
    </>}
    {item.kind==='folder' ? <Directory member={member} root={item.path}/>
      : <Preview member={member} path={item.path} revision={item.revision}/>}
  </>;
}

export function WorkerWorkspace({member}:{member:Member}) {
  const {api,home} = useUI();
  const [owner, filter] = useState('');
  const [query, search] = useState('');
  const [kind, select] = useState('');
  const [page, move] = useState<{offset:number; through?:number}>({offset:0});
  const [view, open] = useState<Item | 'new'>();
  const workers = member.role==='bot' ? home.members.filter(m=>m.role==='worker' && !m.quick && !m.departure &&
    m.scope.kind==='private' && m.scope.id===member.id && (m.managerId??m.creatorId)===member.id &&
    (!m.routineId || m.pinned || m.resident)) : [];
  const sourceId = view && view!=='new' ? view.memberId : owner;
  const target = !sourceId || sourceId===member.id ? member : workers.find(m=>m.id===sourceId);
  const args = {memberId:member.id,workerId:owner||undefined,...page,query:query.trim(),kind:kind||undefined};
  const result = useRead('workspace-files:'+JSON.stringify(args),()=>api.call('workspaceFiles',args),'workspace',!view);
  const list = result.value;
  function first(){move({offset:0});}
  function done(){first();open(undefined);result.retry();}
  return <section className="group worker-workspace">
    {view ? <>
      <button className="link" onClick={()=>open(undefined)}><ArrowLeft size={15}/>{tr('返回文件列表')}</button>
      {!target ? <Empty>{tr('来源已不可用')}</Empty> : view==='new' ? !target.archived && <Editor member={target} done={done}/> : <>
        <h3>{view.name}</h3>
        <small>{target.name} · {tr(kinds[view.kind])} · <Time at={view.at} full/></small>
        <Detail member={target} item={view} done={done}/>
      </>}
    </> : <>
      <div className="section-title">
        <h3>{tr('资料索引')}</h3>
        {target && !target.archived && <button className="link" onClick={()=>open('new')}><Link2 size={14}/>{tr('关联文件')}</button>}
        <Icon label={tr('刷新')} icon={RefreshCw} onClick={()=>{first();result.retry();}}/>
      </div>
      <div className="form">
        <input type="search" aria-label={tr('搜索资料')} placeholder={tr('搜索文件、成员或备注')}
          maxLength={160} value={query} onChange={e=>{search(e.target.value);first();}}/>
        <div className="wrap">
          {(!!workers.length || !!owner) && <select aria-label={tr('资料来源')} value={owner} onChange={e=>{filter(e.target.value);first();}}>
            <option value="">{tr('全部来源')}</option>
            {workers.map(w=><option key={w.id} value={w.id}>{w.name}{w.archived && ' · '+tr('已归档')}</option>)}
          </select>}
          <select aria-label={tr('资料类型')} value={kind} onChange={e=>{select(e.target.value);first();}}>
            <option value="">{tr('全部类型')}</option>
            {(Object.keys(kinds) as Item['kind'][]).map(k=><option key={k} value={k}>{tr(kinds[k])}</option>)}
          </select>
        </div>
      </div>
      {!list ? <Loading {...result}/> : <>
        {list.items.map(i=><Row key={i.kind==='upload' ? i.attachmentId : i.seq}
          icon={i.kind==='upload' ? Paperclip : i.kind==='folder' ? Folder : FileText} titleText={i.name}
          detail={<>{i.memberName}{i.archived && ' · '+tr('已归档')} · {tr(kinds[i.kind])} · <Time at={i.at} short/>
            {i.kind!=='upload' && i.note && <> · {i.note}</>}</>} onClick={()=>open(i)}/>)}
        {!list.items.length && <Empty>{query || kind || page.offset ? tr('没有匹配的资料') : tr('已送达的附件和关联的文件会显示在这里。')}</Empty>}
        {(page.offset>0 || list.nextOffset!==undefined) && <div className="wrap">
          <button className="link" disabled={!page.offset} onClick={()=>move({offset:Math.max(0,page.offset-20),through:list.through})}>{tr('上一页')}</button>
          <button className="link" disabled={list.nextOffset===undefined}
            onClick={()=>move({offset:list.nextOffset!,through:list.through})}>{tr('下一页')}</button>
        </div>}
      </>}
    </>}
  </section>;
}
