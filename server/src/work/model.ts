import { Fault, digest, inputText, record, safeId, type Dict } from '../common.ts';
import type { Ref, Role } from '../commands.ts';
import type { Receipt } from '../store.ts';
import type { Accessory } from './companions.ts';
import { isPackId } from '../visual-format.ts';
import { studio } from '../visuals.ts';

export type Scope = { kind: 'private' | 'project'; id: string };
export type Access = 'none' | 'view' | 'delegate' | 'join';
// Missing item uses the shape's original accessory. 'none' explicitly removes it.
export type Pet = { kind: string; color: string; item?: Accessory; itemColor?: string; itemFollow?: boolean };
export const petFields = ['kind', 'color', 'item', 'itemColor', 'itemFollow'];
export const tools = ['auto', 'lens', 'wrench', 'brush', 'pencil', 'graph', 'book', 'none'] as const;
export type Prop = (typeof tools)[number];
export const profileFields = ['title', 'instructions', 'delegation'] as const;
type ProfileEdit = { by: 'user' | 'lead' | 'self' | 'undo'; at: number; version: number };
export function reviseProfile(m: Member, fields: readonly typeof profileFields[number][], by: ProfileEdit['by'], at: number) {
  if (!fields.length) return;
  const version = m.profileVersion = (m.profileVersion ?? 1) + 1;
  m.profileEdits ??= {};
  for (const field of fields) m.profileEdits[field] = {by, at, version};
}
export type Member = {
  id: string;
  sessionId: string;
  name: string;
  role: Role;
  title?: string;
  instructions?: string;
  delegation?: string;
  matterTracking?: boolean;
  profileVersion?: number;
  profileEdits?: Partial<Record<typeof profileFields[number], ProfileEdit>>;
  quick?: true;
  hidden?: boolean;
  archivePending?: boolean;
  restoredAt?: number;
  autoTitle?: boolean;
  provider?: import('../chat-engines.ts').ChatProvider;
  model?: string;
  effort?: string;
  scope: Scope;
  creatorId?: string;
  managerId?: string;
  departure?: 'pending' | 'left';
  globalId?: string;
  pet?: Pet;
  lastPet?: Pet;
  tool: Prop;
  pinned: boolean;
  resident?: true; // Preserve the private notebook boundary across unpin and restore.
  // Personal conversation flag. Exposed in the paired workspace only.
  unreadMark?: string;
  archived: boolean;
  retire?: boolean;
  temporary?: true; // A fresh per-assignment Worker until pinned or explicitly reused.
  routineId?: string; // An unpinned per-run Worker lives under this plan.
};
export function tracksMatters(member: Member) {
  return member.matterTracking ?? (member.scope.kind === 'private');
}
export type Project = { id: string; name: string; coordinatorId: string; icon?: string; color?: string };
export type Grant = {
  mode: Access;
  epoch: number;
  memberId?: string;
  automatic?: true;
  contact?: boolean;
  proxy?: boolean;
  source?: Ref;
  untilTurn?: string;
};
export type Status =
  | 'blocked'
  | 'requested'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'pausing'
  | 'paused'
  | 'needs_check'
  | 'submitted'
  | 'accepted'
  | 'cancelled';
