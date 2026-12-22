import {BotPreference} from './DevicePreferences.tsx';
import { tr,locale } from './locale.ts';
import { knownReason } from './errors.ts';
import { useState, type ReactNode } from 'react';
import {
  Archive,
  ArrowRight,
  CirclePlus,
  FolderPlus,
  Pause,
  Play,
  Square,
  MessageSquare,
  Pin,
  Plus,
  RotateCcw,
  UserPlus,
  X,
} from 'lucide-react';
import { operationId, type Project, type Prop } from './api.ts';
import { caption, type Sheet, useAction, useUI } from './context.ts';
import { Avatar, Field, Footer, Icon, projectIcons, Row } from './shared.tsx';
import { pets, shape, workerTools } from './portraits.ts';
import { Appearance } from './PetStudio.tsx';
import { ChatChoice, ModelPicker } from './Preferences.tsx';
import { HarnessLink } from './Harness.tsx';
import { ConnectionLink, LibraryLink } from './Connections.tsx';
import { VoiceLink } from './VoiceSettings.tsx';
import { RepositoryAccess, type Preview } from './Repositories.tsx';
import { presetLocation, type Choice, type Spec, type Role } from './presets.ts';
import { person, starters } from './starterPresets.ts';

const categoryLabels = (): Record<string, string> => ({
  messages: tr('消息'), system_tools: tr('系统工具'), mcp_tools: tr('MCP 工具'),
  memory_files: tr('记忆文件'), skills: 'Skills', system_prompt: tr('系统提示词'),
  mcp_instructions: tr('MCP 服务器指令'), autocompact_buffer: tr('自动压缩缓冲区'), free_space: tr('可用空间'),
});

