import { tr, translated, locale } from './locale.ts';
import { useState } from 'react';
import { Bell, CalendarClock, Plus, SquareStack, Trash2 } from 'lucide-react';
import type { Desk, Member } from './api.ts';
import { taskLabels, useAction, useRead, useUI } from './context.ts';
import { Avatar, Field, Footer, Icon, Loading, Row } from './shared.tsx';
import './routines.css';

type Routine = Desk['routines'][number];
const days = [1, 2, 3, 4, 5, 6, 7];
const workdays = days.slice(0, 5);
const weekday = (n: number) =>
  locale() === 'en' ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][n - 1] : '一二三四五六日'[n - 1];
const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = [...new Set([local, 'Asia/Shanghai', 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])];
const zoneLabel = (zone: string) => (zone === 'Asia/Shanghai' ? tr('北京时间') : zone.replaceAll('_', ' '));
function frequency(values: number[]) {
  if (values.length === 7) return tr('每天');
  if (values.join() === workdays.join()) return tr('工作日');
  return tr('每周{0}', values.map(weekday).join(locale() === 'en' ? ', ' : '、'));
}
function when(at: number, timeZone: string) {
  return new Date(at).toLocaleString(locale(), {
    timeZone,
    month: 'short',
    day: 'numeric',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
}
const stateLabels: Record<string, string> = translated({
  recorded: '已进收件箱',
  pending: '等待唤醒',
  queued: '排队中',
  delivered: '已交给助手',
  applied: '已处理',
  superseded: '已失效',
  refused: '未送达',
  uncertain: '待核对',
  worker_busy: '执行者忙碌，已跳过',
  web_unavailable: '缺少联网能力',
  routine_dependency_unavailable: '所需能力不可用，已跳过',
  storage_low: '存储空间不足',
  workspace_unavailable: '工作目录不可用',
  skipped: '已跳过',
});
const runLabel = (state: string) =>
  stateLabels[state] ?? taskLabels[state as keyof typeof taskLabels] ?? tr('状态待核对');
function useRoutineDesk(member: Member) {
  const { api } = useUI();
  return useRead('routine:' + member.id, () => api.call('desk', { botId: member.id }), true);
}

function Card({
  member,
  plan,
  desk,
  refresh,
}: {
  member: Member;
  plan: Routine;
  desk: Desk;
  refresh: () => void;
}) {
  const { api, open, online, go, home } = useUI();
  const { busy, run } = useAction();
  const paused = plan.status === 'paused';
  const ended = !paused && plan.status !== 'active';
  const links = desk.directory.projects.filter((p) => plan.projectIds.includes(p.id));
  async function perform(action: string) {
    try {
      await api.post('postBoard', {
        kind: 'routine',
        sessionId: member.sessionId,
        action,
        routineId: plan.id,
        revision: plan.revision,
      });
    } finally {
      refresh();
    }
  }
  const disabled = busy || !online;
  const last = plan.last;
  const label = plan.status === 'expired' ? tr('计划已到期') : tr('来源或项目授权已变更，任务已停止');
  return (
    <article className="routine-card">
      <div className="row">
        {plan.mode === 'alert' ? <Bell size={16} /> : <CalendarClock size={16} />}
        <strong className="fill">
          {plan.intervalHours ? tr('每 {0} 小时',plan.intervalHours) : plan.monthDay ? tr('每月 {0} 日',plan.monthDay) : frequency(plan.weekdays)} · {plan.time}
        </strong>
        <small>{zoneLabel(plan.timeZone)}</small>
        <Icon
          label={tr('取消周期任务')}
          icon={Trash2}
          disabled={disabled}
          onClick={() =>
            open({
              kind: 'confirm',
              title: tr('取消周期任务'),
              description: ended ? label : tr('停止后续执行，已交给助手的工作可能仍在进行。'),
              action: tr('确认取消'),
              onConfirm: () => perform('cancel'),
            })
          }
        />
      </div>
      {!ended && plan.title && plan.title !== plan.text && <strong>{plan.title}</strong>}
      <p>{ended ? label : plan.text}</p>
      {!ended && plan.missingSearch && <small className="caution">{tr('执行成员当前无法联网搜索，恢复前将跳过此计划。')}</small>}
      {!ended && !!plan.dependencies?.length && <small>
        {tr('需要 {0} 项能力', plan.dependencies.length)}
      </small>}
      {!ended && !!plan.missingDependencies?.length && <small className="caution">
        {tr('以下能力不可用，恢复前将跳过计划。请编辑计划检查授权或依赖。')}
        {plan.missingDependencies.map(d =>
          <span key={d.id} className="row">
            {d.id.startsWith('skill:') ? 'Skill' : d.id.startsWith('tool:') ? 'MCP' : tr('原生扩展')}
            {' · '}{d.id.split(':').at(-1)?.slice(0, 50)}
            {d.issue === 'missing' && tr(' · 缺少所需工具')}
            {d.issue === 'incompatible' && tr(' · 引擎不兼容')}
          </span>
        )}
      </small>}
      {!!plan.runs?.length && (
        <details>
          <summary>
            {tr('最近执行记录')} · {plan.runs.length}
          </summary>
          {plan.runs.map((item) => {
            const worker = home.members.find((w) => w.id === item.workerId);
            return (
              <div className="row" key={item.id}>
                <small className="fill">
                  {when(item.at, plan.timeZone)} {item.trial && tr('试运行')} · {runLabel(item.state)}
                </small>
                {item.taskId && item.state !== 'superseded' && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => open({ kind: 'task', taskId: item.taskId!, botId: member.id })}
                  >
                    {tr('任务详情')}
                  </button>
                )}
                {worker && item.state !== 'superseded' && (
                  <button className="link" type="button" onClick={() => go(worker.sessionId)}>
                    Worker
                  </button>
                )}
              </div>
            );
          })}
        </details>
      )}
      {!ended && (
        <>
          <small>
            {plan.mode === 'worker'
              ? tr('每次新建临时 Worker')
              : plan.mode === 'track'
                ? tr('复用指定 Worker')
                : plan.mode === 'alert'
                  ? tr('仅提醒')
                  : tr('由 {0} 跟进', member.name)}
            {links.length ? ' · ' + links.map((p) => p.name).join('、') : ''}
          </small>
          <small>
            {paused
              ? tr('已暂停')
              : plan.nextAt
                ? tr('下次 ') + when(plan.nextAt, plan.timeZone)
                : tr('本期最后一次')}
            {plan.until && tr(' · 截至 ') + when(plan.until, plan.timeZone)}
          </small>
          {last && (
            <small>
              {last.trial ? tr('试运行') : tr('上次')} {when(last.at, plan.timeZone)} · {runLabel(last.state)}
            </small>
          )}
          <div className="wrap">
            <button
              type="button"
              className="link"
              disabled={disabled}
              onClick={() => void run(() => perform('run'), tr('已安排试运行，原定时间不变'))}
            >
              {tr('试运行')}
            </button>
            <button
              type="button"
              className="link"
              disabled={disabled}
              onClick={() => open({ kind: 'routineEdit', member, routine: plan })}
            >
              {tr('编辑')}
            </button>
            <span className="fill" />
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => void run(() => perform(paused ? 'resume' : 'pause'))}
            >
              {paused ? tr('恢复计划') : tr('暂停计划')}
            </button>
          </div>
        </>
      )}
    </article>
  );
}

