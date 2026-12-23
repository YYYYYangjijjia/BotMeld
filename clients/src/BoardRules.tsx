import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { Member, Rule } from './api.ts';
import { type Sheet, memberName, teamBots, useAction, useUI } from './context.ts';
import { tr, translated } from './locale.ts';
import { Avatar, Empty, Field, Footer, Icon } from './shared.tsx';
import {
  categories,
  conditions,
  importance,
  MultiChoice,
  needs,
  Options,
  priorities,
  roles,
  TagField,
  urgency,
} from './BoardFields.tsx';
import { activeRule, localTime, subscriptionParams, invalidTags } from './boardRules.ts';

const ended: Record<string, string> = translated({
  off: '已停用',
  expired: '已到期',
  inactive: '订阅成员不可用',
  revoked: '访问已撤销',
  resolved: '关联事件已解决',
  finished: '关联任务已结束',
  matched: '已匹配一次',
});
function ruleFilters(rule: Rule) {
  const name = (labels: Record<string, string>, id: string) => labels[id] ?? id;
  return [
    rule.types.length ? rule.types.map((t) => name(categories, t)).join(' / ') : tr('全部类型'),
    ...(rule.tags?.map((t) => '#' + t) ?? []),
    ...(rule.needs?.map((n) => name(needs, n)) ?? []),
    rule.importance && name(importance, rule.importance) + '↑',
    rule.urgency && name(urgency, rule.urgency) + '↑',
    rule.condition && name(conditions, rule.condition),
  ]
    .filter(Boolean)
    .join(' · ');
}

function membersMap(members: Member[]) {
  return Object.fromEntries(members.map((m) => [m.id, m.name]));
}

