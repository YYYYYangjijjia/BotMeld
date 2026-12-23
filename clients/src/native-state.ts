import type {
  Attention,
  Message,
  NativeCommand,
  NativePage,
  NativeRow,
  NativeRun,
  NativeSource,
} from './api.ts';
import { tr } from './locale.ts';

export type NativeRelay = {
  botId: string;
  source: NativeSource;
  text: string;
  images: { id: string; name: string }[];
};
export type NativeDraft = {
  text: string;
  source?: NativeSource;
  images?: NativeRelay['images'];
  selected?: string[];
  pending?: string;
};
export type NativePanel = { kind: 'native'; projectId: string; key?: string; relay?: NativeRelay; binding?: { proposalId: string; memberId?: string } };
type Edit = Extract<NativeCommand, { commandId: string }>;
type Payload<T> = T extends Edit ? Omit<T, 'projectId' | 'key' | 'version' | 'commandId'> : never;
export type NativeEdit = Payload<Edit>;

export function nativeTarget(item?: Attention) {
  const target = item?.native;
  return target && { projectId: target.projectId, key: target.key };
}

// Desktop notifications never include transcript text, a prompt, or a title.
export function nativeNotice(reason?: string) {
  switch (reason) {
    case 'approval':
      return tr('原生会话等待审批');
    case 'uncertain':
      return tr('原生会话需要核对');
    case 'native_changed':
      return tr('原生会话绑定已变化');
    case 'native_not_found':
      return tr('找不到原生会话');
    case 'failed':
    case 'rejected':
      return tr('原生会话执行失败');
    case 'completed':
      return tr('原生会话本轮已完成');
    case 'interrupted':
      return tr('原生会话本轮已中断');
    default:
      return tr('原生会话有新进展');
  }
}

export function relayFrom(m: Message, botId: string): NativeRelay {
  return {
    botId,
    source: { sessionId: m.sessionId, messageId: m.id, version: m.version },
    text: m.text,
    images: (m.attachments ?? [])
      .filter((file) => !file.removed && /\.(png|jpe?g|webp|gif)$/i.test(file.name))
      .map(({ id, name }) => ({ id, name })),
  };
}

export const draftPrefix = (projectId: string, key: string) => JSON.stringify([projectId, key]) + ':';
export const draftKey = (projectId: string, key: string, via: string) => draftPrefix(projectId, key) + via;

export function inProgress(run?: NativeRun) {
  return !!run && ['opening', 'submitted', 'running', 'paused', 'interrupting'].includes(run.phase);
}

export function canBorrow(row: NativeRow) {
  return (
    row.linked &&
    !row.managed &&
    row.controller === 'none' &&
    row.state === 'busy' &&
    row.features.takeover &&
    !inProgress(row.run) &&
    row.run?.phase !== 'uncertain'
  );
}

export function lostBinding(row: NativeRow) {
  return (
    !row.features.read &&
    row.run?.phase === 'uncertain' &&
    (row.reason === 'native_not_found' || row.reason === 'native_changed')
  );
}

export function controlFor(row: NativeRow) {
  const run = row.run;
  if (!run?.turnId || row.controller === 'other' || !['running', 'paused'].includes(run.phase)) return;
  if (run.external && row.controller !== 'mine') return;
  return { runId: run.id, turnId: run.turnId, control: run.control };
}

export function canWrite(row: NativeRow, via: string) {
  return (
    row.linked &&
    !row.managed &&
    row.features.send &&
    row.writable &&
    row.state === 'idle' &&
    row.controller !== 'other' &&
    !inProgress(row.run) &&
    row.run?.phase !== 'uncertain' &&
    (!via || row.allowedBots.includes(via))
  );
}

export function sending(draft: NativeDraft, via: string): Extract<NativeEdit, { kind: 'send' }> {
  if (!!via !== !!draft.source) throw Error('native_source_changed');
  if (
    (draft.selected?.length ?? 0) > 8 ||
    draft.selected?.some((id) => !draft.images?.some((file) => file.id === id))
  )
    throw Error('native_attachment_unavailable');
  return {
    kind: 'send',
    text: draft.text,
    ...(via && { botId: via }),
    ...(draft.source && { source: draft.source }),
    ...(draft.source && draft.selected?.length && { attachments: draft.selected }),
  };
}

// A command is never retried by the draft store. Resolve it only by its exact
// receipt, even if a second device has already started another turn.
export function reconcile(draft: NativeDraft, page: NativePage) {
  if (!draft.pending) return draft;
  const run = [page.items[0]?.run, ...(page.receipts ?? [])].find((r) => r?.commandId === draft.pending);
  // Review removes the uncertain run from current status, preserving the
  // original receipt as history. Never remove the user's text on review.
  if (!run || (run.phase === 'uncertain' && page.items[0]?.run?.id === run.id) || inProgress(run))
    return draft;
  if (run.received && ['completed', 'interrupted'].includes(run.phase)) return;
  return { ...draft, pending: undefined };
}
