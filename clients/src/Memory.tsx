import { tr, translated } from './locale.ts';
import { useState } from 'react';
import { BookOpen, ChevronDown, FolderOpen, MoonStar, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import type { Params, Results } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Empty, Field, Icon, Loading, Time } from './shared.tsx';
import { ModelPicker } from './Preferences.tsx';
import type { Choice } from './presets.ts';
import { MemberMemories, NoteInfo } from './MemberMemories.tsx';
import { memberAudience } from './memoryAudience.ts';
import './memory.css';

type Note = Results['memory']['items'][number];
type Dream = NonNullable<Results['memory']['dream']>;
type Candidate = Dream['pending'][number];
type Draft = { title?: string; tags?: string; note?: Note; text: string; visibility: Note['visibility']; core?: boolean };

const status = translated({
  idle: '尚未整理',
  running: '整理中…',
  empty: '没有新记忆',
  review: '已整理',
  accepted: '已自动保存',
  interrupted: '整理已中断',
  quota: '额度不足，已跳过',
  failed: '整理未完成，请检查 Codex 登录和用量',
});

function useLabels(worker: boolean | string = false) {
  const { project, bot, home } = useUI();
  return {
    human: tr('仅自己可见'),
    scope: typeof worker === 'string' ? memberAudience(home, home.members.find(m => m.id === worker))
      : worker ? tr('仅本次任务可检索') : project ? tr('项目成员可检索') : memberAudience(home, bot),
    grant: tr('项目成员和获授权的全局助手可检索'),
  };
}
function Visibility({
  worker,
  value,
  change,
  disabled,
}: {
  worker?: boolean | string;
  value: Note['visibility'];
  change: (v: Note['visibility']) => void;
  disabled: boolean;
}) {
  const { project } = useUI();
  const labels = useLabels(worker);
  return (
    <select
      aria-label={tr('检索范围')}
      value={value}
      disabled={disabled}
      onChange={(e) => change(e.target.value as Note['visibility'])}
    >
      <option value="human">{labels.human}</option>
      <option value="scope">{labels.scope}</option>
      {!worker && project && <option value="grant">{labels.grant}</option>}
    </select>
  );
}

