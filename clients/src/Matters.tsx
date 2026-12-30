import { MatterIcon } from './MatterIcon.ts';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Ellipsis, Plus, X } from 'lucide-react';
import type { Member, Results } from './api.ts';
import { useUI, useAction, useRead, type MatterRef } from './context.ts';
import { tr } from './locale.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import './matters.css';

type Matter = Results['matters']['items'][number];
const labels = {active:'跟进中',archived:'已归档',cancelled:'已取消'} as const;

export const readOnly = (m:Member)=>m.matterTracking===false || m.archived || m.role==='worker' && (!m.pinned || !!m.taskId);

export function Matters({member:target,source,sheet}:{member:Member;source?:MatterRef;sheet?:boolean}) {
  const {home, api, client, online, show, close, matterId, filterMatter, say} = useUI();
  const member=home.members.find(m=>m.id===target.id) ?? target;
  const sessionId = member.sessionId;
  const [status, filter] = useState<Matter['status']>('active');
  const [query, search] = useState('');
  const [offset, page] = useState(0);
  const [edit, form] = useState<Matter | 'new'>();
  const [title, name] = useState('');
  const [reason, setReason] = useState('');
  const [state, mark] = useState<Matter['status']>('active');
  const {run,busy} = useAction();
  const params = {sessionId,status,query:query.trim() || undefined,offset};
  const read = useRead('matters:'+JSON.stringify(params),
    ()=>api.call('matters',{action:'list',...params}),'workspace');
  const list = read.value;
  const refs = source && [{messageId:source.messageId,version:source.version}];
  const select = (next:Matter['status'])=>{ filter(next);page(0); };
  const start = (item?:Matter)=>{
    form(item ?? 'new');name(item?.title ?? '');setReason(item?.reason ?? '');mark(item?.status ?? 'active');
  };
  function selectTopic(id:string) {
    if (sheet) close();
    filterMatter(member,id);
  }
  function finish() {
    show('matters');
    say(tr('关联已更新，原消息保留在会话中。'));
  }
  if (edit && !readOnly(member)) return <section className="group">
    <div className="section-title">
      <Icon label={tr('返回')} icon={ArrowLeft} onClick={()=>form(undefined)}/>
      <h3>{edit==='new' ? tr('新建事项') : tr('管理事项')}</h3>
    </div>
    <form className="form" onSubmit={e=>{
      e.preventDefault();
      void run(async()=>{
        const result = await api.call('matters',edit==='new'
          ? {action:'create',sessionId,title:title.trim(),refs}
          : {action:'update',sessionId,id:edit.id,version:edit.version,title:title.trim(),status:state,
            reason:state==='active' ? '' : reason.trim()});
        client.invalidateTimeline();
        form(undefined);
        select(state);search('');read.retry();
        if (source) finish();
        else if (edit==='new' && result.matter) selectTopic(result.matter.id);
      });
    }}>
      <label>{tr('事项名称')}
        <input aria-label={tr('事项名称')} value={title} onChange={e=>name(e.target.value)} maxLength={60}/>
      </label>
      {edit!=='new' && <>
        <select aria-label={tr('事项状态')} value={state} onChange={e=>mark(e.target.value as Matter['status'])}>
          <option value="active">{edit.status==='active' ? tr('跟进中') : tr('恢复跟进')}</option>
          <option value="archived">{tr('归档事项')}</option>
          <option value="cancelled">{tr('取消跟进')}</option>
        </select>
        {state!=='active' && <label>{tr('原因（选填）')}
          <input value={reason} maxLength={240} onChange={e=>setReason(e.target.value)}/>
        </label>}
        <small>{tr('仅调整事项状态，保留原有对话，不会启动或停止任务。')}</small>
      </>}
      <button className="primary" disabled={!title.trim() || busy || !online}>
        {edit==='new' && source ? tr('创建并关联') : tr('保存')}
      </button>
    </form>
  </section>;
  return <section className="group matter-list">
    <div className="section-title">
      {source && <Icon label={tr('返回')} icon={ArrowLeft} onClick={()=>show('matters')}/>}
      {sheet ? <span className="fill"/> : <h3>{source ? tr('关联到事项') : tr('跟进事项')}</h3>}
      {!sheet && !source && <Icon label={tr('收起跟进事项')} icon={X}
        onClick={()=>show(member.role==='worker'?'workspace':'work')}/>}
      {!readOnly(member) && <button className="link" onClick={()=>start()}><Plus size={15}/>{tr('新建事项')}</button>}
    </div>
    {!source && member.matterTracking!==undefined && !member.archived &&
      <label className="setting">{tr('自动跟进事项')}
        <input type="checkbox" role="switch" checked={member.matterTracking} disabled={busy || !online}
          onChange={e=>{
            const enabled=e.currentTarget.checked;
            void run(async()=>{
              await api.call('matters',{action:'tracking',sessionId,enabled});
              client.invalidateTimeline();
            });
          }}/>
      </label>}
    {member.matterTracking===false && <small>{tr('跟进已关闭，保留已有记录。')}</small>}
    <div className="form">
      <input type="search" placeholder={tr('搜索事项')} aria-label={tr('搜索事项')}
        value={query} maxLength={60} onChange={e=>{search(e.target.value);page(0);}}/>
      <div className="segments" role="group" aria-label={tr('事项状态')}>
        {(Object.keys(labels) as Matter['status'][]).map(k=><button key={k} aria-pressed={k===status} onClick={()=>select(k)}>{tr(labels[k])}</button>)}
      </div>
    </div>
    {!list ? <Loading {...read}/> : <>
      {list.items.map(item=>{
        const linked = source?.linked?.includes(item.id);
        return <div className="matter-row" key={item.id}>
          <Row icon={MatterIcon} titleText={item.title} accent={source ? linked : item.id===matterId}
            detail={<>{tr('{0} 条消息',item.count)} · <Time at={item.updatedAt} short/>{item.reason && ' · '+item.reason}</>}
            disabled={!!source && (!online || busy || !!readOnly(member) || (!linked && item.status!=='active'))}
            tail={source ? (linked ? <Check size={16}/> : <Plus size={16}/>) : null}
            aria-description={source ? linked ? tr('解除关联') : tr('关联到事项') : tr('筛选对话')}
            onClick={()=>{
              if (!source) return selectTopic(item.id);
              void run(async()=>{
                await api.call('matters',{sessionId,id:item.id,action:linked?'unlink':'link',refs});
                client.invalidateTimeline();
                finish();
              });
            }}/>
          {!source && !readOnly(member) && <Icon label={tr('管理事项')+' · '+item.title} icon={Ellipsis} onClick={()=>start(item)}/>}
        </div>;
      })}
      {!list.items.length && <Empty>{query || status!=='active' || offset ? tr('没有匹配的事项') :
        tr('在对话中让助手整理事项，或从一条消息开始关联。')}</Empty>}
      {(offset>0 || list.nextOffset!==undefined) && <div className="wrap">
        <button className="link" disabled={!offset} onClick={()=>page(Math.max(0,offset-20))}>{tr('上一页')}</button>
        <button className="link" disabled={list.nextOffset===undefined} onClick={()=>page(list.nextOffset!)}>{tr('下一页')}</button>
      </div>}
    </>}
  </section>;
}

