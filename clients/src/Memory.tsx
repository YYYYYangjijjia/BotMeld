import { tr, translated } from './locale.ts';
import { useState } from 'react';
import { BookOpen, ChevronDown, FolderOpen, MoonStar, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import type { Params, Results } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Empty, Field, Icon, Loading, Time } from './shared.tsx';
import './memory.css';

type Note = Results['memory']['items'][number];
type Dream = NonNullable<Results['memory']['dream']>;
type Candidate = Dream['pending'][number];
type Draft = { note?: Note; text: string; visibility: Note['visibility']; core?: boolean };

const status = translated({
  idle: '尚未整理',
  running: '整理中…',
  empty: '没有新的建议',
  review: '已整理',
  accepted: '已采纳决策',
  interrupted: '整理已中断',
  quota: '额度不足，已跳过',
  failed: '整理未完成，请检查 Codex 登录和用量',
});

function useLabels() {
  const { project, bot } = useUI();
  return {
    human: tr('仅自己可见'),
    scope: project
      ? tr('项目成员可检索')
      : bot?.scope.kind === 'private'
        ? tr('此助手和私有 Worker 可检索')
        : tr('仅此成员可检索'),
    grant: tr('项目成员和获授权的全局助手可检索'),
  };
}
function Visibility({
  value,
  change,
  disabled,
}: {
  value: Note['visibility'];
  change: (v: Note['visibility']) => void;
  disabled: boolean;
}) {
  const { project } = useUI();
  const labels = useLabels();
  return (
    <select
      aria-label={tr('检索范围')}
      value={value}
      disabled={disabled}
      onChange={(e) => change(e.target.value as Note['visibility'])}
    >
      <option value="human">{labels.human}</option>
      <option value="scope">{labels.scope}</option>
      {project && <option value="grant">{labels.grant}</option>}
    </select>
  );
}

function Suggestion({
  entry,
  disabled,
  save,
}: {
  entry: Candidate;
  disabled: boolean;
  save: (p: Params) => void;
}) {
  const [text, set] = useState(entry.text);
  const [visibility, select] = useState<Note['visibility']>('scope');
  const { project } = useUI();
  return (
    <article className="memory-candidate">
      <details>
        <summary>
          {project ? tr('共享板决策') : tr('你的消息')} · <Time at={entry.source.at} full /> · v
          {entry.source.version}
        </summary>
        <p className="plain">{entry.source.text}</p>
      </details>
      <textarea
        value={text}
        aria-label={tr('整理建议')}
        rows={3}
        maxLength={6000}
        disabled={disabled}
        onChange={(e) => set(e.target.value)}
      />
      <Visibility value={visibility} change={select} disabled={disabled} />
      <div className="wrap">
        <button
          className="link"
          disabled={disabled}
          onClick={() => save({ action: 'dismiss', candidateId: entry.id })}
        >
          {tr('忽略')}
        </button>
        <span className="fill" />
        <button
          className="primary"
          disabled={disabled || !text.trim()}
          onClick={() => save({ action: 'accept', candidateId: entry.id, text: text.trim(), visibility })}
        >
          {tr('采纳')}
        </button>
      </div>
    </article>
  );
}

function DreamReview({
  dream,
  disabled,
  save,
}: {
  dream: Dream;
  disabled: boolean;
  save: (p: Params) => void;
}) {
  const { project } = useUI();
  const running = dream.status === 'running';
  return (
    <details className="dreams">
      <summary>
        <MoonStar size={16} />
        <span>{tr('记忆整理')}</span>
        <small aria-live="polite">
          {dream.pending.length ? tr('{0} 条待核对', dream.pending.length) : status[dream.status]}
        </small>
        <ChevronDown size={14} />
      </summary>
      <small>
        {project ? tr('只检查共享板最新的人工决策。') : tr('只检查你直接发给此成员的近期短消息。')}{' '}
        {dream.unavailable ? tr('当前引擎暂不支持自动整理，仍可手动管理记忆。') : tr('使用服务器的 Codex 额度。采纳后可撤销。')}
      </small>
      <div className="wrap">
        <select
          aria-label={tr('自动整理')}
          value={dream.mode}
          disabled={disabled || (dream.unavailable && dream.mode === 'off')}
          onChange={(e) => save({ action: 'schedule', mode: e.target.value, revision: dream.revision })}
        >
          <option value="off">{tr('仅手动')}</option>
          <option value="review" disabled={dream.unavailable}>{tr('每天空闲时整理')}</option>
          {project && <option value="auto" disabled={dream.unavailable}>{tr('每天整理并采纳短决策')}</option>}
        </select>
        <button className="link" disabled={disabled || running || dream.unavailable} onClick={() => save({ action: 'dream' })}>
          {running ? tr('整理中…') : tr('立即整理')}
        </button>
      </div>
      <small>
        {dream.mode === 'auto'
          ? tr('仅自动采纳与原文相同的单行短决策，限项目内检索。其他建议仍需核对。')
          : tr('建议可先修改，采纳前不会进入检索结果。')}
      </small>
      {!!dream.at && (
        <small className="block">
          <Time at={dream.at} full /> · {status[dream.status]}
        </small>
      )}
      {dream.pending.map((entry) => (
        <Suggestion key={entry.id} entry={entry} disabled={disabled} save={save} />
      ))}
    </details>
  );
}