export function Routines({ member, routineId }: { member: Member; routineId?: string }) {
  const { open, home, online, phone } = useUI();
  const { value: desk, error, retry } = useRoutineDesk(member);
  const reminders = home.reminders.filter((r) => r.sessionId === member.sessionId);
  if (!desk) return <Loading error={error} retry={retry} />;
  const plans = desk.routines;
  if (routineId) {
    const plan = plans?.find(item => item.id === routineId);
    return plan ? <Card member={member} plan={plan} desk={desk} refresh={retry}/>
      : <p>{tr('该定时任务已结束或不可用。')}</p>;
  }
  return (
    <div className="form">
      <div className="row">
        <Avatar member={member} />
        <strong className="fill">{member.name}</strong>
        {!phone && <button type="button" className="link" onClick={()=>open({kind:'scheduleList',member})}>{tr('查看全部')}</button>}
        <button
          type="button"
          className="primary"
          disabled={!online || !plans}
          onClick={() => open({ kind: 'routineEdit', member })}
        >
          <Plus size={15} /> {tr('新建周期任务')}
        </button>
      </div>
      {!plans ? (
        <small>{tr('请先升级服务器以支持周期任务。')}</small>
      ) : !plans.length ? (
        <small>{tr('让助手按时汇总已授权项目的进展，或只发一条提醒。')}</small>
      ) : (
        plans.map((plan) => <Card key={plan.id} member={member} plan={plan} desk={desk} refresh={retry} />)
      )}
      <section>
        <Row
          icon={Bell}
          titleText={tr('一次性提醒')}
          detail={reminders.length ? reminders.length + tr(' 项待触发') : tr('设定具体日期和时间')}
          onClick={() => open({ kind: 'remind', member })}
        />
        <Row
          icon={SquareStack}
          titleText={tr('跨项目协作')}
          detail={tr('管理可跟进的项目')}
          onClick={() => open({ kind: 'access', member })}
        />
      </section>
    </div>
  );
}

