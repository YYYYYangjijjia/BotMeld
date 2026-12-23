import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { BoardTag, Incident } from './api.ts';
import { memberName, openTask, teamBots, useAction, useUI } from './context.ts';
import { tr, translated } from './locale.ts';
import { Empty, Field, Time } from './shared.tsx';
import { Options } from './BoardFields.tsx';

const states = translated({ open: '待接手', handling: '处理中', restored: '已恢复', resolved: '已解决' });
const actions = translated({
  claim: '接手',
  assist: '参与协作',
  update: '补充进展',
  release: '交回',
  transfer: '移交主责',
  restore: '标记已恢复',
  resolve: '确认已解决',
});

const progress = translated({ open: '事件创建', fallback: '候补接手', edit: '更正' });
function IncidentRow({ event: i }: { event: Incident }) {
  const ui = useUI();
  const { project, home, online, api, say, tasks } = ui;
  const { busy, run } = useAction();
  const [action, act] = useState<keyof typeof actions>('update');
  const [target, choose] = useState(''),
    [note, edit] = useState('');
  const bots = teamBots(home, project!).filter((m) => !m.departure);
  const [actor, as] = useState('');
  const [version, freeze] = useState<number>();
  const lead = bots.find((m) => m.id === i.leadId);
  const m = actor ? bots.find((m) => m.id === actor) : (lead ?? bots[0]);
  const task = tasks.find((t) => t.taskId === i.taskId);
  return (
    <details className="board-entry">
      <summary>
        <div className="row">
          <span className={i.state === 'open' ? 'caution' : 'accent'}>{states[i.state]}</span>
          <span className="clip">{i.leadId ? memberName(home, i.leadId) : tr('暂无主责')}</span>
          <span className="fill" />
          <Time at={i.updatedAt} />
          <ChevronDown size={16} />
        </div>
        <strong>{i.title}</strong>
        {i.note && <span className="clip">{i.note}</span>}
      </summary>
      <p>
        {tr('发起人')} · {memberName(home, i.reporterId)}
      </p>
      {task && (
        <button className="link" onClick={() => openTask(ui, task)}>
          T-{task.number} · {task.title}
        </button>
      )}
      {i.helpers.length > 0 && (
        <p>
          {tr('协同')} · {i.helpers.map((id) => memberName(home, id)).join(' · ')}
        </p>
      )}
      <ol className="board-log">
        {i.history.map((h, index) => (
          <li key={index}>
            <small>
              <Time at={h.at} /> · {memberName(home, h.memberId)} ·{' '}
              {actions[h.action as keyof typeof actions] ??
                progress[h.action as keyof typeof progress] ??
                h.action}
            </small>
            {h.note && <p>{h.note}</p>}
          </li>
        ))}
      </ol>
      {i.state !== 'resolved' && m && (
        <form
          className="form"
          onChange={() => freeze(version ?? i.version)}
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const result = await api.post('postBoard', {
                kind: 'incident',
                sessionId: m.sessionId,
                projectId: project!.id,
                eventId: i.id,
                version: version ?? i.version,
                action,
                note: note.trim() || undefined,
                targetId: action === 'transfer' ? target : undefined,
              });
              freeze(undefined);
              if (result.changed === false) {
                const latest = result.incident ?? i;
                say(
                  tr(
                    '未更改 · {0} · {1}',
                    states[latest.state],
                    latest.leadId ? memberName(home, latest.leadId) : tr('暂无主责'),
                  ),
                );
                return;
              }
              say(tr('事件已更新'));
              act('update');
              edit('');
              choose('');
            });
          }}
        >
          <div className="fields">
            <Field label={tr('操作成员')}>
              <select
                value={m.id}
                onChange={(e) => {
                  as(e.target.value);
                  choose('');
                }}
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={tr('事件操作')}>
              <select value={action} onChange={(e) => act(e.target.value as keyof typeof actions)}>
                <Options choices={actions} />
              </select>
            </Field>
          </div>
          {action === 'transfer' && (
            <Field label={tr('交给')}>
              <select value={target} required onChange={(e) => choose(e.target.value)}>
                <option value="">{tr('选择成员')}</option>
                {bots
                  .filter((b) => b.id !== i.leadId)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            </Field>
          )}
          <Field label={tr('进展说明')}>
            <textarea
              rows={2}
              maxLength={2000}
              value={note}
              required={action === 'update'}
              onChange={(e) => edit(e.target.value)}
            />
          </Field>
          {action === 'resolve' && <small>{tr('请先核实受影响的工作已恢复。')}</small>}
          <button className="primary" disabled={!online || busy || (action === 'update' && !note.trim())}>
            {actions[action]}
          </button>
        </form>
      )}
    </details>
  );
}