function Preset({
  label,
  items,
  valid,
  save,
  remove,
  apply,
}: {
  label: string;
  items: { name: string }[];
  valid: boolean;
  save: (name: string) => Promise<boolean | undefined>;
  remove: (name: string) => Promise<boolean | undefined>;
  apply?: (i: number) => void;
}) {
  const { data, open, say, home } = useUI();
  const { busy, run } = useAction();
  const [input, edit] = useState('');
  const name = input.trim();
  const exists = items.some((item) => item.name === name);
  const stored = presetLocation(home.serverPresets, data.account?.persistent);
  const commit = async () => {
    if (await save(name)) say(tr('已保存到') + stored);
  };
  const change = (drop: boolean) => {
    if (busy || !name || (!drop && !valid)) return;
    if (!exists) {
      void run(commit);
      return;
    }
    const action = drop ? tr('删除') : tr('更新');
    open({
      kind: 'confirm',
      title: tr('{0}{1}',action,locale()==='en'?label.toLowerCase():label),
      action,
      allowOffline: !home.serverPresets,
      danger: drop,
      description: tr('「{0}」只影响{1}的预设，已经创建的成员不会改变。',name,stored),
      onConfirm: async () => {
        if (drop) {
          if (await remove(name)) edit('');
        } else await commit();
      },
    });
  };
  return (
    <details className="more-options presets">
      <summary>
        {label} · {stored}
      </summary>
      {items.length > 0 && (
        <div className="wrap">
          {items.map((item, i) => (
            <button
              key={item.name}
              type="button"
              className="chip"
              aria-pressed={input === item.name}
              onClick={() => {
                edit(item.name);
                apply?.(i);
              }}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <input
          aria-label={tr('{0}名称',label)}
          placeholder={tr('{0}名称',label)}
          maxLength={48}
          value={input}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              change(false);
            }
          }}
        />
        <button
          type="button"
          className="link"
          disabled={busy || !name || !valid}
          onClick={() => change(false)}
        >
          {tr('{0}{1}',exists ? tr('更新') : tr('保存'),locale()==='en'?label.toLowerCase():label)}
        </button>
        {exists && (
          <button type="button" className="link danger" disabled={busy} onClick={() => change(true)}>
            {tr("删除")}
          </button>
        )}
      </div>
    </details>
  );
}
function Identity({
  spec,
  update,
  children,
}: {
  spec: Spec;
  update: (p: Spec) => void;
  children?: ReactNode;
}) {
  const {
    data: { presets },
    client,
  } = useUI();
  const others = (name: string) => presets.roles.filter((item) => item.name !== name);
  const [previous, remember] = useState<Pick<Role, 'title' | 'instructions'>>();
  function applyRole({ title, instructions }: Pick<Role, 'title' | 'instructions'>) {
    remember(previous ?? { title: spec.title, instructions: spec.instructions });
    update({ ...spec, title, instructions });
  }
  return (
    <>
      <div className="wrap role-starters" role="group" aria-label={tr("常用角色")}>
        <small>{tr("常用角色")}</small>
        {starters().roles.map((role) => (
          <button
            type="button"
            className="chip"
            key={role.title}
            title={role.instructions}
            aria-pressed={spec.title === role.title && spec.instructions === role.instructions}
            onClick={() => applyRole(role)}
          >
            {role.title}
          </button>
        ))}
        {previous && (
          <Icon
            icon={RotateCcw}
            label={tr("还原职责与指令")}
            size={14}
            onClick={() => {
              update({ ...spec, ...previous });
              remember(undefined);
            }}
          />
        )}
      </div>
      <div className="fields">
        <Field label={tr("名字")}>
          <input
            required
            maxLength={120}
            value={spec.name}
            onChange={(e) => update({ ...spec, name: e.target.value })}
            placeholder={tr("给成员起个名字")}
          />
        </Field>
        <Field label={tr("职责")}>
          <input
            maxLength={60}
            value={spec.title}
            onChange={(e) => update({ ...spec, title: e.target.value })}
            placeholder={tr("可选，如文献评审")}
          />
        </Field>
      </div>
      <Field label={tr("工作指令")}>
        <textarea
          rows={3}
          maxLength={4000}
          value={spec.instructions}
          onChange={(e) => update({ ...spec, instructions: e.target.value })}
          placeholder={tr("可选。希望它遵循哪些原则，交付什么？")}
        />
      </Field>
      <Preset
        label={tr("角色预设")}
        items={presets.roles}
        valid={!!(spec.title.trim() || spec.instructions.trim())}
        apply={(i) => applyRole(presets.roles[i])}
        save={(name) =>
          client.setPresets({
            ...presets,
            roles: [...others(name), { name, title: spec.title, instructions: spec.instructions }],
          })
        }
        remove={(name) => client.setPresets({ ...presets, roles: others(name) })}
      />
      {children}
    </>
  );
}
function DelegationPreference({ spec, update }: { spec: Spec; update: (s: Spec) => void }) {
  return (
    <Field label={tr('派工偏好')}>
      <textarea rows={2} maxLength={320} value={spec.delegation ?? ''}
        onChange={e => update({ ...spec, delegation: e.target.value })}
        placeholder={tr('例如，简单修改自己做，写代码优先交给 Codex，论文复核优先 Claude。')} />
      <small>{tr('留空由助手判断。你当次的要求优先，偏好不会改变权限。')}</small>
    </Field>
  );
}
function metadata(s: Spec) {
  return {
    provider: s.provider,
    model: s.model,
    effort: s.effort,
    title: s.title.trim() || null,
    instructions: s.instructions.trim() || null,
    delegation: s.delegation === undefined ? undefined : s.delegation.trim() || null,
    pet: s.pet,
  };
}
function projectStyle(icon: string, set: (s: string) => void, color: string, choose: (s: string) => void) {
  return (
    <details className="more-options">
      <summary>{tr("项目图标与颜色")}</summary>
      <div className="wrap">
        {Object.entries(projectIcons).map(([key, Glyph]) => (
          <button
            key={key}
            type="button"
            aria-label={key}
            className="icon"
            aria-pressed={icon === key}
            onClick={() => set(key)}
          >
            <Glyph size={18} color={color} />
          </button>
        ))}
      </div>
      <div className="wrap">
        {['#64748B', '#2466DC', '#8387ED', '#AB7299', '#D97934', '#4D9973', '#3993A4'].map((hue) => (
          <button
            className="dot"
            type="button"
            key={hue}
            aria-label={hue}
            aria-pressed={color === hue}
            style={{ background: hue }}
            onClick={() => choose(hue)}
          />
        ))}
      </div>
    </details>
  );
}
export function ProjectEditor({ project, repository }: { project?: Project; repository?: Preview }) {
  const { home, api, go, open, back, close, showProject, showBot, data, client } = useUI(),
    { busy, run } = useAction();
  const { templates } = data.presets;
  const others = (name: string) => templates.filter((item) => item.name !== name);
  const manager = home.members.find((m) => m.id === project?.coordinatorId);
  const [writable, allowWrites] = useState(false);
  const [name, rename] = useState(project?.name ?? repository?.folder.slice(0, 120) ?? ''),
    [icon, symbol] = useState(project?.icon ?? 'folder'),
    [color, tint] = useState(project?.color ?? '#64748B');
  const [template, select] = useState('0');
  const { leader, options } = starters();
  const [team, change] = useState<Spec[]>([leader]);
  const [engineReady, ready] = useState(true);
  const [index, pick] = useState(0);
  const set = (s: Spec) => change((all) => all.map((m, n) => (n === index ? s : m)));
  const coordinator = team[0];
  const member = team[index];
  const custom = String(options.length - 1);
  // A sync can reorder the library while this form is open. Select a saved
  // template by name, leaving the editable draft intact if the source goes away.
  const personal = template.startsWith('saved:');
  const selected = personal && !templates.some((t) => 'saved:' + t.name === template) ? custom : template;
  function loadTemplate(key: string) {
    select(key);
    pick(0);
    const saved = templates.find((t) => 'saved:' + t.name === key);
    if (saved) {
      symbol(saved.icon);
      tint(saved.color);
      change(saved.team);
    } else {
      const option = options[Number(key)];
      symbol(option.icon);
      if (personal) tint('#64748B');
      change([personal ? leader : coordinator, ...option.team]);
    }
  }
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          async () => {
            if (project) {
              await api.post('work', {
                kind: 'projectSettings',
                name,
                icon,
                color,
                sessionId: manager!.sessionId,
              });
              back();
            } else {
              // A saved template may reference members the user never focused.
              for (const provider of new Set(team.map(m => m.provider))) {
                if (provider && !(await client.inspect(provider)).signedIn) throw new Error('login_required');
              }
              const settings = {
                name: name.trim(),
                icon,
                color,
                coordinatorName: coordinator.name.trim(),
                coordinator: metadata(coordinator),
                team: team.slice(1).map((s) => ({ name: s.name.trim(), ...metadata(s) })),
              };
              const r = repository
                ? await api.call('repositories', {
                    kind: 'attach',
                    token: repository.token,
                    confirmed: true,
                    writable,
                    ...settings,
                  })
                : await api.post('work', {
                    kind: 'project',
                    sessionId: 'home',
                    projectId: 'p_' + operationId(),
                    ...settings,
                  });
              if (!('sessionId' in r)) throw new Error('repository_changed');
              go(r.sessionId, 'overview', true);
            }
          },
          project ? tr('已保存项目设置') : repository ? tr('已接入项目，原有文件保持不变') : tr('项目团队已创建'),
        );
      }}
    >
      {repository ? (
        <RepositoryAccess preview={repository} writable={writable} setWritable={allowWrites} />
      ) : !project && data.account?.manage ? (
        <Row
          icon={FolderPlus}
          titleText={tr("接入已有项目")}
          detail={tr("在服务器上选择工作目录")}
          onClick={() => open({ kind: 'repositories' })}
        />
      ) : null}
      <Field label={tr("项目名称")}>
        <input
          required
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
          placeholder={tr("例如，睡眠与记忆")}
        />
      </Field>
      {project ? (
        <>
          {manager && (
            <Row
              lead={<Avatar member={manager} />}
              titleText={manager.name}
              detail={tr("项目协调者")}
              onClick={() => {
                close();
                showBot(manager);
              }}
            />
          )}
          <Row icon={UserPlus} titleText={tr("添加项目 Bot")} onClick={() => open({ kind: 'newBot', project })} />
          <Row
            icon={FolderPlus}
            titleText={tr("工作目录与 Git")}
            detail={home.projectDirectories && data.account?.manage ? tr('主目录、附加目录与项目指令') : tr('工作目录、当前分支与项目指令')}
            onClick={() => open({ kind: 'repositories', project })}
          />
          {manager && (
            <Row
              icon={MessageSquare}
              titleText={tr("打开共享板")}
              onClick={() => {
                close();
                showProject(project, 'board');
              }}
            />
          )}
        </>
      ) : (
        <>
          <Field label={tr("团队模板")}>
            <select value={selected} onChange={(e) => loadTemplate(e.target.value)}>
              {options.map((o, i) => (
                <option key={i} value={i}>
                  {o.title}
                </option>
              ))}
              {!!templates.length && (
                <optgroup label={tr("我的模板")}>
                  {templates.map((o) => (
                    <option key={o.name} value={'saved:' + o.name}>
                      {o.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </Field>
          <div className="blueprint">
            <button type="button" aria-pressed={index === 0} onClick={() => pick(0)}>
              <Avatar pet={coordinator.pet} size={39} />
              <span className="clip">
                {coordinator.name || tr('未命名')}
                <small>{tr("协调者")}</small>
              </span>
            </button>
            <div className="branch-row">
              {team.slice(1).map((s, n) => (
                <button type="button" key={n} aria-pressed={index === n + 1} onClick={() => pick(n + 1)}>
                  <Avatar pet={s.pet} size={31} />
                  <span className="clip">
                    {s.name || tr('未命名')}
                    <small>{s.title || tr('成员')}</small>
                  </span>
                </button>
              ))}
              {team.length < 17 && (
                <button
                  type="button"
                  onClick={() => {
                    change([...team, person('', '', team.length)]);
                    pick(team.length);
                  }}
                >
                  <Plus size={17} />
                  {tr("添加成员")}
                </button>
              )}
            </div>
          </div>
          <div className="section-title">
            <b>{index ? tr('编辑成员') : tr('编辑协调者')}</b>
            {index > 0 && (
              <Icon
                label={tr("移除成员")}
                icon={X}
                onClick={() => {
                  change(team.filter((_, i) => i !== index));
                  pick(0);
                }}
              />
            )}
          </div>
          <Identity key={index + ':' + template} spec={member} update={set}>
            <Appearance pet={member.pet} set={(pet) => set({ ...member, pet })} />
            <DelegationPreference spec={member} update={set} />
            {home.managedEngines ? (
              <ChatChoice value={member} ready={ready}
                change={v => set({ ...member, provider: v.provider, model: v.model, effort: v.effort })} />
            ) : data.engine && (
              <ModelPicker
                engine={data.engine}
                value={member}
                change={(v) => set({ ...member, model: v.model, effort: v.effort })}
              />
            )}
          </Identity>
          <Preset
            label={tr("团队模板")}
            items={templates}
            valid={team.every((m) => !!m.name.trim())}
            apply={(i) => loadTemplate('saved:' + templates[i].name)}
            save={async (name) => {
              const next = [...others(name), { name, icon, color, team }];
              const ok = await client.setPresets({ ...data.presets, templates: next });
              if (ok) select('saved:' + name);
              return ok;
            }}
            remove={async (name) => {
              const ok = await client.setPresets({ ...data.presets, templates: others(name) });
              if (ok && template === 'saved:' + name) select(custom);
              return ok;
            }}
          />
        </>
      )}
      {projectStyle(icon, symbol, color, tint)}
      {project && <HarnessLink projectId={project.id}/>}
      {project && <LibraryLink projectId={project.id} />}
      {project && <ConnectionLink projectId={project.id} />}
      {project && <VoiceLink projectId={project.id}/>}
      {project && home.projectDirectories && data.account?.manage && (
        <button type="button" className="link danger" onClick={() => open({ kind: 'removeProject', project })}>
          {tr('移除项目')}
        </button>
      )}
      <Footer
        label={project ? tr('保存') : repository ? (writable ? tr('确认读写接入') : tr('确认只读接入')) : tr('创建项目')}
        busy={busy}
        disabled={!name.trim() || !engineReady || team.some((m) => !m.name.trim())}
      />
    </form>
  );
}

type ProfilePage = Extract<Sheet, { kind: 'newBot' | 'newWorker' | 'profile' }>;
export function ProfileEditor({ page }: { page: ProfilePage }) {
  const { home, api, go, back, open, current, showBot, close, data, online } = useUI(),
    { busy, run } = useAction();
  const original = page.kind === 'profile' ? page.member : undefined;
  const m = home.members.find((v) => v.id === original?.id) ?? original;
  const [profileVersion] = useState(m?.profileVersion);
  const worker = page.kind === 'newWorker' || m?.role === 'worker';
  const project = page.kind === 'newBot' ? page.project : undefined;
  const parent =
    page.kind === 'newWorker'
      ? (home.members.find((v) => v.id === page.bot.id) ?? page.bot)
      : home.members.find((v) => v.id === (m?.creatorId ?? m?.globalId ?? project?.coordinatorId));
  const session = home.sessions.find((s) => s.id === m?.sessionId);
  const starter=page.kind==='newBot' && page.starter ? starters().roles[0] : undefined;
  const [spec, update] = useState<Spec>({
    name: m?.name ?? (starter ? tr('日常助手') : ''),
    title: m?.title ?? starter?.title ?? '',
    instructions: m?.instructions ?? starter?.instructions ?? '',
    delegation: m?.delegation,
    ...(!m && worker && home.managedEngines && parent && {
      provider: parent.provider, model: parent.model, effort: parent.effort,
    }),
    pet: shape(m?.pet ?? (worker && parent ? parent.pet : pets[0])),
  });
  const [engineReady, ready] = useState(true);
  const [inherit, link] = useState(m?.inherits ?? worker);
  const [tool, pick] = useState<Prop>(m?.tool ?? 'auto');
  const portrait = inherit && parent ? parent.pet : spec.pet;
  const prop = worker
    ? tool === 'auto' && m?.tool === 'auto'
      ? (m.displayTool ?? 'none')
      : tool
    : undefined;
  const [pinned, pin] = useState(m?.pinned ?? worker);
  const global = m?.role === 'bot' && m.scope.kind === 'private';
  const same = m?.sessionId === current?.sessionId;
  if (m?.direct)
    return (
      <div className="form">
        <p>{m.name} {tr("· 独立引擎会话")}</p>
        <small>{tr("保留原有会话，未绑定 BotMeld 成员设置。")}</small>
      </div>
    );
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          async () => {
            const result = await api.post('work', {
              kind: m ? 'profile' : worker ? 'worker' : 'bot',
              sessionId: m?.sessionId ?? parent?.sessionId ?? 'bot_' + operationId(),
              profileVersion,
              name: spec.name.trim(),
              projectId: project?.id,
              ...metadata(spec),
              ...(!m && worker && home.managedEngines && { provider: spec.provider ?? 'codex' }),
              pet: inherit ? null : spec.pet,
              tool: worker ? tool : undefined,
              pinned: m && worker && !m.archived ? pinned : undefined,
            });
            if (m) back();
            else go(result.sessionId, undefined, true);
          },
          m ? tr('成员设置已保存') : tr('已创建 ') + spec.name,
        );
      }}
    >
      <div className="profile-hero">
        <Avatar pet={portrait} size={63} prop={prop} />
        <div>
          <h2>{spec.name || (worker ? tr('新 Worker') : project ? tr('项目成员') : locale()==='en'?'Global Bot':tr('全局助手'))}</h2>
          <small>
            {m
              ? caption(m)
              : parent
                ? parent.name + (worker ? tr(' 的 Worker') : ' · ' + project?.name)
                : tr('常驻助手')}
          </small>
        </div>
        {m && !same && (
          <button type="button" className="link" onClick={() => go(m.sessionId)}>
            {tr("打开对话")}
            <ArrowRight size={14} />
          </button>
        )}
      </div>
      {parent && (worker || m?.globalId) && (
        <label className="check">
          <input type="checkbox" checked={inherit} onChange={(e) => link(e.target.checked)} />
          {tr(inherit ? '跟随 {0} 的头像' : '恢复跟随 {0} 的头像',parent.name)}
        </label>
      )}
      <Appearance
        pet={portrait}
        prop={prop}
        set={(pet) => {
          link(false);
          update({ ...spec, pet });
        }}
      />
      <Identity spec={spec} update={update} />
      {!worker && !m?.quick && <DelegationPreference spec={spec} update={update} />}
      {!m && (!worker || home.managedEngines) && <ChatChoice value={spec} ready={ready}
        change={v => update({ ...spec, provider: v.provider, model: v.model, effort: v.effort })} />}
      {!m && worker && !home.managedEngines && data.engine && <ModelPicker engine={data.engine} value={spec}
        change={v => update({ ...spec, model: v.model, effort: v.effort })} />}
      {session?.loaded && <small>{tr("工作指令会在下次启动此会话的引擎进程时加载。")}</small>}
      {worker && (
        <>
          <Field label={tr("随身工具")}>
            <select value={tool} onChange={(e) => pick(e.target.value as Prop)}>
              {Object.entries(workerTools).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {m && !m.archived && (
            <label className="check">
              <input type="checkbox" checked={pinned} onChange={(e) => pin(e.target.checked)} />
              <Pin size={14} />
              {tr("置顶在侧栏")}
            </label>
          )}
        </>
      )}
      {m && (
        <div className="wrap">
          {!worker && !m.quick && (
            <button type="button" className="secondary" onClick={() => open({ kind: 'newWorker', bot: m })}>
              <UserPlus size={15} />
              {tr("新建 Worker")}
            </button>
          )}
          {global && !m.quick && (
            <button type="button" className="secondary" onClick={() => open({ kind: 'access', member: m })}>
              {tr("跨项目协作")}
            </button>
          )}
          {!worker && !m.quick && session && (
            <>
              <button
                type="button"
                className="secondary"
                disabled={busy || !online || !!session.review}
                onClick={() =>
                  void run(() =>
                    api.post('command', {
                      kind: session.paused ? 'resume' : 'pause',
                      sessionId: m.sessionId,
                    }),
                  )
                }
              >
                {session.paused ? <Play size={15} /> : <Pause size={15} />}
                {session.paused ? tr('恢复') : tr('暂停')}
              </button>
              {session.active && (
                <button
                  type="button"
                  className="secondary danger"
                  disabled={busy || !online || session.active.phase === 'stopping'}
                  onClick={() =>
                    void run(() =>
                      api.post('command', {
                        kind: 'stop',
                        sessionId: m.sessionId,
                        turnId: session.active?.turnId,
                      }),
                    )
                  }
                >
                  <Square size={15} />
                  {tr("停止本轮")}
                </button>
              )}
            </>
          )}
          {!worker && !m.quick && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                close();
                showBot(m);
              }}
            >
              {tr("工作面板")}
            </button>
          )}
          {worker && (
            <button
              type="button"
              className="secondary"
              disabled={busy || !!m.busy}
              onClick={() =>
                void run(
                  async () => {
                    await api.post('command', {
                      kind: m.archived ? 'wake' : 'archive',
                      sessionId: m.sessionId,
                    });
                    back();
                  },
                  m.archived ? tr('已唤醒') : tr('已归档'),
                )
              }
            >
              {m.archived ? <RotateCcw size={15} /> : <Archive size={15} />}
              {m.archived ? tr('唤醒') : tr('归档')}
            </button>
          )}
          {session?.loaded && (
            <button
              type="button"
              className="secondary"
              disabled={busy || !!session.active}
              onClick={() =>
                void run(
                  () => api.post('command', { kind: 'release', sessionId: m.sessionId }),
                  tr('已释放空闲进程'),
                )
              }
            >
              {tr("释放进程")}
            </button>
          )}
        </div>
      )}
      {m && !m.quick && !m.direct && session?.threads && <section>
        <div className="section-title">
          <h3>{tr('原生上下文')}</h3>
          {session.threads.canCompact && <button type="button" className="secondary"
            disabled={busy || !online || !!session.active || !!session.review || !!session.background || !!session.recovery ||
              !!session.queue.length || !!session.followups?.length || session.paused || session.archived ||
              !!session.threads.pending || session.threads.compacting || !session.threads.compactToken}
            onClick={()=>{
              const revision=session.threads!.compactToken;
              if (!revision) return;
              const title=tr('压缩上下文');
              open({kind:'confirm',title,description:tr('由引擎整理当前会话，保留聊天记录。会使用模型额度，短会话可能反而变长。'),
                action:title,onConfirm:async()=>{await api.post('command',{kind:'compact',sessionId:m.sessionId,revision})}});
            }}>{session.threads.compacting?tr('正在压缩上下文'):tr('压缩上下文')}</button>}
          <button type="button" className="secondary"
            disabled={session.threads.compacting || busy || !online || (!session.threads.cancellable &&
              (session.threads.workerBlocked ?? !!m.busy)) || !!session.active || !!session.review || !!session.background || !!session.recovery || !!session.queue.length || !!session.followups?.length || (!!session.threads.pending && !session.threads.cancellable)}
            onClick={()=>{
              const {revision,cancellable}=session.threads!;
              const title=cancellable?tr('取消切换'):tr('换新原生会话');
              open({kind:'confirm',title,description:cancellable?tr('下一轮继续使用当前原生会话。'):tr('下次发言时新建原生会话，带入最近对话和工作变化。聊天记录、任务和记忆保留。旧会话归档后不再接收任务。'),
                action:title,onConfirm:async()=>{await api.post('command',{kind:cancellable?'cancelRotation':'rotate',sessionId:m.sessionId,revision})}});
            }}>{session.threads.cancellable?tr('取消切换'):tr('换新原生会话')}</button>
        </div>
        {!session.threads.compacting && session.threads.recent.some(v=>v.current && v.unknown) &&
          <small>{tr('引擎未确认压缩结果，不会自动重试。')}</small>}
        {!session.threads.compacting && session.threads.compactSkip &&
          <small role="status">{tr('本次未开始压缩。')}{session.threads.compactSkip === 'reading_changed'
            ? tr('原生上下文已变化，已跳过自动压缩。仍可手动压缩。')
            : knownReason(session.threads.compactSkip) ?? tr('请检查引擎状态后重试。')}</small>}
        {session.threads.pending && <small>{tr('等待新会话确认接收')}</small>}
        <details><summary>{tr('近期原生会话')}</summary>
          {session.threads.recent.map((v,i)=><div className="row" key={i}>
            <small className="fill">{v.engine} · {v.archived ? tr('已归档') : v.current?tr('当前使用'):tr('可接续')}
            {v.compactions>0 && tr(' · 已压缩 {0} 次',v.compactions)}
            {(v.nativeCount+v.manual+v.auto)>0 && tr('（引擎 {0} · 手动 {1} · 自动 {2}）',v.nativeCount,v.manual,v.auto)}
            {v.capacity && v.used!==undefined && tr(' · 上下文 {0} / {1} tokens（{2}%）',
              v.used.toLocaleString(locale()), v.capacity.toLocaleString(locale()), Math.round(100*v.used/v.capacity))}
            {v.threshold && tr(' · 引擎自动压缩线 {0}',v.threshold.toLocaleString(locale()))}
            {v.reason && ' · '+(v.reason==='checkpoint'?tr('按任务进度换代'):v.reason==='ephemeral_ended'?tr('临时会话已释放'):v.reason==='manual'?tr('手动切换'):v.reason==='context_full'?tr('上下文已满'):tr('原会话失效'))}</small>
            {(v.archived||v.lastAt) && <small>{new Date((v.archived||v.lastAt)!).toLocaleString(locale())}</small>}
            {v.breakdown && <details>
              <summary>{tr('上下文分布')}</summary>
              {Object.entries(v.breakdown).map(([key,count]) =>
                <div key={key}><small>{categoryLabels()[key]} · {count.toLocaleString(locale())}</small></div>)}
            </details>}
          </div>)}
        </details>
      </section>}
      {m && !m.direct && <HarnessLink memberId={m.id}/>}
      {m?.role==='bot'&&!m.quick&&!m.direct&&<BotPreference id={m.id}/>}
      {m && !m.quick && !m.direct && <LibraryLink memberId={m.id} />}
      {m && !m.quick && !m.direct && <ConnectionLink memberId={m.id} />}
      <Footer
        label={m ? tr('保存') : worker ? tr('创建 Worker') : tr('创建助手')}
        busy={busy}
        disabled={!spec.name.trim() || !engineReady}
      />
    </form>
  );
}

