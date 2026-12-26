import { timeline } from '../src/workspace.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { occurrence, scheduleOf } from '../src/work/calendar.ts';
import { Store, type State } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { workTools } from '../src/work/tools.ts';
import { fixture, until } from './util.ts';
import { team } from './team.ts';

const monday = Date.parse('2026-01-05T00:00Z');
const day = 86400000;
const daily = {
  text: 'daily summary',
  mode: 'followup',
  time: '08:01',
  timeZone: 'Asia/Shanghai',
  weekdays: [1, 2, 3, 4, 5, 6, 7],
};
function setup(t: TestContext) {
  let now = monday;
  const s = team(t, { clock: () => now });
  const m = s.w.register('papers', 'Research');
  const b = s.w.board;
  let serial = 0;
  const command = (action: string, extra: Record<string, unknown> = {}) =>
    b.command({ kind: 'routine', id: 'plan' + ++serial, sessionId: m.sessionId, action, ...extra }).routine!;
  const create = (extra?: Record<string, unknown>) => command('create', { ...daily, ...extra });
  const list = () => s.w.desk(m.id).routines;
  const grant = (projectId: string, mode: string) => s.cmd(m.sessionId, 'access', { projectId, mode });
  return { ...s, m, b, grant, command, create, list, advance: (ms: number) => (now += ms) };
}

test('one-time and recurring tools accept names and keep an intact fallback for older callers', async t => {
  const s = setup(t);
  const first = '文'.repeat(15) + '👩‍🔬';
  const text = first + '本周进展\n详细说明';
  s.create({text});
  assert.equal(s.list()[0]!.title, first + '…');
  const reminder = {at:monday+60000,text,mode:'alert'};
  s.b.command({kind:'remind',id:'untitled',sessionId:s.m.sessionId,...reminder});
  assert.equal(s.b.scheduled()[0]!.title,first + '…');
  const result = JSON.parse(await s.script(s.m.sessionId,'work_remind',{
    key:'named',...reminder,title:'本周研究进展',
  }));
  const saved = s.b.scheduled().find(item => item.id === result.reminderId);
  assert.equal(saved?.title,'本周研究进展');
  assert.equal(saved?.text,text);
  const plans = JSON.parse(await s.script(s.m.sessionId, 'work_list', { schedules: true }));
  assert.equal(plans.schedules.length, 3);
  assert.equal(plans.schedules.find((p: { routineId?: string }) => p.routineId)?.text, text);
  assert.equal(plans.schedules.find((p: { reminderId?: string }) => p.reminderId === result.reminderId)?.title, saved?.title);
  assert.ok(!JSON.stringify(plans).includes('basedOn'));
});

test('older editors preserve names on schedule edits and clearing restores the default', t => {
  const s = setup(t);
  const r = s.create({title:'Weekly review'});
  const edit = {...daily,time:'09:00',routineId:r.id};
  const moved = s.command('edit',{...edit,revision:r.revision});
  assert.equal(s.list()[0]?.title,'Weekly review');
  s.command('edit',{...edit,revision:moved.revision,title:''});
  assert.equal(s.list()[0]?.title,daily.text);
});

test('renaming keeps the interval anchor, original sources and delivered alerts', async t => {
  const s = setup(t);
  const settings = {...daily,weekdays:undefined,intervalHours:5,mode:'alert'};
  const r = s.create({...settings,title:'Old name'});
  s.advance(60001);
  await s.app.sweep();
  const before = s.list()[0]!;
  const page = () => timeline(s.app,s.m.sessionId,0,50).reminders;
  const card = page()![0]!;
  const edit = {routineId:r.id,revision:r.revision,...settings,title:'New name'};
  const renamed = s.command('edit',edit);
  assert.throws(() => s.command('edit',edit),/stale_routine/);
  assert.deepEqual(s.list()[0],{...before,revision:renamed.revision,title:'New name'});
  assert.deepEqual(page(),[{...card,title:'New name',routineTitle:'New name'}]);
  s.advance(5*3600000);
  await s.app.sweep();
  assert.equal(page()?.length,2);
  s.command('edit',{...edit,revision:renamed.revision,text:'Changed instructions',title:'Another name'});
  assert.equal(page(),undefined);
});

