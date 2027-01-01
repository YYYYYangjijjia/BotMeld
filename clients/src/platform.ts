// Implement this interface once in Electron and with a Capacitor plugin.
// No URL/token-bearing requests or Node primitives in the React component tree.
import type { PageCommand, PageState } from './browser.ts';
export const routes = {
  native: 'native',
  speech: 'speech',
  workspace: 'workspace',
  visualFiles: 'visuals',
  visualPack: 'visuals',
  visualReceipt: 'visuals',
  visualEdit: 'visuals',
  presets: 'presets',
  savePresets: 'presets',
  queuedMessage: 'queued-message',
  timeline: 'timeline',
  engine: 'engine',
  verification: 'engine/verification',
  redeemReset: 'engine/reset',
  usage: 'usage',
  directories: 'directories',
  saveDirectory: 'directories',
  protectedServices: 'protected-services',
  saveProtectedServices: 'protected-services',
  harness: 'harness',
  saveHarness: 'harness',
  skills: 'skills',
  library: 'library',
  extensions: 'extensions',
  connections: 'connections',
  connection: 'connections',
  devices: 'devices',
  inbox: 'inbox',
  desk: 'work',
  reminderHistory: 'work/reminders',
  task: 'work/task',
  report: 'work/report',
  board: 'board',
  notices: 'board/inbox',
  requests: 'requests',
  operations: 'device-actions',
  postMessage: 'messages',
  projectFiles: 'project-files',
  hostFiles: 'project-files',
  manageFile: 'project-files',
  fileLink: 'file-link',
  matters: 'matters',
  workspaceFiles: 'workspace-files',
  workspaceLink: 'workspace-files',
  repositories: 'repositories',
  memory: 'memory',
  monitors: 'monitors',
  monitor: 'monitors',
  saveMemory: 'memory',
  quick: 'quick',
  handoff: 'handoff',
  command: 'commands',
  work: 'work',
  postBoard: 'board',
  mark: 'inbox',
  device: 'devices',
  operation: 'device-actions',
  search: 'search',
  attachments: 'attachments',
  upload: 'attachments',
} as const;
export const reads = new Set([
  'workspace',
  'visualFiles',
  'visualPack',
  'presets',
  'memory',
  'monitors',
  'projectFiles',
  'queuedMessage',
  'timeline',
  'engine',
  'verification',
  'usage',
  'directories',
  'protectedServices',
  'harness',
  'skills',
  'connections',
  'devices',
  'inbox',
  'desk',
  'reminderHistory',
  'task',
  'report',
  'board',
  'notices',
  'requests',
  'operations',
  'attachments',
]);
export type Route = keyof typeof routes;
export type Params = Record<string, unknown>;
export type Connection = {
  origin: string;
  sshHost?: string;
  instanceId: string;
  deviceId: string;
  name: string;
  manage: boolean;
  persistent: boolean;
};
export type Transport = { kind: 'ssh'; host: string; port: number } | { kind: 'direct' };
export type Routes = { ssh: boolean; host?: string; port?: number; direct?: string };
export type Pairing = { origin: string; name: string } & (
  | { invitation: string; sshHost?: string; pairViaSsh?: never }
  | { pairViaSsh: string; invitation?: never; sshHost?: never }
);
export function connectionLabel(connection: Connection) {
  return connection.sshHost ? 'SSH · ' + connection.sshHost : connection.origin;
}
export type Frame =
  | { kind: 'memoryWarning' }
  | { kind: 'lifecycle'; active: boolean }
  | { kind: 'voice'; event: import('./speech.ts').VoiceOutput }
  | { kind: 'ready'; key: string }
  | { kind: 'batch'; key: string; entries: unknown[] }
  | { kind: 'closed'; key: string; error: string }
  | { kind: 'openInbox'; item: string };
export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };
export type UpdatePreferences = {
  channel: 'stable' | 'beta';
  autoCheck: boolean;
  autoDownload: boolean;
};
export type UpdateStatus = UpdatePreferences & {
  version: string;
  repository?: string;
  mode: 'installed' | 'local' | 'portable' | 'development';
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  next?: string;
  percent?: number;
  checked?: number;
  problem?: string;
  revision: number;
};
export type UpdateCommand = 'status' | 'check' | 'download' | 'install' | UpdatePreferences;
export type SystemPermission = 'granted' | 'denied' | 'ask' | 'unknown';
// No paths supplied by the renderer. Each native host owns one pairing's directory.
export type PreviewCommand =
  | {kind:'list'; details?:boolean}
  | {kind:'read'; key:string}
  | {kind:'write'; key:string; bytes:Uint8Array}
  | {kind:'remove'; keys:string[]};
