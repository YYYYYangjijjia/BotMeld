import { VisualSync } from './visualSync.ts';
import { activateVisuals } from './visualStore.ts';
import {
  registerDevice,
  executeNotices,
  freshNotices,
  permits,
  type NotificationSettings,
} from './deviceSync.ts';
import type { SystemPermission, Route, Params } from './platform.ts';
import { tr, translated } from './locale.ts';
import { nativeNotice, type NativeDraft } from './native-state.ts';
import {
  Api,
  value,
  operationId,
  type Entry,
  type Member,
  type Connection,
  type Timeline,
  type Desk,
  type Attention,
  type Board,
  type Attributes,
  type Issue,
  type Home,
  type Platform,
  type Message,
  type MessageRef,
  type Engine,
} from './api.ts';
import { blankPresets, type Presets } from './presets.ts';
import { code, explain, networkProblem } from './errors.ts';
import type { Pairing, Frame } from './platform.ts';
import { hasDraft } from './quick.ts';
import { isTimerAlert, mergePages, projectEvents } from './timeline.ts';
import { HistoryCache } from './history-cache.ts';
import { readFile, attachmentLimits, preparePictures, sharePictures, sizeLabel, upload, type Picked, type Part } from './files.ts';

type Draft = { recalled?: { previous?: Draft; key: string }; text: string; quotes?: MessageRef[]; paste?: string; attributes?: Attributes };
function restoreDrafts(drafts: Record<string, Draft & { quote?: MessageRef }> = {}) {
  // Earlier clients saved a single quote, including for board replies.
  for (const draft of Object.values(drafts)) {
    if (draft.quote) {
      draft.quotes = [draft.quote];
      delete draft.quote;
    }
  }
  return drafts;
}
export type Outgoing = {
  matterId?: string;
  id: string;
  sessionId: string;
  at: number;
  text: string;
  references?: MessageRef[];
  attachments?: Part[];
  error?: string;
  accepted?: number;
};
export type Data = {
  suspended?: boolean;
  replayPending?: boolean;
  status: 'boot' | 'pair' | 'connecting' | 'ready' | 'offline' | 'locked';
  account?: Connection;
  home?: Home;
  selected?: string;
  timeline?: Timeline;
  // A disk snapshot or a replay gap is for reading only until reconciled.
  historyPending?: 'cache' | 'reconnect';
  board?: Board;
  desk?: Desk;
  // Only the common project view survives while the next member's desk loads.
  projectActivity?: Pick<Desk, 'current' | 'history'> & {
    projectId: string;
    tasks: Desk['current'];
    board?: Board;
  };
  issues: Issue[];
  submitting?: string;
  inbox: Attention[];
  openItem?: string;
  presets: Presets;
  pendingLibrary?: Presets;
  drafts: Record<string, Draft>;
  nativeDrafts: Record<string, NativeDraft>;
  outbox: Outgoing[];
  staged: Record<string, Picked[]>;
  transfers: Record<string, number>;
  engine?: Engine;
  engines?: Partial<Record<NonNullable<Member['provider']>, Engine>>;
  problem?: string;
  warning?: string;
  refresh: number;
  scopeVersion: number;
  monitorRevision?: number;
  connectionRevision?: number;
  directoryRevision?: number;
  notify: boolean;
  notificationSettings?: NotificationSettings;
  systemPermission?: SystemPermission;
  savingNotifications?: boolean;
  showQuick: boolean;
  undoArchive?: { ids: string[]; until: number };
  moreBusy: boolean;
};
const fresh = (): Data => ({
  status: 'boot',
  refresh: 0,
  scopeVersion: 0,
  issues: [],
  inbox: [],
  outbox: [],
  presets: blankPresets(),
  drafts: {},
  nativeDrafts: {},
  staged: {},
  transfers: {},
  notify: false,
  showQuick: true,
  moreBusy: false,
});
export function botFor(m: Member, home: Home) {
  if (m.direct || m.quick) return;
  if (m.role === 'bot') return m;
  return (
    home.members.find((b) => b.id === (m.managerId ?? m.creatorId)) ??
    home.members.find((b) => b.role === 'bot' && b.scope.id === m.scope.id && b.scope.kind === m.scope.kind)
  );
}
const labels: Record<string, string> = translated({
  message: '新消息',
  approval: '有操作需要确认',
  question: '有问题等你回答',
  review: '执行状态待核对',
  quota: '请检查引擎额度',
  exception: '有任务需要关注',
  result: '有新的工作成果',
  reminder: '提醒时间到了',
  monitor: '监控状态发生变化',
  native: '原生会话有新进展',
  handoff: '助手已收到独立对话的交接',
  device: '有设备操作待处理',
  goal: '工作已达停止条件',
});
const locked = [
  'ssh_missing',
  'ssh_invalid_target',
  'ssh_auth',
  'ssh_host_key',
  'different_server',
  'unauthorized',
  'not_paired',
  'device_revoked',
  'unsupported_version',
  'keyring_unavailable',
  'not_found',
];
export class Client {
  readonly api: Api;
  private readonly visuals: VisualSync;
  readonly history: HistoryCache;
  private data = fresh();
  // Bridge the last upload to its first preview without downloading it again.
  private sentPictures = preparePictures([]);
  sentPicture(id: string) {
    return this.sentPictures.get(id);
  }
  releaseSentPicture(id: string) {
    this.sentPictures.delete(id);
  }
  private listeners = new Set<() => void>();
  private bridge: Platform;
  private unbind?: () => void;
  private generation = 0;
  private inspections = new Map<Member['provider'], Promise<Engine>>();
  private inspectedAt = new Map<Member['provider'], number>();
  private cursor = 0;
  // A workspace read started before the completion may still be in flight.
  // Retain the receipt only until the workspace cursor catches up.
  private completedTurns = new Map<string, number>();
  private watchKey = '';
  private replaying?: { through: number };
  private retryDelay = 900;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private refreshing?: Promise<void>;
  private attentionRevision = 0;
  private attentionRead?: { revision: number; promise: Promise<void> };
  private confirmedInbox: Attention[] = [];
  private pendingReads = new Map<string, { at:number }>();
  private failedReads = new Map<string, number>();
  private submissions = new Map<symbol, string>();
  private deciding = new Set<string>();
  private selectionWatch = '';
  private attentionTimer?: ReturnType<typeof setTimeout>;
  private dirty = false;
  private collecting?: Entry[];
  private selection = 0;
  private pageDirty = true;
  private sending = new Set<string>();
  private savingMessages = new Set<string>();
  private pins = new Map<string, { desired:boolean; confirmed:boolean }>();
  private presetSave?: { desired: Presets; confirmed: Presets; done: Promise<boolean> };
  private seen = new Set<string>();
  private presented = new Map<string, string>();
  private get suspended() { return !!this.data.suspended; }
  private foreground = true;
  private viewing?: string;
  private reading = new Set<string>();
  private registering = '';
  private queuedOpen?: string;
  private actionsPending = false;
  private checkingActions = false;
  // Keep draft text and pending files local. Only transitions between empty
  // and nonempty are reported, serialized per session across rapid edits.
  private draftMarks = new Map<string, boolean>();
  private marking = new Set<string>();
  // Just the last unsent intention per chat, separate from the message outbox.
  private unreadChanges = new Map<string, { id: string; clear?: string }>();
  private sendingUnread = new Set<string>();
  private unreadKey = '';
  constructor(bridge: Platform) {
    this.bridge = bridge;
    this.api = new Api(bridge, (route, params) => this.begin(route, params));
    this.visuals = new VisualSync({
      files: async revision => (await this.api.call('visualFiles', { revision })).files,
      read: async ({ id, hash }) => (await this.api.call('visualPack', { id, hash })).text,
      ack: async revision => (await this.api.call('visualReceipt', { revision })).revision,
    }, activateVisuals);
    this.history = new HistoryCache(bridge);
  }
  // Only expose target labels already visible on screen. Never echo command
  // parameters (text, tokens, approval payloads) into status UI.
  private begin(route: Route, p: Params) {
    if (!(route === 'postMessage' && p.kind === 'reply') &&
        !['work','postBoard','command','handoff','native','saveDirectory','saveProtectedServices',
          'saveHarness','saveMemory','savePresets','quick','device','mark'].includes(route)) return;
    if (route === 'mark' && p.kind === 'readSession' ||
        route === 'native' && ['status','list','locate','read'].includes(String(p.kind)) ||
        ['draft','markConversationUnread','clearUnreadMark'].includes(String(p.kind))) return;
    const home = this.data.home;
    const target = home?.members.find(m => m.sessionId === p.sessionId || m.id === p.botId || m.id === p.memberId)?.name
      ?? home?.projects.find(item => item.id === p.projectId)?.name
      ?? (route === 'mark' ? tr('收件箱') : tr('设置'));
    const token = Symbol();
    const label = tr('正在提交 · {0}', target);
    this.submissions.set(token, label);
    this.patch({ submitting: label });
    return (error?: unknown) => {
      if (!this.submissions.delete(token)) return;
      this.patch({ submitting: [...this.submissions.values()].at(-1) });
      if (error && networkProblem(error)) {
        // A missing reply is ambiguous. Read state and never replay a command.
        this.schedule(0);
      }
    };
  }
  snapshot = () => this.data;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  // A workspace read also waits for the desk and project board. Never
  // restore an older badge over a newer decision or request list.
  private withCounts(home: Home, counts: Home['counts']): Home {
    const members = home.members.map(m => {
      const pending = counts.sessions[m.sessionId] ?? 0;
      if (pending === (m.pending ?? 0)) return m;
      const needsHuman = !!pending || m.taskStatus === 'needs_check' ||
        !!home.sessions.find(s => s.id === m.sessionId)?.review;
      return { ...m, pending, needsHuman };
    });
    return { ...home, counts, members };
  }
  private renderFrame?: number;
  private render = () => {
    if (this.renderFrame !== undefined) cancelAnimationFrame(this.renderFrame);
    this.renderFrame = undefined;
    this.listeners.forEach(fn => fn());
  };
  private patch(change: Partial<Data>, background = false) {
    if (change.scopeVersion !== undefined || 'account' in change) {
      if (this.presetSave) change.presets ??= this.presetSave.confirmed;
      this.presetSave = undefined;
      if (this.pins.size && !change.home && this.data.home && !('account' in change)) {
        const home = this.data.home;
        change.home = { ...home, members:home.members.map(m => {
          const pin = this.pins.get(m.sessionId);
          return pin ? { ...m, pinned:pin.confirmed } : m;
        }) };
      }
      this.pins.clear();
      this.reading.clear();
      this.failedReads.clear();
      this.submissions.clear();
      change.submitting = undefined;
      this.pendingReads.clear();
      this.deciding.clear();
      this.attentionRevision++;
    }
    if (change.inbox) {
      this.confirmedInbox = change.inbox;
      change.inbox = this.previewReads(change.inbox);
    }
    const prior = this.data.home?.counts;
    if (prior && change.home && !('account' in change) && change.home.counts.cursor < prior.cursor)
      change.home = this.withCounts(change.home, prior);
    if (change.scopeVersion !== undefined || 'account' in change) this.sentPictures.clear();
    if (change.scopeVersion !== undefined) change.projectActivity = undefined;
    if (change.home && this.completedTurns.size) {
      const home = change.home;
      for (const [key, seq] of this.completedTurns)
        if (seq <= home.cursor) this.completedTurns.delete(key);
      const idle = new Set<string>();
      const sessions = home.sessions.map(s => {
        if (!s.active || s.active.phase === 'stopping' ||
            !this.completedTurns.has(s.id + ':' + s.active.turnId)) return s;
        if (!s.queue.length) idle.add(s.id);
        return { ...s, active: undefined };
      });
      // A Worker's assigned task can outlive the individual engine turn.
      const members = home.members.map(m => idle.has(m.sessionId) && m.busy && !m.taskId
        ? { ...m, busy: false } : m);
      change.home = { ...home, sessions, members };
    }
    if (change.home && this.pins.size) {
      change.home = { ...change.home, members: change.home.members.map(m => {
        const pending = this.pins.get(m.sessionId);
        return pending ? { ...m, pinned: pending.desired } : m;
      }) };
    }
    if (change.home && this.unreadChanges.size) {
      const members = change.home.members.map(m => {
        const local = this.unreadChanges.get(m.sessionId);
        return local ? { ...m, unreadMark: local.clear ? undefined : local.id } : m;
      });
      change.home = { ...change.home, members };
    }
    this.data = { ...this.data, ...change };
    if (change.home && this.data.account && !this.suspended && this.data.status === 'ready')
      this.visuals.update(change.home.visuals, change.home.cursor);
    // Independent HTTP lanes often resolve in the same frame. Notify React
    // once for background snapshots, immediately for actions and revocation.
    if (background && typeof requestAnimationFrame === 'function')
      this.renderFrame ??= requestAnimationFrame(this.render);
    else this.render();
    if (change.drafts || change.staged || change.outbox || change.status === 'ready') this.syncDrafts();
  }
  warn = (error?: unknown) => {
    this.patch({ warning: error ? explain(error) : undefined });
  };
  private cancel(keepStream = false) {
    this.visuals.pause();
    this.sentPictures.clear();
    this.generation++;
    this.attentionRevision++;
    this.pendingReads.clear();
    this.deciding.clear();
    this.submissions.clear();
    if (this.presetSave || this.pins.size || this.data.submitting) {
      const home = this.data.home;
      const members = home?.members.map(m => {
        const pin = this.pins.get(m.sessionId);
        return pin ? { ...m, pinned: pin.confirmed } : m;
      });
      this.pins.clear();
      const presets = this.presetSave?.confirmed ?? this.data.presets;
      this.presetSave = undefined;
      this.patch({ submitting: undefined, presets, ...(members && home && { home:{ ...home, members } }) });
    }
    this.failedReads.clear();
    this.selectionWatch = '';
    if (this.data.inbox !== this.confirmedInbox) this.patch({ inbox: this.confirmedInbox });
    this.inspections.clear();
    this.replaying = undefined;
    if (this.data.replayPending) this.patch({replayPending:false});
    if (!keepStream) {
      this.completedTurns.clear();
      this.watchKey = '';
      this.bridge.unwatch();
    }
    this.registering = '';
    this.reading.clear();
    this.sendingUnread.clear();
    this.marking.clear();
    this.draftMarks.clear();
    clearTimeout(this.timer);
    clearTimeout(this.attentionTimer);
    this.attentionTimer = undefined;
    clearTimeout(this.reconnectTimer);
    this.timer = undefined;
    this.dirty = false;
    if (!keepStream || this.collecting) this.changePage();
    this.history.invalidate();
    this.history.flush();
  }
  start() {
    this.unbind = this.bridge.subscribe(this.receive);
    void this.connect();
    return () => {
      this.unbind?.();
      this.cancel();
      void this.persist();
    };
  }
  private switching = false;
  async switchTransport(target: import('./platform.ts').Transport) {
    if (this.switching || !this.bridge.switchTransport) throw Error('pairing_busy');
    this.switching = true;
    clearTimeout(this.reconnectTimer);
    let next: Connection;
    try {
      next = value(await this.bridge.switchTransport(target));
    } finally {
      this.switching = false;
      if (this.data.status === 'offline')
        this.reconnectTimer = setTimeout(() => void this.connect(), this.retryDelay);
    }
    await this.connect(undefined, next);
  }
  async connect(pair?: Pairing, switched?: Connection) {
    if (this.switching || this.suspended) return;
    this.cancel();
    const g = this.generation;
    this.patch({ status: 'connecting', problem: undefined, savingNotifications: false });
    try {
      const account = switched ?? value(await (pair ? this.bridge.pair(pair) : this.bridge.restore()));
      if (g !== this.generation) return;
      this.visuals.bind(account ?? undefined);
      if (!account) {
        this.patch({ status: 'pair' });
        return;
      }
      if (this.data.account?.deviceId !== account.deviceId ||
          this.data.account.instanceId !== account.instanceId) {
        this.history.reset();
        this.inspectedAt.clear();
        const raw = value(await this.bridge.readDrafts());
        if (g !== this.generation) return;
        const local = raw ? JSON.parse(raw) : {};
        const saved = local.device === account.deviceId ? local : {};
        this.restoreUnread(account);
        this.patch({
          account,
          home: undefined,
          timeline: undefined,
          desk: undefined,
          board: undefined,
          engine: undefined,
          engines: undefined,
          selected: saved.selected,
          notify: !!saved.notify,
          showQuick: saved.showQuick !== false,
          staged: {},
          transfers: {},
          presets: saved.presets ?? blankPresets(),
          pendingLibrary: undefined,
          drafts: restoreDrafts(saved.drafts ?? {}),
          nativeDrafts: saved.nativeDrafts ?? {},
          outbox: saved.outbox ?? [],
        });
      }
      const home = await this.api.call('workspace');
      if (g !== this.generation) return;
      this.history.bind(account, home.members);
      let { presets, pendingLibrary } = this.data;
      // Device settings and presets depend on workspace capabilities, not
      // on each other. Reuse a checked library version across reconnects.
      const [info] = await Promise.all([
        this.bridge.kind ? this.api.call('devices') : undefined,
        (async () => {
          if (!home.serverPresets || (!pendingLibrary && presets.serverVersion !== undefined &&
              presets.serverVersion === home.presetsVersion)) return;
          if (
            presets.serverVersion === undefined &&
            (presets.roles.length || presets.templates.length || presets.pets?.length)
          )
            pendingLibrary = presets;
          let result;
          if (pendingLibrary) {
            try {
              result = await this.api.call('savePresets', { kind: 'import', value: pendingLibrary });
              pendingLibrary = undefined;
            } catch (e) {
              if (g !== this.generation) return;
              if (networkProblem(e)) throw e;
              this.warn('preset_import');
            }
          }
          result ??= await this.api.call('presets');
          if (g !== this.generation) return;
          presets = { ...result.value, serverVersion: result.version };
        })(),
      ]);
      if (g !== this.generation) return;
      if (!home.serverPresets && presets.serverVersion !== undefined) presets = pendingLibrary ?? blankPresets();
      if (info) {
        if (info.notifications !== undefined) {
          const settings = info.notifications ?? {
            enabled: this.data.notify,
            defaultEnabled: true,
            bots: {},
          };
          if (!info.notifications) await this.api.call('device', { kind: 'notifications', ...settings });
          if (g !== this.generation) return;
          this.patch({
            notificationSettings: settings,
            notify: settings.enabled,
            savingNotifications: false,
          });
        } else this.patch({ notificationSettings: undefined, savingNotifications: false });
      }
      // Replace visible badges and requests atomically with the newly authorized
      // workspace. Clearing them for a frame also dismisses open approval sheets.
      const mobile = this.bridge.kind === 'android' || this.bridge.kind === 'ios';
      const previousHome = this.data.home;
      const identities = new Map(home.members.map(m => [m.id, m.sessionId]));
      const sameScope = previousHome && this.data.account?.manage === account.manage &&
        previousHome.members.every(old => identities.get(old.id) === old.sessionId);
      const attention = mobile && sameScope && (this.data.inbox.length || this.data.issues.length)
        ? await Promise.all([this.loadInbox(home.openInbox), this.api.call('requests', { scope: 'related' })])
        : undefined;
      if (g !== this.generation) return;
      this.cursor = home.cursor;
      // Reconcile before the offline queue can replay. Colons are reserved
      // for local reply / board drafts, never server session identifiers.
      const ids = new Set(home.members.map((m) => m.sessionId));
      const pending = [
        ...this.unreadChanges.keys(),
        ...Object.keys(this.data.drafts).filter((id) => !id.includes(':')),
        ...Object.keys(this.data.staged),
        ...this.data.outbox.map((item) => item.sessionId),
      ];
      this.prune(new Set(pending.filter((id) => !ids.has(id))));
      for (const m of home.members) if (m.quick) this.draftMarks.set(m.sessionId, !!m.deviceDraft);
      const selected = this.choose(home);
      const previous = this.data.home?.members.find(m => m.sessionId === selected);
      const next = home.members.find(m => m.sessionId === selected);
      const keep = selected && selected === this.data.selected && this.data.account?.manage === account.manage &&
        previous && next && previous.id === next.id && previous.scope.kind === next.scope.kind &&
        previous.scope.id === next.scope.id &&
        this.data.timeline && this.data.timeline.cursor <= home.cursor ? this.data.timeline : undefined;
      this.changePage();
      this.patch({
        account,
        home,
        presets,
        pendingLibrary,
        selected,
        timeline: keep,
        historyPending: keep ? this.data.historyPending ?? 'reconnect' : undefined,
        desk: undefined,
        board: undefined,
        issues: attention?.[1].items ?? [],
        inbox: attention?.[0] ?? [],
        moreBusy: false,
        scopeVersion: this.data.scopeVersion + 1,
      });
      if (home.serverPresets) this.saveSoon();
      if (selected && !keep) void this.restorePage(selected);
      await this.watch();
    } catch (e) {
      if (g !== this.generation) return;
      if (pair && !this.data.account && code(e) !== 'already_paired')
        this.patch({ status: 'pair', problem: explain(e) });
      else this.lost(e);
    }
  }
  private prune(ids: Set<string>) {
    if (!ids.size) return;
    const { drafts, staged, transfers, outbox, selected } = this.data;
    const keep = <T>(items: Record<string, T>) =>
      Object.fromEntries(Object.entries(items).filter(([id]) => !ids.has(id)));
    const before = this.unreadChanges.size;
    for (const id of ids) {
      this.draftMarks.delete(id);
      this.unreadChanges.delete(id);
    }
    if (before !== this.unreadChanges.size) this.saveUnread();
    this.history.drop(ids);
    if (selected && ids.has(selected)) this.changePage();
    this.patch({
      drafts: keep(drafts),
      staged: keep(staged),
      transfers: keep(transfers),
      outbox: outbox.filter((item) => !ids.has(item.sessionId)),
      ...(selected && ids.has(selected) && {timeline: undefined, historyPending: undefined, moreBusy: false}),
      scopeVersion: this.data.scopeVersion + 1,
    });
    this.saveSoon();
  }
  private choose(home: Home) {
    return (
      home.members.find((m) => m.sessionId === this.data.selected)?.sessionId ??
      home.members.find((m) => m.role === 'bot' && !m.quick && !m.archived)?.sessionId ??
      home.members.find((m) => !m.archived && (!m.quick || (this.data.showQuick && !m.hidden && m.recent)))
        ?.sessionId
    );
  }
  private async watch(selection = false) {
    this.replaying = undefined;
    if (this.data.replayPending) this.patch({replayPending:false});
    const key = (this.watchKey = operationId());
    this.selectionWatch = selection ? key : '';
    const r = await this.bridge.watch(key, this.cursor, this.data.selected);
    if (key === this.watchKey && !r.ok) this.lost(r.error);
  }
  // The socket may have survived while WebKit missed deliveries. Apply live
  // events in order, remembering only the highest sequence beyond a gap.
  private async resumeStream() {
    const key = this.watchKey;
    const replay = this.replaying = { through: this.cursor };
    this.patch({replayPending:true});
    try {
      do {
        const after = this.cursor;
        const response = await this.bridge.replay!(key, after);
        if (this.replaying !== replay) return;
        const { entries, latest } = value(response);
        if (!Number.isSafeInteger(latest) || latest < after || !Array.isArray(entries) ||
            entries.some((item,i) => (item as Entry)?.seq !== after + i + 1)) throw Error('invalid_cursor');
        replay.through = Math.max(replay.through, latest);
        this.receive({ kind: 'batch', key, entries });
        if (this.replaying !== replay) return;
        if (this.cursor < replay.through && this.cursor <= after) throw Error('invalid_cursor');
      } while (this.cursor < replay.through);
      this.replaying = undefined;
      this.receive({ kind: 'ready', key });
    } catch (e) {
      if (this.replaying !== replay) return;
      this.replaying = undefined;
      if (locked.includes(code(e)) || code(e) === 'invalid_cursor') this.lost(e);
      else {
        this.patch({status: 'connecting'});
        await this.watch();
      }
    }
  }
  private lost(error: unknown) {
    this.cancel();
    if (locked.includes(code(error))) {
      this.history.reset();
      clearTimeout(this.saveTimer);
      this.seen.clear();
      this.presented.clear();
      this.queuedOpen = undefined;
      this.visuals.forget();
      this.confirmedInbox = [];
      this.data = fresh();
      this.patch({ status: 'locked', problem: explain(error) });
      return;
    }
    this.patch({ status: 'offline', problem: explain(error) });
    if (!this.switching && !this.suspended)
      this.reconnectTimer = setTimeout(() => void this.connect(), this.retryDelay);
    this.retryDelay = Math.min(20000, this.retryDelay * 1.7);
  }
  async forget() {
    if (this.switching) throw Error('pairing_busy');
    this.cancel();
    this.history.reset();
    clearTimeout(this.saveTimer);
    value(await this.bridge.forget());
    this.visuals.forget();
    this.unreadChanges.clear();
    this.saveUnread();
    this.seen.clear();
    this.presented.clear();
    this.queuedOpen = undefined;
    this.confirmedInbox = [];
    this.data = fresh();
    this.patch({ status: 'pair' });
  }
  async select(sessionId: string, created = false) {
    const { home, selected, desk, board } = this.data;
    const next = home?.members.find((m) => m.sessionId === sessionId);
    if (!created && !next) return;
    if (selected === sessionId) return;
    const prior = home?.members.find((m) => m.sessionId === selected);
    let projectActivity: Data['projectActivity'];
    if (next?.scope.kind === 'project' && prior?.scope.kind === 'project' && prior.scope.id === next.scope.id &&
        next.departure !== 'left' && prior.departure !== 'left') {
      // The legacy subscription belongs to the member, even on a project board.
      const owner = desk && home?.members.find((m) => m.id === desk.botId);
      if (desk && owner?.scope.kind === 'project' && owner.scope.id === next.scope.id) {
        const { current, history } = desk;
        projectActivity = {
          projectId: next.scope.id, current, history, tasks: [...current, ...history],
          board: board && { ...board, subscription: undefined },
        };
      } else if (!desk) projectActivity = this.data.projectActivity;
    }
    if (selected && this.data.timeline) {
      this.history.remember(selected, this.data.timeline, !!this.data.historyPending || this.pageDirty || !!this.collecting);
    }
    const hit = this.history.take(sessionId);
    this.changePage();
    this.pageDirty = !hit || hit.stale;
    this.patch({
      selected: sessionId,
      projectActivity,
      timeline: hit?.page,
      historyPending: hit?.stale ? 'cache' : undefined,
      desk: undefined,
      board: undefined,
      moreBusy: false,
      outbox: this.data.outbox.filter((i) => i.accepted === undefined),
    });
    if (!hit && next) void this.restorePage(sessionId);
    this.saveSoon();
    if (this.data.status === 'ready') {
      void this.readPage();
      // Navigation itself changes no remote state. Collapse rapid switches
      // into one detail read without delaying the local selection or timeline.
      this.schedule(16);
      await this.watch(true);
    }
  }
  private changePage() {
    this.selection++;
    this.pageDirty = true;
    this.collecting = undefined;
  }
  private async restorePage(id: string) {
    const selection = this.selection;
    const page = await this.history.read(id);
    if (!page || selection !== this.selection || id !== this.data.selected || this.data.timeline ||
        page.cursor > this.cursor) return;
    // Never splice a live suffix onto an unverified disk snapshot.
    this.patch({ timeline: page, historyPending: 'cache' });
  }
  // The visible conversation has its own HTTP lane. A previous Bot's board,
  // inbox or slow HTTP response must never delay it, including A -> B -> A.
  private async readPage() {
    const { home, selected, status } = this.data;
    if (!selected || status !== 'ready' || this.collecting || !this.pageDirty) return;
    const m = home?.members.find(m => m.sessionId === selected);
    if (!m) return;
    const collected: Entry[] = [];
    this.collecting = collected;
    this.pageDirty = false;
    try {
      // Restore the open conversation's range, never its unverified contents.
      // Publish only once, after all pages have been checked against the server.
      const range = this.data.historyPending === 'reconnect' ? this.data.timeline : undefined;
      let page = await this.api.call('timeline', { sessionId: selected });
      if (this.collecting !== collected) return;
      while (range?.after && page.more && page.after > range.after) {
        // Two new messages need only two displaced rows, not another full
        // page of unrelated history on every reconnect.
        const before = page.after;
        const displaced = range.messages.findIndex(m => m.seq >= before);
        const earlier = await this.api.call('timeline', {
          sessionId: selected, before, ...(displaced > 0 && displaced < 50 && { limit: displaced }),
        });
        if (this.collecting !== collected) return;
        if (earlier.more && earlier.after >= before) throw Error('invalid_cursor');
        page = mergePages(earlier, page);
      }
      const prev = this.data.historyPending ? undefined : this.data.timeline;
      const timeline = projectEvents(
        prev && page.more && prev.after < page.after ? mergePages(prev, page) : page, collected, m);
      const outbox = this.data.outbox.filter(item =>
        item.accepted === undefined || (selected === item.sessionId && item.accepted > page.cursor));
      this.patch({ timeline, historyPending: undefined, outbox }, !!prev);
      this.history.save(selected, timeline);
      // An event needing server projection may have arrived while this
      // request was outstanding and already consumed its refresh timer.
      if (this.pageDirty) this.schedule();
    } catch (e) {
      if (this.collecting !== collected) return;
      this.pageDirty = true;
      if (networkProblem(e) || locked.includes(code(e))) this.lost(e);
      else this.warn(e);
    } finally {
      if (this.collecting === collected) this.collecting = undefined;
    }
  }
  private receive = (frame: Frame) => {
    if (frame.kind === 'memoryWarning') {
      this.sentPictures.clear();
      this.history.releaseMemory();
      return;
    }
    if (frame.kind === 'voice') return;
    if (frame.kind === 'lifecycle') {
      if (this.suspended === !frame.active) return;
      this.patch({ suspended: !frame.active });
      if (this.suspended) {
        void this.persist();
        const keep = !!this.bridge.replay && !!this.watchKey && this.data.status === 'ready';
        this.cancel(keep);
        if (this.data.account) this.patch({
          status: keep ? 'ready' : 'offline', savingNotifications: false, moreBusy: false,
        });
      } else if (this.watchKey && this.bridge.replay && this.data.status === 'ready') {
        void this.resumeStream();
      } else if (this.data.home && this.data.account && !this.data.problem) {
        this.patch({ status: 'connecting' });
        void this.watch();
      } else if (this.data.status !== 'pair' && this.data.status !== 'locked') void this.connect();
      return;
    }
    if (frame.kind === 'openInbox') {
      this.queuedOpen = frame.item;
      this.schedule(0);
      return;
    }
    if (frame.key !== this.watchKey || !this.watchKey) return;
    if (frame.kind === 'closed') {
      this.lost(frame.error);
      return;
    }
    if (this.suspended) return;
    if (frame.kind === 'ready') {
      if (this.replaying) return; // A resumed native socket must not outrun cursor replay.
      this.retryDelay = 900;
      // Replay may have announced newer packs. Refresh the workspace first in that case.
      if (this.data.home && this.data.home.cursor >= this.cursor)
        this.visuals.update(this.data.home.visuals, this.data.home.cursor);
      this.patch({ status: 'ready', problem: undefined, replayPending:false });
      for (const sid of this.unreadChanges.keys()) void this.syncUnread(sid);
      void this.readPage();
      if (this.data.notificationSettings && !this.registering) void this.register();
      if (frame.key !== this.selectionWatch) this.schedule(0);
      this.selectionWatch = '';
      void this.flush();
      return;
    }
    const current: Entry[] = [];
    const background = new Map<string, Entry[]>();
    const changed = new Set<string>();
    const redactions: Entry[] = [];
    let dirty = false;
    let completed = false;
    for (const entry of frame.entries as Entry[]) {
      if (entry.seq <= this.cursor) continue;
      if (entry.seq !== this.cursor + 1) {
        if (this.replaying && Number.isSafeInteger(entry.seq)) {
          this.replaying.through = Math.max(this.replaying.through, entry.seq);
          continue;
        }
        this.lost('invalid_cursor');
        return;
      }
      this.cursor = entry.seq;
      const e = entry.event;
      if (e.type === 'turn.completed' && e.status === 'completed' && entry.seq > (this.data.home?.cursor ?? 0)) {
        this.completedTurns.set(entry.sessionId + ':' + e.turnId, entry.seq);
        completed = true;
      }
      if (e.type === 'input.answered' && typeof e.requestId === 'string' && typeof e.revision === 'string')
        this.dismissRequest(e.requestId, e.revision, entry.seq);
      if (e.type === 'session.request' || e.type === 'session.directories' || e.type === 'session.harness' ||
          e.type === 'board.reminder' || e.type === 'board.routine' ||
          e.type === 'input.answered' || e.type === 'request.closed' ||
          e.type === 'session.retry' || e.type === 'session.recovery' || e.type === 'session.recovered') this.scheduleAttention();
      // A read changes a badge, not the conversation, task desk or roster.
      // Partial reads need a fresh count. Old servers can omit the details.
      if (e.type === 'inbox.read') {
        if (entry.sessionId && typeof e.through === 'number') this.applyRead(entry.sessionId, e.through);
        else if (typeof e.itemId === 'string' && typeof e.revision === 'number') {
          this.settleReads([{itemId:e.itemId, revision:e.revision}], !!e.cleared, entry.at);
        } else this.scheduleAttention();
        continue;
      }
      if (e.type === 'device.operation') this.checkActions();
      if (e.type === 'session.directories') this.patch({ directoryRevision: entry.seq });
      if (e.type === 'session.connection') this.patch({ connectionRevision: entry.seq });
      if (e.type === 'session.monitor' || e.type === 'inbox.monitor')
        this.patch({ monitorRevision: entry.seq });
      // Discard scoped views and invalidate any in-flight refresh, even on
      // a revoke followed immediately by another grant.
      if (e.type === 'session.deleted' && entry.sessionId && this.data.home) {
        const home = this.data.home;
        this.patch({
          home: { ...home, members: home.members.filter((m) => m.sessionId !== entry.sessionId) },
        });
        this.prune(new Set([entry.sessionId]));
      }
      if (e.type === 'task.access' || e.type === 'session.repository') {
        this.changePage();
        void this.history.clear().catch(() => {});
        this.patch({ scopeVersion: this.data.scopeVersion + 1, desk: undefined, board: undefined, issues: [], inbox: [],
          timeline: undefined, historyPending: undefined, moreBusy: false });
      }
      if (e.type === 'device.revoked' && e.deviceId === this.data.account?.deviceId) {
        this.lost('device_revoked');
        return;
      }
      if (e.type === 'input.withdrawn' || e.type === 'input.edited' || e.type === 'attachment.removed') {
        this.sentPictures.clear();
        this.history.redact(entry.sessionId);
        if (entry.sessionId === this.data.selected) redactions.push(entry);
      }
      if (entry.sessionId === this.data.selected) current.push(entry);
      else {
        const list = background.get(entry.sessionId) ?? [];
        list.push(entry);
        background.set(entry.sessionId, list);
      }
      // A task milestone, Skill receipt or service card may live in another
      // conversation. In particular, device edits use 'library' and 'services'
      // as their event origin instead of the conversation that owns the card.
      if (e.type.startsWith('task.') || e.type === 'session.skill' || e.type === 'session.connection' ||
          (e.type === 'session.memory' && e.memoryId && typeof e.scope === 'string' && e.scope.startsWith('project:'))) {
        this.history.invalidate();
        this.pageDirty = true;
      }
      if (e.type === 'quota.updated') {
        if (entry.source === 'claude' || entry.source === 'antigravity') {
          const engine = this.data.engines?.[entry.source];
          if (engine)
            this.patch({
              engines: {
                ...this.data.engines,
                [entry.source]: { ...engine, quota: e.limits, measuredAt: entry.at },
              },
            });
        } else if (this.data.engine) {
          this.patch({ engine: { ...this.data.engine, quota: e.limits } });
        }
      }
      if (!['message.delta', 'tool.delta', 'usage.updated', 'tool.started', 'message.started'].includes(e.type)) {
        dirty = true;
        changed.add(entry.sessionId);
      }
    }
    if (completed && this.data.home) this.patch({home: this.data.home});
    const { home, selected, timeline } = this.data;
    const member = home?.members.find((m) => m.sessionId === selected);
    for (const [id, entries] of background) {
      const other = home?.members.find(m => m.sessionId === id);
      if (other) this.history.update(other, entries, changed.has(id));
    }
    if (current.length && member) {
      if (changed.has(member.sessionId)) this.pageDirty = true;
      this.collecting?.push(...current);
      const delta = this.data.historyPending ? redactions : current;
      if (timeline && delta.length) this.patch({ timeline: projectEvents(timeline, delta, member) });
    }
    if (dirty) {
      this.attentionRevision++;
      this.schedule();
    }
  };
  schedule = (ms = 75) => {
    if (this.suspended || this.data.status !== 'ready') return;
    this.dirty = true;
    if (this.refreshing || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh(false);
    }, ms);
  };
  // Pending reads are an overlay. A failed request reveals the latest
  // authoritative inbox, never a saved copy from before a concurrent edit.
  private previewReads(items: Attention[]) {
    if (!this.pendingReads.size) return items;
    return items.flatMap(i => {
      const at = this.pendingReads.get(i.id + ':' + i.revision);
      if (!at || i.readAt) return [i];
      return i.kind === 'message' ? [] : [{...i, readAt:at.at, notify:false}];
    });
  }
  private previewRead(items: Attention[]) {
    const ids = items.map(i => i.id + ':' + i.revision);
    const at = { at:Date.now() };
    for (const id of ids) this.pendingReads.set(id, at);
    this.patch({inbox:this.confirmedInbox});
    return () => {
      for (const id of ids) if (this.pendingReads.get(id) === at) this.pendingReads.delete(id);
      this.patch({inbox:this.confirmedInbox});
    };
  }
  private settleReads(refs: {itemId:string;revision:number}[], clear: boolean, at = Date.now()) {
    if (this.attentionRead) this.scheduleAttention();
    const ids = new Map(refs.map(r => [r.itemId,r.revision]));
    const inbox = this.confirmedInbox.flatMap(i => {
      if (ids.get(i.id) !== i.revision) return [i];
      if (i.kind === 'message' || clear) return [];
      return [{ ...i, readAt:i.readAt ?? at, notify:false }];
    });
    this.patch({inbox});
  }
  // Apply the server receipt only to its own revision, even if an unread
  // message or a different paired server arrived during this round trip.
  async markInbox(items: Attention[], kind: 'read' | 'readMany' | 'clearProcessed' = 'read') {
    const generation = this.generation, scope = this.data.scopeVersion;
    const valid = () => generation === this.generation && scope === this.data.scopeVersion && this.data.status === 'ready';
    let count = 0;
    if (!items.length || !valid()) return count;
    const finish = kind === 'clearProcessed' ? undefined : this.previewRead(items);
    try {
      for (let n = 0; n < items.length && valid(); n += 100) {
        const refs = items.slice(n, n + 100).map(i => ({ itemId:i.id, revision:i.revision }));
        const result = await this.api.call('mark', kind === 'read' ? { kind, ...refs[0] } : { kind, items:refs });
        if (!valid()) break;
        const ids = new Set(kind === 'read' ? [refs[0]!.itemId] : (result as { changed:string[] }).changed);
        count += ids.size;
        this.settleReads(refs.filter(r => ids.has(r.itemId)), kind === 'clearProcessed');
        if (ids.size !== refs.length) this.scheduleAttention();
      }
      return count;
    } catch (e) {
      if (valid()) this.scheduleAttention();
      throw e;
    } finally {
      if (valid()) finish?.();
    }
  }
  private recoveryRead = 0;
  async refreshRecovery(id: string) {
    const generation = this.generation, scope = this.data.scopeVersion, read = ++this.recoveryRead;
    // A pending full read also carries boards and membership. Replace it
    // after applying the faster recovery receipt instead of losing that work.
    if (this.refreshing) this.dirty = true;
    const home = await this.api.call('workspace');
    const prior = this.data.home;
    if (!prior || read !== this.recoveryRead || generation !== this.generation || scope !== this.data.scopeVersion ||
        home.cursor < prior.cursor || this.data.status !== 'ready') return;
    const row = home.sessions.find(s => s.id === id);
    if (row) {
      this.recoveryRead++;
      if (this.refreshing) this.dirty = true;
      this.patch({home:{...prior, sessions:prior.sessions.map(s=>s.id === id ? row : s)}});
    }
  }
  // A confirmed decision retires just this revision, even if the inbox is
  // still paging or a workspace read started before the server received it.
  private dismissRequest(requestId: string, revision: string, seq?: number) {
    const settled = this.data.issues.find(i => i.requestId === requestId && i.revision === revision && i.phase === 'open');
    const issues = this.data.issues.filter(i => i !== settled);
    const inbox = this.confirmedInbox.filter(i => !(i.requestId === requestId && i.requestRevision === revision &&
      (i.kind === 'approval' || i.kind === 'question') && i.phase === 'open'));
    if (!settled && inbox.length === this.confirmedInbox.length) return;
    this.attentionRevision++;
    const home = this.data.home;
    const counts = home?.counts;
    if (home && counts && settled?.available && !settled.automatic && seq && home.cursor < seq && counts.sessions[settled.sessionId]) {
      const withoutOne = (map: Record<string,number>, key?: string) => {
        if (!key || !map[key]) return map;
        const copy = {...map};
        if (map[key] === 1) delete copy[key];
        else copy[key] = map[key] - 1;
        return copy;
      };
      const next = this.withCounts(home, {
        sessions: withoutOne(counts.sessions, settled.sessionId),
        projects: withoutOne(counts.projects, settled.projectId),
        total: Math.max(0, counts.total - 1), cursor: Math.max(counts.cursor, seq),
      });
      this.patch({ issues, inbox, home: next });
    } else this.patch({ issues, inbox });
  }
  answerRequest(issue: Issue, sessionId: string, answer: unknown) {
    return this.submitRequest(issue, sessionId, {kind:'answer', answer});
  }
  replyRequest(issue: Issue, sessionId: string, text: string) {
    return this.submitRequest(issue, sessionId, {kind:'reply', text});
  }
  private async submitRequest(issue: Issue, sessionId: string, body: {kind:'answer';answer:unknown} | {kind:'reply';text:string}) {
    const generation = this.generation, scope = this.data.scopeVersion;
    const valid = () => generation === this.generation && scope === this.data.scopeVersion;
    const { requestId, revision } = issue;
    const key = JSON.stringify([requestId,revision]);
    if (this.deciding.has(key)) throw Error('command_in_progress');
    this.deciding.add(key);
    try {
      const receipt = await this.api.post(body.kind === 'reply' ? 'postMessage' : 'command',
        { ...body, sessionId, requestId, revision });
      if (valid()) this.dismissRequest(requestId, revision, receipt.seq);
    } catch (error) {
      if (valid() && ['request_expired', 'stale_request'].includes(code(error)))
        this.dismissRequest(requestId, revision);
      throw error;
    } finally {
      if (valid()) {
        this.deciding.delete(key);
        this.scheduleAttention();
      }
    }
  }
  private async loadInbox(open = this.data.home?.openInbox, stale = () => false) {
    let after = 0;
    const all: Attention[] = [];
    for (;;) {
      const page = await this.api.call('inbox', {
        after,
        ...(this.data.notificationSettings ? { messages: 1 } : {}),
        ...(open && { open: 1 }),
      });
      if (stale()) break;
      all.push(...page.items.filter((i) => !i.closed));
      if (page.items.length < 100 || page.after <= after || page.after >= page.cursor) break;
      after = page.after;
    }
    return all.reverse();
  }
  // A request can be resolved by another device, a Bot or a newly saved
  // policy. Don't wait for a project board page or let an earlier read win.
  scheduleAttention() {
    if (this.suspended || this.data.status !== 'ready') return;
    this.attentionRevision++;
    this.attentionTimer ??= setTimeout(() => void this.refreshAttention(), 95);
  }
  async refreshAttention() {
    clearTimeout(this.attentionTimer);
    this.attentionTimer = undefined;
    if (this.data.status !== 'ready') return;
    if (this.attentionRead?.revision === this.attentionRevision) return this.attentionRead.promise;
    const revision = ++this.attentionRevision;
    const pending = this.attentionRead = {revision, promise:this.readAttention(revision)};
    try {
      await pending.promise;
    } finally {
      if (this.attentionRead === pending) this.attentionRead = undefined;
    }
  }
  private async readAttention(revision: number) {
    const generation = this.generation, scope = this.data.scopeVersion;
    const stale = () => revision !== this.attentionRevision || generation !== this.generation ||
      scope !== this.data.scopeVersion || this.data.status !== 'ready';
    try {
      const [, inbox] = await Promise.all([
        this.api.call('requests', { scope: 'related' }).then(issues => {
          if (stale()) return;
          const home = this.data.home;
          if (!home || issues.cursor < home.counts.cursor) return;
          // 'related' is the unpaginated set used by the Server's counts.
          const counts: Home['counts'] = {sessions:Object.create(null), projects:Object.create(null),
            total:0, cursor:issues.cursor};
          for (const i of issues.items) if (i.available && !i.automatic) {
            counts.total++;
            counts.sessions[i.sessionId] = (counts.sessions[i.sessionId] ?? 0) + 1;
            if (i.projectId) counts.projects[i.projectId] = (counts.projects[i.projectId] ?? 0) + 1;
          }
          if (issues.cursor === home.counts.cursor && !counts.total && !home.counts.total &&
              !issues.items.length && !this.data.issues.length) return;
          this.patch({ issues: issues.items, home: this.withCounts(home,counts) }, true);
        }),
        this.loadInbox(this.data.home?.openInbox, stale),
      ]);
      if (stale()) return;
      if (inbox.length || this.confirmedInbox.length) this.patch({ inbox }, true);
      this.notifications(this.data.inbox);
    } catch (error) {
      if (stale()) return;
      if (networkProblem(error) || locked.includes(code(error))) this.lost(error);
      else this.warn(error);
    }
  }
  // Pulling the home list joins a live workspace read without forcing a
  // timeline reload or queuing a second identical sync behind it.
  async refreshHome() {
    if (this.data.status === 'offline') return this.connect();
    if (this.data.status !== 'ready') return;
    if (this.refreshing) return this.refreshing;
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.refresh(false);
  }
  invalidateTimeline() {
    this.pageDirty = true;
    this.schedule(0);
  }
  async refresh(force = true) {
    if (this.suspended || this.data.status !== 'ready') return;
    if (force) this.pageDirty = true;
    const reading = this.readPage();
    if (this.refreshing) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    this.refreshing = this.refreshWorkspace();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = undefined;
      if (this.dirty) this.schedule(20);
    }
    await reading;
  }
  private async refreshWorkspace() {
    const g = this.generation,
      selected = this.data.selected,
      selection = this.selection, scope = this.data.scopeVersion, recovery = this.recoveryRead;
    const stale = () =>
      recovery !== this.recoveryRead || g !== this.generation || selection !== this.selection || selected !== this.data.selected ||
      scope !== this.data.scopeVersion;
    try {
      // A long inbox history or a slow approval read cannot hold the list
      // and desk hostage. Their own revision guards reject stale responses.
      void this.refreshAttention();
      const workspace = this.api.call('workspace');
      const previous = this.data.home;
      const viewed = previous?.members.find(m => m.sessionId === selected);
      const owner = previous && viewed && botFor(viewed, previous);
      const early = owner && !this.data.desk
        ? this.api.call('desk', {botId:owner.id, viewing:selected}).then(
          desk => ({desk}), error => ({error})) : undefined;
      const home = await workspace;
      if (stale()) return;
      for (const member of home.members) {
        const pending = this.pins.get(member.sessionId);
        if (pending) pending.confirmed = !!member.pinned;
      }
      const ids = new Set(home.members.map((m) => m.sessionId));
      for (const m of home.members) this.history.register(m);
      const removed = this.data.home!.members.filter(m => !ids.has(m.sessionId));
      if (removed.length) {
        this.patch({ home });
        this.prune(new Set(removed.map((m) => m.sessionId)));
        this.dirty = true;
        return;
      }
      const pick = this.choose(home);
      const m = home.members.find((m) => m.sessionId === pick);
      const b = m && botFor(m, home);
      const missing = pick === selected && m && !this.data.home?.members.some(item => item.sessionId === pick);
      this.patch({ home }, true);
      if (missing) void this.readPage();
      // Both cursors come from the same event log. Only skip pagination on
      // a member switch with an unchanged project and a project-wide rules list.
      const saved = this.data.projectActivity;
      const sharedBoard = m?.scope.kind === 'project' && m.departure !== 'left' &&
        saved?.projectId === m.scope.id && saved.board?.rules && saved.board.cursor === home.cursor
        ? saved.board : undefined;
      const [desk, board, library] = await Promise.all([
        b ? (async () => {
          if (early && pick === selected && owner?.id === b.id) {
            const response = await early;
            if (stale()) return;
            if ('error' in response) throw response.error;
            if (response.desk.cursor >= home.cursor) return response.desk;
          }
          return this.api.call('desk', {botId:b.id, viewing:pick});
        })() : undefined,
        m?.scope.kind === 'project' ? sharedBoard ?? this.loadBoard(m, stale) : undefined,
        home.serverPresets && !this.presetSave && home.presetsVersion !== this.data.presets.serverVersion
          ? this.api.call('presets')
          : undefined,
      ]);
      if (stale()) return;
      if (selected !== pick) this.changePage();
      this.patch({
        ...(library && !this.presetSave && library.version > (this.data.presets.serverVersion ?? -1)
          ? { presets: { ...library.value, serverVersion: library.version } }
          : {}),
        selected: pick,
        desk,
        board,
        projectActivity: undefined,
        ...(selected !== pick && {timeline: undefined, historyPending: undefined, moreBusy: false}),
        ...(this.queuedOpen ? { openItem: this.queuedOpen } : {}),
        refresh: this.data.refresh + 1,
      }, selected === pick);
      if (selected !== pick) {
        if (pick) void this.restorePage(pick);
        void this.readPage();
        this.saveSoon();
        void this.watch();
      }
      this.queuedOpen = undefined;
    } catch (e) {
      if (stale()) return;
      if (networkProblem(e) || locked.includes(code(e))) this.lost(e);
      else this.warn(e);
    }
  }
  async loadBoard(m: Member, stale = () => false) {
    const query = { memberId: m.id, projectId: m.scope.id };
    const b = await this.api.call('board', query);
    let n = b.items.length;
    while (n === 50 && b.after < b.cursor && !stale()) {
      const next = await this.api.call('board', { ...query, after: b.after });
      b.items.push(...next.items);
      n = next.items.length;
      b.after = next.after;
    }
    // With Server 0.4.1 the automatic receipt can be on a different page.
    const legacy = b.items.filter(p => p.receiptOnly);
    if (legacy.length) {
      b.items = b.items.filter(p => !p.receiptOnly);
      const posts = new Map(b.items.map(p => [p.messageId, p]));
      for (const r of legacy) {
        const p = r.reply?.valid && posts.get(r.reply.messageId);
        if (!p || p.withdrawn || p.version !== r.reply?.version) continue;
        const receipt = p.receipts?.find(item => item.source === 'mention' && item.memberId === r.senderId);
        if (receipt && !receipt.response)
          receipt.response = { state: r.text.startsWith('已回复，') ? 'replied' : 'incomplete', at: r.at };
      }
    }
    return b;
  }
  async older() {
    const { selected, timeline, moreBusy } = this.data;
    if (!timeline?.more || moreBusy || this.data.historyPending || this.data.status !== 'ready') return;
    const selection = this.selection;
    this.patch({ moreBusy: true });
    try {
      const page = await this.api.call('timeline', { sessionId: selected, before: timeline.after });
      if (selection === this.selection && this.data.selected === selected && this.data.timeline)
        this.patch({ timeline: mergePages(page, this.data.timeline) });
    } finally {
      if (selection === this.selection && this.data.selected === selected) this.patch({ moreBusy: false });
    }
  }
  async inspect(provider?: Member['provider'], maxAge = 0) {
    const pending = this.inspections.get(provider);
    if (pending) return pending;
    const cached = provider ? this.data.engines?.[provider] : this.data.engine;
    if (cached && maxAge > 0 && Date.now() - (this.inspectedAt.get(provider) ?? 0) < maxAge)
      return cached;
    const g = this.generation;
    const read = this.api.call('engine', provider ? { provider } : undefined).then(engine => {
      if (g !== this.generation) return engine;
      const current = provider ? this.data.engines?.[provider] : this.data.engine;
      // A delayed response must not roll back a newer live usage receipt.
      if (current && current !== cached && engine.signedIn &&
          (current.measuredAt ?? 0) >= (engine.measuredAt ?? 0))
        engine = { ...engine, quota: current.quota, measuredAt: current.measuredAt };
      this.inspectedAt.set(provider, Date.now());
      this.patch(provider ? { engines: { ...this.data.engines, [provider]: engine } } : { engine });
      return engine;
    }).finally(() => {
      if (g === this.generation) this.inspections.delete(provider);
    });
    this.inspections.set(provider, read);
    return read;
  }
  async refreshCodexAfterReset() {
    // A quota read started before the confirmation may still be in flight.
    const g = this.generation;
    await this.inspections.get(undefined)?.catch(() => undefined);
    if (g !== this.generation) return;
    this.inspectedAt.delete(undefined);
    return this.inspect();
  }
  setViewing(session?: string) {
    this.viewing = session;
  }
  focused(active: boolean) {
    if (active === this.foreground) return;
    this.foreground = active;
    if (active) this.scheduleAttention();
    if (!this.suspended && this.data.status === 'ready' && this.data.notificationSettings) {
      // Windows reads the Start Menu shortcut synchronously in Electron. Report
      // presence immediately, recheck the shortcut only after focus settles.
      const reuse = this.bridge.kind === 'windows' && this.data.systemPermission !== undefined;
      void this.register(reuse ? 'presence' : 'full');
      if (reuse && active) {
        const id = this.registering;
        const generation = this.generation;
        setTimeout(() => {
          if (this.foreground && generation === this.generation && id === this.registering) void this.register('recheck');
        }, 1000);
      }
    }
  }
  hasNotificationTarget() {
    return !!(this.queuedOpen || this.data.openItem);
  }
  // Use exact revisions. A single cursor would also acknowledge reminders
  // outside the viewport and routine failures still awaiting review.
  async readAlerts(sessionId: string, visible: Set<string>) {
    const { timeline, status, historyPending, inbox } = this.data;
    if (this.viewing !== sessionId || !timeline || historyPending || !this.foreground ||
        this.suspended || status !== 'ready') return;
    const items = inbox.filter(i => isTimerAlert(i) && !i.readAt && i.sessionId === sessionId &&
      i.revision <= timeline.cursor && visible.has(i.reminderId) && !this.reading.has(i.id));
    if (!items.length) return;
    for (const i of items) this.reading.add(i.id);
    try {
      await this.markInbox(items, 'readMany');
    } catch (e) {
      this.warn(e);
    } finally {
      for (const i of items) this.reading.delete(i.id);
    }
  }
  // A session receipt covers only completed messages through that revision.
  // Reject earlier in-flight inbox pages without touching prompts or newer replies.
  private applyRead(sessionId: string, through: number) {
    if (this.attentionRead || this.confirmedInbox.some(i => i.kind === 'message' &&
        i.sessionId === sessionId && i.revision > through && (i.unreadCount ?? 0) > 1))
      this.scheduleAttention();
    const inbox = this.confirmedInbox.filter(i => i.kind !== 'message' ||
      i.sessionId !== sessionId || i.revision > through);
    if (inbox.length !== this.confirmedInbox.length) this.patch({ inbox });
  }
  async readVisible(sessionId: string, through: number) {
    if (
      !this.data.notificationSettings ||
      this.viewing !== sessionId ||
      this.data.historyPending ||
      !this.foreground ||
      this.suspended ||
      this.data.status !== 'ready' ||
      this.reading.has(sessionId)
    )
      return;
    const items = this.data.inbox.filter(i =>
      i.sessionId === sessionId && i.kind === 'message' && !i.readAt && i.revision <= through);
    if (!items.length) return;
    const revision = items.reduce((n,i) => Math.max(n,i.revision),0);
    if (this.failedReads.get(sessionId) === revision) return;
    this.reading.add(sessionId);
    const generation = this.generation, scope = this.data.scopeVersion;
    const valid = () => generation === this.generation && scope === this.data.scopeVersion;
    const finish = this.previewRead(items);
    try {
      await this.api.call('mark', { kind: 'readSession', sessionId, through });
      if (valid()) {
        this.failedReads.delete(sessionId);
        this.applyRead(sessionId, through);
      }
    } catch (e) {
      if (!valid()) return;
      this.failedReads.set(sessionId,revision);
      if (networkProblem(e) || locked.includes(code(e))) this.lost(e);
      else this.warn(e);
    } finally {
      if (valid()) {
        this.reading.delete(sessionId);
        finish();
      }
    }
  }
  private async register(mode: 'full' | 'presence' | 'recheck' = 'full') {
    if (this.suspended || !this.data.notificationSettings || this.data.status !== 'ready') return;
    const g = this.generation;
    const id = (this.registering = operationId());
    try {
      const reuse = mode === 'presence';
      const reply = reuse ? undefined : await this.bridge.notificationPermission?.();
      if (g !== this.generation || this.registering !== id) return;
      const permission = reuse ? this.data.systemPermission! : reply?.ok ? reply.data : 'unknown';
      if (this.data.systemPermission !== permission) this.patch({ systemPermission: permission });
      else if (mode === 'recheck') return;
      await registerDevice(this.api, this.foreground, permission);
      if (g === this.generation) this.checkActions();
    } catch (e) {
      if (g === this.generation) {
        this.registering = '';
        this.warn(e);
      }
    }
  }
  private checkActions() {
    if (!this.data.notificationSettings || this.data.status !== 'ready') return;
    if (this.checkingActions) {
      this.actionsPending = true;
      return;
    }
    this.checkingActions = true;
    const g = this.generation;
    void executeNotices(
      this.api,
      this.data.account!.deviceId,
      () => this.generation === g && this.data.notify,
    )
      .catch(this.warn)
      .finally(() => {
        this.checkingActions = false;
        if (this.actionsPending) {
          this.actionsPending = false;
          this.checkActions();
        }
      });
  }
  private notifications(inbox: Attention[]) {
    for (const [id, notice] of this.presented) {
      if (!inbox.some((i) => i.notificationId === notice && !i.readAt)) {
        this.bridge.dismiss?.(id);
        this.presented.delete(id);
      }
    }
    const active = new Set(inbox.map((i) => i.notificationId));
    for (const id of this.seen) if (!active.has(id)) this.seen.delete(id);
    const list = freshNotices(inbox, this.seen, this.foreground ? this.viewing : undefined);
    if (!this.data.notify) return;
    for (const i of list)
      void this.deliver(i).catch((e) => {
        if (code(e) !== 'stale_inbox_item') this.warn(e);
      });
  }
  private async deliver(i: Attention) {
    const g = this.generation;
    const item = { itemId: i.id, revision: i.revision };
    if (this.data.notificationSettings) {
      if (!permits(this.data.notificationSettings, i.botId)) return;
      const grant = (await this.api.call('mark', { kind: 'claim', ...item })) as { claimed: boolean };
      if (!grant.claimed) return;
    }
    if (g !== this.generation || !this.data.notify || (this.foreground && this.viewing === i.sessionId))
      return;
    this.presented.set(i.id, i.notificationId);
    const ok = await this.bridge.notify(
      i.id,
      'BotMeld',
      i.kind === 'native'
        ? nativeNotice(i.reason)
        : i.kind === 'monitor'
          ? i.reason === 'recovered'
            ? tr('监控已恢复')
            : tr('有监控项异常')
          : (labels[i.kind] ?? tr('有新的待办')),
    );
    if (g !== this.generation) return;
    if (!ok) return this.warn('notice_failed');
    await this.api.call('mark', { kind: 'ack', ...item });
  }
  handled() {
    this.patch({ openItem: undefined });
  }
  offerArchiveUndo(ids: string[]) {
    this.patch({ undoArchive: ids.length ? { ids, until: Date.now() + 8000 } : undefined });
  }
  setShowQuick(showQuick: boolean) {
    this.patch({ showQuick });
    void this.persist();
  }
  private restoreUnread(account: Connection) {
    this.unreadChanges.clear();
    this.unreadKey = 'unread:' + account.instanceId + ':' + account.deviceId;
    try {
      for (const [sid, op] of JSON.parse(localStorage.getItem(this.unreadKey) ?? '[]')) {
        if (typeof sid === 'string' && typeof op?.id === 'string' &&
            (op.clear === undefined || typeof op.clear === 'string')) this.unreadChanges.set(sid, op);
      }
    } catch { /* Local storage is optional for this badge. */ }
  }
  private saveUnread() {
    try {
      if (this.unreadChanges.size) localStorage.setItem(this.unreadKey, JSON.stringify([...this.unreadChanges]));
      else localStorage.removeItem(this.unreadKey);
    } catch { /* The in-memory mark still works. */ }
  }
  async pinConversation(sessionId: string, pinned: boolean) {
    const home = this.data.home;
    const member = home?.members.find(m => m.sessionId === sessionId);
    if (!home || !member || this.data.status !== 'ready') return;
    const saving = this.pins.get(sessionId);
    if (saving) {
      saving.desired = pinned;
      this.patch({ home });
      return;
    }
    const job = { desired:pinned, confirmed:!!member.pinned };
    this.pins.set(sessionId, job);
    this.patch({ home });
    const valid = () => this.pins.get(sessionId) === job;
    try {
      do {
        const sent = job.desired;
        const result = await this.api.post('work', { kind:'pinConversation', sessionId, pinned:sent });
        if (!valid()) return;
        if ((this.data.home?.cursor ?? 0) <= (result.seq ?? 0)) job.confirmed = sent;
        if (sent === job.desired) break;
      } while (valid());
    } catch (error) {
      if (valid()) this.warn(error);
    } finally {
      if (valid()) {
        this.pins.delete(sessionId);
        const current = this.data.home!;
        this.patch({home:{...current, members:current.members.map(m =>
          m.sessionId === sessionId ? {...m,pinned:job.confirmed} : m)}});
        this.schedule(0);
      }
    }
  }
  markUnread(m: Member) {
    this.changeUnread(m.sessionId);
  }
  clearUnread(m: Member) {
    if (m.unreadMark) this.changeUnread(m.sessionId, m.unreadMark);
  }
  private changeUnread(sid: string, clear?: string) {
    const home = this.data.home;
    if (!home || !home.members.some(m => m.sessionId === sid && (!clear || m.unreadMark === clear))) return;
    this.unreadChanges.set(sid, { id: operationId(), clear });
    this.patch({ home });
    this.saveUnread();
    void this.syncUnread(sid);
  }
  private async syncUnread(sessionId: string) {
    const op = this.unreadChanges.get(sessionId);
    if (!op || this.sendingUnread.has(sessionId) || this.data.status !== 'ready' ||
        !this.data.home?.conversationUnread) return;
    const generation = this.generation;
    this.sendingUnread.add(sessionId);
    try {
      const action = op.clear ? { kind: 'clearUnreadMark', mark: op.clear } : { kind: 'markConversationUnread' };
      await this.api.call('work', { id: op.id, sessionId, ...action });
      // A workspace request already in flight could still contain the old mark.
      await this.refreshing;
      if (generation === this.generation && this.unreadChanges.get(sessionId) === op) {
        this.unreadChanges.delete(sessionId);
        this.saveUnread();
        this.schedule(0);
      }
    } catch (error) {
      // A transport failure retains the stable id for reconnect. A rejection
      // retires only the rejected intent and reloads the affected marker.
      if (!networkProblem(error) && generation === this.generation && this.unreadChanges.get(sessionId) === op) {
        this.unreadChanges.delete(sessionId);
        this.saveUnread();
        this.warn(error);
        this.schedule(0);
      }
    } finally {
      if (generation === this.generation) {
        this.sendingUnread.delete(sessionId);
        if (this.unreadChanges.has(sessionId) && this.unreadChanges.get(sessionId) !== op)
          void this.syncUnread(sessionId);
      }
    }
  }
  private syncDrafts() {
    const { home, status } = this.data;
    if (this.suspended || status !== 'ready' || !home) return;
    for (const m of home.members) {
      const sid = m.sessionId;
      if (!m.quick || this.marking.has(sid)) continue;
      const present = hasDraft(this.data, sid);
      if (present === (this.draftMarks.get(sid) ?? !!m.deviceDraft)) continue;
      this.marking.add(sid);
      const generation = this.generation;
      void this.api.call('quick', { kind: 'draft', sessionId: sid, commandId: operationId(), present }).then(
        () => {
          if (generation !== this.generation) return;
          this.marking.delete(sid);
          this.draftMarks.set(sid, present);
          this.syncDrafts();
        },
        (error) => {
          if (generation !== this.generation) return;
          this.marking.delete(sid);
          if (networkProblem(error)) this.lost(error);
          else if (code(error) === 'quick_not_found') this.schedule(0);
          else this.warn(error);
        },
      );
    }
  }
  async setNotify(notify: boolean) {
    if (this.data.notificationSettings)
      return this.changeNotifications({ ...this.data.notificationSettings, enabled: notify });
    this.patch({ notify });
    this.saveSoon();
    this.schedule(0);
  }
  async changeNotifications(settings: NotificationSettings) {
    if (this.data.savingNotifications || !this.data.notificationSettings) return;
    const g = this.generation;
    this.patch({ savingNotifications: true });
    try {
      await this.api.call('device', { kind: 'notifications', ...settings });
      if (g !== this.generation) return;
      this.patch({ notify: settings.enabled, notificationSettings: settings });
      this.saveSoon();
      this.schedule(0);
      await this.register();
    } finally {
      if (g === this.generation) this.patch({ savingNotifications: false });
    }
  }
  // Local only. A native draft must never join the normal chat replay queue.
  nativeDraft(id: string, value?: NativeDraft) {
    const nativeDrafts = { ...this.data.nativeDrafts };
    if (value && (value.text || value.source || value.pending)) nativeDrafts[id] = value;
    else delete nativeDrafts[id];
    this.patch({ nativeDrafts });
    this.saveSoon();
  }
  boardAttributes(id: string, attributes: Attributes) {
    const d = this.data.drafts[id];
    this.draft(id, d?.text ?? '', d?.quotes, d?.paste, attributes);
  }
  // Park the previous draft (including local files) instead of merging unrelated messages.
  async recallQueued(m:Message, queueId:string) {
    const sid = m.sessionId;
    const {account,scopeVersion} = this.data;
    const valid = () => this.data.account===account && this.data.scopeVersion===scopeVersion;
    const files: Picked[] = [];
    for (const part of m.attachments??[]) {
      const stored = (await this.api.call('attachments',{id:part.id})).items[0];
      if (!stored || stored.messageId!==m.id || stored.sessionId!==sid) throw Error('attachment_changed');
      const bytes = await readFile(this.api,stored,valid,()=>{});
      files.push({id:operationId(),file:new File([bytes],part.name)});
    }
    if (!valid() || this.data.transfers[sid]!==undefined) throw Error('stale_message');
    await this.api.post('postMessage',{kind:'withdraw',sessionId:sid,messageId:m.id,version:m.version,queueId});
    if (!valid()) return;
    const key = 'recalled:'+queueId;
    const quotes = m.references.filter(r=>r.valid!==false).map(({messageId,version,excerpt})=>({messageId,version,excerpt}));
    const draft:Draft = {text:m.text,quotes:quotes.length?quotes:undefined,recalled:{previous:this.data.drafts[sid],key}};
    const staged = {...this.data.staged};
    if (staged[sid]?.length) staged[key] = staged[sid]!;
    staged[sid] = files;
    this.patch({drafts:{...this.data.drafts,[sid]:draft},staged});
    await this.persist();
  }
  private finishDraft(sid:string) {
    const drafts = {...this.data.drafts}, staged = {...this.data.staged};
    const saved = drafts[sid]?.recalled;
    if (saved?.previous) drafts[sid] = saved.previous;
    else delete drafts[sid];
    if (saved) {
      staged[sid] = staged[saved.key]??[];
      delete staged[saved.key];
    }
    return {drafts,staged};
  }
  discardRecall(sid:string) {
    if (!this.data.drafts[sid]?.recalled) return;
    this.patch(this.finishDraft(sid));
    this.saveSoon();
  }
  draft(id: string, text: string, quotes?: MessageRef[], paste?: string, attributes?: Attributes) {
    const drafts = { ...this.data.drafts };
    if (!quotes?.length) quotes = undefined;
    const recalled = drafts[id]?.recalled;
    const keep = text || quotes || paste || recalled;
    const details = attributes ?? (keep ? drafts[id]?.attributes : undefined);
    if (details && Object.values(details).some(Boolean)) drafts[id] = { text, quotes, paste, attributes: details };
    else if (keep) drafts[id] = { text, quotes, paste, ...(recalled && {recalled}) };
    else delete drafts[id];
    this.patch({ drafts });
    this.saveSoon();
  }
  async setPresets(presets: Presets) {
    if (!this.data.home?.serverPresets) {
      this.patch({ presets });
      return this.persist();
    }
    if (this.data.status !== 'ready') {
      this.warn('connection_lost');
      return false;
    }
    const active = this.presetSave;
    if (active) {
      active.desired = presets;
      this.patch({ presets });
      return await active.done && active.desired === presets;
    }
    const job = { desired:presets, confirmed:this.data.presets, done:Promise.resolve(false) };
    this.presetSave = job;
    this.patch({ presets });
    job.done = this.writePresets(job);
    return await job.done && job.desired === presets;
  }
  private async writePresets(job: NonNullable<Client['presetSave']>) {
    let version = job.desired.serverVersion;
    try {
      for (;;) {
        const sent = job.desired;
        const { serverVersion: _, ...value } = sent;
        // Use only our own previous receipt as the base for a queued edit.
        // Never rebase a whole local library onto another device's revision.
        const result = await this.api.call('savePresets', {kind:'save', version, value});
        if (this.presetSave !== job) return false;
        version = result.version;
        job.confirmed = { ...result.value, serverVersion: version };
        if (sent === job.desired) return true;
      }
    } catch (error) {
      if (this.presetSave === job) this.warn(error);
      return false;
    } finally {
      if (this.presetSave === job) {
        this.presetSave = undefined;
        this.patch({presets:job.confirmed});
        this.schedule();
      }
    }
  }
  selectFiles(sid: string, incoming: File[]) {
    if (Object.hasOwn(this.data.transfers, sid)) return;
    const list = this.data.staged[sid] ?? [];
    const { countLimit, fileLimit } = attachmentLimits(this.data.home?.attachmentLimits);
    if (incoming.length + list.length > countLimit)
      return this.patch({ warning: tr('每条消息最多添加 {0} 份附件。', countLimit) });
    if (incoming.some((f) => !f.size || f.size > fileLimit))
      return this.patch({ warning: tr('附件不能为空，单份最大 {0}。', sizeLabel(fileLimit)) });
    if (incoming.some((f) => !f.name.trim() || f.name.length > 220)) return this.warn('invalid_attachment');
    const picked = incoming.map((file) => ({ id: operationId(), file }));
    this.patch({ staged: { ...this.data.staged, [sid]: [...list, ...picked] } });
  }
  unselect(sid: string, id: string) {
    if (Object.hasOwn(this.data.transfers, sid)) return;
    this.patch({
      staged: { ...this.data.staged, [sid]: this.data.staged[sid]?.filter((p) => p.id !== id) ?? [] },
    });
  }
  async sendFiles(sid: string, text: string, quotes?: MessageRef[], matterId?:string) {
    const files = this.data.staged[sid];
    if (!files?.length || Object.hasOwn(this.data.transfers, sid)) return;
    const total = files.reduce((sum, p) => sum + p.file.size, 0);
    const account = this.data.account;
    const draft = this.data.drafts[sid];
    const valid = () =>
      this.data.status === 'ready' && this.data.account === account && this.data.staged[sid] === files;
    const progress = (bytes: number) => {
      if (valid())
        this.patch({ transfers: { ...this.data.transfers, [sid]: Math.round((100 * bytes) / total) } });
    };
    let done = 0;
    const parts: Part[] = [];
    const pictures = preparePictures(files);
    try {
      progress(0);
      for (const file of files) {
        parts.push(await upload(this.api, sid, file, valid, (n) => progress(done + n)));
        done += file.file.size;
      }
      if (!valid()) throw Error('connection_lost');
      if (this.data.drafts[sid] !== draft) throw Error('stale_message');
      this.sentPictures = pictures;
      this.enqueue(sid, text, quotes, parts, matterId);
      if (this.data.home?.attachmentThumbnails) {
        const scope = this.data.scopeVersion;
        void sharePictures(this.api, pictures, () => this.data.status === 'ready' &&
          this.data.account === account && this.data.scopeVersion === scope);
      }
    } finally {
      if (this.data.account?.deviceId === account?.deviceId) {
        const transfers = { ...this.data.transfers };
        delete transfers[sid];
        this.patch({ transfers });
      }
    }
  }
  private saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.persist(), 200);
  }
  async persist() {
    clearTimeout(this.saveTimer);
    const { account, drafts, presets, selected, outbox, notify } = this.data;
    if (!account) return;
    const r = await this.bridge.saveDrafts(
      account.deviceId,
      JSON.stringify({
        device: account.deviceId,
        drafts,
        nativeDrafts: this.data.nativeDrafts,
        presets: presets.serverVersion === undefined ? presets : this.data.pendingLibrary,
        selected,
        outbox: outbox.filter((i) => i.accepted === undefined),
        notify,
        showQuick: this.data.showQuick,
      }),
    );
    if (!r.ok && account === this.data.account) this.warn(r.error);
    return r.ok && account === this.data.account;
  }
  async prepareUpdate() {
    const { staged, transfers, account, drafts, outbox, status } = this.data;
    if (status === 'connecting' || status === 'boot') return tr('请等连接完成后再试。');
    if (Object.keys(transfers).length || Object.values(staged).some((files) => files.length))
      return tr('请先发送或移除待发附件，并等待文件传输完成。');
    if (
      account &&
      !account.persistent &&
      (Object.keys(drafts).length || Object.keys(this.data.nativeDrafts).length || outbox.length)
    )
      return tr('本机安全存储不可用，请先处理草稿和待发消息。');
    if (account && !(await this.persist())) return tr('无法保存本机草稿，请稍后重试。');
  }
  // Only ordinary chat is replayable. Approvals, answers, task commands
  // and announcements never enter the offline queue.
  enqueue(sessionId: string, text: string, references?: MessageRef[], attachments?: Part[], matterId?:string) {
    const {drafts,staged} = this.finishDraft(sessionId);
    if (attachments && !this.data.drafts[sessionId]?.recalled) delete staged[sessionId];
    const item = {
      sessionId,
      text,
      id: operationId(),
      at: Date.now(),
      ...(matterId && {matterId}),
      references,
      attachments,
    };
    this.savingMessages.add(item.id);
    this.patch({ drafts, staged, outbox: [...this.data.outbox, item] });
    void this.persist().finally(() => {
      this.savingMessages.delete(item.id);
      this.flush();
    });
  }
  discard(id: string) {
    this.patch({ outbox: this.data.outbox.filter((i) => i.id !== id) });
    void this.persist();
  }
  retry(id: string) {
    this.patch({ outbox: this.data.outbox.map((i) => (i.id === id ? { ...i, error: undefined } : i)) });
    void this.flush();
  }
  // Preserve FIFO per conversation while letting unrelated Bots proceed.
  private flush() {
    if (this.suspended || this.data.status !== 'ready') return;
    const seen = new Set<string>();
    for (const item of this.data.outbox) {
      if (this.sending.size >= 4) break;
      const sid = item.sessionId;
      if (item.error || item.accepted !== undefined || this.sending.has(sid) || seen.has(sid)) continue;
      seen.add(sid);
      if (this.savingMessages.has(item.id)) continue;
      this.sending.add(sid);
      void this.sendSession(sid);
    }
  }
  private async sendSession(sid:string) {
    try {
      while (!this.suspended && this.data.status === 'ready') {
        const item = this.data.outbox.find((i) => i.sessionId === sid && !i.error && i.accepted === undefined);
        if (!item || this.savingMessages.has(item.id)) break;
        const { id, text, sessionId, references } = item;
        const g = this.generation, account = this.data.account;
        try {
          const receipt = await this.api.call('postMessage', {
            kind: 'message',
            id,
            text,
            sessionId,
            references,
            ...(item.matterId && {matterId:item.matterId}),
            attachments: item.attachments?.map((f) => f.id),
          });
          if (account !== this.data.account || !this.data.outbox.some(i => i.id === id)) continue;
          // Keep the bubble until the server timeline catches up, without
          // persisting or replaying anything already acknowledged.
          if (
            this.data.selected === sessionId &&
            receipt.seq &&
            (this.data.timeline?.cursor ?? 0) < receipt.seq
          ) {
            this.patch({
              outbox: this.data.outbox.map((i) => (i.id === id ? { ...i, accepted: receipt.seq } : i)),
            });
            void this.persist();
          } else this.discard(id);
          // Give the live receipt and adjacent events one batch window.
          // A delayed or missing stream still needs a real timeline read.
          if (this.data.selected === sessionId && receipt.seq && (this.data.timeline?.cursor ?? 0) < receipt.seq)
            this.pageDirty = true;
          this.schedule();
        } catch (e) {
          if (g !== this.generation) continue;
          if (networkProblem(e)) {
            this.lost(e);
            break;
          }
          this.patch({
            outbox: this.data.outbox.map((i) => (i.id === id ? { ...i, error: explain(e) } : i)),
          });
          void this.persist();
        }
      }
    } finally {
      this.sending.delete(sid);
      this.flush();
    }
  }
}
