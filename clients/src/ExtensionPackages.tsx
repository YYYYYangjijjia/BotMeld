import { useRef, useState, type ReactNode } from 'react';
import type { Bundle, Author, Origin } from '../../server/src/extension-packages.ts';
import { value } from './api.ts';
import { memberName, useAction, useRead, useUI } from './context.ts';
import { tr, translated } from './locale.ts';
import { Field, Loading } from './shared.tsx';

const origins = translated({
  native: '引擎原生',
  builtin: 'BotMeld 内置',
  bot: 'Bot 开发',
  admin: '管理员添加',
  import: '外部导入',
});
export function extensionOrigin(origin?: Origin) {
  return origin && origins[origin];
}
export function authorText(a: Author) {
  return [
    extensionOrigin(a.origin),
    a.name,
    a.provider,
    a.modelSource === 'configured' ? tr('配置模型') : undefined,
    a.model,
    new Date(a.at).toLocaleString(),
  ]
    .filter(Boolean)
    .join(' · ');
}
const audienceNames = translated({
  self: '仅作者',
  peers: '同类助手',
  selected: '指定助手或项目',
  all: '授权范围内全部',
});
type Entry = (Bundle['skills'] | Bundle['services'])[number];

async function readBundle(file: File): Promise<Entry[]> {
  if (file.size > 20 * 1024 * 1024) throw Error('extension_limit');
  try {
    const pack = JSON.parse(await file.text()) as Bundle;
    if (
      pack.format !== 'botmeld.extensions' ||
      pack.version !== 1 ||
      !Array.isArray(pack.services) ||
      !Array.isArray(pack.skills)
    )
      throw Error();
    const entries = [...pack.services, ...pack.skills];
    if (entries.length > 4096) throw Error();
    function validate(value: unknown, depth = 0) {
      if (depth > 7) throw Error();
      if (value && typeof value === 'object')
        for (const child of Object.values(value)) validate(child, depth + 1);
    }
    for (const [i, item] of entries.entries()) {
      validate(item);
      if (JSON.stringify(item).length > 420 * 1024) throw Error();
      if (
        typeof item.data.name !== 'string' ||
        typeof item.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(item.sha256) ||
        (i < pack.services.length) !== ('tools' in item.data)
      )
        throw Error();
    }
    return entries;
  } catch {
    throw Error('invalid_extension_package');
  }
}

