import { TextChevron } from './shared.tsx';
import { providerName, type Member, type Session } from './api.ts';
import { useUI, type Sheet } from './context.ts';
import { knownReason } from './errors.ts';
import { locale, tr } from './locale.ts';
import { currentThread, windowUsage, changeLabel, tokens, type NativeThread } from './nativeContext.ts';

const categoryLabels = (): Record<string, string> => ({
  messages: tr('消息'),
  system_tools: tr('系统工具'),
  mcp_tools: tr('MCP 工具'),
  memory_files: tr('记忆文件'),
  skills: 'Skills',
  system_prompt: tr('系统提示词'),
  mcp_instructions: tr('MCP 服务器指令'),
  autocompact_buffer: tr('自动压缩缓冲区'),
  free_space: tr('可用空间'),
});

export function NativeControls({
  m,
  session,
  busy = false,
  detail = false,
}: {
  m: Member;
  session: Session;
  busy?: boolean;
  detail?: boolean;
}) {
  const { api, open, online } = useUI();
  if (!session.threads) return null;
  return (
    <>
      <div className={detail ? 'context-actions' : 'section-title'}>
        {!detail && <h3>{tr('原生上下文')}</h3>}
        {session.threads.canCompact && (
          <button
            type="button"
            className="secondary"
            disabled={
              busy ||
              !online ||
              !!session.active ||
              !!session.review ||
              !!session.background ||
              !!session.recovery ||
              !!session.queue.length ||
              !!session.followups?.length ||
              session.paused ||
              session.archived ||
              !!session.threads.pending ||
              session.threads.compacting ||
              !session.threads.compactToken
            }
            onClick={() => {
              const revision = session.threads!.compactToken;
              if (!revision) return;
              const title = tr('压缩上下文');
              open({
                kind: 'confirm',
                title,
                description: tr('由引擎整理当前会话，保留聊天记录。会使用模型额度，短会话可能反而变长。'),
                action: title,
                onConfirm: async () => {
                  await api.post('command', { kind: 'compact', sessionId: m.sessionId, revision });
                },
              });
            }}
          >
            {session.threads.compacting ? tr('正在压缩上下文') : tr('压缩上下文')}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={
            session.threads.compacting ||
            busy ||
            !online ||
            (!session.threads.cancellable && (session.threads.workerBlocked ?? !!m.busy)) ||
            !!session.active ||
            !!session.review ||
            !!session.background ||
            !!session.recovery ||
            !!session.queue.length ||
            !!session.followups?.length ||
            (!!session.threads.pending && !session.threads.cancellable)
          }
          onClick={() => {
            const { revision, cancellable } = session.threads!;
            const title = cancellable ? tr('取消切换') : tr('换新原生会话');
            open({
              kind: 'confirm',
              title,
              description: cancellable
                ? tr('下一轮继续使用当前原生会话。')
                : tr(
                    '下次发言时新建原生会话，带入最近对话和工作变化。聊天记录、任务和记忆保留。旧会话归档后不再接收任务。',
                  ),
              action: title,
              onConfirm: async () => {
                await api.post('command', {
                  kind: cancellable ? 'cancelRotation' : 'rotate',
                  sessionId: m.sessionId,
                  revision,
                });
              },
            });
          }}
        >
          {session.threads.cancellable ? tr('取消切换') : tr('换新原生会话')}
        </button>
      </div>
      {m.provider === 'antigravity' && !session.ephemeral && !session.threads.canCompact && (
        <small>{tr('Antigravity 尚未为当前会话提供手动压缩命令。')}</small>
      )}
      {!session.threads.compacting && session.threads.recent.some((v) => v.current && v.unknown) && (
        <small>{tr('引擎未确认压缩结果，不会自动重试。')}</small>
      )}
      {!session.threads.compacting && session.threads.compactSkip && (
        <small role="status">
          {tr('本次未开始压缩。')}
          {session.threads.compactSkip === 'reading_changed'
            ? tr('原生上下文已变化，已跳过自动压缩。仍可手动压缩。')
            : (knownReason(session.threads.compactSkip) ?? tr('请检查引擎状态后重试。'))}
        </small>
      )}
      {session.threads.pending && <small>{tr('等待新会话确认接收')}</small>}
    </>
  );
}

export function NativeHistory({ session }: { session: Session }) {
  if (!session.threads) return null;
  return (
    <details>
      <summary>{tr('近期原生会话')}</summary>
      {session.threads.recent.map((v, i) => (
        <div className="row" key={i}>
          <small className="fill">
            {v.engine} · {v.archived ? tr('已归档') : v.current ? tr('当前使用') : tr('可接续')}
            {v.compactions > 0 && tr(' · 已压缩 {0} 次', v.compactions)}
            {v.nativeCount + v.manual + v.auto > 0 &&
              tr('（引擎 {0} · 手动 {1} · 自动 {2}）', v.nativeCount, v.manual, v.auto)}
            {v.capacity &&
              v.used !== undefined &&
              tr(
                ' · 上下文 {0} / {1} tokens（{2}%）',
                v.used.toLocaleString(locale()),
                v.capacity.toLocaleString(locale()),
                Math.round((100 * v.used) / v.capacity),
              )}
            {v.threshold && tr(' · 引擎自动压缩线 {0}', v.threshold.toLocaleString(locale()))}
            {v.reason &&
              ' · ' +
                (v.reason === 'checkpoint'
                  ? tr('按任务进度换代')
                  : v.reason === 'ephemeral_ended'
                    ? tr('临时会话已释放')
                    : v.reason === 'manual'
                      ? tr('手动切换')
                      : v.reason === 'context_full'
                        ? tr('上下文已满')
                        : v.reason === 'tool_catalog'
                          ? tr('工具注册兼容更新')
                          : tr('原会话失效'))}
          </small>
          {(v.archived || v.lastAt) && (
            <small>{new Date((v.archived || v.lastAt)!).toLocaleString(locale())}</small>
          )}
          {v.breakdown && (
            <details>
              <summary>{tr('上下文分布')}</summary>
              {Object.entries(v.breakdown).map(([key, count]) => (
                <div key={key}>
                  <small>
                    {categoryLabels()[key]} · {count.toLocaleString(locale())}
                  </small>
                </div>
              ))}
            </details>
          )}
        </div>
      ))}
    </details>
  );
}

function useReading(m: Member) {
  const { session, online, data } = useUI();
  const thread = currentThread(m, session, online);
  const active = session?.active;
  const running =
    online &&
    m.sessionId === session?.id &&
    (session.threads?.compacting ||
      (active &&
        data.timeline?.tools.some(
          (t) => t.turnId === active.turnId && t.tool === 'contextCompaction' && t.type === 'tool.started',
        )));
  const usage = windowUsage(thread);
  return { thread, usage, running, tone: running ? 'busy' : usage.near ? 'near' : undefined };
}

export function ContextButton({ m }: { m: Member }) {
  const { open, session } = useUI();
  const { usage, tone, running } = useReading(m);
  const hint = (running ? tr('正在压缩上下文') + ' · ' : '') + usage.hint;
  return (
    <button
      type="button"
      className="context-trigger"
      data-tone={tone}
      aria-haspopup="dialog"
      aria-label={tr('上下文详情与管理')}
      aria-description={hint}
      onClick={(e) => {
        const { top, right } = e.currentTarget.getBoundingClientRect();
        open({ kind: 'nativeContext', sessionId: m.sessionId, provider: m.provider, anchor: { top, right } });
      }}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" opacity=".45" fill="none" />
        <circle
          key={session?.threads?.revision}
          cx="8"
          cy="8"
          r="3"
          stroke="currentColor"
          strokeWidth="6"
          pathLength="100"
          transform="rotate(-90 8 8)"
          fill="none"
          strokeDasharray={Math.min(100, usage.percent ?? 0) + ' 100'}
        />
      </svg>
      <span data-detail="context"><span>{usage.short}</span></span>
    </button>
  );
}

function Track({ percent }: { percent?: number }) {
  return (
    <div aria-hidden className="context-track">
      <i style={{ width: Math.min(100, percent ?? 0) + '%' }} />
    </div>
  );
}

export function ContextOverview({ m, balance }: { m: Member; balance?: number }) {
  const { open, session } = useUI();
  const { thread, usage, tone, running } = useReading(m);
  return (
    <div className="context-overview">
      <div className="row">
        <span className="fill">{tr('账户剩余额度')}</span>
        <strong>{balance === undefined ? '—' : Math.floor(balance) + '%'}</strong>
      </div>
      <Track percent={balance} />
      <div className="context-current" data-tone={tone}>
        <div className="row">
          <span className="fill">{tr('当前上下文')}</span>
          <strong>{usage.label}</strong>
        </div>
        <Track key={session?.threads?.revision} percent={usage.percent} />
        <small>
          {usage.short} tokens
          {running ? ' · ' + tr('正在压缩上下文') : thread?.unknown ? ' · ' + tr('压缩结果未确认') : ''}
        </small>
      </div>
      <button
        className="link"
        type="button"
        onClick={() => open({ kind: 'nativeContext', sessionId: m.sessionId, provider: m.provider })}
      >
        {tr('上下文详情与管理')}
        <TextChevron size={15} />
      </button>
    </div>
  );
}

function Breakdown({ thread }: { thread: NativeThread }) {
  if (!thread.breakdown || thread.unknown || !thread.capacity) return null;
  const entries = Object.entries(thread.breakdown);
  const labels = categoryLabels();
  return (
    <details>
      <summary>{tr('上下文分布')}</summary>
      <div className="context-breakdown">
        {entries.map(([key, count]) => (
          <div key={key} className="row">
            <small>{labels[key] ?? key}</small>
            <Track percent={(100 * count) / thread.capacity!} />
            <span>{tokens(count)}</span>
          </div>
        ))}
      </div>
    </details>
  );
}

export function ContextDetails({ page }: { page: Extract<Sheet, { kind: 'nativeContext' }> }) {
  const { current: m, session, home, data, open, online } = useUI();
  if (
    !m ||
    m.sessionId !== page.sessionId ||
    session?.id !== page.sessionId ||
    m.provider !== page.provider ||
    m.quick ||
    m.direct
  )
    return <small>{tr('原生会话已更新，请刷新后核对。')}</small>;
  return (
    <DetailsBody
      key={session.id}
      m={m}
      session={session}
      policy={
        online && !!data.account?.manage && !!home.nativeHarness
          ? () => open({ kind: 'compaction', memberId: m.id })
          : undefined
      }
    />
  );
}

function DetailsBody({ m, session, policy }: { m: Member; session: Session; policy?(): void }) {
  const { thread, usage, tone, running } = useReading(m);
  const t = session.threads;
  const effect = !running && thread && !thread.unknown && t?.lastCompaction;
  return (
    <div className="context-panel">
      <div className="row">
        <strong className="fill clip">{m.name}</strong>
        <small>{providerName(m.provider)}</small>
      </div>
      <div className="context-current" data-tone={tone}>
        <div className="row">
          <b className="fill">{usage.exact} tokens</b>
          <strong>{usage.label}</strong>
        </div>
        <Track key={t?.revision} percent={usage.percent} />
        {running ? (
          <small role="status">{tr('正在压缩上下文')}</small>
        ) : (
          usage.percent === undefined &&
          !thread?.unknown &&
          !t?.pending && <small>{tr('暂无当前窗口读数')}</small>
        )}
      </div>
      {thread && <Breakdown thread={thread} />}
      {!!thread?.threshold && (
        <div className="row">
          <small className="fill">{tr('引擎自动压缩线')}</small>
          {tokens(thread.threshold)}
          {thread.capacity
            ? ' · ' +
              ((100 * thread.threshold) / thread.capacity).toLocaleString(locale(), {
                maximumFractionDigits: 1,
              }) +
              '%'
            : ''}
        </div>
      )}
      {thread && (
        <div className="row">
          <small className="fill">{tr('已压缩 {0} 次', thread.compactions)}</small>
          {effect && (
            <small>
              {tr('最近一次')} ·{' '}
              {new Date(effect.at).toLocaleString(locale(), {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </small>
          )}
        </div>
      )}
      {effect && (
        <div className="context-effect row">
          <span className="fill">
            {tokens(effect.before)} → {tokens(effect.after)}
          </span>
          <strong>{changeLabel(effect.before, effect.after)}</strong>
        </div>
      )}
      {thread && t?.reminder && Date.now() >= t.reminder.earliest && (
        <small className="caution">{tr('建议更换原生会话')}</small>
      )}
      {t && <NativeControls detail m={m} session={session} />}
      {t && <NativeHistory session={session} />}
      {policy && (
        <button type="button" className="context-policy" onClick={policy}>
          {tr('压缩与轮换策略')}
          <TextChevron size={15} />
        </button>
      )}
    </div>
  );
}