function Suggestion({
  worker,
  entry,
  disabled,
  save,
}: {
  worker?: boolean;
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
          {!worker && project ? tr('共享板决策') : tr('你的消息')} · <Time at={entry.source.at} full /> · v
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
      <Visibility worker={worker} value={visibility} change={select} disabled={disabled} />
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

function OrganizerSettings({ settings, disabled, save }: {
  settings: Dream['organizer'];
  disabled: boolean;
  save: (p: Params) => void;
}) {
  const { data, client } = useUI();
  const [editing, edit] = useState(false);
  const [choice, setChoice] = useState<Choice>({ model: settings.model, effort: settings.effort });
  const [cross, share] = useState(settings.crossEngine);
  const engine = useRead('memory-selector', () => client.inspect(), false, editing);
  const label = settings.model ?? tr('跟随引擎');
  return <>
    <div className="wrap">
      <small className="fill">{tr('整理模型')} · Codex · {label} · {settings.effort ?? 'low'}</small>
      {data.account?.manage && (
        <button type="button" className="link" disabled={disabled} onClick={() => {
          setChoice({ model: settings.model, effort: settings.effort });
          share(settings.crossEngine);
          edit(!editing);
        }}>
          {editing ? tr('取消') : tr('更改整理模型')}
        </button>
      )}
    </div>
    {editing && (
      <div className="form">
        <small>{tr('适用于本服务器全部成员和项目，仅用于记忆整理。')}</small>
        {!engine.value ? <Loading {...engine} /> : !engine.value.signedIn ? <small>{tr('未登录')}</small> : <>
          <ModelPicker engine={engine.value} value={choice} change={setChoice} />
          <label className="setting">
            <span className="fill">{tr('允许 Codex 整理其他引擎的合格消息片段')}</span>
            <input type="checkbox" checked={cross} disabled={disabled} onChange={e => share(e.target.checked)} />
          </label>
          <button type="button" className="primary" disabled={disabled}
            onClick={() => save({ action: 'organizer', provider: settings.provider, model: choice.model,
              effort: choice.effort, crossEngine: cross, revision: settings.revision })}>
            {tr('保存整理设置')}
          </button>
        </>}
      </div>
    )}
  </>;
}

function DreamReview({
  worker,
  dream,
  disabled,
  save,
}: {
  worker?: boolean;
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
        {worker ? tr('只整理当前任务收到的人工补充。') : project ? tr('只检查共享板最新的人工决策。') : tr('只检查你直接发给此成员的近期短消息。')}{' '}
        {dream.unavailable ? tr('未启用跨引擎整理。') : tr('使用服务器的 Codex 额度。采纳后可撤销。')}
      </small>
      {dream.organizer && <OrganizerSettings key={dream.organizer.revision}
        settings={dream.organizer} disabled={disabled} save={save} />}
      {dream.usage && <small>
        <Time at={dream.usage.at} full /> · {dream.usage.model || 'Codex'} · {dream.usage.effort}
        {' · '}{tr('上次计量 · 新输入 {0} · 缓存 {1} · 输出 {2} tokens',
          dream.usage.fresh ?? '—', dream.usage.reads ?? '—', dream.usage.output)}
      </small>}
      <div className="wrap">
        <select
          aria-label={tr('自动整理')}
          value={dream.mode}
          disabled={disabled || (dream.unavailable && dream.mode === 'off')}
          onChange={(e) => save({ action: 'schedule', mode: e.target.value, revision: dream.revision })}
        >
          <option value="off">{tr('仅手动')}</option>
          {(!dream.organizer || dream.mode === 'review') &&
            <option value="review" disabled={dream.unavailable}>{tr('每天空闲时整理')}</option>}
          {(project || dream.organizer) && <option value="auto" disabled={dream.unavailable}>
            {dream.organizer ? tr('每天空闲时自动整理并保存') : tr('每天整理并采纳短决策')}
          </option>}
        </select>
        <button className="link" disabled={disabled || running || dream.unavailable} onClick={() => save({ action: 'dream' })}>
          {running ? tr('整理中…') : tr('立即整理')}
        </button>
      </div>
      <small>
        {dream.organizer && dream.mode === 'auto'
          ? tr('自动保存长期有效的内容，常用偏好和约定可自动设为核心记忆。可随时编辑或撤销。')
          : dream.mode === 'auto'
          ? tr('仅自动采纳与原文相同的单行短决策，限项目内检索。其他建议仍需核对。')
          : tr('建议可先修改，采纳前不会进入检索结果。')}
      </small>
      {!!dream.at && (
        <small className="block">
          <Time at={dream.at} full /> · {status[dream.status]}
        </small>
      )}
      {dream.pending.map((entry) => (
        <Suggestion worker={worker} key={entry.id} entry={entry} disabled={disabled} save={save} />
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
    client.draft(sid, text, draft?.quotes, draft?.paste);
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

export function Memory({ worker }: { worker?: { botId: string; taskId?: string } } = {}) {
  const { project: current, bot, home, api, online, open, data } = useUI();
  const project = worker ? undefined : current;
  const subject = worker ?? (project ? { projectId: project.id } : { botId: bot!.id });
  const enabled = home.memoryTools === true;
  const query = useRead(
    'memory:' + JSON.stringify(subject),
    () => api.call('memory', enabled ? { ...subject, details: '1' } : subject),
    project ? 'workspace' : true,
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
  const audience = worker && !worker.taskId ? worker.botId : !!worker;
  const labels = useLabels(audience);
  const save = async (p: Params) => {
    await api.post('saveMemory', { ...subject, ...p });
    query.retry();
  };
  const indexed = !!query.value?.memberIndex && !project && !worker?.taskId;
  const extra = <>
      {enabled && !worker && !project && bot?.scope.kind === 'private' && <SharedNotes />}
      {dream && (
        <DreamReview worker={!!worker} dream={dream} disabled={locked || !!draft} save={(p) => void run(() => save(p))} />
      )}
  </>;
  const render = (n: Note) => (
    <article key={n.id}>
      {enabled &&
        (n.source?.valid === false ? (
          <small className="caution">{tr('来源已变更，已停止检索')}</small>
        ) : (
          <small>{n.core && <b>{tr('核心记忆')} · </b>}{n.convention && <b>{tr('项目约定')} · </b>}{labels[n.visibility]}</small>
        ))}
      <p className="plain">{n.text}</p>
      {indexed && <NoteInfo note={n} />}
      {n.source && (
        <small>
          {n.source.automatic ? tr('自动采纳') : tr('已采纳')} ·{' '}
          {!worker && project ? tr('共享板决策') : tr('你的消息')} · <Time at={n.source.at} /> · v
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
          onClick={() => edit({ note: n, title: n.customTitle ? n.title : '', tags: n.tags, text: n.text, visibility: n.visibility ?? 'human', core: n.core })}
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
  );
  return (
    <section className="group notes">
      <div className="section-title">
        <h3>
          <BookOpen size={16} />
          {worker?.taskId ? tr('任务记忆') : project ? tr('项目记忆') : tr('成员记忆')}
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
      {project && data.account?.manage && home.dreamPolicy && (
        <button className="link" onClick={() => open({ kind: 'dreamPolicy', projectId: project.id })}>
          <MoonStar size={15} />{tr('批量管理记忆整理')}
        </button>
      )}
      {draft && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (locked || changed || tooLong || !draft.text.trim()) return;
            void run(async () => {
              await save({
                text: draft.text.trim(),
                ...(indexed && {title: draft.title?.trim() || '', tags: draft.tags?.trim() || ''}),
                memoryId: note?.id,
                version: note?.version,
                visibility: enabled ? draft.visibility : undefined,
                core: enabled && budget ? !!draft.core : undefined,
              });
              edit(undefined);
            }, tr('笔记已保存'));
          }}
        >
          {indexed && <Field label={tr('记忆标题')}>
            <input maxLength={48} value={draft.title ?? ''} placeholder={tr('留空时从正文提取')}
              disabled={busy} onChange={e => edit({...draft,title:e.target.value})}/>
          </Field>}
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
          {indexed && <Field label={tr('标签')}>
            <input maxLength={100} value={draft.tags ?? ''} placeholder={tr('最多 3 个，用逗号分隔')}
              disabled={busy} onChange={e => edit({...draft,tags:e.target.value})}/>
          </Field>}
          {enabled && (
            <Field label={tr('检索范围')}>
              <Visibility
                worker={audience} value={draft.visibility}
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
      {indexed && notes && notes.length ? (
        <MemberMemories key={worker?.botId ?? bot!.id} notes={notes} render={render} extra={extra} disabled={!!draft}/>
      ) : <>
        {extra}
        {!notes ? <Loading {...query} /> : !notes.length && !draft && !dream?.pending.length
          ? <Empty>{tr('还没有笔记')}</Empty> : notes.map(render)}
      </>}
    </section>
  );
}

type DreamPage = NonNullable<Results['memory']['dreamPolicy']>;
const modes = translated({
  auto: '自动整理并保存',
  review: '只生成建议',
  off: '仅手动',
  inherit: '跟随默认设置',
});

export function DreamPolicy({ projectId }: { projectId?: string }) {
  const { api, data, online, home } = useUI();
  const [scope, choose] = useState(projectId ?? '');
  const query = useRead('dream-policy:' + scope, () => api.call('memory', {
    details: 'policy', projectId: scope || undefined,
  }));
  const page = query.value?.dreamPolicy;
  const { run, busy } = useAction();
  const save = (params: Params) => void run(async () => {
    try {
      await api.post('saveMemory', params);
    } finally {
      query.retry();
    }
  }, tr('已更新整理设置'));
  const disabled = !online || busy || !data.account?.manage;
  const projects = home.projects;
  return <div className="form">
    <Field label={tr('整理范围')}>
      <select aria-label={tr('整理范围')} value={scope} disabled={busy} onChange={e => choose(e.target.value)}>
        <option value="">{tr('全局与所有项目')}</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </Field>
    {!page ? <Loading {...query} /> : <>
      <small>{tr('每天只检查新增材料，没有合格内容时不会调用模型。')}</small>
      <OrganizerSettings key={page.organizer.revision} settings={page.organizer} disabled={disabled} save={save} />
      <DreamBatch key={scope + page.version} page={page} disabled={disabled}
        save={p => save({ ...p, projectId: scope || undefined, version: page.version, action: 'batchSchedule' })} />
    </>}
  </div>;
}

function DreamBatch({ page, disabled, save }: {
  page: DreamPage; disabled: boolean; save: (p: Params) => void;
}) {
  const { open, home } = useUI();
  const [selected, select] = useState<string[]>([]);
  const [filter, search] = useState('');
  const [mode, change] = useState<keyof typeof modes>('auto');
  const [setDefault, toggle] = useState(false);
  const names = new Map(home.projects.map(p => [p.id, p.name]));
  const rows = page.rows.filter(r => r.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className="dream-batch">
    <div className="wrap">
      <b className="fill">{tr('范围默认值')} · {modes[page.defaultMode]}</b>
      {page.inherited && <small>{tr('沿用默认值')}</small>}
    </div>
    <Field label={tr('整理方式')}>
      <select value={mode} disabled={disabled} onChange={e => change(e.target.value as keyof typeof modes)}>
        {Object.entries(modes).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </Field>
    <label className="setting"><span className="fill">{tr('更新此范围的默认值，影响新成员和沿用默认值的成员')}</span>
      <input type="checkbox" checked={setDefault} disabled={disabled} onChange={e => toggle(e.target.checked)} />
    </label>
    <input type="search" aria-label={tr('按名称筛选')} placeholder={tr('按名称筛选')}
      value={filter} onChange={e => search(e.target.value)} />
    <div className="wrap">
      <button className="link" disabled={disabled || !rows.length} onClick={() =>
        select([...new Set([...selected, ...rows.map(r => r.scope)])])}>{tr('全选匹配项')}</button>
      <button className="link" disabled={disabled || !selected.length} onClick={() => select([])}>{tr('清空已选')}</button>
      <span className="fill" />
      <button className="primary" disabled={disabled || (!setDefault && !selected.length)}
        onClick={() => save({ scopes: selected, mode, setDefault })}>
        {selected.length ? tr('应用到所选项 ({0})', selected.length) : tr('保存默认值')}
      </button>
    </div>
    {!rows.length && <Empty>{tr('尚无匹配项')}</Empty>}
    {rows.map(r => <div className="row" key={r.scope}>
      <label className="row fill">
        <input type="checkbox" checked={selected.includes(r.scope)} disabled={disabled}
          onChange={e => select(e.target.checked ? [...selected, r.scope] : selected.filter(s => s !== r.scope))} />
        <span className="fill">{r.name}
          <small className="block">{r.kind === 'project' ? tr('项目记忆') : [r.kind === 'worker' ? 'Worker' : 'Bot',
             r.projectId && names.get(r.projectId)].filter(Boolean).join(' · ')}
            {' · '}{modes[r.mode]}{r.inherited && ' · ' + tr('沿用默认值')}</small>
          {r.unavailable && <small>{tr('未启用跨引擎整理。')}</small>}
        </span>
      </label>
      {r.kind === 'worker' && r.taskId && <button className="link" disabled={disabled}
        onClick={() => open({ kind: 'workerNotes', botId: r.scope.slice('worker:'.length), taskId: r.taskId! })}>
        {tr('当前任务笔记')}
      </button>}
    </div>)}
  </section>;
}
