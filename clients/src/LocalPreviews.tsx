import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, HardDrive, RefreshCw } from 'lucide-react';
import { useAction, useUI } from './context.ts';
import { tr } from './locale.ts';
import { historyLimits, validHistoryLimit } from './history-cache.ts';
import { sizeLabel } from './files.ts';
import {
  clearPreviews,
  MiB,
  previewDirectory,
  previewLimits,
  previewTag,
  setPreviewLimit,
  validPreviewLimit,
} from './preview-cache.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';

import {
  cacheGroups,
  localItems,
  type CacheDirectory,
  type CacheItem,
  type CacheType,
  type GroupBy,
} from './local-cache.ts';

const views = { session: '按会话', bot: '按 Bot', project: '按项目', file: '按文件' } as const;
const pageSize = 100;

export function useHasLocalCache() {
  const { client, api } = useUI();
  return client.history.persistent || !!api.platform.previewCache;
}

export function CacheSettingsLink({ summary = false }: { summary?: boolean }) {
  const { phone, open } = useUI();
  const local = useHasLocalCache();
  if (!phone) return <LocalCacheLink />;
  return <Row icon={HardDrive} titleText={tr('缓存管理')} aria-label={tr('缓存管理')}
    detail={summary && (local ? tr('本机与服务器') : tr('服务器'))}
    onClick={() => open({ kind: 'cacheManager' })} />;
}

export function LocalCacheLink({ sid }: { sid?: string }) {
  const { open } = useUI();
  if (!useHasLocalCache()) return null;
  return (
    <Row icon={HardDrive} titleText={tr('本机缓存')} onClick={() => open({ kind: 'localCache', sid })} />
  );
}

function Budget({ history, result, retry }: { history: boolean; result: CacheDirectory; retry: () => void }) {
  const { api, open, say, client } = useUI();
  const limits = history ? historyLimits : previewLimits;
  const valid = history ? validHistoryLimit : validPreviewLimit;
  const { busy, run } = useAction();
  const [draft, edit] = useState<string>();
  const { directory, used, limitMiB } = result;
  const amount = Number(draft);
  const changeLimit = () => {
    if (busy || !valid(amount)) return;
    const save = async () => {
      try {
        if (history) await client.history.setLimit(amount);
        else await setPreviewLimit(api, amount);
        edit(undefined);
        say(history ? tr('已保存本机会话缓存上限') : tr('已保存本机缓存上限'));
      } finally {
        retry();
      }
    };
    if (used > amount * MiB) {
      open({
        kind: 'confirm',
        allowOffline: true,
        title: tr('调低本机缓存上限？'),
        description: history
          ? tr('将清理较早的会话缓存，直到占用不超过 {0} MiB。服务器消息不受影响。', amount)
          : tr(
              '将按最近查看时间清理较早的缓存，直到占用不超过 {0} MiB。服务器原件和已保存的副本不受影响。',
              amount,
            ),
        action: tr('保存并清理'),
        onConfirm: save,
      });
    } else void run(save);
  };

  return (
    <section className="cache-summary" data-budget={history ? 'history' : 'preview'}>
      <div className="row">
        <strong>{history ? tr('会话缓存') : tr('预览缓存')}</strong>
        <span className="fill" />
        <small>
          {sizeLabel(used)} / {limitMiB % 1024 === 0 ? limitMiB / 1024 + ' GiB' : limitMiB + ' MiB'}
        </small>
      </div>
      <progress value={used} max={limitMiB * MiB} />
      {draft === undefined ? (
        <div className="wrap">
          <small className="push">
            {history
              ? tr('仅保存近期消息。达到上限时优先清理较早的会话缓存。')
              : tr('达到上限时优先清理最久未查看的文件。')}
          </small>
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
                min={limits.minMiB}
                max={limits.maxMiB}
                aria-label={history ? tr('本机会话缓存上限（MiB）') : tr('本机预览缓存上限（MiB）')}
                value={draft}
                onChange={(e) => edit(e.target.value)}
              />{' '}
              MiB
            </label>
            <button type="button" className="link" disabled={busy} onClick={() => edit(undefined)}>
              {tr('取消')}
            </button>
            <button className="primary" disabled={busy || !valid(amount) || amount === limitMiB}>
              {tr('保存')}
            </button>
          </form>
          <div className="row cache-limit">
            <small className="push">
              {tr('仅本机生效，可设为 {0}–{1} MiB。', limits.minMiB, limits.maxMiB)}
            </small>
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => edit(String(limits.defaultMiB))}
            >
              {tr('恢复默认')}
            </button>
          </div>
        </>
      )}

      <details className="cache-directory">
        <summary>{tr('缓存目录')}</summary>
        <div className="local-cache-path" dir="ltr">
          {directory}
        </div>
      </details>
    </section>
  );
}

