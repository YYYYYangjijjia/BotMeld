import { useState } from 'react';
import { Bell, CalendarClock, Plus, SquareStack, Trash2 } from 'lucide-react';
import type { Desk, Member } from './api.ts';
import { useAction, useRead, useUI } from './context.ts';
import { Avatar, Field, Footer, Icon, Loading, Row } from './shared.tsx';
import './routines.css';

type Routine = Desk['routines'][number];
const days = [1, 2, 3, 4, 5, 6, 7];
const workdays = days.slice(0, 5);
const weekday = '一二三四五六日';
const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = [...new Set([local, 'Asia/Shanghai', 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])];
const zoneLabel = (zone: string) => (zone === 'Asia/Shanghai' ? '北京时间' : zone.replaceAll('_', ' '));
function frequency(values: number[]) {
  if (values.length === 7) return '每天';
  if (values.join() === workdays.join()) return '工作日';
  return '每周' + values.map((n) => weekday[n - 1]).join('、');
}
function when(at: number, timeZone: string) {
  return new Date(at).toLocaleString('zh-CN', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
}
const stateLabels: Record<string, string> = {
  recorded: '已进收件箱',
  pending: '等待唤醒',
  queued: '排队中',
  delivered: '已交给助手',
  applied: '已处理',
  superseded: '已失效',
  refused: '未送达',
  uncertain: '待核对',
  skipped: '已跳过',
};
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
  const { api, open, online } = useUI();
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
  const label = plan.status === 'expired' ? '计划已到期' : '来源或项目授权已变更，任务已停止';
  return (
    <article className="routine-card">
      <div className="row">
        {plan.mode === 'alert' ? <Bell size={16} /> : <CalendarClock size={16} />}
        <strong className="fill">
          {frequency(plan.weekdays)} · {plan.time}
        </strong>
        <small>{zoneLabel(plan.timeZone)}</small>
        <Icon
          label="取消周期任务"
          icon={Trash2}
          disabled={disabled}
          onClick={() =>
            open({
              kind: 'confirm',
              title: '取消周期任务',
              description: ended ? label : '停止后续执行，已交给助手的工作可能仍在进行。',
              action: '确认取消',
              onConfirm: () => perform('cancel'),
            })
          }
        />
      </div>
      <p>{ended ? label : plan.text}</p>
      {!ended && (
        <>
          <small>
            {plan.mode === 'alert' ? '仅提醒' : '由 ' + member.name + ' 跟进'}
            {links.length ? ' · ' + links.map((p) => p.name).join('、') : ''}
          </small>
          <small>
            {paused ? '已暂停' : plan.nextAt ? '下次 ' + when(plan.nextAt, plan.timeZone) : '本期最后一次'}
            {plan.until && ' · 截至 ' + when(plan.until, plan.timeZone)}
          </small>
          {last && (
            <small>
              {last.trial ? '试运行' : '上次'} {when(last.at, plan.timeZone)} ·{' '}
              {stateLabels[last.state] ?? '状态待核对'}
            </small>
          )}
          <div className="wrap">
            <button
              type="button"
              className="link"
              disabled={disabled}
              onClick={() => void run(() => perform('run'), '已安排试运行，原定时间不变')}
            >
              试运行
            </button>
            <button
              type="button"
              className="link"
              disabled={disabled}
              onClick={() => open({ kind: 'routineEdit', member, routine: plan })}
            >
              编辑
            </button>
            <span className="fill" />
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => void run(() => perform(paused ? 'resume' : 'pause'))}
            >
              {paused ? '恢复计划' : '暂停计划'}
            </button>
          </div>
        </>
      )}
    </article>
  );
}

export function Routines({ member }: { member: Member }) {
  const { open, home, online } = useUI();
  const { value: desk, error, retry } = useRoutineDesk(member);
  const reminders = home.reminders.filter((r) => r.sessionId === member.sessionId);
  if (!desk) return <Loading error={error} retry={retry} />;
  const plans = desk.routines;
  return (
    <div className="form">
      <div className="row">
        <Avatar member={member} />
        <strong className="fill">{member.name}</strong>
        <button
          type="button"
          className="primary"
          disabled={!online || !plans}
          onClick={() => open({ kind: 'routineEdit', member })}
        >
          <Plus size={15} /> 新建周期任务
        </button>
      </div>
      {!plans ? (
        <small>请先升级服务器以支持周期任务。</small>
      ) : !plans.length ? (
        <small>让助手按时汇总已授权项目的进展，或只发一条提醒。</small>
      ) : (
        plans.map((plan) => <Card key={plan.id} member={member} plan={plan} desk={desk} refresh={retry} />)
      )}
      <section>
        <Row
          icon={Bell}
          titleText="一次性提醒"
          detail={reminders.length ? reminders.length + ' 项待触发' : '设定具体日期和时间'}
          onClick={() => open({ kind: 'remind', member })}
        />
        <Row
          icon={SquareStack}
          titleText="跨项目协作"
          detail="管理可跟进的项目"
          onClick={() => open({ kind: 'access', member })}
        />
      </section>
    </div>
  );
}

