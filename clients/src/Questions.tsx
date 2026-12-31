import { tr, translated } from './locale.ts';
import { RemoteApproval } from './RemoteAccess.tsx';
import { useState } from 'react';
import { Check, ChevronRight, MessageCircleReply, MessageSquareText, ShieldCheck } from 'lucide-react';
import type { Issue } from './api.ts';
import { inboxScope, issueText, memberName, requestOrigin, phases, useAction, useRead, useUI } from './context.ts';
import { Avatar, Footer, Icon, Row, Time } from './shared.tsx';

function origin(i: Issue, selected?: string) {
  return selected && i.path.includes(selected) ? selected : i.sessionId;
}
export function IssueRow({ issue: i }: { issue: Issue }) {
  const { home, open } = useUI();
  const source = requestOrigin(home,i);
  return (
    <Row aria-haspopup="dialog"
      accent={i.available}
      icon={i.request.kind === 'approval' ? ShieldCheck : MessageSquareText}
      titleText={issueText(i)}
      detail={
        <>
          {inboxScope(home, i.executorSession, i.projectId) ?? tr('成员')} ·{' '}
          {source.label} · {source.chain} ·{' '}
          {i.request.kind === 'approval' ? tr('审批') : tr('提问')} · {phases[i.phase]} <Time at={i.updatedAt} />
        </>
      }
      onClick={() => open({ kind: 'issue', issue: i })}
    />
  );
}

