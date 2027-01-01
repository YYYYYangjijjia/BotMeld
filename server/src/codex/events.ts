import { codexReading, type Sample } from '../usage-meter.ts';
import { digest, object, record, string, type Dict } from '../common.ts';

type Window = { remainingPercent: number; minutes?: number; resetsAt?: number };

function windowOf(value: unknown): Window | null {
  if (!record(value) || typeof value.usedPercent !== 'number' || !Number.isFinite(value.usedPercent))
    return null;
  return {
    remainingPercent: Math.max(0, Math.min(100, 100 - value.usedPercent)),
    minutes: typeof value.windowDurationMins === 'number' ? value.windowDurationMins : undefined,
    resetsAt: typeof value.resetsAt === 'number' && Number.isSafeInteger(value.resetsAt) && value.resetsAt > 0 && value.resetsAt < 253402300800 ? value.resetsAt : undefined,
  };
}
export function planName(value: unknown) {
  return typeof value === 'string' && /^[a-z][a-z0-9_ -]{0,39}$/i.test(value) && value !== 'unknown'
    ? value : undefined;
}

export function limits(value: unknown) {
  if (!record(value)) return null;
  const primary = windowOf(value.primary),
    secondary = windowOf(value.secondary);
  const c = record(value.credits) ? value.credits : undefined;
  const balance = typeof c?.balance === 'string' && /^-?\d{1,18}(?:\.\d{1,12})?$/.test(c.balance)
    ? c.balance : undefined;
  const credits = c?.unlimited === true ? { unlimited: true } :
    balance !== undefined ? { unlimited: false, balance } : undefined;
  const plan = planName(value.planType);
  return primary || secondary || credits || plan
    ? { primary, secondary, ...(credits && { credits }), ...(plan && { plan }) }
    : null;
}

export type Question = { id: string; text: string; options: string[]; allowOther: boolean };
export type Decision =
  | { kind: 'question'; questions: Question[]; blocking: boolean; routine?: true }
  | {
      kind: 'approval';
      humanOnly?: true;
      protectionTarget?: string;
      operation: 'command' | 'file';
      detail: string;
      choices: string[];
      command?: string;
      cwd?: string;
      files?: FileAction[];
      grantRoot?: string;
      directory?: import('../directory-access.ts').DirectoryRequest;
      job?: { pin: string; policy: string; reviewable: boolean; repeat?: {id: string; status: string; finished?: number; exitCode?: number} };
      reviewScope?: 'network' | 'working_directory' | 'file_root';
      restriction?: 'missing_target' | 'broader_permission' | 'unsupported_operation';
      nested?: true;
    };
export type Answer =
  | { answers: Record<string, string[]> }
  | { decision: 'accept' | 'decline' | 'cancel'; remoteId?: string; rememberRead?: true; rememberProject?: string };
export type TurnStatus = 'completed' | 'interrupted' | 'failed';
type Issue =
  | 'quota_exhausted'
  | 'rate_limited'
  | 'verification_required'
  | 'empty_response'
  | 'context_full'
  | 'tool_description_too_long'
  | 'permission_denied'
  | 'login_required'
  | 'disconnected'
  | 'unknown';
