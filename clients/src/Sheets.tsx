import { Resources } from './Resources.tsx';
import { isMobile } from './platform.ts';
import { alertTarget, isTimerAlert, routineIssue, sessionNotices } from './timeline.ts';
import { ContextDetails } from './NativeContext.tsx';
import { QueueDetails } from './Queued.tsx';
import { tr, translated } from './locale.ts';
import { code, knownReason } from './errors.ts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { backdrop, closeSheet, sheetPortal, showSheet, useSheetHandle } from './sheet.ts';
import { onPhoneBackground } from './usePhoneSwipe.ts';
import {
  ArrowLeft,
  Bell,
  Check,
  Clock,
  FileCheck,
  History,
  MessageSquare,
  RefreshCw,
  Search as Find,
  X,
} from 'lucide-react';
import type { Attention, Issue, Results } from './api.ts';
import { inboxScope, issueText, memberName, type Sheet, useAction, useRead, useUI } from './context.ts';
import {
  Avatar,
  CopyButton,
  Empty,
  Field,
  Footer,
  Icon,
  Loading,
  ProjectIcon,
  Row,
  Time,
} from './shared.tsx';
import { ContactMenu, Handoff, HistoryList, QuickMenu, RenameQuick } from './QuickChats.tsx';
import { ProtectedServices, ProtectionLink } from './ProtectedServices.tsx';
import { DirectoryPanel } from './DirectoryPanel.tsx';
import { DreamPolicy, Memory } from './Memory.tsx';
import { HarnessPanel } from './Harness.tsx';
import { ConnectionsPanel } from './Connections.tsx';
import { LibraryPanel } from './Library.tsx';
import { NativeSessions } from './NativeSessions.tsx';
import { nativeNotice, nativeTarget } from './native-state.ts';
import { VoiceSettings } from './VoiceSettings.tsx';
import { ProfileEditor, ProjectEditor, StartChat } from './Profiles.tsx';
import { RemoveProject, Repositories } from './Repositories.tsx';
import { VisualWorkshop } from './VisualWorkshop.tsx';
import { PetStudio } from './PetStudio.tsx';
import { Matters } from './Matters.tsx';
import { WorkerList } from './PhoneBotRail.tsx';
import { ScheduleList, ReminderDetail } from './ScheduleList.tsx';
import { RoutineEditor, Routines } from './Routines.tsx';
import { IssueRow, Question } from './Questions.tsx';
import { Delegate, ReportView, TaskView } from './Work.tsx';
import { Access, Devices, Models, Reminders, Settings } from './Preferences.tsx';
import { invalidTags } from './boardRules.ts';
import { RuleEditor } from './BoardRules.tsx';
import { AttributeEditor } from './BoardFields.tsx';
import { Subscription } from './Board.tsx';
import { LocalPreviews } from './LocalPreviews.tsx';
import { AttachmentView, Cache, CacheManager } from './Attachments.tsx';
import { MonitorAdd, MonitorCenter, MonitorDetail } from './Monitors.tsx';
import { useMonitors } from './monitorState.tsx';
import { UpdatesPanel } from './Updates.tsx';

