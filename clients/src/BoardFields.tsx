import { splitTags, invalidTags } from './boardRules.ts';
import { useId, useState } from 'react';
import { useUI } from './context.ts';
import { tr, translated } from './locale.ts';
import { Field } from './shared.tsx';
import type { Attributes } from './api.ts';

export const categories = translated({
  message: '普通消息',
  progress: '工作进展',
  result: '成果',
  exception: '异常',
  risk: '风险',
  change: '需求变更',
  request: '协作请求',
  handoff: '工作交接',
  discussion: '讨论与建议',
  decision: '全队决定',
});
export const needs = translated({
  inform: '仅供知悉',
  feedback: '需要反馈',
  help: '需要协助',
  execute: '需要执行',
  review: '需要复核',
  decide: '需要决策',
  user: '需要用户介入',
});
export const conditions = translated({
  normal: '正常',
  blocked: '阻塞',
  waiting: '等待',
  restored: '已恢复',
  resolved: '已解决',
});
export const importance = translated({ normal: '普通', important: '重要', critical: '关键' });
export const urgency = translated({ normal: '常规', soon: '尽快', urgent: '紧急' });
export const roles = translated({ lead: '主责', assist: '协同', backup: '候补', watch: '关注' });
export const priorities = translated({ high: '高', normal: '普通', low: '低' });

export function Options({ choices, omit }: { choices: Record<string, string>; omit?: string }) {
  return Object.entries(choices).map(([value, label]) =>
    value === omit ? null : (
      <option key={value} value={value}>
        {label}
      </option>
    ),
  );
}

export function MultiChoice({
  label,
  options,
  value = [],
  change,
}: {
  label: string;
  options: Record<string, string>;
  value?: string[];
  change: (v: string[]) => void;
}) {
  return (
    <fieldset className="board-choice">
      <legend>{label}</legend>
      <div className="wrap">
        {Object.entries(options).map(([k, l]) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={value.includes(k)}
              onChange={(e) => change(e.target.checked ? [...value, k] : value.filter((id) => id !== k))}
            />
            {l}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function TagField({ value = [], change }: { value?: string[]; change: (tags: string[]) => void }) {
  const [text, set] = useState(value.join(', '));
  const options = useUI().data.board?.tags?.filter((t) => !t.archived) ?? [];
  const list = useId();
  function update(v: string) {
    set(v);
    change(splitTags(v));
  }
  return (
    <div>
      <Field label={tr('主题标签')} hint={tr('多个标签用逗号分隔')}>
        <input
          value={text}
          list={list}
          placeholder={tr('例如 GPU, 磁盘空间')}
          onChange={(e) => update(e.target.value)}
        />
        <datalist id={list}>
          {options.map((t) => (
            <option key={t.name} value={t.name} />
          ))}
        </datalist>
      </Field>
      {invalidTags(value) && (
        <small className="caution">{tr('最多 32 个标签，每个不超过 96 个字符。')}</small>
      )}
      <div className="board-tag-options">
        {options
          .filter((t) => !value.includes(t.name))
          .slice(0, 6)
          .map((t) => (
            <button
              key={t.name}
              type="button"
              aria-description={t.description}
              onClick={() => update([...value, t.name].join(', '))}
            >
              #{t.name}
            </button>
          ))}
      </div>
    </div>
  );
}

export function AttributeEditor({ value, change }: { value: Attributes; change: (a: Attributes) => void }) {
  const { tasks, project } = useUI();
  const projectTasks = tasks.filter((t) => t.scope.kind === 'project' && t.scope.id === project?.id);
  return (
    <div className="form board-fields">
      <div className="fields">
        {(
          [
            ['category', tr('消息类型'), categories],
            ['condition', tr('工作状态'), conditions],
            ['importance', tr('重要程度'), importance],
            ['urgency', tr('紧急程度'), urgency],
          ] as const
        ).map(([k, title, labels]) => (
          <Field key={k} label={title}>
            <select
              value={value[k] ?? ''}
              onChange={(e) => change({ ...value, [k]: e.target.value || undefined })}
            >
              <option value="">{tr('未设置')}</option>
              <Options choices={labels} omit="decision" />
            </select>
          </Field>
        ))}
      </div>
      <TagField
        value={value.tags}
        change={(tags) => change({ ...value, tags: tags.length ? tags : undefined })}
      />
      <MultiChoice
        label={tr('处理需求')}
        options={needs}
        value={value.needs}
        change={(v) => change({ ...value, needs: v.length ? (v as Attributes['needs']) : undefined })}
      />
      {(projectTasks.length > 0 || value.taskId) && (
        <Field label={tr('关联任务')}>
          <select
            value={value.taskId ?? ''}
            onChange={(e) => change({ ...value, taskId: e.target.value || undefined })}
          >
            <option value="">{tr('未设置')}</option>
            {value.taskId && !projectTasks.some((t) => t.taskId === value.taskId) && (
              <option value={value.taskId}>{tr('已关联任务')}</option>
            )}
            {projectTasks.map((t) => (
              <option key={t.taskId} value={t.taskId}>
                T-{t.number} · {t.title}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

export function AttributesLine({ attributes: a }: { attributes?: Attributes }) {
  const { tasks } = useUI();
  if (!a) return null;
  const task = a.taskId && tasks.find((t) => t.taskId === a.taskId);
  const labels = [
    a.category && categories[a.category],
    a.condition && conditions[a.condition],
    a.importance && importance[a.importance],
    a.urgency && urgency[a.urgency],
    ...(a.needs ?? []).map((n) => needs[n]),
    task && 'T-' + task.number,
  ].filter(Boolean);
  if (!labels.length && !a.tags?.length) return null;
  return (
    <div className="board-attributes">
      {labels.length > 0 && (
        <span className={a.urgency === 'urgent' || a.condition === 'blocked' ? 'caution' : ''}>
          {labels.join(' · ')}
        </span>
      )}
      {a.tags?.map((tag) => (
        <span className="accent" key={tag}>
          #{tag}
        </span>
      ))}
    </div>
  );
}
