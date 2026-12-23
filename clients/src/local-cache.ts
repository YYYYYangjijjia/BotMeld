import { previewTag, type previewDirectory } from './preview-cache.ts';

export type CacheDirectory = Awaited<ReturnType<typeof previewDirectory>>;
export type CacheType = 'history' | 'preview';
export type GroupBy = 'session' | 'bot' | 'project' | 'file';
export type CacheItem = CacheDirectory['items'][number] & { kind: CacheType };
export type CacheGroup = { tag: string; history: number; preview: number; items: CacheItem[] };

// The two stores are independent. Never infer a session from the Bot tag:
// several Workers can have the same Bot, and old previews have no session tag.
export function localItems(history?: CacheDirectory, preview?: CacheDirectory, sid?: string) {
  const tag = sid === undefined ? undefined : previewTag(sid);
  const items: CacheItem[] = [];
  for (const kind of ['history', 'preview'] as const) {
    const dir = kind === 'history' ? history : preview;
    for (const item of dir?.items ?? []) {
      if (tag === undefined || tag === item.session) items.push({ ...item, kind });
    }
  }
  return items;
}

export function cacheGroups(items: CacheItem[], by: GroupBy) {
  const groups = new Map<string, CacheGroup>();
  for (const item of items) {
    if (by === 'file' && item.kind !== 'preview') continue;
    const tag = by === 'file' ? item.key : (item[by] ?? '');
    let group = groups.get(tag);
    if (!group) {
      group = { tag, history: 0, preview: 0, items: [] };
      groups.set(tag, group);
    }
    group.items.push(item);
    group[item.kind] += item.size;
  }
  return [...groups.values()].sort((a, b) =>
    by === 'file' ? b.items[0].at - a.items[0].at : b.history + b.preview - (a.history + a.preview),
  );
}
