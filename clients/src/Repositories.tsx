import { tr } from './locale.ts';
import { useState } from 'react';
import { ArrowUp, Star, Folder, FolderGit2, GitBranch, RefreshCw, Search, RotateCcw } from 'lucide-react';
import type { Project, Results } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import './repositories.css';

export type Preview = Extract<Results['repositories'], { kind: 'preview' }>;
type List = Extract<Results['repositories'], { kind: 'list' }>;

type Locations = Extract<Results['repositories'], { kind: 'locations' }>;
export type FolderBinding = {
  project: Project;
  role: 'main' | 'extra';
  revision: string;
  previous?: string;
  refresh: () => void;
};

export function DirectoryPicker({ binding, onFolder }: { binding?: FolderBinding; onFolder?: (folder: {key:string; path:string}) => void }) {
  const { api, open, online, home } = useUI();
  const [preview, select] = useState<string>();
  const { run, busy } = useAction();
  const [target, setTarget] = useState<{ path?: string; offsets: number[] }>({ offsets: [0] });
  const [editing, edit] = useState<string>();
  const [filter, search] = useState('');
  const request = { kind: 'browse', path: target.path, offset: target.offsets.at(-1) };
  const read = useRead('directory:' + JSON.stringify(request), async () => {
    const response = await api.call('repositories', request);
    if (response.kind !== 'browse') throw Error('invalid_repository');
    return response;
  });
  const result = read.value;
  const folder = result?.folder;
  const path = folder?.path ?? target.path ?? '';
  const current = editing ?? path;
  const locked = busy || !online;
  const favorite = result?.favorites.includes(path);
  const navigate = (path?: string, offsets = [0]) => {
    edit(undefined);
    search('');
    if (target.path === path && target.offsets.at(-1) === offsets.at(-1)) read.retry();
    setTarget({ path, offsets });
  };
  const share = () => {
    if (!folder?.share) return;
    const enabled = folder.share === 'add';
    const action = enabled ? tr('开放给管理设备') : tr('取消开放');
    open({
      kind: 'confirm',
      title: action,
      action,
      danger: true,
      description: enabled
        ? tr('管理设备可以浏览「{0}」并接入下级目录。不会自动创建项目或授权 Bot 写入。', path)
        : tr('停止通过「{0}」授权浏览。仅依赖此位置的已接入项目也将无法访问目录。其他授权不变。', path),
      onConfirm: async () => {
        await api.call('repositories', {
          kind: 'shareRoot',
          path,
          key: folder.key,
          enabled,
          confirmed: true,
        });
        read.retry();
      },
    });
  };
  if (preview && binding)
    return <ReviewBinding binding={binding} folderKey={preview} cancel={() => select(undefined)} />;
  const visible = folder?.items.filter((name) => name.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div className="form repo-browser">
      <div className="row">
        <h3 className="fill clip">{binding?.project.name ?? tr('服务器目录')}</h3>
        <Icon icon={RefreshCw} label={tr('刷新目录状态')} onClick={read.retry} disabled={locked} />
      </div>
      {!binding && !onFolder && home.projectDirectories && <RemovedProjects />}
      <section className="repo-toolbar">
        <div className="row">
          <select
            aria-label={tr('切换位置')}
            disabled={locked}
            value=""
            onChange={(e) => navigate(e.target.value)}
          >
            <option value="" disabled>
              {tr('切换位置')}
            </option>
            {result?.owner && <option value="/">{tr('服务器根目录')} /</option>}
            {result &&
              (
                [
                  [tr('已开放目录'), result.roots],
                  [tr('收藏目录'), result.favorites],
                  [tr('最近访问'), result.recent],
                ] as const
              ).map(
                ([name, paths]) =>
                  paths.length > 0 && (
                    <optgroup key={name} label={name}>
                      {paths.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </optgroup>
                  ),
              )}
          </select>
          <Icon
            icon={ArrowUp}
            label={tr('上一级目录')}
            disabled={locked || !folder?.parent}
            onClick={() => navigate(folder?.parent)}
          />
          <Icon
            icon={Star}
            label={favorite ? tr('取消收藏') : tr('收藏此目录')}
            aria-pressed={!!favorite}
            disabled={locked || !folder}
            onClick={() =>
              run(async () => {
                await api.call('repositories', { kind: 'favorite', path, enabled: !favorite });
                read.retry();
              })
            }
          />
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (current.trim()) navigate(current.trim());
          }}
        >
          <input
            type="text"
            aria-label={tr('服务器绝对路径')}
            placeholder={tr('粘贴服务器绝对路径')}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={current}
            onChange={(e) => edit(e.target.value)}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && editing !== undefined) {
                e.preventDefault();
                edit(undefined);
              }
            }}
          />
          <button className="secondary" disabled={locked || !current.trim()}>
            {tr('前往目录')}
          </button>
        </form>
        {folder && editing !== undefined && editing !== path && (
          <small className="repo-location">{tr('当前目录为 {0}', path)}</small>
        )}
        {folder && !folder.key && <small>{onFolder ? tr('此位置仅供浏览，请进入下级目录。') : tr('此位置仅供浏览，请进入项目所在的子目录。')}</small>}
        {folder?.key && (
          <div className="row repo-actions">
            <button
              className="primary"
              disabled={locked || current !== path}
              onClick={() => onFolder ? onFolder({key: folder.key!,path}) : binding ? select(folder.key) : open({ kind: 'repositories', folderKey: folder.key })}
            >
              {onFolder ? tr('选择此目录') : !binding && folder.existing ? tr('打开已有项目') : tr('只读预览此目录')}
            </button>
            {!onFolder && folder.share && (
              <button className="link" disabled={locked || current !== path} onClick={share}>
                {folder.share === 'add' ? tr('开放给管理设备') : tr('取消开放')}
              </button>
            )}
          </div>
        )}
      </section>
      {read.error ? (
        <>
          <Loading error={read.error} retry={read.retry} />
          <button className="secondary" onClick={() => navigate()}>
            {tr('返回默认位置')}
          </button>
        </>
      ) : !result ? (
        <Loading />
      ) : !folder ? (
        <Empty>{tr('暂无已开放的目录。请在最高权限电脑上开放项目位置。')}</Empty>
      ) : (
        <>
          <div className="search-bar">
            <Search size={16} />
            <input
              type="search"
              aria-label={tr('筛选服务器目录')}
              placeholder={tr('按目录名筛选')}
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <section className="repo-entries" key={path + ':' + folder.offset}>
            {visible?.map((name) => (
              <Row
                icon={Folder}
                key={name}
                titleText={name}
                onClick={() => navigate((path === '/' ? '' : path) + '/' + name)}
                disabled={locked}
              />
            ))}
            {!visible?.length && <Empty>{filter ? tr('没有匹配的目录') : tr('没有子目录')}</Empty>}
          </section>
          {(folder.offset > 0 || folder.next !== undefined) && (
            <div className="row">
              <button disabled={!folder.offset} onClick={() => navigate(path, target.offsets.slice(0, -1))}>
                {tr('上一页')}
              </button>
              <span className="fill" />
              <button
                disabled={folder.next === undefined}
                onClick={() => navigate(path, [...target.offsets, folder.next!])}
              >
                {tr('下一页')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Picker({ list }: { list: List }) {
  const { open, go } = useUI();
  const [query, search] = useState('');
  const items = list.items.filter((entry) => entry.name.toLowerCase().includes(query.trim().toLowerCase()));
  if (!list.configured)
    return <Empty>{tr("服务器尚未开放项目目录。请管理员配置 BOTMELD_PROJECT_ROOTS 后重试。")}</Empty>;
  return (
    <>
      <div className="search-bar">
        <Search size={16} />
        <input
          type="search"
          aria-label={tr("筛选服务器目录")}
          placeholder={tr("按目录名筛选")}
          value={query}
          onChange={(event) => search(event.target.value)}
        />
      </div>
      <section>
        <small>{tr("先只读核对所选目录。确认接入后，项目成员才会使用它。")}</small>
        {items.map(({ key, name, parent, existing }) => (
          <Row
            key={key}
            icon={existing ? FolderGit2 : Folder}
            titleText={name}
            detail={parent}
            tail={<small className="accent">{existing ? tr('打开项目') : tr('只读核对')}</small>}
            onClick={() =>
              existing ? go(existing.sessionId, 'overview') : open({ kind: 'repositories', folderKey: key })
            }
          />
        ))}
        {!items.length && <Empty>{query ? tr('没有匹配的目录') : tr('未找到可接入的目录')}</Empty>}
        {list.limited && <small>{tr("目录过多，当前只显示部分结果。")}</small>}
      </section>
    </>
  );
}

function Summary({ preview: p }: { preview: Preview }) {
  const { git, files } = p;
  return (
    <>
      <section className="repo-info">
        <div className="row">
          <FolderGit2 size={20} />
          <strong className="fill">{p.external ? p.folder : tr('BotMeld 托管目录')}</strong>
          <small>{p.projectId ? (p.writable ? tr('可读写') : tr('只读')) : tr('仅预览')}</small>
        </div>
        {p.selectedPath && <code>{p.selectedPath}</code>}
        {git.state === 'none' ? (
          <small>{tr("普通目录，未检测到 Git 仓库")}</small>
        ) : (
          <>
            <div className="wrap">
              <GitBranch size={15} />
              <span>{git.branch ?? (git.head ? tr('分离 HEAD') : tr('分支未知'))}</span>
              {git.head && <code>{git.head.slice(0, 8)}</code>}
              {git.worktree && <small>{tr("关联工作树")}</small>}
            </div>
            {git.state === 'unknown' ? (
              <small className="caution">{tr("无法核实 Git 状态，请在服务器上检查。")}</small>
            ) : git.changed ? (
              <details open>
                <summary>{git.changed} {tr("项未提交变更")}</summary>
                {git.paths.map((file) => (
                  <code className="block" key={file}>
                    {file}
                  </code>
                ))}
                {git.changed > git.paths.length && <small>{tr("部分路径已省略")}</small>}
              </details>
            ) : (
              <small>{tr("未检测到变更")}</small>
            )}
          </>
        )}
      </section>
      <section>
        <h3>{tr("已有规则与资料")}</h3>
        {files.length ? (
          <div className="repo-files wrap">
            {files.map((name) => (
              <code key={name}>{name}</code>
            ))}
          </div>
        ) : (
          <small>{tr("未发现常见的规则、文档或 Skills 目录。")}</small>
        )}
        {files.includes('AGENTS.override.md') && (
          <small className="block">{tr("非空的 AGENTS.override.md 优先于同级 AGENTS.md。")}</small>
        )}
      </section>
    </>
  );
}

export function RepositoryAccess({
  preview: p,
  writable,
  setWritable,
}: {
  preview: Preview;
  writable: boolean;
  setWritable: (value: boolean) => void;
}) {
  return (
    <section className="repo-info">
      <div className="row">
        <FolderGit2 size={20} />
        <strong className="fill">{p.folder}</strong>
        <small>{writable ? tr('可读写') : tr('只读')}</small>
      </div>
      {p.selectedPath && <code>{p.selectedPath}</code>}
      {p.canWrite && (
        <label className="check">
          <input type="checkbox" checked={writable} onChange={(e) => setWritable(e.target.checked)} />
          {tr("允许本项目的 Bot 和 Worker 修改此目录")}
        </label>
      )}
      <small>
        {tr("仅接入信任的目录。项目文件可由已配对设备查看，原生引擎会加载适用的项目规则。")}
        {writable ? tr('项目指令文件需在项目设置中另行确认。') : tr('本次接入将持续使用只读权限。')}
      </small>
    </section>
  );
}

function Integration({ preview: p, retry }: { preview: Preview; retry: () => void }) {
  const { api, open, online } = useUI();
  const installed = p.bridge === 'active' || p.bridge === 'overridden';
  const enable = !installed && p.bridge !== 'removing';
  const action = enable ? tr('添加文件入口') : tr('移除文件入口');
  const blocked = p.bridge === 'conflict';
  return (
    <section>
      <h3>{tr("项目指令")}</h3>
      <p>{p.bridge === 'active' ? tr('已启用标准集成') : tr('使用运行时指令')}</p>
      {blocked ? (
        <small className="caution">
          {tr("检测到覆盖规则或文件冲突，已保留现有内容。请核对 AGENTS.md 与 .botmeld 目录。")}
        </small>
      ) : p.bridge === 'overridden' ? (
        <small className="caution">{tr("原有入口已被 AGENTS.override.md 覆盖。")}</small>
      ) : p.bridge === 'installing' || p.bridge === 'removing' ? (
        <small className="caution">{tr("上次操作未完成，请核对后重试。")}</small>
      ) : (
        <small>
          {installed
            ? tr('原生会话可按需查阅指令和接入时的进度快照。')
            : tr('会话遵守已有规则，接入时没有改写指令文件。')}
        </small>
      )}
      {p.canWrite && p.writable && !blocked && (
        <Row
          icon={FolderGit2}
          titleText={action}
          detail="AGENTS.md · .botmeld/AGENTS.md · .botmeld/STATUS.md"
          disabled={!online}
          onClick={() =>
            open({
              kind: 'confirm',
              title: action,
              action,
              description: enable
                ? tr('在根目录 AGENTS.md 末尾追加入口，缺失时创建。写入 .botmeld/AGENTS.md 和 .botmeld/STATUS.md，供目录读者查看协作规则与接入时的未完成任务数量。不会提交到 Git。')
                : tr('只清理 BotMeld 添加且未被修改的入口和文件。保留项目、团队与会话记录。'),
              onConfirm: async () => {
                try {
                  await api.call('repositories', { kind: 'bridge', token: p.token, confirmed: true, enable });
                } finally {
                  retry();
                }
              },
            })
          }
        />
      )}
    </section>
  );
}

type Options = { project?: Project; folderKey?: string; binding?: FolderBinding };
export function Repositories(props: Options) {
  const { home, data } = useUI();
  if (props.project && home.projectDirectories && data.account?.manage)
    return <ProjectDirectories project={props.project} />;
  return home.repositoryBrowser && !props.project && !props.folderKey
    ? <DirectoryPicker binding={props.binding} /> : <RepositoryDetails {...props}/>;
}
function RepositoryDetails({project,folderKey,refresh}: Options & { refresh?: () => void }) {
  const { api, go, open, online } = useUI();
  const query = project
    ? { kind: 'inspect', projectId: project.id }
    : folderKey
      ? { kind: 'scan', key: folderKey }
      : { kind: 'list' };
  const result = useRead('repositories:' + JSON.stringify(query), async () => ({
    value: await api.call('repositories', query),
    at: Date.now(),
  }));
  const p = result.value?.value;
  const reload = () => {
    result.retry();
    refresh?.();
  };
  if (!p) return <Loading error={result.error} retry={reload} />;
  return (
    <div className="form">
      <div className="row">
        <h3 className="fill">{refresh ? tr('Git 与项目指令') : project ? tr('工作目录') : folderKey ? tr('目录预览') : tr('服务器目录')}</h3>
        <Time at={result.value?.at} />
        <Icon icon={RefreshCw} label={tr("刷新目录状态")} onClick={reload} disabled={!online} />
      </div>
      {p.kind === 'list' && <Picker list={p} />}
      {p.kind === 'preview' && (
        <>
          <Summary preview={p} />
          {project ? (
            <Integration preview={p} retry={reload} />
          ) : p.existing ? (
            <Row
              icon={FolderGit2}
              titleText={tr("打开已有项目")}
              detail={tr("这个目录或关联工作树已经接入。")}
              onClick={() => go(p.existing!.sessionId, 'overview')}
            />
          ) : (
            <>
              <small>{tr("保留原有文件和分支，不导入其他工具的私聊或接管运行中的会话。")}</small>
              <button
                type="button"
                className="primary wide"
                disabled={!online}
                onClick={() => open({ kind: 'connectProject', repository: p })}
              >
                {tr("选择团队与权限")}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

function useLocations(project: Project) {
  const { api } = useUI();
  return useRead('locations:' + project.id, async () => {
    const view = await api.call('repositories', { kind: 'locations', projectId: project.id });
    if (view.kind !== 'locations') throw Error('invalid_repository');
    return view;
  });
}

function useDirectoryChanges(project: Project) {
  const { api, open } = useUI();
  const read = useLocations(project);
  const change = (
    folder: Locations['extras'][number] | Locations['main'],
    action: 'read' | 'write' | 'remove',
  ) => {
    if (!folder.path || !read.value) return;
    const {revision} = read.value;
    const remove = action === 'remove';
    open({
      kind: 'confirm',
      title: remove ? tr('移除附加目录') : tr('更改权限'),
      action: remove ? tr('确认移除') : tr('确认更改权限'),
      description: remove
        ? tr('从「{0}」移除 {1}？服务器上的原文件会保留。', project.name, folder.path)
        : !('id' in folder)
          ? tr(
              '将「{0}」的主目录 {1} 改为{2}？这会影响整个项目的 Bot 和 Worker，成员各自的限制仍然生效。请先结束项目中的工作。',
              project.name,
              folder.path,
              action === 'write' ? tr('可读写') : tr('只读'),
            )
          : action === 'write'
            ? tr('允许「{0}」的 Bot 和 Worker 通过文件工具修改 {1} 中的文件？', project.name, folder.path)
            : tr('将「{0}」对 {1} 的访问改为只读？', project.name, folder.path),
      danger: remove || action === 'write',
      onConfirm: async () => {
        try {
          await api.call('repositories', {
            projectId: project.id,
            revision,
            confirmed: true,
            ...('id' in folder
              ? { kind: 'extra', id: folder.id, action }
              : { kind: 'permission', writable: action === 'write' }),
          });
        } finally {
          read.retry();
        }
      },
    });
  };
  return {read, change};
}

// Workspace permission is shared by the project, even when opened from a single Bot.
export function WorkspaceWriteAccess({ project }: { project: Project }) {
  const { online, open } = useUI();
  const { read, change } = useDirectoryChanges(project);
  if (!read.value) return <Loading error={read.error} retry={read.retry} />;
  const { main, canWrite } = read.value;
  if (main.restricted) return <small>{tr('仅最高权限设备可管理')}</small>;
  if (!main.available) return <button type="button" className="link"
    onClick={() => open({kind:'repositories', project})}>{tr('目录不可用')} · {tr('工作目录与 Git')}</button>;
  if (!canWrite) return <small>{tr('服务器未开放项目目录写入，请联系管理员。')}</small>;
  if (!main.external || !main.path || main.writable) return null;
  return <button type="button" className="secondary" disabled={!online}
    onClick={() => change(main, 'write')}>{tr('将「{0}」主目录改为读写', project.name)}</button>;
}

function ProjectDirectories({ project }: { project: Project }) {
  const { open, online } = useUI();
  const { read, change } = useDirectoryChanges(project);
  const view = read.value;
  if (!view) return <Loading error={read.error} retry={read.retry} />;
  const { main, extras, revision, canWrite, canReplace } = view;
  const pick = (role: FolderBinding['role']) =>
    open({
      kind: 'repositories',
      binding: { project, revision, role, previous: main.path, refresh: read.retry },
    });
  return (
    <div className="form repo-locations">
      <div className="row">
        <strong className="fill clip">{project.name}</strong>
        <Icon icon={RefreshCw} label={tr('刷新工作目录')} onClick={read.retry} disabled={!online} />
      </div>
      <section>
        <div className="wrap">
          <h3 className="push">{tr('主工作目录')}</h3>
          <button className="secondary" disabled={!online || !canReplace} onClick={() => pick('main')}>
            {main.external ? tr('更换主目录') : tr('绑定服务器目录')}
          </button>
        </div>
        <div className="repo-info">
          <code>{main.path ?? (main.external ? tr('服务器目录') : tr('BotMeld 托管目录'))}</code>
          <div className="wrap">
            <small className={main.available ? 'push' : 'push caution'}>
              {!main.available ? tr('目录不可用') : main.writable ? tr('可读写') : tr('只读')}
            </small>
            {main.restricted ? (
              <small>{tr('仅最高权限设备可管理')}</small>
            ) : (
              main.available &&
              main.external &&
              main.path &&
              (main.writable || canWrite) && (
                <button
                  className="link"
                  disabled={!online}
                  onClick={() => change(main, main.writable ? 'read' : 'write')}
                >
                  {main.writable ? tr('改为只读') : tr('改为读写')}
                </button>
              )
            )}
          </div>
          {!canReplace && !main.restricted && (
            <small>{tr('请先移除项目指令的文件入口，再更换主目录。')}</small>
          )}
        </div>
      </section>
      <section>
        <div className="wrap">
          <h3 className="push">{tr('附加工作目录')}</h3>
          <button className="secondary" disabled={!online} onClick={() => pick('extra')}>
            {tr('添加附加目录')}
          </button>
        </div>
        <small>{tr('项目 Bot 和 Worker 可通过文件工具访问这些目录，命令仍在主目录执行。')}</small>
        {extras.map((folder) => (
          <div className="repo-info" key={folder.id}>
            <code>{folder.path}</code>
            <div className="wrap">
              <small className="push">
                {!folder.available ? tr('目录不可用') : folder.writable ? tr('可读写') : tr('只读')}
              </small>
              {folder.restricted ? (
                <small>{tr('仅最高权限设备可管理')}</small>
              ) : (
                <>
                  {folder.available && (folder.writable || canWrite) && (
                    <button
                      className="link"
                      disabled={!online}
                      onClick={() => change(folder, folder.writable ? 'read' : 'write')}
                    >
                      {folder.writable ? tr('改为只读') : tr('改为读写')}
                    </button>
                  )}
                  <button className="link danger" disabled={!online} onClick={() => change(folder, 'remove')}>
                    {tr('移除附加目录')}
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </section>
      {main.available && <RepositoryDetails key={revision} project={project} refresh={read.retry} />}
    </div>
  );
}

// Keep the revision that was shown before opening the picker. A simultaneous
// change from a different device must not be confirmed by this preview.
function ReviewBinding({
  binding,
  folderKey,
  cancel,
}: {
  binding: FolderBinding;
  folderKey: string;
  cancel: () => void;
}) {
  const { api, online, back } = useUI();
  const { run, busy } = useAction();
  const [writable, write] = useState(false);
  const { project, role, revision, previous, refresh } = binding;
  const main = role === 'main';
  const read = useRead('bind:' + folderKey, async () => {
    const value = await api.call('repositories', {
      kind: 'scan',
      key: folderKey,
      ...(main && { replace: project.id }),
    });
    if (value.kind !== 'preview') throw Error('invalid_repository');
    return value;
  });
  const p = read.value;
  return (
    <div className="form repo-binding">
      <div className="wrap">
        <strong className="fill clip">{project.name}</strong>
        <button className="link" onClick={cancel} disabled={busy}>
          {tr('重选目录')}
        </button>
      </div>
      {!p ? (
        <Loading error={read.error} retry={read.retry} />
      ) : (
        <>
          <Summary preview={p} />
          {p.existing ? (
            <small className="caution">{tr('这个目录或关联工作树已经接入。')}</small>
          ) : (
            <>
              <div className="repo-info">
                {main && <code>{tr('原目录为 {0}', previous ?? tr('BotMeld 托管目录'))}</code>}
                <small>
                  {main
                    ? tr('请先结束项目中的工作。切换后会新建原生会话，保留团队和聊天记录，不移动原文件。')
                    : tr('项目 Bot 和 Worker 可通过文件工具访问这些目录，命令仍在主目录执行。')}
                </small>
                {p.canWrite && (
                  <label className="check">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={writable}
                      onChange={(e) => write(e.target.checked)}
                    />
                    {tr('允许本项目的 Bot 和 Worker 修改此目录')}
                  </label>
                )}
              </div>
              <div className="actions">
                <small className="push">{writable ? tr('可读写') : tr('只读')}</small>
                <button
                  className="primary"
                  disabled={busy || !online}
                  onClick={() =>
                    run(async () => {
                      try {
                        await api.call('repositories', {
                          kind: 'bind',
                          projectId: project.id,
                          revision,
                          token: p.token,
                          role,
                          writable,
                          confirmed: true,
                        });
                        back();
                      } finally {
                        refresh();
                      }
                    }, tr('已更新工作目录'))
                  }
                >
                  {main ? tr('确认为主工作目录') : tr('确认添加附加目录')}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function RemoveProject({ project }: { project: Project }) {
  const { api, online, back } = useUI();
  const { busy, run } = useAction();
  const read = useLocations(project);
  if (!read.value) return <Loading error={read.error} retry={read.retry} />;
  const { revision, main } = read.value;
  return (
    <div className="form">
      <p className="plain">
        {tr(
          '移除「{0}」后，项目和成员将隐藏。保留文件、目录绑定和聊天记录，可从「接入已有项目」恢复。',
          project.name,
        )}
      </p>
      {main.path && (
        <div className="repo-info">
          <code>{main.path}</code>
        </div>
      )}
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={back}>
          {tr('返回')}
        </button>
        <button
          className="primary destructive"
          disabled={!online || busy}
          onClick={() =>
            run(async () => {
              try {
                await api.call('repositories', {
                  kind: 'remove',
                  projectId: project.id,
                  revision,
                  confirmed: true,
                });
                back();
              } finally {
                read.retry();
              }
            })
          }
        >
          {tr('确认移除')}
        </button>
      </div>
    </div>
  );
}

function RemovedProjects() {
  const { api, online, open } = useUI();
  const read = useRead('removedProjects', async () => {
    const result = await api.call('repositories', { kind: 'removed' });
    if (result.kind !== 'removed') throw Error('invalid_repository');
    return result.items;
  });
  if (read.error) return <Loading error={read.error} retry={read.retry} />;
  if (!read.value?.length) return null;
  return (
    <details>
      <summary>
        {tr('已移除项目')} · {read.value.length}
      </summary>
      {read.value.map(({ projectId, revision, name, at }) => (
        <Row
          key={projectId}
          icon={RotateCcw}
          titleText={name}
          detail={<Time at={at} />}
          disabled={!online}
          tail={<small className="accent">{tr('恢复项目')}</small>}
          onClick={() =>
            open({
              kind: 'confirm',
              title: tr('恢复项目'),
              action: tr('恢复项目'),
              description: tr('恢复「{0}」及原有成员、聊天记录与目录绑定？', name),
              onConfirm: async () => {
                try {
                  await api.call('repositories', { kind: 'restore', projectId, revision, confirmed: true });
                } finally {
                  read.retry();
                }
              },
            })
          }
        />
      ))}
    </details>
  );
}