function issue(error: unknown): Issue | undefined {
  if (!record(error)) return;
  const info = error.codexErrorInfo;
  switch (info) {
    case 'usageLimitExceeded':
    case 'apiKeySpendLimitExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
    case 'sessionBudgetExceeded':
      return 'quota_exhausted';
    case 'rateLimitExceeded':
      return 'rate_limited';
    case 'contextWindowExceeded':
      return 'context_full';
    case 'permissionDenied':
      return 'permission_denied';
    case 'unauthorized':
      return 'login_required';
  }
  if (record(info) && Object.values(info).some((detail) => record(detail) && detail.httpStatusCode === 429))
    return 'rate_limited';
  // Remote compaction can reject a tool schema stored in a previous turn.
  // Keep only the classification, never the provider's request or error text.
  if (typeof error.message === 'string' &&
    /\binput\[\d+\](?:\.tools\[\d+\])+\.description['"]?: string too long/i.test(error.message))
    return 'tool_description_too_long';
  if (record(info)) {
    if ('responseStreamDisconnected' in info || 'responseStreamConnectionFailed' in info)
      return 'disconnected';
  }
  return 'unknown';
}
export type FileAction = {
  path: string;
  operation: 'add' | 'delete' | 'update' | 'unknown';
  movedTo?: string;
};
export type EngineEvent =
  | { type: 'turn.started'; turnId: string }
  | { type: 'turn.model'; turnId: string; model: string; rerouted?: true }
  | { type: 'turn.completed'; turnId: string; status: TurnStatus; issue?: Issue; verificationOnly?: true; reconciled?: true }
  | { type: 'turn.problem'; turnId: string; retrying: boolean; issue?: Issue }
  | { type: 'input.observed'; turnId: string; itemId: string; clientId: string; followup?: boolean }
  | {
      type: 'message.started' | 'message.delta' | 'message.completed';
      turnId: string;
      itemId: string;
      text: string;
      phase?: string;
    }
  | {
      type: 'tool.started' | 'tool.completed';
      turnId: string;
      itemId: string;
      tool: string;
      agents?: { id: string; status: string; readOnly: true }[];
      status?: string;
      command?: string;
      cwd?: string;
      files?: FileAction[];
      exitCode?: number;
      output?: string;
      truncated?: boolean;
      durationMs?: number;
    }
  | { type: 'tool.delta'; turnId: string; itemId: string; text: string }
  | {
      type: 'request.opened';
      turnId: string;
      requestId: string;
      request: Decision;
      via: 'native' | 'botmeld_ask' | 'botmeld_consult' | 'message';
      itemId?: string;
      autoResolutionMs?: number;
    }
  | {
      type: 'request.closed';
      turnId: string;
      requestId: string;
      reason: 'answered' | 'resolved' | 'cancelled';
    }
  | { type: 'usage.sample'; turnId: string; sample: Sample; lastInput?: number | null; acpSource?: 'acp_update' | 'acp_total' }
  | { type: 'usage.updated'; turnId: string; contextTokens: number; capacity?:number; threshold?:number; breakdown?:import('../context-policy.ts').Breakdown; cacheMinutes?:number; postCompact?:true; reading?: ReturnType<typeof codexReading> }
  | { type: 'quota.updated'; limits: ReturnType<typeof limits> }
  | { type: 'engine.failed'; code: string };

const toolTypes = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'collabAgentToolCall',
  'subAgentActivity',
  'imageView',
  'imageGeneration',
  'contextCompaction',
  'sleep',
]);
const statusOf = (v: unknown) => (typeof v === 'string' ? v : undefined);