test('recurring alerts are isolated, with a link to their current source until retired', async t => {
  const s = setup(t);
  const r = s.create({mode:'alert',title:'Daily check'});
  s.advance(60001);
  await s.app.sweep();
  const page = () => timeline(s.app, s.m.sessionId, 0, 50);
  assert.equal(page().reminders?.[0]?.routineId, r.id);
  assert.equal(page().reminders?.[0]?.routineTitle, 'Daily check');
  assert.equal(page().reminders?.[0]?.text, daily.text);
  assert.equal(page().messages.length, 0);
  s.command('pause', {routineId:r.id,revision:r.revision});
  assert.equal(page().reminders, undefined);
});

test('weekly schedules follow IANA wall time, skip spring gaps and never duplicate a repeated hour', () => {
  const ny = (time: string) => scheduleOf(time, 'America/New_York', [7]);
  assert.equal(occurrence(ny('02:30'), Date.parse('2026-03-07T12:00Z')), Date.parse('2026-03-15T06:30Z'));
  const first = Date.parse('2026-11-01T05:30Z');
  assert.equal(occurrence(ny('01:30'), first - 1), first);
  assert.equal(occurrence(ny('01:30'), first), Date.parse('2026-11-08T06:30Z'));
  assert.equal(occurrence(ny('01:30'), first + 3600000, -1), first);
  assert.equal(occurrence(scheduleOf('05:46', 'Asia/Kathmandu', [1]), monday), monday + 60000);
  assert.throws(() => scheduleOf('09:65', 'UTC', [1]), /invalid_routine_schedule/);
  assert.throws(() => scheduleOf('09:00', 'No/Zone', [1]), /invalid_routine_schedule/);
  assert.throws(() => scheduleOf('09:00', 'UTC', [0]), /invalid_routine_schedule/);
});

test('chat tool creates a recurring plan, trial does not shift the slot, edits and stale devices cannot duplicate it', async (t) => {
  const s = setup(t);
  const sid = s.m.sessionId;
  const result = JSON.parse(await s.script(sid, 'work_routine', { key: 'add', action: 'create', ...daily }));
  const { id } = result.routine;
  assert.equal(s.list()[0]?.nextAt, monday + 60000);
  assert.equal(JSON.parse(await s.script(sid, 'work_routine', { action: 'list' }))[0].id, id);
  const one = { routineId: id, revision: 1, id: 'trial' };
  const trial = s.command('run', one);
  assert.deepEqual(s.command('run', one), trial);
  assert.equal(trial.nextAt, monday + 60000);
  assert.throws(() => s.command('run', { ...one, id: 'secondDevice' }), /stale_routine/);
  await until(() => s.replies(sid).some((r) => r.text.includes('Scheduled check for this Bot.')));
  assert.equal(s.b.inbox(s.m.id).items.length, 1);
  const edit = s.command('edit', { routineId: id, revision: 2, ...daily, time: '09:00' });
  assert.equal(edit.nextAt, monday + 3600000);
  const paused = JSON.parse(
    await s.script(sid, 'work_routine', { key: 'pause', action: 'pause', routineId: id, revision: 3 }),
  );
  assert.equal(paused.routine.status, 'paused');
  s.advance(3600001);
  s.b.due();
  assert.equal(s.list()[0]?.nextAt, undefined);
  const resumed = s.command('resume', { routineId: id, revision: 4 });
  assert.equal(resumed.nextAt, monday + day + 3600000);
  s.command('cancel', { routineId: id, revision: 5 });
  assert.deepEqual(s.list(), []);
  s.advance(2 * day);
  s.b.due();
  assert.equal(s.b.inbox(s.m.id).items.length, 0);
});

