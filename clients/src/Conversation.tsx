import { sessionNotices } from './timeline.ts';
import { QueueButton } from './Queued.tsx';
import { AttributesLine } from './BoardFields.tsx';
import { fitComposer } from './fitComposer.ts';
import { ContextButton } from './NativeContext.tsx';
import { tr, locale } from './locale.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { remaining } from './quota.ts';
import { MatterIcon } from './MatterIcon.ts';
import { topicHeader } from './layout.tsx';
import { PhoneHeader } from './PhoneHeader.tsx';
import { backdrop, sheetPortal, useLocalSheet } from './sheet.ts';
import { AmbientPicker } from './Ambient.tsx';
import {
  ArrowUp,
  AtSign,
  Tags,
  BellPlus,
  Check,
  ChevronDown,
  Clock3,
  FileText,
  Link2,
  ListTodo,
  Ellipsis,
  MessagesSquare,
  Settings2,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Send,
  Square,
  UsersRound,
  Workflow,
  WifiOff,
  X,
} from 'lucide-react';
import type { Issue, Member, Project, Task } from './api.ts';
import { changeQuick, chatTitle } from './quick.ts';
import {
  caption,
  control,
  issueText,
  memberName,
  openTask,
  taskStatusLabel,
  teamBots,
  useAction,
  useUI,
} from './context.ts';
import { DialogMark, NavArrow, TextChevron, Avatar, Badge, EngineIcon, Icon, ProjectIcon, Time } from './shared.tsx';
import { MatterBar, useMatterThread, readOnly } from './Matters.tsx';
import { PhoneSurface } from './PhoneSurface.tsx';
import { Messages, type Bookmark } from './Messages.tsx';
import { SessionRecovery } from './SessionRecovery.tsx';
import { sharedInfo } from './recovery.ts';
import { providerName } from './api.ts';
import { Picker, Picks } from './Attachments.tsx';
import { canAttach } from './files.ts';
import { QuestionCards } from './Questions.tsx';
import { PhoneActions } from './PhoneActions.tsx';
import { useVoice } from './Voice.tsx';

function EngineButton() {
  const { current, open, data, session, online, phone } = useUI();
  const m = current!;
  const label = providerName(m.provider);
  const engine = m.provider ? data.engines?.[m.provider] : data.engine;
  const pct = remaining(engine, m.model ?? session?.model);
  const shared = m.provider ? undefined : sharedInfo(session);
  const model = m.model || session?.model;
  const name = label + (shared?.readOnly ? ' · ' + tr('只读') : '');
  const details = [label, model, m.effort, pct != null && online && Math.floor(pct) + '%']
    .filter(Boolean).join(' · ');
  const hint = [details, tr('切换模型与推理强度'), shared?.text].filter(Boolean).join('\n');
  const chooser = (
    <button
      className="engine"
      aria-label={m.provider ? tr('查看 {0} 模型与额度',label) : tr('查看 Codex 模型与额度')}
      aria-description={hint}
      onClick={() => open({ kind: 'engine' })}
    >
      {m.quick ? <span className="clip">{name}{model && <span className="model"> · {model}</span>}</span> : <>
        {(pct == null || !online) && <EngineIcon provider={m.provider} />}
        <span data-detail="provider"><span>{name}</span></span>
        {model && <span data-detail="model"><span> · {model}</span></span>}
      </>}
      {shared && <Link2 size={14} aria-hidden className={shared.limited || shared.readOnly ? 'caution' : 'accent'} />}
      {pct != null && online && (
        <>
          <svg className="quota-ring" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line2)" strokeWidth="2" />
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke={pct <= 10 ? 'var(--warn)' : 'var(--ok)'}
              strokeWidth="2"
              pathLength="100"
              transform="rotate(-90 8 8)"
              fill="none"
              strokeDasharray={pct + ' 100'}
            />
          </svg>
          <span className="quota-value">{Math.floor(pct)}%</span>
        </>
      )}
      {phone ? <ChevronDown size={13} /> : <TextChevron size={13} />}
    </button>
  );
  if (m.quick || m.direct) return chooser;
  return <div className="engine-group">{chooser}<ContextButton m={m}/></div>;
}

