import { MatterIcon } from './MatterIcon.ts';
import { readOnly, type MatterFilter } from './Matters.tsx';
import { isMobile } from './platform.ts';
import { Reveal, usePreview } from './Reveal.tsx';
import { tr, translated, locale } from './locale.ts';
import { defaultPet } from '../../server/src/work/companions.ts';
import { Component, createRef, Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { alertTarget, feedbackAnchors, finalAnswerShown, receipt, routineIssue, unreadTimers } from './timeline.ts';
import { Chips } from './Attachments.tsx';
import { MonitorProposals } from './Monitors.tsx';
import { relayFrom } from './native-state.ts';
import { reviewEvidence, runningLabel } from './recovery.ts';
import {
  ArrowDown,
  BellRing,
  AlarmClock,
  CircleAlert,
  ChevronDown,
  Check,
  ChevronRight,
  CornerUpLeft,
  MoreHorizontal,
  Forward,
  FileText,
  Pencil,
  RefreshCw,
  SquareTerminal,
  UsersRound,
  Undo2,
  X,
} from 'lucide-react';
import type { Attention, Message, MessageRef, Tool, Timeline } from './api.ts';
import { providerName } from './api.ts';
import { hasMatters, useAction, useUI, memberName, openTask, ref, taskStatusLabel } from './context.ts';
import { DialogMark, NavArrow, TextChevron, Avatar, CopyButton, Empty, Icon, Loading, Time, day } from './shared.tsx';
import { MessageActions, useMessageMenu } from './MessageActions.tsx';
import { Rich } from './Rich.tsx';
import { LinkedMedia, ReplyPictures } from './LinkedMedia.tsx';
import type { Outgoing } from './client.ts';
import { memberAudience } from './memoryAudience.ts';

const tools: Record<string, string> = translated({
  imageGeneration: '生成图片',
  contextCompaction: '压缩上下文',
  bot_propose: '提议创建常驻助手',
  bot_appearance: '查看形象素材',
  memory_write: '项目记忆',
  bot_proposals: '管理常驻助手提案',
  work_bot_profile: '查看项目成员配置',
  work_configure_bot: '修改项目成员配置',
  native_binding_propose: '提议绑定原生会话',
  profile_update:'更新工作约定',
  profile_read:'查看工作约定',
  work_capabilities:'查看可用引擎',
  quick_search: '检索独立对话',
  quick_read: '核对来源原文',
  quick_handoff: '转交给助手',
  work_current: '核对当前任务',
  work_evidence: '核对工作依据',
  work_progress: '更新进度',
  work_submit: '提交报告',
  work_silent: '静默处理',
  work_remind: '安排提醒',
  work_list: '查看工作列表',
  work_read: '查看任务与报告',
  directory_request: '申请目录权限',
  directory_files: '访问服务器目录',
  remote_files: '访问远程项目目录',
  remote_register: '管理远程工作目录',
  work_delegate: '委派任务',
  work_assign: '分配执行者',
  work_control: '调整任务',
  work_configure_worker: '配置 Worker',
  work_archive_worker: '归档 Worker',
  board_read: '查看共享板',
  board_subscribe: '更新订阅',
  board_ack: '确认已读',
  board_post: '发布共享板消息',
  botmeld_ask: '向你提问',
  botmeld_consult: '征询委派方',
});
function Tools({ items }: { items: Tool[] }) {
  const { home, current, session, online } = useUI();
  const images = home.generatedImages && current && !current.direct
    ? items.filter(t => t.type === 'tool.completed' && t.tool === 'imageGeneration' && t.status === 'completed')
    : [];
  const [expanded, set] = useState(false);
  const heading = useRef<HTMLButtonElement>(null);
  const latest = items.at(-1)!;
  const displayTool = Object.hasOwn(tools, latest.tool) ? latest.tool : latest.tool.replace(/^botmeld_/, '');
  const pending = items.some((t) => t.type === 'tool.started');
  const status = pending && runningLabel(session, latest.turnId, online);
  const files = items.flatMap((t) => t.files ?? []).length;
  const commands = items.filter((t) => t.command).length;
  return (
    <>
    <div className="activity" data-tool-turn={latest.turnId}>
      <button ref={heading} className="tool-bar" aria-expanded={expanded} onClick={() => set(!expanded)}>
        <SquareTerminal size={15} />
        <span className="clip">
          {status ? tr(status) : tr("{0} 项操作", items.length)}
          {commands ? tr(" · {0} 条命令", commands) : ''}
          {files ? tr(" · {0} 个文件", files) : ''}
          {!files && !commands
            ? ' · ' + (Object.hasOwn(tools, displayTool) ? tools[displayTool] : latest.tool)
            : ''}
        </span>
        <Time at={latest.at} />
        <ChevronRight size={14} />
      </button>
      <Reveal open={expanded}>{() => <>
        {items.map((t) => (
          <div className="tool" key={t.itemId}>
            <div className="row caption">
              <strong>{t.tool === 'imageGeneration' || t.tool === 'contextCompaction' ? tools[t.tool] : t.tool}</strong>
              {t.type === 'tool.started'
                ? status === '正在执行' ? tr('进行中') : tr('未收到完成回执')
                : (t.status ?? tr('已结束'))}
              {t.exitCode != null && <span>{tr("退出码")} {t.exitCode}</span>}
              <span className="fill" />
              <Time at={t.at} />
            </div>
            {t.command && (
              <div className="source">
                <CopyButton text={t.command} />
                <pre>{t.command}</pre>
              </div>
            )}
            {t.cwd && <small>{t.cwd}</small>}
            {t.files?.map((f, i) => (
              <p key={i}>
                {f.operation} · {f.path} {f.movedTo && '→ ' + f.movedTo}
              </p>
            ))}
            {t.agents?.map((a, i) => (
              <p key={i}>
                {tr("原生子代理")} {i + 1} · {a.status}
              </p>
            ))}
            {t.output && <pre className="scroll">{t.output}</pre>}
            {t.truncated && <small>{tr("仅展示部分输出")}</small>}
          </div>
        ))}
        <button className="tool-collapse" type="button" aria-label={tr('收起操作记录')} onClick={() => {
          heading.current?.focus({preventScroll:true});
          heading.current?.scrollIntoView({block:'nearest'});
          set(false);
        }}><ChevronDown size={18} aria-hidden/></button>
      </>}</Reveal>
    </div>
    {!!images.length && (
      <div className="generated-images">
        <LinkedMedia files={images.map((t, n) => ({
          path: 'image-' + t.itemId + '.png',
          generated: String(t.lastSeq),
          label: tr('生成图片') + (images.length > 1 ? ' ' + (n + 1) : ''),
        }))} />
      </div>
    )}
    </>
  );
}
function LongText({ text }: { text: string }) {
  const { full, ref, toggle } = usePreview();
  return (
    <div className="plain" ref={ref}>
      {full ? text : <>{text.slice(0, 320)}<span data-truncated>…</span></>}
      <button className="link" aria-expanded={full} onClick={toggle}>
        {full ? tr('收起') : tr('展开全文')}
      </button>
    </div>
  );
}
function Citation({ sessionId, reference: r }: { sessionId: string; reference: MessageRef & { valid?: boolean } }) {
  const { data, home, jump } = useUI();
  const src = data.timeline?.messages.find(m => m.id === r.messageId);
  const valid = r.valid !== false && (!src || (src.version === r.version && !src.withdrawn));
  return <button className="citation" disabled={!valid} onClick={() => jump(sessionId, r.messageId)}>
    {valid ? <>
      <strong>{src ? memberName(home, src.senderId) : tr('引用消息')}</strong>
      <span>{r.excerpt || src?.text || tr('查看原文')}</span>
    </> : tr('引用的消息已更正或撤回')}
  </button>;
}
function Bubble({ m }: { m: Message }) {
  const ui = useUI();
  const { current: who, client, data, tasks, open, jump } = ui;
  const source = ui.home.sourceLinks?.find(
    (l) => l.sessionId === m.sessionId && l.messageId === m.id && l.version === m.version,
  );
  const origin = source && ui.home.members.find((b) => b.sessionId === source.sourceSession && b.quick);
  const forwarded = m.withdrawn
    ? undefined
    : ui.home.sourceLinks?.find(
        (l) =>
          l.kind === 'handoff' &&
          l.sourceSession === m.sessionId &&
          l.sourceMessage === m.id &&
          l.sourceVersion === m.version,
      );
  const recipient = forwarded && ui.home.members.find((b) => b.sessionId === forwarded.sessionId);
  const mine = m.direction === 'in' && m.source === 'user';
  const task = m.taskId ? tasks.find((t) => t.taskId === m.taskId) : undefined;
  const worker = who?.role === 'worker';
  const supported = who && hasMatters(ui.home,who) && !m.withdrawn;
  const file = who && supported && !readOnly(who) && (!m.taskId || m.matterResult || m.matters?.length) && !m.requestId && !source &&
    (mine || (m.direction==='out' && m.status==='complete' && (!m.phase || m.phase==='final_answer') && !!m.references.length))
    ? ()=>ui.fileMatter(who,{...ref(m),linked:m.matters?.map(t=>t.id)}) : undefined;
  const latest = m.delivery === 'received' || m.delivery === 'sending';
  const canEdit = !data.historyPending && mine && !m.requestId && !m.taskId && !m.withdrawn;
  const quotable = !m.withdrawn && !who?.taskId && m.status !== 'streaming' && !!m.text;
  const canQuote = !data.historyPending && quotable;
  const projectId = who?.scope.kind === 'project' && who.role === 'bot' ? who.scope.id : undefined;
  const relay = !data.historyPending && projectId && ui.home.nativeSessions && ui.data.account?.manage && !m.hidden &&
    !m.withdrawn && !m.requestId && !who?.nativeAway && m.delivery !== 'refused' && m.delivery !== 'cancelled' &&
    (mine || (m.source === 'bot' && m.direction === 'out' && m.status === 'complete'));
  const tall = mine && (m.text.length > 1200 || m.text.split('\n').length > 18);
  const menu = useMessageMenu(m.id, m.version, m.withdrawn, canQuote ? quote : undefined);
  const forwardNative = relay && projectId && who
    ? () => open({ kind: 'native', projectId, relay: relayFrom(m, who.id) }) : undefined;
  function quote(excerpt?: string) {
    const draft = client.snapshot().drafts[m.sessionId];
    const quotes = draft?.quotes?.filter(q => q.messageId !== m.id) ?? [];
    if (quotes.length >= 12) {
      ui.say(tr('一条消息最多引用 12 条原消息。'));
      return false;
    }
    const limit = ui.home.quoteExcerptLimit;
    if (excerpt && limit && quotes.reduce((n,q) => n + (q.excerpt?.length ?? 0), excerpt.length) > limit) {
      ui.say(tr('所选引用合计最多 {0} 字，请缩短选段。', limit));
      return false;
    }
    quotes.push(excerpt ? { ...ref(m), excerpt } : ref(m));
    ui.reply();
    client.draft(m.sessionId, draft?.text ?? '', quotes, draft?.paste);
    return true;
  }
  return (
    <article
      className={
        'message ' +
        (mine ? 'mine' : 'theirs') +
        (m.withdrawn ? ' removed' : '') +
        (m.status === 'streaming' ? ' streaming' : '')
      }
      data-message={m.id}
    >
      {m.scheduled && !mine && !m.withdrawn && <small className="line-meta"><BellRing size={13} />{tr('定时跟进')}</small>}
      {!mine && worker && (
        <div className="line-meta">
          <Avatar member={who} size={21} />
          <strong>{who.name}</strong>
          <Time at={m.at} />
        </div>
      )}
      {task && (
        <button className="chip" onClick={() => openTask(ui, task)}>
          T-{task.number} · {task.title}
        </button>
      )}
      <div className="bubble" ref={menu.bubble} {...menu.events}>
        {mine && !m.withdrawn && !!m.questions?.length && m.questions.map((text,i) => (
          text.length > 85 || text.split('\n').length > 2
            ? <details className="citation question-quote" key={i}>
                <summary><strong>{tr('原问题')}</strong><span> · {text.slice(0,56)}{text.length>56?'…':''}</span></summary>
                <div className="plain">{text}</div>
              </details>
            : <div className="citation question-quote" key={i}><strong>{tr('原问题')}</strong>{text}</div>
        ))}
        {/* Output references carry provenance for corrections and delegation.
        Only the human's explicit reply should repeat text above a bubble. */}
        {!m.withdrawn && mine && m.references.map(r =>
          <Citation key={r.messageId} sessionId={m.sessionId} reference={r} />)}
        {m.withdrawn ? (
          tr('你撤回了一条消息')
        ) : tall ? (
          <LongText text={m.text} />
        ) : mine ? (
          <div className="plain">{m.text}</div>
        ) : ui.home.fileLinks && m.direction === 'out' && m.status === 'complete' && who && !who.direct && !who.quick ? (
          <ReplyPictures key={JSON.stringify([who.sessionId, m.id, m.version, data.scopeVersion, data.directoryRevision])}>
            <Rich text={m.text} links />
          </ReplyPictures>
        ) : <Rich text={m.text} />}
        {!m.withdrawn && <Chips files={m.attachments} messageId={mine ? m.id : undefined} />}
        {m.status === 'streaming' && <span className="pulse" aria-label={tr("正在输入")} />}
      </div>
      {source && !m.withdrawn && (
        <button
          className="chip provenance"
          disabled={!source.valid || !origin}
          onClick={() => jump(source.sourceSession, source.sourceMessage)}
        >
          <CornerUpLeft size={13} />
          {!origin
            ? tr('来源已删除')
            : !source.valid
              ? tr('来源已更正或撤回')
              : (source.kind === 'lookup' ? tr('查阅 · ') : tr('来源 · ')) + origin.name}
        </button>
      )}
      {forwarded && recipient && (
        <button className="chip provenance" onClick={() => jump(forwarded.sessionId, forwarded.messageId)}>
          {tr("已转交 ·")} {recipient.name}
          <NavArrow className="entry-mark" aria-hidden size={13} />
        </button>
      )}
      {supported && who && (ui.matterId ?
        <button className="chip provenance" onClick={()=>jump(m.sessionId,m.id)}>{tr('定位到原消息')}</button> :
        m.matters?.map(t=><button className="chip provenance matter-chip" key={t.id} onClick={()=>ui.filterMatter(who,t.id)}>
          <MatterIcon size={13}/><span className="clip">{t.title}</span>
        </button>))}
      <div className="message-meta">
        {(mine || !worker) && <Time at={m.at} />}
        {m.version > 1 && !m.withdrawn && <span data-hint={new Date(m.updatedAt).toLocaleString(locale())}>{tr("已编辑")}</span>}
        {!m.withdrawn && (
          <span
            className={latest ? 'accent' : ''}
            data-hint={m.deliveredAt ? tr('投递于 ') + new Date(m.deliveredAt).toLocaleString(locale()) : undefined}
          >
            {receipt(m, ui.session)}
          </span>
        )}
        {m.needsNotice && <span>{tr("已通知相关成员")}</span>}
        {quotable && data.historyPending !== 'cache' && (
          <button className="reply" disabled={!canQuote} onClick={() => quote()}>
            <CornerUpLeft size={13} />
            {tr("引用")}
          </button>
        )}
        {!ui.phone && !isMobile(ui.api.platform.kind) && forwardNative && (
          <button className="reply" aria-description={tr('转达给原生会话')} onClick={forwardNative}>
            <Forward size={13} />{tr('转达')}
          </button>
        )}
        {!m.withdrawn && (
          <Icon className="mobile-only message-more" label={tr('消息') + '…'} aria-haspopup="dialog"
            icon={MoreHorizontal} onClick={menu.open} />
        )}
        {!m.withdrawn && (
          <div className="inline-actions">
            {file && <Icon label={tr('关联到事项')} size={14} icon={MatterIcon} onClick={file}/>}
            <CopyButton text={m.text} label={tr("复制消息")} />
            {canEdit && (
              <>
                <Icon
                  label={tr("修改消息")}
                  size={13}
                  icon={Pencil}
                  onClick={() => open({ kind: 'revise', message: m })}
                />
                <Icon
                  label={tr("撤回消息")}
                  size={14}
                  icon={Undo2}
                  onClick={() => open({ kind: 'revise', message: m, withdraw: true })}
                />
              </>
            )}
          </div>
        )}
      </div>
      {menu.selection}
      {menu.source && <MessageActions source={menu.source} close={menu.close} select={menu.select} text={m.text} mine={mine}
        quote={canQuote ? quote : undefined} matter={file} relay={forwardNative} edit={canEdit ? m : undefined} />}
    </article>
  );
}
function LocalMessage({ m }: { m: Outgoing }) {
  const { client, online, phone, api } = useUI();
  const mobile = phone || isMobile(api.platform.kind);
  const menu = useMessageMenu(m.id, 0);
  return (
    <article className="message mine">
      <div className="bubble" ref={menu.bubble} {...(mobile ? menu.events : {})}>
        {m.references?.map(r => <Citation key={r.messageId} sessionId={m.sessionId} reference={r} />)}
        <div className="plain">{m.text.slice(0, 1000)}{m.text.length > 1000 && <span data-truncated>…</span>}</div>
        <Chips files={m.attachments} pending />
      </div>
      <div className="message-meta">
        <Time at={m.at} />
        <span>{m.error || (m.accepted ? tr('服务器已接收') : online ? tr('发送中') : tr('等待连接'))}</span>
        {m.error && <Icon label={tr("重试")} size={14} icon={RefreshCw} onClick={() => client.retry(m.id)} />}
        {!m.accepted && (m.error || !online) && (
          <Icon label={tr("移出待发送列表")} icon={X} size={14} onClick={() => client.discard(m.id)} />
        )}
        {mobile && <Icon className="mobile-only message-more" label={tr('消息') + '…'} aria-haspopup="dialog"
          icon={MoreHorizontal} onClick={menu.open} />}
      </div>
      {menu.selection}
      {menu.source && <MessageActions source={menu.source} close={menu.close} select={menu.select} text={m.text} mine />}
    </article>
  );
}
function Greeting() {
  const { current: m, open } = useUI();
  return (
    <div className="greeting">
      <Avatar member={m} size={68} />
      <h2>{m?.name}</h2>
      <p>
        {m?.title ||
          (m?.role === 'worker'
            ? tr('直接交代任务或补充要求。')
            : m?.quick
              ? tr('随时提问，开始这段对话。')
              : tr('直接说说你的想法，我会跟进后续工作。'))}
      </p>
      {!!m && !m.direct && !m.quick && (
        <button className="link" onClick={() => open({ kind: 'profile', member: m })}>
          {tr("编辑")}{m.role === 'worker' ? ' Worker' : tr('助手')} <TextChevron size={14} />
        </button>
      )}
    </div>
  );
}
type Moment = Timeline['milestones'][number];
function Milestone({ event: e }: { event: Moment }) {
  const ui = useUI();
  const t = ui.tasks.find((task) => task.taskId === e.taskId);
  if (!t) return null;
  const requested = e.kind === 'requested',
    completed = e.kind === 'completed';
  // Until assignment (and for direct delivery) the accepting Bot is the counterpart.
  const executor = requested ? t.executor : undefined;
  const person = ui.members.find(m => m.id === (executor?.id ?? t.ownerId));
  const counterpart = person?.name ?? executor?.name ?? (executor ? tr('未知 Worker') : tr('未知 Bot'));
  const label = requested
    ? t.executor
      ? tr('已委派')
      : tr('已发起')
    : completed
      ? tr('提交成果')
      : e.kind === 'accepted'
        ? tr('验收通过')
        : tr('收到任务');
  return (
    <div className="milestone">
      <button className="milestone-info" aria-haspopup="dialog" onClick={() => openTask(ui, t)}>
        <Avatar size={27} member={person} missingRole={executor ? 'worker' : 'bot'} />
        <span className="milestone-summary">
          <span className="clip">
            {label} · <b>{t.title}</b>
          </span>
          <small className="clip">
            T-{t.number} · {counterpart} · <Time at={e.at} />
          </small>
        </span>
        {requested && <span className={'job-status ' + t.status}>{taskStatusLabel(t)}</span>}
        <DialogMark className="entry-mark" aria-hidden size={14} />
      </button>
      {completed && t.report && !t.stale && t.report.version === e.version && ui.bot && (
        <button
          className="milestone-body"
          onClick={() => ui.open({ kind: 'report', taskId: t.taskId, botId: ui.bot!.id, version: e.version })}
        >
          <FileText size={16} />
          <span>{t.report.summary}</span>
          <span className="link">{tr("阅读报告")}</span>
        </button>
      )}
      {!requested && !completed && e.kind === 'assigned' && t.progress && !t.report && <p>{t.progress}</p>}
    </div>
  );
}
type Review = NonNullable<Timeline['reviews']>[string] & { turn: string; at: number };
function ReviewGroup({ rows }: { rows: Review[] }) {
  const [expanded, set] = useState(false);
  return (
    <div className="activity">
      <button className="tool-bar" aria-expanded={expanded} onClick={() => set(!expanded)}>
        <Check size={15} />
        <span className="clip">{tr('权限审批 · {0} 项', rows.length)}</span>
        <Time at={rows.at(-1)!.at} />
        <ChevronRight size={14} />
      </button>
      <Reveal open={expanded}>{() => rows.map(r => (
        <div className="tool" key={r.turn}>
          <div className="row caption">
            <strong>T-{r.number}</strong>
            {r.choice === 'accept' ? tr('已批准') : r.choice === 'decline' ? tr('已拒绝') : tr('查看审批')}
            <span className="fill" /><Time at={r.at} />
          </div>
        </div>
      ))}</Reveal>
    </div>
  );
}
type Fired = NonNullable<Timeline['reminders']>[number];
type Alert = { card: Fired; issue?: never } | { card?: never; issue: Attention };
const anchorOf = (a: Alert) => 'timer:' + (a.card?.timerId ?? a.issue?.id);

function Reminder({ alert, unread }: { alert: Alert; unread: boolean }) {
  const { client, current, open, focus, online, answer } = useUI();
  const { run, busy } = useAction();
  const { card, issue } = alert;
  const name = card?.title ?? card?.routineTitle;
  const title = issue ? (issue.reason === 'routine_invalid' ? tr('周期任务已停止') : tr('本次周期任务未执行'))
    : card.trial ? tr('试运行提醒') : card.routineId ? tr('周期提醒') : locale() === 'en' ? 'Scheduled reminder' : tr('定时提醒');
  const Icon = issue ? CircleAlert : card.routineId ? BellRing : AlarmClock;
  const quote = async () => {
    const state = client.snapshot();
    const sid = current?.sessionId;
    if (!card || !sid || state.selected !== sid || !state.timeline?.reminders?.some(r => r.timerId === card.timerId)) return;
    const draft = state.drafts[sid];
    const excerpt = '> ' + card.text.replaceAll('\n', '\n> ');
    const text = [draft?.text, excerpt].filter(Boolean).join('\n\n');
    if (text.length + (draft?.paste?.length ?? 0) + 2 > 128000) throw Error('invalid_text');
    client.draft(sid, text, draft?.quotes, draft?.paste);
    focus();
  };
  return (
    <article data-message={anchorOf(alert)} data-timer={card?.timerId} data-unread={unread}
      className={'timer-alert' + (issue ? ' caution' : '')}>
      <div className="timer-alert-head">
        <span className="timer-glyph"><Icon size={14} aria-hidden /></span>
        <strong>{title}{name && name !== card?.text && ' · ' + name}</strong>
        {unread && <span className="timer-dot" aria-label={tr('未读')} role="img" />}
        <Time at={card?.at ?? issue?.at} />
        {card && <CopyButton text={card.text} />}
      </div>
      <div className="timer-alert-body plain">{card ? card.text : issue.reason === 'routine_invalid'
        ? tr('来源消息或项目授权已变更，该周期任务已停止。')
        : tr('所需能力或联网权限当前不可用，本次周期任务已跳过。请检查授权或编辑定时计划。')}</div>
      <div className="timer-alert-foot">
        {card && <button className="link" disabled={busy || !!answer} onClick={() => void run(quote)}>
          <CornerUpLeft size={13} aria-hidden />{tr('引用交给 Bot')}
        </button>}
        {current && (issue || card.routineId) && <button className="link" disabled={busy} onClick={() => {
          if (issue && unread) void run(() => client.markInbox([issue]));
          open({kind:'routines',member:current});
        }}>{issue ? tr('检查定时任务') : tr('定时任务')}</button>}
        {issue && unread && <button className="link" disabled={busy || !online}
          onClick={() => void run(() => client.markInbox([issue]))}>{tr('知道了')}</button>}
      </div>
    </article>
  );
}

function UnreadTimers({ items }: { items: ReturnType<typeof unreadTimers> }) {
  const { client, jump, online } = useUI();
  const { busy, run } = useAction();
  const first = items[0];
  return (
    <div className="unread-timers" role="group" aria-label={tr('定时提醒')}>
      <button onClick={() => jump(first.sessionId, alertTarget(first))}>
        <BellRing size={14} aria-hidden />
        {items.length === 1 ? tr('1 条未读提醒') : tr('{0} 条未读提醒', items.length)}
      </button>
      <button disabled={busy || !online} onClick={() => void run(() => client.markInbox(items, 'readMany'))}>
        {tr('一键已读')}
      </button>
    </div>
  );
}

function EarlierTimers({ cards, unread, onToggle }: {
  cards: Fired[]; unread: Set<string>; onToggle: () => void;
}) {
  const { jumpTo } = useUI();
  const [mode, setMode] = useState<'closed' | 'manual' | 'jump'>('closed');
  // A deep link must see the final geometry in the parent layout effect,
  // before pagination or the first frame of an animated reveal.
  if (mode !== 'jump' && jumpTo && cards.some(card => anchorOf({card}) === jumpTo)) setMode('jump');
  const open = mode !== 'closed';
  const count = cards.filter(c => unread.has(c.timerId)).length;
  const id = 'earlier-' + cards[0].timerId;
  return (
    <>
      <button className="timer-fold" aria-expanded={open} aria-controls={id} onClick={() => {
        onToggle();
        setMode(open ? 'closed' : 'manual');
      }}>
        <AlarmClock size={14} aria-hidden />
        {tr(open ? '收起更早 {0} 条定时提醒' : '展开更早 {0} 条定时提醒', cards.length)}
        {!!count && <span className="accent">{tr('{0} 条未读', count)}</span>}
        <ChevronDown size={14} aria-hidden />
      </button>
      <Reveal key={mode === 'jump' ? 'instant' : 'fold'} open={open} id={id} className="timer-history">
        {() => cards.map((card,i) => <Fragment key={card.timerId}>
          {i > 0 && day(card.at) !== day(cards[i-1].at) && <div className="day">{day(card.at)}</div>}
          <Reminder alert={{card}} unread={unread.has(card.timerId)} />
        </Fragment>)}
      </Reveal>
    </>
  );
}

type Block = { seq: number; at: number; alert?: Alert; earlier?: Fired[]; message?: Message; items?: Tool[]; moment?: Moment; reviews?: Review[] };
function foldTimers(blocks: Block[]) {
  const result: Block[] = [];
  for (let i = 0; i < blocks.length;) {
    if (!blocks[i].alert?.card) {
      result.push(blocks[i++]);
      continue;
    }
    let end = i + 1;
    while (blocks[end]?.alert?.card) end++;
    if (end - i >= 4) {
      const earlier = blocks.slice(i, end - 2).map(b => b.alert!.card!);
      result.push({seq: earlier[0].seq, at: earlier[0].at, earlier});
      i = end - 2;
    }
    while (i < end) result.push(blocks[i++]);
  }
  return result;
}

export type Bookmark = { messageId?: string; offset: number; top: number };
// Snapshot the live viewport at commit time for paging, replay and refreshed rows.
// The reader can scroll while the request is in flight. Exclude the unread
// pill's inset (handled separately), but include the first day's margin.
function contentTop(area: HTMLElement) {
  return area.getBoundingClientRect().top + parseFloat(getComputedStyle(area).paddingTop);
}

class MessageColumn extends Component<{
  children: React.ReactNode;
  atEnd: React.RefObject<boolean>;
  items: Block[];
  history?: string;
}> {
  private column = createRef<HTMLDivElement>();
  getSnapshotBeforeUpdate(prev: Readonly<this['props']>) {
    const column = this.column.current;
    if (!column || this.props.atEnd.current ||
        (prev.items === this.props.items && prev.history === this.props.history)) return null;
    const visible: {row: HTMLElement; offset: number}[] = [];
    const top = contentTop(column.parentElement!);
    for (const row of column.querySelectorAll<HTMLElement>('[data-message], [data-tool-turn], .milestone')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) visible.push({row, offset: rect.top - top});
      if (visible.length === 3) break;
    }
    return visible;
  }
  componentDidUpdate(_prev: unknown, _state: unknown, rows: {row: HTMLElement; offset: number}[] | null) {
    const column = this.column.current;
    const anchor = rows?.find(item => column?.contains(item.row));
    if (!column || !anchor) return;
    const area = column.parentElement!;
    const offset = anchor.row.getBoundingClientRect().top - contentTop(area);
    if (Math.abs(offset - anchor.offset) >= .5) area.scrollTop += offset - anchor.offset;
  }
  render() {
    return <div ref={this.column} className="column">{this.props.children}</div>;
  }
}