const titles: Record<Sheet['kind'], string> = translated({
  settings: '设置',
  voice:'语音输入',
  updates: '关于与更新',
  devices: '服务器与设备',
  monitors: '服务与状态',
  connections: 'MCP 服务',
  library: 'Skill 库',
  monitorAdd: '添加监控',
  monitorDetail: '监控详情',
  inbox: '收件箱',
  search: '全局搜索',
  engine: '引擎与模型',
  nativeContext: '当前原生会话',
  directories: '服务器目录权限',
  protectedServices: '受保护服务',
  compaction: '上下文压缩策略',
  dreamPolicy: '批量管理记忆整理',
  workerNotes: '任务记忆',
  residentNotes: '成员记忆',
  harness: '工作能力与 Skills',
  native: '外部会话',
  create: '新建独立对话',
  newProject: '新建项目',
  repositories: '接入已有项目',
  connectProject: '确认接入项目',
  remind: '定时提醒',
  matterList: '跟进事项',
  workerList: 'Worker',
  scheduleList: '定时任务',
  reminderDetail: '一次性提醒',
  routines: '定时任务',
  routineEdit: '新建周期任务',
  history: '独立对话与归档',
  quick: '管理独立对话',
  contact: '更多会话操作',
  quickRename: '重命名',
  handoff: '交给 Bot 跟进',
  subscribe: '订阅与唤醒',
  postAttributes: '消息属性与标签',
  access: '跨项目协作',
  newBot: '新建 Bot',
  newWorker: '新建 Worker',
  profile: '成员设置',
  petStudio: '形象工坊',
  resources: '自定义资源',
  visualWorkshop: '形象与主题包',
  project: '项目设置',
  removeProject: '移除项目',
  issue: '待处理',
  task: '任务详情',
  report: '成果报告',
  delegate: '派工',
  queue: '待投递',
  revise: '修改消息',
  revisePost: '修改共享板消息',
  confirm: '确认操作',
  paste: '粘贴的文字',
  localCache: '本机缓存',
  cacheManager: '缓存管理',
  cache: '附件缓存',
  attachment: '附件详情',
});
function title(page: Sheet) {
  if (page.kind === 'inbox' && page.sessionId) return tr('会话提醒');
  if (page.kind === 'search' && page.sessionId) return tr('搜索本会话');
  if (page.kind === 'workerList' && page.delegated) return tr('委派协作');
  if (page.kind === 'routines' && page.routineId) return tr('周期任务');
  if (page.kind === 'voice' && page.service) return tr('豆包流式语音识别');
  if (page.kind === 'native' && page.relay) return tr('转达给原生会话');
  if (page.kind === 'routineEdit' && page.routine) return tr('编辑周期任务');
  if (page.kind === 'repositories' && page.binding)
    return page.binding.role === 'main' ? tr('选择主工作目录') : tr('添加附加目录');
  if (page.kind === 'repositories' && page.project) return tr('工作目录与 Git');
  if (page.kind === 'repositories' && page.folderKey) return tr('核对服务器目录');
  if (page.kind === 'confirm') return page.title;
  if (page.kind === 'issue') return page.issue.request.kind === 'approval' ? tr('审批请求') : tr('回复问题');
  if (page.kind === 'newBot') return page.project ? tr('新建项目 Bot') : tr('新建全局助手');
  if (page.kind === 'profile') return page.member.name + tr(' · 设置');
  if ((page.kind === 'revise' || page.kind === 'revisePost') && page.withdraw) return tr('撤回消息');
  return titles[page.kind];
}