function ProjectRoute({ project }: { project: Project }) {
  const { home, data, go, showProject } = useUI();
  const dialog = useRef<HTMLDialogElement>(null);
  const [visible, show] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const start = useRef({ x: 0, y: 0 });
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const dismiss = useLocalSheet(dialog, visible);
  const picker = () => {
    cancel();
    held.current = true;
    show(true);
  };
  return (
    <>
      <button
        className="project-route"
        aria-description={tr('打开 ') + project.name + tr('，右键或长按切换项目成员')}
        onClick={(e) => {
          if (!held.current || !e.detail) showProject(project);
          held.current = false;
        }}
        onPointerDown={(e) => {
          held.current = false;
          cancel();
          if (e.button === 0) {
            // Blurring the composer expands the compact header under the
            // finger. Measure pointer movement, not the moving button's edge.
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: e.clientX, y: e.clientY };
            timer.current = setTimeout(picker, 450);
          }
        }}
        onPointerMove={(e) => {
          if (
            e.currentTarget.hasPointerCapture(e.pointerId) &&
            Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 12
          ) {
            cancel();
            held.current = true;
          }
        }}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onContextMenu={(e) => {
          e.preventDefault();
          picker();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            picker();
          }
        }}
      >
        <ProjectIcon p={project} size={13} />
        <span className="clip">{project.name}</span>
        <TextChevron size={13} />
      </button>
      {visible && sheetPortal(
        <dialog
          ref={dialog}
          onClose={() => show(false)}
          className="sheet quick-members" data-tier="md"
          aria-label={tr("切换项目成员")}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (backdrop(e)) dismiss();
          }}
        >
          <header>
            <strong className="clip">{project.name}</strong>
            <span className="fill" />
            <Icon label={tr("关闭成员列表")} icon={X} onClick={dismiss} />
          </header>
          <div className="sheet-body scroll">
            {teamBots(home, project).map((m) => (
              <button
                className="item"
                key={m.id}
                aria-current={m.sessionId === data.selected}
                onClick={() => {
                  dismiss();
                  go(m.sessionId);
                }}
              >
                <Avatar member={m} />
                <span className="item-copy">
                  <strong className="clip">{m.name}</strong>
                  <small>{m.id === project.coordinatorId ? tr('协调者') : caption(m)}</small>
                </span>
                <Badge count={home.counts.sessions[m.sessionId]} />
                {m.sessionId === data.selected && (
                  <Check size={16} className="accent" aria-label={tr("当前成员")} />
                )}
              </button>
            ))}
          </div>
        </dialog>
      )}
    </>
  );
}

const isCompanion = (m: Member) => m.role === 'bot' && !m.quick && !m.direct;

type PaneControls = { toggleLeft(): void; toggleRight(): void; panelOpen: boolean };
function Header({ toggleLeft, toggleRight, panelOpen }: PaneControls) {
  const ui = useUI();
  const { current, project, open, session, online, showBot, phone, api, ambient } = ui;
  const tracked = current?.taskStatus === 'needs_check' && ui.tasks.find(t => t.taskId === current.taskId);
  const m = current!;
  const worker = m.role === 'worker';
  const assistant = isCompanion(m);
  const {status: state, order, idle} = ui.memberActivity(m);
  const { busy, run } = useAction();
  const profile = () => open({ kind: 'profile', member: m });
  const controls = (
    <>
        {assistant && session?.active && session.loaded && !session.recovery && (
          <Icon
            icon={Square}
            size={13}
            label={tr("停止回复")}
            disabled={!online || busy || session.active.phase === 'stopping'}
            onClick={() =>
              void run(() =>
                api.post('command', { kind: 'stop', sessionId: m.sessionId, turnId: session.active!.turnId }),
              )
            }
          />
        )}
        {worker && !m.taskId && !m.archived && (
          <Icon
            label={session?.paused ? tr('恢复 Worker') : tr('暂停 Worker')}
            icon={session?.paused ? Play : Pause}
            disabled={!online || busy || !!session?.review}
            onClick={() =>
              void run(() =>
                api.post('command', { kind: session?.paused ? 'resume' : 'pause', sessionId: m.sessionId }),
              )
            }
          />
        )}
    </>
  );
  if (phone) return <PhoneHeader key={m.sessionId} {...{ m, controls }}
    route={project && assistant && <ProjectRoute project={project} />} />;
  const notices = sessionNotices(ui.data.inbox, m.sessionId).length;
  return (
    <header className={'chat-head conversation-head' + (assistant ? ' pet-head' : '')}>
      <div className="head-tools">
        <Icon label={tr("切换导航")} className="desktop-only open-nav" icon={PanelLeft} onClick={toggleLeft} />
      </div>
      <div className="identity">
        <h1 className="chat-name">
          {m.quick ? (
            <span className="who clip">{chatTitle(m)}</span>
          ) : (
            <button
              className="who"
              aria-description={caption(m) + ' · ' + state}
              aria-label={assistant ? tr('查看 ') + m.name + tr(' 的工作') : tr('管理 ') + m.name}
              onClick={() => (assistant ? showBot(m) : profile())}
              onContextMenu={(e) => {
                e.preventDefault();
                profile();
              }}
            >
              <Avatar
                member={m}
                activityOrder={order}
                size={worker ? 29 : assistant && ambient ? 50 : 43}
                mood={session?.paused || m.archived ? 'paused' : undefined}
              />
              {assistant && ambient ? (
                <span className="pet-name-line">
                  <span className="clip">{m.name}</span>
                  <TextChevron size={12} />
                </span>
              ) : <span className="clip">{m.name}</span>}
            </button>
          )}
        </h1>
        {m.quick && <EngineButton />}
        <div className="route-line">
          {project && assistant && <ProjectRoute key={project.id} project={project} />}
          {(worker || (!idle && !session?.recovery && !session?.review)) && !m.quick && (
            tracked ? <button className="state link" onClick={() => openTask(ui,tracked)}>{state}</button> :
            <small className="state" role="status">
              {order < 2 && <i className={order === 0 ? 'ask' : 'ok'} />}
              {worker ? 'Worker · ' : ''}
              {state}
            </small>
          )}
        </div>
      </div>
      <div className="head-tools">
        {notices > 0 && <button className="link" aria-haspopup="dialog"
          onClick={() => open({kind:'inbox', sessionId:m.sessionId})}>{tr('提醒 {0}', notices)}</button>}
        {controls}
        {assistant && ambient && <AmbientPicker key={m.sessionId} {...ambient} />}
        {m.quick ? (
          <Icon
            label={tr("管理独立对话")}
            icon={Ellipsis}
            onClick={() => open({ kind: 'quick', sessionId: m.sessionId })}
          />
        ) : (
          assistant && <Icon label={tr("成员设置")} icon={Settings2} onClick={profile} />
        )}
        <Icon label={tr("切换工作栏")} aria-expanded={panelOpen} aria-controls="work-panel"
          className="open-panel" icon={PanelRight} onClick={toggleRight} />
      </div>
    </header>
  );
}

