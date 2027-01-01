import { Fault, inputText, record, safeId } from './common.ts';
import { attachmentIds } from './uploads.ts';
import type { Answer } from './codex/events.ts';

export type Role = 'bot' | 'worker';
export type Ref = { messageId: string; version: number };
export type MessageRef = Ref & { excerpt?: string };
export const quoteExcerptLimit = 12_000;
export type Input = { kind: 'send' | 'queue'; text: string; role?: Role; taskId?: string };
export type ChatInput =
  | {
      kind: 'message';
      matterId?: string;
      text: string;
      references?: MessageRef[];
      attachments?: string[];
      taskId?: string;
      taskVersion?: number;
    }
  | { kind: 'edit'; queueId?: string; text: string; messageId: string; version: number; references?: MessageRef[] }
  | { kind: 'withdraw'; queueId?: string; messageId: string; version: number };
export type Command = { id: string; sessionId: string } & (
  | Input
  | ChatInput
  | { kind: 'steer'; turnId: string; text: string }
  | { kind: 'stop'; turnId: string }
  | { kind: 'pause'; turnId?: string }
  | { kind: 'answer'; requestId: string; answer: Answer; revision?: string }
  | { kind: 'cancel'; targetId: string }
  | { kind: 'confirm' | 'recheck'; reviewId: string; resumeAfterVerification?: true }
  | { kind: 'retry'; recoveryId: string }
  | { kind: 'rotate' | 'cancelRotation' | 'compact'; revision: string }
  | { kind: 'rotationHint'; token: string; action: 'switch' | 'continue' | 'day' | 'week' }
  | { kind: 'resume' | 'release' | 'archive' | 'wake' }
);

function version(v: unknown) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Fault('invalid_version', 400);
  return v;
}
export function refs(value: unknown): Ref[] | undefined {
  return readRefs(value, false);
}

// Excerpts belong only to chat. Board, task and permission references keep
// their strict two-field shape and never inherit a user's selected text.
function readRefs(value: unknown, chat: boolean): MessageRef[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 12) throw new Fault('invalid_references', 400);
  const seen = new Set<string>();
  let remaining = quoteExcerptLimit;
  return value.map((ref) => {
    if (!record(ref)) throw new Fault('invalid_reference', 400);
    const selected = chat && Object.hasOwn(ref, 'excerpt');
    if (Object.keys(ref).length !== (selected ? 3 : 2)) throw new Fault('invalid_reference', 400);
    const id = safeId(ref.messageId);
    if (seen.has(id)) throw new Fault('duplicate_reference', 400);
    seen.add(id);
    const result: MessageRef = { messageId: id, version: version(ref.version) };
    if (selected) {
      result.excerpt = inputText(ref.excerpt, remaining);
      remaining -= result.excerpt.length;
    }
    return result;
  });
}

