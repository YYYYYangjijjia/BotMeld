import type { SearchStats } from '../../server/src/monitors/accounts.ts';
import { health, searchMetrics, summary } from './serviceHealth.ts';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, Pin, Plug, Plus, RefreshCw, Search, Trash2, Undo2 } from 'lucide-react';
import type { ConnectionPage, ServiceView } from '../../server/src/connections.ts';
import { value, type Home } from './api.ts';
import { memberName, type Sheet, useAction, useRead, useUI } from './context.ts';
import { explain } from './errors.ts';
import { locale, tr, translated } from './locale.ts';
import { connectionPinKey, useMonitors } from './monitorState.tsx';
import { Field, Icon, Loading, Row, Spin } from './shared.tsx';
import './connections.css';
import { ExtensionPackages, extensionOrigin } from './ExtensionPackages.tsx';

type Target = { memberId?: string; projectId?: string };
type Page = Extract<Sheet, { kind: 'connections' }>;
type Tab = NonNullable<Page['tab']>;
type Save = Pick<ServiceView, 'name' | 'url' | 'scope' | 'ownerId' | 'blocked' | 'allowed'> & {
  token?: string;
  clearToken?: boolean;
  reuseFrom?: string;
};
type SearchSave = Pick<ServiceView, 'scope' | 'ownerId' | 'blocked' | 'allowed'> & {
  credentials: 'shared' | 'dedicated';
  cacheSeconds: number;
  accessKey?: string;
  secretKey?: string;
};
type Apply = (
  action: 'save' | 'saveSearch' | 'test' | 'enable' | 'disable' | 'undo' | 'remove',
  changes?: Save | SearchSave,
) => Promise<void>;

const statuses = translated({
  draft: '待配置',
  disabled: '已停用',
  untested: '待测试',
  error: '连接失败',
  ready: '已启用',
});
const sections = translated({
  details: '服务详情',
  tools: '工具与权限',
  usage: '调用记录',
  edit: '编辑连接',
});
const scopes = translated({ global: '全局共享', project: '项目专属', bot: 'Bot 专属' });
const toggle = (set: string[], item: string) =>
  set.includes(item) ? set.filter((id) => id !== item) : [...set, item];

function scopeText(home: Home, service: Pick<ServiceView, 'scope' | 'ownerId'>) {
  const { scope, ownerId } = service;
  const name =
    scope === 'bot' ? memberName(home, ownerId) : home.projects.find((p) => p.id === ownerId)?.name;
  return scope !== 'global' && name ? scopes[scope] + ' · ' + name : scopes[scope];
}

const serviceName = (s: ServiceView) => s.search ? tr('豆包搜索') : s.name;

export function SearchUsage({ stats }: { stats: SearchStats }) {
  const { rate, time } = searchMetrics(stats);
  return (
    <div className="mon-service">
      <div className="mon-billing">
        <b>{tr('本地统计 · {0}', stats.month)}</b>
        <span><small>{tr('API 请求')}</small><strong>{stats.requests}</strong></span>
        <span><small>{tr('成功率')}</small><strong>{rate}</strong></span>
        <span><small>{tr('平均响应')}</small><strong>{time}</strong></span>
        <span><small>{tr('缓存命中 / 合并')}</small><strong>{stats.cached} / {stats.merged}</strong></span>
      </div>
      <small>{tr('统计包含连接测试。缓存命中和合并请求不重复计费。共享免费额度和实际费用以火山引擎账单为准。')}</small>
    </div>
  );
}

export function ConnectionLink(target: Target) {
  const { home, data, open } = useUI();
  if (!home.connections || !data.account?.manage) return null;
  return (
    <Row
      icon={Plug}
      titleText={tr('MCP 服务')}
      detail={tr('服务连接、工具权限与调用记录')}
      onClick={() => open({ kind: 'connections', ...target })}
    />
  );
}

export function LibraryLink(target: Target) {
  const { home, data, open } = useUI();
  if (!home.library || !data.account?.manage) return null;
  return (
    <Row
      icon={BookOpen}
      titleText={tr('Skill 库')}
      detail={tr('管理全局、项目与 Bot 的 Skills')}
      onClick={() => open({ kind: 'library', ...target })}
    />
  );
}

export function ConnectionPin({ service: s }: { service: ServiceView }) {
  const { open } = useUI();
  const reading = useMonitors().items.find(
    (m) => s.monitorProvider && m.provider === s.monitorProvider,
  )?.reading;
  const current = s.status === 'ready' && reading?.kind === 'service' ? reading : undefined;
  const label = current ? health[current.state] : statuses[s.status];
  return (
    <div
      className="mon-cell"
      data-health={current ? (current.state === 'verified' ? 'ok' : 'warn') : s.issue ? 'warn' : 'unknown'}
    >
      <button
        className="mon-card"
        aria-description={serviceName(s) + ' · ' + label}
        aria-label={tr('服务详情') + ' · ' + serviceName(s)}
        onClick={() => open({ kind: 'connections', serviceId: s.serviceId })}
      >
        <span className="mon-name">
          <Plug size={14} />
          <b className="clip">{serviceName(s)}</b>
          <span className="mon-dot" />
        </span>
        <small className="clip">{current?.search ? summary(current) : label}</small>
      </button>
    </div>
  );
}