export function ExtensionPackages({
  select,
  grant,
}: {
  select: (id: string) => void;
  grant: { fields: ReactNode; scope: string; ownerId: string; valid: boolean };
}) {
  const { api, data, online, open, home, say } = useUI();
  const { run, busy } = useAction();
  const [expanded, expand] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [current, choose] = useState('');
  const [confirm, remove] = useState('');
  const [url, change] = useState('');
  const list = useRead(
    'extension-packages:' + data.connectionRevision,
    () => api.call('extensions', { action: 'list' }),
    false,
    expanded,
  );
  const detail = useRead(
    'extension-package:' + current,
    () => api.call('extensions', { action: 'inspect', sha256: current }),
    false,
    expanded && !!current,
  );
  const disabled = !online || busy;
  const save = api.platform.saveFile;
  const enter = (sha256: string) => {
    change('');
    remove('');
    choose(current === sha256 ? '' : sha256);
  };
  const showBuiltin = () => open({ kind: 'connections', search: true });
  function install(item: Entry) {
    const service = 'tools' in item.data;
    if (service && 'transport' in item.data && item.data.transport === 'builtin') return showBuiltin();
    void run(async () => {
      const result = await api.call('extensions', {
        action: service ? 'importService' : 'importSkill',
        entry: item,
      });
      setEntries((items) => items.filter((i) => i !== item));
      list.retry();
      if (result.skillId) open({ kind: 'library', skillId: result.skillId });
      else say(tr('已登记，等待配置连接。'));
    });
  }
  return (
    <details
      className="extension-packages"
      onToggle={(e) => {
        expand(e.currentTarget.open);
        if (!e.currentTarget.open) {
          setEntries([]);
          enter('');
        }
      }}
    >
      <summary>{tr('扩展包与迁移')}</summary>
      {expanded && (
        <div className="form">
          <small>{tr('只包含受管服务目录、已登记源码和 Skill。分享前请检查文件中的私密内容。')}</small>
          <div className="row">
            {save && (
              <button
                disabled={disabled}
                onClick={() =>
                  void run(async () => {
                    const { bundle } = await api.call('extensions', { action: 'export' });
                    if (!bundle) throw Error('invalid_extension_package');
                    if (
                      value(
                        await save(
                          'BotMeld-extensions.json',
                          new TextEncoder().encode(JSON.stringify(bundle)),
                        ),
                      )
                    )
                      say(tr('已保存副本'));
                  })
                }
              >
                {tr('导出全部扩展')}
              </button>
            )}
            <input
              hidden
              type="file"
              accept=".json,application/json"
              ref={input}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file)
                  void run(async () => {
                    setEntries([]);
                    setEntries(await readBundle(file));
                  });
              }}
            />
            <button disabled={disabled} onClick={() => input.current?.click()}>
              {tr('选择扩展包')}
            </button>
          </div>
          {entries.length > 0 && (
            <section>
              <h3>
                {tr('待选安装')} · {entries.length}
              </h3>
              <small>{tr('安装所选 Skill 后请审核，再手动启用。')}</small>
              {entries.map((item, i) => (
                <div className="record" key={item.sha256 + i}>
                  <div className="row">
                    <b className="fill">
                      {'tools' in item.data ? 'MCP' : 'Skill'} · {item.data.name}
                    </b>
                    <button className="link" disabled={disabled} onClick={() => install(item)}>
                      {'tools' in item.data
                        ? item.data.transport === 'builtin'
                          ? tr('豆包搜索')
                          : tr('登记服务')
                        : tr('导入并停用')}
                    </button>
                  </div>
                  <details>
                    <summary>{tr('查看源码与清单')}</summary>
                    <pre>{JSON.stringify(item.data, null, 2)}</pre>
                  </details>
                </div>
              ))}
            </section>
          )}
          {!list.value ? (
            <Loading error={list.error} retry={list.retry} />
          ) : (
            !!list.value.packages.length && (
              <section>
                <h3>{tr('已登记的服务包')}</h3>
                {list.value.packages.map((p) => (
                  <div className="record" key={p.sha256}>
                    <button
                      className="link"
                      aria-expanded={current === p.sha256}
                      onClick={() => enter(p.sha256)}
                    >
                      {p.name} · {p.transport} · {p.tools.length} {p.serviceId ? '✓' : ''}
                    </button>
                    {current === p.sha256 &&
                      (!detail.value?.source ? (
                        <Loading error={detail.error} retry={detail.retry} />
                      ) : (
                        <div className="form">
                          <small>{authorText(p.author)}</small>
                          {p.creator && (
                            <small>
                              {memberName(home, p.creator)} · {audienceNames[p.audience?.mode ?? 'self']}
                            </small>
                          )}
                          <details>
                            <summary>
                              {tr('查看源码与清单')} ·{' '}
                              {detail.value.source.files.length ? tr('含源码') : tr('服务目录，无源码')}
                            </summary>
                            <pre>{JSON.stringify(detail.value.source, null, 2)}</pre>
                          </details>
                          {p.serviceId ? (
                            <button onClick={() => select(p.serviceId!)}>{tr('服务详情')}</button>
                          ) : p.transport === 'builtin' ? (
                            <button onClick={showBuiltin}>{tr('豆包搜索')}</button>
                          ) : (
                            <>
                              <small>
                                {tr('请在 Server 上审核并部署代码。关联后仍需测试、选择工具并启用。')}
                              </small>
                              <Field label={tr('本机服务地址或别名')}>
                                <input
                                  autoComplete="off"
                                  autoCapitalize="none"
                                  value={url}
                                  placeholder={p.transport === 'stdio' ? 'stdio://' : 'https://'}
                                  onChange={(e) => change(e.target.value)}
                                />
                              </Field>
                              {grant.fields}
                              {p.creator && <small>{tr('作者可在此范围内分享或收回使用权。')}</small>}
                              <button
                                disabled={disabled || !grant.valid || !url.trim()}
                                onClick={() =>
                                  void run(async () => {
                                    const result = await api.call('extensions', {
                                      action: 'connect',
                                      sha256: p.sha256,
                                      url: url.trim(),
                                      scope: grant.scope,
                                      ownerId: grant.scope === 'global' ? undefined : grant.ownerId,
                                    });
                                    if (result.serviceId) select(result.serviceId);
                                  })
                                }
                              >
                                {tr('连接已部署的服务')}
                              </button>
                            </>
                          )}
                          {!p.serviceId && (
                            <button
                              className="link"
                              disabled={disabled}
                              onClick={() => {
                                if (confirm !== current) return remove(current);
                                void run(async () => {
                                  await api.call('extensions', { action: 'discard', sha256: p.sha256 });
                                  enter('');
                                  list.retry();
                                });
                              }}
                            >
                              {confirm === current ? tr('确认删除') : tr('移除未绑定的包')}
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                ))}
              </section>
            )
          )}
        </div>
      )}
    </details>
  );
}