export function QuestionCards({ questions }: { questions: Issue[] }) {
  const { home, open, reply, answer, current, phone, openRail } = useUI();
  const rail = phone && current?.role === 'bot' && !current.quick && !current.direct;
  return (
    <div className="requests scroll" aria-label={tr("待处理请求")}>
      {questions.map((i) => {
        const worker = home.members.find((m) => m.sessionId === i.executorSession);
        const approval = i.request.kind === 'approval';
        const source = requestOrigin(home, i);
        const single =
          i.request.kind === 'question' &&
          i.request.questions.length === 1 &&
          i.request.questions[0].allowOther;
        const read = () => open({ kind: 'issue', issue: i });
        return (
          <div key={i.requestId} className="request-item">
            <div className="request-origin">
              <b>{source.label}</b>
              <span dir="ltr">{source.chain}</span>
              {rail && source.path.length > 1 && (
                <button className="link" onClick={openRail}>{tr('查看侧栏')}<ChevronRight size={13} /></button>
              )}
            </div>
            <div className="request">
              <button className="details" onClick={read}>
                <Avatar member={worker} size={31} mood="asking" />
                <span>
                  <small>
                    <span className={approval ? 'caution' : 'accent'}>{approval ? tr('申请授权') : tr('提问')}</span>
                    <Time at={i.at} />
                  </small>
                  <span className="clip">{issueText(i)}</span>
                </span>
              </button>
              <button className={approval ? 'primary' : 'subtle'} onClick={read}>
                {approval ? tr('查看审批') : tr('回答')}
              </button>
              {single && (
                <Icon
                  label={tr("在输入框回答")}
                  icon={MessageCircleReply}
                  aria-pressed={answer?.requestId === i.requestId}
                  onClick={() => reply(i)}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Only public routing codes have labels. Old or unfamiliar records retain their phase.
const routes: Record<string, string> = translated({
  engine_approval: '引擎申请授权',
  engine_question: '引擎提出问题',
  explicit_question: '助手主动提问',
  work_preference: '征询工作偏好',
  permission_rule: '权限规则要求审批',
  mandatory_protection: '受保护操作，需人工确认',
  engine_restriction: '引擎不允许批准此操作',
  owner_review: '已转交负责人',
  owner_started: '负责人开始处理',
  owner_decided: '负责人已作决定',
  owner_escalated: '负责人转交人工处理',
  owner_timeout: '负责人处理超时，转交人工',
  owner_unavailable: '负责人不可用，转交人工',
  authorization_invalid: '授权失效，转交人工',
  standing_answer: '沿用已保存的回答',
  automatic_policy: '按权限策略自动批准',
  previous_refusal: '沿用此前的拒绝决定',
  user_preapproval: '沿用用户预先决定',
});
type Step = Issue['timeline'][number] & { reason?: string };
function milestone(step: Step, previous?: Step) {
  const { phase, reason } = step;
  if (!reason || reason === previous?.reason || !Object.hasOwn(routes, reason)) return phases[phase];
  return phase === 'open' ? routes[reason] : phases[phase] + ' · ' + routes[reason];
}

const responses: Record<string, string> = translated({ accept: '批准本次', decline: '拒绝', cancel: '取消执行' });
export function Question({ issue }: { issue: Issue }) {
  const { client, home, api, data, pending, back, online, go, reply, current } = useUI();
  const latest = pending.find((v) => v.requestId === issue.requestId && v.revision === issue.revision);
  const i = latest ?? issue;
  const [answers, edit] = useState<Map<string, string>>(new Map());
  const [closed, finish] = useState(false);
  const { busy, run } = useAction();
  const target = origin(i, current?.sessionId);
  const q = i.request;
  const live = !!latest;
  const disabled = !online || !live || closed || busy;
  const folder = q.kind === 'approval' ? q.directory : undefined;
  const remote = folder?.remote;
  const owner = useRead('devices', () => api.call('devices'), true, !!(folder?.ownerOnly && live && data.account?.manage));
  const canApprove = !!data.account?.manage && (!folder?.ownerOnly || !!owner.value?.self?.owner);
  const subject = folder?.rememberRead && folder.mode === 'read'
    ? home.members.find((m) => m.id === folder.subject)
    : undefined;
  const action = (answer: unknown) => {
    if (disabled) return;
    void run(async () => {
      await client.answerRequest(i, target, answer);
      finish(true);
      // Approval sheets follow the pending revision. A late receipt must
      // never pop a different sheet the user has since opened.
      if (q.kind !== 'approval') back();
    }, tr('已提交，可在收件箱查看处理状态'));
  };
  function choose(id: string, value: string) {
    edit((v) => new Map(v).set(id, value));
  }
  const own = current?.sessionId && i.path.includes(current.sessionId);
  const history = i.phase !== 'open';
  if (!history && !live)
    return (
      <div role="alert" className="notice">
        {tr("请求已更新或已被处理，请在收件箱查看最新状态。")}
      </div>
    );
  return (
    <div className="form">
      <div className="route">
        {requestOrigin(home, i).path.map((sid, n) => {
          const member = home.members.find((m) => m.sessionId === sid);
          return (
            <span key={sid}>
              {!!n && <ChevronRight size={14} />}
              <button type="button" disabled={!member} onClick={() => go(sid)}>
                <Avatar member={member} size={23} />
                {memberName(home, sid)}
              </button>
            </span>
          );
        })}
      </div>
      <div className="caption">
        {tr("发起于")} <Time at={i.at} full />
        {i.taskVersion && tr(' · 任务 v') + i.taskVersion}
      </div>
      {q.kind === 'approval' ? (
        <>
          {remote ? <>
            <RemoteApproval plan={remote} live={live} />
            {live && !canApprove && <small>{folder?.ownerOnly ? tr('请在最高权限设备上确认关联。') : tr('请在管理设备上批准目录访问。')}</small>}
          </> : <>
          <h3>{q.directory ? tr('目录访问授权') : q.operation === 'command' ? tr('执行命令') : tr('写入文件')}</h3>
          {q.directory && <>
            <strong>{q.directory.mode==='write'?tr('可读写'):tr('只读')} · <bdi>{q.directory.path}</bdi></strong>
            {live && <>
              <p>{tr('批准本次')} · {i.taskId ? tr('仅限本次执行。') : tr('仅限本轮对话及由本轮直接派出的任务。')}</p>
              {subject && canApprove && <small>
                {tr('始终允许后，{0} 和由它负责的 Worker 可读取此目录及子目录。范围内待审批的只读请求也会通过。可在成员设置中撤销。', subject.name)}
              </small>}
              {!canApprove && <small>{folder?.ownerOnly ? tr('请在最高权限设备上批准主目录访问。') : tr('请在管理设备上批准目录访问。')}</small>}
            </>}
          </>}
          <p>{q.detail}</p>
          </>}
          {q.command && <pre>{q.command}</pre>}
          {q.cwd && <small>{tr("工作目录 ·")} {q.cwd}</small>}
          {q.files?.map((f, n) => (
            <div key={n}>
              {f.operation} · {f.path} {f.movedTo && ' → ' + f.movedTo}
            </div>
          ))}
          {q.grantRoot && !q.directory && <p>{tr("申请范围 ·")} {q.grantRoot}</p>}
          {q.restriction && <p className="caution">{tr("该请求超出本次可授权范围，只能拒绝或取消。")}</p>}
          {live && (
            <div className="actions">
              {q.choices
                .filter((v) => Object.hasOwn(responses, v))
                .map((opt) => (
                  <button
                    type="button"
                    disabled={disabled || (!!folder && opt==='accept' && !canApprove)}
                    key={opt}
                    className={opt === 'accept' ? 'primary' : 'secondary'}
                    onClick={() => action({ decision: opt, ...(remote && opt === 'accept' && {remoteId:remote.id}) })}
                  >
                    {remote && opt==='accept' ? remote.files ? tr('允许删除这 {0} 个文件',remote.files.length) : tr('按上述范围授权') : responses[opt]}
                  </button>
                ))}
              {i.commandGrant && canApprove && q.choices.includes('accept') && (
                <div className="form">
                  <small className="caution">{tr('本项目所有 Bot 和 Worker 符合条件的待审批命令和后续命令将自动批准，明显高风险的操作仍会询问你。脚本可能以服务器账号访问其他文件或网络。可在项目的「工作能力与 Skills」中撤销。')}</small>
                  <button type="button" className="secondary" disabled={disabled}
                    onClick={() => action({ decision: 'accept', rememberProject: i.commandGrant })}>
                    {tr('始终允许此项目运行命令')}
                  </button>
                </div>
              )}
              {subject && canApprove && q.choices.includes('accept') && (
                <button type="button" className="secondary" disabled={disabled}
                  onClick={() => action({ decision: 'accept', rememberRead: true })}>
                  {tr('始终允许 {0} 只读', subject.name)}
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            action({
              answers: Object.fromEntries(q.questions.map((a) => [a.id, [answers.get(a.id)?.trim()]])),
            });
          }}
        >
          {q.questions.map((a) => {
            const answer = answers.get(a.id) ?? '';
            return (
              <fieldset key={a.id} className="question" disabled={disabled}>
                <legend>{a.text}</legend>
                {a.options.map((o, n) => (
                  <button
                    className="choice"
                    type="button"
                    key={n}
                    aria-pressed={answer === o}
                    onClick={() => choose(a.id, o)}
                  >
                    <span>{n + 1}</span>
                    {o}
                    {answer === o && <Check size={16} />}
                  </button>
                ))}
                {a.allowOther && live && (
                  <textarea
                    maxLength={8192}
                    aria-label={tr('回答 ') + a.text}
                    rows={3}
                    placeholder={a.options.length ? tr('或输入自己的回答…') : tr('请输入回答…')}
                    value={a.options.includes(answer) ? '' : answer}
                    onChange={(e) => choose(a.id, e.target.value)}
                  />
                )}
              </fieldset>
            );
          })}
          {live && (
            <Footer
              busy={busy}
              label={busy ? tr('正在发送') : tr('提交回答')}
              disabled={disabled || q.questions.some((a) => !answers.get(a.id)?.trim())}
            >
              {q.questions.length === 1 && q.questions[0].allowOther && (
                <button
                  className="link push"
                  type="button"
                  onClick={() => {
                    if (!own) go(i.sessionId);
                    reply(i);
                  }}
                >
                  {tr("在对话中回答")}
                </button>
              )}
            </Footer>
          )}
        </form>
      )}
      {live && i.expiresAt && (
        <small>
          {tr("有效期至")} <Time at={i.expiresAt} />
        </small>
      )}
      {history && (
        <>
          <div className="notice">
            {phases[i.phase]}
            {i.actor === 'member' ? tr(' · 助手处理') : i.actor === 'user' ? tr(' · 人工处理') : ''}
            {i.answer && 'decision' in i.answer && ' · ' + (i.answer.rememberProject ? tr('始终允许此项目运行命令') : i.answer.rememberRead && folder
              ? tr('始终允许 {0} 只读', memberName(home, folder.subject))
              : i.answer.remoteId ? tr('按上述范围授权') : responses[i.answer.decision])}
          </div>
          {i.answer && 'answers' in i.answer && <p>{Object.values(i.answer.answers).flat().join('\n')}</p>}
          <div className="milestones">
            {i.timeline.map((t, n) => (
              <div key={t.seq}>
                <span>{milestone(t, i.timeline[n - 1])}</span>
                <Time at={t.at} full />
              </div>
            ))}
          </div>
        </>
      )}
      {i.taskId && data.desk && home.members.find((m) => m.sessionId === i.sessionId) && (
        <small>{tr("回报给")} {memberName(home, i.sessionId)}</small>
      )}
    </div>
  );
}