export function RuleEditor({ page }: { page: Extract<Sheet, { kind: 'subscribe' }> }) {
  const { current, project, home, tasks, data, api, back } = useUI();
  const { busy, run } = useAction();
  const bots = teamBots(home, project!).filter((m) => !m.departure);
  const [memberId, member] = useState(
    page.rule?.memberId ?? page.memberId ?? (current?.role === 'bot' ? current.id : bots[0]?.id),
  );
  const target = bots.find((m) => m.id === memberId);
  const [r, put] = useState<Partial<Rule>>(
    () =>
      page.rule ?? { mode: 'always', wake: true, types: ['exception'], role: 'watch', priority: 'normal' },
  );
  const update = (fields: Partial<Rule>) => put((prev) => ({ ...prev, ...fields }));
  const incidents = data.board?.incidents ?? [];
  const taskChoices = Object.fromEntries(
    tasks
      .filter(
        (t) =>
          t.scope.kind === 'project' &&
          t.scope.id === project!.id &&
          (!['accepted', 'cancelled'].includes(t.status) || r.taskIds?.includes(t.taskId)),
      )
      .map((t) => [t.taskId, 'T-' + t.number + ' · ' + t.title]),
  );
  for (const id of r.taskIds ?? []) if (!taskChoices[id]) taskChoices[id] = tr('已关联任务');
  const authors = membersMap(
    home.members.filter(
      (m) => m.scope.kind === 'project' && m.scope.id === project!.id && (!m.archived || r.author === m.id),
    ),
  );
  const alternatives = (data.board?.rules ?? []).filter(
    (v) =>
      v.id !== r.id &&
      activeRule(v, Date.now()) &&
      (!v.author || !r.author || v.author === r.author) &&
      (!v.types.length || !r.types?.length || r.types.some((t) => v.types.includes(t))),
  );
  const past = r.mode !== 'off' && !!r.expiresAt && r.expiresAt <= Date.now();
  return (
    <form
      className="form board-rule-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!target || past || invalidTags(r.tags)) return;
        void run(async () => {
          await api.post('postBoard', subscriptionParams(r, target.sessionId, project!.id));
          back();
        }, tr('订阅已更新'));
      }}
    >
      <div className="fields">
        <Field label={tr('订阅成员')}>
          <select value={memberId} onChange={(e) => member(e.target.value)} disabled={!!r.id}>
            <Options choices={membersMap(bots)} />
          </select>
        </Field>
        <Field label={tr('接收频率')}>
          <select value={r.mode} onChange={(e) => update({ mode: e.target.value as Rule['mode'] })}>
            <option value="always">{tr('持续订阅')}</option>
            <option value="once">{tr('仅下一次')}</option>
            {r.id && <option value="off">{tr('关闭订阅')}</option>}
          </select>
        </Field>
        <Field label={tr('处理角色')}>
          <select
            value={r.role ?? 'watch'}
            onChange={(e) => update({ role: e.target.value as Rule['role'] })}
          >
            <Options choices={roles} />
          </select>
        </Field>
        <Field label={tr('订阅优先级')}>
          <select
            value={r.priority ?? 'normal'}
            onChange={(e) => update({ priority: e.target.value as Rule['priority'] })}
          >
            <Options choices={priorities} />
          </select>
        </Field>
      </div>
      <Field label={tr('职责摘要')} hint={tr('项目成员可见。请勿填写私聊内容或凭据。')}>
        <input
          value={r.purpose ?? ''}
          maxLength={400}
          onChange={(e) => update({ purpose: e.target.value })}
        />
      </Field>
      <label className="check">
        <input type="checkbox" checked={r.wake} onChange={(e) => update({ wake: e.target.checked })} />
        {tr('有匹配消息时唤醒')} {target?.name}
      </label>
      <section className="form">
        <MultiChoice
          label={tr('消息类型（不选则不限）')}
          options={categories}
          value={r.types}
          change={(types) => update({ types })}
        />
        <TagField value={r.tags} change={(tags) => update({ tags })} />
        <details
          open={
            !!(
              page.rule?.author ||
              page.rule?.needs?.length ||
              page.rule?.condition ||
              page.rule?.urgency ||
              page.rule?.importance
            )
          }
        >
          <summary>{tr('来源、重要程度与处理需求')}</summary>
          <div className="form">
            <div className="fields">
              <Field label={tr('来源')}>
                <select value={r.author ?? ''} onChange={(e) => update({ author: e.target.value })}>
                  <option value="">{tr('所有人')}</option>
                  <option value="user">{tr('仅我')}</option>
                  <Options choices={authors} />
                </select>
              </Field>
              {(
                [
                  ['importance', tr('最低重要程度'), importance],
                  ['urgency', tr('最低紧急程度'), urgency],
                  ['condition', tr('工作状态'), conditions],
                ] as const
              ).map(([k, label, labels]) => (
                <Field key={k} label={label}>
                  <select value={r[k] ?? ''} onChange={(e) => update({ [k]: e.target.value })}>
                    <option value="">{tr('不限')}</option>
                    <Options choices={labels} />
                  </select>
                </Field>
              ))}
            </div>
            <MultiChoice
              label={tr('处理需求')}
              options={needs}
              value={r.needs}
              change={(list) => update({ needs: list })}
            />
          </div>
        </details>
      </section>
      <section className="form">
        <h3>{tr('有效期')}</h3>
        <small>{tr('留空可长期订阅。多个结束条件中，最先满足的生效。')}</small>
        <div className="fields">
          <Field label={tr('截止时间（本地）')}>
            <input
              type="datetime-local"
              value={localTime(r.expiresAt)}
              onChange={(e) =>
                update({ expiresAt: e.target.value ? new Date(e.target.value).getTime() : undefined })
              }
            />
          </Field>
          <Field label={tr('事件解决时结束')}>
            <select value={r.eventId ?? ''} onChange={(e) => update({ eventId: e.target.value })}>
              <option value="">{tr('未设置')}</option>
              {r.eventId && !incidents.some((i) => i.id === r.eventId) && (
                <option value={r.eventId}>{tr('已关联事件')}</option>
              )}
              {incidents
                .filter((i) => i.state !== 'resolved' || r.eventId === i.id)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        {past && <small className="caution">{tr('请更新或清除已过期的时间。')}</small>}
        {Object.keys(taskChoices).length > 0 && (
          <details open={!!page.rule?.taskIds?.length}>
            <summary>
              {tr('跟随任务')} · {r.taskIds?.length ?? 0}
            </summary>
            <div className="board-tasks scroll">
              <MultiChoice
                label={tr('关联任务')}
                options={taskChoices}
                value={r.taskIds}
                change={(list) => update({ taskIds: list })}
              />
            </div>
            <select
              aria-label={tr('任务结束条件')}
              value={r.endOn ?? 'all'}
              onChange={(e) => update({ endOn: e.target.value as Rule['endOn'] })}
            >
              <option value="all">{tr('全部任务验收或取消时结束')}</option>
              <option value="any">{tr('任一任务验收或取消时结束')}</option>
            </select>
          </details>
        )}
        <Field label={tr('由 Bot 判断的结束条件')}>
          <input
            value={r.until ?? ''}
            placeholder={tr('例如论文确定创新点后结束')}
            maxLength={600}
            onChange={(e) => update({ until: e.target.value })}
          />
        </Field>
        <Field label={tr('处理指引')}>
          <textarea
            rows={2}
            value={r.instructions ?? ''}
            maxLength={2000}
            onChange={(e) => update({ instructions: e.target.value })}
          />
        </Field>
        {alternatives.length > 0 && (
          <details>
            <summary>
              {tr('可能相关的职责')} · {alternatives.length}
            </summary>
            {alternatives.map((v) => (
              <p key={v.id}>
                {memberName(home, v.memberId)} · {roles[v.role ?? 'watch']} · {ruleFilters(v)}
              </p>
            ))}
          </details>
        )}
        <small>{tr('手动设置后，此成员不能自行覆盖该订阅。')}</small>
      </section>
      <Footer busy={busy} disabled={!target || past || invalidTags(r.tags)} />
    </form>
  );
}

