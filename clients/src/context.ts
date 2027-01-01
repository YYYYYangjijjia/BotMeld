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
  | { kind: 'search'; sessionId?: string }
  | {
      kind:
        | 'settings'
        | 'updates'
        | 'devices'
        | 'inbox'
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
export function status(m: Member, s?: Session) {
  if (m.archived) return tr('已归档');
  if (m.nativeAway) return tr('已交给原生端');
  if (m.checkingResult) return tr('负责人核查中');
  if (m.taskStatus === 'needs_check') return tr('查看异常');
  const notice = s && recoveryNotice(s, m.provider);
  if (notice) return notice.short;
  if (m.needsHuman) return tr('等你回复');
  if (m.waitingForJob) return tr('等待后台结果');
  if (m.taskStatus && m.taskStatus !== 'running') return taskLabels[m.taskStatus];
  if (s?.paused) return tr('已暂停');
  if (s?.waiting) return tr('排队中');
  if (s?.active?.phase === 'starting') return s.bound ? tr('正在恢复会话') : tr('正在启动');
  if (s?.active) return s.active.phase === 'stopping' ? tr('停止中') : tr('处理中');
  return s?.queue.length ? tr('待投递') : m.busy ? tr('处理中') : tr('空闲');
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
export function workerPriority(worker?: Member, task?: Task) {
  const status = task?.status ?? worker?.taskStatus;
  if (worker?.needsHuman || task?.attention || status === 'needs_check') return 0;
  if (status === 'paused') return 2;
  return worker?.busy || worker?.waitingForJob || status === 'running' ||
    (task && !['accepted','cancelled'].includes(status ?? '')) ? 1 : 2;
}
export function delegatedStatus(task: Task, worker?: Member) {
  return workerPriority(worker,task) === 0 ? tr('待检查') : taskStatusLabel(task);
}
// Only the selected Bot's desk has a meaningful "related" flag. A project
// overview includes other members' assignments and is not a delegation chain.
export function delegatedWorkers(bot: Member, members: Member[], desk?: Desk) {
  if (!desk || desk.botId !== bot.id) return [];
  const roster = new Map(members.map(m => [m.id, m]));
  const seen = new Set<string>();
  return desk.current.filter(t => t.related && !t.stale && t.executor && t.ownerId !== bot.id)
    .sort((a,b) => workerPriority(roster.get(a.executor!.id),a) - workerPriority(roster.get(b.executor!.id),b)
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