function PinService({ service: s }: { service: ServiceView }) {
  const { prefs, setPrefs } = useMonitors();
  const { phone } = useUI();
  const id = connectionPinKey(s.serviceId);
  const pinned = prefs.pins.includes(id);
  return (
    <Icon
      icon={Pin}
      className="mon-pin"
      aria-pressed={pinned}
      label={(pinned ? tr('取消置顶') : phone ? tr('置顶到消息页速览') : tr('置顶到左栏')) + ' · ' + serviceName(s)}
      onClick={() => setPrefs({ ...prefs, collapsed: pinned && prefs.collapsed, pins: toggle(prefs.pins, id) })}
    />
  );
}

function List({
  page,
  target,
  select,
  retry,
}: {
  page: ConnectionPage;
  target: Target;
  select: (id: string | null) => void;
  retry: () => void;
}) {
  const { home, online, open, data } = useUI();
  const grant = useScope(undefined, {});
  const member = home.members.find((m) => m.id === target.memberId);
  const title = member?.name ?? home.projects.find((p) => p.id === target.projectId)?.name ?? 'BotMeld';
  return (
    <div className="form mcp">
      <section>
        <div className="row">
          <h3 className="fill">
            {title} · {tr('受管服务')} <small>{page.services.length}</small>
          </h3>
          {member?.role !== 'worker' && (
            <button className="link" disabled={!online} onClick={() => select(null)}>
              <Plus size={15} />
              {tr('添加服务')}
            </button>
          )}
          <Icon label={tr('同步最新状态')} icon={RefreshCw} onClick={retry} disabled={!online} />
        </div>
        {!page.services.length && (
          <p className="notice">{tr('没有可显示的服务。接入后先测试连接，再选择可用工具。')}</p>
        )}
        {page.services.map((s) => (
          <div className="row" key={s.serviceId}>
            <Row
              titleText={serviceName(s)}
              onClick={() => select(s.serviceId)}
              detail={[
                extensionOrigin(s.origin),
                scopeText(home, s),
                tr('已授权 {0} / {1}', s.allowed.length, s.count),
                s.duplicate && tr('可能重复'),
              ]
                .filter(Boolean)
                .join(' · ')}
              tail={
                <span className={s.issue ? 'caution' : ''}>
                  {s.enabled && !s.usable && !s.issue ? tr('当前范围不可用') : statuses[s.status]}
                </span>
              }
            />
            <PinService service={s} />
          </div>
        ))}
        <small>{tr('Worker 只能使用任务获准的工具。')}</small>
      </section>
      {home.extensionPackages && !target.memberId && !target.projectId &&
        <ExtensionPackages key={data.scopeVersion} select={select} grant={grant}/>}
      <section>
        <div className="row">
          <h3 className="fill">{tr('原生 MCP 与插件')}</h3>
          {home.nativeHarness && (
            <button className="link" onClick={() => open({ kind: 'harness', ...target })}>
              {tr('检查权限')}
            </button>
          )}
        </div>
        {page.native.map((n, i) => (
          <div key={i} className="record">
            <b>{n.name}</b>
            <span>
              {n.provider} · {n.kind}
              {n.duplicate && ' · ' + tr('可能重复')}
            </span>
          </div>
        ))}
        <small>
          {page.native.length
            ? tr('原生配置由对应引擎管理，实际可用性取决于会话与引擎。')
            : tr('未发现可列出的原生配置。')}
        </small>
      </section>
    </div>
  );
}

function origin(url: string) {
  const value = URL.parse(url);
  return value?.protocol === 'https:' && !value.username && !value.password && !value.search && !value.hash
    ? value.origin
    : undefined;
}

