// Compile-time contracts only. No Server, SQLite or Node code is shipped to the renderer.
import type { Attributes, BoardTag, Incident, Rule } from '../../server/src/work/coordination.ts';
export type { Attributes, BoardTag, Incident, Rule };
import type { Runtime } from '../../server/src/runtime.ts';
import type { Entry, Receipt } from '../../server/src/store.ts';
import type { Project, Scope, WorkReceipt, Prop, Pet } from '../../server/src/work/model.ts';
import type { Ref } from '../../server/src/commands.ts';
export type { MessageRef } from '../../server/src/commands.ts';
import type { Device } from '../../server/src/devices.ts';
import type { timeline, workspace } from '../../server/src/workspace.ts';
import type { Connection, Platform, Reply, Route, Params, Invite } from './platform.ts';

export type { Entry, Receipt, Project, Scope, Prop, Ref, Device, Connection, Platform, Params };
type Work = Runtime['work'];
type Snapshot = ReturnType<Runtime['snapshot']>;
export type Session = Snapshot['sessions'][number];
export type Member = {
  id: string;
  sessionId: string;
  scope: Scope;
  role: 'bot' | 'worker';
  name: string;
  title?: string;
  instructions?: string;
  delegation?: string;
  profileVersion?: number;
  temporary?: boolean;
  creatorId?: string;
  managerId?: string;
  departure?: 'pending' | 'left';
  globalId?: string;
  taskId?: string;
  provider?: 'claude' | 'antigravity';
  model?: string;
  effort?: string;
  pet: Pet;
  inherits?: boolean;
  tool?: Prop;
  displayTool?: Prop;
  pinned?: boolean;
  routineId?: string;
  needsHuman?: boolean;
  busy?: boolean;
  archived?: boolean;
  direct?: boolean;
  nativeAway?: { projectId: string; key: string };
  visible?: boolean;
  pending?: number;
  quick?: boolean;
  quickVersion?: number;
  hidden?: boolean;
  archivePending?: boolean;
  draftBlocked?: boolean;
  deviceDraft?: boolean;
  taskStatus?: Task['status'];
  checkingResult?: boolean;
  waitingForJob?: boolean;
  recent?: { text: string; at: number; seq: number; direction: 'in' | 'out'; reminder?: boolean };
};
export type Home = Snapshot & {
  speech?: boolean;
  nativeHarness?: boolean;
  inboxActions?: boolean;
  timelineReminders?: boolean;
  quoteExcerptLimit?: number;
  chatEngines?: boolean;
  managedEngines?: boolean;
  workerSelection?: boolean;
  managedAttachments?: boolean;
  attachmentLimits?: { fileLimit: number; countLimit: number };
  attachmentSave?: boolean;
  usageStats?: boolean;
  serviceMonitors?: boolean;
  connections?: boolean;
  library?:boolean;
  memberFiles?: boolean;
  fileLinks?: boolean;
  generatedImages?: boolean;
  serverFolders?: boolean;
  directoryAccess?: boolean;
  protectedServices?: { version: number; revision: number; pending: number };
  serverVersion?: string;
  memoryTools?: boolean;
  dreamPolicy?: boolean;
  nativeSessions?: boolean;
  conversationPins?: boolean;
  repositoryBrowser?: boolean;
  projectDirectories?: boolean;
  projectFolders?: Record<string, { id:string; name:string }[]>;
  petAccessories?: boolean;
  serverPresets?: boolean;
  presetsVersion?: number;
  sourceLinks?: ReturnType<typeof workspace>['sourceLinks'];
  members: Member[];
  quickArchiveDays: number;
  projects: Project[];
  counts: ReturnType<Runtime['decisions']['counts']>;
  reminders: ReturnType<typeof workspace>['reminders'];
};
export type Desk = ReturnType<Work['desk']>;
export type Task = Desk['current'][number];
export type Detail = ReturnType<Work['detail']>;
export type Report = ReturnType<Work['read']>;
type BoardPage = ReturnType<Work['board']['page']>;
export type Post = BoardPage['items'][number] & { attributes?: Attributes };
export type Board = Omit<BoardPage, 'items' | 'rules' | 'incidents' | 'tags'> & {
  items: Post[];
  rules?: Rule[];
  incidents?: Incident[];
  tags?: BoardTag[];
};
export type Notices = ReturnType<Work['board']['inbox']>;
export type Timeline = ReturnType<typeof timeline>;
export type Message = Timeline['messages'][number];
export type Tool = Timeline['tools'][number];
export type Issue = ReturnType<Runtime['decisions']['list']>['items'][number];
export type Attention = ReturnType<Runtime['inbox']['page']>['items'][number];
// The default Codex provider is omitted on the wire.
export const chatProviders = [undefined, 'claude', 'antigravity'] as const;
export const providerName = (provider?: Member['provider'] | 'codex') => provider === 'claude' ? 'Claude Code' : provider === 'antigravity' ? 'Antigravity' : 'Codex';
export type Engine = Awaited<ReturnType<Runtime['inspect']>>;
export type HarnessView = ReturnType<NonNullable<Runtime['harness']>['read']>;
export type { NativePage, NativeRow, NativeRun, NativeCommand, NativeSource } from '../../server/src/native/contracts.ts';
export type ProtectedService = {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  units?: string[];
  executables?: string[];
  listeners?: { address: string; protocol: 'tcp' | 'udp'; port: number }[];
};
export type ProtectionView = {
  version: number;
  services: ProtectedService[];
  pending: {
    id: string;
    baseVersion: number;
    summary: string;
    actor: string;
    at: number;
    command?: string;
    cwd?: string;
    approved?: boolean;
    changes: { before?: ProtectedService; after?: ProtectedService }[];
  }[];
};
export type Results = {
  protectedServices: ProtectionView;
  saveProtectedServices: ProtectionView;
  native: import('../../server/src/native/contracts.ts').NativePage;
  speech:import('./speech.ts').SpeechStatus;
  presets: ReturnType<Runtime['presets']['read']>;
  savePresets: ReturnType<Runtime['presets']['read']>;
  directories: ReturnType<NonNullable<Runtime['directories']>['read']>;
  saveDirectory: ReturnType<NonNullable<Runtime['directories']>['save']>;
  harness: HarnessView;
  saveHarness: HarnessView;
  connection:import('../../server/src/connections.ts').ConnectionPage;
  connections:import('../../server/src/connections.ts').ConnectionPage;
  library:import('../../server/src/library.ts').LibraryResult;
  skills: Awaited<ReturnType<Runtime['skills']>>;
  workspace: Home;
  timeline: Timeline;
  engine: Engine;
  redeemReset: Awaited<ReturnType<Runtime['redeemReset']>>;
  usage: ReturnType<Runtime['usage']['page']>;
  devices: { self: Device; devices: ReturnType<Runtime['deviceActions']['registry']['directory']>;
    notifications?:import('./deviceSync.ts').NotificationSettings|null; publicOrigin?:string };
  inbox: ReturnType<Runtime['inbox']['page']>;
  desk: Desk;
  task: Detail;
  report: Report;
  board: Board;
  notices: Notices;
  requests: ReturnType<Runtime['decisions']['list']>;
  operations: ReturnType<Runtime['deviceActions']['page']>;
  postMessage: Receipt;
  fileLink: Awaited<ReturnType<Work['files']['link']>>;
  projectFiles: Awaited<ReturnType<Work['files']['browse']>>;
  repositories: Awaited<ReturnType<Work['files']['repositories']['command']>>;
  memory: ReturnType<Runtime['notes']['list']>;
  saveMemory: unknown;
  monitors: ReturnType<Runtime['monitors']['page']>;
  monitor: ReturnType<Runtime['monitors']['command']>;
  quick: { ok: true };
  handoff: { sessionId: string; messageId: string };
  command: Receipt;
  work: WorkReceipt;
  postBoard: ReturnType<Work['board']['command']>;
  mark: unknown;
  device: Invite;
  operation: unknown;
  attachments: ReturnType<Runtime['uploads']['list']>;
  upload: ReturnType<Runtime['uploads']['command']>;
  search: {
    items: { sessionId: string; messageId: string; seq: number; at: number; text: string }[];
    cursor: number;
  };
};
export function value<T>(r: Reply<T>): T {
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
export const operationId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
export class Api {
  readonly platform: Platform;
  constructor(platform: Platform) {
    this.platform = platform;
  }
  async call<K extends Route>(key: K, params?: Params): Promise<Results[K]> {
    return value(await this.platform.call(key, params)) as Results[K];
  }
  post<K extends 'library' | 'connection' | 'work' | 'postBoard' | 'command' | 'postMessage' | 'saveMemory' | 'monitor'>(key: K, params: Params) {
    return this.call(key, { id: operationId(), ...params });
  }
}
