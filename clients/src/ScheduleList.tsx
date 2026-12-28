import { useState } from 'react';
import { AlarmClock, Repeat2, Square, SquareCheck } from 'lucide-react';
import type { Desk, Member, Results } from './api.ts';
import { botSchedules, scheduleDetail, useAction, useRead, useUI, type Schedule } from './context.ts';
import { explain } from './errors.ts';
import { tr } from './locale.ts';
import { Empty, Loading, Row, Time } from './shared.tsx';

type HistoryItem = Results['reminderHistory']['items'][number];
function usePast(member: Member, preview: boolean, enabled: boolean) {
  const {api,home} = useUI();
  return useRead('past:' + member.id + ':' + preview, async () => {
    const items: HistoryItem[] = [];
    let before = 0;
    do {
      const page = await api.call('reminderHistory',{botId:member.id,before,preview:preview?1:0});
      items.push(...page.items);
      if (before && page.before >= before) throw Error('invalid_cursor');
      before = page.before;
    } while (before && !preview);
    return items;
  }, 'workspace', !!home.reminderHistory && enabled);
}

export function useSchedules(member: Member, desk: Desk | undefined, preview = false, visible = true) {
  const {home} = useUI();
  const plans = botSchedules(member,home,desk);
  const upcoming = plans.filter(p => !p.paused);
  const past = usePast(member,preview,visible && (!preview || upcoming.length < 3));
  const history: Schedule[] = (past.value ?? []).map(r => ({
    ...r, title:r.title || r.text, repeat:false, paused:false, revision:undefined,
    ended:r.expired ? 'expired' : 'completed',
  }));
  for (const r of desk?.routines ?? []) {
    if (r.status !== 'expired') continue;
    history.push({id:r.id, at:r.until ?? r.last?.at, title:r.title || tr('定时任务已过期'),
      text:r.text, paused:false, repeat:true, revision:r.revision, ended:'expired'});
  }
  history.sort((a,b) => (b.at ?? 0) - (a.at ?? 0));
  // Only fill vacant preview slots. Keep paused plans accessible below those slots.
  const rows: Schedule[] = preview
    ? [...upcoming, ...history.slice(0,Math.max(0,3-upcoming.length)), ...plans.filter(p=>p.paused)]
    : [...plans,...history];
  return {rows,past};
}

const status = (r: Schedule) => r.ended === 'expired' ? tr('已过期') : r.ended ? tr('已完成')
  : r.paused ? tr('已暂停') : tr('待触发');
const key = (r: Schedule) => r.id + ':' + (r.revision ?? 'once');
type Action = 'pause' | 'resume' | 'cancel';

export function ReminderDetail({member,id,history}: {member:Member;id:string;history?:boolean}) {
  const {home,online,open,api} = useUI();
  const past = usePast(member,false,!!history);
  const reminder = history ? past.value?.find(r=>r.id===id)
    : home.reminders.find(r=>r.id===id && r.sessionId===member.sessionId);
  if (history && !past.value) return <Loading error={past.error} retry={past.retry}/>;
  if (!reminder) return <Empty>{tr('该定时任务已结束或不可用。')}</Empty>;
  return <article className="routine-card">
    <strong>{reminder.title ?? member.name}</strong>
    <Time at={reminder.at} full/>
    <p>{reminder.text}</p>
    <small>{reminder.mode==='alert' ? tr('仅提醒') : tr('由 {0} 跟进',member.name)}</small>
    {history ? <small>{'expired' in reminder && reminder.expired ? tr('已过期') : tr('已触发，后续工作请查看会话。')}</small>
      : <button className="secondary" disabled={!online} onClick={()=>open({kind:'confirm',
          title:tr('取消提醒'), description:reminder.text, action:tr('取消提醒'), danger:true,
          onConfirm:()=>api.post('postBoard',{kind:'cancelReminder',sessionId:member.sessionId,
            reminderId:id,...(home.reminderHistory && {scheduledOnly:true})})})}>{tr('取消提醒')}</button>}
  </article>;
}

