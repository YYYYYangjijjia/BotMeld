import { createRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { ProtectedService, ProtectionView } from './api.ts';
import { useUI } from './context.ts';
import { code, explain } from './errors.ts';
import { tr } from './locale.ts';
import { Footer, Loading, Row, Time } from './shared.tsx';

export type ProtectionControls = {
  leave: (next: () => void) => void;
  refresh: () => void;
};

export function ProtectionLink() {
  const { data, home, open } = useUI();
  if (!home.protectedServices) return null;
  const pending = data.account?.manage && home.protectedServices.pending;
  return (
    <Row
      icon={ShieldCheck}
      titleText={tr('受保护服务')}
      detail={pending ? tr('当前服务器 · {0} 项待审批', pending) : tr('当前服务器 · 全局生效')}
      onClick={() => open({ kind: 'protectedServices', controls: createRef() })}
    />
  );
}

type Proposal = ProtectionView['pending'][number];
type Draft = { version: number; services: ProtectedService[]; edits: Map<string, boolean> };
type Change = { toggles: { id: string; enabled: boolean }[] } | { proposalId: string; approve: boolean };

function description(item: ProtectedService) {
  const endpoints = new Set(item.listeners?.map(({ protocol, port }) => protocol.toUpperCase() + ' ' + port));
  const info = endpoints.size
    ? [...endpoints]
    : (item.units ?? item.executables?.map((path) => path.split('/').at(-1)) ?? []);
  const brief = info.slice(0, 3).join(' / ') + (info.length > 3 ? '…' : '');
  return [item.description, brief].filter(Boolean).join(' · ');
}

function Review({
  proposal,
  disabled,
  decide,
}: {
  proposal: Proposal;
  disabled: boolean;
  decide: (approve: boolean) => void;
}) {
  const { command, cwd, actor, at, summary, approved, changes } = proposal;
  return (
    <details className="protection-review">
      <summary>
        <strong>{actor}</strong> · <Time at={at} /> ·{' '}
        {command ? (approved ? tr('已批准一次 · 尚未使用') : tr('单次命令授权')) : tr('保护配置变更')}
        <p>{summary}</p>
      </summary>
      {command && (
        <>
          {cwd && (
            <small>
              {tr('工作目录 ·')} <bdi>{cwd}</bdi>
            </small>
          )}
          <pre>{command}</pre>
        </>
      )}
      {changes.map(({ before, after }, index) => (
        <div className="protection-diff" key={index}>
          <strong>
            {before ? (after ? tr('修改保护') : tr('移除保护')) : tr('新增保护')} ·{' '}
            {after?.name ?? before?.name}
          </strong>
          {before && (
            <>
              <small>{tr('变更前')}</small>
              <pre>{JSON.stringify(before, null, 2)}</pre>
            </>
          )}
          {after && (
            <>
              <small>{tr('变更后')}</small>
              <pre>{JSON.stringify(after, null, 2)}</pre>
            </>
          )}
        </div>
      ))}
      <div className="actions">
        <button className="secondary" type="button" disabled={disabled} onClick={() => decide(false)}>
          {approved ? tr('撤销本次授权') : tr('拒绝')}
        </button>
        {!approved && (
          <button className="primary" type="button" disabled={disabled} onClick={() => decide(true)}>
            {command ? tr('批准本次') : tr('批准变更')}
          </button>
        )}
      </div>
    </details>
  );
}

export function ProtectedServices({ controls }: { controls: Ref<ProtectionControls> }) {
  const { api, client, data, home, online, say } = useUI();
  const { version, revision, pending } = home.protectedServices ?? {};
  const manager = !!data.account?.manage;
  const [snapshot, show] = useState<ProtectionView>();
  // Pin edits to the version the user actually saw. A background read must never rebase a draft.
  const [draft, edit] = useState<Draft>();
  const [readError, readFailed] = useState('');
  const [writeError, report] = useState('');
  const [saving, save] = useState(false);
  const [loading, load] = useState(false);
  const [discard, ask] = useState<() => void>();
  const serial = useRef(0);
  const refresh = useCallback(
    async (reset = false) => {
      const request = ++serial.current;
      load(true);
      try {
        const latest = await api.call('protectedServices');
        if (request !== serial.current) return;
        show(latest);
        if (reset) {
          edit(undefined);
          report('');
        }
        readFailed('');
      } catch (e) {
        if (request === serial.current) readFailed(code(e));
      } finally {
        if (request === serial.current) load(false);
      }
    },
    [api],
  );
  useEffect(() => {
    if (online && version !== undefined && !saving) void refresh();
    return () => {
      serial.current++;
    };
  }, [online, version, revision, pending, manager, saving, refresh]);

  useImperativeHandle(controls, () => ({
    leave(next) {
      if (saving) return;
      if (discard) ask(undefined);
      else if (draft) ask(() => next);
      else next();
    },
    refresh() {
      if (!online || saving || loading || discard) return;
      if (draft) ask(() => () => void refresh(true));
      else void refresh(true);
    },
  }));

  if (discard)
    return (
      <div className="form">
        <p role="alert">{tr('有未保存的服务保护更改，是否放弃？')}</p>
        <div className="actions">
          <button className="secondary" type="button" onClick={() => ask(undefined)}>
            {tr('继续编辑')}
          </button>
          <button
            className="primary destructive"
            type="button"
            onClick={() => {
              ask(undefined);
              discard();
            }}
          >
            {tr('放弃更改')}
          </button>
        </div>
      </div>
    );
  if (version === undefined) return <Loading error={tr('连接恢复后可刷新')} />;
  const problem = readError || writeError;
  const message = !online ? tr('连接恢复后可刷新') : problem ? explain(problem) : undefined;
  if (!snapshot) return <Loading error={message} retry={online ? () => void refresh(true) : undefined} />;
  const base = draft ?? snapshot;
  const stale =
    base.version !== snapshot.version || version > base.version || writeError === 'stale_settings';
  const locked = !online || !manager || saving || loading;
  const warning = stale ? tr('服务保护已在其他设备更新。请刷新后重新核对。') : message;
  const alert = warning && (
    <small className="caution" role="alert">
      {warning}
    </small>
  );
  async function apply(change: Change) {
    if (locked || stale) return;
    save(true);
    try {
      const result = await api.call('saveProtectedServices', { version: base.version, ...change });
      show(result);
      edit(undefined);
      report('');
      say('toggles' in change ? tr('服务保护已保存') : tr('已处理授权请求'));
      client.schedule(0);
    } catch (e) {
      report(code(e));
    } finally {
      save(false);
    }
  }
  return (
    <form
      className="form protection"
      aria-busy={loading || saving}
      onSubmit={(e) => {
        e.preventDefault();
        if (draft) void apply({ toggles: Array.from(draft.edits, ([id, enabled]) => ({ id, enabled })) });
      }}
    >
      <h3>
        {tr('当前服务器 · 全局生效')} · v{base.version}
      </h3>
      {manager && snapshot.pending.length > 0 && (
        <section>
          <h3>{tr('授权请求')}</h3>
          {draft && <small>{tr('保存开关更改会使待审申请及未使用的授权失效。')}</small>}
          {snapshot.pending.map((p) => (
            <Review
              key={p.id}
              proposal={p}
              disabled={locked || !!draft || stale || p.baseVersion !== snapshot.version}
              decide={(approve) => void apply({ proposalId: p.id, approve })}
            />
          ))}
        </section>
      )}
      <section>
        {!manager && <small>{tr('只读')}</small>}
        {base.services.map((item) => (
          <label className="setting native-setting" key={item.id}>
            <span>
              <bdi>{item.name}</bdi>
              <small>{description(item)}</small>
            </span>
            <input
              role="switch"
              type="checkbox"
              disabled={locked || stale}
              aria-label={item.name}
              checked={draft?.edits.get(item.id) ?? item.enabled}
              onChange={(e) => {
                const edits = new Map(draft?.edits);
                if (e.target.checked === item.enabled) edits.delete(item.id);
                else edits.set(item.id, e.target.checked);
                edit(edits.size ? { version: base.version, services: base.services, edits } : undefined);
              }}
            />
          </label>
        ))}
        {!base.services.length && <small>{tr('暂无动态保护的服务')}</small>}
      </section>
      <small>{tr('系统关机、重启及影响 BotMeld Server 正常运行的操作始终需要人类授权。')}</small>
      {manager ? (
        <Footer busy={saving} disabled={!draft || locked || stale}>
          {alert}
          {draft && <small className="fill">{tr('已修改 {0} 项', draft.edits.size)}</small>}
        </Footer>
      ) : (
        alert
      )}
    </form>
  );
}
