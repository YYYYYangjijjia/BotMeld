import { Reveal } from './Reveal.tsx';
import { tr } from './locale.ts';
import { ProtectionLink } from './ProtectedServices.tsx';
import { WorkspaceWriteAccess } from './Repositories.tsx';
import { useState } from 'react';
import { Minimize2, FolderLock, Blocks, BookOpen, RotateCcw } from 'lucide-react';
import type { HarnessView } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Footer, Row, Loading, Field } from './shared.tsx';

type Target = { memberId?: string; projectId?: string };
export function HarnessLink(target: Target) {
  const { home, data, open } = useUI();
  if (!home.nativeHarness || !data.account?.manage)
    return target.memberId || target.projectId ? null : <ProtectionLink />;
  return (
    <Row
      icon={Blocks}
      titleText={target.memberId || target.projectId ? tr('工作能力与 Skills') : tr('全局默认权限与 Skills')}
      detail={target.memberId ? tr('成员权限') : target.projectId ? tr('项目权限') : tr('默认权限与原生扩展')}
      onClick={() => open({ kind: 'harness', ...target })}
    />
  );
}

const labels = (): Record<string, [string, string]> => ({
  write: [tr('工作区写入'), tr('允许在当前工作目录创建和修改文件')],
  web: [tr('网上搜索'), tr('允许引擎使用原生搜索工具')],
  memory: [tr('继承个人记忆'), tr('使用原生记忆，关闭本会话的自动沉淀')],
  subagents: [tr('原生子代理'), tr('由 Codex 管理，活动归入当前任务')],
  apps: [tr('Codex 应用'), tr('允许使用已连接的外部服务')],
});
function SkillList({ target }: { target: Target }) {
  const { api } = useUI();
  const { value, error, retry } = useRead('skills:' + JSON.stringify(target), () =>
    api.call('skills', target),
  );
  if (!value) return <Loading error={error} retry={retry} />;
  return (
    <div className="native-skills">
      <small>{tr('由 Codex 发现和管理，按需读取。')}</small>
      {value.skills.map((item, index) => (
        <div className="setting" key={index}>
          <span>{item.name}</span>
          <small>{item.enabled ? item.scope : tr('已停用')}</small>
        </div>
      ))}
      {!value.skills.length && <small>{tr('此目录尚未发现 Skills')}</small>}
      {!!value.more && (
        <small>
          {tr('还有')} {value.more} {tr('项')}
        </small>
      )}
      {!!value.warnings && (
        <small>
          {tr('未能读取')} {value.warnings} {tr('项')}
        </small>
      )}
    </div>
  );
}
export function HarnessPanel({compaction, ...target}: Target & {compaction?: boolean}) {
  const { api } = useUI();
  const { value, error, retry } = useRead(
    'harness:' + JSON.stringify(target),
    () => api.call('harness', target),
    true,
  );
  if (!value) return <Loading error={error} retry={retry} />;
  if (compaction && value.compaction)
    return <ContextSettings key={value.compaction.version} target={target} config={value.compaction} />;
  return <Editor key={value.version} view={value} target={target} />;
}