export const actions = ['pause', 'resume', 'add', 'cancel', 'accept', 'rework'] as const;
export type Action = (typeof actions)[number];
export type Source = 'bot' | 'panel' | 'worker' | 'board';
export type Outcome = 'received' | 'delivered' | 'applied' | 'uncertain' | 'refused' | 'superseded';
export type Intervention = {
  id: string;
  action: Action;
  from: Source;
  sessionId: string;
  at: number;
  version: number;
  text?: string;
  outcome: Outcome;
  basedOn?: Ref[];
  decision?: Ref;
};
export type Artifact = { version: number; name: string; digest: string; bytes: number; summary: string };
export type WorkerEngine = {
  provider: 'codex' | 'claude' | 'antigravity';
  model?: string;
  effort?: string;
  observedModel?: string;
  rerouted?: true;
};
export type Task = {
  id: string;
  number: number;
  title: string;
  brief: string;
  prop: Prop;
  scope: Scope;
  createdBy: string;
  assignmentKey?: string;
  delegatedBy: string;
  attachmentIds?: string[];
  attachmentSources?: Ref[];
  attachmentEpoch?: string;
  skillIds?: string[];
  nativeRead?: { run: number; version: number; owner: string; grants: Record<string, string> };
  toolGrants?: { id: string; version: number }[];
  chain: string[];
  ownerId: string;
  assignedBy?: string;
  commandPolicy?: string; // Assigning Bot's grant, scoped to this task and executor.
  directBy?: string;
  routine?: {
    id: string;
    definition: number;
    due: number;
    trial: boolean;
    needsWeb?: boolean;
    dependencies?: string[];
    notifyCoordinator?: boolean;
    projects: { id: string; epoch: number }[];
  };
  workerProvider?: WorkerEngine['provider'];
  workerModel?: string;
  workerEffort?: string;
  engine?: WorkerEngine;
  dispatchIssue?: string;
  audit?: { reason: string; turnId: string; status: 'checking' | 'blocked' | 'verified'; note?: string; at: number; key: string };
  executorId?: string;
  origin: { botId: string; sessionId: string; turnId?: string; basedOn: Ref[]; sourceDevice?: string };
  reportTo: { botId: string; sessionId: string };
  previous?: { id: string; mode: 'continue' | 'independent' };
  parentTaskId?: string;
  reason?: string;
  needs?: string[];
  boardRefs?: Ref[];
  version: number; // changes to instructions or human decisions, never ordinary progress
  run: number; // which execution may still submit a result
  status: Status;
  progress?: string;
  checkpoint?: { at: number; run: number; version: number; progress: string; next?: string; reason: 'pause' | 'progress' | 'maintenance' | 'job' };
  continueFrom?: 'manual' | 'maintenance' | 'job';
  parkAt?: string; // Voluntary safe boundary. Only the corresponding completed turn can park.
  jobId?: string;
  experiment?: import('./job-runner.ts').Experiment;
  interventions: Intervention[];
  reports: Artifact[];
  maxReports: number;
  reviewStop?: 'budget' | 'unchanged';
  resourceId?: string;
  pendingQuestions: string[];
  stale?: boolean;
  stop?: { turnId: string; commandId: string; cancel: boolean };
  createdAt: number;
  updatedAt: number;
  seq: number;
};
export type DeliveryKind = 'brief' | 'supplement' | 'request' | 'result' | 'exception' | 'correction';
export type Delivery = {
  id: string;
  taskId: string;
  kind: DeliveryKind;
  run: number;
  version: number;
  targetId: string;
  senderId: string;
  sessionId: string;
  accessEpoch?: number;
  requestId?: string;
  reason?: string;
};
export type WorkReceipt = Receipt & {
  memberId?: string;
  engine?: WorkerEngine;
  projectId?: string;
  taskId?: string;
  version?: number;
  workerId?: string;
  status?: Status;
  outcome?: Outcome;
  maintenance?: boolean;
  finishTurn?: boolean;
};
export type Caller = { member: Member; turnId: string; basedOn: Ref[] };
export const localId = (prefix: string, ...key: unknown[]) => prefix + '_' + digest(key).slice(0, 24);
export const scopeKey = (s: Scope) => s.kind + ':' + s.id;
// Preserve existing project grants. ':' is not legal in a project ID, so
// private bindings cannot collide even when a Bot and a project share an ID.
export const remoteKey = (s: Scope) => s.kind === 'private' ? scopeKey(s) : s.id;
export const sameScope = (a: Scope, b: Scope) => a.kind === b.kind && a.id === b.id;
export const terminal = (t: Task) => t.status === 'accepted' || t.status === 'cancelled';
export function oneOf<T extends string>(v: unknown, opts: readonly T[]): T {
  if (typeof v !== 'string' || !opts.includes(v as T)) throw new Fault('invalid_option', 400);
  return v as T;
}
export function positive(v: unknown) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Fault('invalid_version', 400);
  return v;
}
export function identifiers(v: unknown, max = 16) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max) throw new Fault('invalid_list', 400);
  return [...new Set(v.map(safeId))];
}
export function fields(v: unknown, keys: string[]): asserts v is Dict {
  if (!record(v) || Object.keys(v).some((k) => !keys.includes(k))) throw new Fault('unknown_field', 400);
}
export function pet(value: unknown, source?: 'preset'): Pet {
  fields(value, petFields);
  const kind = safeId(value.kind);
  if (kind.length > 32 || typeof value.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.color))
    throw new Fault('invalid_appearance', 400);
  const result: Pet = { kind, color: value.color };
  // Presets may outlive a withdrawn accessory. Validate it again on assignment.
  if (value.item !== undefined)
    result.item = source === 'preset' && isPackId(value.item) ? value.item : oneOf(value.item, studio.pets.items);
  if (value.itemColor !== undefined) {
    if (typeof value.itemColor !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(value.itemColor) ||
        value.itemFollow !== undefined)
      throw new Fault('invalid_appearance', 400);
    result.itemColor = value.itemColor;
  }
  if (value.itemFollow !== undefined) {
    if (typeof value.itemFollow !== 'boolean') throw new Fault('invalid_appearance', 400);
    if (value.itemFollow) result.itemFollow = true;
  }
  if (result.itemColor || result.itemFollow) {
    // Bind a tint to the actual item so a later change of shape defaults can't move it to another accessory.
    if (!source) result.item ??= studio.shapes.find(p => p.kind === kind)?.item;
    if (result.item === 'none' || (!source && !result.item)) throw new Fault('invalid_appearance', 400);
  }
  return result;
}
// Older profiles can contain legacy shapes. New Bot choices must be renderable.
export function botPet(value: unknown, current?: Pet): Pet {
  fields(value, petFields);
  if (!Object.keys(value).length) throw new Fault('invalid_appearance', 400);
  if (current && (value.kind === undefined || value.kind === current.kind)) {
    const previous = current.item ?? studio.shapes.find(p => p.kind === current.kind)?.item;
    const base = { ...current };
    // A new accessory starts in its own palette. An explicit mode replaces the other mode.
    const changed = value.item !== undefined && value.item !== previous;
    if (changed || value.itemColor !== undefined || value.itemFollow !== undefined) {
      delete base.itemColor;
      delete base.itemFollow;
    }
    return pet({ ...base, ...value });
  }
  const preset = studio.shapes.find(p => p.kind === value.kind);
  if (!preset) throw new Fault('invalid_appearance', 400);
  return pet({ kind: preset.kind, color: preset.color, ...value });
}
export function label(v: unknown) {
  return inputText(v, 120).trim();
}