type EditProps = { page: ConnectionPage; service?: ServiceView; target: Target; apply: Apply };
function useScope(s: ServiceView | undefined, target: Target) {
  const { home } = useUI();
  const [scope, setScope] = useState<Save['scope']>(
    s?.scope ?? (target.memberId ? 'bot' : target.projectId ? 'project' : 'global'),
  );
  const [ownerId, setOwner] = useState(s?.ownerId ?? target.memberId ?? target.projectId ?? '');
  const owners =
    scope === 'bot'
      ? home.members.filter((m) => m.role === 'bot' && !m.archived && !m.quick && !m.direct)
      : home.projects;
  const valid = scope === 'global' || owners.some((m) => m.id === ownerId);
  return {
    scope, ownerId, valid,
    fields: (
      <div className="fields">
        <Field label={tr('使用范围')}>
          <select
            value={scope}
            onChange={(e) => {
              const next = e.target.value as Save['scope'];
              setScope(next);
              setOwner((next === 'bot' ? target.memberId : target.projectId) ?? '');
            }}
          >
            {(['global', 'project', 'bot'] as const).map((k) => (
              <option value={k} key={k}>
                {scopes[k]}
              </option>
            ))}
          </select>
        </Field>
        {scope !== 'global' && (
          <Field label={scope === 'bot' ? 'Bot' : tr('项目')}>
            <select value={ownerId} required onChange={(e) => setOwner(e.target.value)}>
              <option value="" disabled>
                {tr('请选择')}
              </option>
              {owners.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
    ),
  };
}

function SearchEditor({ service: s, page, target, apply, busy }: EditProps & { busy: boolean }) {
  const { online, open, home } = useUI();
  const { scope, ownerId, fields, valid } = useScope(s, target);
  const [source, choose] = useState<string>(s?.search?.credentials ?? '');
  const [seconds, change] = useState(String(s?.search?.cacheSeconds ?? 300));
  const keep = s?.search?.credentials === 'dedicated';
  const [replace, setReplace] = useState(false);
  const enter = source === 'dedicated' && (!keep || replace);
  const ak = useRef<HTMLInputElement>(null);
  const sk = useRef<HTMLInputElement>(null);
  const available = source === 'dedicated' || (source === 'shared' && page.sharedIam);

  return (
    <form className="form" autoComplete="off" onSubmit={(e) => {
      e.preventDefault();
      if (!valid || !available || busy || (source !== 'dedicated' && source !== 'shared')) return;
      const changes: SearchSave = {
        scope, ownerId: scope === 'global' ? undefined : ownerId,
        allowed: s?.allowed ?? [], blocked: s?.blocked ?? [],
        credentials: source, cacheSeconds: Number(seconds),
      };
      open({
        kind: 'confirm', title: tr('保存连接'), action: tr('确认保存'),
        description: [
          tr('豆包搜索') + ' · ' + scopeText(home, changes),
          source === 'shared' ? tr('复用 Server 的火山引擎 IAM') : tr('使用搜索专用 IAM'),
          tr('保存后服务将停用，请核对权限再启用。'),
        ].join('\n'),
        onConfirm: async () => {
          if (!enter) return apply('saveSearch', changes);
          // Keep credentials out of React state, the confirmation stack and saved drafts.
          const accessKey = ak.current?.value.trim();
          const secretKey = sk.current?.value.trim();
          if (!accessKey || !secretKey) throw Error('invalid_search');
          try {
            await apply('saveSearch', { ...changes, accessKey, secretKey });
          } finally {
            if (ak.current) ak.current.value = '';
            if (sk.current) sk.current.value = '';
          }
        },
      });
    }}>
      <small>{tr('仅在获准的 Bot 或 Worker 主动搜索时向火山引擎发送查询。连接测试也会发起一次搜索。')}</small>
      <Field label={tr('凭据来源')} hint={tr('仅使用火山引擎 IAM AK/SK，不能使用豆包语音 API Key。')}>
        <select value={source} required onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>{tr('请选择')}</option>
          <option value="shared" disabled={!page.sharedIam}>
            {page.sharedIam ? tr('复用 Server 的火山引擎 IAM') : tr('Server 未配置共享 IAM')}
          </option>
          <option value="dedicated">{tr('使用搜索专用 IAM')}</option>
        </select>
      </Field>
      {source === 'dedicated' && keep && (
        <label className="mcp-choice">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          {tr('更换已保存的搜索凭据')}
        </label>
      )}
      {enter && (
        <>
          <Field label="Access Key">
            <input type="password" ref={ak} required minLength={8} maxLength={512} pattern="[!-~]+" autoComplete="new-password" spellCheck={false} />
          </Field>
          <Field label="Secret Key">
            <input type="password" ref={sk} required minLength={8} maxLength={512} pattern="[!-~]+" autoComplete="new-password" spellCheck={false} />
          </Field>
        </>
      )}
      {fields}
      <Field label={tr('缓存时长（秒）')} hint={tr('同一任务和授权范围内复用相同查询。设为 0 关闭缓存。')}>
        <input type="number" min={0} max={3600} step={1} value={seconds} required onChange={(e) => change(e.target.value)} />
      </Field>
      <footer className="actions">
        <button disabled={!available || !valid || !online || busy} type="submit" className="primary">
          {tr('保存连接')}
        </button>
      </footer>
    </form>
  );
}

function Editor({ page, service: s, target, apply }: EditProps) {
  const { open, online, home, say } = useUI();
  const { fields, scope, ownerId, valid } = useScope(s, target);
  const [name, setName] = useState(s?.name ?? '');
  const [address, setAddress] = useState(s?.url ?? '');
  const [auth, setAuth] = useState(s?.configured ? 'keep' : 'token');
  const token = useRef<HTMLInputElement>(null);
  const url = address.trim();
  const stdio = /^stdio:\/\/[a-zA-Z0-9_.-]+$/.test(url);
  const same = s?.url === url;
  const keep = same && s.configured;
  const dest = origin(url);
  const sources = page.services.filter(
    (item) =>
      !item.search &&
      item.serviceId !== s?.serviceId &&
      item.configured &&
      !item.authSource &&
      !item.deviceToken &&
      dest &&
      origin(item.url) === dest,
  );
  const native = page.nativeAuth?.filter((entry) => dest && entry.url === url) ?? [];
  const source = native.find((entry) => entry.sourceId === auth);
  const share = sources.find((item) => item.serviceId === auth);
  const nativeWarning =
    source &&
    tr('允许 Server 在访问此地址时运行「{0}」的原生认证程序。凭据不会复制到 BotMeld。', source.name);
  const invalid =
    !name.trim() || (!stdio && !dest) || !valid;
  function changeAddress(next: string) {
    setAddress(next);
    // A new destination always requires a fresh credential decision.
    if (token.current?.value) {
      token.current.value = '';
      say(tr('地址已更改，请重新填写访问令牌。'));
    }
    setAuth(next.trim() === s?.url && s.configured ? 'keep' : 'token');
  }
  return (
    <form
      className="form"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        const changed =
          !same || (s?.configured && auth !== 'keep') || !!token.current?.value || !!share || !!source;
        const draft: Save = {
          name: name.trim(),
          url,
          scope,
          ownerId: scope === 'global' ? undefined : ownerId,
          blocked: s?.blocked ?? [],
          allowed: changed ? [] : (s?.allowed ?? []),
        };
        const authText =
          nativeWarning ||
          (stdio
            ? tr('服务器预注册程序')
            : share
              ? tr('复用「{0}」的凭据', share.name)
              : auth === 'keep'
                ? tr('保留已保存的凭据')
                : token.current?.value
                  ? tr('保存新的访问令牌')
                  : tr('不使用凭据'));
        open({
          kind: 'confirm',
          title: tr('保存连接'),
          action: tr('确认保存'),
          description: [
            draft.name + ' · ' + scopeText(home, draft),
            url,
            authText,
            changed
              ? tr('请核对服务地址。保存后需重新测试、授权并启用。')
              : tr('保存后服务将停用，请核对权限再启用。'),
          ].join('\n'),
          onConfirm: async () => {
            // Read only after a human confirms the destination. No credentials in the dialog stack or chat.
            const value = token.current?.value.trim();
            await apply('save', {
              ...draft,
              ...(value
                ? { token: value }
                : source
                  ? { reuseFrom: source.sourceId }
                  : share
                    ? { reuseFrom: share.serviceId }
                    : s?.configured && auth !== 'keep'
                      ? { clearToken: true }
                      : {}),
            });
            if (token.current) token.current.value = '';
          },
        });
      }}
    >
      {!s && page.templates.length > 0 && (
        <Field label={tr('服务模板')}>
          <select
            value={page.templates.some((t) => t.url === url) ? url : ''}
            onChange={(e) => {
              const template = page.templates.find((t) => t.url === e.target.value);
              changeAddress(template?.url ?? '');
              setName(template?.name ?? '');
            }}
          >
            <option value="">{tr('自定义连接')}</option>
            {page.templates.map((t) => (
              <option key={t.url} value={t.url}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={tr('服务名称')}>
        <input value={name} required maxLength={120} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field
        label={tr('服务地址')}
        hint={tr('使用 HTTPS 地址或服务器预注册的 stdio://名称。地址中请勿填写凭据。')}
      >
        <input
          aria-label={tr('服务地址')}
          value={address}
          type="url"
          maxLength={500}
          required
          spellCheck={false}
          aria-invalid={!!url && !dest && !stdio}
          onChange={(e) => changeAddress(e.target.value)}
        />
      </Field>
      {!stdio && (
        <>
          <Field label={tr('认证方式')}>
            <select value={auth} onChange={(e) => setAuth(e.target.value)}>
              {keep && <option value="keep">{tr('保留已保存的凭据')}</option>}
              <option value="token">{tr('访问令牌')} · Bearer</option>
              <option value="none">{tr('不使用凭据')}</option>
              {native.map((entry) => (
                <option key={entry.sourceId} value={entry.sourceId}>
                  {tr('使用原生认证 · {0}', entry.name)}
                </option>
              ))}
              {sources.map((item) => (
                <option key={item.serviceId} value={item.serviceId}>
                  {tr('复用「{0}」的凭据', item.name)}
                </option>
              ))}
            </select>
          </Field>
          {nativeWarning && <small className="caution">{nativeWarning}</small>}
          {auth === 'token' && (
            <Field label={tr('访问令牌')} hint={tr('仅提交给 Server，保存后不回显。请勿在聊天中发送令牌。')}>
              <input
                aria-label={tr('访问令牌')}
                type="password"
                ref={token}
                autoComplete="new-password"
                minLength={8}
                maxLength={4096}
                required={!!keep}
                pattern="[!-~]+"
                spellCheck={false}
                placeholder={keep ? undefined : tr('公开服务可留空')}
              />
            </Field>
          )}
        </>
      )}
      {fields}
      <footer className="actions">
        <button disabled={invalid || !online} type="submit" className="primary">
          {tr('保存连接')}
        </button>
      </footer>
    </form>
  );
}

function Permissions({ page, service: s, target, apply }: EditProps & { service: ServiceView }) {
  const { home, api, open, online } = useUI();
  const [allowed, allow] = useState(s.allowed);
  const [blocked, block] = useState(s.blocked);
  const [input, search] = useState('');
  const [query, filter] = useState('');
  const [offset, move] = useState(0);
  useEffect(() => {
    if (query === input.trim()) return;
    const id = window.setTimeout(() => {
      filter(input.trim());
      move(0);
    }, 220);
    return () => window.clearTimeout(id);
  }, [input, query]);
  const more = !!query || offset > 0;
  const args = { ...target, serviceId: s.serviceId, query, offset };
  const result = useRead('tools:' + JSON.stringify(args), () => api.call('connections', args), false, more);
  const subset = more ? result.value : page;
  const stale = !!subset && subset.services.find((t) => t.serviceId === s.serviceId)?.version !== s.version;
  const members = home.members.filter((m) => !m.quick && !m.direct && !m.archived);
  const changed = (set: string[], prev: string[]) =>
    set.length !== prev.length || set.some((k) => !prev.includes(k));
  const dirty = changed(allowed, s.allowed) || changed(blocked, s.blocked);
  const save = () =>
    open({
      kind: 'confirm',
      title: tr('保存权限'),
      action: tr('确认授权'),
      description: [
        serviceName(s) + ' · ' + scopeText(home, s),
        s.url,
        tr('允许调用的工具') + ' · ' + (allowed.join(', ') || tr('无')),
        blocked.length && tr('禁用成员') + ' · ' + blocked.map((id) => memberName(home, id)).join(', '),
        tr('保存后服务将停用。重新启用后，成员可直接调用所选工具，可能产生费用、发送数据或修改外部内容。'),
      ]
        .filter(Boolean)
        .join('\n'),
      onConfirm: () => s.search
        ? apply('saveSearch', {
            credentials: s.search.credentials, cacheSeconds: s.search.cacheSeconds,
            scope: s.scope, ownerId: s.ownerId, blocked, allowed,
          })
        : apply('save', { name: s.name, url: s.url, scope: s.scope, ownerId: s.ownerId, blocked, allowed }),
    });
  return (
    <div className="form">
      <div>
        <b>{scopeText(home, s)}</b>
        <small className="block">{tr('更改会影响此范围内所有成员。Worker 仍需任务授权。')}</small>
      </div>
      <details className="more-options">
        <summary>
          {tr('禁用成员')} · {blocked.length}
        </summary>
        <div className="mcp-checks scroll">
          {members.map((m) => (
            <label key={m.id} className="mcp-choice">
              <input
                type="checkbox"
                checked={blocked.includes(m.id)}
                onChange={() => block(toggle(blocked, m.id))}
              />
              <span>
                {m.name}
                <small>
                  {m.role === 'worker' && ' · Worker'} ·{' '}
                  {m.scope.kind === 'project'
                    ? home.projects.find((p) => p.id === m.scope.id)?.name
                    : tr('全局助手')}
                </small>
              </span>
            </label>
          ))}
        </div>
      </details>
      <div>
        <div className="search-bar">
          <Search size={16} />
          <input
            type="search"
            aria-label={tr('搜索工具')}
            placeholder={tr('按工具名称或描述搜索')}
            maxLength={120}
            value={input}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <small className="block">{tr('工具说明与只读标记来自服务商，请自行核对风险。')}</small>
      </div>
      {stale ? (
        <p className="problem">{tr('服务版本已变化，请刷新后核对。')}</p>
      ) : !subset || input.trim() !== query ? (
        <Loading error={result.error} retry={result.retry} />
      ) : !subset.tools.length ? (
        <small>{query ? tr('没有匹配的工具。') : tr('请先测试连接获取工具列表。')}</small>
      ) : (
        <div>
          <div className="mcp-checks scroll" key={query + ':' + offset}>
            {subset.tools.map((tool) => (
              <label className="mcp-choice" key={tool.name}>
                <input
                  type="checkbox"
                  aria-label={tool.name}
                  checked={allowed.includes(tool.name)}
                  onChange={() => allow(toggle(allowed, tool.name))}
                />
                <span>
                  <b>{tool.name}</b>
                  {tool.readOnly && <small> · {tr('标为只读')}</small>}
                  <small className="block">{tool.description}</small>
                </span>
              </label>
            ))}
          </div>
          {(subset.offset > 0 || subset.tools.length < subset.total) && (
            <div className="row">
              <button
                className="link"
                onClick={() => move(Math.max(0, subset.offset - 50))}
                disabled={!subset.offset}
              >
                {tr('上一页')}
              </button>
              <small className="fill">
                {subset.offset + 1}–{subset.offset + subset.tools.length} / {subset.total}
              </small>
              <button
                className="link"
                onClick={() => move(subset.offset + subset.tools.length)}
                disabled={subset.offset + subset.tools.length >= subset.total}
              >
                {tr('下一页')}
              </button>
            </div>
          )}
        </div>
      )}
      <footer className="actions">
        <span className="push">{tr('已授权 {0} / {1}', allowed.length, s.count)}</span>
        {!!allowed.length && (
          <button className="link" onClick={() => allow([])}>
            {tr('清空选择')}
          </button>
        )}
        <button className="primary" onClick={save} disabled={!online || !dirty || stale}>
          {tr('保存权限')}
        </button>
      </footer>
    </div>
  );
}

const outcomes: Record<string, string> = translated({
  running: '运行中',
  success: '成功',
  empty: '未返回数据',
  error: '执行失败',
  cancelled: '已取消',
  uncertain: '执行状态待核对',
});
function Usage({ page, service: s }: { page: ConnectionPage; service: ServiceView }) {
  const { home } = useUI();
  const reading = useMonitors().items.find(
    (m) => s.monitorProvider && m.provider === s.monitorProvider,
  )?.reading;
  return (
    <section>
      <h3>
        {tr('累计调用 {0} 次', s.calls)} · {tr('最近 {0} 条', page.usage.length)}
      </h3>
      {reading?.kind === 'service' && (
        <small>
          {summary(reading)} · {health[reading.state]}
        </small>
      )}
      {page.usage.map((entry, i) => (
        <div key={i} className="mcp-call">
          <div>
            <b>{entry.tool}</b>
            <small className="block">
              {[
                entry.provider === 'test' && s.search ? tr('测试连接') : memberName(home, entry.memberId),
                entry.delivery === 'cache' ? tr('缓存命中') :
                  entry.delivery === 'merged' ? tr('合并请求') :
                  entry.delivery === 'api' ? tr('API 请求') : entry.provider,
                entry.projectId &&
                  (home.projects.find((p) => p.id === entry.projectId)?.name ?? entry.projectId),
                entry.taskId && tr('任务 {0}', entry.taskId),
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
          <div>
            <span className={['success', 'running'].includes(entry.status) ? '' : 'caution'}>
              {entry.problem && entry.status !== 'uncertain'
                ? health[entry.problem]
                : (outcomes[entry.status] ?? tr('状态未知'))}{' '}
              {entry.httpStatus}
            </span>{' '}
            · {entry.status === 'running' ? '—' : entry.ms + ' ms'}
            <small className="block">{new Date(entry.at).toLocaleString(locale())}</small>
          </div>
        </div>
      ))}
    </section>
  );
}

function Login({ service: s, refresh }: { service: ServiceView; refresh: () => void }) {
  const { api, open, online } = useUI();
  const { run, busy } = useAction();
  const [ticket, set] = useState<ConnectionPage['login']>();
  const [checked, check] = useState(false);
  if (!s.oauth) return null;
  async function request(action: 'login' | 'poll') {
    const result = await api.post('connection', { action, serviceId: s.serviceId, version: s.version });
    set(result.login);
    check(action === 'poll');
    if (!result.login) refresh();
  }
  return (
    <div className="form">
      {ticket ? (
        <>
          <span>
            {tr('在授权页面输入设备码')} · <b>{ticket.code}</b>
          </span>
          <small>
            {ticket.verification} · {tr('有效期至')} {new Date(ticket.expiresAt).toLocaleTimeString(locale())}
          </small>
          <div className="wrap">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void run(() => api.platform.external(ticket.verification).then(value))}
            >
              {tr('打开授权页面')}
            </button>
            <button
              className="secondary"
              disabled={busy || !online}
              onClick={() => void run(() => request('poll'))}
            >
              {tr('检查授权结果')}
            </button>
            <button className="link" disabled={busy} onClick={() => set(undefined)}>
              {tr('取消')}
            </button>
          </div>
          {checked && <small>{tr('仍在等待授权，请稍后再次检查。')}</small>}
        </>
      ) : (
        <button
          className="secondary"
          disabled={busy || !online}
          onClick={() =>
            open({
              kind: 'confirm',
              title: tr('OAuth 授权'),
              action: tr('申请设备码'),
              description: [
                s.name,
                s.url,
                s.oauth?.verification,
                s.oauth?.scope,
                tr('成功后将替换此连接的凭据并停用服务，需要重新测试和授权工具。'),
              ].join('\n'),
              onConfirm: () => request('login'),
            })
          }
        >
          {tr('OAuth 授权')}
        </button>
      )}
    </div>
  );
}

function Details({
  service: s,
  apply,
  tab,
  refresh,
  busy,
}: {
  service: ServiceView;
  apply: Apply;
  tab: (tab: Tab) => void;
  refresh: () => void;
  busy: boolean;
}) {
  const { home, online, open } = useUI();
  const { run, busy: running } = useAction();
  const waiting = !online || busy || running;
  const confirm = (action: 'undo' | 'enable' | 'remove', label: string, message: string) =>
    open({
      kind: 'confirm',
      title: label,
      action: label,
      danger: action === 'remove',
      description: [serviceName(s) + ' · ' + scopeText(home, s), s.url, message].join('\n'),
      onConfirm: () => apply(action),
    });
  const authText = s.search
    ? s.search.credentials === 'shared' ? tr('复用 Server 的火山引擎 IAM') : tr('使用搜索专用 IAM')
    : s.url.startsWith('stdio:')
    ? tr('服务器预注册程序')
    : 'Streamable HTTP · ' + (s.authSource ?? (s.configured ? tr('凭据已保存') : tr('不使用凭据')));
  return (
    <div className="form">
      <div className="mcp-summary">
        <div className="row">
          <b>{statuses[s.status]}</b>
          <span className="fill">{scopeText(home, s)}</span>
        </div>
        <span dir="ltr">{s.url}</span>
        <small>{authText}</small>
        {s.checkedAt && (
          <small>
            {tr('最近检查')} · {new Date(s.checkedAt).toLocaleString(locale())}
          </small>
        )}
        {s.issue && (
          <p className="problem" role="alert">
            {explain(s.issue)}
          </p>
        )}
        {s.duplicate && (
          <small className="caution">{tr('发现相似配置，请检查原生与受管服务是否重复。')}</small>
        )}
        {s.oauth && <Login key={s.version} service={s} refresh={refresh} />}
        {s.enabled && !s.usable && !s.issue && <small className="caution">{tr('当前范围不可用')}</small>}
      </div>
      {s.search && <SearchUsage stats={s.search.stats} />}
      <div className="wrap">
        <button
          className={s.checkedAt && !s.issue ? 'secondary' : 'primary'}
          disabled={waiting}
          onClick={() => s.search ? open({
            kind: 'confirm',
            title: tr('测试连接'),
            action: tr('确认测试'),
            description: tr('将向火山引擎发送一次公开示例查询，可能消耗免费额度或产生费用。'),
            onConfirm: () => apply('test'),
          }) : void run(() => apply('test'))}
        >
          {running ? <Spin /> : <RefreshCw size={15} />}
          {tr('测试连接')}
        </button>
        {s.enabled ? (
          <button className="secondary" disabled={waiting} onClick={() => void run(() => apply('disable'))}>
            {tr('停用服务')}
          </button>
        ) : (
          <button
            className="primary"
            disabled={waiting || !s.allowed.length || !s.checkedAt || !!s.issue}
            onClick={() =>
              confirm(
                'enable',
                tr('启用服务'),
                [
                  s.allowed.join(', '),
                  tr('启用后，获准成员可直接调用以上工具。请确认费用、数据访问和写入风险。'),
                ].join('\n'),
              )
            }
          >
            {tr('启用服务')}
          </button>
        )}
        {s.canUndo && (
          <button
            className="link"
            disabled={waiting}
            onClick={() =>
              confirm('undo', tr('撤销上次修改'), tr('撤销后服务将停用。请核对恢复的配置与授权范围再启用。'))
            }
          >
            <Undo2 size={15} />
            {tr('撤销上次修改')}
          </button>
        )}
      </div>
      {s.checkedAt && !s.allowed.length && !s.issue ? (
        <small>
          {s.count ? tr('在「工具与权限」中选择工具并保存后，即可启用服务。') : tr('服务未返回可用工具。')}
        </small>
      ) : null}
      <div>
        <Row
          titleText={tr('工具与权限')}
          detail={
            tr('已授权 {0} / {1}', s.allowed.length, s.count) +
            ' · ' +
            tr('禁用成员') +
            ' ' +
            s.blocked.length
          }
          onClick={() => tab('tools')}
        />
        <Row
          titleText={tr('调用记录')}
          detail={tr('累计调用 {0} 次', s.calls)}
          onClick={() => tab('usage')}
        />
      </div>
      <footer className="actions">
        <button
          className="link danger"
          disabled={waiting}
          onClick={() =>
            confirm('remove', tr('移除服务'), tr('将移除此连接并停止所有成员对它的调用。原生配置会保留。'))
          }
        >
          <Trash2 size={15} />
          {tr('移除服务')}
        </button>
      </footer>
    </div>
  );
}

export function ConnectionsPanel({ memberId, projectId, serviceId, search, tab: initial }: Page) {
  const { home, data, api, online, say } = useUI();
  // Undefined shows the scoped list. Null opens a new, unsaved connection.
  const [id, select] = useState<string | null | undefined>(serviceId);
  const [tab, choose] = useState<Tab>(initial ?? 'details');
  const [revision, sync] = useState(0);
  const [busy, setBusy] = useState(false);
  const target = memberId ? { memberId } : projectId ? { projectId } : {};
  const request = { ...target, serviceId: id || undefined };
  const manage = !!(home.connections && data.account?.manage);
  const {
    value: page,
    error,
    retry,
  } = useRead(
    'connections:' + JSON.stringify(request) + ':' + revision,
    async () => {
      const page = await api.call('connections', request);
      // The dedicated entry opens the same scoped grant and call history as the MCP list.
      const existing = search && !id && page.services.find((item) => item.search);
      return existing ? api.call('connections', { serviceId: existing.serviceId }) : page;
    },
    false,
    manage,
  );
  const { prefs, setPrefs } = useMonitors();
  if (!manage) return <p className="notice">{tr('请使用管理设备查看服务连接。')}</p>;
  const s = page?.services.find((item) => item.serviceId === (page.selected ?? id));
  function show(next?: string | null) {
    select(next);
    choose('details');
  }
  const apply: Apply = async (action, changes) => {
    setBusy(true);
    try {
      const result = await api.post('connection', {
        action,
        serviceId: s?.serviceId,
        version: s?.version,
        ...changes,
      });
      if (action === 'remove' && s && prefs.pins.includes(connectionPinKey(s.serviceId)))
        setPrefs({ ...prefs, pins: toggle(prefs.pins, connectionPinKey(s.serviceId)) });
      if (action === 'test') {
        const changed = result.services.find((item) => item.serviceId === s?.serviceId);
        if (changed)
          say(changed.issue ? explain(changed.issue) : tr('测试通过，发现 {0} 个工具', changed.count));
      }
      const moved =
        changes &&
        (projectId || memberId) &&
        changes.scope !== 'global' &&
        changes.ownerId !== (changes.scope === 'bot' ? memberId : projectId);
      show(action === 'remove' || moved ? undefined : (result.selected ?? s?.serviceId));
      sync((v) => v + 1);
    } finally {
      setBusy(false);
    }
  };
  if (!search && id === undefined && page) return <List page={page} target={target} select={show} retry={retry} />;
  return (
    <div className="form mcp">
      <div className="row">
        {!search && id !== undefined && (
          <Icon icon={ChevronLeft} label={tr('服务列表')} onClick={() => show()} disabled={busy} />
        )}
        <h3 className="fill">{s ? serviceName(s) : search ? tr('豆包搜索') : id === null ? tr('添加服务') : tr('受管服务')}</h3>
        {s && (
          <>
            <PinService service={s} />
            <Icon icon={RefreshCw} label={tr('同步最新状态')} onClick={retry} disabled={busy || !online} />
          </>
        )}
      </div>
      {!page ? (
        <Loading error={error} retry={retry} />
      ) : search && !s && !id ? (
        <SearchEditor page={page} target={target} apply={apply} busy={busy} />
      ) : id === null ? (
        <Editor page={page} target={target} apply={apply} />
      ) : !s ? (
        <p className="notice">{tr('连接已移除或不在当前范围内。')}</p>
      ) : (
        <>
          <div className="segments" data-page-tabs>
            {(['details', 'tools', 'usage', 'edit'] as const).map((k) => (
              <button key={k} aria-pressed={tab === k} disabled={busy} onClick={() => choose(k)}>
                {sections[k]}
              </button>
            ))}
          </div>
          {tab === 'details' && (
            <Details service={s} refresh={() => sync((v) => v + 1)} apply={apply} tab={choose} busy={busy} />
          )}
          {tab === 'tools' && (
            <Permissions service={s} page={page} target={target} key={s.version} apply={apply} />
          )}
          {tab === 'edit' && (s.search ? (
            <SearchEditor page={page} service={s} target={target} key={s.version} apply={apply} busy={busy} />
          ) : (
            <Editor page={page} service={s} target={target} key={s.version} apply={apply} />
          ))}
          {tab === 'usage' && <Usage page={page} service={s} />}
        </>
      )}
    </div>
  );
}
