import { tr } from './locale.ts';
import { useState } from 'react';
import { Blocks, BookOpen, RotateCcw } from 'lucide-react';
import type { HarnessView } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Footer, Row, Loading } from './shared.tsx';

type Target = { memberId?: string; projectId?: string };
export function HarnessLink(target: Target) {
  const { home, data, open } = useUI();
  if (!home.nativeHarness || !data.account?.manage) return null;
  return (
    <Row
      icon={Blocks}
      titleText={tr("工作能力与 Skills")}
      detail={target.memberId ? tr('成员权限') : target.projectId ? tr('项目权限') : tr('默认权限与原生扩展')}
      onClick={() => open({ kind: 'harness', ...target })}
    />
  );
}

const labels = (): Record<string, [string, string]> => ({
  write: [tr('工作区写入'), tr('允许在当前工作目录创建和修改文件')],
  web: [tr('网上搜索'), tr('使用 Codex 原生搜索，命令行网络仍受限')],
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
      <small>{tr("由 Codex 发现和管理，按需读取。")}</small>
      {value.skills.map((item, index) => (
        <div className="setting" key={index}>
          <span>{item.name}</span>
          <small>{item.enabled ? item.scope : tr('已停用')}</small>
        </div>
      ))}
      {!value.skills.length && <small>{tr("此目录尚未发现 Skills")}</small>}
      {!!value.more && <small>{tr("还有")} {value.more} {tr("项")}</small>}
      {!!value.warnings && <small>{tr("未能读取")} {value.warnings} {tr("项")}</small>}
    </div>
  );
}
export function HarnessPanel(target: Target) {
  const { api } = useUI();
  const { value, error, retry } = useRead('harness:' + JSON.stringify(target), () =>
    api.call('harness', target),
  );
  if (!value) return <Loading error={error} retry={retry} />;
  return <Editor key={value.version} view={value} target={target} />;
}

function Editor({ view, target }: { view: HarnessView; target: Target }) {
  const { home, back, api } = useUI();
  const { run, busy } = useAction();
  const { memberId, projectId } = target;
  const name = memberId
    ? home.members.find((m) => m.id === memberId)?.name
    : projectId
      ? home.projects.find((p) => p.id === projectId)?.name
      : tr('全部助手与项目');
  const [flags, setFlags] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      [...view.items, ...view.extensions]
        .filter((item) => item.custom && item.allowed)
        .map((item) => [item.key, item.enabled]),
    ),
  );
  const [skills, show] = useState(false);
  const line = (item: HarnessView['items'][number], label: string, detail: string, external = false) => {
    const blocked = !item.allowed || (external && flags.write === false);
    return (
      <label key={item.key} className="setting native-setting">
        <span>
          {label}
          <small>
            {blocked ? (external ? tr('需允许工作区写入和上级访问') : tr('受服务器或上级范围限制')) : detail}
          </small>
        </span>
        <input
          role="switch"
          type="checkbox"
          disabled={busy || blocked}
          checked={!blocked && (flags[item.key] ?? item.inherited)}
          aria-label={label}
          onChange={(e) => setFlags({ ...flags, [item.key]: e.target.checked })}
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
          await api.call('saveHarness', { ...target, version: view.version, flags });
          back();
        }, tr('已保存，下轮工作生效'));
      }}
    >
      <section>
        <h3>{name}</h3>
        {view.items.slice(0, 4).map((i) => line(i, ...labels()[i.key]))}
      </section>
      <section>
        <Row
          icon={BookOpen}
          titleText={tr("原生 Skills")}
          detail={tr("查看此工作目录可用的技能")}
          aria-expanded={skills}
          onClick={() => show(!skills)}
        />
        {skills && <SkillList target={target} />}
      </section>
      <section>
        <h3>{tr("外部服务与插件")}</h3>
        <small>{tr("只开启信任的连接。外部工具可以在文件沙箱之外操作数据。")}</small>
        {view.items.slice(4).map((i) => line(i, ...labels()[i.key], true))}
        {view.extensions.map((i) => line(i, i.name, i.group === 'plugins' ? tr('Codex 插件') : 'MCP', true))}
      </section>
      <Footer busy={busy}>
        <button type="button" className="link" disabled={busy} onClick={() => setFlags({})}>
          <RotateCcw size={14} /> {memberId || projectId ? tr('跟随上级') : tr('恢复默认')}
        </button>
      </Footer>
    </form>
  );
}
