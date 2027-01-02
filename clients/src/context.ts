import { themes } from '../../server/src/visual-format.ts';
import { tr, translated } from './locale.ts';
import { createContext, use, useEffect, useRef, useState } from 'react';
import type { Client, Data } from './client.ts';
import type {
  Api,
  Desk,
  Home,
  Project,
  Member,
  Session,
  Task,
  Ref,
  Issue,
  Message,
  Post,
  Params,
  Prop,
} from './api.ts';
import { code, explain } from './errors.ts';
import { recoveryNotice } from './recovery.ts';

export type Panel = 'overview' | 'work' | 'members' | 'board' | 'files' | 'memory' | 'workspace' | 'matters' | 'web';
export function hasMatters(home: Home, m: Member) {
  return !!home.matters && !m.departure && !m.quick && !m.direct &&
    (m.scope.kind === 'project' ? m.role === 'bot' && m.matterTracking !== undefined :
      m.role === 'bot' || !!m.pinned || !!m.resident);
}
export type MatterRef = {messageId: string; version: number; linked?: string[]};
export function hasWorkspace(home: Home, m: Member) {
  return !!home.workerWorkspace && !m.departure && !m.quick && !m.direct && (m.role === 'worker' || m.scope.kind === 'private');
}
export function hasConversationRail(home: Home, m: Member) {
  return m.role === 'bot' ? !m.quick && !m.direct : hasWorkspace(home, m);
}
export function hasWorkerNotes(home: Home, m: Member) {
  return !!home.workerResidency && m.role === 'worker' && !!(m.pinned || m.resident);
}
export const projectTabs: readonly Panel[] = ['overview', 'board', 'members', 'work', 'files', 'memory'];
export type PanelRoute = {
  kind: 'project' | 'bot' | 'session';
  id: string;
  tab: Panel;
  matterRef?: MatterRef;
  linkedFile?: { memberId: string; path: string; serial: number };
  report?: { taskId: string; version: number };
  directory?: { folder: string; path: string; remote: boolean; item?: import('./files.ts').ProjectEntry };
  directoryScope?: string;
  teamView?: 'seats' | 'org' | 'live';
  boardView?: string;
  full: boolean;
};
// Tapping and swiping a tab open the same root, without carrying file details
// into another view. Members and Workers both reopen on the collaboration map.
export function panelTabRoute(route: PanelRoute, tab: Panel): PanelRoute {
  if (tab === 'web') return { ...route, tab };
  const { kind, id, boardView, teamView } = route;
  return { kind, id, tab, boardView, full: true,
    teamView: tab === 'members' && route.tab !== tab ? undefined : teamView };
}
export function teamViewFor(route: PanelRoute) {
  return route.teamView ?? 'live';
}
export type HomePage = 'messages' | 'projects' | 'me';
export type Audience = { team: boolean; mentions: string[] };
export type Sheet =
  | { kind: 'inbox'; sessionId?: string }
  | { kind: 'search'; sessionId?: string }
  | {
      kind:
        | 'settings'
        | 'updates'
        | 'devices'
        | 'create'
        | 'newProject'
        | 'history';
    }
  | { kind: 'subscribe'; rule?: import('./api.ts').Rule; memberId?: string }
  | { kind: 'postAttributes'; value: import('./api.ts').Attributes; save: (a: import('./api.ts').Attributes) => void }
  | { kind: 'engine'; usageOnly?: boolean; provider?: Member['provider'] }
  | { kind: 'nativeContext'; sessionId: string; provider?: Member['provider']; anchor?: {top:number;right:number} }
  | { kind: 'monitors'; connections?: boolean }
  | { kind: 'connections'; search?: boolean; memberId?: string; projectId?: string; serviceId?: string; tab?: 'details' | 'tools' | 'edit' | 'usage' }
  | { kind: 'library'; memberId?: string; projectId?: string; skillId?: string }
  | { kind: 'monitorDetail'; id: string }
  | { kind: 'monitorAdd' }
  | { kind: 'access'; member?: Member }
  | { kind: 'remind'; member?: Member }
  | { kind: 'matterList'; member: Member }
  | { kind: 'workerList'; member: Member; delegated: boolean }
  | { kind: 'scheduleList'; member: Member }
  | { kind: 'reminderDetail'; member: Member; id: string; history?: boolean }
  | { kind: 'routines'; member: Member; routineId?: string }
  | { kind: 'routineEdit'; member: Member; routine?: import('./api.ts').Desk['routines'][number] }
  | { kind: 'quick'; sessionId: string }
  | { kind: 'contact'; sessionId: string }
  | { kind: 'quickRename'; sessionId: string }
  | { kind: 'handoff'; sessionId: string }
  | { kind: 'project'; project: Project }
  | { kind: 'removeProject'; project: Project }
  | { kind: 'repositories'; project?: Project; folderKey?: string; binding?: import('./Repositories.tsx').FolderBinding }
  | import('./native-state.ts').NativePanel
  | { kind: 'connectProject'; repository: import('./Repositories.tsx').Preview }
  | { kind: 'newBot'; project?: Project; starter?: true }
  | { kind: 'newWorker'; bot: Member }
  | { kind: 'profile'; member: Member }
  | { kind: 'voice'; projectId?: string; service?: boolean }
  | { kind: 'directories'; memberId?: string; path?: string }
  | { kind: 'protectedServices'; controls: React.RefObject<import('./ProtectedServices.tsx').ProtectionControls | null> }
  | { kind: 'compaction'; memberId?: string; projectId?: string }
  | { kind: 'dreamPolicy'; projectId?: string }
  | { kind: 'residentNotes'; botId: string }
  | { kind: 'workerNotes'; botId: string; taskId: string }
  | { kind: 'harness'; memberId?: string; projectId?: string }
  | { kind: 'resources' }
  | { kind: 'visualWorkshop'; sessionId?:string }
  | { kind: 'petStudio'; pet: Member['pet']; prop?: Prop; apply: (pet: Member['pet']) => void }
  | { kind: 'issue'; issue: Issue }
  | { kind: 'task'; taskId: string; botId: string }
  | { kind: 'report'; taskId: string; botId: string; version: number }
  | { kind: 'delegate'; bot: Member; workerId?: string; board?: Ref; basis?: Ref[]; previous?: Task }
  | { kind: 'queue'; sessionId: string }
  | { kind: 'revise'; message: Message; withdraw?: boolean }
  | { kind: 'revisePost'; post: Post; withdraw?: boolean }
  | {
      kind: 'confirm';
      title: string;
      description: string;
      action: string;
      danger?: boolean;
      allowOffline?: boolean;
      onConfirm: (active: () => boolean) => Promise<unknown>;
    }
  | { kind: 'paste'; text: string }
  | { kind: 'localCache'; sid?: string }
  | { kind: 'cacheManager' }
  | { kind: 'cache'; sid?: string }
  | { kind: 'attachment'; file: import('./files.ts').Part };
