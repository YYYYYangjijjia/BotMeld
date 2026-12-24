import { Reveal } from './Reveal.tsx';
import { useId, useState } from 'react';
import { ChevronDown, CircleAlert, Clock3, LoaderCircle, Pause } from 'lucide-react';
import type { Member, Session } from './api.ts';
import { useAction, useUI } from './context.ts';
import { knownReason } from './errors.ts';
import { tr } from './locale.ts';
import { recoveryDetails, recoveryNotice } from './recovery.ts';
import { Icon, Time } from './shared.tsx';
import './recovery.css';

export function SessionRecovery({ s, m }: { s: Session; m: Member }) {
  const { api, online, open, home, data, client } = useUI();
  const { busy, run } = useAction();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const notice = recoveryNotice(s, m.provider);
  if (!notice) return null;
  const r = s.recovery;
  const review = notice.review ? s.review : undefined;
  const diagnostic = review ? review.diagnostic : r;
  const details = diagnostic && recoveryDetails(diagnostic);
  const category = diagnostic?.category;
  const repeatsBusy = !review && !s.paused && r?.reason === 'thread_busy' &&
    (r.status === 'waiting' || (r.category === 'busy' && notice.action === 'retry'));
  const reason = !repeatsBusy && (details?.reason ?? (review && knownReason(review.reason)));
  const account = category === 'quota' || category === 'login';
  const harness = category === 'permission' && home.nativeHarness && data.account?.manage && !m.direct;
  const disabled = busy || !online;
  const action = notice.action;
  const label = action === 'recheck' ? tr('重新检查') : action === 'resume' ? tr('恢复') : tr('重试');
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
            {notice.message}
            {s.queue.length > 0 && <small>{tr('已保存 {0} 条，等待投递', s.queue.length)}</small>}
          </span>
        </div>
        <div className="recovery-actions">
          {(account || category === 'configuration') && (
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
          {review && (
            <button
              className="link"
              disabled={disabled}
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: tr('已核对执行结果？'),
                  description: tr(
                    '请先检查实际产物和活动记录。确认会清除待核对标记，暂停的工作仍需手动恢复。',
                  ),
                  action: tr('已核对'),
                  onConfirm: () =>
                    api.post('command', { sessionId: s.id, kind: 'confirm', reviewId: review.id }),
                })
              }
            >
              {tr('核对结果')}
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
          {reason && reason !== notice.message && <span>{reason}</span>}
          {details?.stage && <span>{tr('阶段 · {0}', details.stage)}</span>}
          {details?.retries != null && <span>{tr('已重试 {0} 次', details.retries)}</span>}
          {details?.rpcCode != null && <span>{tr('RPC 代码 · {0}', details.rpcCode)}</span>}
          {r?.nextAt && !paused && action === 'retry' && (
            <span>
              {tr('下次重试')} <Time at={r.nextAt} full />
            </span>
          )}
          {review && (
            <span>
              {review.canRecheck ? tr('重新检查只查询结果，不会重发。') : tr('请核对消息和操作记录。')}
            </span>
          )}
        </div>
      </Reveal>
    </section>
  );
}
