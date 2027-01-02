import type { Issue, Results } from './api.ts';
import { tr, translated } from './locale.ts';
import { useUI } from './context.ts';
import { Time } from './shared.tsx';
import { sizeLabel } from './files.ts';

type Scope = NonNullable<NonNullable<Extract<Issue['request'], { kind: 'approval' }>['directory']>['remote']>;
const scopes = translated({
  turn: '仅本轮对话',
  task: '仅当前任务',
  bot: '此项目中的指定 Bot',
  once: '仅本次清单',
});
const modes = translated({ read: '只读', write: '读写，不含删除', delete: '一次性清理' });
const phases = translated({
  authorized: '已授权，使用时复核',
  closed: '已收回',
  expired: '已到期',
  revoked: '已撤销',
  changed: '权限条件已变化',
  unconfirmed: '尚未确认生效',
});
const size = (n: number) => (n >= 2 ** 30 ? (n / 2 ** 30).toFixed(2) + ' GiB' : sizeLabel(n));

export function RemoteApproval({ plan, live }: { plan: Scope; live: boolean }) {
  const { home } = useUI();
  return (
    <section className="form" style={{ overflowWrap: 'anywhere' }}>
      <h3>
        {plan.extraRoot && !plan.parentGrant && <>{tr('关联远程目录')} · </>}
        {plan.readOnly ? tr('限制为只读') : modes[plan.mode]} ·{' '}
        {home.projects.find((p) => p.id === plan.project)?.name ?? plan.project}
      </h3>
      {plan.extraRoot && !plan.parentGrant && (
        <small>{tr('仅为此 Bot 关联额外目录，不增加脚本启动权限。')}</small>
      )}
      <bdi>
        {plan.user}@{plan.host}
      </bdi>
      <code style={{ whiteSpace: 'pre-wrap' }}>{plan.path}</code>
      <span>
        {home.members.find((m) => m.id === plan.actor)?.name ?? plan.actor} · {scopes[plan.scope]}
      </span>
      {plan.expires && (
        <small>
          {tr('有效期至')} <Time at={plan.expires} full />
        </small>
      )}
      {plan.readOnly && (
        <small>{tr('将限制该 Bot 和它派出的 Worker 在此范围内通过远程文件工具写入和清理。')}</small>
      )}
      {plan.delegate && <small>{tr('该 Bot 可按任务分享给执行 Worker。同项目接单方可为该 Worker 请求只读访问。')}</small>}
      {plan.files && (
        <>
          <details>
            <summary>
              {tr('查看 {0} 个文件', plan.files.length)} ·{' '}
              {size(plan.files.reduce((sum, f) => sum + f.bytes, 0))}
            </summary>
            {plan.files.map((f) => (
              <div className="notice" key={f.name}>
                <bdi>{f.name}</bdi> · {size(f.bytes)}
                <br />
                <small>SHA-256 · {f.sha256}</small>
              </div>
            ))}
          </details>
          <span className="caution">
            {tr('将永久删除清单中复核通过的文件。文件被占用或已变化时跳过。恢复需另有副本。')}
          </span>
        </>
      )}

      {!live && <small>{tr('审批记录与文件执行结果分开保存。请在服务器目录权限中查看操作记录。')}</small>}
    </section>
  );
}

const actions: Record<string, string> = translated({
  list: '浏览目录',
  read: '读取文件',
  inspect: '核查文件',
  create: '创建文件',
  replace: '替换文件',
  delete: '删除文件',
});
const outcomes: Record<string, string> = translated({
  deleted: '已按清单删除',
  verified: '已核实',
  remote_changed: '跳过，文件已变化',
  remote_busy: '跳过，文件正在使用',
  remote_unverified: '无法确认文件是否被占用',
  remote_unsafe: '文件不符合访问条件',
  remote_missing: '未找到目标文件',
  remote_denied: '远程账号权限不足',
  remote_transport_unverified: '无法确认远程连接结果',
  absent_unconfirmed: '未收到回执，文件已不在原处',
  unconfirmed: '未收到回执，请先核查',
  present_unconfirmed: '未收到回执，请先核查',
  changed_unconfirmed: '未收到回执，请先核查',
});
export function RemoteHistory({
  items,
  locked,
  revoke,
}: {
  items: NonNullable<Results['directories']['remote']>;
  locked: boolean;
  revoke: (id: string, readOnly?: boolean) => void;
}) {
  const { home } = useUI();
  return (
    <section style={{ overflowWrap: 'anywhere' }}>
      <h3>{tr('远程目录授权')}</h3>
      {items.map((g) => (
        <details className="notice" key={g.id}>
          <summary>
            {g.linked && <>{tr('关联远程目录')} · </>}
            <bdi>{g.host}</bdi> · {home.members.find((m) => m.id === g.actor)?.name ?? g.actor} ·{' '}
            {g.readOnly ? tr('限制为只读') : modes[g.mode]} · {phases[g.status]}
          </summary>
          <p>
            <bdi>
              {g.user}@{g.host}
            </bdi>{' '}
            · <bdi>{g.path}</bdi>
          </p>
          <small>
            {scopes[g.scope]} · <Time at={g.issued} full />
            {g.expires && (
              <>
                {' '}
                → <Time at={g.expires} full />
              </>
            )}
            {g.revoked && (
              <>
                {' '}
                · {tr('已撤销')} <Time at={g.revoked} full />
              </>
            )}
            {g.closed && (
              <>
                {' '}
                · {tr('已收回')} <Time at={g.closed} full />
              </>
            )}
          </small>
          {g.status === 'authorized' && (
            <button
              type="button"
              className="secondary"
              disabled={locked}
              onClick={() => revoke(g.id, g.readOnly)}
            >
              {g.readOnly ? tr('取消只读限制，恢复原有权限') : tr('撤销远程授权')}
            </button>
          )}
          {g.operations.map((op, i) => (
            <p key={i}>
              <Time at={op.started} full /> · <bdi>{op.path}</bdi>
              <br />
              {home.members.find((m) => m.id === op.actor)?.name ?? op.actor} ·{' '}
              {actions[op.action] ?? op.action} · {outcomes[op.result.status] ?? op.result.status}
              {op.result.freeBytes !== undefined && op.result.freeAfter !== undefined && (
                <>
                  {' '}
                  · {tr('磁盘可用空间')} {size(op.result.freeBytes)} → {size(op.result.freeAfter)}
                </>
              )}
            </p>
          ))}
        </details>
      ))}
    </section>
  );
}