// The work panel expands in place. A direct link to a message opens
// this same section, even when other work fills the viewport.
export function WorkMatters({member,source}:{member:Member;source?:MatterRef}) {
  const {data,show,panel,filterMatter}=useUI();
  const block=useRef<HTMLDivElement>(null);
  const expanded=panel==='matters';
  useLayoutEffect(()=>{
    if (expanded) block.current?.scrollIntoView({block:'nearest'});
  },[expanded,source]);
  const preview=data.selected===member.sessionId ? data.timeline?.matterPreview : undefined;
  return <div ref={block} className="work-matters">
    {expanded ? <Matters member={member} source={source}/> :
      <section className="group">
        <div className="section-title">
          <h3>{tr('跟进事项')}{preview && member.matterTracking!==false && ' · '+preview.total}</h3>
          <button className="link" aria-label={tr('查看全部')+' · '+tr('跟进事项')} onClick={()=>show('matters')}>{tr('查看全部')}</button>
        </div>
        {(member.scope.kind==='project' || member.matterTracking===false) && <small>
          {[member.scope.kind==='project' && member.name, member.matterTracking===false && tr('未开启跟进')].filter(Boolean).join(' · ')}
        </small>}
        {member.matterTracking!==false && preview?.items.slice(0,3).map(item=>
            <Row key={item.id} icon={MatterIcon} titleText={item.title} onClick={()=>filterMatter(member,item.id)}/>)}
      </section>}
  </div>;
}