export function itemEvent(params: Dict, started: boolean): EngineEvent | undefined {
  const item = object(params.item);
  const turnId = string(params.turnId),
    itemId = string(item.id);
  if (item.type === 'userMessage' && typeof item.clientId === 'string') {
    return { type: 'input.observed', turnId, itemId, clientId: item.clientId };
  }
  if (
    item.type === 'agentMessage' &&
    item.delivery === 'async' &&
    Array.isArray(item.questions) &&
    item.questions.length
  ) {
    if (started) return;
    const questions: Question[] = item.questions.slice(0, 20).flatMap((q, i) => {
      if (
        !record(q) ||
        q.isSecret === true ||
        typeof q.title !== 'string' ||
        !q.title.trim() ||
        q.title.length > 4096
      )
        return [];
      const options = Array.isArray(q.options)
        ? q.options.filter((o): o is string => typeof o === 'string' && o.length <= 1024).slice(0, 20)
        : [];
      return [{ id: String(i), text: q.title, options, allowOther: true }];
    });
    if (questions.length !== item.questions.length) return;
    return {
      type: 'request.opened',
      turnId,
      requestId: digest([params.threadId, turnId, itemId]).slice(0, 24),
      via: 'message',
      request: { kind: 'question', blocking: false, questions },
    };
  }
  if (item.type === 'agentMessage')
    return {
      type: started ? 'message.started' : 'message.completed',
      turnId,
      itemId,
      text: typeof item.text === 'string' ? item.text : '',
      phase: statusOf(item.phase),
    };
  if (typeof item.type !== 'string' || !toolTypes.has(item.type)) return;
  if (item.type === 'subAgentActivity' || item.type === 'collabAgentToolCall') {
    // Only the parent's observations are exposed. Provider thread IDs,
    // child prompts, private transcript and control handles stay private.
    const child = item.type === 'subAgentActivity';
    const states = record(item.agentsStates) ? item.agentsStates : {};
    const ids = child
      ? [item.agentThreadId]
      : [...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []), ...Object.keys(states)];
    const agents = [...new Set(ids)].slice(0, 64).flatMap((id) => {
      if (typeof id !== 'string' || !id) return [];
      const detail = states[id];
      const status = child ? item.kind : record(detail) ? detail.status : undefined;
      return [
        {
          id: 'native_' + digest([params.threadId, id]).slice(0, 24),
          status: statusOf(status) ?? 'unknown',
          readOnly: true as const,
        },
      ];
    });
    return {
      type: started ? 'tool.started' : 'tool.completed',
      turnId,
      itemId,
      tool: child ? 'subAgentActivity' : (statusOf(item.tool) ?? 'collabAgentToolCall'),
      status: statusOf(item.status),
      agents,
    };
  }
  const files =
    item.type === 'fileChange' && Array.isArray(item.changes)
      ? item.changes.flatMap((v): FileAction[] => {
          if (!record(v) || typeof v.path !== 'string') return [{path: '', operation:'unknown'}];
          const kind = record(v.kind) ? v.kind : {};
          const op = kind.type;
          return [
            {
              path: v.path,
              operation: op === 'add' || op === 'delete' || op === 'update' ? op : 'unknown',
              movedTo: statusOf(kind.move_path ?? kind.movePath),
            },
          ];
        })
      : undefined;
  return {
    type: started ? 'tool.started' : 'tool.completed',
    turnId,
    itemId,
    tool: typeof item.tool === 'string' && item.tool !== 'contextCompaction' ? item.tool : item.type,
    status: statusOf(item.status),
    command: statusOf(item.command),
    cwd: statusOf(item.cwd),
    files,
    durationMs: typeof item.durationMs === 'number' ? item.durationMs : undefined,
    truncated:
      (typeof item.aggregatedOutput === 'string' && item.aggregatedOutput.length > 65536) || undefined,
    exitCode: typeof item.exitCode === 'number' ? item.exitCode : undefined,
    // Limit large command snapshots. Streamed output uses tool.delta.
    output: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.slice(0, 65536) : undefined,
  };
}

export function notification(method: string, p: Dict): EngineEvent | undefined {
  switch (method) {
    case 'model/rerouted':
      if (typeof p.turnId === 'string' && typeof p.toModel === 'string' && /^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(p.toModel))
        return { type: 'turn.model', turnId: p.turnId, model: p.toModel, rerouted: true };
      return;
    case 'turn/started':
      return { type: 'turn.started', turnId: string(object(p.turn).id) };
    case 'turn/completed': {
      const turn = object(p.turn);
      const status = turn.status;
      if (status !== 'completed' && status !== 'failed' && status !== 'interrupted')
        return { type: 'engine.failed', code: 'invalid_turn_status' };
      return { type: 'turn.completed', turnId: string(turn.id), status, issue: issue(turn.error) };
    }
    case 'item/started':
    case 'item/completed':
      return itemEvent(p, method === 'item/started');
    case 'item/agentMessage/delta':
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta':
      if (typeof p.delta !== 'string' || !p.delta) return;
      return {
        type: method === 'item/agentMessage/delta' ? 'message.delta' : 'tool.delta',
        turnId: string(p.turnId),
        itemId: string(p.itemId),
        text: p.delta,
      };
    case 'thread/tokenUsage/updated': {
      const usage = object(p.tokenUsage);
      const last = usage.last;
      if (!record(last)) return;
      const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
      const tokens = valid(last.totalTokens)
        ? last.totalTokens
        : valid(last.inputTokens) && valid(last.outputTokens)
          ? last.inputTokens + last.outputTokens
          : undefined;
      const reading = codexReading(usage);
      const capacity = usage.modelContextWindow;
      if (valid(tokens)) return {
        type: 'usage.updated', turnId: string(p.turnId), contextTokens: tokens,
        ...(valid(capacity) && capacity > 0 && capacity >= tokens && { capacity }),
        ...(tokens > 0 && last.inputTokens === 0 && last.outputTokens === 0
          ? {postCompact:true as const} : reading && { reading }),
      };
      return;
    }
    case 'account/rateLimits/updated':
      return { type: 'quota.updated', limits: limits(p.rateLimits) };
    case 'error':
      if (typeof p.turnId === 'string')
        return {
          type: 'turn.problem',
          turnId: p.turnId,
          retrying: p.willRetry === true,
          issue: issue(p.error),
        };
  }
}
