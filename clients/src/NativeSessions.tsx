import { useLayoutEffect, useState, useRef } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  Eye,
  Link2,
  RefreshCw,
  SquareTerminal,
  Square,
  SquareCheck,
} from 'lucide-react';
import type { Member, NativePage, NativeRow, NativeRun } from './api.ts';
import { operationId } from './api.ts';
import { ShareableText } from './MessageActions.tsx';
import { nativeKeys, nativeReference } from './native-link.ts';
import { teamBots, useUI, useRead } from './context.ts';
import { tr, translated } from './locale.ts';
import { NavArrow, Icon, Loading, Row, Empty, Time } from './shared.tsx';
import { explain } from './errors.ts';
import {
  canWrite,
  canBorrow,
  draftKey,
  draftPrefix,
  inProgress,
  sending,
  type NativeDraft,
  type NativeEdit,
  type NativePanel,
} from './native-state.ts';
import { useNative } from './useNative.ts';
import {
  Access,
  NativeToolbar,
  NativeControl,
  ManagedHandoff,
  type NativeActions,
} from './NativeActions.tsx';
import './native.css';

const engines = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
const phases: Record<NativeRun['phase'], string> = translated({
  opening: '正在打开原生会话',
  submitted: '已提交',
  running: '执行中',
  paused: '已暂停',
  interrupting: '正在中断',
  completed: '已完成',
  interrupted: '已中断',
  released: '已交还',
  failed: '执行失败',
  uncertain: '结果待核对',
  rejected: '请求已拒绝',
});
const tools: Record<string, string> = translated({
  running: '执行中',
  completed: '已完成',
  failed: '执行失败',
  unknown: '状态未知',
});
function state(row: NativeRow) {
  if (inProgress(row.run)) return phases[row.run!.phase];
  if (row.managed) return row.controller === 'other' ? tr('已交给原生端') : tr('受管会话');
  return row.state === 'busy' && row.features.read && !row.writable
    ? tr('原生端已打开 · 可只读')
    : row.state === 'busy'
      ? tr('原生端忙碌')
      : row.state === 'idle'
        ? tr('空闲')
        : tr('状态未知');
}
function meta(row: NativeRow) {
  return (
    <>
      {engines[row.engine]}
      {row.model ? ' · ' + row.model : ''} · {state(row)}
      {row.readOnlySource && ' · ' + tr('只读来源 · {0}', row.readOnlySource)}
    </>
  );
}