function Search({ sessionId }: {sessionId?: string}) {
  const { api, members, go, home, jump, notifyError, showProject, close } = useUI();
  const [text, edit] = useState(''),
    [result, set] = useState<Results['search']>();
  const query = text.trim();
  const blocked = !!sessionId && !home.conversationSearch;
  const [before, setBefore] = useState<number>();
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  function highlight(value: string) {
    const at = value.toLowerCase().indexOf(query.toLowerCase());
    if (at < 0) return value;
    const end = at + query.length;
    return <>{value.slice(0, at)}<mark>{value.slice(at, end)}</mark>{value.slice(end)}</>;
  }
  const people = sessionId ? [] : members.filter(
    (m) =>
      (!m.quick || m.recent) && [m.name, m.title].some((t) => t?.toLowerCase().includes(query.toLowerCase())),
  );
  useEffect(() => {
    if (!before) set(undefined);
    if (!query || blocked) return;
    let ignore = false;
    setLoading(true);
    const timer = setTimeout(() => {
      void api.call('search', { text: query, sessionId, before }).then(
        (r) => {
          if (ignore) return;
          setLoading(false);
          const items = sessionId ? r.items.filter(item => item.sessionId === sessionId) : r.items;
          set(old => ({ ...r, items: before && old ? [...old.items, ...items] : items }));
        },
        (e) => {
          if (!ignore) {
            notifyError(e);
            setLoading(false);
            if (!before) set({ items: [], cursor: 0 });
          }
        },
      );
    }, before ? 0 : 220);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [query, api, sessionId, blocked, before, retry]);
  if (blocked) return <Empty>{tr('请更新 Server 以搜索本会话。')}</Empty>;
  return (
    <div className="form">
      <div className="search-bar">
        <Find size={17} />
        <input
          type="search"
          aria-label={tr("关键词")}
          autoFocus={!isMobile(api.platform.kind)}
          maxLength={200}
          placeholder={sessionId ? tr("搜索本会话的聊天记录") : tr("搜索成员、项目和消息")}
          value={text}
          onChange={(e) => {
            edit(e.target.value);
            if (e.target.value.trim() !== query) { setBefore(undefined); set(undefined); }
          }}
        />
      </div>
      {query ? (
        <div key={query} className="search-results scroll">
          {people.map((m) => (
            <Row
              key={m.id}
              lead={m.quick ? <MessageSquare size={18} /> : <Avatar member={m} />}
              titleText={highlight(m.name)}
              detail={
                m.quick
                  ? [tr('独立对话'), m.archived && tr('已归档'), m.hidden && tr('已隐藏')].filter(Boolean).join(' · ')
                  : m.title && highlight(m.title)
              }
              onClick={() => go(m.sessionId)}
            />
          ))}
          {!sessionId && home.projects
            .filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
            .map((p) => {
              const c = members.find((m) => m.id === p.coordinatorId);
              return (
                c && (
                  <Row
                    key={p.id}
                    lead={<ProjectIcon p={p} />}
                    titleText={highlight(p.name)}
                    detail={tr('项目 · ') + c.name}
                    onClick={() => {
                      close();
                      showProject(p);
                    }}
                  />
                )
              );
            })}
          {!result ? (
            <Loading />
          ) : (
            result.items
              .filter((r) => members.some((m) => m.sessionId === r.sessionId))
              .map((r) => (
                <Row
                  key={r.messageId}
                  titleText={highlight(r.text)}
                  detail={
                    <>
                      {memberName(home, r.sessionId)} · <Time at={r.at} />
                    </>
                  }
                  onClick={() => jump(r.sessionId, r.messageId)}
                />
              ))
          )}
          {sessionId && result?.nextBefore && <button className="link" disabled={loading}
            onClick={() => before === result.nextBefore ? setRetry(n => n + 1) : setBefore(result.nextBefore)}>{tr('查看更早的匹配消息')}</button>}
          {result && !result.items.length && !people.length && <Empty>{tr("没有匹配的对话消息")}</Empty>}
        </div>
      ) : (
        sessionId ? null : <Empty>{tr("输入名称或一句话，直接回到原对话。")}</Empty>
      )}
    </div>
  );
}
const labels: Record<Attention['kind'], string> = translated({
  message: '新消息',
  native: '原生会话有新进展',
  question: '待回答',
  approval: '待审批',
  review: '执行结果待核对',
  result: '报告已提交',
  exception: '工作需要跟进',
  quota: '请检查引擎额度',
  reminder: '提醒',
  monitor: '监控提醒',
  handoff: '独立对话已转交',
  device: '设备操作',
  goal: '已达复核限制',
});
function Mail({ item: i }: { item: Attention }) {
  const { go, jump, members, open, client, home } = useUI();
  const owner = i.taskOwnerId && members.find(member => member.id === i.taskOwnerId);
  const external = nativeTarget(i);
  const reason = i.reason && (i.kind === 'review' || i.kind === 'quota' || i.kind === 'exception')
    ? knownReason(i.reason) : i.reason;
  const m = members.find((m) => m.sessionId === i.sessionId);
  const monitor = useMonitors().items.find((t) => t.id === i.monitorId);
  const { busy, run } = useAction(false);
  const mark = async () => {
    if (i.readAt) return;
    await client.markInbox([i]);
  };
  return (
    <div className="row mail">
      <Row
        icon={i.kind === 'reminder' ? Clock : i.kind === 'result' ? FileCheck : Bell}
        titleText={external ? nativeNotice(i.reason)
          : i.kind === 'review' && i.reason === 'verification_required' ? tr('账号待验证')
          : i.monitorId ? (i.reason === 'recovered' ? tr('监控已恢复') : tr('监控异常'))
          : i.reason === 'routine_blocked' ? tr('本次周期任务未执行') : i.reason === 'routine_invalid' ? tr('周期任务已停止') : i.reminderTitle ?? i.reminder ?? labels[i.kind]}
        className={i.readAt ? '' : 'unread'}
        detail={
          <>
            {external ? home.projects.find((p) => p.id === external.projectId)?.name ?? tr('外部会话')
              : i.monitorId ? monitor?.name ?? tr('监控目标')
              : [inboxScope(home, i.sessionId, i.projectId), m?.name].filter(Boolean).join(' · ')} · <Time at={i.at} />
            {i.reason === 'routine_invalid' ? tr(' · 来源或项目授权已变更') : reason && !i.monitorId && !external ? ' · ' + reason : ''}
            {i.taskNumber != null && ' · T-' + i.taskNumber}
            {owner && owner !== m && ' · ' + tr('负责人') + ' ' + owner.name}
            {i.reminderTitle && i.reminderTitle !== i.reminder && i.reminder && ' · ' + i.reminder}
          </>
        }
        onClick={() => {
          void run(mark);
          if(i.kind==='device')open({kind:'devices'});
          else if (external) open({ kind: 'native', ...external });
          else if (i.monitorId) open({ kind: 'monitorDetail', id: i.monitorId });
          else if (i.kind === 'quota') open({ kind: 'engine' });
          else if (m && routineIssue(i)) open({ kind: 'routines', member: m });
          else if (m && i.taskId && m.role === 'bot') open({ kind: 'task', botId: m.id, taskId: i.taskId });
          else if (m && home.timelineReminders && isTimerAlert(i)) jump(i.sessionId, alertTarget(i));
          else if (m && i.messageId && !i.closed) jump(i.sessionId,i.messageId);
          else if (m) go(i.sessionId);
        }}
      />
      {i.readAt ? <small className="mail-read">{tr('已读')}</small> : (
        <Icon label={tr("标记已读")} icon={Check} size={15} disabled={busy} onClick={() => void run(mark)} />
      )}
    </div>
  );
}
function dayKey(at: Date) {
  return [at.getFullYear(), String(at.getMonth()+1).padStart(2,'0'), String(at.getDate()).padStart(2,'0')].join('-');
}
function Past({ read }: { read: Attention[] }) {
  const { api, home } = useUI();
  const today = dayKey(new Date());
  const [day, setDay] = useState(today);
  const start = new Date(day + 'T00:00:00');
  const from = start.getTime();
  const shift = (n: number) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + n);
  const until = shift(1).getTime();
  const { value, error, retry } = useRead(
    'history:' + day,
    async () => {
      const all: Issue[] = [];
      let after = 0;
      for (;;) {
        const p = await api.call('requests', { scope: 'history', after, ...(home.inboxActions && {from, until}) });
        all.push(...p.items.filter(q => q.phase !== 'open' && q.updatedAt >= from && q.updatedAt < until));
        if (!p.more || p.after <= after) break;
        after = p.after;
      }
      return all.reverse();
    },
    true,
  );
  const reminders = read.filter(i=>i.readAt! >= from && i.readAt! < until);
  return <>
    <div className="inbox-day">
      <button className="subtle" aria-label={tr('前一天')} onClick={()=>setDay(dayKey(shift(-1)))}>‹</button>
      <input type="date" aria-label={tr('处理日期')} value={day} max={today}
        onChange={e=>{ if (e.target.value && e.target.validity.valid) setDay(e.target.value); }}/>
      <button className="subtle" aria-label={tr('后一天')} disabled={day >= today} onClick={()=>setDay(dayKey(shift(1)))}>›</button>
      <button className="link" disabled={day === today} onClick={()=>setDay(today)}>{tr('今天')}</button>
    </div>
    {reminders.length > 0 && <section><h3>{tr('已处理提醒')}</h3>
      {reminders.map(i=><Mail key={i.id} item={i}/>)}</section>}
    {!value ? <Loading error={error} retry={retry} /> :
      value.length ? value.map(i => <IssueRow key={i.requestId} issue={i} />) :
      !reminders.length && <Empty>{tr("暂无处理记录")}</Empty>}
  </>;
}

