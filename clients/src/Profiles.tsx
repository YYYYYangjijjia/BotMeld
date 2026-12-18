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
  Palette,
  Pin,
  Plus,
  RotateCcw,
  UserPlus,
  X,
} from 'lucide-react';
import { operationId, type Member, type Project, type Prop } from './api.ts';
import { caption, type Sheet, useAction, useUI } from './context.ts';
import { Avatar, Field, Footer, Icon, projectIcons, Row } from './shared.tsx';
import { pets, workerTools } from './portraits.ts';

type Pet = Member['pet'];
const shape = (p: Pet): Pet => ({ kind: p.kind, color: p.color });
import { ModelPicker } from './Preferences.tsx';
import { HarnessLink } from './Harness.tsx';
import { RepositoryAccess, type Preview } from './Repositories.tsx';
import type { Choice, Spec } from './presets.ts';
const person = (name: string, title: string, n: number, instructions = ''): Spec => ({
  name,
  title,
  instructions,
  pet: shape(pets[n % pets.length]),
});
const initialLeader = () =>
  person('Alice', '项目协调', 2, '负责与用户交流，按需委派执行任务，跟进进度并核对成果。');
const options = [
  { title: '轻量启动', icon: 'folder', team: [] },
  {
    title: '科研探索',
    icon: 'research',
    team: [person('林溪', '文献调研', 3), person('白川', '实验分析', 1)],
  },
  { title: '设计与开发', icon: 'design', team: [person('Mia', '设计', 4), person('Kai', '开发', 1)] },
  { title: '软件开发', icon: 'code', team: [person('Kai', '工程实现', 3), person('小北', '测试与复核', 0)] },
  { title: '内容创作', icon: 'writing', team: [person('小简', '写作', 1), person('青禾', '编辑', 3)] },
  { title: '数据分析', icon: 'layers', team: [person('小数', '数据分析', 5), person('沈青', '独立复核', 0)] },
  { title: '统筹与执行', icon: 'briefcase', team: [person('Kai', '执行负责人', 0)] },
  {
    title: '执行与复核',
    icon: 'study',
    team: [person('Kai', '执行负责人', 5), person('沈青', '独立复核', 3)],
  },
  {
    title: '三方幕僚团',
    icon: 'books',
    team: [person('方舟', '方法审阅', 0), person('小岚', '可行性审阅', 3), person('知微', '风险审阅', 5)],
  },
  { title: '自由组合', icon: 'folder', team: [] },
];
function Appearance({ pet, set, prop }: { pet: Pet; set: (pet: Pet) => void; prop?: Prop }) {
  return (
    <div className="appearance">
      {pets.map((p) => (
        <button
          key={p.kind}
          type="button"
          aria-label={p.name}
          aria-pressed={pet.kind === p.kind}
          onClick={() => set(shape(p))}
        >
          <Avatar pet={p} prop={prop} size={36} />
        </button>
      ))}
      <label className="tint" title="自定义颜色">
        <Palette size={16} />
        <span style={{ background: pet.color }} />
        <input
          type="color"
          aria-label="头像颜色"
          value={pet.color}
          onChange={(e) => set({ ...pet, color: e.target.value })}
        />
      </label>
    </div>
  );
}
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
  save: (name: string) => void;
  remove: (name: string) => void;
  apply?: (i: number) => void;
}) {
  const { data, open, say } = useUI();
  const [input, edit] = useState('');
  const name = input.trim();
  const exists = items.some((item) => item.name === name);
  const stored = data.account?.persistent ? '本机' : '本次连接';
  const commit = () => {
    save(name);
    say('已保存到' + stored);
  };
  const change = (drop: boolean) => {
    if (!name || (!drop && !valid)) return;
    if (!exists) {
      commit();
      return;
    }
    const action = drop ? '删除' : '更新';
    open({
      kind: 'confirm',
      title: action + label,
      action,
      allowOffline: true,
      danger: drop,
      description: '「' + name + '」只影响' + stored + '的预设，已经创建的成员不会改变。',
      onConfirm: async () => {
        if (drop) {
          remove(name);
          edit('');
        } else commit();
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
          aria-label={label + '名称'}
          placeholder={label + '名称'}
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
        <button type="button" className="link" disabled={!name || !valid} onClick={() => change(false)}>
          {exists ? '更新' : '保存'}
          {label}
        </button>
        {exists && (
          <button type="button" className="link danger" onClick={() => change(true)}>
            删除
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
  return (
    <>
      <div className="fields">
        <Field label="名字">
          <input
            required
            maxLength={120}
            value={spec.name}
            onChange={(e) => update({ ...spec, name: e.target.value })}
            placeholder="给成员起个名字"
          />
        </Field>
        <Field label="职责">
          <input
            maxLength={60}
            value={spec.title}
            onChange={(e) => update({ ...spec, title: e.target.value })}
            placeholder="可选，如文献评审"
          />
        </Field>
      </div>
      <Field label="工作指令">
        <textarea
          rows={3}
          maxLength={4000}
          value={spec.instructions}
          onChange={(e) => update({ ...spec, instructions: e.target.value })}
          placeholder="可选。希望它遵循哪些原则，交付什么？"
        />
      </Field>
      <Preset
        label="角色预设"
        items={presets.roles}
        valid={!!(spec.title.trim() || spec.instructions.trim())}
        apply={(i) => {
          const { title, instructions } = presets.roles[i];
          update({ ...spec, title, instructions });
        }}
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
function metadata(s: Spec) {
  return {
    model: s.model,
    effort: s.effort,
    title: s.title.trim() || null,
    instructions: s.instructions.trim() || null,
    pet: s.pet,
  };
}
function projectStyle(icon: string, set: (s: string) => void, color: string, choose: (s: string) => void) {
  return (
    <details className="more-options">
      <summary>项目图标与颜色</summary>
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
  const [template, select] = useState(0);
  const [team, change] = useState([initialLeader()]);
  const [index, pick] = useState(0);
  const set = (s: Spec) => change((all) => all.map((m, n) => (n === index ? s : m)));
  const coordinator = team[0];
  const member = team[index];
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
          project ? '已保存项目设置' : repository ? '已接入项目，原有文件保持不变' : '项目团队已创建',
        );
      }}
    >
      {repository ? (
        <RepositoryAccess preview={repository} writable={writable} setWritable={allowWrites} />
      ) : !project && data.account?.manage ? (
        <Row
          icon={FolderPlus}
          titleText="接入已有项目"
          detail="在服务器上选择工作目录"
          onClick={() => open({ kind: 'repositories' })}
        />
      ) : null}
      <Field label="项目名称">
        <input
          required
          maxLength={120}
          value={name}
          onChange={(e) => rename(e.target.value)}
          placeholder="例如，睡眠与记忆"
        />
      </Field>
      {project ? (
        <>
          {manager && (
            <Row
              lead={<Avatar member={manager} />}
              titleText={manager.name}
              detail="项目协调者"
              onClick={() => {
                close();
                showBot(manager);
              }}
            />
          )}
          <Row icon={UserPlus} titleText="添加项目 Bot" onClick={() => open({ kind: 'newBot', project })} />
          <Row
            icon={FolderPlus}
            titleText="项目集成与 Git"
            detail="工作目录、当前分支与项目指令"
            onClick={() => open({ kind: 'repositories', project })}
          />
          {manager && (
            <Row
              icon={MessageSquare}
              titleText="打开共享板"
              onClick={() => {
                close();
                showProject(project, 'board');
              }}
            />
          )}
        </>
      ) : (
        <>
          <Field label="团队模板">
            <select
              value={template}
              onChange={(e) => {
                const n = Number(e.target.value);
                select(n);
                pick(0);
                const saved = templates[n - options.length];
                if (saved) {
                  symbol(saved.icon);
                  tint(saved.color);
                  change(saved.team);
                } else {
                  symbol(options[n].icon);
                  change([coordinator, ...options[n].team]);
                }
              }}
            >
              {options.map((o, i) => (
                <option key={i} value={i}>
                  {o.title}
                </option>
              ))}
              {!!templates.length && (
                <optgroup label="我的模板">
                  {templates.map((o, i) => (
                    <option key={o.name} value={options.length + i}>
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
                {coordinator.name || '未命名'}
                <small>协调者</small>
              </span>
            </button>
            <div className="branch-row">
              {team.slice(1).map((s, n) => (
                <button type="button" key={n} aria-pressed={index === n + 1} onClick={() => pick(n + 1)}>
                  <Avatar pet={s.pet} size={31} />
                  <span className="clip">
                    {s.name || '未命名'}
                    <small>{s.title || '成员'}</small>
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
                  添加成员
                </button>
              )}
            </div>
          </div>
          <div className="section-title">
            <b>{index ? '编辑成员' : '编辑协调者'}</b>
            {index > 0 && (
              <Icon
                label="移除成员"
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
            {data.engine && (
              <ModelPicker
                engine={data.engine}
                value={member}
                change={(v) => set({ ...member, model: v.model, effort: v.effort })}
              />
            )}
          </Identity>
          <Preset
            label="团队模板"
            items={templates}
            valid={team.every((m) => !!m.name.trim())}
            apply={(i) => {
              const saved = templates[i];
              select(options.length + i);
              pick(0);
              symbol(saved.icon);
              tint(saved.color);
              change(saved.team);
            }}
            save={(name) => {
              const next = [...others(name), { name, icon, color, team }];
              client.setPresets({ ...data.presets, templates: next });
              select(options.length + next.length - 1);
            }}
            remove={(name) => {
              client.setPresets({ ...data.presets, templates: others(name) });
              select(options.length - 1);
            }}
          />
        </>
      )}
      {projectStyle(icon, symbol, color, tint)}
      {project && <HarnessLink projectId={project.id}/>}
      <Footer
        label={project ? '保存' : repository ? (writable ? '确认读写接入' : '确认只读接入') : '创建项目'}
        busy={busy}
        disabled={!name.trim() || team.some((m) => !m.name.trim())}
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
  const worker = page.kind === 'newWorker' || m?.role === 'worker';
  const project = page.kind === 'newBot' ? page.project : undefined;
  const parent =
    page.kind === 'newWorker'
      ? page.bot
      : home.members.find((v) => v.id === (m?.creatorId ?? m?.globalId ?? project?.coordinatorId));
  const session = home.sessions.find((s) => s.id === m?.sessionId);
  const [spec, update] = useState<Spec>({
    name: m?.name ?? '',
    title: m?.title ?? '',
    instructions: m?.instructions ?? '',
    pet: shape(m?.pet ?? (worker && parent ? parent.pet : pets[0])),
  });
  const [inherit, link] = useState(m?.inherits ?? worker);
  const [tool, pick] = useState<Prop>(m?.tool ?? 'auto');
  const [pinned, pin] = useState(m?.pinned ?? worker);
  const global = m?.role === 'bot' && m.scope.kind === 'private';
  const same = m?.sessionId === current?.sessionId;
  if (m?.direct)
    return (
      <div className="form">
        <p>{m.name} · 独立引擎会话</p>
        <small>保留原有会话，未绑定 BotMeld 成员设置。</small>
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
              name: spec.name.trim(),
              projectId: project?.id,
              ...metadata(spec),
              pet: inherit ? null : spec.pet,
              tool: worker ? tool : undefined,
              pinned: m && worker && !m.archived ? pinned : undefined,
            });
            if (m) back();
            else go(result.sessionId, undefined, true);
          },
          m ? '成员设置已保存' : '已创建 ' + spec.name,
        );
      }}
    >
      <div className="profile-hero">
        <Avatar pet={inherit && parent ? parent.pet : spec.pet} size={63} prop={worker ? tool : undefined} />
        <div>
          <h2>{spec.name || (worker ? '新 Worker' : project ? '项目成员' : '全局助手')}</h2>
          <small>
            {m
              ? caption(m)
              : parent
                ? parent.name + (worker ? ' 的 Worker' : ' · ' + project?.name)
                : '常驻助手'}
          </small>
        </div>
        {m && !same && (
          <button type="button" className="link" onClick={() => go(m.sessionId)}>
            打开对话
            <ArrowRight size={14} />
          </button>
        )}
      </div>
      {parent && (worker || m?.globalId) && (
        <label className="check">
          <input type="checkbox" checked={inherit} onChange={(e) => link(e.target.checked)} />
          跟随 {parent.name} 的头像
        </label>
      )}
      {!inherit && (
        <Appearance pet={spec.pet} set={(pet) => update({ ...spec, pet })} prop={worker ? tool : undefined} />
      )}
      <Identity spec={spec} update={update} />
      {!m && data.engine && (
        <ModelPicker
          engine={data.engine}
          value={spec}
          change={(v) => update({ ...spec, model: v.model, effort: v.effort })}
        />
      )}
      {session?.loaded && <small>工作指令会在下次启动此会话的引擎进程时加载。</small>}
      {worker && (
        <>
          <Field label="随身工具">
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
              置顶在侧栏
            </label>
          )}
        </>
      )}
      {m && (
        <div className="wrap">
          {!worker && !m.quick && (
            <button type="button" className="secondary" onClick={() => open({ kind: 'newWorker', bot: m })}>
              <UserPlus size={15} />
              新建 Worker
            </button>
          )}
          {global && !m.quick && (
            <button type="button" className="secondary" onClick={() => open({ kind: 'access', member: m })}>
              跨项目协作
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
                {session.paused ? '恢复' : '暂停'}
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
                  停止本轮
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
              工作面板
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
                  m.archived ? '已唤醒' : '已归档',
                )
              }
            >
              {m.archived ? <RotateCcw size={15} /> : <Archive size={15} />}
              {m.archived ? '唤醒' : '归档'}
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
                  '已释放空闲进程',
                )
              }
            >
              释放进程
            </button>
          )}
        </div>
      )}
      {m && !m.direct && <HarnessLink memberId={m.id}/>}
      <Footer
        label={m ? '保存' : worker ? '创建 Worker' : '创建助手'}
        busy={busy}
        disabled={!spec.name.trim()}
      />
    </form>
  );
}

export function StartChat() {
  const { open, go, api, online, client, data } = useUI(),
    { busy, run } = useAction();
  const message = data.drafts['create:quick']?.text ?? '';
  const [sessionId] = useState(() => 'chat_' + operationId());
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
              name: '独立对话',
              pet: shape(pets[1]),
            });
            if (client.snapshot().account?.deviceId !== data.account?.deviceId) return;
            if (client.snapshot().drafts['create:quick']?.text === message) client.draft('create:quick', '');
            client.enqueue(r.sessionId, message.trim());
            go(r.sessionId, undefined, true);
          });
        }}
      >
        <Field label="独立对话" hint="首条消息发出后保留记录，不加入常驻助手的上下文。">
          <textarea
            aria-label="独立对话 · 快速对话"
            placeholder="想聊什么？"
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
        <small>引擎 · Codex</small>
        {data.engine && <ModelPicker engine={data.engine} value={choice} change={choose} />}
        <button className="primary" type="submit" disabled={!message.trim() || !online || busy}>
          发送并开始
          <ArrowRight size={15} />
        </button>
      </form>
      <Row
        icon={CirclePlus}
        titleText="新建全局助手"
        detail="保留独立身份，长期跟进工作"
        onClick={() => open({ kind: 'newBot' })}
      />
      <Row
        icon={FolderPlus}
        titleText="新建项目"
        detail="选择团队，创建共享板"
        onClick={() => open({ kind: 'newProject' })}
      />
    </div>
  );
}
