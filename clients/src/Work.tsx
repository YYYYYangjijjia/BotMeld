import { TaskCompute } from './Compute.tsx';
import { tr, translated, locale } from './locale.ts';
import { useState } from 'react';
import { ChevronRight, FileText, MessageSquare, RefreshCw, Send } from 'lucide-react';
import type { Choice } from './presets.ts';
import { ChatChoice } from './Preferences.tsx';
import { providerName, type Member } from './api.ts';
import { actions, memberName, phases, taskStatusLabel, type Sheet, useAction, useRead, useUI } from './context.ts';
import { Avatar, CopyButton, Field, Footer, Loading, Row, Time } from './shared.tsx';
import { IssueRow } from './Questions.tsx';
import { Rich } from './Rich.tsx';
import { workerTools } from './portraits.ts';

function WorkerField({ bot, id, onPick }: { bot: Member; id: string; onPick: (s: string) => void }) {
  const { members, memberActivity } = useUI();
  const workers = members.filter(
    (m) => m.scope.kind === bot.scope.kind && m.scope.id === bot.scope.id && m.role === 'worker' && (!(m.routineId || m.temporary) || m.pinned || m.id === id),
  );
  return (
    <Field label={tr("执行者")}>
      <select value={id} onChange={(e) => onPick(e.target.value)}>
        <option value="">{tr("新建独立 Worker")}</option>
        {workers.map((w) => (
          <option value={w.id} key={w.id} disabled={!!w.busy}>
            {w.name}
            {w.busy ? ' · ' + memberActivity(w).status : w.archived ? tr(' · 唤醒复用') : tr(' · 复用')}
          </option>
        ))}
      </select>
    </Field>
  );
}
export function Delegate({ bot, workerId, previous, board, basis }: Extract<Sheet, { kind: 'delegate' }>) {
  const { api, data, replaceSheet, close, show, tasks, home } = useUI();
  const [title, setTitle] = useState(previous ? previous.title + tr(' · 复核') : '');
  const [brief, write] = useState('');
  const [receiver, select] = useState(bot.id);
  const [worker, pick] = useState(workerId ?? '');
  const [mode, choose] = useState(previous ? 'independent' : 'new');
  const [engine,setEngine]=useState<Choice>({provider:bot.provider,model:bot.model,effort:bot.effort});
  const [custom,override]=useState(false);
  const [ready,setReady]=useState(false);
  const selectable=home.workerSelection && receiver===bot.id && !worker && mode!=='continue';
  const [need, depends] = useState('');
  const [prop, setProp] = useState('none'),
    [reports, limit] = useState(10);
  const { run, busy } = useAction();
  const directory = data.desk?.directory;
  const projects = directory?.projects.filter((p) => p.mode === 'join' || p.mode === 'delegate');
  const scope = receiver.startsWith('project:') ? receiver.slice(8) : undefined;
  const snippets = board
    ? [data.board?.items.find((i) => i.messageId === board.messageId && i.version === board.version)?.text]
    : basis?.map(ref => data.timeline?.messages.find(m => m.id === ref.messageId &&
        m.version === ref.version && !m.withdrawn)?.text);
  const blocked = receiver === bot.id && home.members.some((m) => m.id === worker && m.busy);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const result = await api.post('work', {
            kind: 'delegate',
            sessionId: bot.sessionId,
            title: title.trim(),
            brief: brief.trim(),
            ownerId: !scope && receiver !== bot.id ? receiver : undefined,
            projectId: scope,
            workerId: receiver === bot.id && worker && !previous ? worker : undefined,
            mode,
            ...(selectable && custom && {
              workerProvider:engine.provider??'codex', workerModel:engine.model || undefined,
              workerEffort:engine.effort || undefined,
            }),
            previousTaskId: previous?.taskId,
            prop,
            maxReports: reports,
            needs: need ? [need] : undefined,
            basedOn: basis,
            boardRefs: board ? [board] : undefined,
          });
          show('work');
          if (result.taskId) replaceSheet({ kind: 'task', taskId: result.taskId, botId: bot.id });
          else close();
        }, tr('任务已创建'));
      }}
    >
      <div className="row">
        <Avatar member={bot} />
        <strong>{bot.name}</strong>
        <small>{tr("结果将回到此对话")}</small>
      </div>
      {snippets && (
        <div className="citation">
          <b>{board ? tr('关联共享板') : tr('关联原消息')}</b>
          {snippets.map((text,i) =>
            <span key={i}>{text || tr('引用已更新，请重新选择')}</span>)}
        </div>
      )}
      <Field label={tr("任务名称")}>
        <input
          required
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={tr("例如，复核实验结论")}
        />
      </Field>
      <Field label={tr("要求和交付物")}>
        <textarea
          rows={4}
          required
          maxLength={8000}
          value={brief}
          placeholder={tr("说明要解决的问题，以及怎样算完成")}
          onChange={(e) => write(e.target.value)}
        />
      </Field>
      {previous ? (
        <Field label={tr('关联 T-') + previous.number + ' · ' + previous.title}>
          <select value={mode} onChange={(e) => choose(e.target.value)}>
            <option value="independent">{tr("独立复核 · 新建隔离会话")}</option>
            {previous.status === 'accepted' && previous.executor && !previous.stale && (
              <option value="continue">{tr("继续工作 · 复用原 Worker")}</option>
            )}
          </select>
        </Field>
      ) : (
        <>
          <Field label={tr("负责人")}>
            <select
              value={receiver}
              onChange={(e) => {
                select(e.target.value);
                pick('');
                depends('');
              }}
            >
              <option value={bot.id}>{bot.name} {tr("· 当前助手")}</option>
              {directory?.bots
                .filter((m) => m.id !== bot.id)
                .map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                    {b.title ? ' · ' + b.title : ''}
                  </option>
                ))}
              {projects?.map((p) => (
                <option value={'project:' + p.id} key={p.id}>
                  {p.name} {tr("· 项目")}
                </option>
              ))}
            </select>
          </Field>
          {receiver === bot.id && <WorkerField bot={bot} id={worker} onPick={pick} />}
        </>
      )}
      {selectable && <>
        <label className="row">
          <input type="checkbox" checked={custom} onChange={e=>override(e.target.checked)} />
          {tr('为本次派工选择引擎')}
        </label>
        {custom && <ChatChoice value={engine} change={setEngine} ready={setReady} />}
      </>}
      {blocked && <small className="caution">{tr("这个 Worker 正忙，可改为新建或向当前任务补充要求。")}</small>}
      <details className="more-options">
        <summary>{tr("依赖、工具与验收")}</summary>
        <div className="form">
          {receiver === bot.id && (
            <Field label={tr("前置任务")}>
              <select value={need} onChange={(e) => depends(e.target.value)}>
                <option value="">{tr("立即开始")}</option>
                {tasks
                  .filter((t) => t.scope.id === bot.scope.id && !t.stale && t.status !== 'cancelled')
                  .map((t) => (
                    <option value={t.taskId} key={t.taskId}>
                      T-{t.number} · {t.title}
                    </option>
                  ))}
              </select>
            </Field>
          )}
          <Field label={tr("工作形象")}>
            <select value={prop} onChange={(e) => setProp(e.target.value)}>
              {Object.entries(workerTools)
                .filter(([v]) => v !== 'auto')
                .map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
            </select>
          </Field>
          <Field label={tr("自动返工的报告数上限")}>
            <input
              type="number"
              min={1}
              max={20}
              value={reports}
              onChange={(e) => limit(Number(e.target.value))}
            />
          </Field>
        </div>
      </details>
      <Footer
        busy={busy}
        label={tr("确认派工")}
        disabled={!title.trim() || !brief.trim() || !!(selectable && custom && !ready) || blocked ||
          !!snippets?.some(text => !text)}
      />
    </form>
  );
}