const localDate = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function RoutineEditor({ member, routine }: { member: Member; routine?: Routine }) {
  const { api, back, open } = useUI();
  const { value: desk, error, retry } = useRoutineDesk(member);
  const { busy, run } = useAction();
  const [text, change] = useState(routine?.text ?? '');
  const [mode, kind] = useState(routine?.mode ?? 'followup');
  const [time, setTime] = useState(routine?.time ?? '08:30');
  const [zone, choose] = useState(routine?.timeZone ?? local);
  const [weekdays, select] = useState(routine?.weekdays ?? days);
  const [repeat, cycle] = useState(
    weekdays.length === 7 ? 'daily' : weekdays.join() === workdays.join() ? 'workdays' : 'weekly',
  );
  const [projects, link] = useState(routine?.projectIds ?? []);
  const [end, finish] = useState(routine?.until ? localDate(routine.until) : '');
  if (!desk) return <Loading error={error} retry={retry} />;
  const allowed = desk.directory.projects;
  const stale = routine && desk.routines?.find((r) => r.id === routine.id)?.revision !== routine.revision;
  const follow = mode === 'followup';
  const visible = projects.filter((id) => allowed.some((p) => p.id === id));
  const missing = follow && visible.length !== projects.length;
  if (stale) return <Loading error="任务已变化，请返回后重新查看。" />;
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
            weekdays,
            text,
            mode,
            projectIds: follow ? projects : [],
            until: end ? new Date(end).getTime() : undefined,
          });
          back();
        }, '周期任务已保存');
      }}
    >
      <Field label="运行方式">
        <select value={mode} onChange={(e) => kind(e.target.value as Routine['mode'])}>
          <option value="followup">唤醒 {member.name} 跟进</option>
          <option value="alert">仅提醒我，不调用模型</option>
        </select>
      </Field>
      <Field
        label="内容"
        hint={follow ? '有价值的结果回到这条对话，例行进度可静默处理。' : '到时由服务器将提醒送到收件箱。'}
      >
        <textarea
          rows={3}
          maxLength={600}
          required
          value={text}
          onChange={(e) => change(e.target.value)}
          placeholder={follow ? '汇总本周评审进展，重点关注待决定事项' : '提醒我复核文档'}
        />
      </Field>
      <div className="fields">
        <Field label="重复">
          <select
            value={repeat}
            onChange={(e) => {
              cycle(e.target.value);
              select(e.target.value === 'daily' ? days : e.target.value === 'workdays' ? workdays : [1]);
            }}
          >
            <option value="daily">每天</option>
            <option value="workdays">工作日（周一至周五）</option>
            <option value="weekly">每周自选</option>
          </select>
        </Field>
        <Field label="执行时间">
          <input type="time" value={time} required onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      {repeat === 'weekly' && (
        <div className="routine-days" role="group" aria-label="每周执行日">
          {days.map((n) => (
            <button
              key={n}
              aria-label={'周' + weekday[n - 1]}
              type="button"
              aria-pressed={weekdays.includes(n)}
              onClick={() =>
                select(weekdays.includes(n) ? weekdays.filter((v) => v !== n) : [...weekdays, n].sort())
              }
            >
              {weekday[n - 1]}
            </button>
          ))}
        </div>
      )}
      <Field label="执行时区">
        <select value={zone} onChange={(e) => choose(e.target.value)}>
          {[...new Set([zone, ...zones])].map((value) => (
            <option key={value} value={value}>
              {zoneLabel(value)}
              {value === local ? ' · 本机' : ''}
            </option>
          ))}
        </select>
      </Field>
      {follow && (
        <section>
          <div className="section-title">
            <h3>关联项目</h3>
            <button className="link" type="button" onClick={() => open({ kind: 'access', member })}>
              管理授权
            </button>
          </div>
          <small>仅查询选中的项目。未选择时只跟进本助手的工作。</small>
          {allowed.map((p) => (
            <label key={p.id} className="setting">
              <span className="clip fill">{p.name}</span>
              <input
                type="checkbox"
                checked={projects.includes(p.id)}
                onChange={(e) =>
                  link(e.target.checked ? [...projects, p.id] : projects.filter((id) => p.id !== id))
                }
              />
            </label>
          ))}
          {missing && (
            <button type="button" className="link" onClick={() => link(visible)}>
              授权已变化，移除失效项目
            </button>
          )}
          {projects.length > 12 && <small className="caution">一个计划最多可选 12 个项目。</small>}
        </section>
      )}
      <details open={!!routine?.until}>
        <summary>结束时间（可选）</summary>
        <Field label="截止到" hint="按本机时区显示，必须晚于首次执行。">
          <input type="datetime-local" value={end} onChange={(e) => finish(e.target.value)} />
        </Field>
      </details>
      <Footer
        busy={busy}
        disabled={missing || !weekdays.length || !text.trim() || (follow && projects.length > 12)}
        label="保存周期任务"
      />
    </form>
  );
}