export { themes };
export type Theme = typeof themes[number][0];
type Workspace = {
  phone: boolean;
  onHome: boolean;
  directory?: ReturnType<typeof import('./directoryOrder.ts').useDirectoryOrder>;
  ambient?: ReturnType<typeof import('./Ambient.tsx').useAmbient>;
  titlePet?: { pocket?: {size:number;tilt:boolean;change(size:number,tilt:boolean):void}; enabled: boolean; set(enabled: boolean): void };
  client: Client;
  api: Api;
  data: Data;
  home: Home;
  current?: Member;
  project?: Project;
  bot?: Member;
  session?: Session;
  members: Member[];
  memberActivity: ReturnType<typeof activityLookup>;
  tasks: Task[];
  // Display only. Actions always resolve against data.desk and the live workspace.
  panelPreview?: Pick<Desk, 'current' | 'history'> & {
    memberIds: ReadonlySet<string>;
    projects: { id: string; name: string }[];
    routineCount: number;
  };
  pending: Issue[];
  online: boolean;
  showOffline: boolean;
  panel: Panel;
  show: (panel: Panel) => void;
  matterId?: string;
  filterMatter: (member: Member, id?: string) => void;
  fileMatter: (member: Member, source: MatterRef) => void;
  linkedFile?: PanelRoute['linkedFile'];
  showFile: (member: Member, path: string) => void;
  showProject: (project: Project, tab?: Panel) => void;
  showBot: (member: Member, tab?: Panel) => void;
  openRail: () => void;
  navigateBack: () => void;
  audience: Audience;
  setAudience: (value: Audience) => void;
  open: (sheet: Sheet) => void;
  replaceSheet: (sheet: Sheet) => void;
  close: () => void;
  back: () => void;
  go: (sessionId: string, panel?: Panel, created?: boolean) => void;
  jump: (sessionId: string, messageId: string) => void;
  jumpTo?: string;
  clearJump: () => void;
  reply: (issue?: Issue) => void;
  answer?: Issue;
  focus: () => void;
  say: (text: string) => void;
  notifyError: (error: unknown) => void;
  theme: Theme;
  dark: boolean;
  palette?: Theme | import('../../server/src/visual-format.ts').PackId;
  setTheme: (theme: Theme | import('../../server/src/visual-format.ts').PackId) => void;
  darkChoice: boolean | null;
  setDark: (dark: boolean | null) => void;
};
export const Context = createContext<Workspace | null>(null);
// A memoized surface subscribes to its own snapshot. Reading both contexts
// would let a shell update invalidate every row even on an inert page.
export const SurfaceContext = createContext<Workspace | null>(null);
export function useUI() {
  const ui = use(SurfaceContext) ?? use(Context);
  if (!ui) throw Error('no_workspace');
  return ui;
}
export function useAction(refresh = true) {
  const { client, notifyError, say } = useUI();
  const [busy, set] = useState(false);
  const working = useRef(false);
  async function run(f: () => Promise<unknown>, message?: string) {
    if (working.current) return;
    working.current = true;
    set(true);
    try {
      await f();
      if (message) say(message);
    } catch (e) {
      notifyError(e);
    } finally {
      working.current = false;
      set(false);
      if (refresh) client.schedule(0);
    }
  }
  return { busy, run };
}
// Keep the last successful read during a background refresh, but never across
// resource or authorization changes. Ignore responses to unmounted panels.
export function useRead<T>(key: string, load: () => Promise<T>, watch: boolean | 'workspace' = false, enabled = true) {
  const { data, online, showOffline } = useUI();
  key = data.scopeVersion + ':' + key;
  const [version, retry] = useState(0);
  const [state, set] = useState<{ key: string; value?: T; error?: string }>();
  const read = useRef(load);
  read.current = load;
  // Selecting another chat refreshes its desk without changing the workspace.
  const stamp = watch === 'workspace' ? data.home?.cursor : watch ? data.refresh : 0;
  useEffect(() => {
    if (!online || !enabled) return;
    let gone = false;
    read.current().then(
      (value) => {
        if (!gone) set({ key, value });
      },
      (e) => {
        if (gone) return;
        const temporary = ['timeout','connection_lost','stream_lost','gateway_busy','dns_failed'].includes(code(e));
        set(old => ({ key, error: explain(e), value: temporary && old?.key === key ? old.value : undefined }));
      },
    );
    return () => {
      gone = true;
    };
  }, [key, stamp, online, version, enabled]);
  const s = state?.key === key ? state : undefined;
  return {
    value: s?.value,
    error: s?.error ?? (showOffline ? tr('连接恢复后可刷新') : undefined),
    retry: () => retry((n) => n + 1),
  };
}
export const taskLabels: Record<Task['status'], string> = translated({
  blocked: '等依赖',
  requested: '待分派',
  queued: '排队中',
  running: '执行中',
  waiting: '等回复',
  pausing: '暂停中',
  paused: '已暂停',
  needs_check: '需核对',
  submitted: '待负责人验收',
  accepted: '已验收',
  cancelled: '已取消',
});
export const actions: Record<string, string> = translated({
  pause: '暂停',
  resume: '继续',
  add: '补充要求',
  cancel: '取消任务',
  accept: '验收通过',
  rework: '要求修改',
});
export const phases: Record<Issue['phase'], string> = translated({
  open: '待处理',
  received: '已接收',
  submitted: '已提交引擎',
  observed: '引擎已响应',
  applied: '已生效',
  expired: '已失效',
  uncertain: '生效待核对',
});
export function issueText(i: Issue) {
  const remote = i.request.kind === 'approval' && i.request.directory?.remote;
  if (remote) return (remote.files ? tr('申请删除 {0} 个文件',remote.files.length) : tr('远程目录授权')) + ' · ' + remote.host + ' · ' + remote.path;
  return i.request.kind === 'approval'
    ? i.request.detail || i.request.command || tr('请求授权')
    : i.request.questions.map((q) => q.text).join(' · ');
}
export function caption(m: Member) {
  return (
    m.title ||
    (m.role === 'worker'
      ? 'Worker'
      : m.direct
        ? tr('独立会话')
        : m.globalId
          ? tr('全局助手')
          : m.scope.kind === 'project'
            ? tr('项目成员')
            : tr('全局助手'))
  );
}
export function taskStatusLabel(t: Task) {
  if (t.status === 'waiting' && !t.attention && t.backgroundJob)
    return t.backgroundJob.wakeAt ? tr('定时等待') : tr('等待后台结果');
  return taskLabels[t.status];
}
// In priority order, show attention, execution, pending work and inactive members.
// Member.busy protects assignment and archiving even when delivery is blocked.
export type Activity = { order: 0 | 1 | 2 | 3; status: string; idle?: true };
function activity(m?: Member, task?: Task, s?: Session): Activity {
  const state = m?.taskStatus ?? task?.status;
  if (m?.archived) return {order:3, status:tr('已归档')};
  if (m?.nativeAway) return {order:3, status:tr('已交给原生端')};
  if (m?.checkingResult) return {order:2, status:tr('负责人核查中')};
  const notice = s && recoveryNotice(s, m?.provider);
  if (notice) return {
    order: notice.attention ? 0 : s?.recovery?.status === 'running' ? 1 : 2,
    status: notice.short,
  };
  if (task?.dispatchIssue) return {order:0, status:tr('等待引擎重试')};
  if (state === 'needs_check') return {order:0, status:tr('待检查')};
  if (m?.needsHuman || task?.attention) return {order:0, status:tr('等你回复')};
  if (state === 'paused' || s?.paused) return {order:3, status:tr('已暂停')};
  if (m?.waitingForJob || (state === 'waiting' && task?.backgroundJob)) {
    const job = task?.backgroundJob;
    if (job?.wakeAt) return {order:2, status:tr('定时等待')};
    return job?.status === 'running' && !job.stopRequestedAt
      ? {order:1, status:tr('后台执行')}
      : {order:2, status:tr('等待后台结果')};
  }
  if (state && state !== 'running')
    return {order: state === 'accepted' || state === 'cancelled' ? 3 : 2, status:taskLabels[state]};
  if (s?.waiting) return {order:2, status:tr('排队中')};
  if (s?.active?.phase === 'starting') return {order:2, status:s.bound ? tr('正在恢复会话') : tr('正在启动')};
  if (s?.active?.phase === 'stopping') return {order:2, status:tr('停止中')};
  if (s?.active) return {order:1, status:m?.role === 'worker' ? tr('运行中') : tr('处理中')};
  if (s?.queue.length) return {order:2, status:tr('待投递')};
  // A desk-only executor may lack a local session. When available, the
  // session can already be between turns while a task still says running.
  if (state === 'running') return s ? {order:2, status:tr('待处理')} : {order:1, status:tr('运行中')};
  if (m?.busy && m.role === 'bot') return {order:1, status:tr('处理中')};
  if (m?.busy && !s) return {order:2, status:tr('待处理')};
  return {order:3, status:tr('空闲'), idle:true};
}
export function activityLookup(members: Member[], sessions: Session[], current?: Task[]) {
  const byId = new Map(members.map(m => [m.id, m]));
  const bySession = new Map(sessions.map(s => [s.id, s]));
  const tasks = new Map(current?.map(t => [t.taskId, t]));
  return (member?: Member, task?: Task) => {
    const m = member ? byId.get(member.id) ?? member : task?.executor && byId.get(task.executor.id);
    if (task && m?.taskId && task.taskId !== m.taskId) return activity(undefined, task);
    return activity(m, task ?? (m?.taskId ? tasks.get(m.taskId) : undefined), m && bySession.get(m.sessionId));
  };
}
export function workerRows(members: Member[], memberActivity: Workspace['memberActivity'], desk?: Desk, managerId?: string) {
  const tasks = new Map([...(desk?.current ?? []), ...(desk?.history ?? [])].map(t => [t.taskId, t]));
  const lastActive = new Map<string, number>();
  for (const t of tasks.values()) {
    if (t.workerId && !t.stale)
      lastActive.set(t.workerId, Math.max(lastActive.get(t.workerId) ?? 0, t.updatedAt));
  }
  return members.flatMap(m => {
    if (m.role !== 'worker' || m.archived || (managerId && (m.managerId ?? m.creatorId) !== managerId)) return [];
    const task = m.taskId ? tasks.get(m.taskId) : undefined;
    const state = memberActivity(m, task);
    if (state.order === 3 && (m.temporary || m.routineId) && !m.pinned) return [];
    const at = Math.max(lastActive.get(m.id) ?? 0, m.recent?.at ?? 0);
    return [{ m, ...state, at, task }];
  }).sort((a, b) => a.order - b.order || b.at - a.at);
}
export function workerSummary(rows: Activity[]): Activity {
  if (!rows.length) return {order:3, status:tr('暂无 Worker')};
  const active = rows.filter(w => w.order === 1).length;
  const pending = rows.filter(w => w.order === 0).length;
  if (pending) return {order:0, status:tr('{0} 个活跃', active) + ' · ' + tr('待处理 {0}', pending)};
  if (rows.every(w => w.idle)) return {order:3, status:tr('{0} 个空闲', rows.length)};
  return {order:active ? 1 : 2, status:tr('{0} 个活跃', active)};
}
export function ref(m: Message): Ref {
  return { messageId: m.id, version: m.version };
}
export function postRef(p: Post): Ref {
  return { messageId: p.messageId, version: p.version };
}
export function inboxScope(home: Home, sessionId: string, projectId?: string) {
  const m = home.members.find(m => m.sessionId === sessionId);
  const project = projectId ?? (m?.scope.kind === 'project' ? m.scope.id : undefined);
  if (project) return home.projects.find(p => p.id === project)?.name ?? tr('项目');
  return m?.scope.kind === 'private' ? 'Global' : undefined;
}
export function memberName(home: Home, id?: string) {
  if (id === 'human' || id === 'user') return tr('我');
  return home.members.find((m) => m.id === id || m.sessionId === id)?.name ?? tr('成员');
}
// Requests travel back from the executor. Show the user the forward chain
// of this particular assignment, even when the worker has changed managers.
export function requestOrigin(home: Home, issue: Issue) {
  const path = [...issue.path].reverse();
  const executor = home.members.find(m => m.sessionId === issue.executorSession);
  const label = path.length === 1 ? tr('本会话')
    : path.length === 2 && executor?.role === 'worker' ? tr('直属 Worker') : tr('委派协作');
  return {label, path, chain:path.map(id => memberName(home,id)).join(' → ')};
}
// Only the selected Bot's desk has a meaningful "related" flag. A project
// overview includes other members' assignments and is not a delegation chain.
export function delegatedWorkers(bot: Member, members: Member[], desk?: Desk, memberActivity: Workspace['memberActivity'] = activity) {
  if (!desk || desk.botId !== bot.id) return [];
  const roster = new Map(members.map(m => [m.id, m]));
  const seen = new Set<string>();
  return desk.current.filter(t => t.related && !t.stale && t.executor && t.ownerId !== bot.id)
    .sort((a,b) => memberActivity(roster.get(a.executor!.id),a).order - memberActivity(roster.get(b.executor!.id),b).order
      || b.updatedAt - a.updatedAt)
    .filter(t => {
      const id = t.executor!.id, worker = roster.get(id);
      if (worker?.archived || (worker?.managerId ?? worker?.creatorId) === bot.id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}
export function botSchedules(bot: Member, home: Home, desk?: Desk) {
  const timers = [
    ...home.reminders.filter(r => r.sessionId === bot.sessionId)
      .map(r => ({ id:r.id, at:r.at, title:r.title || r.text, text:r.text, revision:undefined, repeat:false, paused:false })),
    ...(bot.scope.kind === 'project' ? [] : desk?.routines ?? []).filter(r => r.status === 'active' || r.status === 'paused')
      .map(r => ({ id:r.id, at:r.nextAt, title:r.title || r.text, text:r.text, revision:r.revision, repeat:true, paused:r.status === 'paused' })),
  ];
  const due = (r: typeof timers[number]) => r.paused || !r.at ? Infinity : r.at;
  return timers.sort((a,b) => due(a) - due(b));
}

export type Schedule = ReturnType<typeof botSchedules>[number] & { ended?: 'completed' | 'expired' };
export function scheduleDetail(member: Member, item: Schedule): Sheet {
  return item.repeat ? {kind:'routines', member, routineId:item.id} : {kind:'reminderDetail', member, id:item.id, history:!!item.ended};
}

export function teamBots(home: Home, project: Project) {
  return home.members
    .filter((m) => m.role === 'bot' && !m.archived && m.scope.kind === 'project' && m.scope.id === project.id)
    .sort((a, b) => Number(b.id === project.coordinatorId) - Number(a.id === project.coordinatorId));
}
export function openTask(ui: Workspace, t: Task) {
  const botId =
    ui.project && t.scope.kind === 'project' && ui.project.id === t.scope.id ? t.ownerId : ui.bot?.id;
  if (botId) ui.open({ kind: 'task', taskId: t.taskId, botId });
}
export function control(ui: Workspace, t: Task, action: string, text?: string) {
  const worker = ui.current?.role === 'worker' && ui.current.id === t.executor?.id;
  const params: Params = {
    kind: 'control',
    sessionId: worker ? ui.current!.sessionId : ui.bot?.sessionId,
    from: worker ? 'worker' : 'panel',
    taskId: t.taskId,
    version: t.version,
    action,
  };
  if (text) params.text = text;
  return ui.api.post('work', params);
}