function Directory({
  page,
  select,
  bots,
}: {
  page: NativePanel;
  select: (row: NativeRow) => void;
  bots: Member[];
}) {
  const { api, home, online, data, open, say, client } = useUI();
  const project = home.projects.find((p) => p.id === page.projectId)!;
  const list = useRead('native:' + page.projectId, () =>
    api.call('native', { kind: 'list', projectId: page.projectId }),
  );
  const name = bots.find((b) => b.id === page.relay?.botId)?.name;
  const [filter, filterBy] = useState('');
  const [target, setTarget] = useState(page.binding?.memberId ?? '');
  const [complete, finish] = useState(false);
  const [manage, managing] = useState(false);
  const [operation, setOperation] = useState('project');
  const [selection, choose] = useState<string[]>();
  const [failed, showFailed] = useState<Record<string, string>>({});
  const [lookup, find] = useState(false);
  const reference = nativeReference(filter);
  const keys = nativeKeys(page.projectId, filter);
  const binding = !!page.binding || !!target;
  const bot = bots.find((b) => b.id === target);
  const local =
    list.value?.items.filter((r) => (!keys || keys.has(r.key)) && (!(page.relay || binding) || !r.managed)) ??
    [];
  const canLocate = !!(reference?.engine && !local.length && !page.relay && list.value);
  const exact = useRead(
    'native-lookup:' + page.projectId + ':' + [...(keys ?? [])].join(','),
    () =>
      api.call('native', {
        kind: 'locate',
        projectId: page.projectId,
        engine: reference!.engine!,
        id: reference!.id,
      }),
    false,
    lookup && canLocate,
  );
  const rows = canLocate && lookup ? (exact.value?.items ?? []) : local;
  const candidates = local.filter(
    (r) => !r.managed && !r.linked && r.features.read && (!binding || r.canBindReadOnly),
  );
  const linked = local.filter(
    (r) => r.linked && !r.managed && r.canBindReadOnly && r.run?.phase !== 'uncertain',
  );
  const available = manage ? linked : candidates;
  const selected = available.filter((r) => selection?.includes(r.key));
  const projectPolicy = !!list.value?.items.some((r) => r.projectRead !== undefined);
  const actions: string[][] = [
    ...(bot
      ? [
          ['add', tr('添加只读授权')],
          ['remove', tr('撤销该 Bot 的读取权限')],
        ]
      : projectPolicy
        ? [
            ['project', tr('项目全员只读')],
            ['private', tr('仅本人可读')],
          ]
        : []),
    ['unlink', tr('解除关联')],
  ];
  const label = actions.find(([value]) => value === operation)?.[1];
  const start = (linked: boolean) => {
    managing(linked);
    setOperation(bot ? 'add' : projectPolicy ? 'project' : 'unlink');
    choose([]);
    showFailed({});
  };
  function payload(row: NativeRow): NativeEdit {
    if (manage) {
      if (operation === 'unlink') return { kind: 'unlink' };
      if (operation === 'project')
        return { kind: 'grant', writable: false, allowedBots: [], projectRead: true };
      if (operation === 'private') return { kind: 'grant', writable: false, allowedBots: [] };
      if (operation === 'remove' && bot)
        return { kind: 'grant', writable: false, allowedBots: row.allowedBots.filter((id) => id !== bot.id) };
    }
    return bot ? { kind: 'bindReadOnly', botId: bot.id, confirm: true } : { kind: 'link' };
  }
  const batch = () => {
    if (!selected.length || !online || (binding && !bot)) return;
    if (manage && !label) return;
    const commands = selected.map((row) => ({ row, commandId: operationId(), edit: payload(row) }));
    const unlink = manage && operation === 'unlink';
    const detail = unlink
      ? tr('将撤销跟进、读取和后续代发，并移除此会话的本机草稿。保留原生历史。')
      : manage && operation === 'remove'
        ? tr('保留其余已授权成员，后续新成员不会自动加入。')
        : manage && operation === 'private'
          ? tr('所有 Bot 的读取与跟进权限都将撤销。')
          : !binding && projectPolicy
            ? tr('项目中现有和以后加入的常驻 Bot 均可按需读取。')
            : '';
    open({
      kind: 'confirm',
      title: manage ? label! : tr('批量只读关联'),
      danger: unlink || (manage && ['private', 'remove'].includes(operation)),
      description: [
        project.name + (bot && !unlink ? ' → ' + bot.name : ''),
        ...(detail ? [detail] : []),
        tr('共 {0} 条，不授予发送或接管权限。', selected.length),
        ...selected.map((r) => [engines[r.engine], r.title, r.readOnlySource].filter(Boolean).join(' · ')),
      ].join('\n'),
      action: manage ? tr('确认处理 {0} 条', selected.length) : tr('确认关联 {0} 条', selected.length),
      onConfirm: async () => {
        const errors: Record<string, string> = {};
        for (const { row, commandId, edit } of commands) {
          try {
            await api.call('native', {
              projectId: project.id,
              key: row.key,
              commandId,
              version: row.version,
              ...edit,
            });
            if (edit.kind === 'unlink') {
              const prefix = draftPrefix(project.id, row.key);
              for (const id of Object.keys(client.snapshot().nativeDrafts)) {
                if (id.startsWith(prefix)) client.nativeDraft(id, undefined);
              }
            }
          } catch (error) {
            errors[row.key] = explain(error);
          }
        }
        const remaining = Object.keys(errors);
        choose(remaining.length ? remaining : undefined);
        if (!remaining.length) managing(false);
        showFailed(errors);
        say(
          manage
            ? tr('已处理 {0} 条，未完成 {1} 条', selected.length - remaining.length, remaining.length)
            : tr('已关联 {0} 条，未完成 {1} 条', selected.length - remaining.length, remaining.length),
        );
        list.retry();
        client.schedule(0);
      },
    });
  };
  const pick = (row: NativeRow) => {
    if (selection) {
      choose(
        selection.includes(row.key) ? selection.filter((id) => id !== row.key) : [...selection, row.key],
      );
      return;
    }
    if (!binding) return select(row);
    if (!bot || !online || !row.canBindReadOnly || complete) return;
    const commandId = operationId();
    open({
      kind: 'confirm',
      title: tr('确认只读绑定'),
      description: [
        project.name,
        ...(row.readOnlySource ? [tr('只读来源 · {0}', row.readOnlySource)] : []),
        engines[row.engine],
        row.title,
        '→ ' + bot.name,
        tr('允许该助手查阅并跟进此会话。不会授予代发权限或转为受管会话。'),
      ].join('\n'),
      action: tr('确认只读绑定'),
      onConfirm: async () => {
        try {
          await api.call('native', {
            kind: 'bindReadOnly',
            projectId: project.id,
            key: row.key,
            commandId,
            version: row.version,
            botId: bot.id,
            confirm: true,
            ...(page.binding && { proposalId: page.binding.proposalId }),
          });
          if (page.binding) finish(true);
          else setTarget('');
          find(false);
          say(tr('已为「{0}」完成只读绑定', bot.name));
        } finally {
          list.retry();
          client.schedule(0);
        }
      },
    });
  };
  const drafts = Object.keys(data.nativeDrafts);
  const groups = [
    [tr('已关联'), rows.filter((r) => r.linked && !r.managed)],
    [canLocate ? tr('按链接找到的会话') : tr('同目录的会话'), rows.filter((r) => !r.linked && !r.managed)],
    [tr('受管会话'), rows.filter((r) => r.managed)],
  ] as const;
  return (
    <div className="native-directory">
      <div className="native-bar">
        <strong className="clip fill">{project.name}</strong>
        <Icon
          label={tr('刷新原生会话')}
          icon={RefreshCw}
          disabled={!online}
          onClick={() => {
            list.retry();
            if (lookup) exact.retry();
          }}
        />
      </div>
      <input
        type="search"
        autoComplete="off"
        spellCheck={false}
        value={filter}
        onChange={(e) => {
          filterBy(e.target.value);
          managing(false);
          find(false);
          choose(undefined);
          showFailed({});
        }}
        aria-label={tr('粘贴会话链接或 ID')}
        placeholder={tr('粘贴会话链接或 ID')}
      />
      {!page.relay && (page.binding || list.value?.items.some((r) => r.canBindReadOnly !== undefined)) && (
        <label className="native-label">
          {tr('绑定到 Bot')}
          <select
            value={target}
            disabled={!!page.binding?.memberId || complete}
            onChange={(e) => {
              setTarget(e.target.value);
              setOperation(e.target.value ? 'add' : projectPolicy ? 'project' : 'unlink');
              choose(selection ? [] : undefined);
              showFailed({});
            }}
          >
            <option value="">
              {page.binding ? tr('请选择项目助手') : projectPolicy ? tr('项目全员只读') : tr('仅浏览会话')}
            </option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.title ? ' · ' + b.title : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <small>
        {complete
          ? tr('绑定已完成，可关闭此窗口。')
          : selection
            ? manage
              ? tr('仅批量管理已关联的只读会话。已开放写入或正在接管的会话请单独处理。')
              : tr('选择本项目的会话，已关联的会话会自动跳过。')
            : binding
              ? tr('选定助手后，点击下方会话确认只读绑定。已开放写入的会话请在访问权限中单独管理。')
              : name
                ? tr('选择目标，编辑后由 {0} 代发。', name)
                : projectPolicy
                  ? tr('项目中现有和以后加入的常驻 Bot 均可按需读取。')
                  : tr('关联后可按需查阅。原生历史保留在原引擎，不自动加入团队。')}
      </small>
      {!page.binding && !page.relay && !keys && (!!candidates.length || !!linked.length || selection) && (
        <div className="native-bar native-batch">
          {selection ? (
            <>
              {manage && (
                <select
                  aria-label={tr('批量操作')}
                  value={operation}
                  onChange={(e) => setOperation(e.target.value)}
                >
                  {actions.map(([value, title]) => (
                    <option key={value} value={value}>
                      {title}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="link"
                onClick={() =>
                  choose(selected.length === available.length ? [] : available.map((r) => r.key))
                }
              >
                {selected.length === available.length ? tr('取消全选') : tr('全选')}
              </button>
              <button
                className="link"
                onClick={() => {
                  managing(false);
                  choose(undefined);
                  showFailed({});
                }}
              >
                {tr('取消')}
              </button>
              <button
                className="primary"
                disabled={!selected.length || !online || (binding && !bot)}
                onClick={batch}
              >
                {manage ? tr('处理所选 ({0})', selected.length) : tr('只读关联 ({0})', selected.length)}
              </button>
            </>
          ) : (
            <>
              {!!candidates.length && (
                <button className="link" onClick={() => start(false)}>
                  {tr('批量只读关联')}
                </button>
              )}
              {!!linked.length && (
                <button className="link" onClick={() => start(true)}>
                  {tr('批量管理已关联')}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {!list.value ? (
        <Loading error={list.error} retry={list.retry} />
      ) : (
        <>
          {groups.map(
            ([label, items]) =>
              !!items.length && (
                <section key={label}>
                  <h3>{label}</h3>
                  {items.map((row) => (
                    <Row
                      key={row.key}
                      icon={
                        selection && available.includes(row)
                          ? selection.includes(row.key)
                            ? SquareCheck
                            : Square
                          : row.linked
                            ? Link2
                            : SquareTerminal
                      }
                      aria-pressed={selection ? selection.includes(row.key) : undefined}
                      className="native-entry"
                      titleText={row.title}
                      detail={
                        <>
                          {meta(row)}
                          {row.projectRead && <> · {tr('项目全员只读')}</>}
                          {failed[row.key] && <span className="block">{failed[row.key]}</span>}
                          {row.updatedAt > 0 && (
                            <>
                              {' '}
                              · <Time at={row.updatedAt} />
                            </>
                          )}
                        </>
                      }
                      tail={
                        <>
                          {drafts.some((id) => id.startsWith(draftPrefix(page.projectId, row.key))) && (
                            <small>{tr('草稿')}</small>
                          )}
                          {binding && !row.canBindReadOnly && (
                            <small>{row.writable ? tr('已开放写入') : tr('暂不可绑定')}</small>
                          )}
                          {row.following && <small className="accent">{tr('跟进中')}</small>}
                          <NavArrow className="entry-mark" aria-hidden size={15} />
                        </>
                      }
                      disabled={
                        selection
                          ? !available.includes(row)
                          : binding && (!bot || !online || !row.canBindReadOnly || complete)
                      }
                      onClick={() => pick(row)}
                    />
                  ))}
                </section>
              ),
          )}
          {canLocate && !rows.length ? (
            lookup ? (
              <Loading error={exact.error} retry={exact.retry} />
            ) : (
              <button className="secondary" disabled={!online} onClick={() => find(true)}>
                {tr('在服务器其他目录查找此会话')}
              </button>
            )
          ) : (
            !rows.length && (
              <Empty>
                {keys && !keys.size
                  ? tr('链接中没有唯一的本地会话 ID。云端分享链接请改用本地 ID 或从列表选择。')
                  : keys
                    ? tr('当前项目没有匹配的原生会话。请检查目录和所用引擎。')
                    : tr('没有找到可用的原生会话。')}
              </Empty>
            )
          )}
          {list.value.issues?.map((i) => (
            <small key={i.engine} className="block">
              {engines[i.engine]} · {explain(i.reason)}
            </small>
          ))}
        </>
      )}
    </div>
  );
}

function Receipt({ run, bots }: { run: NativeRun; bots: Member[] }) {
  const { jump } = useUI();
  const source = run.source;
  const actor = bots.find((b) => b.id === run.botId);
  return (
    <div className="native-receipt">
      <strong>
        {run.external
          ? tr('原生端发起')
          : run.botId
            ? tr('{0} · 代发', actor?.name ?? 'Bot')
            : tr('我直接发')}
      </strong>
      <small>{phases[run.phase]}</small>
      {source && actor?.sessionId === source.sessionId && (
        <button className="link" onClick={() => jump(source.sessionId, source.messageId)}>
          {tr('来源 v{0}', source.version)}
        </button>
      )}
      <Time at={run.endedAt ?? run.at} />
      {run.reason && <small>{explain(run.reason)}</small>}
    </div>
  );
}

function History({
  page,
  submitted,
  row,
  bots,
  preview,
  older,
  loading,
}: {
  page: NativePage;
  submitted?: string;
  row: NativeRow;
  bots: Member[];
  preview: boolean;
  older: () => void;
  loading: boolean;
}) {
  const log = useRef<HTMLDivElement>(null);
  const pin = useRef(true);
  const height = useRef<number>(0);
  const run = row.run;
  const live = !preview && run && (inProgress(run) || run.phase === 'uncertain');
  const history = page.messages ?? [];
  const lastInput = history.findLast((m) => m.role === 'user');
  const awaiting =
    live && submitted && !(lastInput?.text === submitted && lastInput.at && lastInput.at >= run.at - 1000);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    if (height.current && !loading) {
      el.scrollTop += el.scrollHeight - height.current;
      height.current = 0;
    } else if (pin.current) el.scrollTop = el.scrollHeight;
  }, [history, run, loading, preview]);
  const records = page.receipts?.filter((r) => r.id !== run?.id) ?? [];
  return (
    <div
      ref={log}
      className="native-log scroll"
      role="log"
      aria-label={tr('原生会话历史')}
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        pin.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
    >
      {page.more && !!history.length && (
        <button
          className="link"
          disabled={loading}
          onClick={() => {
            height.current = log.current!.scrollHeight;
            pin.current = false;
            older();
          }}
        >
          {tr('更早的消息')}
        </button>
      )}
      {!preview && records.length > 0 && (
        <details className="native-records">
          <summary>
            {tr('历史回执')} · {records.length}
          </summary>
          {records.map((r) => (
            <Receipt key={r.id} run={r} bots={bots} />
          ))}
        </details>
      )}
      {history.map((m) => (
        <article key={m.id} className={'native-message ' + m.role}>
          <div className="native-label">
            <b>{m.role === 'user' ? tr('用户') : m.role === 'tool' ? tr('工具') : engines[row.engine]}</b>
            {m.at && <Time at={m.at} />}
          </div>
          {m.role === 'tool' ? (
            <details>
              <summary>{tr('查看工具记录')}</summary>
              <div>{m.text}</div>
            </details>
          ) : (
            <ShareableText text={m.text} />
          )}
        </article>
      ))}
      {!history.length && !live && (loading ? <Loading /> : <Empty>{tr('暂无可显示的原生消息。')}</Empty>)}
      {run && !preview && (
        <>
          {awaiting && (
            <article className="native-message user">
              <ShareableText text={submitted!} />
            </article>
          )}
          <Receipt run={run} bots={bots} />
          {run.phase === 'interrupted' && <small>{tr('已有输出和文件改动仍保留。')}</small>}
          {live && run.text && (
            <article className="native-message assistant">
              <ShareableText text={run.text} />
            </article>
          )}
          {!!run.tools?.length && (
            <details className="native-tools" open={!!live}>
              <summary>
                {tr('工具活动')} · {run.tools.length}
              </summary>
              {run.tools.map((t) => (
                <div key={t.id} className="native-bar">
                  <span className="clip fill">{t.name}</span>
                  <small>{tools[t.state] ?? t.state}</small>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}

type Sender = { via: string; choose: (id: string) => void };
function Editor({
  projectId,
  props,
  bots,
  grant,
  via,
  choose,
}: {
  projectId: string;
  props: NativeActions;
  bots: Member[];
  grant: () => void;
} & Sender) {
  const { row, disabled, change } = props;
  const { data, client, open } = useUI();
  const slot = draftKey(projectId, row.key, via);
  const draft: NativeDraft = data.nativeDrafts[slot] ?? { text: '' };
  const actor = bots.find((b) => b.id === via);
  const source = draft.source;
  const selected = draft.selected ?? [];
  const allowed = !via || (!!actor && row.allowedBots.includes(via));
  const current =
    source &&
    data.timeline?.messages.find((m) => m.id === source.messageId && m.sessionId === source.sessionId);
  const stale =
    source &&
    (actor?.sessionId !== source.sessionId ||
      (current && (current.version !== source.version || current.withdrawn)));
  const ack = row.run?.commandId === draft.pending ? row.run : undefined;
  const pending = !!draft.pending;
  const delivered = pending && !via && ack?.received && inProgress(ack);
  const write = (next?: NativeDraft) => client.nativeDraft(slot, next);
  const ready =
    canWrite(row, via) &&
    allowed &&
    !disabled &&
    !pending &&
    !stale &&
    !!draft.text.trim() &&
    (!selected.length || row.features.images);
  const blocked = !row.writable || !allowed;
  const senders = bots.filter((b) => data.nativeDrafts[draftKey(projectId, row.key, b.id)]?.source);
  if (via && !source)
    return (
      <div className="native-bar">
        <small className="fill">{tr('要转达另一条消息，请在 Bot 的对话中点选「转达」。')}</small>
        <button className="link" onClick={() => choose('')}>
          {tr('我直接发')}
        </button>
      </div>
    );
  return (
    <div className="native-editor">
      {blocked && (
        <div className="native-alert">
          <span>{allowed ? tr('此会话目前只读。') : tr('请先授权 {0} 代发。', actor?.name ?? 'Bot')}</span>
          <button className="link" onClick={grant}>
            {tr('设置权限')}
          </button>
        </div>
      )}
      {source && (
        <div className="native-origin">
          <span>
            {stale ? tr('来源已撤回或修改，请重新选择。') : tr('转达单条消息 · v{0}', source.version)}
          </span>
          {!pending && (
            <button
              className="link"
              onClick={() =>
                open({
                  kind: 'confirm',
                  title: tr('放弃转达'),
                  description: tr('将清除此条转达草稿，不影响来源消息。'),
                  action: tr('放弃转达'),
                  onConfirm: async () => write(),
                })
              }
            >
              {tr('放弃转达')}
            </button>
          )}
          {!!draft.images?.length && (
            <div className="native-bar">
              {draft.images.map((file) => (
                <label key={file.id} className="row">
                  <input
                    type="checkbox"
                    disabled={
                      pending ||
                      (!selected.includes(file.id) && (!row.features.images || selected.length >= 8))
                    }
                    checked={selected.includes(file.id)}
                    onChange={(e) =>
                      write({
                        ...draft,
                        selected: e.target.checked
                          ? [...selected, file.id]
                          : selected.filter((id) => id !== file.id),
                      })
                    }
                  />
                  <span className="clip">{file.name}</span>
                </label>
              ))}
              {!row.features.images && <small>{tr('此会话不支持图片。')}</small>}
            </div>
          )}
        </div>
      )}
      <textarea
        rows={2}
        aria-label={tr('发往原生会话的正文')}
        value={delivered ? '' : draft.text}
        disabled={pending && !delivered}
        placeholder={via ? tr('编辑代发内容…') : tr('直接发给 {0}…', engines[row.engine])}
        onChange={(e) => write(delivered ? { text: e.target.value } : { ...draft, text: e.target.value })}
      />
      <div className="native-bar">
        {senders.length || via ? (
          <select aria-label={tr('发送方式')} value={via} onChange={(e) => choose(e.target.value)}>
            <option value="">
              {tr('我直接发')}
              {via && data.nativeDrafts[draftKey(projectId, row.key, '')] ? ' · ' + tr('草稿') : ''}
            </option>
            {via && !actor && (
              <option value={via} disabled>
                {tr('未授权任何 Bot')}
              </option>
            )}
            {senders.map((b) => (
              <option key={b.id} value={b.id}>
                {tr('{0} 代发', b.name)}
                {b.id !== via && data.nativeDrafts[draftKey(projectId, row.key, b.id)]
                  ? ' · ' + tr('草稿')
                  : ''}
              </option>
            ))}
          </select>
        ) : (
          <span>{tr('我直接发')}</span>
        )}
        <small className="fill">
          {via ? tr('只发正文及勾选的图片') : tr('沿用原生设置，不附加团队上下文')}
        </small>
        <Icon
          label={tr('发送至原生会话')}
          className="native-send"
          icon={ArrowUp}
          disabled={!ready}
          onClick={() => void change(sending(draft, via), slot)}
        />
      </div>
      {pending && !ack && !disabled && (
        <div className="native-alert">
          <span>{tr('未找到对应回执。请核对原生历史，不会自动重发。')}</span>
          <button
            className="link"
            onClick={() =>
              open({
                kind: 'confirm',
                title: tr('核对执行结果'),
                description: tr('确认已核查原生端。保留草稿，之后仍需手动发送。'),
                action: tr('已核对结果'),
                onConfirm: async () => write({ ...draft, pending: undefined }),
              })
            }
          >
            {tr('我已核对')}
          </button>
        </div>
      )}
    </div>
  );
}

function Detail({
  page,
  selected,
  seed,
  bots,
  back,
  via,
  choose,
  used,
}: {
  page: NativePanel;
  selected: string;
  seed?: NativeRow;
  bots: Member[];
  back: () => void;
  used: Set<string>;
} & Sender) {
  const { online, client, open } = useUI();
  const { projectId, relay } = page;
  const [access, show] = useState(false);
  const {
    row,
    page: record,
    submitted,
    busy,
    loading,
    error,
    load,
    change,
  } = useNative(projectId, selected, back, seed, access);
  const [preview, view] = useState(false);

  useLayoutEffect(() => {
    if (!relay || !row?.linked || row.managed || (!row.features.send && !row.writable) || used.has(selected))
      return;
    used.add(selected);
    const key = draftKey(projectId, selected, relay.botId);
    const existing = client.snapshot().nativeDrafts[key];
    const next = { text: relay.text, source: relay.source, images: relay.images };
    if (!existing) client.nativeDraft(key, next);
    else if (
      !existing.pending &&
      (existing.source?.messageId !== relay.source.messageId ||
        existing.source.version !== relay.source.version)
    )
      open({
        kind: 'confirm',
        title: tr('替换转达草稿'),
        description: tr('此 Bot 已有一条草稿。替换后仍需编辑并手动发送。'),
        action: tr('替换草稿'),
        onConfirm: async () => client.nativeDraft(key, next),
      });
  }, [row, relay]);
  const reload = () => void load();
  const props = row && { row, change, disabled: busy || loading || !online || !!error };
  return (
    <div className="native-detail">
      <div className="native-bar native-heading">
        <Icon label={tr('返回外部会话')} icon={ArrowLeft} disabled={busy} onClick={back} />
        <div className="fill">
          <strong className="clip">{row?.title ?? tr('原生会话')}</strong>
          {row && <small>{meta(row)}</small>}
        </div>
        {row?.linked && !row.managed && row.features.read && !access && (
          <Icon
            label={preview ? tr('返回 BotMeld') : tr('原生端预览')}
            icon={Eye}
            aria-pressed={preview}
            onClick={() => view(!preview)}
          />
        )}
        <Icon
          label={tr('刷新原生会话')}
          icon={RefreshCw}
          disabled={busy || loading || !online}
          onClick={reload}
        />
      </div>
      {!online && <small role="status">{tr('连接中断。草稿保留，恢复后请核对回执。')}</small>}
      {error && (
        <div className="native-alert" role="alert">
          {error}
        </div>
      )}
      {!row || !record || !props ? (
        !error && online ? (
          <Loading />
        ) : null
      ) : (
        <>
          {row.reason && (
            <small className="native-hint">
              {row.reason === 'native_busy' && row.features.read && !row.writable
                ? tr('原生端仍持有此会话，可只读关联，不会打断它。')
                : explain(row.reason)}
            </small>
          )}
          {row.managed ? (
            <ManagedHandoff {...props} />
          ) : !row.linked ? (
            <div className="native-info">
              <strong>
                {row.readOnlySource ? tr('只读来源 · {0}', row.readOnlySource) : tr('发现同目录会话')}
              </strong>
              <p>
                {row.readOnlySource
                  ? tr('仅关联这一条会话，不开放目录、发送或接管权限。')
                  : tr('关联后可查阅历史。发送和 Bot 代发需要另行授权。')}
              </p>
              {row.projectRead !== undefined && (
                <small>{tr('项目中现有和以后加入的常驻 Bot 均可按需读取。')}</small>
              )}
              <button
                className="primary"
                disabled={!row.features.read || props.disabled}
                onClick={() =>
                  void change({ kind: 'link', ...(row.readOnlySource && { confirm: true as const }) })
                }
              >
                {tr('关联只读')}
              </button>
            </div>
          ) : access ? (
            <Access
              key={JSON.stringify([row.key, row.writable, row.projectRead, row.allowedBots])}
              props={props}
              bots={bots}
              done={() => show(false)}
            />
          ) : (
            <>
              {!preview ? (
                <NativeToolbar props={props} show={() => show(true)} />
              ) : (
                <small>{tr('原生端预览 · 只显示引擎历史')}</small>
              )}
              {row.features.read ? (
                <History
                  page={record}
                  submitted={submitted}
                  row={row}
                  bots={bots}
                  preview={preview}
                  loading={loading}
                  older={() => void load('older')}
                />
              ) : (
                <Empty>{tr('此引擎当前不支持查阅历史。')}</Empty>
              )}
              {!preview && (
                <>
                  <NativeControl {...props} />
                  {canBorrow(row) && !row.writable ? (
                    <div className="native-alert">
                      <span>{tr('授权后可临时接管原生端正在执行的轮次。')}</span>
                      <button className="link" onClick={() => show(true)}>
                        {tr('设置权限')}
                      </button>
                    </div>
                  ) : row.features.send || row.writable ? (
                    <Editor
                      projectId={projectId}
                      props={props}
                      bots={bots}
                      grant={() => show(true)}
                      via={via}
                      choose={choose}
                    />
                  ) : (
                    <small>{tr('此引擎当前未开放原生发送。')}</small>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export function NativeSessions({ page }: { page: NativePanel }) {
  const { home, data } = useUI();
  const [selected, select] = useState<{ key: string; seed?: NativeRow; scope?: number } | undefined>(
    page.key ? { key: page.key } : undefined,
  );
  const [via, choose] = useState(page.relay?.botId ?? '');
  const [used] = useState(() => new Set<string>());
  const project = home.projects.find((p) => p.id === page.projectId);
  if (!project || !home.nativeSessions || !data.account?.manage)
    return <Empty>{tr('无法访问此项目的原生会话。')}</Empty>;
  const bots = teamBots(home, project);
  if (
    page.relay &&
    !bots.some((b) => b.id === page.relay?.botId && b.sessionId === page.relay.source.sessionId)
  )
    return <Empty>{tr('来源已撤回或修改，请重新选择。')}</Empty>;
  return selected ? (
    <Detail
      key={selected.key + ':' + data.scopeVersion}
      page={page}
      selected={selected.key}
      seed={selected.scope === data.scopeVersion ? selected.seed : undefined}
      bots={bots}
      back={() => {
        select(undefined);
        choose(page.relay?.botId ?? '');
      }}
      via={via}
      choose={choose}
      used={used}
    />
  ) : (
    <Directory
      page={page}
      select={(item) => select({ key: item.key, seed: item, scope: data.scopeVersion })}
      bots={bots}
    />
  );
}