function Editor({ view, target }: { view: HarnessView; target: Target }) {
  const { home, data, back, api, open } = useUI();
  const { run, busy } = useAction();
  const { memberId, projectId } = target;
  const member = home.members.find((m) => m.id === memberId);
  const workspaceId = projectId ?? (member?.scope.kind === 'project' ? member.scope.id : undefined);
  const project = home.projects.find((p) => p.id === workspaceId);
  const name = memberId ? member?.name : projectId ? project?.name : tr('全部助手与项目');
  const [flags, setFlags] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      [...view.items, ...view.extensions]
        .filter((item) => item.custom)
        .map((item) => [item.key, item.enabled]),
    ),
  );
  const global = !memberId && !projectId;
  const [review, setReview] = useState(view.review);
  const [network, setNetwork] = useState<boolean | null>();
  const write = view.items[0];
  const account = view.accountAccess;
  const changeAccess = async () => {
    if (!account || !memberId) return;
    await api.call('saveHarness', {memberId, version:account.version, accountAccess:!account.granted});
    if (account.granted) back();
  };
  const canWrite = write.allowed && (flags.write ?? write.inherited);
  function restriction(reason?: string) {
    if (reason === 'registration') return tr('原生配置中已停用');
    if (reason === 'directory') return tr('此工作目录仅可读取');
    if (reason === 'independent') return tr('独立对话不使用外部服务');
    if (reason === 'global') return tr('全局默认关闭');
    if (reason?.startsWith('project:')) return tr('项目已关闭');
    if (reason?.startsWith('member:')) return tr('所属助手已关闭');
    return tr('服务器限制了此能力');
  }
  const parents = new Set(
    [...view.items, ...view.extensions, ...(view.network ? [view.network] : [])]
      .map((i) => i.blockedBy)
      .filter(
        (scope): scope is string => !!scope && (scope === 'global' || /^(member|project):/.test(scope)),
      ),
  );
  const [skills, show] = useState(false);
  const line = (item: HarnessView['items'][number], label: string, detail: string, external = false) => {
    const blocked = !item.allowed || (external && !canWrite);
    return (
      <label key={item.key} className="setting native-setting">
        <span>
          {label}
          <small>
            {!item.allowed ? restriction(item.blockedBy) : blocked ? tr('先开启上方的工作区写入') : detail}
          </small>
        </span>
        <input
          role="switch"
          type="checkbox"
          disabled={busy || blocked}
          checked={!blocked && (item === view.network
            ? network === null ? item.inherited : network ?? item.enabled
            : flags[item.key] ?? item.inherited)}
          aria-label={label}
          onChange={(e) => {
            if (item === view.network) return setNetwork(e.target.checked);
            const next = { ...flags, [item.key]: e.target.checked };
            if (item.key === 'write' && !e.target.checked)
              for (const ext of [view.items[4], ...view.extensions]) if (next[ext.key]) delete next[ext.key];
            setFlags(next);
          }}
        />
      </label>
    );
  };
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api.call('saveHarness', {
            ...target,
            version: view.version,
            flags,
            ...(view.network && network !== undefined && { network }),
            review: global && !view.reviewLocked ? review : undefined,
          });
          back();
        }, tr('已保存，下轮工作生效'));
      }}
    >
      <section>
        <h3>{name}</h3>
        {view.compaction && <Row icon={Minimize2} titleText={tr('上下文压缩策略')}
          detail={tr('闲置压缩、Worker 自动换会话和原生设置')}
          onClick={() => open({kind:'compaction', ...target})} />}
        {memberId && account && <div className="form">
          <strong>{tr('全部权限 · 服务器账号')}</strong>
          <small>{tr('仅限此 Bot，可跨目录处理文件、联网和运行命令。Worker 按任务授权。高风险操作仍需确认。')}</small>
          {!account.allowed && <small>{tr('需要开启工作区写入、命令联网和自动审批。')}</small>}
          <button type="button" className="secondary" disabled={busy || (!account.granted && !account.allowed)}
            onClick={() => account.granted ? void run(changeAccess, tr('已保存')) : open({
              kind:'confirm', title:tr('开启全部权限'), action:tr('确认开启'), danger:true,
              description:name + '\n' + tr('该 Bot 可使用服务器账号访问其他项目、个人文件和内网。脚本内部的操作无法逐条审查。仅授权给受信任的 Bot。'),
              onConfirm:changeAccess,
            })}>{account.granted ? tr('撤销全部权限') : tr('开启全部权限')}</button>
        </div>}
        {home.managedEngines && memberId && home.members.some(m => m.id === memberId && m.provider && !m.quick) && (
          <small>{tr('工作区写入跟随这里的设置。Codex 的审批方式、应用、插件与 Skills 仅在使用 Codex 时生效。')}</small>
        )}
        {projectId && view.commandTrust && (
          <div className="form">
            <strong>{tr('项目命令审批')}</strong>
            {view.accountReview && <small>{tr('派工 Bot 可决定 Worker 的单次命令，包括远程连接。无需为每个 Worker 设置权限。')}</small>}
            <small>{tr('本项目所有 Bot 和 Worker 符合条件的待审批命令和后续命令将自动批准，明显高风险的操作仍会询问你。脚本可能以服务器账号访问其他文件或网络。可在项目的「工作能力与 Skills」中撤销。')}</small>
            <button type="button" className="secondary"
              disabled={busy || (!view.commandTrust.enabled && (view.review !== 'auto' || !write.enabled))}
              onClick={() => void run(async () => {
                await api.call('saveHarness', {projectId, version: view.commandTrust!.version, commandTrust: !view.commandTrust!.enabled});
                back();
              }, tr('已保存'))}>
              {view.commandTrust.enabled ? tr('撤销自动批准项目命令') : tr('始终允许此项目运行命令')}
            </button>
          </div>
        )}
        {global && view.review && (
          <>
            <Field label={tr('Codex 审批方式')}>
              <select
                value={review}
                disabled={view.reviewLocked || busy}
                onChange={(e) => setReview(e.target.value as typeof review)}
              >
                <option value="auto">{tr('帮我批准')}</option>
                <option value="manual">{tr('由我审批')}</option>
                <option value="sandbox">{tr('仅在沙箱内自动执行')}</option>
              </select>
            </Field>
            <small>
              {view.reviewLocked
                ? tr('已由服务器管理员指定')
                : review === 'auto'
                  ? tr('Codex 自动评估额外授权请求，可能批准或拒绝。只读和共享会话保留原有限制。')
                  : review === 'manual'
                    ? tr('需要额外权限时交给你决定。')
                    : tr('超出沙箱的操作直接拒绝。')}
            </small>
          </>
        )}
        {line(write, ...labels().write)}
        {write.blockedBy === 'directory' && project && home.projectDirectories && data.account?.manage &&
          <WorkspaceWriteAccess project={project} />}
        {line(view.items[1], ...labels().web)}
        {view.network && line(view.network, tr('命令联网'),
          tr('允许 Codex 中的 curl、Python 等访问互联网及服务器可达的内网。共用同一原生会话的窗口也会受影响。'))}
        {view.items.slice(2, 4).map((i) => line(i, ...labels()[i.key]))}
      </section>
      {home.directoryAccess && !projectId && (!memberId || home.members.some(m=>m.id===memberId && m.role==='bot' && !m.quick)) && (
        <Row icon={FolderLock} titleText={tr('服务器目录权限')}
          detail={memberId ? tr('单独设置，Worker 随任务继承') : tr('设置所有 Bot 的默认目录权限')}
          onClick={()=>open({kind:'directories',memberId})} />
      )}
      {(global || account) && <ProtectionLink />}
      <section>
        <Row
          icon={BookOpen}
          titleText={tr('原生 Skills')}
          detail={tr('查看此工作目录可用的技能')}
          aria-expanded={skills}
          onClick={() => show(!skills)}
        />
        <Reveal open={skills}><SkillList target={target} /></Reveal>
      </section>
      <section>
        <h3>{tr('外部服务与插件')}</h3>
        <small>{tr('只开启信任的连接。外部工具可以在文件沙箱之外操作数据。')}</small>
        {global && <small>{tr('开启后，所有未单独关闭的项目和成员都将继承。')}</small>}
        {[...parents].map((scope) => (
          <Row
            key={scope}
            icon={Blocks}
            disabled={busy}
            titleText={
              scope === 'global'
                ? tr('管理全局默认权限')
                : scope.startsWith('project:')
                  ? tr('管理项目权限')
                  : tr('管理所属助手权限')
            }
            onClick={() =>
              open({
                kind: 'harness',
                ...(scope === 'global'
                  ? {}
                  : scope.startsWith('member:')
                    ? { memberId: scope.slice(7) }
                    : { projectId: scope.slice(8) }),
              })
            }
          />
        ))}
        {view.items.slice(4).map((i) => line(i, ...labels()[i.key], true))}
        {view.extensions.map((i) => line(i, i.name, i.group === 'plugins' ? tr('Codex 插件') : 'MCP', true))}
      </section>
      <Footer busy={busy}>
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={() => {
            setFlags({});
            setNetwork(null);
            if (!view.reviewLocked) setReview('auto');
          }}
        >
          <RotateCcw size={14} /> {memberId || projectId ? tr('跟随上级') : tr('恢复默认')}
        </button>
      </Footer>
    </form>
  );
}