export function IncidentList() {
  const { data, home } = useUI();
  const [done, show] = useState(false),
    [search, set] = useState('');
  const all = data.board?.incidents ?? [];
  const visible = all.filter(
    (i) =>
      (i.state === 'resolved') === done &&
      [i.title, i.note, memberName(home, i.reporterId), i.leadId && memberName(home, i.leadId)]
        .join(' ')
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  return (
    <>
      <div className="board-tools">
        <input
          type="search"
          aria-label={tr('搜索事件')}
          placeholder={tr('搜索事件')}
          value={search}
          onChange={(e) => set(e.target.value)}
        />
        <button className="link" onClick={() => show(!done)}>
          {done ? tr('未解决') : tr('已解决')}
        </button>
      </div>
      {!visible.length && <Empty>{done ? tr('暂无已解决的事件') : tr('没有待处理的事件')}</Empty>}
      {visible.map((i) => (
        <IncidentRow key={i.id} event={i} />
      ))}
    </>
  );
}

const tagActions = translated({
  describe: '编辑说明',
  rename: '重命名',
  merge: '合并到',
  archive: '归档',
  restore: '恢复',
});
function TagRow({ tag, all }: { tag: BoardTag; all: BoardTag[] }) {
  const { project, current, online, api, home } = useUI();
  const { busy, run } = useAction();
  const [action, act] = useState<keyof typeof tagActions>('describe'),
    [name, set] = useState(''),
    [desc, edit] = useState(tag.description ?? '');
  const bot = teamBots(home, project!).find((b) => b.id === project!.coordinatorId) ?? current;
  return (
    <details className="board-entry">
      <summary>
        <div className="row">
          <strong className="clip">#{tag.name}</strong>
          <span className="fill" />
          <small>{tr('使用 {0} 次', tag.count)}</small>
          {!!tag.lastAt && <Time at={tag.lastAt} />}
          <ChevronDown size={16} />
        </div>
        {tag.description && <span>{tag.description}</span>}
      </summary>
      {!!tag.aliases?.length && (
        <p>
          {tr('别名')} · {tag.aliases.join(' · ')}
        </p>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api.post('postBoard', {
              kind: 'tag',
              sessionId: bot?.sessionId,
              projectId: project!.id,
              action,
              name: tag.name,
              target: ['rename', 'merge'].includes(action) ? name.trim() : undefined,
              description: action === 'describe' ? desc.trim() : undefined,
            });
            act('describe');
            set('');
          }, tr('标签已更新'));
        }}
      >
        <select
          aria-label={tr('管理标签')}
          value={action}
          onChange={(e) => {
            act(e.target.value as keyof typeof tagActions);
            set('');
          }}
        >
          <Options choices={tagActions} omit={tag.archived ? 'archive' : 'restore'} />
        </select>
        {action === 'describe' && (
          <Field label={tr('标签说明')}>
            <textarea rows={2} value={desc} maxLength={600} onChange={(e) => edit(e.target.value)} />
          </Field>
        )}
        {action === 'rename' && (
          <Field label={tr('新名称')}>
            <input required maxLength={96} value={name} onChange={(e) => set(e.target.value)} />
          </Field>
        )}
        {action === 'merge' && (
          <Field label={tr('合并到')} hint={tr('原名称保留为别名。')}>
            <select required value={name} onChange={(e) => set(e.target.value)}>
              <option value="">{tr('选择已有标签')}</option>
              {all
                .filter((t) => !t.archived && t.name !== tag.name)
                .map((t) => (
                  <option key={t.name}>{t.name}</option>
                ))}
            </select>
          </Field>
        )}
        <button className="primary" disabled={busy || !online || !bot}>
          {action === 'describe' ? tr('保存') : tagActions[action]}
        </button>
      </form>
    </details>
  );
}

export function TagList() {
  const all = useUI().data.board?.tags ?? [];
  const [history, show] = useState(false),
    [q, query] = useState('');
  const items = all.filter(
    (t) =>
      !!t.archived === history &&
      [t.name, t.description, ...(t.aliases ?? [])].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <>
      <div className="board-tools">
        <input
          type="search"
          aria-label={tr('搜索标签')}
          placeholder={tr('搜索标签')}
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        <button className="link" onClick={() => show(!history)}>
          {history ? tr('使用中') : tr('已归档')}
        </button>
      </div>
      {!items.length && <Empty>{tr('暂无匹配的标签。发帖时可添加项目标签。')}</Empty>}
      {items.map((t) => (
        <TagRow key={t.name} tag={t} all={all} />
      ))}
    </>
  );
}