export function RulesList() {
  const { project, home, data, tasks, open, online, api, say } = useUI();
  const { busy, run } = useAction();
  const rules = data.board?.rules ?? [],
    bots = teamBots(home, project!).filter((m) => !m.departure);
  const [member, setMember] = useState(''),
    [category, setCategory] = useState(''),
    [q, query] = useState('');
  const [history, show] = useState(false),
    [batch, group] = useState(false),
    [ids, select] = useState<string[]>([]);
  const now = Date.now();
  const filtered = rules.filter(
    (r) =>
      activeRule(r, now) !== history &&
      (!member || r.memberId === member) &&
      (!category || !r.types.length || r.types.includes(category)) &&
      [r.purpose, memberName(home, r.memberId), ruleFilters(r), roles[r.role ?? 'watch']]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const editable = filtered.filter((r) => bots.some((bot) => bot.id === r.memberId));
  const selected = editable.filter((r) => ids.includes(r.id));
  async function save(list: Rule[], patch: Partial<Rule>) {
    let saved = 0;
    try {
      for (const rule of list) {
        const bot = bots.find((m) => m.id === rule.memberId);
        if (!bot) continue;
        await api.post('postBoard', subscriptionParams({ ...rule, ...patch }, bot.sessionId, project!.id));
        saved++;
        select((previous) => previous.filter((id) => id !== rule.id));
      }
    } finally {
      if (saved) say(tr('已更新 {0} 条订阅', saved));
    }
  }
  function apply(list: Rule[], patch: Partial<Rule>) {
    if (!batch && list.length === 1 && patch.mode === 'off' && list[0].owner === 'user') {
      void run(() => save(list, patch));
    } else
      open({
        kind: 'confirm',
        title: tr('调整订阅'),
        description: tr('更新 {0} 条订阅，修改后由你管理。', list.length),
        action: tr('确认'),
        onConfirm: () => save(list, patch),
      });
  }
  return (
    <>
      <div className="board-tools">
        <button
          className="link"
          onClick={() => {
            show(!history);
            group(false);
            select([]);
          }}
        >
          {history ? tr('有效订阅') : tr('历史订阅')}
        </button>
        <span className="fill" />
        {!history && (
          <button
            disabled={busy}
            onClick={() => {
              group(!batch);
              select([]);
            }}
          >
            {batch ? tr('取消') : tr('批量管理')}
          </button>
        )}
        <button
          className="link"
          disabled={!online || !bots.length}
          onClick={() => open({ kind: 'subscribe', memberId: member || undefined })}
        >
          <Plus size={15} />
          {tr('新建订阅')}
        </button>
      </div>
      <div className="board-filters">
        <select aria-label={tr('订阅成员')} value={member} onChange={(e) => setMember(e.target.value)}>
          <option value="">{tr('全部成员')}</option>
          <Options choices={membersMap(bots)} />
        </select>
        <select aria-label={tr('消息类型')} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{tr('全部类型')}</option>
          <Options choices={categories} />
        </select>
        <input
          value={q}
          type="search"
          aria-label={tr('搜索标签或职责')}
          placeholder={tr('搜索标签或职责')}
          onChange={(e) => query(e.target.value)}
        />
      </div>
      {batch && (
        <div className="board-tools">
          <label className="check">
            <input
              type="checkbox"
              disabled={!editable.length}
              checked={!!editable.length && selected.length === editable.length}
              onChange={(e) => select(e.target.checked ? editable.map((r) => r.id) : [])}
            />
            {tr('全选')} · {selected.length}
          </label>
          <button
            disabled={!online || busy || !selected.length}
            onClick={() => apply(selected, { wake: true })}
          >
            {tr('唤醒')}
          </button>
          <button
            disabled={!online || busy || !selected.length}
            onClick={() => apply(selected, { wake: false })}
          >
            {tr('仅记录')}
          </button>
          <button
            disabled={!online || busy || !selected.length}
            onClick={() => apply(selected, { mode: 'off' })}
          >
            {tr('停用')}
          </button>
        </div>
      )}
      {!filtered.length && (
        <Empty>
          {!rules.length
            ? tr('项目还没有订阅。可新建规则，或在对话中让 Bot 关注一类消息。')
            : tr('没有符合条件的订阅')}
        </Empty>
      )}
      {filtered.map((r) => {
        const m = bots.find((bot) => bot.id === r.memberId);
        const lifetime = [
          r.mode === 'once' && tr('仅下一次'),
          r.expiresAt && new Date(r.expiresAt).toLocaleString(),
          r.taskIds?.length &&
            (r.endOn === 'any' ? tr('任一任务结束') : tr('全部任务结束')) +
              ' · ' +
              r.taskIds
                .map((id) => tasks.find((t) => t.taskId === id)?.number)
                .filter(Boolean)
                .map((n) => 'T-' + n)
                .join(', '),
          r.eventId && (data.board?.incidents?.find((i) => i.id === r.eventId)?.title ?? tr('已关联事件')),
          r.until,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <article key={r.id} className="board-entry">
            <div className="row">
              {batch && (
                <input
                  type="checkbox"
                  aria-label={tr('选择订阅') + ' ' + memberName(home, r.memberId)}
                  disabled={!m}
                  checked={ids.includes(r.id)}
                  onChange={(e) =>
                    select(e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id))
                  }
                />
              )}
              {m && <Avatar member={m} size={26} />}
              <strong className="clip">{memberName(home, r.memberId)}</strong>
              <span className="accent">{roles[r.role ?? 'watch']}</span>
              <small>{priorities[r.priority ?? 'normal']}</small>
              <span className="fill" />
              {!batch && m && (
                <Icon
                  label={tr('编辑订阅')}
                  icon={Pencil}
                  disabled={!online || busy}
                  onClick={() => open({ kind: 'subscribe', rule: r })}
                />
              )}
            </div>
            {history && <small>{ended[r.reason ?? 'expired'] ?? r.reason}</small>}
            {r.purpose && <p>{r.purpose}</p>}
            <p>
              {r.author && memberName(home, r.author) + ' · '}
              {ruleFilters(r)}
            </p>
            <small>
              {r.owner === 'user' ? tr('手动设置') : tr('自主订阅')} · {r.wake ? tr('唤醒') : tr('仅记录')} ·{' '}
              {lifetime || tr('长期')}
            </small>
            {!history && !batch && m && (
              <button disabled={!online || busy} className="link" onClick={() => apply([r], { mode: 'off' })}>
                {tr('关闭订阅')}
              </button>
            )}
          </article>
        );
      })}
    </>
  );
}
