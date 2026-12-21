import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useUI } from './context.ts';
import { tr } from './locale.ts';
import { sizeLabel } from './files.ts';
import { clearPreviews, previewDirectory, previewLimit } from './preview-cache.ts';
import { Empty, Icon, Loading, Time } from './shared.tsx';

export function LocalPreviews() {
  const { api, open, data } = useUI();
  const [result, set] = useState<Awaited<ReturnType<typeof previewDirectory>>>();
  const [selected, select] = useState<string[]>([]);
  const [failed, fail] = useState(false);
  const [version, refresh] = useState(0);
  const retry = () => refresh((n) => n + 1);
  useEffect(() => {
    let active = true;
    fail(false);
    select([]);
    void previewDirectory(api).then(
      (v) => {
        if (active) set(v);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, version, data.account]);
  if (failed || !result)
    return <Loading error={failed ? tr('无法读取本机缓存目录。') : undefined} retry={retry} />;
  const { items, directory, used } = result;
  const clear = (all: boolean) =>
    open({
      kind: 'confirm',
      danger: true,
      allowOffline: true,
      title: all ? tr('清空本机预览缓存？') : tr('清理所选预览缓存？'),
      description: tr('仅清理本机缓存。服务器原件和已保存的副本不受影响。'),
      action: tr('确认清理缓存'),
      onConfirm: async () => {
        try {
          await clearPreviews(api, all ? undefined : selected);
        } finally {
          retry();
        }
      },
    });
  return (
    <div className="form local-previews">
      <div className="cache-summary">
        <div className="row">
          <strong>
            {items.length}
            {tr(' 份文件')}
          </strong>
          <span className="fill" />
          <small>
            {sizeLabel(used)} / {sizeLabel(previewLimit)}
          </small>
          <Icon icon={RefreshCw} label={tr('刷新缓存')} size={15} onClick={retry} />
        </div>
        <progress value={used} max={previewLimit} />
        <small>{tr('达到上限时优先清理最久未查看的文件。')}</small>
      </div>
      <div>
        <strong>{tr('缓存目录')}</strong>
        <div className="local-cache-path" dir="ltr">
          {directory}
        </div>
      </div>
      {!items.length ? (
        <Empty>{tr('暂无本机预览缓存')}</Empty>
      ) : (
        <>
          <div className="actions">
            <button type="button" className="link danger" onClick={() => clear(true)}>
              {tr('清空本机缓存')}
            </button>
            <span className="fill" />
            <button
              type="button"
              className="secondary"
              disabled={!selected.length}
              onClick={() => clear(false)}
            >
              {tr('清理所选')}
              {selected.length ? ' · ' + selected.length : ''}
            </button>
          </div>
          <div>
            {items.map((item) => (
              <label key={item.key} className="row cache-entry">
                <input
                  type="checkbox"
                  checked={selected.includes(item.key)}
                  onChange={(e) =>
                    select(
                      e.target.checked ? [...selected, item.key] : selected.filter((key) => key !== item.key),
                    )
                  }
                />
                <span className="file-meta">
                  <bdi>{item.name || tr('缓存文件')}</bdi>
                  <small>
                    {sizeLabel(item.size)} · <Time at={item.at} />
                  </small>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
