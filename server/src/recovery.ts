import { randomBytes } from 'node:crypto';
import { codeOf } from './common.ts';
import { RpcFault } from './codex/rpc-fault.ts';
import type { State, Store } from './store.ts';

// Public recovery state. No account, native identifiers, command arguments,
// filesystem paths or provider messages may cross this boundary.
export type Diagnostic = {
  stage:
    | 'launch'
    | 'initialize'
    | 'login'
    | 'open'
    | 'resume'
    | 'tools'
    | 'dispatch'
    | 'running'
    | 'reconcile';
  category: 'transient' | 'busy' | 'login' | 'quota' | 'configuration' | 'permission' | 'missing' | 'unknown';
  reason: string;
  method?: string;
  rpcCode?: number;
  retries: number;
};

export type Recovery = Diagnostic & {
  id: string;
  status: 'retrying' | 'waiting' | 'failed' | 'checking' | 'running';
  nextAt?: number;
};

// Adapters supply stable reasons; only explicitly mapped values reach storage.
// A new engine may reuse these categories without exposing its exception text.
const categories = {
  transient: [
    'engine_launch_failed',
    'engine_closed',
    'engine_disconnected',
    'engine_pipe_error',
    'engine_timeout',
    'engine_overloaded',
    'truncated_frame',
    'server_restarted',
    'disconnected',
  ],
  busy: ['thread_busy'],
  login: ['verification_required', 'login_required', 'unidentified_profile', 'profile_changed'],
  quota: ['quota_exhausted', 'rate_limited'],
  configuration: [
    'invalid_config',
    'repository_changed',
    'repository_unavailable',
    'native_unsupported',
    'unknown_model',
    'unsupported_effort',
    'text_only_engine',
    'invalid_codex_config',
    'unsupported_config_key',
    'invalid_params',
    'unsupported_method',
    'request_too_large',
    'invalid_text',
    'native_settings_pending',
    'resume_tools_unavailable',
    'routine_dependency_unavailable',
    'context_full',
    'tool_description_too_long',
  ],
  permission: ['permission_denied', 'native_policy_mismatch', 'native_denied', 'native_capability_denied'],
  missing: ['thread_missing', 'thread_archived', 'workspace_missing'],
  unknown: [
    'engine_rpc_error',
    'native_changed',
    'native_unverified',
    'native_conflict',
    'native_unavailable',
    'invalid_frame',
    'wrong_turn',
    'wrong_thread',
    'invalid_response',
    'invalid_engine_payload',
    'turn_failed',
    'turn_interrupted',
    'server_shutdown',
    'delivery_uncertain',
    'exit_unconfirmed',
  ],
} satisfies Record<Diagnostic['category'], string[]>;

export const recoveryId = () => randomBytes(12).toString('hex');

const stages: Record<string, Diagnostic['stage']> = {
  initialize: 'initialize',
  'account/read': 'login',
  'thread/read': 'resume',
  'thread/start': 'open',
  'thread/resume': 'resume',
  'mcpServerStatus/list': 'tools',
  'turn/start': 'dispatch',
  'turn/steer': 'dispatch',
};

export function diagnose(error: unknown, fallback: Diagnostic['stage'], retries = 0): Diagnostic {
  const rpc = error instanceof RpcFault ? error : undefined;
  const reason = rpc?.reason ?? codeOf(error);
  const category = (Object.keys(categories) as Diagnostic['category'][]).find((key) =>
    categories[key].includes(reason),
  );
  let stage = (rpc && stages[rpc.method]) ?? fallback;
  if (reason === 'engine_launch_failed') stage = 'launch';
  if (reason === 'resume_tools_unavailable') stage = 'tools';
  if (!rpc && category === 'login' && fallback !== 'running') stage = 'login';
  if (reason === 'thread_busy') stage = 'resume';
  return {
    stage,
    category: category ?? 'unknown',
    reason: category ? reason : 'unknown',
    ...(rpc ? { method: rpc.method, rpcCode: rpc.rpcCode } : {}),
    retries,
  };
}

export const checking = (r?: Recovery) => r?.status === 'checking' || r?.status === 'running';

// Only used before a confirmed send. The caller persists the next deadline,
// releases the host and yields the control lane to normal chat admission.
export function retryPlan(problem: Diagnostic, now: number): Recovery {
  const { category, retries } = problem;
  const delay =
    category === 'busy'
      ? [2000, 5000, 10000, 30000, 60000, 120000][retries]
      : category === 'transient'
        ? [1000, 3000, 10000][retries]
        : undefined;
  return {
    ...problem,
    id: recoveryId(),
    ...(delay === undefined
      ? { status: 'failed' as const }
      : { status: category === 'busy' ? ('waiting' as const) : ('retrying' as const), nextAt: now + delay }),
  };
}

// 0.2.x could pause the session before invoking turn/start. Undo only that
// automatic pause. We require the same untouched message and a journal proving
// startup went straight to that review. Never infer absence from missing text.
export function legacyUnsent(store: Store, state: State) {
  const review = state.review;
  const head = state.queue[0];
  if (
    review?.reason !== 'engine_rpc_error' ||
    review.diagnostic ||
    review.stop ||
    !head?.ref ||
    head.managed ||
    head.id !== review.turnId ||
    !state.binding ||
    state.active ||
    !state.paused ||
    state.archived ||
    state.background ||
    state.flight ||
    state.followups?.length ||
    state.recovery
  )
    return false;
  const message = store.db
    .prepare(
      `
    SELECT first_seq FROM messages WHERE session=? AND id=? AND version=? AND client_id=?
    AND turn IS NULL AND native_turn IS NULL AND native_item IS NULL
    AND json_extract(detail,'$.source')='user' AND json_extract(detail,'$.delivery')='received'
    AND json_extract(detail,'$.dispatchAt') IS NULL AND json_extract(detail,'$.route') IS NULL
    AND json_extract(detail,'$.submittedAt') IS NULL AND json_extract(detail,'$.observedAt') IS NULL
    AND json_extract(detail,'$.withdrawn') IS NULL AND json_extract(detail,'$.requestId') IS NULL
  `,
    )
    .get(state.id, head.ref.messageId, head.ref.version, head.id);
  if (!message) return false;
  const events = store.db
    .prepare(
      `
    SELECT json_extract(payload,'$.type') AS kind, json_extract(payload,'$.turnId') AS turn,
      json_extract(payload,'$.review.id') AS review
    FROM events WHERE session_id=? AND seq>? AND
      json_extract(payload,'$.type') NOT IN ('input.accepted','inbox.read','quota.updated')
    ORDER BY seq LIMIT 3
  `,
    )
    .all(state.id, message.first_seq!);
  return (
    events.length === 2 &&
    events[0]!.kind === 'session.starting' &&
    events[0]!.turn === head.id &&
    events[1]!.kind === 'session.review' &&
    events[1]!.review === review.id
  );
}
