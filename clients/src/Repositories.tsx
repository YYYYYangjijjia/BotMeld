import { tr } from './locale.ts';
import { useState } from 'react';
import { Folder, FolderGit2, GitBranch, RefreshCw, Search } from 'lucide-react';
import type { Project, Results } from './api.ts';
import { useRead, useUI } from './context.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import './repositories.css';

export type Preview = Extract<Results['repositories'], { kind: 'preview' }>;
type List = Extract<Results['repositories'], { kind: 'list' }>;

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

export function Repositories({ project, folderKey }: { project?: Project; folderKey?: string }) {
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
  if (!p) return <Loading error={result.error} retry={result.retry} />;
  return (
    <div className="form">
      <div className="row">
        <h3 className="fill">{project ? tr('工作目录') : folderKey ? tr('目录预览') : tr('服务器目录')}</h3>
        <Time at={result.value?.at} />
        <Icon icon={RefreshCw} label={tr("刷新目录状态")} onClick={result.retry} disabled={!online} />
      </div>
      {p.kind === 'list' && <Picker list={p} />}
      {p.kind === 'preview' && (
        <>
          <Summary preview={p} />
          {project ? (
            <Integration preview={p} retry={result.retry} />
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
