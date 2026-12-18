import { useState } from 'react';
import { ArrowLeft, Folder, FolderCheck } from 'lucide-react';
import { tr, translated } from './locale.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Field, Icon, Loading, Row } from './shared.tsx';
import type { Results } from './api.ts';

const modes = translated({
  inherit: '跟随上级',
  ask: '按需询问',
  none: '禁止访问',
  read: '只读',
  write: '可读写',
});
type Item = Results['directories']['items'][number];

export function DirectoryPanel({ memberId, initial = '' }: { memberId?: string; initial?: string }) {
  const { api, home, online } = useUI();
  const [path, select] = useState(initial);
  const [choice, choose] = useState<{ mode: string; version: string }>();
  const [confirmed, confirm] = useState(false);
  const { run, busy } = useAction();
  const rules = useRead(
    'directories:' + memberId + ':' + path,
    () => api.call('directories', { memberId, path }),
    true,
  );
  const files = useRead(
    'directory-list:' + path,
    () => api.call('projectFiles', { server: '1', path }),
    false,
    !!path,
  );
  const go = (p: string) => {
    select(p);
    choose(undefined);
    confirm(false);
  };
  if (!rules.value) return <Loading error={rules.error} retry={rules.retry} />;
  const { items, version } = rules.value;
  const item = items.find((i) => i.path === path);
  const setting = choice?.mode ?? item?.custom ?? 'inherit';
  const row = (entry: Item) => (
    <Row
      key={entry.path}
      icon={entry.custom ? FolderCheck : Folder}
      titleText={<bdi>{entry.path}</bdi>}
      detail={entry.valid ? modes[entry.mode as keyof typeof modes] : tr('目录已变更，请重新核对。')}
      onClick={() => go(entry.path)}
    />
  );
  const member = home.members.find((m) => m.id === memberId);
  return (
    <div className="form">
      <section>
        <h3>{memberId ? member?.name : tr('全部 Bot · 默认权限')}</h3>
        <small>
          {memberId
            ? tr('单独设置优先，复用的 Worker 跟随当前任务负责人。')
            : tr('权限适用于所选目录及子目录。未设置时由助手申请临时授权。')}
        </small>
      </section>
      {!path ? (
        <section>{items.map(row)}</section>
      ) : (
        <>
          <section>
            <div className="section-title">
              <Icon
                label={tr('上一级目录')}
                icon={ArrowLeft}
                onClick={() => go(path.split('/').slice(0, -1).join('/'))}
              />
              <bdi style={{ overflowWrap: 'anywhere' }}>{path}</bdi>
            </div>
            <Field label={tr('目录访问范围')}>
              <select
                value={setting}
                disabled={busy}
                onChange={(e) => {
                  choose({ mode: e.target.value, version });
                  confirm(false);
                }}
              >
                {Object.entries(modes).map(([key, label]) => (
                  <option key={key} value={key} disabled={key === 'write' && !item?.writable}>
                    {key === 'inherit' && !memberId ? tr('恢复默认') : label}
                  </option>
                ))}
              </select>
            </Field>
            {choice && choice.version !== version && (
              <small role="alert" className="caution">
                {tr('其他设备已修改设置。请重新打开后再试。')}
              </small>
            )}
            {item && !item.valid ? (
              <small className="caution">{tr('目录已变更，请重新核对。')}</small>
            ) : (
              item && (
                <small>
                  {tr('当前设置')} · {modes[item.mode as keyof typeof modes]}
                </small>
              )
            )}
            {!item?.writable && <small>{tr('服务端未开放此目录写入。')}</small>}
            {setting === 'write' && (
              <label>
                <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />{' '}
                {tr('确认允许修改此目录中的文件')}
              </label>
            )}
            <button
              type="button"
              className="primary"
              disabled={
                !online ||
                busy ||
                !item ||
                (!!choice && choice.version !== version) ||
                (setting === (item.custom ?? 'inherit') && item.valid) ||
                (setting === 'write' && (!confirmed || !item.writable))
              }
              onClick={() =>
                void run(async () => {
                  await api.call('saveDirectory', { memberId, path, mode: setting, version });
                  go('');
                  rules.retry();
                }, tr('目录权限已更新'))
              }
            >
              {tr('保存目录权限')}
            </button>
          </section>
          {!files.value ? (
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
          )}
        </>
      )}
      <small>{tr('目录读写仅适用于 BotMeld 文件工具。原生引擎仍遵守各自的沙箱设置。')}</small>
    </div>
  );
}