export function useMatterThread() {
  const {api,data,current,matterId:id} = useUI();
  const sessionId = current?.sessionId;
  const key = JSON.stringify([data.scopeVersion,sessionId,id]);
  const [tail,setTail] = useState<{stamp:string; items:Results['matters']['messages']; next?:number}>();
  const {run,busy} = useAction();
  const more = (offset:number)=>api.call('matters',{sessionId,id,action:'read',offset});
  const read = useRead('matter:'+key,()=>more(0),true,!!id);
  const page = read.value;
  const matter = page?.matter;
  // A change of membership shifts offsets. Discard the old tail instead of
  // duplicating messages or retaining a link the user has just removed.
  const stamp = JSON.stringify([key,matter?.updatedAt,matter?.count,page?.nextOffset]);
  const rest = tail?.stamp===stamp ? tail : undefined;
  const next = rest ? rest.next : page?.nextOffset;
  const timeline = useMemo(()=>{
    const full = data.timeline;
    if (!full || !page) return;
    const items = new Map([...page.messages,...rest?.items ?? []].map(m=>[m.id,m]));
    // Merge live deltas from the original session while the normal event
    // refresh fetches authoritative tags. Never infer links from plain text.
    for (const m of full.messages) {
      if (m.withdrawn) items.delete(m.id);
      else if (m.status==='streaming' && !m.taskId && !m.requestId &&
          (!m.phase || m.phase==='final_answer') && (items.has(m.id) ||
            (m.references.length>0 && m.references.every(r=>items.get(r.messageId)?.version===r.version)))) items.set(m.id,m);
    }
    return {...full,messages:[...items.values()].sort((a,b)=>a.seq-b.seq),tools:[],milestones:[],
      reminders:[],reviews:undefined,limited:false,more:next!==undefined};
  },[data.timeline,page,rest,next]);
  if (!id) return;
  return {id,read,matter,timeline,busy,
    older:()=>{
      if (next===undefined) return;
      void run(async()=>{
        const result = await more(next);
        setTail({stamp,items:[...rest?.items ?? [],...result.messages],next:result.nextOffset});
      });
    }};
}
export type MatterFilter = NonNullable<ReturnType<typeof useMatterThread>>;

export function MatterBar({filter}:{filter:MatterFilter}) {
  const {current,client,filterMatter,api,online} = useUI();
  const {matter,read} = filter;
  const {run,busy} = useAction();
  if (!current) return null;
  const member=current;
  return <div className="matter-bar">
    <MatterIcon size={15}/>
    <strong className="clip" title={matter?.title}>{matter?.title ?? tr('事项')}</strong>
    {matter && <small>{tr(labels[matter.status])}</small>}
    {matter && matter.status!=='active' && !readOnly(member) && <button className="link" disabled={!online || busy}
      onClick={()=>void run(async()=>{
        await api.call('matters',{sessionId:member.sessionId,action:'update',id:matter.id,version:matter.version,status:'active'});
        client.invalidateTimeline();
        read.retry();
      })}>{tr('恢复跟进')}</button>}
    <Icon icon={X} label={tr('返回完整对话')} onClick={()=>filterMatter(member)}/>
  </div>;
}