function routineTools(s: ReturnType<typeof setup>, turnId: string) {
  const state: State = {
    id: s.m.sessionId,
    role: 'bot',
    queue: [],
    archived: false,
    paused: false,
    active: { turnId, phase: 'running', questions: [] },
  };
  const tools = [...workTools(s.w, s.m, state), ...s.app.notes.tools(state)];
  return (name: string, args = {}) =>
    tools.find((tool) => name === tool.name)!.run(args, new AbortController().signal);
}

test('a personal check can read private notes without borrowing project access', async (t) => {
  const s = setup(t);
  s.cmd('home', 'project', { projectId: 'a', name: 'Project a' });
  s.grant('a', 'view');
  s.app.notes.save({ botId: s.m.id, text: 'personal', visibility: 'scope' });
  s.app.notes.save({ projectId: 'a', text: 'outside', visibility: 'grant' });
  s.create();
  s.advance(60000);
  s.b.due();
  const use = routineTools(s, s.b.inbox(s.m.id).items[0]!.id);
  const { items } = JSON.parse(await use('memory_index'));
  assert.deepEqual(items.map((i: { preview: string }) => i.preview), ['personal']);
  assert.equal(JSON.parse(await use('memory_read', { handle: items[0].handle })).text, 'personal');
  await assert.rejects(use('memory_index', { projectId: 'a' }), /memory_unavailable/);
});

test('cross-project checks stay in the chosen projects, and revocation before delivery invalidates pending notices', async (t) => {
  const s = setup(t);
  for (const id of ['a', 'b', 'unselected']) {
    s.cmd('home', 'project', { projectId: id, name: 'Project ' + id });
    s.grant(id, 'view');
  }
  assert.throws(() => s.create({ projectIds: ['other'] }), /project_not_found/);
  assert.throws(() => s.create({ projectIds: ['a'], mode: 'alert' }), /invalid_routine/);
  const r = s.create({ projectIds: ['a', 'b'] });
  s.advance(60000);
  s.b.due();
  const notice = s.b.inbox(s.m.id).items[0]!;
  const prompt = s.b.prompt(notice.id)!;
  assert.match(prompt, /Project a/);
  assert.match(prompt, /Project b/);
  assert.doesNotMatch(prompt, /unselected/);
  const use = routineTools(s, notice.id);
  s.app.notes.save({ botId: s.m.id, text: 'personal', visibility: 'scope' });
  s.app.notes.save({ projectId: 'a', text: 'local only', visibility: 'scope' });
  s.app.notes.save({ projectId: 'a', text: 'selected', visibility: 'grant' });
  s.app.notes.save({ projectId: 'unselected', text: 'unrelated', visibility: 'grant' });
  await assert.rejects(use('memory_index'), /memory_unavailable/);
  await assert.rejects(use('memory_index', { projectId: 'unselected' }), /memory_unavailable/);
  const { items } = JSON.parse(await use('memory_index', { projectId: 'a' }));
  assert.deepEqual(items.map((i: { preview: string }) => i.preview), ['selected']);
  const handle = items[0].handle;
  assert.equal(JSON.parse(await use('memory_read', { handle })).text, 'selected');
  const desk = JSON.parse(await use('work_list'));
  assert.deepEqual(desk.directory.projects.map((p: { id: string }) => p.id).sort(), ['a', 'b']);
  await assert.rejects(use('board_read', { projectId: 'unselected' }), /project_not_found/);
  await assert.rejects(use('work_list', { schedules: true }), /routine_read_only/);
  await assert.rejects(use('work_routine', { action: 'list' }), /routine_read_only/);
  await assert.rejects(
    use('work_delegate', { key: 'do', title: 'test', brief: 'test' }),
    /routine_read_only/,
  );
  s.grant('b', 'none');
  s.grant('b', 'view');
  assert.equal(s.list()[0]?.status, 'invalid');
  assert.equal(s.list()[0]?.text, '');
  assert.deepEqual(s.list()[0]?.projectIds, []);
  assert.equal(s.b.prompt(notice.id), undefined);
  await assert.rejects(use('work_list'), /stale_routine/);
  await assert.rejects(use('memory_index', { projectId: 'a' }), /stale_routine/);
  await assert.rejects(use('memory_read', { handle }), /stale_routine/);
  assert.throws(() => s.command('run', { routineId: r.id, revision: 2 }), /stale_routine/);
  assert.ok(s.app.inbox.page('test').items.some((a) => a.reason === 'routine_invalid'));
  s.command('cancel', { routineId: r.id, revision: 2 });
  assert.equal(s.app.inbox.page('test').items.find((a) => a.reason === 'routine_invalid')?.closed, true);
});

