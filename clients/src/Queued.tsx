import { useState } from 'react';
import { ChevronRight, ListClock } from 'lucide-react';
import type { Message, Session } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Time } from './shared.tsx';
import { translated, tr } from './locale.ts';

type Item = NonNullable<Session['queueItems']>[number];
const types: Record<string,string> = translated({
  brief:'任务指令', supplement:'补充要求', correction:'任务更正', result:'任务结果',
  request:'待处理请求', exception:'任务异常', report:'工作回报', board:'共享板',
  reminder:'定时提醒', subscription:'订阅通知',
});

function QueueSource({item, mine, session}: {item?: Item; mine: boolean; session: string}) {
  const {home} = useUI();
  const origin = item?.origin;
  const sender = origin && home.members.find(m=>m.id===origin.senderId);
  const label = mine || origin?.source==='user' ? tr('我') :
    !origin ? tr('来源未知') :
    origin.senderId==='BotMeld' ? 'BotMeld' :
    origin.phase==='reminder' ? tr('定时提醒') :
    origin.phase==='subscription' && sender?.sessionId===session ? tr('订阅通知') :
    sender?.name ?? (origin.source==='worker' ? tr('未知 Worker') : tr('未知 Bot'));
  return <bdi className="queue-source" title={label}>{label}</bdi>;
}

function useQueue(session?:Session) {
  const {data} = useUI();
  const messages = new Map(data.timeline?.messages.filter(m=>m.sessionId===session?.id).map(m=>[m.id,m]));
  return (session?.queue??[]).map((id,i)=>{
    const item = session?.queueItems?.[i];
    const ref = item?.ref;
    const m = messages.get(ref?.messageId??id);
    const message = m?.source==='user' && (!ref || ref.version===m.version) ? m : undefined;
    return {id,item,message};
  });
}

function useItem(sessionId:string,id:string,item?:Item,known?:Message,enabled=true) {
  const {api} = useUI();
  return useRead('queued/'+sessionId+'/'+id,()=>api.call('queuedMessage',{sessionId,id}),
    false,!!item && !known && enabled);
}

export function QueueButton({session}:{session:Session}) {
  const entries = useQueue(session);
  const {open,tasks,data} = useUI();
  const entry = entries.findLast(e=>e.message || (e.item?.ref && !e.item.managed && !e.item.taskId)) ?? entries[0]!;
  const {id,item,message} = entry;
  const {value} = useItem(session.id,id,item,message);
  const task = tasks.find(t=>t.taskId===item?.taskId);
  const pending = data.outbox.find(o=>o.sessionId===session.id && o.id===id);
  const preview = message?.text || value?.message?.text || pending?.text || task?.title ||
    types[value?.phase??item?.origin?.phase??''] || tr('查看详情');
  return <button type="button" className="queue-preview" onClick={()=>open({kind:'queue',sessionId:session.id})}>
    <ListClock size={16} />
    {!session.recovery && !session.review && <b>{entries.length} {tr('条待投递')}</b>}
    <QueueSource item={item} session={session.id} mine={!!(message || value?.message || pending)} />
    <span className="clip">{preview.slice(0,180)}</span>
    <ChevronRight size={15}/>
  </button>;
}

async function takeBack(ui:ReturnType<typeof useUI>,m:Message,id:string,close=false) {
  await ui.client.recallQueued(m,id);
  if (ui.client.snapshot().selected!==m.sessionId) return;
  if (ui.audience.team) ui.setAudience({...ui.audience,team:false});
  if (ui.answer) ui.reply();
  if (close) ui.close();
  requestAnimationFrame(ui.focus);
}

export function editMessage(ui:ReturnType<typeof useUI>,m:Message) {
  const pending = ui.session?.id===m.sessionId && !m.needsNotice && m.delivery==='received' &&
    ui.session.queueItems?.find(q=>!q.managed && q.ref?.messageId===m.id && q.ref.version===m.version);
  if (!pending) return ui.open({kind:'revise',message:m});
  void takeBack(ui,m,pending.id).then(()=>ui.say(tr('已取回输入框，修改后请重新发送')),ui.notifyError)
    .finally(()=>ui.client.schedule(0));
}

function QueueRow({sessionId,entry,index,first}:{sessionId:string;entry:ReturnType<typeof useQueue>[number];index:number;first:boolean}) {
  const {id,item,message} = entry;
  const [expanded,set] = useState(first);
  const ui = useUI();
  const {busy,run} = useAction();
  const {value,error,retry} = useItem(sessionId,id,item,message,expanded);
  const m = message??value?.message;
  const task = ui.tasks.find(t=>t.taskId===item?.taskId);
  const editable = m && item && !item.managed && !m.taskId && !m.requestId && !m.withdrawn &&
    !m.needsNotice && m.delivery==='received';
  const label = types[value?.phase??item?.origin?.phase??''] || (item?.taskId ? tr('任务') : tr('系统通知'));
  return <details className="queue-item" open={expanded} onToggle={e=>set(e.currentTarget.open)}>
    <summary>{index+1}
      <QueueSource item={item} session={sessionId} mine={!!m} />
      <span className="clip">{m?.text.slice(0,180) || task?.title || (item ? label : tr('待投递'))}</span>
      {m && <Time at={m.at}/>}</summary>
    {expanded && (m ? <>
      <div className="plain">{m.text}</div>
      {m.attachments?.map(a=><small key={a.id}>{a.name}</small>)}
      {editable && <div className="row">
        <button className="link" disabled={busy || !ui.online} onClick={()=>void run(()=>takeBack(ui,m,id,true),tr('已取回输入框，修改后请重新发送'))}>{tr('编辑')}</button>
        <button className="link" disabled={busy || !ui.online} onClick={()=>void run(async()=>{
          await ui.api.post('postMessage',{kind:'withdraw',sessionId,messageId:m.id,version:m.version,queueId:id});
        },tr('已取消发送'))}>{tr('取消发送')}</button>
      </div>}
    </> : error ? <button className="link" onClick={retry}>{error} · {tr('重试')}</button> :
      <small>{item ? value ? label + ' · ' + (task?.title || item.taskId || tr('由系统投递')) : tr('加载中') : tr('请升级 Server 查看完整队列。')}</small>)}
  </details>;
}

export function QueueDetails({sessionId}:{sessionId:string}) {
  const {session} = useUI();
  const entries = useQueue(session?.id===sessionId ? session : undefined);
  if (!entries.length) return <p role="status">{tr('暂无待投递消息')}</p>;
  return <div className="form">
    <small>{entries.length} {tr('条待投递')}{session?.paused ? ' · '+tr('已暂停') :
      session?.waiting ? tr(' · 正在等候引擎资源') : ''}</small>
    {entries.map((entry,index)=><QueueRow key={entry.id} {...{sessionId,entry,index}} first={index===0}/>)}
  </div>;
}