function TaskBar({ t }: { t: Task }) {
  const ui = useUI();
  const { run, busy } = useAction();
  const action = t.actions.includes('pause') ? 'pause' : t.actions.includes('resume') ? 'resume' : undefined;
  const owner = ui.members.find((m) => m.id === t.ownerId);
  return (
    <div className="taskbar">
      <button className="task-title" aria-haspopup="dialog" onClick={() => openTask(ui, t)}>
        <Workflow size={16} />
        <strong>T-{t.number}</strong>
        <span className="clip">{t.title}</span>
        <DialogMark className="entry-mark" aria-hidden size={14} />
      </button>
      {owner && (
        <button
          className="return-to"
          aria-label={tr('回到 ') + owner.name + tr(' 的对话')}
          data-hint={tr('回到 ') + owner.name + tr(' 的对话')}
          onClick={() => ui.go(owner.sessionId)}
        >
          <Avatar member={owner} size={22} />
          <span className="clip">{owner.name}</span>
        </button>
      )}
      {t.status === 'needs_check' ?
        <button className="job-status needs_check" onClick={() => openTask(ui,t)}>
          {t.audit?.status === 'checking' ? tr('负责人核查中') : tr('查看异常')}
        </button> : <small className={'job-status ' + t.status}>{taskStatusLabel(t)}</small>}
      <Time at={t.updatedAt} />
      {action && t.status !== 'needs_check' && (
        <Icon
          label={t.backgroundJob?.canStop ? (action === 'pause' ? tr('暂停 Worker') : tr('恢复 Worker')) :
            action === 'pause' ? tr('暂停任务') : tr('继续任务')}
          icon={action === 'pause' ? Pause : Play}
          size={15}
          disabled={!ui.online || busy || (action === 'resume' && !!(ui.session?.review || ui.session?.paused))}
          onClick={() => void run(() => control(ui, t, action))}
        />
      )}
    </div>
  );
}
function RotationHint({ m }: { m: Member }) {
  const { session, api, online } = useUI();
  const { busy, run } = useAction();
  const hint = session?.threads?.reminder;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!hint) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [hint?.token, hint?.earliest]);
  if (!hint || !online || now < hint.earliest) return null;
  const act = (action: 'switch' | 'continue' | 'day' | 'week') =>
    void run(() => api.post('command', { kind:'rotationHint', sessionId:m.sessionId, token:hint.token, action }));
  const format = (n: number) => n.toLocaleString(locale());
  return <div className="rotation-hint" role="status">
    <strong>{tr('建议更换原生会话')} · {providerName(m.provider)}</strong>
    <small>{tr('上下文 {0} / {1} tokens', format(hint.used), format(hint.capacity))}
      {' · '}{tr('闲置 {0} 分钟', Math.floor((now-hint.idleSince)/60000))}
      {hint.frequent && ' · ' + tr('近 5 个请求内压缩 {0} 次', hint.recent)}</small>
    <small>{tr('交接及补读预算约 {0}K tokens。换新后保留聊天、任务和记忆。', hint.estimate/1000)}</small>
    <div>
      <button type="button" disabled={busy} className="link" onClick={()=>act('switch')}>{tr('换新原生会话')}</button>
      <button type="button" disabled={busy} className="link" onClick={()=>act('continue')}>{tr('继续使用')}</button>
      <button type="button" disabled={busy} className="link" onClick={()=>act('day')}>{tr('1 天不提醒')}</button>
      <button type="button" disabled={busy} className="link" onClick={()=>act('week')}>{tr('7 天不提醒')}</button>
    </div>
  </div>;
}
function SessionNotice({ m }: { m: Member }) {
  const { session, api, online, client, say } = useUI();
  const { busy, run } = useAction();
  if (session?.review || session?.recovery)
    return <SessionRecovery key={session.id + ':' + (session.recovery?.id ?? session.review?.id ?? '')} m={m} s={session} />;
  const archive = m.archived;
  if (!archive && !session?.paused) return session?.threads?.reminder ? <RotationHint key={m.sessionId} m={m} /> : null;
  return (
    <div className="notice">
      {archive
        ? m.quick
          ? tr('已归档。查看记录不会唤醒，再发言自动恢复。')
          : tr('这个 Worker 已归档。')
        : tr('已暂停新的执行。')}
      <button
        className="link"
        disabled={!online || busy}
        onClick={() =>
          void run(() =>
            archive && m.quick
              ? changeQuick(api, 'restore', [m])
              : api.post('command', { sessionId: m.sessionId, kind: archive ? 'wake' : 'resume' }).then(() => {
                  if (!archive) say(tr('已恢复会话。'));
                  void client.refreshRecovery(m.sessionId).catch(client.warn);
                }),
          )
        }
      >
        {archive ? (m.quick ? tr('恢复对话') : tr('唤醒 Worker')) : tr('恢复')}
      </button>
    </div>
  );
}
function Composer({ m, task, answer, topic }: { m: Member; topic?:string; task?: Task; answer?: Issue }) {
  const ui = useUI();
  const { client, data, api, open, project, session, online, reply, say, bot, show } = ui;
  const sid = m.sessionId;
  const { busy, run } = useAction();
  const { team: all, mentions } = ui.audience;
  const toTeam = (team: boolean) => ui.setAudience({ team, mentions });
  const setMentions = (value: string[] | ((m: string[]) => string[])) =>
    ui.setAudience({ team: all, mentions: typeof value === 'function' ? value(mentions) : value });
  const [choosing, setChoosing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const team = all && !answer && !!project && !ui.matterId;
  const key = answer
    ? 'answer:' + answer.requestId + ':' + answer.revision
    : team
      ? 'board:' + project.id
      : sid;
  const draft = data.drafts[key];
  const quotes = answer || team ? undefined : draft?.quotes;
  const quoteList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = quoteList.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [quotes]);
  const text = draft?.text ?? '';
  // Keep pasted text with the destination of the draft, even across reloads.
  const pasted = draft?.paste ?? '';
  const clip = (v: string) => client.draft(key, text, quotes, v);
  const typing = (v: string) => client.draft(key, v, quotes, pasted);
  const privateRef = data.drafts[sid]?.quotes;
  const previousRef = useRef(privateRef);
  useLayoutEffect(() => {
    if (privateRef && privateRef !== previousRef.current && all) toTeam(false);
    previousRef.current = privateRef;
  }, [privateRef]);
  const directDraft = !team && !answer;
  const supports = directDraft && canAttach(m, ui.home);
  // A new assignment can take over the composer. Keep picks removable and
  // don't silently submit their accompanying text as a task amendment.
  const files = directDraft ? data.staged[sid] : undefined;
  const progress = directDraft ? data.transfers[sid] : undefined;
  const finalText =
    [pasted, text].filter(Boolean).join('\n\n').trim() || (files?.length ? tr('请查看附件。') : '');
  function add(files: File[]) {
    if (!supports || busy || progress !== undefined) {
      say(m.provider && (m.quick || !ui.home.managedAttachments)
        ? tr('此引擎暂不支持上传附件，请切换到 Codex。')
        : tr('请在私聊或未接任务的常驻 Worker 中添加附件。'));
      return;
    }
    client.selectFiles(sid, files);
  }
  const canStop =
    !team &&
    !answer &&
    !finalText &&
    !session?.recovery &&
    ((session?.active && !m.taskId && (m.role === 'worker' || m.quick || m.direct)) ||
      task?.actions.includes('pause'));
  const invalidAnswer =
    answer && !ui.pending.some((i) => i.requestId === answer.requestId && i.revision === answer.revision);
  const invalidTask = !!m.taskId && !team && !answer && !task?.actions.includes('add');
  const { phone } = ui;
  const [release, setRelease] = useState<{
    draft: typeof draft;
    files: typeof files;
    audience: typeof ui.audience;
    key: string;
  }>();
  const voice = useVoice({
    input,
    draftKey: key,
    member: m,
    project,
    mobileSend: phone
      ? () => setRelease({ draft: client.snapshot().drafts[key], files, audience: ui.audience, key })
      : undefined,
    direct: !team && !answer && !m.taskId,
    disabled:
      busy ||
      progress !== undefined ||
      invalidTask ||
      !!invalidAnswer ||
      !!(m.archived && !m.quick && !answer && !team),
  });
  const allowed =
    !voice.active &&
    !busy &&
    progress === undefined &&
    (!files?.length || (online && supports)) &&
    (canStop
      ? online
      : !!finalText && !invalidAnswer && !invalidTask && ((!team && !answer && !m.taskId) || online));
  const limit = team ? 4000 : answer ? 8192 : 128000;
  const recipients = ui.members.filter(
    (b) => b.scope.kind === 'project' && b.scope.id === project?.id && !b.archived,
  );
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    if (CSS.supports('field-sizing', 'content')) return;
    let width = -1;
    const resize = () => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      el.style.height = 'auto';
      if (voice.text && width) el.style.height = el.scrollHeight + 'px';
    };
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(el);
    return () => observer.disconnect();
  }, [key, voice.text]);
  // The final transcript has now rendered into the real draft. Reuse the
  // button handler, once, with the same audience, files and latest limits.
  useLayoutEffect(() => {
    if (!release) return;
    setRelease(undefined);
    if (
      phone &&
      online &&
      allowed &&
      !canStop &&
      release.key === key &&
      draft === release.draft &&
      release.files === files &&
      ui.audience === release.audience &&
      document.hasFocus() &&
      !document.hidden &&
      !input.current?.closest('[inert]')
    )
      send();
    else say(tr('草稿已更新，请确认后发送'));
  }, [release]);
  function send() {
    if (!allowed) return;
    if (canStop) {
      void run(() =>
        task
          ? control(ui, task, 'pause')
          : api.post('command', { kind: 'stop', sessionId: sid, turnId: session!.active!.turnId }),
      );
      return;
    }
    if (finalText.length > limit) {
      say(tr('此处最多发送 ') + limit.toLocaleString(locale()) + tr(' 个字符'));
      return;
    }
    if (!team && !answer && !m.taskId) {
      if (files?.length) {
        void run(() => client.sendFiles(sid, finalText, quotes, ui.matterId));
        if (!phone) ui.focus();
        return;
      }
      client.enqueue(sid, finalText, quotes, undefined, ui.matterId);
      if (!phone) ui.focus();
      return;
    }
    void run(
      async () => {
        if (answer) {
          await client.replyRequest(answer, sid, finalText);
          if (client.snapshot().selected === sid) reply();
        } else if (team) {
          await api.post('postBoard', {
            kind: 'post',
            sessionId: sid,
            projectId: project.id,
            text: finalText,
            mentions,
            attributes: data.board?.rules ? draft?.attributes : undefined,
          });
          if (client.snapshot().selected === sid) {
            setMentions([]);
            setChoosing(false);
            show('board');
          }
        } else if (task) {
          await api.post('postMessage', {
            kind: 'message',
            sessionId: sid,
            text: finalText,
            taskId: task.taskId,
            taskVersion: task.version,
          });
        }
        if (client.snapshot().drafts[key] === draft) client.draft(key, '');
      },
      answer ? tr('回答已提交') : team ? tr('已发到共享板') : tr('补充要求已提交'),
    );
  }
  function handleKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.altKey &&
      (!matchMedia('(pointer: coarse)').matches || e.ctrlKey || e.metaKey)
    ) {
      e.preventDefault();
      if (!canStop) send();
    }
  }
  const hint = invalidAnswer
    ? tr('原问题已处理或有更新')
    : answer
      ? tr('回答这条问题…')
      : team
        ? tr('发到「') + project.name + tr('」共享板…')
        : task
          ? tr('补充任务要求…')
          : topic
            ? tr('在「{0}」中续聊…', topic)
            : phone
              ? tr('发消息…')
              : tr('发消息给 ') + m.name + '…';
  const label = canStop
    ? task
      ? tr('暂停任务')
      : tr('停止回复')
    : answer
      ? tr('提交回答')
      : team
        ? tr('发到共享板')
        : task
          ? tr('补充要求')
          : tr('发送消息');
  const delegate =
    !answer && !team && !m.direct && !m.quick && bot
      ? () => open({ kind: 'delegate', bot, workerId: m.role === 'worker' ? m.id : undefined,
          basis: quotes?.map(({ messageId, version }) => ({ messageId, version })) })
      : undefined;
  const remind =
    !answer && !team && m.role === 'bot' && !m.direct && !m.quick
      ? () => open({ kind: 'remind' })
      : undefined;
  const mention = team ? () => setChoosing(!choosing) : undefined;
  const tagAction = team && data.board?.rules && (
    <Icon
      label={tr('消息属性与标签')}
      icon={Tags}
      aria-pressed={!!draft?.attributes}
      onClick={() => open({ kind: 'postAttributes', value: draft?.attributes ?? {}, save: (a) => client.boardAttributes(key, a) })}
    />
  );
  const scope = project && !answer && !ui.matterId && (
    <button
      type="button"
      className="scope"
      aria-pressed={team}
      aria-label={!phone && !team ? tr('仅当前会话') : undefined}
      aria-description={team ? tr('切换到私聊') : `${m.name} · ${tr('切换到共享板')}`}
      onClick={() => {
        toTeam(!all);
        if (!phone) ui.focus();
      }}
    >
      {team ? (
        <span key="all">
          <UsersRound size={15} />
          {tr('全队共享板')}
        </span>
      ) : (
        <span key="one">
          <Avatar member={m} size={22} />
          {phone ? <span className="clip">{tr('仅')} {m.name}</span> :
            <span data-detail="recipient"><span>{tr('仅当前会话')}</span></span>}
        </span>
      )}
    </button>
  );
  const offlineText = files?.length ? tr('等待联网') : tr('离线暂存');
  const offline = ui.showOffline && !team && !answer && !m.taskId && (
    <small data-hint={offlineText}>
      {!phone && <WifiOff size={15} aria-label={offlineText} />}
      <span>{offlineText}</span>
    </small>
  );
  const viewTask = invalidTask && (
    <button className="link" data-hint={tr('查看任务')} aria-label={tr('查看任务')} onClick={() => show('work')}>
      {!phone && <ListTodo size={16} />}
      <span>{tr('查看任务')}</span>
    </button>
  );
  function paste(value: string) {
    const field = input.current;
    if (!value || !field || field.readOnly || field.disabled || client.snapshot().drafts[key] !== draft)
      return;
    const updated = text.slice(0, field.selectionStart) + value + text.slice(field.selectionEnd);
    if (updated.length > limit)
      return say(tr('此处最多发送 ') + limit.toLocaleString(locale()) + tr(' 个字符'));
    if (value.length > 1200 && !text && !pasted) clip(value);
    else {
      const end = field.selectionStart + value.length;
      typing(updated);
      requestAnimationFrame(() => {
        if (field.isConnected) field.setSelectionRange(end, end);
      });
    }
  }
  return (
    <div
      className={
        'composer' +
        (team ? ' public' : '') +
        (phone ? ' phone-composer' : '') +
        (phone && voice.active ? ' capturing' : '')
      }
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = supports ? 'copy' : 'none';
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          add(Array.from(e.dataTransfer.files));
        }
      }}
    >
      {draft?.recalled && <div className="row queue-edit">
        <small>{tr('已取回 · 修改后重新发送')}</small>
        <button type="button" className="link" disabled={busy || progress!==undefined || voice.active}
          onClick={()=>client.discardRecall(sid)}>{tr('放弃编辑')}</button>
      </div>}
      {!!files?.length && <Picks {...{ sid, files, progress }} />}
      {!!files?.length && !supports && <small role="status">{tr('附件已保留。请等待私聊恢复或移除附件。')}</small>}
      {phone && topic && !answer && !task && (
        <div className="row phone-target topic-target">
          <span className="row" title={topic}><MatterIcon size={14}/><span className="clip">{tr('跟进 · {0}',topic)}</span></span>
          <button className="link" type="button" disabled={voice.active || busy || progress!==undefined}
            onClick={()=>{
              // Continue the same private draft, even if the board was open
              // before filtering the conversation.
              if (all) toTeam(false);
              ui.filterMatter(m);
            }}>{tr('回主会话')}</button>
        </div>
      )}
      {phone && (scope || offline || viewTask) && (
        <div className="row phone-target">
          {scope}
          {mention && <Icon label={tr('提及成员')} icon={AtSign} onClick={mention} />}
          {tagAction}
          {offline}
          {viewTask}
        </div>
      )}
      {answer && (
        <div className="preface">
          <span className="clip">
            {busy ? tr('正在发送') : invalidAnswer
              ? tr('问题已更新或已处理')
              : tr('回答 ') + memberName(ui.home, answer.executorSession) + ' · ' + issueText(answer)}
          </span>
          <Icon label={tr("取消回答")} icon={X} size={14} onClick={() => reply()} />
        </div>
      )}
      {quotes && (
        <div className="draft-quotes" ref={quoteList}>
          {quotes.map(quote => {
            const source = data.timeline?.messages.find(r => r.id === quote.messageId);
            return <div className="preface" key={quote.messageId}>
              <span className="clip">
                {tr("引用 ·")}{' '}
                {source && !source.withdrawn && source.version === quote.version
                  ? quote.excerpt ?? source.text
                  : tr('原消息已更改或未加载')}
              </span>
              <Icon label={tr("取消引用")} icon={X} size={14}
                onClick={() => client.draft(key, text, quotes.filter(q => q !== quote), pasted)} />
            </div>;
          })}
        </div>
      )}
      {pasted && (
        <div className="preface">
          <button onClick={() => open({ kind: 'paste', text: pasted })}>
            <FileText size={15} />
            <span className="clip">{tr("粘贴文字 ·")} {pasted.length.toLocaleString(locale())} {tr("字")}</span>
          </button>
          <Icon label={tr("移除粘贴文字")} icon={X} size={14} onClick={() => clip('')} />
        </div>
      )}
      {tagAction && <AttributesLine attributes={draft?.attributes} />}
      {team && (choosing || !!mentions.length) && (
        <div className="mention-options">
          {recipients
            .filter((r) => choosing || mentions.includes(r.id))
            .map((r) => (
              <button
                className="chip"
                key={r.id}
                aria-pressed={mentions.includes(r.id)}
                onClick={() =>
                  setMentions((list) =>
                    list.includes(r.id) ? list.filter((v) => v !== r.id) : [...list, r.id],
                  )
                }
              >
                <Avatar member={r} size={18} />
                {r.name}
              </button>
            ))}
          {choosing && <Icon label={tr("完成选择")} icon={Check} onClick={() => setChoosing(false)} />}
        </div>
      )}
      {voice.strip}
      <textarea
        id="message"
        ref={input}
        rows={1}
        maxLength={limit}
        value={voice.text}
        placeholder={hint}
        aria-label={tr("消息")}
        readOnly={busy || progress !== undefined || voice.active}
        disabled={m.archived && !m.quick && !answer && !team}
        onKeyDown={handleKey}
        onPaste={(e) => {
          if (voice.active){e.preventDefault();return;}
          if (e.clipboardData.files.length) {
            e.preventDefault();
            add(Array.from(e.clipboardData.files));
            return;
          }
          const t = e.clipboardData.getData('text/plain');
          if (t.length > 1200 && !text && !pasted && t.length <= limit) {
            e.preventDefault();
            clip(t);
          }
        }}
        onChange={(e) => typing(e.target.value)}
      />
      <div className="composer-buttons row" ref={phone ? undefined : fitComposer}>
        {phone ? (
          <PhoneActions
            key={'actions:' + key}
            disabled={voice.active || busy || progress !== undefined}
            files={supports ? add : undefined}
            {...{ paste, delegate, remind, mention }}
          />
        ) : (
          <>
            {supports && <Picker sid={sid} disabled={voice.active || busy || progress !== undefined} />}
            {delegate && <Icon label={tr('派工')} icon={Workflow} size={16} onClick={delegate} />}
            {remind && <Icon label={tr('定时提醒')} icon={BellPlus} onClick={remind} />}
            {mention && <Icon label={tr('提及成员')} icon={AtSign} onClick={mention} />}
            {tagAction}
            {scope}
            {!project && !answer && bot && !m.quick && (
              <Icon label={tr('工作面板')} icon={Clock3} onClick={() => show('work')} />
            )}
            <span className="fill" />
            {!m.quick && !team && !answer && <EngineButton />}
          </>
        )}
        {voice.button}
        {!phone && viewTask}
        {!phone && offline}
        <button
          type="button"
          disabled={!allowed}
          className={'send ' + (canStop ? 'stop' : '')}
          aria-label={label}
          data-hint={label}
          onClick={send}
        >
          {canStop ? (
            <Square size={13} fill="currentColor" />
          ) : team ? (
            <Send size={15} />
          ) : (
            <ArrowUp size={18} />
          )}
        </button>
      </div>
    </div>
  );
}
export function Conversation({banner, covered, ...controls}: PaneControls & { banner?: React.ReactNode; covered: boolean }) {
  const ui = useUI();
  const { current, data, session, pending, tasks, answer, show, api, online, open, home, ambient, phone, onHome } = ui;
  const { busy, run } = useAction();
  const filter = useMatterThread();
  const m = current!;
  const chat = useRef<HTMLDivElement>(null);
  // A reconnect replaces the connection object even for the same device.
  // Keep per-thread anchors until this workspace or its access changes.
  const bookmarks = useMemo(() => new Map<string, Bookmark>(),
    [data.account?.instanceId, data.account?.deviceId, data.account?.manage]);
  const entered = useRef<string | undefined>(undefined);
  useLayoutEffect(()=>{
    if (!phone || onHome) {
      // Narrowing an open desktop window is not a new chat visit.
      entered.current=onHome ? undefined : m.sessionId;
      chat.current!.removeAttribute('data-compact-head');
      return;
    }
    topicHeader(chat.current!,!!filter,entered.current!==m.sessionId);
    entered.current=m.sessionId;
  },[phone,onHome,m.sessionId,!!filter]);
  const previous = useRef({sid:m.sessionId,id:filter?.id});
  useLayoutEffect(()=>{
    const old=previous.current;
    previous.current={sid:m.sessionId,id:filter?.id};
    if (!phone || old.sid!==m.sessionId || old.id===filter?.id || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Keep content motion independent of the header and composer.
    const root=chat.current!;
    const timing={duration:180,easing:'cubic-bezier(.2,.7,.25,1)'};
    const strip=root.querySelector(':scope > .matter-bar')?.animate(
      [{opacity:0,clipPath:'inset(0 0 75% round 14px)'},{opacity:1,clipPath:'inset(0 round 14px)'}],
      {...timing,delay:old.id ? 0 : 115,fill:'backwards'});
    const thread=root.querySelector(':scope > .thread')?.animate(
      [{opacity:.3,translate:filter?'0 -6px':'0 6px'},{opacity:1,translate:'0 0'}],timing);
    return ()=>{strip?.cancel();thread?.cancel();};
  },[phone,m.sessionId,filter?.id]);
  const task = m.taskId ? tasks.find((t) => m.taskId === t.taskId) : undefined;
  const questions = pending.filter((i) => i.path.includes(m.sessionId));
  const decision = data.board?.items.find(
    (p) => p.messageId === data.board?.activeDecision?.messageId && !p.withdrawn,
  );
  return (
    <div
      ref={chat}
      className={'chat ' + m.role}
      style={ambient && isCompanion(m)
        ? { '--companion-tint': m.pet.color } as CSSProperties
        : undefined}
    >
      <Header {...controls} />
      {task && <TaskBar t={task} />}
      {task?.status === 'needs_check' && task.audit ? (
        <div className="notice">
          <span>{task.audit.status === 'checking'
            ? tr('{0} 正在核查执行记录和产物。', home.members.find(v => v.id === task.ownerId)?.name ?? tr('负责人'))
            : tr('任务已暂停，未重复执行。')}</span>
          <button className="link" onClick={() => open({kind:'task',botId:task.ownerId,taskId:task.taskId})}>
            {tr('查看详情')}
          </button>
        </div>
      ) : <SessionNotice m={m} />}
      {filter && <MatterBar filter={filter}/>}
      <PhoneSurface ui={ui} covered={phone && (onHome || covered) && !filter}>
        <Messages key={m.sessionId + ':' + (filter?.id ?? '')} banner={banner} filter={filter} bookmarks={bookmarks}/>
      </PhoneSurface>
      <div className="composer-area">
        <div className="column">
          {decision && (
            <button className="mandate" onClick={() => show('board')}>
              <MessagesSquare size={15} />
              <b>{tr("全队决定")}</b>
              <span className="clip">{decision.text}</span>
              <NavArrow className="entry-mark" aria-hidden size={14} />
            </button>
          )}
          {questions.length > 0 && <QuestionCards questions={questions} />}
          {!!session?.queue.length && <div className="queue-dock">
            <QueueButton session={session} />
            {!session.paused && !session.recovery && !session.review && !task &&
              <Icon label={tr('暂停后续投递')} icon={Pause} size={15} disabled={busy || !online}
                onClick={() => void run(() => api.post('command', {kind:'pause',sessionId:m.sessionId}))} />}
          </div>}
          {m.nativeAway ? (
            <div className="native-away" role="status">
              <span>{tr('此会话已交给原生端，取回后才能继续聊天。')}</span>
              {home.nativeSessions && data.account?.manage && (
                <button className="secondary" onClick={() => open({ kind: 'native', ...m.nativeAway! })}>
                  {tr('查看交接')}
                </button>
              )}
            </div>
          ) : filter && (readOnly(m) || (filter.matter && filter.matter.status!=='active')) ? null :
            <div inert={!!filter && !filter.matter} style={{display:'contents'}}>
              <Composer topic={filter?.matter?.title} key={m.sessionId + ':' + (filter?.id ?? '')} {...{ m, task, answer }} />
            </div>}
        </div>
      </div>
    </div>
  );
}