type Compaction = NonNullable<HarnessView['compaction']>;
function ContextSettings({target, config}: {target: Target; config: Compaction}) {
  const {api, back, home} = useUI();
  const {run, busy} = useAction();
  const [custom, setCustom] = useState(config.custom);
  const root = !target.memberId && !target.projectId;
  const name = target.memberId ? home.members.find(m => m.id === target.memberId)?.name
    : target.projectId ? home.projects.find(p => p.id === target.projectId)?.name : tr('全部助手与项目');
  const times = [0, 15, 30, 45, 60, 90, 120, 180, 240, 360];
  function field(key: keyof Compaction['inherited'], label: string, options: number[]) {
    const display = (n: number) => {
      if (key.endsWith('Reminder')) return n ? tr('提醒我') : tr('不提醒');
      if (key.endsWith('Rotation')) {
        if (n === 2) return tr('频繁压缩且保留量大或闲置满 24 小时');
        if (n === 1) return tr('仅频繁压缩且保留量大时');
        return tr('关闭自动换会话');
      }
      const native = key === 'claudeWindow' || key === 'antigravityWindow';
      if (native && !n) return tr('自动（引擎决定）');
      if (key === 'minimum' || key === 'maximum' || native) return n/1000+'K tokens';
      return n ? n + tr(' 分钟') : tr('关闭闲置压缩');
    };
    const value = custom[key];
    return <Field label={label}>
      <select aria-label={label} value={value ?? ''} disabled={busy} onChange={e => {
        const next = {...custom};
        if (e.target.value === '') delete next[key];
        else next[key] = Number(e.target.value);
        setCustom(next);
      }}>
        <option value="">{root ? tr('恢复默认') : tr('跟随上级')} · {display(config.inherited[key])}</option>
        {(value !== undefined && !options.includes(value) ? [...options,value] : options)
          .map(n => <option key={n} value={n}>{display(n)}</option>)}
      </select>
    </Field>;
  }
  return <form className="form" onSubmit={e => {
    e.preventDefault();
    void run(async () => {
      await api.call('saveHarness', {...target, version:config.version, compaction:custom});
      back();
    }, tr('已保存'));
  }}>
    <section>
      <h3>{name}</h3>
      <strong>{tr('闲置自动压缩')}</strong>
      <small>{tr('仅限受管会话。按预计窗口提前 5 分钟评估，满足条件才压缩，可能消耗额度。')}</small>
      {field('codex','Codex', times)}
      {field('claude','Claude Code', times.slice(0,5))}
      {field('antigravity','Antigravity', times)}
    </section>
    {config.inherited.codexReminder !== undefined && <section>
      <strong>{tr('Bot 换会话提醒')}</strong>
      <small>{tr('预计值得换会话时显示建议，继续使用原会话无需确认。')}</small>
      {field('codexReminder','Codex Bot',[1,0])}
      {field('claudeReminder','Claude Code Bot',[1,0])}
      {field('antigravityReminder','Antigravity Bot',[1,0])}
    </section>}
    {config.inherited.codexRotation !== undefined && <section>
      <strong>{tr('Worker 自动换会话')}</strong>
      <small>{tr('只在有安全恢复点且交接成本合适时换会话。Bot 仍沿用原会话。')}</small>
      {field('codexRotation','Codex Worker',[0,1,2])}
      {field('claudeRotation','Claude Code Worker',[0,1,2])}
      {field('antigravityRotation','Antigravity Worker',[0,1,2])}
    </section>}
    <section>
      <strong>{tr('用量评估范围')}</strong>
      <small>{tr('按引擎窗口或原生压缩线计算，低于下限取下限，高于上限取上限。')}</small>
      {field('minimum',tr('最低评估线'),[64000,80000,100000])}
      {field('maximum',tr('最高评估线'),[100000,150000,200000,250000,300000,400000,500000,1000000])}
    </section>
    <section>
      {field('claudeWindow',tr('Claude 原生自动压缩窗口'),[0,300000,400000,500000,1000000])}
      <small>{tr('下次启动 Claude 时生效。引擎会预留压缩缓冲区。')}</small>
      {field('antigravityWindow',tr('Antigravity 原生自动压缩线'),[0,300000,400000,512000])}
      <small>{tr('适用于支持此设置的模型和 CLI 1.5.32 及以上版本。建议跟随引擎。')}</small>
    </section>
    <Footer busy={busy}>
      <button className="link" type="button" disabled={busy} onClick={() => setCustom({})}>
        {root ? tr('恢复默认') : tr('跟随上级')}
      </button>
    </Footer>
  </form>;
}
