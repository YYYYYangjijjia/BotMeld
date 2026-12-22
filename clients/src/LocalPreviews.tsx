import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAction, useUI } from './context.ts';
import { tr } from './locale.ts';
import { sizeLabel } from './files.ts';
import {
  clearPreviews,
  MiB,
  previewDirectory,
  previewGroups,
  previewLimits,
  previewTag,
  setPreviewLimit,
  validPreviewLimit,
} from './preview-cache.ts';
import { Empty, Icon, Loading, Time } from './shared.tsx';

const views = { file: '按文件', bot: '按 Bot', project: '按项目' } as const;
const pageSize = 100;

export function LocalPreviews() {
  const { api, open, home, data, say } = useUI();
  const { busy, run } = useAction();
  const [draft, edit] = useState<string>();
  const [result, set] = useState<Awaited<ReturnType<typeof previewDirectory>>>();
  const [by, groupBy] = useState<keyof typeof views>('file');
  const [visible, show] = useState(pageSize);
  const [selected, select] = useState(new Set<string>());
  const [failed, fail] = useState(false);
  const [version, refresh] = useState(0);
  const retry = () => refresh((n) => n + 1);
  useEffect(() => {
    let active = true;
    fail(false);
    select(new Set());
    show(pageSize);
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
  const { items, directory, used, limitMiB } = result;
  const toggle = (keys: string[], checked: boolean) => {
    select((old) => {
      const next = new Set(old);
      for (const key of keys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  };
  const projects = new Map(home.projects.map((p) => [p.id, p.name]));
  const names = new Map<string, string>();
  for (const p of home.projects) names.set(previewTag(p.id), p.name);
  for (const bot of home.members) {
    if (bot.role !== 'bot') continue;
    const project = bot.scope.kind === 'project' && projects.get(bot.scope.id);
    names.set(previewTag(bot.id), project ? bot.name + ' · ' + project : bot.name);
  }
  const groups = by === 'file' ? undefined : previewGroups(items, by);
  const total = groups?.length ?? items.length;
  const selectedBytes = items.reduce((sum, item) => (selected.has(item.key) ? sum + item.size : sum), 0);
  const amount = Number(draft);
  const changeLimit = () => {
    if (busy || !validPreviewLimit(amount)) return;
    const save = async () => {
      try {
        await setPreviewLimit(api, amount);
        edit(undefined);
        say(tr('已保存本机缓存上限'));
      } finally {
        retry();
      }
    };
    if (used > amount * MiB) {
      open({
        kind: 'confirm',
        allowOffline: true,
        title: tr('调低本机缓存上限？'),
        description: tr(
          '将按最近查看时间清理较早的缓存，直到占用不超过 {0} MiB。服务器原件和已保存的副本不受影响。',
          amount,
        ),
        action: tr('保存并清理'),
        onConfirm: save,
      });
    } else void run(save);
  };
  const clear = (all: boolean) =>
    open({
      kind: 'confirm',
      danger: true,
      allowOffline: true,
      title: all ? tr('清空本机预览缓存？') : tr('清理所选预览缓存？'),
      description: all
        ? tr('仅清理本机缓存。服务器原件和已保存的副本不受影响。')
        : tr(
            '将清理本机的 {0} 份缓存（{1}）。服务器原件和已保存的副本不受影响。',
            selected.size,
            sizeLabel(selectedBytes),
          ),
      action: tr('确认清理缓存'),
      onConfirm: async () => {
        try {
          await clearPreviews(api, all ? undefined : Array.from(selected));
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
            {sizeLabel(used)} / {limitMiB % 1024 === 0 ? limitMiB / 1024 + ' GiB' : limitMiB + ' MiB'}
          </small>
          <Icon icon={RefreshCw} label={tr('刷新缓存')} size={15} onClick={retry} />
        </div>
        <progress value={used} max={limitMiB * MiB} />
        {draft === undefined ? (
          <div className="wrap">
            <small className="push">{tr('达到上限时优先清理最久未查看的文件。')}</small>
            <button type="button" className="link" onClick={() => edit(String(limitMiB))}>
              {tr('修改缓存上限')}
            </button>
          </div>
        ) : (
          <>
            <form
              className="row cache-limit"
              onSubmit={(e) => {
                e.preventDefault();
                changeLimit();
              }}
            >
              <label>
                {tr('上限')}{' '}
                <input
                  type="number"
                  inputMode="numeric"
                  required
                  step={1}
                  disabled={busy}
                  min={previewLimits.minMiB}
                  max={previewLimits.maxMiB}
                  aria-label={tr('本机预览缓存上限（MiB）')}
                  value={draft}
                  onChange={(e) => edit(e.target.value)}
                />{' '}
                MiB
              </label>
              <button type="button" className="link" disabled={busy} onClick={() => edit(undefined)}>
                {tr('取消')}
              </button>
              <button
                className="primary"
                disabled={busy || !validPreviewLimit(amount) || amount === limitMiB}
              >
                {tr('保存')}
              </button>
            </form>
            <div className="row cache-limit">
              <small className="push">
                {tr('仅本机生效，可设为 {0}–{1} MiB。', previewLimits.minMiB, previewLimits.maxMiB)}
              </small>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => edit(String(previewLimits.defaultMiB))}
              >
                {tr('恢复默认')}
              </button>
            </div>
          </>
        )}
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
          <div className="segments">
            {(Object.keys(views) as (keyof typeof views)[]).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={mode === by}
                onClick={() => {
                  if (mode === by) return;
                  groupBy(mode);
                  show(pageSize);
                  select(new Set());
                }}
              >
                {tr(views[mode])}
              </button>
            ))}
          </div>
          <div className="actions">
            <button type="button" className="link danger" onClick={() => clear(true)}>
              {tr('清空本机缓存')}
            </button>
            <span className="fill" />
            <button
              type="button"
              className="secondary"
              disabled={!selected.size}
              onClick={() => clear(false)}
            >
              {tr('清理所选')}
              {selected.size ? ' · ' + selected.size : ''}
            </button>
          </div>
          <div>
            {groups
              ? groups.slice(0, visible).map(({ tag, keys, size }) => (
                  <label key={tag} className="row cache-entry">
                    <input
                      type="checkbox"
                      checked={keys.every((key) => selected.has(key))}
                      onChange={(e) => toggle(keys, e.target.checked)}
                    />
                    <span className="file-meta">
                      <bdi>{names.get(tag) ?? (tag ? tr('来源已不可用') : tr('未归类'))}</bdi>
                      <small>
                        {keys.length}
                        {tr(' 份文件')} · {sizeLabel(size)}
                      </small>
                    </span>
                  </label>
                ))
              : items.slice(0, visible).map((item) => (
                  <label key={item.key} className="row cache-entry">
                    <input
                      type="checkbox"
                      checked={selected.has(item.key)}
                      onChange={(e) => toggle([item.key], e.target.checked)}
                    />
                    <span className="file-meta">
                      <bdi>{item.name || tr('缓存文件')}</bdi>
                      <small>
                        {item.bot && names.has(item.bot)
                          ? names.get(item.bot) + ' · '
                          : item.project && names.has(item.project)
                            ? names.get(item.project) + ' · '
                            : ''}
                        {sizeLabel(item.size)} · <Time at={item.at} />
                      </small>
                    </span>
                  </label>
                ))}
            {visible < total && (
              <button className="link" type="button" onClick={() => show((n) => n + pageSize)}>
                {tr('显示更多（剩余 {0} 项）', total - visible)}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