const outcomes: Record<string, string> = translated({
  received: '已接收',
  delivered: '已送达',
  applied: '已生效',
  uncertain: '待核对',
  refused: '未执行',
  superseded: '已被替代',
});
const origins: Record<string, string> = translated({
  worker: '执行会话',
  bot: '助手',
  panel: '工作面板',
  board: '共享板',
});
const logs: Record<string, string> = translated({
  requested: '收到委派',
  assigned: '分配执行者',
  ready: '依赖已就绪',
  started: '开始工作',
  decision: '发起请求',
  decision_closed: '请求关闭',
  progress: '更新进度',
  maintenance_saved: '已保存升级恢复点',
  job_reserved: '已登记后台作业',
  job_stop_requested: '已请求停止实验',
  job_wait: '等待后台结果',
  job_status: '后台作业状态更新',
  job_finished: '已通知原 Worker 继续',
  completed: '提交成果',
  accepted: '验收通过',
  exception: '执行异常',
  goal_stopped: '达到复核限制',
  intervention: '收到干预',
  control: '执行控制',
  intervention_status: '干预更新',
  source_changed: '依据已变更',
  project_decision: '全队决定',
  subagent: '原生子代理活动',
  model:'引擎返回的模型',
  dispatch_failed:'等待引擎重试',
  dispatch_retry:'重试',
  upstream_changed: '前置任务已变更',
});

