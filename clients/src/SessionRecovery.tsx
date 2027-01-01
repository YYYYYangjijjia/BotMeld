import { Reveal } from './Reveal.tsx';
import { useId, useState } from 'react';
import { ChevronDown, CircleAlert, Clock3, LoaderCircle, Pause } from 'lucide-react';
import type { Member, Session } from './api.ts';
import { openTask, useAction, useUI } from './context.ts';
import { knownReason } from './errors.ts';
import { tr } from './locale.ts';
import { toolLabel, reviewToolStatus, recoveryDetails, recoveryNotice, reviewEvidence } from './recovery.ts';
import { Icon, NavArrow, Time } from './shared.tsx';
import './recovery.css';

export function SessionRecovery({ s, m }: { s: Session; m: Member }) {
  const ui = useUI();
  const { api, online, open, home, data, client } = ui;
  const { busy, run } = useAction();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const notice = recoveryNotice(s, m.provider);
  if (!notice) return null;
  const r = s.recovery;
  const review = notice.review ? s.review : undefined;
  const verification = review?.provider === 'claude' && review.reason === 'verification_required';
  const verifyOnly = verification && review.verificationOnly && !s.queue.length;
  const timeline = data.selected === s.id && !data.historyPending ? data.timeline : undefined;
  const evidence = review && reviewEvidence(s.id, review, timeline);
  const task = review?.taskId ? ui.tasks.find(t => t.taskId === review.taskId) : undefined;
  const subject = evidence?.excerpt || (task && 'T-' + task.number + ' · ' + task.title);
  const canLocate = review?.turnId && timeline &&
    (evidence?.input || evidence?.tool || (online && timeline.more && !task));
  const diagnostic = review ? review.diagnostic : r;
  const details = diagnostic && recoveryDetails(diagnostic);
  const category = diagnostic?.category;
  const repeatsBusy = !review && !s.paused && r?.reason === 'thread_busy' &&
    (r.status === 'waiting' || (r.category === 'busy' && notice.action === 'retry'));
  const reason = !verification && !repeatsBusy && (details?.reason ?? (review && knownReason(review.reason)));
  const account = category === 'quota' || category === 'login';
  const harness = category === 'permission' && home.nativeHarness && data.account?.manage && !m.direct;
  const disabled = busy || !online;
  const action = notice.action;
  const label = action === 'recheck' ? tr('重新检查') : action === 'resume' ? tr('恢复') : tr('重试');
  const refresh = () => void client.refreshRecovery(s.id).catch(client.warn);
  const confirm = async (resumeAfterVerification = false) => {
    if (!review) return;
    try {
      await api.post('command', { sessionId: s.id, kind: 'confirm', reviewId: review.id,
        ...(resumeAfterVerification && { resumeAfterVerification: true }) });
      ui.say(resumeAfterVerification ? tr('已恢复，请手动重发原消息。')
        : s.paused ? tr('已核对，会话仍暂停。点「恢复」继续。') : tr('已核对，原消息不会自动重发。'));
    } finally {
      refresh();
    }
  };
  const verify = async () => {
    if (!review) return;
    const { org } = await api.call('verification', { sessionId: s.id, reviewId: review.id });
    if (typeof org !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(org))
      throw new Error('invalid_response');
    const result = await api.platform.external('https://portal.anthropic.com/verify?org=' + org);
    if (!result.ok) ui.say(tr('无法打开验证页，请在浏览器访问 portal.anthropic.com/verify。'));
  };
  const execute = async () => {
    if (action === 'recheck' && review)
      return api.post('command', { sessionId: s.id, kind: 'recheck', reviewId: review.id });
    if (action === 'retry' && r) {
      try {
        return await api.post('command', { sessionId: s.id, kind: 'retry', recoveryId: r.id });
      } finally {
        await client.refreshRecovery(s.id).catch(client.warn);
      }
    }
    if (action === 'resume') return api.post('command', { sessionId: s.id, kind: 'resume' });
  };
  const paused = s.paused && !review;
  const waiting = paused || r?.status === 'waiting';
  const Glyph = notice.attention ? CircleAlert : waiting ? Clock3 : LoaderCircle;
  return (
    <section className={'recovery' + (notice.attention ? ' caution' : '')}>
      <div className="recovery-line">
        <div className="recovery-message" role="status">
          <Glyph className={Glyph === LoaderCircle ? 'spin' : undefined} size={15} aria-hidden />
          <span>
            {review && (
              <strong className="recovery-subject">
                <span className="clip">{m.name}</span>
                <Time at={evidence?.at} />
                {subject && <span className="clip">{subject}</span>}
              </strong>
            )}
            {review?.outcome === 'failed' && review.reason === 'turn_failed' && timeline && !evidence?.tools.length
              ? tr('上轮执行失败。') + tr('暂未找到本轮操作记录，请检查实际产物。') + tr('本轮已暂停，不会自动重发。')
              : notice.message}
            {s.queue.length > 0 && <small>{tr('已保存 {0} 条，等待投递', s.queue.length)}</small>}
          </span>
        </div>
        <div className="recovery-actions">
          {verification && (data.account?.manage
            ? <button className="link" disabled={disabled} onClick={() => void run(verify)}>{tr('前往验证')}</button>
            : <span>{tr('请用管理设备打开验证页。')}</span>)}
          {verifyOnly && <button className="link" disabled={disabled || s.loaded}
            onClick={() => void run(() => confirm(true))}>{tr('已验证，恢复')}</button>}
          {!verification && (account || category === 'configuration') && (
            <button className="link" onClick={() => open({ kind: 'engine' })}>
              {category === 'quota'
                ? tr('查看额度')
                : category === 'login'
                  ? tr('查看登录状态')
                  : tr('查看引擎')}
            </button>
          )}
          {harness && (
            <button className="link" onClick={() => open({ kind: 'harness', memberId: m.id })}>
              {tr('检查权限')}
            </button>
          )}
          {action && (
            <button className="link" disabled={disabled} onClick={() => void run(execute)}>
              {busy && action === 'retry' ? tr('重试中…') : label}
            </button>
          )}
          {review && !verifyOnly && (canLocate || task) && (
            <button className="link recovery-jump" onClick={() => {
              setExpanded(true);
              if (canLocate) ui.jump(s.id, 'review:' + review.id);
              else if (task) openTask(ui, task);
            }}>
              {evidence?.tools.length || task || timeline?.more ? tr('前去核对') : tr('查看原消息')} <NavArrow aria-hidden size={14} />
            </button>
          )}
          {review && !verifyOnly && (
            <button
              className="link"
              disabled={disabled}
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: tr('已核对 {0} 的执行结果？', m.name),
                  description: [subject, evidence?.summary, tr('确认仅清除待核对标记，不会重发消息或恢复暂停的工作。')].filter(Boolean).join(' '),
                  action: tr('已核对'),
                  onConfirm: () => confirm(),
                })
              }
            >
              {tr('标为已核对')}
            </button>
          )}
          {!s.paused && s.queue.length > 0 && !m.taskId && !review && (
            <Icon
              label={tr('暂停后续投递')}
              icon={Pause}
              size={14}
              disabled={disabled}
              onClick={() => void run(() => api.post('command', { kind: 'pause', sessionId: s.id }))}
            />
          )}
          {(details || review) && (
            <Icon
              label={tr('恢复详情')}
              icon={ChevronDown}
              aria-expanded={expanded}
              aria-controls={detailsId}
              size={15}
              onClick={() => setExpanded(!expanded)}
            />
          )}
        </div>
      </div>
      <Reveal open={expanded} id={detailsId}>
        <div className="recovery-details">
          {evidence && !verifyOnly && <span>{evidence.summary}</span>}
          {evidence && evidence.tools.length > 0 && <ul className="recovery-tools" aria-label={tr('查看这轮操作')}>
            {evidence.tools.map(tool => <li key={tool.itemId}>
              <span>{toolLabel(tool.tool)}
                {tool.command && <code>{tool.command}</code>}
                {tool.files?.map((file, i) => <code key={i}>{file.path}{file.movedTo && ' → ' + file.movedTo}</code>)}
              </span>
              <span>{reviewToolStatus(tool)}</span>
            </li>)}
          </ul>}
          {review && !verifyOnly && !canLocate && !task && !data.historyPending &&
            <span>{tr('当前记录中找不到这轮原消息，请查看实际产物。')}</span>}
          {review?.reason === 'tool_description_too_long' &&
            <span>{m.role === 'worker'
              ? tr('请先检查任务产物和排队中的作业。确认无重复后，标为已核对、解除暂停，再手动继续任务一次。')
              : tr('请检查工具配置。若旧记录仍阻止压缩，可交接到新原生会话。')}</span>}
          {reason && !notice.message.includes(reason) && <span>{reason}</span>}
          {details?.stage && review?.reason !== 'tool_description_too_long' && <span>{tr('阶段 · {0}', details.stage)}</span>}
          {details?.retries != null && details.retries > 0 && <span>{tr('已重试 {0} 次', details.retries)}</span>}
          {details?.rpcCode != null && <span>{tr('RPC 代码 · {0}', details.rpcCode)}</span>}
          {r?.nextAt && !paused && action === 'retry' && (
            <span>
              {tr('下次重试')} <Time at={r.nextAt} full />
            </span>
          )}
          {review?.canRecheck && <span>{tr('重新检查只查询结果，不会重发。')}</span>}
        </div>
      </Reveal>
    </section>
  );
}
