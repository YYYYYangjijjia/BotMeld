import { useRef, useState } from 'react';
import { value } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { tr, translated } from './locale.ts';
import { Loading } from './shared.tsx';
import { extensionOrigin } from './ExtensionPackages.tsx';
import type { Origin } from '../../server/src/extension-packages.ts';

const kinds = translated({
  skill: '自定义 Skill',
  service: 'MCP 扩展',
  shape: '角色与 Worker',
  item: '配饰',
  motion: '动效',
  theme: '主题与高亮',
  card: '监控卡片',
});
const results = translated({
  unchanged: '内容相同',
  created: '已导入',
  updated: '已替换',
  skipped: '已跳过冲突',
  dependency_skipped: '依赖冲突',
});
type Kind = keyof typeof kinds;
type Entry = {
  kind: Kind;
  id: string;
  name: string;
  origin: string;
  scope?: { kind: 'bot' | 'project' | 'device' | 'global'; id: string };
  version: number;
  sources?: string[];
};
type Page = {
  items: Entry[];
  targets: Record<'bot' | 'project' | 'source', { id: string; name: string }[]>;
  bundle?: unknown;
  results?: { id: string; status: keyof typeof results; missing?: string[] }[];
};
const key = (e: Entry) => e.kind + ':' + e.id;
export function Resources() {
  const { api, online, say } = useUI();
  const { run, busy } = useAction();
  const call = async (op: string, args = {}) =>
    (await api.call('extensions', { action: 'resources', op, ...args })) as unknown as Page;
  const list = useRead('resources', () => call('list'));
  const selectFile = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<{ page: Page; bundle: unknown }>();
  const [selected, choose] = useState<string[]>();
  const [mapping, map] = useState<Record<string, string>>({});
  const [policy, change] = useState('skip');
  const [report, setReport] = useState<Page['results']>();
  const save = api.platform.saveFile;
  const page = source?.page ?? list.value;
  if (!page) return <Loading error={list.error} retry={list.retry} />;
  const ids = selected ?? page.items.map(key);
  const controls = new Map<string, 'bot' | 'project' | 'source'>();
  const selectedSet = new Set(ids);
  for (const e of page.items) {
    if (e.scope && (e.scope.kind === 'project' || e.scope.kind === 'bot'))
      controls.set(e.scope.kind + ':' + e.scope.id, e.scope.kind);
    for (const s of e.sources ?? []) if (!s.startsWith('$')) controls.set('source:' + s, 'source');
  }
  const reset = () => {
    choose(undefined);
    map({});
    change('skip');
    setReport(undefined);
  };
  function toggle(items: Entry[]) {
    const next = new Set(ids);
    const add = items.some((e) => !next.has(key(e)));
    for (const e of items)
      if (add) next.add(key(e));
      else next.delete(key(e));
    choose([...next]);
    setReport(undefined);
  }
  const submit = () =>
    run(async () => {
      if (source) {
        const data = await call('import', { ids, policy, mapping, bundle: source.bundle });
        setReport(data.results);
        list.retry();
      } else if (save) {
        const { bundle } = await call('export', { ids });
        if (!bundle) throw Error('invalid_extension_package');
        if (value(await save('BotMeld-resources.json', new TextEncoder().encode(JSON.stringify(bundle)))))
          say(tr('已保存副本'));
      }
    });
  return (
    <div className="form">
      <small>{tr('只迁移自定义内容，自动包含依赖。分享前请检查文件中的私密内容。')}</small>
      <div className="row">
        <input
          ref={selectFile}
          hidden
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file)
              void run(async () => {
                if (file.size > 16 * 1024 * 1024) throw Error('extension_limit');
                let bundle: unknown;
                try {
                  bundle = JSON.parse(await file.text());
                } catch {
                  throw Error('invalid_extension_package');
                }
                const data = await call('inspect', { bundle });
                reset();
                setSource({ page: data, bundle });
              });
          }}
        />
        <button
          disabled={busy || !online}
          onClick={() => {
            if (source) {
              reset();
              setSource(undefined);
            } else selectFile.current?.click();
          }}
        >
          {source ? tr('返回资源库') : tr('打开资源包')}
        </button>
        <button onClick={() => toggle(page.items)} disabled={busy || !page.items.length}>
          {ids.length === page.items.length ? tr('清空选择') : tr('选择全部')}
        </button>
      </div>
      {source && (
        <section>
          <small>{tr('导入不会启用 Skill 或连接服务。未映射的数据源保留为待配置。')}</small>
          {[...controls].map(([id, kind]) => (
            <label key={id} style={{ overflowWrap: 'anywhere' }}>
              {id}
              <select
                value={mapping[id] ?? ''}
                onChange={(e) => {
                  map({ ...mapping, [id]: e.target.value });
                  setReport(undefined);
                }}
              >
                <option value="">{kind === 'source' ? tr('待配置') : tr('选择目标')}</option>
                {page.targets[kind]
                  .filter((v) => !v.id.startsWith('$'))
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.id}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          <label>
            {tr('内容冲突时')}
            <select value={policy} onChange={(e) => change(e.target.value)}>
              <option value="skip">{tr('保留现有内容')}</option>
              <option value="copy">{tr('另存为副本')}</option>
              <option value="replace">{tr('替换现有内容')}</option>
            </select>
          </label>
        </section>
      )}
      {(source || save) && (
        <button className="primary" disabled={busy || !online || !ids.length} onClick={() => void submit()}>
          {source ? tr('导入所选') : tr('导出所选')} · {ids.length}
        </button>
      )}
      {report && (
        <section aria-live="polite">
          {report.map((r) => (
            <div key={r.id} style={{ overflowWrap: 'anywhere' }}>
              {page.items.find((x) => key(x) === r.id)?.name} · {results[r.status]}{' '}
              {r.missing?.length ? tr('待配置') + ' ' + r.missing.join(', ') : ''}
            </div>
          ))}
        </section>
      )}
      {Object.entries(kinds).map(([kind, label]) => {
        const items = page.items.filter((v) => v.kind === kind);
        if (!items.length) return null;
        return (
          <section key={kind}>
            <label className="row">
              <input
                type="checkbox"
                checked={items.every((v) => selectedSet.has(key(v)))}
                onChange={() => toggle(items)}
              />
              <strong>
                {label} · {items.length}
              </strong>
            </label>
            {items.map((e) => (
              <label className="row" key={key(e)}>
                <input type="checkbox" checked={selectedSet.has(key(e))} onChange={() => toggle([e])} />
                <span style={{ overflowWrap: 'anywhere' }}>
                  {e.name}{' '}
                  <small>
                    v{e.version} ·{' '}
                    {e.origin === 'private'
                      ? tr('此设备')
                      : (extensionOrigin(e.origin as Origin) ?? tr('自定义资源'))}
                    {e.scope && ['project', 'bot'].includes(e.scope.kind) ? ' · ' + e.scope.id : ''}
                  </small>
                </span>
              </label>
            ))}
          </section>
        );
      })}
      {!page.items.length && <small>{tr('尚无自定义资源')}</small>}
    </div>
  );
}