function Inbox() {
  const { home, pending, data, client, online, open, say } = useUI();
  const { busy, run } = useAction(false);
  const [history, past] = useState(false);
  const proposals = data.account?.manage && !!home.protectedServices?.pending;
  const items = data.inbox.filter(i => !i.requestId);
  const others = items.filter(i => !i.readAt || i.needsAction);
  const handled = items.filter(i => i.readAt && !i.needsAction);
  const unread = others.filter(i => !i.readAt && !i.needsAction);
  const approvals = pending.filter(i => {
    const r = i.request;
    // Only ordinary project commands that already qualify for the server's
    // stricter project grant. The batch itself never saves a grant.
    return data.account?.manage && i.phase === 'open' && !i.paused && i.commandGrant &&
      r.kind === 'approval' && r.choices.includes('accept') && r.operation === 'command' &&
      !r.nested && !r.humanOnly && !r.restriction && !r.job && !r.directory && !r.protectionTarget &&
      !r.reviewScope && !r.files?.length && !r.grantRoot;
  });
  const all = async (active: () => boolean) => {
    const valid = () => active() && data.scopeVersion === client.snapshot().scopeVersion &&
      client.snapshot().status === 'ready';
    const count = await client.markInbox(unread, 'readMany');
    let approved = 0;
    // Both operations schedule reconciliation. Close on the last receipt,
    // without waiting for another full inbox download.
    for (const i of approvals) {
      if (!valid()) break;
      if (!client.snapshot().issues.some(q=>q.requestId === i.requestId && q.revision === i.revision &&
          q.available && !q.automatic && q.commandGrant === i.commandGrant)) continue;
      try {
        await client.answerRequest(i, i.sessionId, {decision:'accept'});
        approved++;
      } catch (e) {
        if (!['stale_request','request_expired'].includes(code(e))) throw e;
      }
    }
    say(tr('已读 {0} 条，已批准 {1} 项，未处理 {2} 项',count,approved,approvals.length-approved));
  };
  const apply = () => {
    if (!approvals.length) return void run(()=>all(()=>true));
    const title = tr('确认批准 {0} 项',approvals.length);
    open({kind:'confirm', title, action:tr('批准本次'), onConfirm:all,
      description:[tr('仅批准下列请求本次执行，并标记 {0} 条普通提醒为已读。其他请求仍需单独处理。',unread.length),
        ...approvals.map(i=>[inboxScope(home,i.executorSession,i.projectId), memberName(home,i.executorSession),
          i.request.kind === 'approval' ? i.request.command || issueText(i) : ''].join(' · '))].join('\n\n')});
  };
  const clear = () => open({kind:'confirm', title:tr('清除 {0} 条已读提醒',handled.length),
    action:tr('清除所有已处理'), description:tr('清除全部日期的已读提醒，保留审批记录和待处理事项。'),
    onConfirm:async()=>{
      const count = await client.markInbox(handled,'clearProcessed');
      say(tr('已清除 {0} 条提醒',count));
    }});
  return (
    <div className="form sheet-sections">
      <div className="segments" data-page-tabs>
        <button aria-pressed={!history} onClick={() => past(false)}>
          {tr("待办与提醒")}
        </button>
        <button aria-pressed={history} onClick={() => past(true)}>
          <History size={15} />
          {tr("处理记录")}
        </button>
      </div>
      <div className="form sheet-section scroll" key={history ? 'history' : 'pending'}>
        {home.inboxActions && (handled.length > 0 || (!history && (unread.length > 0 || approvals.length > 0))) && (
          <div className="inbox-tools">
            {!history && (unread.length > 0 || approvals.length > 0) && (
              <button className="link" disabled={!online || busy} onClick={apply}>
                {approvals.length ? tr('一键已读并批准') : tr('全部已读')}
              </button>
            )}
            {handled.length > 0 && (
              <button className="link" disabled={!online || busy} onClick={clear}>{tr('清除所有已处理')}</button>
            )}
          </div>
        )}
        {history ? (
          <Past read={handled} />
        ) : (
          <>
            {proposals && <ProtectionLink />}
            {home.members.map((m) => {
              const issues = pending.filter((i) => i.sessionId === m.sessionId);
              if (!issues.length) return null;
              return (
                <section key={m.sessionId}>
                  <h3>
                    <Avatar member={m} size={24} />
                    {m.name} · {issues.length}
                  </h3>
                  {issues.map((i) => (
                    <IssueRow key={i.requestId} issue={i} />
                  ))}
                </section>
              );
            })}
            {others.length > 0 && (
              <section>
                <h3>{tr("动态与提醒")}</h3>
                {others.map((i) => (
                  <Mail key={i.id} item={i} />
                ))}
              </section>
            )}
            {!proposals && !pending.length && !others.length && <Empty>{tr("没有待处理的消息")}</Empty>}
          </>
        )}
      </div>
    </div>
  );
}
function PostAttributes({ page }: { page: Extract<Sheet, {kind:'postAttributes'}> }) {
  const {back}=useUI();
  const [value,change]=useState(page.value);
  return <form className="form" onSubmit={e=>{
    e.preventDefault();
    if(invalidTags(value.tags))return;
    page.save(value);
    back();
  }}>
    <AttributeEditor value={value} change={change}/>
    <Footer disabled={invalidTags(value.tags)}><button type="button" className="link" onClick={()=>{page.save({});back();}}>{tr('清除属性')}</button></Footer>
  </form>
}
function Revise({ page }: { page: Extract<Sheet, { kind: 'revise' | 'revisePost' }> }) {
  const { api, current, back } = useUI(),
    { busy, run } = useAction();
  const board = page.kind === 'revisePost';
  const item = board ? page.post : page.message;
  const [text, edit] = useState(item.text);
  const [attributes,change]=useState(board ? page.post.attributes : undefined);
  const editable=!!useUI().data.board?.rules && board && page.post.kind!=='decision' && !page.withdraw;
  const decision = board && page.post.kind === 'decision';
  const withdraw = page.withdraw;
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          async () => {
            const kind = withdraw ? 'withdraw' : 'edit';
            const params = { kind, text: withdraw ? undefined : text.trim(), version: item.version };
            if (board) {
              await api.post('postBoard', {
                ...params,
                sessionId: current!.sessionId,
                projectId: page.post.projectId,
                messageId: page.post.messageId,
                confirmed: decision ? true : undefined,
                attributes: editable ? attributes : undefined,
              });
            } else {
              await api.post('postMessage', {
                ...params,
                sessionId: page.message.sessionId,
                messageId: page.message.id,
                references: withdraw
                  ? undefined
                  : page.message.references.map(({ messageId, version, excerpt }) => ({ messageId, version, excerpt })),
              });
            }
            back();
          },
          withdraw ? tr('消息已撤回') : tr('消息已更正'),
        );
      }}
    >
      {withdraw ? (
        <p className="citation">{text}</p>
      ) : (
        <Field label={tr("修改内容")}>
          <textarea
            rows={6}
            required
            maxLength={board ? 4000 : 128000}
            value={text}
            onChange={(e) => edit(e.target.value)}
          />
        </Field>
      )}
      {editable&&<details><summary>{tr('消息属性与标签')}</summary><AttributeEditor value={attributes??{}} change={change}/></details>}
      <small>
        {decision ? tr('这会更新全队决定。') : ''}{tr("将同步给引用此消息的任务。已经执行的操作无法自动撤销。")}
      </small>
      <Footer
        busy={busy}
        label={withdraw ? tr('确认撤回') : tr('提交更正')}
        disabled={!withdraw && (!text.trim() || invalidTags(attributes?.tags) || (text === item.text && (!editable||attributes===page.post.attributes)))}
      />
    </form>
  );
}
function Confirm({ page }: { page: Extract<Sheet, { kind: 'confirm' }> }) {
  const { back, online } = useUI(),
    { busy, run } = useAction();
  return (
    <div className="form">
      <p className="plain">{page.description}</p>
      <div className="actions">
        <button className="secondary" type="button" onClick={back} disabled={busy}>
          {tr("返回")}
        </button>
        <button
          className={'primary' + (page.danger ? ' destructive' : '')}
          type="button"
          disabled={busy || (!online && !page.allowOffline)}
          onClick={(event) => {
            const trigger = event.currentTarget;
            void run(async () => {
              await page.onConfirm(() => trigger.isConnected && !trigger.closest('[hidden]'));
              if (trigger.isConnected && !trigger.closest('[hidden]')) back();
            });
          }}
        >
          {page.action}
        </button>
      </div>
    </div>
  );
}
function View({ page }: { page: Sheet }) {
  const { client, home, current, data } = useUI();
  const boardRules = useUI().data.board?.rules;
  switch (page.kind) {
    case 'native':
      return <NativeSessions page={page} />;
    case 'contact': {
      const member = home.members.find(m => !m.quick && m.role === 'bot' && !m.archived && m.sessionId === page.sessionId);
      return member ? <ContactMenu member={member} /> : null;
    }
    case 'quick':
    case 'quickRename':
    case 'handoff': {
      const member = home.members.find((m) => m.quick && m.sessionId === page.sessionId);
      if (!member) return <Empty>{tr("独立对话已删除")}</Empty>;
      if (page.kind === 'quick') return <QuickMenu member={member} />;
      if (page.kind === 'quickRename') return <RenameQuick member={member} />;
      return <Handoff member={member} />;
    }
    case 'connections':
      return <ConnectionsPanel {...page} />;
    case 'library':
      return <LibraryPanel memberId={page.memberId} projectId={page.projectId} skillId={page.skillId} />;
    case 'monitors':
      return <MonitorCenter connections={page.connections} />;
    case 'monitorDetail':
      return <MonitorDetail id={page.id} />;
    case 'monitorAdd':
      return <MonitorAdd />;
    case 'updates':
      return <UpdatesPanel client={client} />;
    case 'search':
      return <Search key={JSON.stringify([page.sessionId, data.scopeVersion])} sessionId={page.sessionId} />;
    case 'localCache':
      return <LocalPreviews key={page.sid} sid={page.sid} />;
    case 'cacheManager':
      return <CacheManager />;
    case 'cache':
      return <Cache sid={page.sid} />;
    case 'attachment':
      return <AttachmentView file={page.file} />;
    case 'inbox': {
      if (!page.sessionId) return <Inbox />;
      const items = sessionNotices(data.inbox, page.sessionId);
      return items.length ? <>{items.map(i => <Mail item={i} key={i.id}/>)}</> :
        <Empty>{tr('没有待处理的消息')}</Empty>;
    }
    case 'settings':
      return <Settings />;
    case 'voice':
      return <VoiceSettings projectId={page.projectId} service={page.service}/>;
    case 'devices':
      return <Devices />;
    case 'access':
      return <Access member={page.member} />;
    case 'remind':
      return <Reminders member={page.member} />;
    case 'matterList':
      return <Matters member={page.member} sheet/>;
    case 'workerList':
      return <WorkerList member={page.member} delegated={page.delegated}/>;
    case 'scheduleList':
      return <ScheduleList member={page.member}/>;
    case 'reminderDetail':
      return <ReminderDetail member={page.member} id={page.id} history={page.history}/>;
    case 'routines':
      return <Routines member={page.member} routineId={page.routineId} />;
    case 'routineEdit':
      return <RoutineEditor member={page.member} routine={page.routine} />;
    case 'nativeContext':
      return <ContextDetails page={page}/>;
    case 'engine':
      return <Models key={page.usageOnly ? 'usage:' + page.provider : current?.sessionId + ':' + current?.provider}
        usageOnly={page.usageOnly} initialProvider={page.provider} />;
    case 'protectedServices':
      return <ProtectedServices controls={page.controls} />;
    case 'directories':
      return <DirectoryPanel memberId={page.memberId} initial={page.path} />;
    case 'compaction':
      return <HarnessPanel memberId={page.memberId} projectId={page.projectId} compaction/>;
    case 'dreamPolicy':
      return <DreamPolicy projectId={page.projectId} />;
    case 'residentNotes':
      return <Memory key={page.botId} worker={{ botId: page.botId }} />;
    case 'workerNotes':
      return <Memory worker={{ botId: page.botId, taskId: page.taskId }} />;
    case 'harness':
      return <HarnessPanel memberId={page.memberId} projectId={page.projectId}/>;
    case 'postAttributes':
      return <PostAttributes page={page}/>;
    case 'subscribe':
      return boardRules ? <RuleEditor page={page}/> : <Subscription />;
    case 'create':
      return <StartChat />;
    case 'history':
      return <HistoryList />;
    case 'newBot':
    case 'newWorker':
    case 'profile':
      return <ProfileEditor page={page} />;
    case 'resources': return <Resources/>;
    case 'visualWorkshop':
      return <VisualWorkshop sessionId={page.sessionId} />;
    case 'petStudio':
      return <PetStudio {...page} />;
    case 'removeProject':
      return <RemoveProject project={page.project} />;
    case 'project':
      return <ProjectEditor project={page.project} />;
    case 'newProject':
      return <ProjectEditor />;
    case 'repositories':
      return <Repositories project={page.project} folderKey={page.folderKey} binding={page.binding} />;
    case 'connectProject':
      return <ProjectEditor repository={page.repository} />;
    case 'issue':
      return <Question issue={page.issue} />;
    case 'task':
      return <TaskView {...page} />;
    case 'report':
      return <ReportView {...page} />;
    case 'delegate':
      return <Delegate {...page} />;
    case 'queue': return <QueueDetails sessionId={page.sessionId} />;
    case 'revise':
    case 'revisePost':
      return <Revise page={page} />;
    case 'confirm':
      return <Confirm page={page} />;
    case 'paste':
      return (
        <div className="plain">
          <CopyButton text={page.text} />
          {page.text}
        </div>
      );
  }
}
function sheetTier(stack: Sheet[]) {
  const long = ['report', 'native', 'search', 'settings', 'devices', 'history', 'cacheManager', 'localCache',
    'cache', 'profile', 'petStudio', 'project', 'newProject', 'repositories', 'directories', 'protectedServices',
    'connections', 'library', 'harness', 'compaction', 'dreamPolicy', 'workerNotes', 'residentNotes', 'workerList', 'matterList', 'scheduleList', 'routines', 'routineEdit'];
  if (stack.some(s => long.includes(s.kind))) return 'lg';
  return stack.every(s => ['contact', 'quickRename', 'confirm', 'removeProject'].includes(s.kind)) ? 'sm' : 'md';
}