export function TaskView({ botId, taskId }: { botId: string; taskId: string }) {
  const ui = useUI();
  const { api, open, home, online, go, say } = ui;
  const bot = home.members.find((m) => m.id === botId);
  const { value: d, error, retry } = useRead(botId + taskId, () => api.call('task', { botId, taskId }), true);
  const [edit, change] = useState<{ action: string; version: number }>(),
    [text, input] = useState(''),
    [worker, pick] = useState('');
  const { busy, run } = useAction();
  if (!d || !bot) return <Loading error={error} retry={retry} />;
  const t = d.summary;
  const owner = home.members.find((m) => m.id === t.ownerId);
  const executor = home.members.find((m) => m.id === t.executor?.id);
  const session = home.sessions.find(v => v.id === t.executor?.sessionId);
  const checking = t.status === 'needs_check' && t.audit?.status === 'checking';
  const link = t.actions.includes('open');
  const manage = t.ownerId === bot.id && !t.stale;
  const assignable =
    manage &&
    !['starting','running','unknown'].includes(t.backgroundJob?.status ?? '') &&
    (t.status === 'requested' || ((t.status === 'paused' || t.status === 'needs_check') && t.executor));
  const needsText = (action: string) => action === 'add' || action === 'rework';
  const control = async (action: string) => {
    const version = edit?.version ?? t.version;
    if (action === 'resume' && t.status === 'needs_check' && session) {
      if (session.review) await api.post('command', {kind:'confirm',sessionId:session.id,reviewId:session.review.id});
      if (session.paused) await api.post('command', {kind:'resume',sessionId:session.id});
    }
    const result = await api.post('work', {
      kind: 'control',
      from: 'panel',
      sessionId: bot!.sessionId,
      taskId,
      version,
      action,
      text: needsText(action) ? text.trim() : undefined,
    });
    input('');
    change(undefined);
    retry();
    say(result.outcome ? outcomes[result.outcome] : tr('已提交'));
  };
  const begin = (action: string) => {
    if (needsText(action)) {
      change({ action, version: t.version });
      input('');
      return;
    }
    if (action === 'cancel' || action === 'accept' || (action === 'resume' && t.status === 'needs_check')) {
      open({
        kind: 'confirm',
        title: actions[action],
        action: actions[action],
        description:
          'T-' +
          t.number +
          ' · ' +
          t.title +
          (action === 'cancel'
            ? t.backgroundJob?.canStop ? tr('\n将取消任务并请求停止实验。如需保留实验，请选择暂停 Worker。')
              : tr('\n将停止这项工作的后续执行，已完成的外部操作不会撤销。')
            : action === 'resume'
              ? tr('\n这将手动解除暂停并再次派发任务，可能重复已执行的操作。确认已检查产物并要继续吗？')
              : ''),
        danger: action === 'cancel',
        onConfirm: () => control(action),
      });
      return;
    }
    void run(() => control(action));
  };
  return (
    <div className="form task-details">
      <div className="row caption">
        T-{t.number} · v{t.version} · {taskStatusLabel(t)}
        <span className="fill" />
        <Time at={t.updatedAt} />
      </div>
      <h2>{t.title}</h2>
      {t.engine && <div className="caption">
        <strong>{providerName(t.engine.provider)}</strong>
        {t.engine.model && <div>{tr('已请求模型')} · {t.engine.model} {t.engine.effort}</div>}
        {t.engine.observedModel && <div>{tr('引擎返回的模型')} · {t.engine.observedModel}</div>}
        {t.engine.rerouted && <div className="caution">{tr('引擎报告已改道')}</div>}
      </div>}
      {t.status === 'needs_check' && !link && !t.stale && (
        <section className="form">
          <strong>{checking ? tr('负责人核查中') : tr('任务已暂停，未重复执行。')}</strong>
          {t.audit && <Time at={t.audit.at} full />}
          <small>{t.audit?.reason === 'missing_report' ? tr('执行结束，但没有收到工作报告。') :
            tr('引擎没有确认最终结果。已有操作可能已生效。')}</small>
          {checking && owner && <small>{tr('{0} 正在核查执行记录和产物。',owner.name)}</small>}
          {t.audit?.note && <p className="plain">{t.audit.note}</p>}
          {manage && t.audit?.status === 'blocked' && owner && (
            <button type="button" className="primary" disabled={busy || !online} onClick={() => void run(async () => {
              await api.post('work',{kind:'inspect',sessionId:owner.sessionId,taskId,version:t.version});
              retry();
            })}>{tr('让 {0} 再查一次',owner.name)}</button>
          )}
          {session?.review?.canRecheck && <button type="button" className="secondary" disabled={busy || !online}
            onClick={() => void run(() => api.post('command',{kind:'recheck',sessionId:session.id,reviewId:session.review!.id}))}>
            {tr('重新检查')}</button>}
        </section>
      )}
      {t.dispatchIssue && <details className="caution"><summary>{tr('等待引擎重试')}</summary>{t.dispatchIssue}</details>}
      {t.stale && <div className="notice caution">{tr("这项工作所依据的消息已更正或撤回。")}</div>}
      {d.brief && <p className="plain">{d.brief}</p>}
      <div className="route">
        {[t.originalRequester, t.ownerId, t.executor?.id]
          .filter((id, i, a) => !!id && a.indexOf(id) === i)
          .map((id, n) => {
            const m = home.members.find((m) => m.id === id);
            return (
              <span key={id}>
                {!!n && <ChevronRight size={14} />}
                <button disabled={!m} onClick={() => m && go(m.sessionId)}>
                  <Avatar member={m} size={25} />
                  {memberName(home, id)}
                </button>
              </span>
            );
          })}
      </div>
      {link && owner && (
        <Row
          icon={MessageSquare}
          titleText={tr("打开原工作范围")}
          detail={owner.name}
          onClick={() => go(owner.sessionId, 'work')}
        />
      )}
      {!link && owner && owner.id !== botId && (
        <Row
          icon={MessageSquare}
          titleText={tr('在 {0} 处管理任务',owner.name)}
          onClick={() => open({ kind: 'task', taskId, botId: owner.id })}
        />
      )}
      {!link && <TaskCompute task={t} />}
      {executor && t.executor?.sessionId && executor.sessionId !== ui.current?.sessionId && (
        <Row
          lead={<Avatar member={executor} size={27} />}
          titleText={tr("打开执行会话")}
          detail={executor.name}
          onClick={() => go(executor.sessionId)}
        />
      )}
      {t.progress && <div className="notice plain">{t.progress}</div>}
      {t.checkpoint && <div className="form" data-testid="checkpoint">
        <div className="row caption">{tr('最近恢复点')} · v{t.checkpoint.version} <Time at={t.checkpoint.at}/></div>
        {t.checkpoint.next && <small>{tr('恢复后下一步')} · {t.checkpoint.next}</small>}
      </div>}
      {t.backgroundJob && <JobDetails task={t} job={t.backgroundJob}
        stop={manage && online && !busy ? () => open({
          kind: 'confirm', title: tr('停止实验'), action: tr('确认停止'), danger: true,
          description: 'T-' + t.number + ' · ' + t.title + '\n' + tr('只停止本次实验进程，保留任务和已保存的进度。未保存的计算结果可能丢失。'),
          onConfirm: async () => {
            await api.post('work', {kind:'stopJob', sessionId:bot.sessionId, taskId, version:t.version,
              jobId:t.backgroundJob!.id, confirmed:true});
            retry();
          },
        }) : undefined} />}
      {d.reason && <small className="caution">{tr("执行记录 ·")} {d.reason}</small>}
      {d.requests
        .filter((i) => i.available && !i.automatic)
        .map((i) => (
          <IssueRow issue={i} key={i.requestId} />
        ))}
      {t.report && (
        <div className="report-box">
          <strong>{tr("成果 · v")}{t.report.version}</strong>
          <p>{t.report.summary}</p>
          {(d.reports ?? [t.report]).map((r) => (
            <Row
              icon={FileText}
              aria-description={r.name}
              titleText={t.title + '.md'}
              detail={'v' + r.version + ' · ' + r.bytes.toLocaleString(locale()) + tr(' 字节')}
              key={r.version}
              onClick={() => open({ kind: 'report', botId, taskId, version: r.version })}
            />
          ))}
        </div>
      )}
      {t.status === 'submitted' && !t.review.stopped && owner && (
        <small>{tr('{0} 负责验收，必要时你可以介入。', owner.name)}</small>
      )}
      {t.status === 'submitted' && t.review.stopped && (
        <small className="caution">
          {t.review.stopped === 'unchanged' ? tr('连续报告内容相同') : tr('已达报告数上限')}{tr("，已暂停自动返工，负责人仍可验收。")}
        </small>
      )}
      <div className="wrap">
        {t.actions
          .filter((a) => !!actions[a])
          .toReversed()
          .map((a) => (
            <button
              className={
                a === 'resume' ? 'primary' : 'secondary' + (a === 'cancel' ? ' danger' : '')
              }
              disabled={busy || !online || (checking && a === 'resume')}
              key={a}
              onClick={() => begin(a)}
            >
              {a === 'resume' && t.status === 'needs_check' ? tr('手动继续任务') : actions[a]}
            </button>
          ))}
        {manage && t.status === 'accepted' && (
          <button className="secondary" onClick={() => open({ kind: 'delegate', bot, previous: t })}>
            {tr("延续或独立复核")}
          </button>
        )}
      </div>
      {edit && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => control(edit.action));
          }}
        >
          <Field label={actions[edit.action] + ' · v' + edit.version}>
            <textarea
              rows={3}
              required
              maxLength={4000}
              value={text}
              onChange={(e) => input(e.target.value)}
            />
          </Field>
          <div className="row">
            <button type="button" className="link" onClick={() => change(undefined)}>
              {tr("取消")}
            </button>
            {edit.version !== t.version ? (
              <span className="caution">{tr("版本已变化，重新选择操作")}</span>
            ) : (
              <button type="submit" className="primary" disabled={!online || !text.trim() || busy}>
                <Send size={15} />
                {tr("提交")}
              </button>
            )}
          </div>
        </form>
      )}
      {assignable && (
        <details className="more-options">
          <summary>{t.executor ? tr('改派任务') : tr('手动分派')}</summary>
          <WorkerField bot={bot} id={worker} onPick={pick} />
          <button
            className="secondary"
            disabled={busy || !online || (!!worker && worker === executor?.id)}
            onClick={() =>
              void run(async () => {
                await api.post('work', {
                  sessionId: bot.sessionId,
                  kind: t.executor ? 'reassign' : 'assign',
                  workerId: worker || undefined,
                  version: t.version,
                  taskId,
                });
                retry();
              }, tr('已分派'))
            }
          >
            <RefreshCw size={15} />
            {tr("确认分派")}
          </button>
        </details>
      )}
      {d.interventions?.length ? (
        <section>
          <h3>{tr("干预记录")}</h3>
          {d.interventions.toReversed().map((i) => (
            <div key={i.id} className="record">
              <span>
                {actions[i.action]} · {origins[i.from]} · v{i.version} · {outcomes[i.outcome]}
              </span>
              <Time at={i.at} />
              {i.text && !t.stale && <p>{i.text}</p>}
            </div>
          ))}
        </section>
      ) : null}
      {d.outcomes.length > 0 && (
        <section>
          <h3>{tr("请求处理")}</h3>
          {d.outcomes.map((i) => (
            <div className="record" key={i.requestId}>
              <span>
                {i.kind === 'approval' ? tr('审批') : tr('问题')} · {phases[i.phase]}
              </span>
              <Time at={i.updatedAt} />
            </div>
          ))}
        </section>
      )}
      {d.activity?.length ? (
        <details>
          <summary>{tr("活动记录")}</summary>
          <div className="milestones">
            {d.activity.toReversed().map((a) => {
              const version = a.kind === 'decision' ? a.requestVersion ??
                d.outcomes.find(q => q.requestId === a.requestId)?.taskVersion : undefined;
              return <div key={a.seq}>
                <span>
                  {logs[String(a.kind)] ?? tr('状态变更')} · v{String(a.version)}
                  {typeof version === 'number' && version !== a.version && tr('（请求基于 v{0}）',version)}
                </span>
                <Time at={a.at} full />
              </div>;
            })}
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function ReportView({ taskId, version, botId, projectId }: {
  taskId: string; version: number; botId: string; projectId?: string;
}) {
  const { api, online, tasks, say, home } = useUI();
  const { busy, run } = useAction();
  const save = api.platform.saveFile;
  const { value, error, retry } = useRead(
    [projectId ? 'project:' + projectId : 'bot:' + botId, taskId, version].join('.'),
    () => api.call('report', { taskId, botId, version }),
    projectId ? 'workspace' : true,
  );
  if (!online || !value) return <Loading error={error} retry={retry} />;
  const task = tasks.find((t) => t.taskId === taskId);
  const title = task?.title ?? tr('成果报告');
  const speaker = task && home.members.find(m => (m.id === task.executor?.id || m.id === task.ownerId)
    && m.scope.id === task.scope.id && m.scope.kind === task.scope.kind);
  return (
    <article className="report">
      <div className="row">
        <FileText size={16} />
        <b className="fill clip" title={title}>
          {title}
        </b>
        <small>v{version}</small>
        {save && (
          <button
            className="link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const file = Array.from(title).slice(0, 64).join('') + '-v' + version + '.md';
                const result = await save(file, new TextEncoder().encode(value.markdown));
                if (!result.ok) throw Error(result.error);
                if (result.data) say(tr('已保存报告'));
              })
            }
          >
            {tr("另存为")}
          </button>
        )}
        <CopyButton label={tr("复制报告")} text={value.markdown} />
      </div>
      <Rich text={value.markdown} links={!!speaker && !!home.fileLinks} speaker={speaker} />
    </article>
  );
}

