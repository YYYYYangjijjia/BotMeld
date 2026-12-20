import { useState } from 'react';
import { Bell, BellOff, LockKeyhole, Pause, Play, Settings2, Square } from 'lucide-react';
import type { Member, NativeRow } from './api.ts';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { canBorrow, controlFor, inProgress, lostBinding, type NativeEdit } from './native-state.ts';
import { Avatar, CopyButton, Field, Icon } from './shared.tsx';

export type NativeActions = {
  row: NativeRow;
  change: (edit: NativeEdit, slot?: string, active?: () => boolean) => Promise<void>;
  disabled: boolean;
};

function useConfirm({ row, change }: NativeActions) {
  const { open } = useUI();
  return (edit: NativeEdit, title: string, description: string, action: string, danger = false) =>
    open({
      kind: 'confirm',
      title,
      description: row.title + '\n\n' + description,
      action,
      danger,
      onConfirm: (active) => change(edit, undefined, active),
    });
}

export function ManagedHandoff(props: NativeActions) {
  const { row, disabled } = props;
  const confirm = useConfirm(props);
  const m = row.managed!;
  const away = row.controller === 'other';
  return (
    <div className="native-info">
      <strong>
        {m.name} · {away ? tr('已交给原生端') : tr('受管会话')}
      </strong>
      {away ? (
        <>
          <p>
            {tr('在原生端继续时，BotMeld 将暂停此成员的受管投递。取回前请先结束原生端的工作并退出会话。')}
          </p>
          {m.command && (
            <div className="native-command">
              <code>{m.command}</code>
              <CopyButton text={m.command} label={tr('复制恢复命令')} />
            </div>
          )}
          {row.features.takeover && (
            <button
              className="primary"
              disabled={disabled}
              onClick={() =>
                confirm(
                  { kind: 'claim' },
                  tr('取回受管会话'),
                  tr('请确认原生端已空闲并退出。取回后，此成员将继续使用受管的身份和权限。'),
                  tr('已退出，取回会话'),
                )
              }
            >
              {tr('取回会话')}
            </button>
          )}
        </>
      ) : (
        <>
          <p>{tr('可以在原生客户端继续这条会话。交出后，先在这里取回，才能从 BotMeld 继续。')}</p>
          {row.features.takeover && row.controller === 'mine' && (
            <button
              className="secondary"
              disabled={disabled || row.state !== 'idle'}
              onClick={() =>
                confirm(
                  { kind: 'release' },
                  tr('交给原生端'),
                  tr('此成员将暂时停止接收 BotMeld 消息。原生端仍能看到原有历史，取回时会保留新增内容。'),
                  tr('确认交出'),
                )
              }
            >
              {tr('交给原生端')}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Unlink({ props }: { props: NativeActions }) {
  const { row, disabled } = props;
  const confirm = useConfirm(props);
  const abandon = lostBinding(row);
  return (
    <button
      className="link danger"
      disabled={
        disabled ||
        row.controller !== 'none' ||
        inProgress(row.run) ||
        (row.run?.phase === 'uncertain' && !abandon)
      }
      onClick={() =>
        confirm(
          abandon ? { kind: 'unlink', abandon: true } : { kind: 'unlink' },
          abandon ? tr('放弃核对并解除关联') : tr('解除关联'),
          abandon
            ? tr(
                '无法再核实本轮结果。解除关联会保留未核对回执，移除本机草稿和后续访问。原生端的工作仍可能继续。',
              )
            : tr('将撤销跟进、读取和后续代发，并移除此会话的本机草稿。保留原生历史。'),
          abandon ? tr('确认放弃核对并解除关联') : tr('确认解除关联'),
          true,
        )
      }
    >
      {tr('解除关联')}
    </button>
  );
}

export function Access({ props, bots, done }: { props: NativeActions; bots: Member[]; done: () => void }) {
  const { row, change, disabled } = props;
  const confirm = useConfirm(props);
  const [writable, write] = useState(row.writable);
  const [shared, share] = useState(!!row.projectRead);
  const [allowed, allow] = useState(row.allowedBots.filter((id) => bots.some((b) => b.id === id)));
  const [name, rename] = useState('');
  const names = bots.filter((b) => allowed.includes(b.id)).map((b) => b.name);
  const changed =
    shared !== !!row.projectRead ||
    writable !== row.writable ||
    allowed.length !== row.allowedBots.length ||
    allowed.some((id) => !row.allowedBots.includes(id));
  const idle = row.state === 'idle' && !inProgress(row.run) && row.run?.phase !== 'uncertain';
  const other = row.controller === 'other';
  const external = canBorrow(row);
  const canEnable = (row.features.send && idle && !other) || external;
  return (
    <div className="native-access scroll">
      <div className="section-title">
        <h3>{tr('访问权限')}</h3>
        <button className="link" onClick={done}>
          {tr('返回会话')}
        </button>
      </div>
      {(row.features.send || row.writable || external) && (
        <label className="row">
          <input
            type="checkbox"
            role="switch"
            checked={writable}
            disabled={disabled || (!row.writable && !canEnable)}
            onChange={(e) => {
              if (e.target.checked && shared) {
                share(false);
                allow([]);
              }
              write(e.target.checked);
            }}
          />
          <span>{tr('允许按原生权限发送')}</span>
        </label>
      )}
      <small>
        {external
          ? tr('允许在原生权限内接管当前轮次，空闲后可发送。')
          : row.features.send
            ? tr('沿用原生账户、工具和权限。关闭发送后，已授权的 Bot 仍可跟进。')
            : tr('此引擎当前未开放原生发送。')}
      </small>
      {!!bots.length && <h3>{tr('授权项目 Bot')}</h3>}
      {!writable && row.projectRead !== undefined && (
        <label className="row">
          <input
            type="checkbox"
            checked={shared}
            disabled={disabled || other || lostBinding(row)}
            onChange={(e) => {
              share(e.target.checked);
              allow(e.target.checked ? bots.map((b) => b.id) : []);
            }}
          />
          <span>{tr('项目中现有和以后加入的常驻 Bot 均可按需读取。')}</span>
        </label>
      )}
      {bots.map((b) => {
        const following = row.followers.includes(b.id);
        const granted = row.allowedBots.includes(b.id);
        return (
          <div className="row" key={b.id}>
            <label className="row fill">
              <input
                type="checkbox"
                aria-label={tr('授权 {0}', b.name)}
                checked={allowed.includes(b.id)}
                disabled={disabled || ((other || lostBinding(row)) && !granted)}
                onChange={(e) => {
                  share(false);
                  allow(e.target.checked ? [...allowed, b.id] : allowed.filter((id) => id !== b.id));
                }}
              />
              <Avatar member={b} size={25} />
              <span className="clip">{b.name}</span>
            </label>
            {granted && (row.features.observe || following) && (
              <button
                type="button"
                className="link"
                disabled={disabled || changed}
                onClick={() => void change({ kind: 'follow', enabled: !following, botId: b.id })}
              >
                {following ? tr('取消跟进') : tr('让该 Bot 跟进')}
              </button>
            )}
          </div>
        );
      })}
      <small>
        {writable ? tr('勾选的 Bot 可以自行组织请求、代发和跟进。') : tr('勾选的 Bot 可以跟进，不能代发。')}
      </small>
      <button
        className="primary"
        disabled={disabled || !changed || (other && writable)}
        onClick={() =>
          confirm(
            shared
              ? { kind: 'grant', writable: false, allowedBots: [], projectRead: true }
              : { kind: 'grant', writable, allowedBots: allowed },
            tr('确认原生权限'),
            shared
              ? tr('项目中现有和以后加入的常驻 Bot 均可按需读取。')
              : (writable
                  ? tr('允许本人和下列 Bot 在原生账户权限内执行请求。')
                  : tr('仅允许下列 Bot 跟进，不允许发送。')) +
                  '\n' +
                  (names.join(', ') || tr('未授权任何 Bot')),
            tr('确认授权'),
          )
        }
      >
        {tr('保存权限')}
      </button>
      {row.features.convert && row.model && idle && !other && (
        <details>
          <summary>{tr('转为受管会话')}</summary>
          <Field label={tr('项目成员名称')}>
            <input value={name} onChange={(e) => rename(e.target.value)} maxLength={48} />
          </Field>
          <button
            className="secondary"
            disabled={disabled || !name.trim()}
            onClick={() =>
              confirm(
                { kind: 'convert', name: name.trim(), confirm: true },
                tr('转为受管会话'),
                tr(
                  '将新增项目成员 {0}，保留原生历史并关闭直发入口。下一轮会加载团队指令，之后交回原生端也不能抹去已写入的上下文。',
                  name.trim(),
                ),
                tr('确认转为受管'),
              )
            }
          >
            {tr('转为受管')}
          </button>
        </details>
      )}
      <Unlink props={props} />
    </div>
  );
}

export function NativeToolbar({ props, show }: { props: NativeActions; show: () => void }) {
  const { row, change, disabled } = props;
  const confirm = useConfirm(props);
  const active = inProgress(row.run);
  const canClaim =
    row.controller === 'none' &&
    !active &&
    row.run?.phase !== 'uncertain' &&
    row.writable &&
    ((row.state === 'idle' && row.features.send) || canBorrow(row));
  return (
    <div className="native-bar">
      <button className="link" onClick={show}>
        <Settings2 size={15} />
        {tr('访问权限')}
      </button>
      {((row.features.observe && row.features.read) || row.following) && (
        <button
          className="link"
          disabled={disabled}
          onClick={() => void change({ kind: 'follow', enabled: !row.following })}
        >
          {row.following ? <BellOff size={14} /> : <Bell size={14} />}
          {row.following ? tr('取消跟进') : tr('跟进')}
        </button>
      )}
      <span className="fill" />
      {row.controller === 'other' && <small>{tr('由其他设备控制')}</small>}
      {row.controller === 'mine' && (
        <button
          className="link"
          disabled={disabled || (active && (!row.run?.external || row.run.phase === 'interrupting'))}
          onClick={() => void change({ kind: 'release' })}
        >
          {tr('交还控制')}
        </button>
      )}
      {canClaim && (
        <button
          className="link"
          disabled={disabled}
          onClick={() =>
            confirm(
              { kind: 'claim' },
              tr('临时接管'),
              canBorrow(row)
                ? tr('按当前原生轮次接入观察及中断。原生端也能继续操作。交还只退出控制，不会停止工作。')
                : tr('由这台设备暂时控制原生会话。处理完后请交还控制。'),
              tr('接管会话'),
            )
          }
        >
          {tr('临时接管')}
        </button>
      )}
    </div>
  );
}

export function NativeControl(props: NativeActions) {
  const { row, disabled, change } = props;
  const confirm = useConfirm(props);
  const run = row.run;
  if (!run) return null;
  if (lostBinding(row))
    return (
      <div className="native-alert">
        <span>{tr('会话无法核实，本轮可能仍在运行。')}</span>
        {row.controller === 'none' && <Unlink props={props} />}
      </div>
    );
  if (run.phase === 'uncertain')
    return (
      <div className="native-alert">
        <span>{tr('执行结果待核对，请先检查原生历史和工具状态。')}</span>
        <button
          className="secondary"
          disabled={disabled || row.controller === 'other' || row.state === 'busy'}
          onClick={() =>
            confirm(
              { kind: 'review' },
              tr('核对执行结果'),
              tr('仅记录你已核查此次结果。不会重试、停止工具或撤销原生端的改动。'),
              tr('已核对结果'),
            )
          }
        >
          {tr('我已核对')}
        </button>
      </div>
    );
  const target = controlFor(row);
  if (!target) return null;
  const paused = run.phase === 'paused';
  const approval = run.approval;
  return (
    <>
      {approval && (
        <div className="native-alert">
          <LockKeyhole size={15} />
          <strong>{tr('原生审批')}</strong>
          <span>{approval.description}</span>
          <button
            disabled={disabled}
            className="secondary"
            onClick={() => void change({ kind: 'approval', ...target, id: approval.id, approve: false })}
          >
            {tr('拒绝')}
          </button>
          <button
            disabled={disabled}
            className="primary"
            onClick={() => void change({ kind: 'approval', ...target, id: approval.id, approve: true })}
          >
            {tr('批准本次')}
          </button>
        </div>
      )}
      <div className="native-bar native-controls">
        {row.features.pause && (
          <Icon
            label={paused ? tr('继续执行') : tr('暂停执行')}
            icon={paused ? Play : Pause}
            disabled={disabled}
            onClick={() => void change({ kind: paused ? 'resume' : 'pause', ...target })}
          />
        )}
        {row.features.interrupt && (
          <button
            className="secondary"
            disabled={disabled}
            onClick={() => void change({ kind: 'interrupt', ...target })}
          >
            <Square size={12} fill="currentColor" />
            {tr('中断本轮')}
          </button>
        )}
      </div>
    </>
  );
}
