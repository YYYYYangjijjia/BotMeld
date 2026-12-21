import { useState } from 'react';
import { ArrowLeft, Folder, FolderCheck, FolderPlus, Trash2 } from 'lucide-react';
import { tr, translated } from './locale.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Empty, Field, Icon, Loading, Row } from './shared.tsx';
import { RemoteHistory } from './RemoteAccess.tsx';
import { DirectoryPicker } from './Repositories.tsx';
import type { Results } from './api.ts';

const modes = translated({
  inherit: '跟随上级',
  ask: '按需询问',
  none: '禁止访问',
  read: '只读',
  write: '可读写',
});
type Item = Results['directories']['items'][number];
type Pick = { key: string; path: string };

export function DirectoryPanel({ memberId, initial = '' }: { memberId?: string; initial?: string }) {
  const { api, home, online, data } = useUI();
  const [path, select] = useState(initial);
  const [choice, choose] = useState<{ mode: string; version: string; writable?: boolean }>();
  const [confirmed, confirm] = useState(false);
  const [picking, setPicking] = useState<{ version: string; folder?: Pick }>();
  const [removing, remove] = useState<string>();
  const { run, busy } = useAction();
  const rules = useRead(
    'directories:' + memberId + ':' + path,
    () => api.call('directories', { memberId, path }),
    true,
  );
  const files = useRead(
    'directory-list:' + data.directoryRevision + ':' + path,
    () => api.call('projectFiles', { server: '1', path }),
    false,
    !!path && !picking && !removing,
  );
  const go = (p: string, next?: typeof choice) => {
    select(p);
    choose(next);
    setPicking(undefined);
    remove(undefined);
    confirm(false);
  };
  if (!rules.value) return <Loading error={rules.error} retry={rules.retry} />;
  const { items, version, management } = rules.value;
  const item = items.find((i) => i.path === path);
  const root = item?.root;
  const folder = picking?.folder;
  const setting = choice?.mode ?? (folder ? 'read' : (item?.custom ?? 'inherit'));
  const writable = choice?.writable ?? (folder ? false : root?.writable);
  const stale = [choice?.version, picking?.version, removing].some(v => v !== undefined && v !== version);
  const locked = !online || busy;
  const enableWrites = !folder && !root && setting === 'write' && !!item?.canEnable && !item.writable;
  const begin = () => {
    go(path);
    setPicking({ version });
  };
  const save = () =>
    void run(async () => {
      if (folder || root) {
        const action = removing ? 'remove' : folder ? (path ? 'replace' : 'add') : 'access';
        await api.call('saveDirectory', {
          kind: 'root',
          action,
          path: path || undefined,
          key: folder?.key,
          mode: setting,
          writable,
          version,
          confirmed: true,
        });
      } else
        await api.call('saveDirectory', {
          memberId,
          path,
          mode: setting,
          version,
          enableWrites: enableWrites || undefined,
        });
      go('');
      rules.retry();
    }, tr('目录权限已更新'));
  const options = (canWrite: boolean) =>
    Object.entries(modes).map(([key, label]) => (
      <option key={key} value={key} disabled={key === 'write' && !canWrite}>
        {key === 'inherit' && !memberId ? tr('恢复默认') : label}
      </option>
    ));
  const row = (entry: Item) => (
    <div key={entry.path} className="row directory-entry">
      <Row
        icon={entry.custom ? FolderCheck : Folder}
        titleText={<bdi>{entry.path}</bdi>}
        detail={
          !entry.valid
            ? tr('目录已变更，请重新核对。')
            : (entry.root?.location ?? modes[entry.mode as keyof typeof modes])
        }
        onClick={() => go(entry.path)}
      />
      {entry.valid && entry.revision && (
        <select
          aria-label={tr('设置 {0} 的权限', entry.path)}
          value={entry.mode}
          disabled={locked}
          onChange={(e) =>
            go(entry.path, {
              version: entry.revision,
              mode: e.target.value,
              writable: entry.root && (e.target.value === 'write' || entry.root.writable),
            })
          }
        >
          {options(entry.writable || entry.canEnable)}
        </select>
      )}
    </div>
  );
  const member = home.members.find((m) => m.id === memberId);
  const back = (label: string, to: string) => (
    <div className="section-title">
      <Icon label={tr('上一级目录')} icon={ArrowLeft} disabled={busy} onClick={() => go(to)} />
      <bdi style={{ overflowWrap: 'anywhere' }}>{label}</bdi>
    </div>
  );
  const warning = stale && (
    <small role="alert" className="caution">
      {tr('其他设备已修改设置。请重新打开后再试。')}
    </small>
  );
  if (picking && !folder)
    return (
      <div className="form">
        {back(path ? tr('更换目录') : tr('添加目录'), path)}
        <DirectoryPicker
          onFolder={(selected) => {
            // Reuse the existing alias for a child rather than creating a second
            // route around a narrower access rule.
            const parent =
              !path &&
              items.find(
                (i) =>
                  i.root &&
                  (selected.path === i.root.location || selected.path.startsWith(i.root.location + '/')),
              );
            if (parent && parent.root) go(parent.path + selected.path.slice(parent.root.location.length));
            else setPicking({ ...picking, folder: selected });
          }}
        />
      </div>
    );
  if (removing)
    return (
      <div className="form">
        {back(tr('移除目录'), path)}
        <div className="repo-info">
          <code>{root?.location ?? path}</code>
          <span>{tr('撤销此目录及子目录的默认和成员授权。保留磁盘文件和单独接入的项目。')}</span>
        </div>
        {warning}
        <button className="primary" disabled={locked || stale || !root} onClick={save}>
          {tr('确认移除目录')}
        </button>
      </div>
    );
  const canWrite = !!(folder || item?.writable || item?.canEnable);
  const dirty =
    folder || enableWrites || setting !== (item?.custom ?? 'inherit') || writable !== root?.writable;
  const needsConfirm = setting === 'write' || (writable && (folder || !root?.writable));
  return (
    <div className="form">
      <section>
        <div className="row">
          <h3 className="fill clip">{memberId ? member?.name : tr('全部 Bot · 默认权限')}</h3>
          {!path && !folder && management && (
            <button className="link" disabled={locked} onClick={begin}>
              <FolderPlus size={16} /> {tr('添加目录')}
            </button>
          )}
        </div>
        <small>
          {memberId
            ? tr('单独设置优先，复用的 Worker 跟随当前任务负责人。')
            : tr('权限适用于所选目录及子目录。未设置时由助手申请临时授权。')}
        </small>
      </section>
      {!path && !folder && !!rules.value.remote?.length && (
        <RemoteHistory items={rules.value.remote} locked={locked} revoke={(grantId, readOnly)=>void run(async()=>{
           await api.call('saveDirectory',{kind:'revokeRemote',grantId});
           rules.retry();
        },readOnly?tr('只读限制已取消。'):tr('已撤销授权。已完成的文件操作不会撤回。'))}/>
      )}
      {!path && !folder ? (
        <section>
          {items.map(row)}
          {!items.length && <Empty>{tr('尚未添加服务器目录')}</Empty>}
        </section>
      ) : (
        <>
          <section>
            {folder
              ? back(path ? tr('更换目录') : tr('添加目录'), path)
              : back(path, path.split('/').slice(0, -1).join('/'))}
            {(folder || root) && (
              <div className="repo-info">
                {root && <code>{root.location}</code>}
                {folder && <code>{folder.path}</code>}
                {folder && root && (
                  <small className="caution">{tr('更换后清除旧目录的所有授权，原文件不变。')}</small>
                )}
                {root && !folder && (
                  <div className="wrap">
                    <button className="link" disabled={locked} onClick={begin}>
                      {tr('更换目录')}
                    </button>
                    <button className="link push" disabled={locked} onClick={() => remove(version)}>
                      <Trash2 size={14} /> {tr('移除目录')}
                    </button>
                  </div>
                )}
              </div>
            )}
            <Field label={tr('目录访问范围')}>
              <select
                value={setting}
                disabled={busy || stale}
                onChange={(e) => {
                  choose({
                    mode: e.target.value,
                    version,
                    writable: (folder || root) && e.target.value === 'write' ? true : writable,
                  });
                  confirm(false);
                }}
              >
                {options(canWrite)}
              </select>
            </Field>
            {warning}
            {!folder &&
              item &&
              (!item.valid ? (
                <small className="caution">{tr('目录已变更，请重新核对。')}</small>
              ) : (
                <small>
                  {tr('当前设置')} · {modes[item.mode as keyof typeof modes]}
                </small>
              ))}
            {!canWrite && <small>{tr('此目录受上级目录、项目或成员的写入限制。')}</small>}
            {(folder || root) && setting !== 'write' && (
              <label className="check">
                <input
                  type="checkbox"
                  disabled={locked || stale || (!writable && !canWrite)}
                  checked={!!writable}
                  onChange={(e) => {
                    choose({ mode: setting, version, writable: e.target.checked });
                    confirm(false);
                  }}
                />
                {tr('允许为成员或子目录单独授权写入')}
              </label>
            )}
            {enableWrites && (
              <small className="caution">
                {tr('同时允许在「{0}」下单独授权写入，已有写入规则也会生效。', path.split('/')[0])}
              </small>
            )}
            {needsConfirm && (
              <label className="check">
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
                {tr('确认允许修改此目录中的文件')}
              </label>
            )}
            <button
              type="button"
              className="primary"
              disabled={
                locked ||
                stale ||
                (!folder && (!item || (root && !item.valid))) ||
                (!dirty && !!item?.valid) ||
                (!!needsConfirm && !confirmed) ||
                (setting === 'write' && !canWrite)
              }
              onClick={save}
            >
              {tr('保存目录权限')}
            </button>
          </section>
          {!folder &&
            item?.valid &&
            (!files.value ? (
              <Loading error={files.error} retry={files.retry} />
            ) : (
              'items' in files.value && (
                <section>
                  {files.value.items.some((f) => f.folder) && <h3>{tr('浏览子目录')}</h3>}
                  {files.value.items
                    .filter((f) => f.folder)
                    .map((f) => (
                      <Row
                        key={f.name}
                        icon={Folder}
                        titleText={f.name}
                        onClick={() => go(path + '/' + f.name)}
                      />
                    ))}
                  {files.value.limited && <small>{tr('仅展示部分条目。可在服务器上查看完整目录。')}</small>}
                </section>
              )
            ))}
        </>
      )}
      <small>{tr('目录读写仅适用于 BotMeld 文件工具。原生引擎仍遵守各自的沙箱设置。')}</small>
    </div>
  );
}