function SharedNotes() {
  const { api, client, data, bot, online, answer, focus } = useUI();
  const { run, busy } = useAction();
  const [projectId, select] = useState('');
  const projects = data.desk?.directory.projects ?? [];
  const project = projects.find((p) => p.id === projectId);
  const params = { botId: bot!.id, sharedProject: projectId };
  const read = () => api.call('memory', params);
  const shared = useRead('shared:' + JSON.stringify(params), read, true, !!project);
  const sid = bot!.sessionId;
  if (!projects.length || data.selected !== sid || answer) return null;
  const add = async (n: Note) => {
    const page = await read();
    const state = client.snapshot();
    if (
      state.selected !== sid ||
      state.scopeVersion !== data.scopeVersion ||
      state.status !== 'ready' ||
      page.epoch !== shared.value?.epoch ||
      !page.items.some((item) => item.id === n.id && item.version === n.version)
    )
      throw Error('stale_memory');
    const draft = state.drafts[sid];
    const excerpt =
      tr('「{0}」', project!.name) + ' · v' + n.version + '\n> ' + n.text.replaceAll('\n', '\n> ');
    const text = [draft?.text, excerpt].filter(Boolean).join('\n\n');
    if (text.length + (draft?.paste?.length ?? 0) + 2 > 128000) throw Error('invalid_text');
    client.draft(sid, text, draft?.quote, draft?.paste);
    focus();
  };
  return (
    <details
      className="dreams"
      onToggle={(e) => {
        if (!e.currentTarget.open) select('');
      }}
    >
      <summary>
        <FolderOpen size={16} />
        <span>{tr('引用项目记忆')}</span>
        <small>{tr('按需查看')}</small>
        <ChevronDown size={14} />
      </summary>
      <select
        aria-label={tr('选择授权项目')}
        value={projectId}
        onChange={(e) => select(e.target.value)}
        disabled={!online}
      >
        <option value="">{tr('选择授权项目')}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {project &&
        (shared.value ? (
          shared.value.items.length ? (
            shared.value.items.map((n) => (
              <article key={n.id}>
                <p className="plain">{n.text}</p>
                <div className="wrap">
                  <Time at={n.updatedAt} full />
                  <button
                    className="link"
                    disabled={!online || busy}
                    onClick={() => void run(() => add(n), tr('已引用到草稿'))}
                  >
                    {tr('引用到草稿')}
                  </button>
                </div>
              </article>
            ))
          ) : (
            <Empty>{tr('还没有分享给全局助手的记忆')}</Empty>
          )
        ) : (
          <Loading {...shared} />
        ))}
    </details>
  );
}