export function Messages({banner, filter, bookmarks}: {
  bookmarks: Map<string, Bookmark>;
  banner?: React.ReactNode;
  filter?: MatterFilter;
}) {
  const ui = useUI();
  const { data, session, current, client, jumpTo, clearJump, onHome } = ui;
  const timeline = filter ? filter.timeline : data.timeline,
    selected = filter ? data.selected + ':' + filter.id : data.selected;
  const area = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const pinnedTop = useRef(0);
  // Only a genuinely bottom-aligned phone viewport follows new content.
  const followGap = ui.phone ? 2 : 80;
  function pin(el: HTMLElement, explicit = false) {
    // WebKit may deliver the scroll event after a reconnect commit or resize.
    // Honour an upward move already visible in the live scroll position.
    if (!explicit && el.scrollTop < pinnedTop.current - 1 && el.scrollHeight - el.clientHeight - el.scrollTop >= followGap) {
      scroll(true);
      return;
    }
    el.scrollTop = el.scrollHeight;
    pinnedTop.current = el.scrollTop;
  }
  const [down, arrow] = useState(false);
  const rest = useRef<Bookmark | undefined>(undefined);
  useLayoutEffect(() => {
    const el = area.current;
    if (onHome || !el || !selected) return;
    // The phone keeps this view mounted behind Home. Layout changes there
    // can clamp scrollTop without any user input. Resume from the last
    // visible bookmark, or start pinned with no stale scroll threshold.
    rest.current = bookmarks.get(selected);
    atEnd.current = !rest.current;
    pinnedTop.current = 0;
    return () => {
      el.closest('.chat')?.classList.remove('reading');
      if (rest.current || !el.clientHeight || !el.querySelector('[data-message]')) return;
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (gap < followGap || (atEnd.current && el.scrollTop >= pinnedTop.current - 1)) bookmarks.delete(selected);
      else {
        const top = el.getBoundingClientRect().top;
        const first = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(
          (x) => x.getBoundingClientRect().bottom > top,
        );
        bookmarks.set(selected, {
          messageId: first?.dataset.message,
          offset: first ? first.getBoundingClientRect().top - top : 0,
          top: el.scrollTop,
        });
      }
    };
  }, [selected, bookmarks, onHome, followGap]);
  const unread = useMemo(() => selected ? unreadTimers(data.inbox, selected) : [], [data.inbox, selected]);
  const unreadIds = useMemo(() => new Set(unread.map(i => i.reminderId)), [unread]);
  const pending = data.outbox.filter(
    (i) => i.sessionId === data.selected && (!filter || filter.id===i.matterId) && !timeline?.messages.some((m) => m.id === i.id),
  );
  const canPage = data.status === 'ready' && !data.historyPending;
  // Tool rows can be numerous. Count chat messages, not timeline events.
  const warmFrom = timeline?.messages.at(-10)?.seq ?? 0;
  const showUnread = !!(canPage && ui.home.timelineReminders && unread.length);
  const inset = useRef<number>(undefined);
  const reading = useRef<{row: Element; y: number; scroll: number} | undefined>(undefined);
  function adjustInset(el: HTMLElement, shift = 0) {
    const top = el.offsetTop + parseFloat(getComputedStyle(el).paddingTop) +
      (ui.phone ? el.parentElement!.offsetTop : 0);
    if (inset.current !== undefined && !atEnd.current && el.scrollTop > 0) {
      const delta = shift + top - inset.current;
      if (Math.abs(delta) >= .5) el.scrollTop += delta;
    }
    inset.current = top;
  }
  useLayoutEffect(() => {
    if (onHome) inset.current = undefined;
    else if (area.current) adjustInset(area.current);
  }, [showUnread, onHome, ui.phone]);

  // Track a content coordinate relative to the live viewport. A scroll
  // between the resize and its notification therefore survives. Find the
  // first visible block without scanning the entire chat on each touch.
  function rememberRow(el: HTMLElement) {
    reading.current = undefined;
    if (!ui.phone || atEnd.current || rest.current) return;
    const rows = el.firstElementChild!.children;
    const top = contentTop(el);
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const row = rows[lo];
    if (row) reading.current = {row, y: row.getBoundingClientRect().top - top + el.scrollTop, scroll: el.scrollTop};
  }
  function clampedByResize(el: HTMLElement) {
    const anchor = reading.current;
    if (!anchor || anchor.scroll <= el.scrollTop || el.scrollHeight - el.clientHeight - el.scrollTop >= 2) return 0;
    // A shortening list can clamp scrollTop before ResizeObserver runs.
    return Math.max(0, anchor.scroll - (el.scrollHeight - el.clientHeight));
  }
  const feedback = useMemo(() => feedbackAnchors(timeline?.messages ?? []), [timeline?.messages]);
  const items = useMemo(() => {
    if (!timeline) return [];
    const all: Block[] = [
      ...timeline.messages.map((m) => ({ message: m, seq: m.seq, at: m.at })),
      ...(timeline.reminders ?? []).map(card => ({ alert:{card}, seq:card.seq, at:card.at })),
      ...data.inbox.filter(i => i.sessionId === selected && routineIssue(i))
        .map(issue => ({alert:{issue}, seq:issue.revision, at:issue.at})),
      ...timeline.tools.map((t) => ({ seq: t.seq, at: t.at, items: [t] })),
      ...timeline.milestones.map((m) => ({ seq: m.seq, at: m.at, moment: m })),
    ];
    const blocks: Block[] = [];
    const seen = new Set<string>();
    for (const a of all.sort((a, b) => a.seq - b.seq)) {
      const prev = blocks.at(-1);
      const turn = a.items?.[0]?.turnId ?? a.message?.turnId;
      const review = turn && timeline.reviews?.[turn];
      if (turn && review) {
        if (seen.has(turn)) continue;
        seen.add(turn);
        const row = { ...review, at: a.at, turn };
        if (prev?.reviews && day(a.at) === day(prev.at)) prev.reviews.push(row);
        else blocks.push({seq:a.seq, at:a.at, reviews:[row]});
        continue;
      }
      if (a.items && prev?.items && a.items[0].turnId === prev.items[0].turnId) prev.items.push(a.items[0]);
      else blocks.push(a);
    }
    return foldTimers(blocks);
  }, [timeline, data.inbox, selected]);
  function scroll(restoring = false) {
    const el = area.current;
    if (!el) return;
    if (!restoring && clampedByResize(el)) return;
    // A scroll event from pinning can arrive after the content has grown.
    // A larger bottom gap alone does not mean the reader scrolled up.
    if (!restoring && atEnd.current && el.scrollTop >= pinnedTop.current &&
        el.scrollHeight - el.scrollTop - el.clientHeight >= followGap) pin(el);
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < followGap;
    if (atEnd.current) pinnedTop.current = el.scrollTop;
    el.closest('.chat')?.classList.toggle('reading', !atEnd.current);
    rememberRow(el);
    arrow(!atEnd.current);
  }
  function older() {
    if (!canPage || data.moreBusy || !area.current) return;
    if (filter) return filter.older();
    void client.older().catch((e) => {
      clearJump();
      client.warn(e);
    });
  }
  useLayoutEffect(() => {
    const el = area.current;
    if (onHome || !el || !timeline) return;
    if (jumpTo) rest.current = undefined;
    if (rest.current && el.clientHeight) {
      const pos = rest.current;
      const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(
        (x) => x.dataset.message === pos.messageId,
      );
      if (!anchor && pos.messageId && timeline.more) {
        if (!data.moreBusy) older();
        return;
      }
      rest.current = undefined;
      el.scrollTop = anchor
        ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - pos.offset
        : pos.top;
      scroll(true);
      return;
    }
    if (jumpTo) {
      const review = session?.review;
      const evidence = session && review?.turnId && jumpTo === 'review:' + review.id
        ? reviewEvidence(session.id, review, timeline) : undefined;
      const found = evidence?.tool && !evidence.input
        ? Array.from(el.querySelectorAll<HTMLElement>('[data-tool-turn]')).find(x => x.dataset.toolTurn === evidence.tool!.turnId)
        : Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(x =>
          x.dataset.message === (evidence ? evidence.input?.id : jumpTo));
      if (found) {
        const large = found.offsetHeight > el.clientHeight * .75;
        found.scrollIntoView({ block: large ? 'start' : 'center' });
        found.animate([{ background: 'var(--bm-accent-ring)' }, { background: 'transparent' }], {
          duration: 1800,
        });
        scroll(true);
        clearJump();
      } else if (canPage && !data.moreBusy) {
        if (timeline.more) older();
        else {
          ui.say(tr('原消息已不可见'));
          clearJump();
        }
      }
    } else if (atEnd.current) pin(el);
  }, [timeline, pending.length, jumpTo, data.moreBusy, canPage, onHome, bookmarks, selected]);
  useLayoutEffect(() => {
    // MessageColumn already compensated for inserted/removed history.
    if (!onHome && area.current) rememberRow(area.current);
  }, [items, data.historyPending, onHome]);
  useLayoutEffect(() => {
    const areaNode = area.current;
    if (onHome || !areaNode) return;
    const observer = new ResizeObserver(() => {
      const anchor = reading.current;
      const clamp = clampedByResize(areaNode);
      let shift = 0;
      if (anchor && areaNode.contains(anchor.row)) {
        const y = anchor.row.getBoundingClientRect().top - contentTop(areaNode) + areaNode.scrollTop;
        shift = y - anchor.y;
      }
      adjustInset(areaNode, clamp + shift);
      if (atEnd.current) pin(areaNode);
      else if (clamp) scroll(true);
      else rememberRow(areaNode);
    });
    const aligned = () => rememberRow(areaNode);
    areaNode.addEventListener('preview-aligned', aligned);
    observer.observe(areaNode);
    // Markdown, previews and status rows can resize inside a fixed viewport.
    observer.observe(areaNode.firstElementChild!, {box: 'border-box'});
    return () => {
      areaNode.removeEventListener('preview-aligned', aligned);
      observer.disconnect();
    };
  }, [onHome, ui.phone]);
  function takeControl() {
    if (rest.current || jumpTo) {
      rest.current = undefined;
      if (jumpTo) clearJump();
      scroll(true);
    }
  }
  const active = filter && !timeline?.messages.some(m=>m.turnId===session?.active?.turnId) ? undefined : session?.active;
  const compacting = active && timeline?.tools.some((tool) =>
    tool.turnId === active.turnId && tool.tool === 'contextCompaction' && tool.type === 'tool.started');
  const answered = active && timeline && finalAnswerShown(active, timeline);
  return (
    <div className="thread">
      <div
        ref={area}
        className="bubbles scroll"
        role="log"
        aria-label={tr("消息记录")}
        aria-live="off"
        onTouchMove={takeControl}
        onWheel={takeControl}
        onKeyDown={e=>{ if (['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(e.key)) takeControl(); }}
        onScroll={onHome ? undefined : () => { if (!rest.current) scroll(); }}
      >
        <MessageColumn atEnd={atEnd} items={items} history={data.historyPending}>
          {!timeline ? (
            filter ? <Loading {...filter.read}/> : data.status === 'offline' ? <Empty>{tr('离线，暂无此会话的本机记录')}</Empty> : <Loading />
          ) : (
            <>
              {!ui.phone && data.historyPending === 'cache' && data.status === 'ready' && <small role="status">{tr('正在同步会话…')}</small>}
              {timeline.more && (
                <button className="link earlier" disabled={!canPage || data.moreBusy || filter?.busy} onClick={older}>
                  {data.moreBusy ? tr('正在加载…') : tr('查看更早的消息')}
                </button>
              )}
              {!timeline.more && timeline.limited && timeline.messages.length > 0 && data.historyPending !== 'cache' && (
                <small className="history-start">{tr('已到最早消息 · 操作记录仅显示近期')}</small>
              )}
              {!items.length && !pending.length && !active && (filter ? <Empty>{tr('暂无关联消息')}</Empty> : <Greeting />)}
              {items.flatMap((b, i) => [
                <div key={b.earlier ? 'earlier:' + b.seq : b.alert ? anchorOf(b.alert) : b.message ? 'message:' + b.message.id : 'step:' + b.seq}
                  data-preload-images={b.seq >= warmFrom || undefined}>
                  {(!i || day(b.at) !== day(items[i - 1].at)) && <div className="day">{day(b.at)}</div>}
                  {b.earlier ? (
                    <EarlierTimers cards={b.earlier} unread={unreadIds} onToggle={() => {
                      atEnd.current = false;
                      // Measure after the reveal, not its first zero-height frame.
                      const log = area.current;
                      requestAnimationFrame(async () => {
                        if (!log || log !== area.current) return;
                        const folds = Array.from(log.querySelectorAll('.timer-history'));
                        await Promise.allSettled(folds.flatMap(el => el.getAnimations().map(a => a.finished)));
                        if (log === area.current) scroll(true);
                      });
                    }} />
                  ) : b.alert ? (
                    <Reminder alert={b.alert} unread={b.alert.card ? unreadIds.has(b.alert.card.timerId) : !b.alert.issue.readAt} />
                  ) : b.reviews ? (
                    <ReviewGroup rows={b.reviews} />
                  ) : b.message ? (
                    <Bubble m={b.message} />
                  ) : b.moment ? (
                    <Milestone event={b.moment} />
                  ) : (
                    <Tools items={b.items!} />
                  )}
                </div>,
                ...((!data.historyPending && b.message ? feedback.get(b.message.id) : undefined) ?? []).map((source) => (
                  <Fragment key={'feedback:' + source.id}>
                    <BotProposals message={source} />
                    <MemoryProposal message={source} />
                    <Agreement message={source} />
                    <ExtensionFeedback message={source} />
                    <MonitorProposals message={source} />
                  </Fragment>
                )),
              ])}
            </>
          )}
          {pending.map((m) => (
            <LocalMessage key={m.id} m={m} />
          ))}
          {!filter && !active && session?.threads?.compacting && (
            <div className="thinking" role="status">{tr('正在压缩上下文')}<span className="dots" /></div>
          )}
          {active && !answered && !session?.recovery && !session?.review && (compacting || !timeline?.messages.some((m) => m.status === 'streaming')) && (
            <div className="thinking" role="status">
              <Avatar member={current} size={25} mood={active.questions.length ? 'asking' : 'working'} />
              {active.phase === 'stopping'
                ? tr('正在停止')
                : active.questions.length
                  ? tr('等待处理')
                  : active.phase === 'starting'
                    ? session?.bound ? tr('正在恢复会话') : tr('正在启动')
                    : compacting ? tr('正在压缩上下文') : tr('正在处理')}
              <span className="dots" />
            </div>
          )}
          {session?.queue.length && !session.recovery && !session.review ? (
            <div className="thinking">
              <FileText size={14} />
              {session.queue.length} {tr("条待投递")}{session.waiting ? tr(' · 正在等候引擎资源') : ''}
            </div>
          ) : null}
        </MessageColumn>
      </div>
      {banner}
      {showUnread && <UnreadTimers items={unread} />}
      {down && (
        <Icon
          className="down"
          label={tr("回到最新消息")}
          icon={ArrowDown}
          onClick={() => {
            takeControl();
            atEnd.current = true;
            // An explicit jump always overrides the pre-scroll reading guard.
            pin(area.current!, true);
            scroll(true);
          }}
        />
      )}
    </div>
  );
}

function BotProposals({ message }: { message: Message }) {
  const { data, home, api, online, go, open } = useUI();
  const { busy, run } = useAction();
  const proposals = data.timeline?.botProposals?.filter(
    (p) => p.messageId === message.id && p.sourceVersion === message.version,
  );
  if (!proposals?.length) return null;
  const pending = proposals.filter((p) => p.status === 'pending' && !p.boundAt).length;
  const heading = proposals.every((p) => p.profile)
    ? tr('提议创建常驻助手')
    : proposals.every((p) => !p.profile)
      ? tr('提议绑定原生会话')
      : tr('成员与会话提议');
  return (
    <section className="bot-proposals" aria-label={heading}>
      <div className="proposal-heading">
        <UsersRound size={16} aria-hidden />
        <strong>{memberName(home, proposals[0].author)} · {heading}</strong>
        {!!pending && <span>{tr('{0} 项待确认', String(pending))}</span>}
      </div>
      {proposals.map(renderProposal)}
    </section>
  );

  function renderProposal(p: NonNullable<Timeline['botProposals']>[number]) {
    const { profile } = p;
    const scope = p.projectId ? home.projects.find((v) => v.id === p.projectId)?.name : tr('全局助手');
    const created = home.members.find((m) => m.id === p.memberId);
    const resolve = (action: 'approve' | 'dismiss') =>
      void run(async () => {
        if (profile && action === 'approve' && (profile.model || profile.provider !== 'codex'))
          await api.call('engine', { provider: profile.provider });
        await api.post('work', {
          kind: 'botProposal',
          sessionId: message.sessionId,
          proposalId: p.id,
          action,
        });
      });
    const projectId = p.projectId;
    const bind =
      projectId &&
      home.nativeSessions &&
      p.status !== 'dismissed' &&
      (p.boundAt ? (
        <small>
          {tr('已为「{0}」完成只读绑定', memberName(home, p.boundBot))} · <Time at={p.boundAt} full />
        </small>
      ) : !data.account?.manage ? (
        <small>{tr('请在管理设备上绑定原生会话。')}</small>
      ) : (
        <button
          className="link"
          disabled={busy || !online}
          onClick={() =>
            open({ kind: 'native', projectId, binding: { proposalId: p.id, memberId: p.memberId } })
          }
        >
          {tr('绑定原生会话')}
        </button>
      ));
    if (!profile)
      return (
        <div className="bot-proposal" key={p.id}>
          <details open={!p.boundAt && p.status === 'pending'}>
            <summary>
              <b>{scope}</b>
              <small>{p.boundAt ? tr('已绑定') : p.status === 'dismissed' ? tr('已放弃提案') : tr('绑定原生会话')}</small>
              <ChevronRight size={16} aria-hidden />
            </summary>
            <div className="plain">{p.hint}</div>
            {bind}
            {!p.boundAt && p.status === 'pending' && (
              <button className="link" disabled={busy || !online} onClick={() => resolve('dismiss')}>
                {tr('放弃提案')}
              </button>
            )}
          </details>
        </div>
      );
    return (
      <div className="bot-proposal" key={p.id}>
        <details onToggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
        }}>
          <summary>
            <span className="proposal-member">
              <Avatar pet={profile.pet ?? defaultPet} size={34} />
              <span><b>{profile.name}</b><small>{profile.title}</small></span>
            </span>
            <small>{p.status === 'pending' ? tr('查看提议') : p.status === 'created' ? tr('已创建 ')
              : p.supersededBy ? tr('已有新版提案') : p.withdrawnByAuthor ? tr('提议者已撤回') : tr('已放弃提案')}</small>
            <ChevronRight size={16} aria-hidden />
          </summary>
          <small>
            {scope} · {providerName(profile.provider)} · {profile.model ?? tr('默认模型')} ·{' '}
            <Time at={p.resolvedAt ?? p.at} full />
          </small>
          <strong>{tr('工作指令')}</strong>
          <div className="plain">{profile.instructions}</div>
          {profile.delegation && (
            <>
              <strong>{tr('派工偏好')}</strong>
              <div className="plain">{profile.delegation}</div>
            </>
          )}
          {p.status === 'pending' && (
            <div className="actions">
              <button className="secondary" disabled={busy || !online} onClick={() => resolve('dismiss')}>
                {tr('放弃提案')}
              </button>
              <button
                className="primary"
                disabled={busy || !online || !scope}
                onClick={() => resolve('approve')}
              >
                {tr('确认创建')}
              </button>
            </div>
          )}
          {created && (
            <div className="actions">
              {bind}
              <button className="link" onClick={() => go(created.sessionId)}>
                {tr('打开对话')}
              </button>
            </div>
          )}
        </details>
      </div>
    );
  }
}

function TextProposal({ title, scope, previous, text, outdated, confirm, resolve }: {
  title: string;
  scope: string;
  previous?: string;
  text: string;
  outdated: boolean;
  confirm: string;
  resolve: (accept: boolean) => Promise<unknown>;
}) {
  const { online, client } = useUI();
  const { busy, run } = useAction();
  const [handled, setHandled] = useState(false);
  const decide = (accept: boolean) => void run(async () => {
    try {
      await resolve(accept);
      setHandled(true);
    } finally {
      // A delayed event stream must not leave a handled proposal actionable.
      client.invalidateTimeline();
    }
  });
  if (handled) return null;
  return <section className="bot-proposals change-proposal" aria-label={title}>
    <div className="proposal-heading">
      <Pencil size={15} aria-hidden />
      <strong>{title}</strong>
      <span>{outdated ? tr('已失效') : tr('待确认更改')}</span>
    </div>
    <div className="bot-proposal">
      <small>{scope}</small>
      {outdated ? <p>{tr('原内容已变，请让助手根据最新内容重新提议。')}</p> : <>
        {previous && <div className="previous"><small>{tr('修改前')}</small><div>{previous}</div></div>}
        {previous && <small>{text ? tr('修改后') : tr('将删除这条约定')}</small>}
        {text && <div className="plain">{text}</div>}
      </>}
      <div className="actions">
        <button className="secondary" disabled={busy || !online} onClick={() => decide(false)}>{tr('放弃提案')}</button>
        {!outdated && <button className="primary" disabled={busy || !online} onClick={() => decide(true)}>{confirm}</button>}
      </div>
    </div>
  </section>;
}

function MemoryProposal({ message }: { message: Message }) {
  const { data } = useUI();
  return data.timeline?.memoryProposals
    ?.filter(v => v.messageId === message.id && v.sourceVersion === message.version && v.status !== 'dismissed')
    .map(p => <MemoryCard key={p.id} message={message} proposal={p} />);
}

function MemoryCard({ message, proposal: p }: {
  message: Message; proposal: NonNullable<Timeline['memoryProposals']>[number];
}) {
  const { home, api, client, showProject, showBot, online, open } = useUI();
  const { busy, run } = useAction();
  const author = home.members.find(m => m.id === (p.managerId ?? p.botId) && m.sessionId === message.sessionId);
  if (!author) return null;
  const bot = p.managerId ? home.members.find(m => m.id === p.botId && m.role === 'worker' &&
    (m.managerId ?? m.creatorId) === author.id && m.scope.kind === 'private' && m.scope.id === author.id) : author;
  const project = p.self ? undefined : home.projects.find(v => v.id === p.projectId);
  if (!bot || (!p.self && !project)) return null;
  const decide = (decision: 'approve' | 'dismiss' | 'undo') => api.post('saveMemory', {
    sessionId: message.sessionId, action: 'memoryProposal', proposalId: p.id, decision,
  });
  const destination = p.managerId ? bot.name + ' · ' : '';
  if (p.status === 'undone') return <div className="agreement">{destination}{tr('成员记忆')} · {tr('已撤销更改')}</div>;
  if (p.status === 'saved') return <div className="agreement">
    {project ? <>
      <Check size={14} aria-hidden />{tr('已写入项目记忆')} · {project.name}
      <button className="link" onClick={() => showProject(project, 'memory')}>{tr('查看项目记忆')}</button>
    </> : <>
      <span><Check size={14} aria-hidden /> {destination}{p.target ? tr('已修改成员记忆') : tr('已写入成员记忆')} · v{(p.target?.version ?? 0) + 1}</span>
      <button className="link" onClick={() => bot.role === 'worker'
        ? open({ kind: 'residentNotes', botId: bot.id }) : showBot(bot, 'memory')}>{tr('查看成员记忆')}</button>
      {p.current && <button className="link" disabled={!online || busy}
        onClick={() => void run(() => decide('undo').finally(() => client.invalidateTimeline()))}>{tr('撤销更改')}</button>}
    </>}
  </div>;
  const audience = project ? project.name + ' · ' + tr('项目成员可检索')
    : memberAudience(home, bot);
  return <TextProposal key={p.id}
    title={project ? (p.target ? tr('修改项目记忆') : tr('新增项目记忆'))
      : (p.target ? tr('修改成员记忆') : tr('新增成员记忆'))}
    scope={memberName(home, p.botId) + ' · ' + audience}
    previous={p.previous} text={p.title ? p.title + '\n' + p.text : p.text} outdated={p.outdated}
    confirm={p.target ? tr('确认修改') : project ? tr('确认写入') : tr('确认保存')}
    resolve={accept => decide(accept ? 'approve' : 'dismiss')} />;
}

function Agreement({ message }: { message: Message }) {
  const {data, home, api, online} = useUI();
  const {busy,run} = useAction();
  const c = data.timeline?.profileChanges?.find(v=>v.messageId===message.id && v.sourceVersion===message.version);
  if(!c || c.status==='dismissed') return null;
  const member=home.members.find(m=>m.sessionId===message.sessionId);
  const current=member?.profileVersion===c.version;
  const update=(action:'apply'|'undo'|'dismiss')=>api.post('work',{
    kind:'profileChange', sessionId:message.sessionId, messageId:message.id, sourceVersion:c.sourceVersion,version:c.version,action,
  });
  if (c.status === 'pending') return <TextProposal key={c.id}
    title={c.field === 'delegation' ? tr('派工偏好') : tr('工作指令')}
    scope={memberName(home, message.sessionId) + ' · ' + tr('仅适用于此助手')}
    previous={c.previous} text={c.replacement} outdated={!current}
    confirm={tr('应用更改')} resolve={accept => update(accept ? 'apply' : 'dismiss')} />;
  const label=c.field==='delegation'?tr('已更新派工偏好'):tr('已更新工作指令');
  return <div className="agreement">
    <details>
      <summary>{c.status==='undone'?tr('已撤销更改'):<><Check size={14} aria-hidden /> {label}</>} · {tr('查看')}</summary>
      <small>{c.field==='delegation'?tr('派工偏好'):tr('工作指令')} · v{c.version} · <Time at={c.resolvedAt??c.at} full /></small>
      {c.previous && <del>− {c.previous}</del>}
      {c.replacement && c.replacement !== message.text.trim() && <small>{tr('整理后的长期要求')}</small>}
      {c.replacement && <div>+ {c.replacement}</div>}
      {!current && c.status!=='undone' && <small>{tr('已被后续更改替代')}</small>}
    </details>
    {current && c.status==='applied' && <button className="link" disabled={busy||!online} onClick={()=>void run(() => update('undo'))}>{tr('撤销更改')}</button>}

  </div>;
}

function ExtensionFeedback({message}:{message:Message}){
  const {home,data,api,online,open}=useUI();
  const {busy,run}=useAction();
  const skill=home.library&&data.timeline?.skillChanges?.find(c=>c.messageId===message.id);
  const services=home.connections?data.timeline?.serviceChanges?.filter(c=>c.messageId===message.id):undefined;
  const owner=home.members.find(m=>m.sessionId===message.sessionId);
  const proposal=skill&&skill.proposal;
  const access=translated({private:'仅限所属 Bot',discoverable:'可发现，可委派',shared:'可直接读取'});
  const resolve=(action:'approve'|'dismiss')=>proposal&&void run(()=>api.post('library',{
    action,sessionId:message.sessionId,messageId:message.id,revision:proposal.revision,skillId:proposal.skillId,version:proposal.version
  }));
  const memberLabel=(id:string)=>home.members.find(m=>m.id===id)?.name??id;
  if(!skill&&!services?.length)return null;
  return <>
    {skill&&<div className="agreement">
      {proposal&&<div>
        <b>{tr('确认技能共享范围')} · {proposal.name}</b>
        <p>{proposal.scope==='global'?tr('全局技能'):proposal.scope==='project'?
           home.projects.find(p=>p.id===proposal.ownerId)?.name??proposal.ownerId:memberLabel(proposal.ownerId)}
           {' · '}{access[proposal.visibility]}{' · '}
           {proposal.shareWith.length?proposal.shareWith.map(memberLabel).join('、'):
            proposal.visibility==='private'?memberLabel(proposal.ownerId):tr('范围内所有成员')}</p>
        <button className="link" disabled={busy||!online} onClick={()=>resolve('approve')}>{tr('确认修改')}</button>
        <button className="link" disabled={busy||!online} onClick={()=>resolve('dismiss')}>{tr('放弃更改')}</button>
      </div>}
      {!proposal&&<span>{skill.current?tr('技能已更新'):tr('已有新版本')} · {skill.name} v{skill.version}</span>}
      <button className="link" onClick={()=>open({kind:'library',skillId:skill.skillId})}>{tr('查看')}</button>
      {skill.canPrivatize&&owner&&<button className="link" disabled={busy||!online} onClick={()=>void run(()=>api.post('library',{action:'update',skillId:skill.skillId,version:skill.version,scope:'bot',ownerId:owner.globalId??owner.id,visibility:'private',shareWith:[]}))}>{tr('改为私有')}</button>}
      {!proposal&&skill.current&&<button className="link" disabled={busy||!online} onClick={()=>void run(()=>api.post('library',{action:'undo',skillId:skill.skillId,version:skill.version}))}>{tr('撤销更改')}</button>}
    </div>}
    {services?.map(c=><div key={c.serviceId} className="agreement">
      <span>{c.name} · {c.issue?tr('连接测试失败'):c.draft?tr('待配置连接'):c.enabled?tr('服务已启用'):tr('服务已停用')}</span>
      <button className="link" onClick={()=>open({kind:'connections',serviceId:c.serviceId,tab:c.draft?'edit':'details'})}>{tr('管理连接')}</button>
    </div>)}
  </>;
}