test('withdrawing the initiating message hides the schedule and its fired inbox reminder, and prevents future work', async (t) => {
  const s = setup(t);
  await s.chat('papers', 'alert', 'source');
  await until(() => s.replies('papers').length);
  const plan = s.create({ mode: 'alert', basedOn: [{ messageId: 'source', version: 1 }] });
  s.advance(60000);
  s.b.due();
  const reminders = () => s.app.inbox.page('test').items.filter((a) => a.reminderId);
  assert.equal(reminders()[0]?.reminder, daily.text);
  s.command('edit',{ ...daily,mode:'alert',routineId:plan.id,revision:plan.revision,title:'Weekly review' });
  assert.equal(reminders()[0]?.reminderTitle, 'Weekly review');
  await s.app.command({
    kind: 'withdraw',
    sessionId: 'papers',
    id: 'withdraw',
    messageId: 'source',
    version: 1,
  });
  assert.equal(s.list()[0]?.status, 'invalid');
  assert.equal(timeline(s.app,'papers',0,50).reminders, undefined);
  assert.equal(reminders()[0]?.closed, true);
  assert.equal(reminders()[0]?.reminder, undefined);
  assert.equal(reminders()[0]?.reminderTitle, undefined);
  s.advance(day);
  s.b.due();
  assert.equal(reminders().length, 1);
});

test('only the owning Global Bot can act, background checks can be silent and expiration is terminal', async (t) => {
  const s = setup(t);
  s.w.register('other');
  const project = s.cmd('home', 'project', { projectId: 'paper', name: 'Paper' });
  const r = s.create({ text: 'routine-silent', until: monday + 120000 });
  assert.throws(
    () => s.command('pause', { routineId: r.id, revision: r.revision, sessionId: 'other' }),
    /routine_not_found/,
  );
  assert.throws(() => s.create({ sessionId: project.sessionId }), /global_bot_required/);
  s.advance(61000);
  await s.app.sweep();
  await until(() => s.store.after(0, 200).some((e) => e.event.type === 'session.silent'));
  await until(() => !s.state('papers')?.active);
  assert.equal(s.replies('papers').length, 0);
  s.advance(60000);
  await s.app.sweep();
  assert.equal(s.list()[0]?.status, 'expired');
  assert.throws(() => s.command('resume', { routineId: r.id, revision: 2 }), /stale_routine/);
});

test('a restart coalesces missed occurrences, preserves the next slot and does not repeat deliveries', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-routine-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = monday;
  const withServer = async (action: (app: Runtime) => void) => {
    const store = new Store(join(root, 'state.db'), 'routines', () => now);
    const app = new Runtime(store, {
      autoRegister: true,
      launch: { ...fixture, cwd: root },
      clock: () => now,
    });
    try {
      action(app);
    } finally {
      await app.shutdown();
      store.close();
    }
  };
  await withServer((app) => {
    app.work.register('alice');
    app.work.board.command({
      kind: 'routine',
      id: 'create',
      sessionId: 'alice',
      action: 'create',
      ...daily,
      mode: 'alert',
    });
  });
  now += 8 * day + 90000;
  const check = (app: Runtime) => {
    app.work.board.due();
    app.work.board.due();
    assert.equal(app.inbox.page('test').items.filter((a) => a.reminder === daily.text).length, 1);
    assert.equal(app.work.desk('alice').routines[0]?.nextAt, monday + 9 * day + 60000);
    assert.equal(app.snapshot().sessions.length, 0);
  };
  await withServer(check);
  await withServer(check);
});