const localDate = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function RoutineEditor({ member, routine }: { member: Member; routine?: Routine }) {
  const { api, back, open, home } = useUI();
  const { value: desk, error, retry } = useRoutineDesk(member);
  const { busy, run } = useAction();
  const [text, change] = useState(routine?.text ?? '');
  const [mode, kind] = useState(routine?.mode ?? 'followup');
  const [title, setTitle] = useState(routine?.title ?? '');
  const [workerId, pick] = useState(routine?.workerId ?? '');
  const [notify, announce] = useState(!!routine?.notifyCoordinator);
  const [needsWeb, web] = useState(!!routine?.needsWeb);
  const [dependencies, requireItems] = useState(routine?.dependencies ?? []);
  const [query, search] = useState('');
  const [time, setTime] = useState(routine?.time ?? '08:30');
  const [zone, choose] = useState(routine?.timeZone ?? local);
  const [weekdays, select] = useState(routine?.weekdays ?? days);
  const [monthly, setMonthly] = useState(routine?.monthDay ?? 1);
  const [hours, setHours] = useState(routine?.intervalHours ?? 2);
  const [repeat, cycle] = useState(
    routine?.intervalHours ? 'interval' : routine?.monthDay ? 'monthly' :
    weekdays.length === 7 ? 'daily' : weekdays.join() === workdays.join() ? 'workdays' : 'weekly',
  );
  const [projects, link] = useState(routine?.projectIds ?? []);
  const [end, finish] = useState(routine?.until ? localDate(routine.until) : '');
  const choices = useRead(
    JSON.stringify(['plan-options',member.id,mode,workerId,projects]),
    () => api.call('desk', { botId: member.id, routineMode: mode,
      ...(mode === 'track' && { workerId }), ...(projects.length && { routineProjects: projects.join(',') }) }),
    false, !!desk?.routineDependencies && mode !== 'alert' && (mode !== 'track' || !!workerId),
  );
  const options = choices.value?.routineOptions ?? [];
  const more = options.filter(item => !dependencies.includes(item.id) &&
    item.name.toLowerCase().includes(query.trim().toLowerCase()));
  if (!desk) return <Loading error={error} retry={retry} />;
  const allowed = desk.directory.projects;
  const stale = routine && desk.routines?.find((r) => r.id === routine.id)?.revision !== routine.revision;
  const heavy = mode === 'track' || mode === 'worker';
  const canName = home.reminderTitles || heavy;
  const workers = desk.members.filter(
    (w) => w.role === 'worker' && w.creatorId === member.id && (!w.routineId || w.pinned),
  );
  const follow = mode !== 'alert';
  const contact = projects.length === 1 && allowed.some((p) => p.id === projects[0] && p.contact);
  const visible = projects.filter((id) => allowed.some((p) => p.id === id));
  const missing =
    (follow && visible.length !== projects.length) ||
    (mode === 'track' && !workers.some((w) => w.id === workerId));
  if (stale) return <Loading error={tr('任务已变化，请返回后重新查看。')} />;
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing || !weekdays.length || !text.trim()) return;
        void run(async () => {
          await api.post('postBoard', {
            kind: 'routine',
            sessionId: member.sessionId,
            ...(routine
              ? { action: 'edit', routineId: routine.id, revision: routine.revision }
              : { action: 'create' }),
            time,
            timeZone: zone,
            ...(repeat==='monthly' ? {monthDay:monthly} : repeat==='interval' ? {intervalHours:hours} : {weekdays}),
            text,
            mode,
            ...(canName && { title: home.reminderTitles && routine ? title.trim() : title.trim() || undefined }),
            ...(desk.routineDependencies && { dependencies: follow ? dependencies : [] }),
            ...(heavy && {
              needsWeb,
              notifyCoordinator: contact && notify,
              workerId: mode === 'track' ? workerId : undefined,
            }),
            projectIds: follow ? projects : [],
            until: end ? new Date(end).getTime() : undefined,
          });
          back();
        }, tr('周期任务已保存'));
      }}
    >
      <Field label={tr('运行方式')}>
        <select value={mode} onChange={(e) => kind(e.target.value as Routine['mode'])}>
          <option value="followup">
            {tr('唤醒')} {member.name} {tr('跟进')}
          </option>
          {desk.routineWorkers && (
            <>
              <option value="worker">{tr('每次新建临时 Worker')}</option>
              <option value="track">{tr('复用指定 Worker')}</option>
            </>
          )}
          <option value="alert">{tr('仅提醒我，不调用模型')}</option>
        </select>
      </Field>
      {canName && <Field label={tr('任务名称')}>
        <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)}
          placeholder={tr('选填，建议 8–16 字')} />
      </Field>}
      {heavy && (
        <>
          {mode === 'track' && (
            <Field label={tr('执行成员')}>
              <select required value={workerId} onChange={(e) => pick(e.target.value)}>
                <option value="">{tr('选择已有 Worker')}</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <label className="setting">
            <span className="fill">{tr('需要联网搜索')}</span>
            <input type="checkbox" checked={needsWeb} onChange={(e) => web(e.target.checked)} />
          </label>
        </>
      )}
      {follow && desk.routineDependencies && (mode !== 'track' || !!workerId) &&
        <details open={!!routine?.dependencies?.length}>
          <summary>{tr('所需能力（可选）')} · {dependencies.length}/12</summary>
          <small>{tr('只选本计划必需的能力。无法使用时跳过本次，保留后续计划。')}</small>
          {heavy && <small>{tr('选中的 Skill 和 MCP 工具只授权给本次执行的 Worker。所需工具须单独勾选。')}</small>}
          {choices.error ? <Loading error={choices.error} retry={choices.retry} /> : !choices.value ? <Loading /> :
            <>
              <Field label={tr('查找服务、工具、Skill 或原生扩展')}>
                <input type="search" value={query} onChange={e => search(e.target.value)} />
              </Field>
              {[...dependencies, ...more.slice(0,30).map(item => item.id)].map(id => {
                const item = options.find(o => o.id === id);
                const checked = dependencies.includes(id);
                return <label key={id} className="setting">
                  <span className="fill clip" data-hint={item?.name}>
                    {id.startsWith('skill:') ? 'Skill' : id.startsWith('tool:') ? 'MCP' : tr('原生扩展')}
                    {' · '}{item?.name ?? tr('不可用，取消勾选可移除') + ' · ' + id.split(':').at(-1)?.slice(0,30)}
                    {!!item?.requires?.length && <small>{tr('所需工具')} · {item.requires.join(' · ')}</small>}
                  </span>
                  <input type="checkbox" checked={checked} disabled={!checked && dependencies.length >= 12}
                    onChange={() => requireItems(checked ? dependencies.filter(key => key !== id) : [...dependencies,id])}/>
                </label>;
              })}
              {!more.length && !dependencies.length && <small>{tr('暂无匹配的可用能力')}</small>}
              {more.length > 30 && <small>{tr('仅显示前 30 项，请搜索名称缩小范围。')}</small>}
            </>}
        </details>}
      <Field
        label={heavy ? tr('执行说明') : tr('内容')}
        hint={
          heavy
            ? tr('写清目标、范围、信息来源和交付要求。每次独立执行，可参考上次成果。')
            : follow
              ? tr('写清检查范围、来源和输出格式，换会话后也能继续。结果会回到这条对话。')
              : tr('到时可在收件箱和该助手会话中查看提醒。')
        }
      >
        <textarea
          rows={3}
          maxLength={desk.routineWorkers ? 4000 : 600}
          required
          value={text}
          onChange={(e) => change(e.target.value)}
          placeholder={follow ? tr('汇总本周评审进展，重点关注待决定事项') : tr('提醒我复核文档')}
        />
      </Field>
      <div className="fields">
        <Field label={tr('重复')}>
          <select
            value={repeat}
            onChange={(e) => {
              cycle(e.target.value);
              select(e.target.value === 'daily' ? days : e.target.value === 'workdays' ? workdays : [1]);
            }}
          >
            <option value="daily">{tr('每天')}</option>
            <option value="workdays">{tr('工作日（周一至周五）')}</option>
            <option value="weekly">{tr('每周自选')}</option>
            {desk.calendarRules && <>
              <option value="monthly">{tr('每月固定日期')}</option>
              <option value="interval">{tr('按小时间隔')}</option>
            </>}
          </select>
        </Field>
        <Field label={repeat==='interval'?tr('首次执行时间'):tr('执行时间')}>
          <input type="time" value={time} required onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      {repeat==='monthly' && <Field label={tr('每月第几日')} hint={tr('当月没有该日期时跳过。')}>
        <input type="number" min={1} max={31} required value={monthly||''} onChange={e=>setMonthly(Number(e.target.value))}/>
      </Field>}
      {repeat==='interval' && <Field label={tr('间隔小时数')}>
        <input type="number" min={1} max={24} required value={hours||''} onChange={e=>setHours(Number(e.target.value))}/>
      </Field>}
      {repeat === 'weekly' && (
        <div className="routine-days" role="group" aria-label={tr('每周执行日')}>
          {days.map((n) => (
            <button
              key={n}
              aria-label={locale() === 'en' ? weekday(n) : '周' + weekday(n)}
              type="button"
              aria-pressed={weekdays.includes(n)}
              onClick={() =>
                select(weekdays.includes(n) ? weekdays.filter((v) => v !== n) : [...weekdays, n].sort())
              }
            >
              {weekday(n)}
            </button>
          ))}
        </div>
      )}
      <Field label={tr('执行时区')}>
        <select value={zone} onChange={(e) => choose(e.target.value)}>
          {[...new Set([zone, ...zones])].map((value) => (
            <option key={value} value={value}>
              {zoneLabel(value)}
              {value === local ? tr(' · 本机') : ''}
            </option>
          ))}
        </select>
      </Field>
      {follow && (
        <section>
          <div className="section-title">
            <h3>{tr('关联项目')}</h3>
            <button className="link" type="button" onClick={() => open({ kind: 'access', member })}>
              {tr('管理授权')}
            </button>
          </div>
          <small>{tr('仅查询选中的项目。未选择时只跟进本助手的工作。')}</small>
          {heavy && contact && (
            <label className="setting">
              <span className="fill">{tr('验收时可在共享板提醒项目负责人')}</span>
              <input type="checkbox" checked={notify} onChange={(e) => announce(e.target.checked)} />
            </label>
          )}
          {allowed.map((p) => (
            <label key={p.id} className="setting">
              <span className="clip fill">{p.name}</span>
              <input
                type="checkbox"
                checked={projects.includes(p.id)}
                onChange={(e) => {
                  announce(false);
                  link(e.target.checked ? [...projects, p.id] : projects.filter((id) => p.id !== id));
                }}
              />
            </label>
          ))}
          {visible.length !== projects.length && (
            <button type="button" className="link" onClick={() => link(visible)}>
              {tr('授权已变化，移除失效项目')}
            </button>
          )}
          {projects.length > 12 && <small className="caution">{tr('一个计划最多可选 12 个项目。')}</small>}
        </section>
      )}
      <details open={!!routine?.until}>
        <summary>{tr('结束时间（可选）')}</summary>
        <Field label={tr('截止到')} hint={tr('按本机时区显示，必须晚于首次执行。')}>
          <input type="datetime-local" value={end} onChange={(e) => finish(e.target.value)} />
        </Field>
      </details>
      <Footer
        busy={busy}
        disabled={missing || !weekdays.length || !text.trim() || (follow && projects.length > 12)}
        label={tr('保存周期任务')}
      />
    </form>
  );
}