const jobLabels = translated({
  starting:'等待启动回执',running:'运行中',unknown:'正在核实作业状态',succeeded:'进程已正常退出',failed:'作业异常退出',cancelled:'已取消',
});
const jobPhase = translated({
  waiting:'等待计算资源',initializing:'作业初始化',transition:'作业阶段切换',computing:'作业报告计算中',
});
function JobDetails({
  task,
  job: j,
  stop,
}: {
  task: import('./api.ts').Task;
  job: NonNullable<import('./api.ts').Task['backgroundJob']>;
  stop?: () => void;
}) {
  const active = ['running', 'starting', 'unknown'].includes(j.status);
  const label = (s: typeof j.status) =>
    j.wakeAt && s === 'running'
      ? tr('定时等待')
      : j.wakeAt && s === 'succeeded'
        ? tr('等待已结束')
        : jobLabels[s];
  return (
    <div className="form notice plain" data-testid="background-job">
      <div className="row">
        <strong>{label(j.status)}</strong>
        <span className="fill" />
        {j.wakeAt ? (
          <Time at={j.wakeAt} />
        ) : (
          <small>
            {j.host}
            {j.pid ? ' · PID ' + j.pid : ''}
          </small>
        )}
      </div>
      {j.started && (
        <small>
          {tr('作业启动')} · <Time at={j.started} full />
          {j.finished && (
            <> · {tr('耗时 {0} 秒', Math.max(0, Math.round((j.finished - j.started) / 1000)))}</>
          )}
        </small>
      )}
      {j.total && (
        <div className="row">
          <progress max={j.total} value={j.completed} /> {j.completed} / {j.total}
        </div>
      )}
      {j.phase && active && <small>{jobPhase[j.phase]}</small>}
      {j.lastProgressAt && (
        <small>
          {tr('最近作业进展')} · <Time at={j.lastProgressAt} />
        </small>
      )}
      {active && !j.wakeAt && (
        <>
          {j.checked && (
            <small>
              {tr('最近核实')} · <Time at={j.checked} full />
            </small>
          )}
          {j.stopRequestedAt ? (
            <small>{tr('等待停止确认')}</small>
          ) : (
            <>
              <small>
                {task.status === 'paused'
                  ? tr('Worker 已暂停，后台作业仍受监控。恢复时先核实进度。')
                  : tr('暂停 Worker 会保留后台作业，取消任务会请求停止作业。')}
              </small>
              {j.canStop && stop && (
                <button type="button" className="secondary danger" onClick={stop}>
                  {tr('停止实验')}
                </button>
              )}
            </>
          )}
        </>
      )}
      <details>
        <summary>{tr('作业运行记录')}</summary>
        {j.events.map((event, i) => (
          <div className="row" key={i}>
            <Time at={event.at} /> {label(event.status)}
          </div>
        ))}
        {j.exitCode !== undefined && (
          <small>
            {tr('进程退出码')} · {j.exitCode}
          </small>
        )}
      </details>
    </div>
  );
}