export function ScheduleList({member}: {member:Member}) {
  const {api,open,home,online} = useUI();
  const {busy,run} = useAction();
  const project = member.scope.kind==='project';
  const desk = useRead('schedules:'+member.id,()=>api.call('desk',{botId:member.id}),true,!project);
  const {rows,past} = useSchedules(member,desk.value);
  const [query,search] = useState('');
  const [type,filter] = useState('all');
  const [state,show] = useState('all');
  const [selection,select] = useState<Set<string>>();
  const [result,report] = useState('');
  const needle = query.trim().toLowerCase();
  const visible = rows.filter(r =>
    (type==='all' || r.repeat===(type==='routine')) &&
    (state==='all' || (state==='live' ? !r.ended : (r.ended ?? (r.paused ? 'paused':'scheduled'))===state)) &&
    (!needle || (r.title+' '+r.text).toLowerCase().includes(needle)));
  const eligible = visible.filter(r=>!r.ended);
  const picked = eligible.filter(r=>selection?.has(key(r)));
  const pausable = picked.filter(r=>r.repeat && !r.paused);
  const resumable = picked.filter(r=>r.paused);
  const locked = busy || !online;
  function reset() {
    if (selection) select(new Set());
    report('');
  }
  function toggle(r:Schedule) {
    const next = new Set(selection);
    if (!next.delete(key(r))) next.add(key(r));
    select(next);
    report('');
  }
  async function apply(action:Action, items:Schedule[], active=()=>true) {
    let done = 0;
    const errors: string[] = [];
    const remaining = new Set(selection);
    for (const r of items) {
      if (!active()) break;
      try {
        await api.post('postBoard', r.repeat
          ? {kind:'routine',sessionId:member.sessionId,action,routineId:r.id,revision:r.revision}
          : {kind:'cancelReminder',sessionId:member.sessionId,reminderId:r.id,...(home.reminderHistory && {scheduledOnly:true})});
        remaining.delete(key(r));
        done++;
      } catch (error) {
        errors.push(r.title+' · '+explain(error));
      }
    }
    select(remaining);
    report([tr('已处理 {0} 项，未完成 {1} 项',done,items.length-done),...errors].join('\n'));
    if (!project) desk.retry();
  }
  function cancel() {
    open({kind:'confirm', title:tr('取消所选计划'), danger:true, action:tr('取消 {0} 项',picked.length),
      description:[tr('取消 {0} 项计划？已交给助手的工作可能仍在进行。',picked.length),
        ...picked.map(r=>'• '+r.title+' · '+(r.at ? new Date(r.at).toLocaleString() : status(r)))].join('\n'),
      onConfirm:active=>apply('cancel',picked,active)});
  }
  return <div className="form schedule-list">
    <div className="row">
      <strong className="fill clip">{member.name}</strong>
      {!selection && <>
        <button className="link" disabled={locked} onClick={()=>open({kind:'remind',member})}>{tr('添加提醒')}</button>
        {!project && <button className="link" disabled={locked || !desk.value?.routines}
          onClick={()=>open({kind:'routineEdit',member})}>{tr('新建周期任务')}</button>}
      </>}
      <button className="link" disabled={busy} onClick={()=>{select(selection ? undefined : new Set());report('');}}>
        {selection ? tr('完成') : tr('批量操作')}</button>
    </div>
    <input type="search" aria-label={tr('搜索任务名称或内容')} placeholder={tr('搜索任务名称或内容')}
      value={query} disabled={busy} onChange={e=>{search(e.target.value);reset();}}/>
    <div className="schedule-filters">
      <select aria-label={tr('任务类型')} value={type} disabled={busy} onChange={e=>{filter(e.target.value);reset();}}>
        <option value="all">{tr('任务类型')} · {tr('全部')}</option>
        <option value="once">{tr('一次性提醒')}</option>
        <option value="routine">{tr('周期任务')}</option>
      </select>
      <select aria-label={tr('任务状态')} value={state} disabled={busy} onChange={e=>{show(e.target.value);reset();}}>
        <option value="all">{tr('任务状态')} · {tr('全部')}</option>
        <option value="live">{tr('隐藏已完成和已过期')}</option>
        <option value="scheduled">{tr('待触发')}</option>
        <option value="paused">{tr('已暂停')}</option>
        <option value="completed">{tr('已完成')}</option>
        <option value="expired">{tr('已过期')}</option>
      </select>
    </div>
    {selection && <div className="schedule-actions">
      <div className="row">
        <strong className="fill">{tr('已选 {0} 项',picked.length)}</strong>
        <button className="link" disabled={busy || !eligible.length}
          onClick={()=>select(new Set(picked.length===eligible.length ? [] : eligible.map(key)))}>
          {picked.length && picked.length===eligible.length ? tr('取消全选') : tr('全选匹配项')}</button>
      </div>
      <div className="wrap">
        {!project && <>
          <button className="secondary" disabled={locked || !pausable.length}
            onClick={()=>void run(()=>apply('pause',pausable))}>{tr('暂停 {0} 项',pausable.length)}</button>
          <button className="secondary" disabled={locked || !resumable.length}
            onClick={()=>void run(()=>apply('resume',resumable))}>{tr('恢复 {0} 项',resumable.length)}</button>
        </>}
        <button className="secondary danger" disabled={locked || !picked.length}
          onClick={cancel}>{tr('取消 {0} 项',picked.length)}</button>
      </div>
      {!project && picked.some(r=>!r.repeat) && <small>{tr('仅周期任务可暂停或恢复。')}</small>}
    </div>}
    {result && <p role="status" className="plain">{result}</p>}
    {!project && !desk.value && <Loading error={desk.error} retry={desk.retry}/>}
    {!home.reminderHistory ? <small>{tr('一次性提醒历史需要更新 Server。')}</small>
      : !past.value && <Loading error={past.error} retry={past.retry}/>}
    {!visible.length && (project || desk.value) && (!home.reminderHistory || past.value) && <Empty>{tr('尚无匹配项')}</Empty>}
    <section>
      {visible.map(r=><Row key={r.id} className="schedule-row" data-ended={r.ended}
        icon={r.repeat ? Repeat2 : AlarmClock} titleText={r.title}
        detail={<>{status(r)} · {r.repeat ? tr('例行') : tr('提醒')} {r.at && <Time at={r.at} full/>}</>}
        disabled={busy || (!!selection && !!r.ended)}
        aria-pressed={selection && !r.ended ? selection.has(key(r)) : undefined}
        tail={selection && (r.ended ? <span/> : selection.has(key(r))
          ? <SquareCheck size={18} aria-hidden/> : <Square size={18} aria-hidden/>)}
        onClick={()=>selection ? toggle(r) : open(scheduleDetail(member,r))}/>)}
    </section>
    {!project && !selection && <Row titleText={tr('跨项目协作')} onClick={()=>open({kind:'access',member})}/>}
  </div>;
}