test('an overdue recurring follow-up waits behind active chat without taking its steering slot', async (t) => {
  const s = setup(t);
  s.create();
  await s.chat('papers', 'hold', 'first');
  await until(() => s.l.state('papers')?.active?.phase === 'running');
  s.advance(60000);
  await s.app.sweep();
  assert.equal(s.b.inbox('papers').items[0]?.state, 'pending');
  assert.equal(s.l.state('papers')?.queue.length, 0);
  await s.chat('papers', 'answer now', 'next');
  await until(() => s.replies('papers').length === 2 && s.replies('papers')[1]?.status === 'complete');
  assert.equal(s.replies('papers')[0]?.text, 'answer now');
  assert.match(s.replies('papers')[1]!.text, /Scheduled check for this Bot/);
});

test('a withdrawn trial closes just that inbox card, keeping the independently authorized plan', async (t) => {
  const s = setup(t);
  const plan = s.create({ mode: 'alert' });
  await s.chat('papers', 'test once', 'trialSource');
  await until(() => s.replies('papers').length);
  s.command('run', { routineId: plan.id, revision: 1, basedOn: [{ messageId: 'trialSource', version: 1 }] });
  assert.equal(s.app.inbox.page('test').items.find((n) => n.kind === 'reminder')?.reminder, daily.text);
  await s.app.command({
    kind: 'withdraw',
    sessionId: 'papers',
    id: 'withdrawTrial',
    messageId: 'trialSource',
    version: 1,
  });
  assert.equal(s.app.inbox.page('test').items.find((n) => n.kind === 'reminder')?.closed, true);
  assert.equal(s.list()[0]?.status, 'active');
  s.advance(60000);
  s.b.due();
  assert.equal(
    s.app.inbox.page('test').items.filter((n) => !n.closed && n.reminder === daily.text).length,
    1,
  );
});

test('monthly skips missing dates and elapsed hourly rules keep their anchor on edit, pause and resume', t=>{
 const monthly=scheduleOf('09:00','UTC',undefined,31);
 const jan=Date.parse('2028-01-31T09:00Z');
 const mar=Date.parse('2028-03-31T09:00Z');
 assert.equal(occurrence(monthly,jan),mar);
 assert.equal(occurrence(monthly,mar-1,-1),jan);
 const spring=Date.parse('2026-03-08T06:30Z');
 const hourly=scheduleOf('01:30','America/New_York',undefined,undefined,2,spring-60000);
 assert.equal(occurrence(hourly,spring),spring+7200000);
 assert.equal(occurrence(hourly,spring+7200001,-1),spring+7200000);
 for(const [d,h] of [[0,undefined],[1,2],[undefined,0],[undefined,25],[undefined,0.5]])
   assert.throws(()=>scheduleOf('02:00','UTC',undefined,d,h),/invalid_routine_schedule/);
 const x=setup(t);
 const plan=x.create({weekdays:undefined,intervalHours:2});
 const action=(action:string,extra={})=>x.command(action,{routineId:plan.id,revision:x.list()[0]!.revision,...extra});
 action('pause');
 x.advance(3*3600000);
 action('resume');
 assert.equal(x.list()[0]!.nextAt,monday+4*3600000+60000);
 action('edit',{...daily,weekdays:undefined,monthDay:31});
 assert.equal(x.list()[0]!.nextAt,Date.parse('2026-01-31T00:01Z'));
 assert.equal(x.list()[0]!.intervalHours,undefined);
 action('edit',daily);
 assert.equal(x.list()[0]!.monthDay,undefined);
});