export function Memory() {
  const { project, bot, home, api, online, open } = useUI();
  const subject = project ? { projectId: project.id } : { botId: bot!.id };
  const enabled = home.memoryTools === true;
  const query = useRead(
    'memory:' + JSON.stringify(subject),
    () => api.call('memory', enabled ? { ...subject, details: '1' } : subject),
    true,
  );
  const { run, busy } = useAction();
  const [draft, edit] = useState<Draft>();
  const notes = query.value?.items;
  const dream = query.value?.dream;
  const budget = query.value?.coreBudget;
  const tooLong = draft?.core && budget && draft.text.trim().length > budget.length;
  const note = draft?.note;
  const changed =
    note && !notes?.some((r) => r.id === note.id && r.version === note.version && r.source?.valid !== false);
  const locked = busy || !online;
  const labels = useLabels();
  const save = async (p: Params) => {
    await api.post('saveMemory', { ...subject, ...p });
    query.retry();
  };
  return (
    <section className="group notes">
      <div className="section-title">
        <h3>
          <BookOpen size={16} />
          {project ? tr('项目记忆') : tr('成员记忆')}
        </h3>
        <button
          className="link"
          disabled={!!draft || locked}
          onClick={() => edit({ text: '', visibility: 'human' })}
        >
          <Plus size={14} />
          {tr('添加笔记')}
        </button>
      </div>
      <small>
        {enabled
          ? tr('默认仅自己可见。可为每条笔记设置检索范围。')
          : tr('手动记录，跨设备同步。不会自动加入模型上下文。')}
      </small>
      {draft && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (locked || changed || tooLong || !draft.text.trim()) return;
            void run(async () => {
              await save({
                text: draft.text.trim(),
                memoryId: note?.id,
                version: note?.version,
                visibility: enabled ? draft.visibility : undefined,
                core: enabled && budget ? !!draft.core : undefined,
              });
              edit(undefined);
            }, tr('笔记已保存'));
          }}
        >
          <Field label={note ? tr('编辑笔记') : tr('新笔记')}>
            <textarea
              rows={4}
              value={draft.text}
              required
              maxLength={6000}
              disabled={busy}
              onChange={(e) => edit({ ...draft, text: e.target.value })}
            />
          </Field>
          {enabled && (
            <Field label={tr('检索范围')}>
              <Visibility
                value={draft.visibility}
                disabled={busy}
                change={(visibility) => edit({ ...draft, visibility, core: visibility !== 'human' && draft.core })}
              />
            </Field>
          )}
          {enabled && budget && draft.visibility !== 'human' && (
            <div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={!!draft.core}
                  disabled={busy}
                  onChange={(e) => edit({ ...draft, core: e.target.checked })}
                />
                {tr('设为核心记忆')}
              </label>
              <small className={tooLong ? 'caution' : ''}>
                {project
                  ? tr('项目 Bot 在新会话和笔记更新后自动加载。')
                  : tr('仅此 Bot 在新会话和笔记更新后自动加载。')}
                {' '}{tr('最多 {0} 条，每条 {1} 字。', budget.count, budget.length)}
              </small>
            </div>
          )}
          {note?.source && note.version === 1 && <small>{tr('保存修改后无法一键撤销采纳。')}</small>}
          {changed && <small className="caution">{tr('该笔记已变更，请复制草稿后重新打开。')}</small>}
          <div className="row">
            <button type="button" className="link" onClick={() => edit(undefined)}>
              {tr('取消')}
            </button>
            <button className="primary" disabled={locked || changed || !!tooLong || !draft.text.trim()}>
              {tr('保存笔记')}
            </button>
          </div>
        </form>
      )}
      {enabled && !project && bot?.scope.kind === 'private' && <SharedNotes />}
      {dream && (
        <DreamReview dream={dream} disabled={locked || !!draft} save={(p) => void run(() => save(p))} />
      )}
      {!notes ? (
        <Loading {...query} />
      ) : !notes.length && !draft && !dream?.pending.length ? (
        <Empty>{tr('还没有笔记')}</Empty>
      ) : (
        notes.map((n) => (
          <article key={n.id}>
            {enabled &&
              (n.source?.valid === false ? (
                <small className="caution">{tr('来源已变更，已停止检索')}</small>
              ) : (
                <small>{n.core && <b>{tr('核心记忆')} · </b>}{labels[n.visibility]}</small>
              ))}
            <p className="plain">{n.text}</p>
            {n.source && (
              <small>
                {n.source.automatic ? tr('自动采纳') : tr('已采纳')} ·{' '}
                {project ? tr('共享板决策') : tr('你的消息')} · <Time at={n.source.at} /> · v
                {n.source.version}
              </small>
            )}
            <div className="row">
              <Time at={n.updatedAt} full />
              <span className="fill" />
              {n.source && n.version === 1 && (
                <Icon
                  icon={Undo2}
                  label={tr('撤销采纳')}
                  size={14}
                  disabled={!!draft || locked}
                  onClick={() =>
                    void run(
                      () => save({ action: 'undo', memoryId: n.id, version: n.version }),
                      tr('已撤销采纳'),
                    )
                  }
                />
              )}
              <Icon
                icon={Pencil}
                size={14}
                label={tr('编辑笔记')}
                disabled={!!draft || locked || n.source?.valid === false}
                onClick={() => edit({ note: n, text: n.text, visibility: n.visibility ?? 'human', core: n.core })}
              />
              <Icon
                icon={Trash2}
                size={14}
                label={tr('删除笔记')}
                disabled={!!draft || locked}
                onClick={() =>
                  open({
                    kind: 'confirm',
                    title: tr('删除笔记？'),
                    description: n.text,
                    action: tr('删除'),
                    danger: true,
                    onConfirm: () => save({ memoryId: n.id, version: n.version, remove: true }),
                  })
                }
              />
            </div>
          </article>
        ))
      )}
    </section>
  );
}
