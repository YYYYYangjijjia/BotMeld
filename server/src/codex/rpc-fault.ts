import { Fault, record, type Dict } from '../common.ts';

// Only the outstanding call holds these two correlation values. Neither the
// params, the response, nor these identifiers belong on an exception.
export type RpcCall = { method: string; sent: boolean; threadId?: string; bridge?: string };
const thread = /^[a-zA-Z0-9_-]{1,100}$/;
export function identify(call: RpcCall, params: Dict) {
  if (call.method !== 'thread/resume' && call.method !== 'thread/read') return;
  if (typeof params.threadId === 'string' && thread.test(params.threadId)) call.threadId = params.threadId;
  if (call.method === 'thread/resume' && record(params.config)) {
    const key = Object.keys(params.config).find((k) => /^mcp_servers\.botmeld_[a-f0-9]{16}$/.test(k));
    if (key) call.bridge = key.slice('mcp_servers.'.length);
  }
}

// Read only documented tags, never classify arbitrary serialized data, user
// input, tool output, command lines or free-form substrings as a rejection.
function reasonFor(call: RpcCall, rpcCode: number, message: string, data: unknown) {
  if (rpcCode === -32001 && message === 'Server overloaded; retry later.') return 'engine_overloaded';
  if (rpcCode !== -32600 && rpcCode !== -32603) return;
  const resume = call.method === 'thread/resume';
  const startup = resume || call.method === 'thread/start' || call.method === 'initialize';
  const body = message.slice(0, 1024);
  if (rpcCode === -32600 && call.threadId) {
    const id = call.threadId;
    if (
      resume &&
      /^(?:(?:invalid request|invalid input|error resuming thread|thread store error|internal error): ){0,3}thread ([a-z0-9_-]{1,100}) already has an active writer\.?$/i.exec(
        body,
      )?.[1] === id
    )
      return 'thread_busy';
    if (body === 'no rollout found for thread id ' + id || body === 'thread not found: ' + id)
      return 'thread_missing';
    if (
      body === 'session ' + id + ' is archived' ||
      body === 'session ' + id + ' is archived. Run `codex unarchive ' + id + '` to unarchive it first.'
    )
      return 'thread_archived';
  }
  if (
    resume &&
    ((record(data) && data.type === 'modelProviderMismatch') ||
      body.startsWith("failed to load configuration: Cannot change this thread's model provider from ") ||
      body.startsWith('This thread was created with a different ChatGPT account or workspace.'))
  )
    return 'profile_changed';
  if (
    resume &&
    call.bridge &&
    body
      .replace(/^error resuming thread: /, '')
      .startsWith('required MCP servers failed to initialize: ' + call.bridge + ': ')
  )
    return 'resume_tools_unavailable';
  if ((startup || call.method === 'config/read') && body.startsWith('failed to load configuration: '))
    return 'invalid_config';
  if (startup || call.method === 'account/read' || call.method === 'account/rateLimits/read') {
    if (
      /^(?:ChatGPT login is required|auth data is not available|not logged in|login required)\.?$/i.test(body)
    )
      return 'login_required';
    if (
      /^(?:error (?:starting|resuming) thread: )?(?:Permission denied \(os error 13\)|Operation not permitted \(os error 1\))$/.test(
        body,
      )
    )
      return 'permission_denied';
  }
  if (!record(data)) return;
  if (
    rpcCode === -32600 &&
    data.reason === 'serverShuttingDown' &&
    body === 'Server is draining; retry after reconnecting'
  )
    return 'engine_disconnected';
  switch (data.codexErrorInfo) {
    case 'usageLimitExceeded':
    case 'apiKeySpendLimitExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
    case 'sessionBudgetExceeded':
      return 'quota_exhausted';
    case 'unauthorized':
      return 'login_required';
    case 'serverOverloaded':
      return 'engine_overloaded';
    case 'permissionDenied':
      return 'permission_denied';
  }
}

// sent means a write was attempted. rejected is intentionally narrower than
// "received an error": internal errors can occur after a turn has begun.
export class RpcFault extends Fault {
  readonly method: string;
  readonly rpcCode?: number;
  readonly reason: string;
  readonly sent: boolean;
  readonly rejected: boolean;

  private constructor(
    call: RpcCall,
    code: string,
    status: number,
    reason = code,
    rpcCode?: number,
    rejected = false,
  ) {
    super(code, status);
    // Only an outbound RPC name belongs here, never a URL or a path with
    // arguments accidentally supplied by a future adapter.
    this.method =
      call.method.length <= 120 && /^[a-z][A-Za-z0-9]*(?:[/_.-][a-z][A-Za-z0-9]*)*$/.test(call.method)
        ? call.method
        : 'unknown';
    this.reason = reason;
    this.sent = call.sent;
    this.rpcCode = rpcCode;
    this.rejected = rejected;
  }

  static local(call: RpcCall, fault: Fault) {
    return new RpcFault(call, fault.code, fault.status);
  }

  static response(call: RpcCall, error: Dict) {
    const rpcCode =
      typeof error.code === 'number' && Number.isSafeInteger(error.code) ? error.code : undefined;
    const code =
      rpcCode === -32601 ? 'unsupported_method' : rpcCode === -32602 ? 'invalid_params' : 'engine_rpc_error';
    if (!call.sent || rpcCode === undefined || typeof error.message !== 'string' || !error.message.trim())
      return new RpcFault(call, code, 502, code, rpcCode);
    const reason = reasonFor(call, rpcCode, error.message, error.data) ?? code;
    const rejected =
      rpcCode === -32601 ||
      rpcCode === -32602 ||
      (rpcCode === -32001 && reason === 'engine_overloaded') ||
      (rpcCode === -32600 &&
        [
          'thread_busy',
          'thread_missing',
          'thread_archived',
          'profile_changed',
          'engine_disconnected',
        ].includes(reason));
    return new RpcFault(call, code, 502, reason, rpcCode, rejected);
  }
}