type Directories = Partial<Record<CacheType, CacheDirectory>>;
const sum = (items: CacheItem[]) => items.reduce((n, item) => n + item.size, 0);

export function LocalPreviews({ sid }: { sid?: string }) {
  const { client, api, home, data, open, say } = useUI();
  const [focus, setFocus] = useState(sid);
  const [by, groupBy] = useState<GroupBy>('session');
  const [visible, show] = useState(pageSize);
  const [selected, select] = useState(new Set<string>());
  const [version, refresh] = useState(0);
  const [result, set] = useState<Directories>();
  const [failed, fail] = useState(false);
  const retry = () => {
    set(undefined);
    refresh((n) => n + 1);
  };
  const reset = () => {
    select(new Set());
    show(pageSize);
  };
  useEffect(() => {
    let active = true;
    fail(false);
    reset();
    const members = client.snapshot().home?.members ?? [];
    void Promise.all([
      client.history.persistent ? client.history.directory(members) : undefined,
      api.platform.previewCache ? previewDirectory(api) : undefined,
    ]).then(
      ([history, preview]) => {
        if (active) set({ history, preview });
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client, api, version, data.account, data.scopeVersion]);

  const items = useMemo(() => localItems(result?.history, result?.preview, focus), [result, focus]);
  const groups = useMemo(() => cacheGroups(items, focus ? 'file' : by), [items, focus, by]);
  const labels = useMemo(() => {
    const names = new Map<string, string>();
    const members = new Map<string, string>();
    const projects = new Map(home.projects.map((p) => [p.id, p.name]));
    for (const p of home.projects) names.set(previewTag(p.id), p.name);
    for (const m of home.members) {
      const project = m.scope.kind === 'project' && projects.get(m.scope.id);
      const name = project ? m.name + ' · ' + project : m.name;
      const tag = previewTag(m.sessionId);
      names.set(tag, name);
      members.set(tag, m.sessionId);
      if (m.role === 'bot') names.set(previewTag(m.id), name);
    }
    return { names, members };
  }, [home.members, home.projects]);
  if (failed || !result)
    return <Loading error={failed ? tr('无法读取本机缓存目录。') : undefined} retry={retry} />;
  const history = items.filter((i) => i.kind === 'history');
  const previews = items.filter((i) => i.kind === 'preview');
  const files = !!focus || by === 'file';
  const chosen = groups.filter((g) => selected.has(g.tag)).flatMap((g) => g.items);
  const account = data.account;
  const scope = data.scopeVersion;
  function clear(targets: CacheItem[], all = false) {
    const messages = targets.filter((i) => i.kind === 'history').map((i) => i.key);
    const files = targets.filter((i) => i.kind === 'preview').map((i) => i.key);
    if (!targets.length) return;
    open({
      kind: 'confirm',
      danger: true,
      allowOffline: true,
      title: focus ? tr('清理此会话的本机缓存？') : all ? tr('清空本机缓存？') : tr('清理所选缓存？'),
      description: tr(
        '将清理 {0} 个会话的消息缓存和 {1} 份预览文件，共 {2}。服务器原件、本机草稿和已保存的副本不受影响。',
        messages.length,
        files.length,
        sizeLabel(sum(targets)),
      ),
      action: tr('确认清理缓存'),
      onConfirm: async () => {
        if (client.snapshot().account !== account || client.snapshot().scopeVersion !== scope)
          throw Error('connection_lost');
        try {
          // Remove only the keys shown at confirmation, even if more files arrive.
          await Promise.all([
            messages.length ? client.history.clear(messages) : undefined,
            files.length ? clearPreviews(api, files) : undefined,
          ]);
          say(tr('已清理本机缓存'));
        } finally {
          retry();
        }
      },
    });
  }
  const name = (tag: string) => labels.names.get(tag) ?? (tag ? tr('来源已不可用') : tr('未归类'));
  return (
    <div className="form local-previews">
      <div className="row">
        <strong className="clip">{focus ? name(previewTag(focus)) : tr('本机占用')}</strong>
        <span className="fill" />
        <strong>{sizeLabel(sum(items))}</strong>
        <Icon icon={RefreshCw} label={tr('刷新缓存')} size={15} onClick={retry} />
      </div>
      {focus ? (
        <>
          <section className="cache-breakdown">
            {[history, previews].map((list, index) => (
              <div className="row" key={index}>
                <span>{index === 0 ? tr('会话缓存') : tr('预览缓存')}</span>
                <span className="fill" />
                <small>
                  {index === 1 && list.length + tr(' 份文件') + ' · '}
                  {sizeLabel(sum(list))}
                </small>
                <button
                  type="button"
                  disabled={!list.length}
                  className="link danger"
                  onClick={() => clear(list)}
                >
                  {index === 0 ? tr('清理消息') : tr('清理预览')}
                </button>
              </div>
            ))}
          </section>
          <div className="actions">
            <button
              type="button"
              className="link"
              onClick={() => {
                setFocus(undefined);
                reset();
              }}
            >
              {tr('管理全部会话')}
            </button>
            <span className="fill" />
            <button
              type="button"
              className="link danger"
              disabled={!items.length}
              onClick={() => clear(items)}
            >
              {tr('清理此会话缓存')}
            </button>
          </div>
        </>
      ) : (
        <>
          {result.history && <Budget history result={result.history} retry={retry} />}
          {result.preview && <Budget history={false} result={result.preview} retry={retry} />}
          <div className="segments" data-page-tabs>
            {(Object.keys(views) as GroupBy[]).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={by === mode}
                onClick={() => {
                  if (mode !== by) {
                    groupBy(mode);
                    reset();
                  }
                }}
              >
                {tr(views[mode])}
              </button>
            ))}
          </div>
        </>
      )}
      {!focus && by === 'session' && previews.some((i) => !i.session) && (
        <small>{tr('未关联会话的预览列在「未归类」，可按文件查看。')}</small>
      )}
      {groups.length > 0 || (!focus && items.length > 0) ? (
        <div className="actions">
          {!focus && (
            <button
              type="button"
              className="link danger"
              disabled={files && !previews.length}
              onClick={() => clear(files ? previews : items, !files)}
            >
              {files ? tr('清空预览缓存') : tr('清空本机缓存')}
            </button>
          )}
          <span className="fill" />
          <button type="button" className="secondary" disabled={!chosen.length} onClick={() => clear(chosen)}>
            {tr('清理所选')}
            {chosen.length ? ' · ' + selected.size + ' · ' + sizeLabel(sum(chosen)) : ''}
          </button>
        </div>
      ) : null}
      {!groups.length ? (
        <Empty>{files ? tr('暂无本机预览缓存') : tr('暂无本机缓存')}</Empty>
      ) : (
        <div>
          {groups.slice(0, visible).map((group) => {
            const item = group.items[0];
            const id = !files && by === 'session' ? labels.members.get(group.tag) : undefined;
            const origin = item.session || item.bot || item.project;
            return (
              <div className="row cache-entry" key={group.tag}>
                <label className="row cache-check">
                  <input
                    type="checkbox"
                    checked={selected.has(group.tag)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(group.tag);
                      else next.delete(group.tag);
                      select(next);
                    }}
                  />
                  <span className="file-meta">
                    <bdi>{files ? item.name || tr('缓存文件') : name(group.tag)}</bdi>
                    <small>
                      {files ? (
                        <>
                          {!focus && origin ? name(origin) + ' · ' : ''}
                          {sizeLabel(item.size)} · <Time at={item.at} />
                        </>
                      ) : (
                        tr('会话 {0} · 预览 {1}', sizeLabel(group.history), sizeLabel(group.preview))
                      )}
                    </small>
                  </span>
                </label>
                {!files && <strong>{sizeLabel(group.history + group.preview)}</strong>}
                {id && (
                  <Icon
                    label={tr('查看 {0} 的缓存', name(group.tag))}
                    icon={ChevronRight}
                    onClick={() => {
                      setFocus(id);
                      reset();
                    }}
                  />
                )}
              </div>
            );
          })}
          {visible < groups.length && (
            <button type="button" className="link" onClick={() => show((n) => n + pageSize)}>
              {tr('显示更多（剩余 {0} 项）', groups.length - visible)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
