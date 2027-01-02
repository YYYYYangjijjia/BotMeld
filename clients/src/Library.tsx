import { useEffect, useState } from 'react';
import { BookOpen, FolderLock, Plus, RefreshCw } from 'lucide-react';
import type { LibraryResult } from '../../server/src/library.ts';
import { providerName } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { locale, tr, translated } from './locale.ts';
import { CopyButton, Field, Icon, Loading, Row } from './shared.tsx';
import './library.css';
import { authorText, extensionOrigin } from './ExtensionPackages.tsx';

type Target = { memberId?: string; projectId?: string; skillId?: string };
type Detail = Extract<LibraryResult, { kind: 'detail' }>;
type Skill = Detail['skill'];
const engines = ['codex', 'claude', 'antigravity'] as const;
const scopes = translated({ global: '全局技能', project: '项目技能', bot: 'Bot 技能' });
const visibility = translated({
  private: '仅限所属 Bot',
  discoverable: '可发现，可委派',
  shared: '可直接读取',
});
const statuses = translated({
  unverified: '可按需读取 · 未验证执行',
  native: '原生目录 · 未验证加载',
  disabled: '已停用',
  incompatible: '引擎不兼容',
  missing: '缺少依赖',
  delegate: '需委派给所属 Bot',
  deleted: '已删除技能',
});
const split = (s: string) =>
  s
    .split(/[,，\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
const caption = (skill: Skill) =>
  [
    extensionOrigin(skill.origin),
    skill.scope === 'global' ? scopes.global : skill.ownerName,
    statuses[skill.status],
    skill.missing?.join(', '),
    skill.engines.map((e) => providerName(e)).join(' / '),
    skill.updatedAt ? new Date(skill.updatedAt).toLocaleDateString(locale()) : 'v' + skill.version,
  ]
    .filter(Boolean)
    .join(' · ');

export function LibraryPanel({ memberId, projectId, skillId }: Target) {
  const { api, home, online } = useUI();
  const [selected, select] = useState(skillId);
  const [text, edit] = useState('');
  const [query, search] = useState('');
  const [filter, set] = useState<Record<string, string>>({});
  const [offset, page] = useState(0);
  const [refresh, reload] = useState(0);
  const member = home.members.find((m) => m.id === memberId);
  useEffect(() => {
    const timer = setTimeout(() => {
      search(text.trim());
      page(0);
    }, 240);
    return () => clearTimeout(timer);
  }, [text]);
  const target = { memberId, projectId };
  const params = { action: 'list', ...target, query, offset, ...filter };
  const { value, error, retry } = useRead(
    'library:' + JSON.stringify(params) + refresh,
    () => api.post('library', params),
    false,
    !selected,
  );
  const back = () => {
    select(undefined);
    reload(refresh + 1);
  };
  if (selected)
    return (
      <section className="library">
        <button className="link" onClick={back}>
          ← {tr('返回技能列表')}
        </button>
        {selected === 'new' ? (
          <Editor key="new" target={target} done={back} />
        ) : (
          <ReadSkill key={selected} skillId={selected} target={target} done={back} />
        )}
      </section>
    );
  const facet = (key: string, label: string, options: Record<string, string>) => (
    <select
      aria-label={label}
      value={filter[key] ?? ''}
      onChange={(e) => {
        const next = { ...filter };
        if (e.target.value) next[key] = e.target.value;
        else delete next[key];
        set(next);
        page(0);
      }}
    >
      <option value="">{label}</option>
      {Object.entries(options).map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
  return (
    <section className="library">
      <div className="row">
        <input
          type="search"
          value={text}
          placeholder={tr('搜索名称、描述或关键词')}
          aria-label={tr('搜索')}
          onChange={(e) => edit(e.target.value)}
          maxLength={180}
        />
        <Icon label={tr('刷新技能索引')} icon={RefreshCw} onClick={retry} disabled={!online} />
        {member?.role !== 'worker' && (
          <button className="primary" disabled={!online} onClick={() => select('new')}>
            <Plus size={15} />
            {tr('新建技能')}
          </button>
        )}
      </div>
      <div className="library-filters">
        {facet('scope', tr('全部归属'), scopes)}
        {facet('source', tr('全部来源'), { builtin: tr('内置'), managed: 'BotMeld', native: tr('原生 Skills') })}
        {facet('engine', tr('适用引擎'), Object.fromEntries(engines.map((e) => [e, providerName(e)])))}
        {facet('status', tr('技能状态'), statuses)}
      </div>
      <small>
        {member ? member.name + ' · ' + providerName(member.provider) : tr('依赖检查以成员的实际权限为准。')}
      </small>
      {error || value?.kind !== 'list' ? (
        <Loading error={error} retry={retry} />
      ) : (
        <>
          {!!value.skipped && <small className="caution">{tr('部分原生目录或文件未能读取。')}</small>}
          <div className="library-list">
            {value.items.map((skill) => (
              <Row
                key={skill.skillId}
                icon={skill.source === 'native' ? FolderLock : BookOpen}
                titleText={skill.name}
                detail={
                  <>
                    {skill.description}
                    <br />
                    {caption(skill)}
                  </>
                }
                onClick={() => select(skill.skillId)}
              />
            ))}
            {!value.items.length && <small>{tr('没有符合条件的技能')}</small>}
          </div>
          {(offset > 0 || value.more) && (
            <div className="wrap">
              <button className="secondary" disabled={!offset} onClick={() => page(offset - 40)}>
                {tr('上一页')}
              </button>
              <button className="secondary" disabled={!value.more} onClick={() => page(offset + 40)}>
                {tr('下一页')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function ReadSkill({ skillId, target, done }: { skillId: string; target: Target; done: () => void }) {
  const [copy, setCopy] = useState(false);
  const { api } = useUI();
  const { value, error, retry } = useRead('library:read:' + skillId, () =>
    api.post('library', { action: 'read', skillId }),
  );
  if (error || !value || value.kind !== 'detail') return <Loading error={error} retry={retry} />;
  const skill = value.skill;
  if (copy && skill.origin === 'builtin')
    return <Editor key={skill.version} target={target} detail={value} done={done} />;
  return (
    <>
      <div>
        <h3>{skill.name}</h3>
        <small>{caption(skill)}</small>
        <div className="row">
          <code>{skillId}</code>
          <CopyButton text={skillId} />
        </div>
      </div>
      {skill.origin === 'builtin' ? (
        <>
          {value.body && (
            <button className="secondary" onClick={() => setCopy(true)}>{tr('定制副本')}</button>
          )}
          <pre>{value.content}</pre>
        </>
      ) : skill.source === 'native' ? (
        <>
          <small>{tr('原生内容由引擎管理。此处仅展示只读文件。')}</small>
          <code>{skill.nativeFolder}/SKILL.md</code>
          <pre>{value.content}</pre>
        </>
      ) : (
        <Editor key={skill.version} target={{}} detail={value} done={done} />
      )}
    </>
  );
}

function Editor({ target, detail, done }: { target: Target; detail?: Detail; done: () => void }) {
  const { api, home, online } = useUI();
  const { busy, run } = useAction();
  const template = detail?.skill.origin === 'builtin' ? detail.skill : undefined;
  const skill = template ? undefined : detail?.skill;
  const members = home.members.filter(
    (m) => m.role === 'bot' && !m.quick && !m.archived && !m.departure && !m.direct,
  );
  const owner = members.find((m) => m.id === target.memberId);
  const [scope, setScope] = useState<Skill['scope']>(
    skill?.scope ?? (target.projectId ? 'project' : owner ? 'bot' : 'global'),
  );
  const [ownerId, setOwner] = useState(
    skill?.ownerId ?? target.projectId ?? owner?.globalId ?? owner?.id ?? 'global',
  );
  const [maintainer, assign] = useState(skill?.maintainer ?? 'human');
  const [access, setAccess] = useState(skill?.visibility ?? (owner?.globalId ? 'private' : 'discoverable'));
  const [shareWith, share] = useState(skill?.shareWith ?? []);
  const [files, attach] = useState(detail?.files ?? []);
  const [confirm, ask] = useState<'delete' | 'update' | 'undo'>();
  const [compatible, adjust] = useState(skill?.engines ?? [...engines]);
  const [restricted, limit] = useState(!!skill?.shareWith?.length);
  const bots = members.filter((m) => !m.globalId);
  const bot = bots.find((m) => m.id === ownerId);
  const peers = members.filter(
    (m) =>
      m.id !== ownerId &&
      m.scope.kind === bot?.scope.kind &&
      (m.scope.kind === 'private' || m.scope.id === bot.scope.id),
  );
  const options = scope === 'bot' ? bots : home.projects;
  const isShared = scope === 'bot' && access !== 'private';
  const selected = isShared && restricted ? shareWith : [];
  const expanded =
    skill &&
    (maintainer !== skill.maintainer ||
      scope !== skill.scope ||
      ownerId !== skill.ownerId ||
      (isShared && (access !== skill.visibility || selected.join() !== skill.shareWith?.join())));
  const disabled =
    !online || busy || !compatible.length || !ownerId || (isShared && restricted && !selected.length);
  const change = (action: string, payload = {}) =>
    run(async () => {
      await api.post('library', { action, skillId: detail?.skill.skillId, version: detail?.skill.version, ...payload });
      done();
    }, tr('技能库已更新'));
  const choose = (id: string) => {
    setOwner(id);
    share([]);
    limit(false);
    ask(undefined);
  };
  const who = (id?: string) => members.find((m) => m.id === id)?.name ?? id;
  const deleted = skill?.status === 'deleted';
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || deleted) return;
        if (expanded && confirm !== 'update') return ask('update');
        const form = new FormData(event.currentTarget);
        const items = (name: string) => split(String(form.get(name) ?? ''));
        void change(detail ? 'update' : 'create', {
          scope,
          ownerId,
          visibility: scope === 'bot' ? access : 'shared',
          shareWith: selected,
          engines: compatible,
          name: form.get('name'),
          description: form.get('description'),
          body: form.get('body'),
          ...(skill && skill.maintainer !== maintainer && { maintainer }),
          enabled: form.has('enabled'),
          keywords: items('keywords'),
          refs: items('refs'),
          requires: items('requires'),
          files,
        });
      }}
    >
      {skill && (
        <small>
          v{skill.version} · {tr('创建者与维护者')} {who(skill.creator)} / {who(skill.maintainer)} ·{' '}
          {new Date(skill.updatedAt).toLocaleString(locale())}
          {skill.packageName && (
            <>
              <br />
              <code>{skill.packageName}</code>
            </>
          )}
          {skill.author && (
            <>
              <br />
              {tr('创建记录')} · {authorText(skill.author)}
            </>
          )}
          {skill.version > 1 && skill.editedBy && (
            <>
              <br />
              {tr('修改记录')} · {authorText(skill.editedBy)}
            </>
          )}
        </small>
      )}
      {!deleted && (
        <>
          <div className="fields">
            {skill && (
              <Field label={tr('指定维护者')}>
                <select
                  value={maintainer}
                  onChange={(e) => {
                    assign(e.target.value);
                    ask(undefined);
                  }}
                >
                  <option value="human">{tr('管理员维护')}</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={tr('归属范围')}>
              <select
                value={scope}
                onChange={(e) => {
                  const next = e.target.value as Skill['scope'];
                  setScope(next);
                  choose(
                    next === 'bot'
                      ? (bots[0]?.id ?? '')
                      : next === 'project'
                        ? (home.projects[0]?.id ?? '')
                        : 'global',
                  );
                  setAccess('private');
                }}
              >
                {Object.entries(scopes).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            {scope !== 'global' && (
              <Field label={tr('所属对象')}>
                <select required value={ownerId} onChange={(e) => choose(e.target.value)}>
                  {options.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {scope === 'bot' && (
            <section>
              <Field label={tr('可见与使用范围')}>
                <select
                  value={access}
                  onChange={(e) => {
                    setAccess(e.target.value as typeof access);
                    ask(undefined);
                  }}
                >
                  {Object.entries(visibility).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              {isShared && (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={restricted}
                      onChange={(e) => {
                        limit(e.target.checked);
                        ask(undefined);
                      }}
                    />
                    {tr('仅向所选协作成员开放')}
                  </label>
                  {restricted && (
                    <div className="wrap">
                      {peers.map((m) => (
                        <label key={m.id} className="check">
                          <input
                            type="checkbox"
                            checked={shareWith.includes(m.id)}
                            onChange={(e) => {
                              share(
                                e.target.checked
                                  ? [...shareWith, m.id]
                                  : shareWith.filter((id) => id !== m.id),
                              );
                              ask(undefined);
                            }}
                          />
                          {m.name}
                        </label>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          <Field label={tr('名称')} hint={tr('使用小写字母、数字和连字符。')}>
            <input
              required
              name="name"
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              maxLength={64}
              defaultValue={template ? template.name.slice(0, 54).replace(/-$/, '') + '-custom' : skill?.name}
              placeholder="paper-review"
            />
          </Field>
          <Field label={tr('简短功能描述')}>
            <input name="description" required maxLength={1024} defaultValue={detail?.skill.description} />
          </Field>
          <Field
            label={tr('使用方法')}
            hint={tr('仅填写 SKILL.md 正文。不要写入凭据。技能不会授予任何服务或文件权限。')}
          >
            <textarea required name="body" rows={7} maxLength={32000} defaultValue={detail?.body} />
          </Field>
          <fieldset>
            <legend>{tr('适用引擎')}</legend>
            {engines.map((engine) => (
              <label className="check" key={engine}>
                <input
                  type="checkbox"
                  checked={compatible.includes(engine)}
                  onChange={(e) =>
                    adjust(
                      e.target.checked ? [...compatible, engine] : compatible.filter((k) => k !== engine),
                    )
                  }
                />
                {providerName(engine)}
              </label>
            ))}
          </fieldset>
          <details open={!!(files.length || skill?.requires?.length || skill?.refs?.length)}>
            <summary>{tr('关键词、依赖、引用和附属文件')}</summary>
            <div className="form">
              <Field label={tr('关键词')}>
                <input name="keywords" defaultValue={skill?.keywords?.join(', ')} />
              </Field>
              <Field label={tr('所需工具')} hint={tr('填写工具名或 serviceId:name，多个值以逗号分隔。')}>
                <input name="requires" defaultValue={skill?.requires?.join(', ')} />
              </Field>
              <Field label={tr('引用技能 ID')} hint={tr('从技能详情复制 ID，多个值以逗号分隔。')}>
                <input name="refs" defaultValue={skill?.refs?.join(', ')} />
              </Field>
              {files.map((file, index) => (
                <div key={index} className="library-file">
                  <div className="row">
                    <input
                      required
                      aria-label={tr('附属文件路径')}
                      placeholder="references/example.md"
                      value={file.path}
                      onChange={(e) =>
                        attach(files.map((f, i) => (i === index ? { ...f, path: e.target.value } : f)))
                      }
                    />
                    <button
                      type="button"
                      className="danger"
                      onClick={() => attach(files.filter((_, i) => i !== index))}
                    >
                      {tr('移除')}
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    aria-label={tr('附属文件内容')}
                    maxLength={96000}
                    value={file.text}
                    onChange={(e) =>
                      attach(files.map((f, i) => (i === index ? { ...f, text: e.target.value } : f)))
                    }
                  />
                </div>
              ))}
              <button
                className="secondary"
                type="button"
                disabled={files.length >= 64}
                onClick={() => attach([...files, { path: '', text: '' }])}
              >
                {tr('添加文本文件')}
              </button>
              <small>{tr('支持 references/、scripts/、assets/ 和 subskills/。最多 64 个文本附件，共 256 KiB。安装时不执行脚本。')}</small>
            </div>
          </details>
          <label className="check">
            <input type="checkbox" name="enabled" defaultChecked={skill?.enabled ?? true} />
            {tr('启用')}
          </label>
        </>
      )}
      {confirm && (
        <div className="notice">
          <span>
            {confirm === 'delete'
              ? tr('确认删除技能并停止提供内容？')
              : confirm === 'undo'
                ? tr('恢复上个版本的内容和共享范围？首次创建将被撤销。')
                : tr('请确认新的归属和共享范围。获准成员可能可以读取全部正文及附属文件。')}
          </span>
          <button type="button" className="link" onClick={() => ask(undefined)}>
            {tr('取消')}
          </button>
          {confirm !== 'update' && (
            <button
              type="button"
              className="secondary"
              disabled={busy || !online}
              onClick={() => change(confirm)}
            >
              {tr('确认修改')}
            </button>
          )}
        </div>
      )}
      <footer className="actions">
        {skill && !deleted && (
          <button className="danger push" type="button" onClick={() => ask('delete')}>
            {tr('删除')}
          </button>
        )}
        {skill && (
          <button className="secondary" type="button" onClick={() => ask('undo')}>
            {tr('撤销上次变更')}
          </button>
        )}
        {!deleted && (
          <button className="primary" disabled={disabled} type="submit">
            {template ? tr('保存副本') : confirm === 'update' ? tr('确认修改') : tr('保存')}
          </button>
        )}
      </footer>
    </form>
  );
}