export type PreviewDirectory = {
  directory:string;
  items:{key:string;size:number;at:number;header?:string}[];
};
export type PreviewResult = PreviewDirectory | Uint8Array<ArrayBuffer> | null;
export function isMobile(kind?: string) {
  return kind === 'ios' || kind === 'android';
}
export interface Platform {
  petGravity?(sample:(x:number, y:number)=>void, unavailable:()=>void):()=>void;
  previewCache?(command:PreviewCommand):Promise<Reply<PreviewResult>>;
  historyCache?(command: PreviewCommand, deviceId: string, instanceId: string): Promise<Reply<PreviewResult>>;
  kind?: 'windows' | 'ios' | 'android';
  closeToTray?(enabled?: boolean): Promise<Reply<boolean>>;
  windowPin?(action: 'read' | 'toggle'): Promise<Reply<boolean>>;
  onWindowPin?(listen: (pinned: boolean) => void): () => void;
  notificationPermission?(): Promise<Reply<SystemPermission>>;
  dismiss?(item: string): void;
  haptic?(): void;
  speechKey?(command: import('./speech.ts').SpeechKeyCommand): Promise<Reply<boolean>>;
  voice?(frame: import('./speech.ts').VoiceInput): Promise<Reply<null>>;
  transports?(): Promise<Reply<Routes | null>>;
  switchTransport?(target: Transport): Promise<Reply<Connection>>;
  sshProfile?(): Promise<Reply<string>>;
  update?(command: UpdateCommand): Promise<Reply<UpdateStatus>>;
  iosCatalog?(): Promise<Reply<import('./iosUpdates.ts').IOSVersion>>;
  onUpdate?(listen: (state: UpdateStatus) => void): () => void;
  restore(): Promise<Reply<Connection | null>>;
  pair(input: Pairing): Promise<Reply<Connection>>;
  forget(): Promise<Reply<null>>;
  call(route: Route, params?: Params): Promise<Reply<unknown>>;
  watch(key: string, cursor: number, session?: string): Promise<Reply<null>>;
  replay?(key: string, cursor: number): Promise<Reply<{ entries: unknown[]; latest: number }>>;
  unwatch(): void;
  subscribe(listen: (event: Frame) => void): () => void;
  readDrafts(): Promise<Reply<string>>;
  saveDrafts(deviceId: string, value: string): Promise<Reply<null>>;
  copyImage?(png: Uint8Array): Promise<Reply<null>>;
  copyText?(text: string): Promise<Reply<null>>;
  savePhoto?(name: string, bytes: Uint8Array): Promise<Reply<boolean>>;
  shareImage?(name: string, bytes: Uint8Array): Promise<Reply<boolean>>;
  saveFile?(name: string, bytes: Uint8Array): Promise<Reply<boolean>>;
  notify(item: string, title: string, body: string): Promise<boolean>;
  testNotification?(): Promise<Reply<boolean>>;
  setLocale?(language: 'zh-CN' | 'en'): void;
  setCaptionColors?(background: string, symbols: string): void;
  setPageBackground?(color: string, appearance: 'system' | 'light' | 'dark'): void;
  external(url: string): Promise<Reply<null>>;
  browser?(command: PageCommand): Promise<Reply<PageState>>;
  onBrowser?(listen: (page: PageState) => void): () => void;
  onBack?(handler: () => boolean): () => void;
}
declare global {
  interface Window {
    botmeld?: Platform;
  }
}
export async function copyText(text: string) {
  if (!window.botmeld?.copyText) return navigator.clipboard.writeText(text);
  const r = await window.botmeld.copyText(text);
  if (!r.ok) throw new Error(r.error);
}
export const loopbackOrigin = 'http://127.0.0.1:47380';
export const serverProtocol = 1;
export type Invite = { protocol: number; instanceId: string; inviteId: string; code: string };
export function inviteText(i: Invite) {
  return ['BM' + i.protocol, i.instanceId, i.inviteId, i.code].join('.');
}
export function parseInvite(text: string): Invite {
  const m = /^BM1\.([\w-]{22})\.([\w-]{16})\.([\w-]{16})$/.exec(text.trim());
  if (!m) throw new Error('bad_invitation');
  return { protocol: serverProtocol, instanceId: m[1], inviteId: m[2], code: m[3] };
}

export function requestPath(route: Route, params: Params) {
  if (!Object.hasOwn(routes, route) || !params || typeof params !== 'object' || Array.isArray(params))
    throw new Error('invalid_route');
  let path: string = routes[route];
  if (reads.has(route)) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      if (typeof v !== 'string' && typeof v !== 'number') throw new Error('invalid_query');
      query.set(k, String(v));
    }
    if (query.toString()) path += '?' + query;
  }
  return path;
}