export function parseCommand(value: unknown): Command {
  if (!record(value)) throw new Fault('invalid_command', 400);
  const { kind } = value;
  const key = { id: safeId(value.id), sessionId: safeId(value.sessionId) };
  const turn = () => safeId(value.turnId);
  const text = () => inputText(value.text);
  const taskId = () => (value.taskId === undefined ? undefined : safeId(value.taskId));
  let parsed: Command;
  switch (kind) {
    case 'send':
    case 'queue':
      if (value.role !== undefined && value.role !== 'bot' && value.role !== 'worker')
        throw new Fault('invalid_role', 400);
      parsed = { ...key, kind, text: text(), role: value.role, taskId: taskId() };
      break;
    case 'message':
      if (value.matterId!==undefined && (value.taskId!==undefined || value.taskVersion!==undefined)) throw new Fault('invalid_query',400);
      if (value.attachments !== undefined && (value.taskId !== undefined || value.taskVersion !== undefined))
        throw new Fault('invalid_attachment_target', 400);
      parsed = {
        ...key,
        kind,
        text: text(),
        references: readRefs(value.references, true),
        attachments: attachmentIds(value.attachments),
        ...(value.matterId!==undefined && {matterId:safeId(value.matterId)}),
        taskId: taskId(),
        taskVersion: value.taskVersion === undefined ? undefined : version(value.taskVersion),
      };
      break;
    case 'edit':
    case 'withdraw': {
      const existing = { ...key, messageId: safeId(value.messageId), version: version(value.version),
        ...(value.queueId !== undefined && {queueId:safeId(value.queueId)}) };
      parsed =
        kind === 'withdraw'
          ? { ...existing, kind }
          : { ...existing, kind, text: text(), references: readRefs(value.references, true) };
      break;
    }
    case 'stop':
      parsed = { ...key, kind, turnId: turn() };
      break;
    case 'pause':
      parsed = { ...key, kind, turnId: value.turnId === undefined ? undefined : turn() };
      break;
    case 'steer':
      parsed = { ...key, kind, text: text(), turnId: turn() };
      break;
    case 'answer': {
      const v = value.answer;
      const requestId = safeId(value.requestId);
      const revision = value.revision === undefined ? undefined : safeId(value.revision);
      if (!record(v)) throw new Fault('invalid_answer', 400);
      if (v.decision === 'accept' && typeof v.remoteId === 'string' && Object.keys(v).length === 2) {
        parsed = { ...key, kind, requestId, revision, answer: { decision: 'accept', remoteId: safeId(v.remoteId) } };
      } else if (v.decision === 'accept' && v.rememberRead === true && Object.keys(v).length === 2) {
        parsed = { ...key, kind, requestId, revision, answer: { decision: 'accept', rememberRead: true } };
      } else if (v.decision === 'accept' && typeof v.rememberProject === 'string' && Object.keys(v).length === 2) {
        parsed = { ...key, kind, requestId, revision, answer: { decision: 'accept', rememberProject: safeId(v.rememberProject) } };
      } else if (Object.keys(v).length !== 1) throw new Fault('invalid_answer', 400);
      else if (v.decision === 'accept' || v.decision === 'decline' || v.decision === 'cancel') {
        parsed = { ...key, kind, requestId, revision, answer: { decision: v.decision } };
      } else if (record(v.answers)) {
        const answers: Record<string, string[]> = Object.create(null);
        const ids = Object.keys(v.answers).sort();
        if (!ids.length || ids.length > 20) throw new Fault('invalid_answer', 400);
        for (const id of ids) {
          const a = v.answers[id];
          if (!Array.isArray(a) || !a.length || a.length > 20) throw new Fault('invalid_answer', 400);
          answers[inputText(id, 128)] = a.map((i) => inputText(i, 8192));
        }
        parsed = { ...key, kind, requestId, revision, answer: { answers } };
      } else throw new Fault('invalid_answer', 400);
      break;
    }
    case 'retry':
      parsed = { ...key, kind, recoveryId: safeId(value.recoveryId) };
      break;
    case 'recheck':
    case 'confirm':
      parsed = { ...key, kind, reviewId: safeId(value.reviewId),
        ...(kind === 'confirm' && value.resumeAfterVerification === true && { resumeAfterVerification: true as const }) };
      break;
    case 'cancel':
      parsed = { ...key, kind, targetId: safeId(value.targetId) };
      break;
    case 'rotationHint':
      if (value.action !== 'switch' && value.action !== 'continue' && value.action !== 'day' && value.action !== 'week') throw new Fault('invalid_option', 400);
      parsed = { ...key, kind, token: safeId(value.token), action: value.action };
      break;
    case 'compact':
    case 'rotate':
    case 'cancelRotation':
      parsed = { ...key, kind, revision: safeId(value.revision) };
      break;
    case 'release':
    case 'resume':
    case 'archive':
    case 'wake':
      parsed = { ...key, kind };
      break;
    default:
      throw new Fault('invalid_command', 400);
  }
  if (Object.keys(value).some((k) => !Object.hasOwn(parsed, k))) throw new Fault('unknown_field', 400);
  return parsed;
}