export function StartChat() {
  const { open, go, api, online, client, data } = useUI(),
    { busy, run } = useAction();
  const message = data.drafts['create:quick']?.text ?? '';
  const [sessionId] = useState(() => 'chat_' + operationId());
  const [engineReady, ready] = useState(true);
  const [choice, choose] = useState<Choice>({});
  return (
    <div className="form">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const r = await api.post('work', {
              kind: 'chat',
              id: sessionId,
              sessionId,
              ...choice,
              name: locale()==='en'?'Independent chat':tr('独立对话'),
              pet: shape(pets[1]),
            });
            if (client.snapshot().account?.deviceId !== data.account?.deviceId) return;
            if (client.snapshot().drafts['create:quick']?.text === message) client.draft('create:quick', '');
            client.enqueue(r.sessionId, message.trim());
            go(r.sessionId, undefined, true);
          });
        }}
      >
        <Field label={tr("独立对话")} hint={tr("首条消息发出后保留记录，不加入常驻助手的上下文。")}>
          <textarea
            aria-label={tr("独立对话 · 快速对话")}
            placeholder={tr("想聊什么？")}
            disabled={busy}
            rows={3}
            required
            maxLength={128000}
            value={message}
            onChange={(e) => client.draft('create:quick', e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !matchMedia('(pointer: coarse)').matches
              ) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </Field>
        <ChatChoice value={choice} change={choose} ready={ready} />
        <button className="primary" type="submit" disabled={!message.trim() || !engineReady || !online || busy}>
          {tr("发送并开始")}
          <ArrowRight size={15} />
        </button>
      </form>
      <Row
        icon={CirclePlus}
        titleText={tr("新建全局助手")}
        detail={tr("保留独立身份，长期跟进工作")}
        onClick={() => open({ kind: 'newBot' })}
      />
      <Row
        icon={FolderPlus}
        titleText={tr("新建项目")}
        detail={tr("选择团队，创建共享板")}
        onClick={() => open({ kind: 'newProject' })}
      />
    </div>
  );
}