export function Sheets({ stack, snack }: { stack: Sheet[]; snack: ReactNode }) {
  const { back, close, phone, client, online } = useUI();
  const dialog = useRef<HTMLDialogElement>(null);
  useSheetHandle(dialog, back, true, stack.at(-1));
  const mobileShell = isMobile(client.api.platform.kind);
  const page = stack.at(-1)!;
  useLayoutEffect(() => {
    if (!phone || (page.kind !== 'contact' && page.kind !== 'quick')) return;
    const sheet = dialog.current!;
    const clearSelection = () => {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      if (anchor && (sheet.contains(anchor) || anchor.parentElement?.closest('.mobile-contact')))
        selection?.removeAllRanges();
    };
    clearSelection();
    const preventSelection = (event: Event) => event.preventDefault();
    sheet.addEventListener('selectstart', preventSelection);
    const unsubscribe = onPhoneBackground(() => {
      unsubscribe();
      clearSelection();
      back();
    });
    return () => {
      unsubscribe();
      sheet.removeEventListener('selectstart', preventSelection);
    };
  }, [page, phone]);
  // Keep the same frame when opening details or a confirmation over these pages.
  const stableHeight = stack.some(({ kind }) =>
    kind === 'cacheManager' || kind === 'localCache' || kind === 'cache' || kind === 'inbox'
  );
  useEffect(() => {
    if (online && (page.kind === 'inbox' || page.kind === 'issue')) client.scheduleAttention();
  }, [client, online, page]);
  const anchor = !phone && page.kind === 'nativeContext' && page.anchor;
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!anchor || !el) return;
    const position = () => {
      const box = document.querySelector('.context-trigger')?.getBoundingClientRect() ?? anchor;
      const top = Math.min(innerHeight - 2, Math.max(210, box.top));
      el.style.right = Math.max(10, Math.min(innerWidth - 382, innerWidth - box.right)) + 'px';
      el.style.bottom = Math.max(10, innerHeight - top + 8) + 'px';
      el.style.maxHeight = 'calc(' + (top - 22) + 'px - var(--caption-height))';
    };
    position();
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('resize', position);
      el.style.right = el.style.bottom = el.style.maxHeight = '';
    };
  }, [anchor]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const previous = document.activeElement;
    showSheet(el);
    return () => {
      const transition = document.activeViewTransition;
      if (transition?.types.has('sheet')) transition.skipTransition();
      closeSheet(el);
      if (!mobileShell && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (phone || mobileShell || page.kind !== 'monitors') return;
    // Measure after showModal. The opening transform must not affect the size.
    // Sampling can change the number of lines in a card while the sheet is open.
    const el = dialog.current!;
    el.style.height = getComputedStyle(el).height;
    return () => { el.style.height = ''; };
  }, [phone, mobileShell, page.kind, stack.length]);
  useLayoutEffect(() => {
    if (mobileShell) return;
    const pane = dialog.current?.querySelector<HTMLElement>('.sheet-body:not([hidden])');
    const input = pane?.querySelector<HTMLElement>('input:not([type=checkbox],[type=color]),textarea');
    if (
      page.kind !== 'petStudio' && page.kind !== 'visualWorkshop' &&
      (page.kind === 'search' || !matchMedia('(pointer: coarse), (max-width:759px)').matches) &&
      input
    )
      input.focus({ preventScroll: true });
    // A restored form can have its first field inside closed <details>.
    if (!pane?.contains(document.activeElement)) pane?.focus({ preventScroll: true });
  }, [stack.length, page.kind]);
  return sheetPortal(
    <dialog
      ref={dialog}
      aria-labelledby="dialog-title"
      style={client.api.platform.windowPin && !phone
        ? { viewTransitionName: 'sheet-' + stack.length + '-' + page.kind } : undefined}
      data-stable-height={stableHeight || undefined}
      data-tier={sheetTier(stack)}
      className={'sheet app-sheet sheet-' + page.kind + (anchor ? ' anchored' : '')}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onClick={e => { if (backdrop(e)) back(); }}
    >
      <header>
        {stack.length > 1 && <Icon label={tr("返回上一页")} icon={ArrowLeft} onClick={back} />}
        <h2 className="clip" id="dialog-title">
          {title(page)}
        </h2>
        <span className="fill" />
        {(page.kind === 'inbox' || page.kind === 'issue') && (
          <Icon label={tr('刷新')} icon={RefreshCw} disabled={!online} onClick={() => {
            client.scheduleAttention();
            client.schedule(0);
          }} />
        )}
        {page.kind === 'protectedServices' && (
          <Icon label={tr('刷新')} icon={RefreshCw} onClick={() => page.controls.current?.refresh()} />
        )}
        <Icon label={tr("关闭窗口")} icon={X} onClick={close} />
      </header>
      {stack.map((s, n) => (
        <div className="sheet-body scroll" tabIndex={-1} key={n + s.kind} hidden={n !== stack.length - 1}>
          <View page={s} />
        </div>
      ))}
      {snack}
    </dialog>
  );
}
