import { randomBytes } from 'node:crypto';
import { Fault, inputText, object, record, type Dict } from '../common.ts';
import type { Decision, EngineEvent, Answer, Question, FileAction } from './events.ts';
import type { RpcId, Wire } from './wire.ts';

// Also works in modes where native request_user_input is unavailable.
export const askTool = {
  type: 'function',
  name: 'botmeld_ask',
  deferLoading: false,
  description:
    'Ask the human a blocking question. Optionally provide suggested responses. Wait for their answer.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['question', 'options'],
    properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
  },
};
export const consultTool = {
  ...askTool,
  name: 'botmeld_consult',
  description:
    'Ask for an ordinary work preference. An exact, pre-authorized standing answer from the current delegation may resolve it. Workers consult their assigning Bot first. Escalate only when necessary. Never use for approval, personal decisions, credentials or any external action.',
};
// Bridge callbacks are process-local identities. No JSON-RPC ID can answer
// or cancel a pending request from the other transport.
export type ToolReply = (success: boolean, text: string, image?: string) => void;

// Only the trusted attachment tool can return a native image. Never interpret
// arbitrary tool text, including a user-uploaded data URL, as media.
export function toolContent(text: string, image?: string) {
  if (!image) return [{ type: 'text', text }];
  const separator = image.indexOf(';base64,');
  return [{ type: 'image', mimeType: image.slice(5, separator), data: image.slice(separator + 8) }];
}
type Origin = RpcId | ToolReply;
type JobReview = {
  request: Extract<Decision,{kind:'approval'}>;
  accept: (requestId:string) => unknown;
};
type Pending = { rpcId: Origin; turnId: string; request: Decision; dynamic: boolean; job?: JobReview };
// Registered by trusted server code only. The model cannot supply a caller,
// a tool implementation, or declare its own side effects.
export type LocalTool = {
  name: string;
  description: string;
  inputSchema: Dict;
  tracked?: boolean;
  // Trusted, static advice for the calling engine. Keep server error codes intact.
  failureHints?: Readonly<Record<string, string>>;
  approval?: (args: Dict) => Extract<Decision, {kind:"approval"}>;
  reviewJob?: (args: Dict) => JobReview | undefined;
  run: (args: Dict, signal: AbortSignal) => Promise<string>;
};

function selections(questions: Question[], answer: Answer) {
  if (!('answers' in answer) || !record(answer.answers)) throw new Fault('missing_answers', 400);
  if (Object.keys(answer.answers).length !== questions.length) throw new Fault('missing_answers', 400);
  return questions.map((q) => {
    const values = answer.answers[q.id];
    if (!Array.isArray(values) || values.length === 0 || values.length > 20)
      throw new Fault('missing_answers', 400);
    const selected = values.map((v) => inputText(v, 8192));
    if (!q.allowOther && selected.some((v) => !q.options.includes(v))) throw new Fault('invalid_choice', 400);
    return { q, selected };
  });
}

export function messageAnswer(request: Decision, answer: Answer) {
  if (request.kind !== 'question') throw new Fault('invalid_answer', 400);
  return inputText(
    selections(request.questions, answer)
      .map(({ q, selected }) => q.text + '\n' + selected.join('\n'))
      .join('\n\n'),
  );
}

export function parseRequest(method: string, p: Dict, files?: FileAction[]): Decision | undefined {
  if (method === 'item/tool/call' && (p.tool === askTool.name || p.tool === consultTool.name)) {
    const args = object(p.arguments);
    const options = Array.isArray(args.options) ? args.options.map((v) => inputText(v, 1024)) : [];
    if (options.length > 20) return;
    return {
      kind: 'question',
      ...(p.tool === consultTool.name ? { routine: true as const } : {}),
      questions: [{ id: 'answer', text: inputText(args.question, 4096), options, allowOther: true }],
      blocking: true,
    };
  }
  if (method === 'item/tool/requestUserInput') {
    if (!Array.isArray(p.questions) || !p.questions.length || p.questions.length > 20) return;
    const questions: Question[] = [];
    for (const q of p.questions) {
      if (!record(q) || q.isSecret === true || questions.some((old) => old.id === q.id)) return;
      const options = Array.isArray(q.options) ? q.options.map((o) => inputText(object(o).label, 1024)) : [];
      questions.push({
        id: inputText(q.id, 128),
        text: inputText(q.question, 4096),
        options,
        allowOther: !!q.isOther || !options.length,
      });
    }
    return { kind: 'question', questions, blocking: p.isBlocking !== false };
  }
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const operation = method.includes('commandExecution') ? 'command' : 'file';
    const command = typeof p.command === 'string' && p.command.trim() ? p.command : undefined;
    const cwd = typeof p.cwd === 'string' ? p.cwd : undefined;
    const grantRoot = typeof p.grantRoot === 'string' ? p.grantRoot : undefined;
    // Only the exact, displayable scopes below have a one-call review. Unknown
    // bundles must not be silently reduced to the part we can describe.
    const extra=p.additionalPermissions;
    const networkOnly=operation==='command' && record(extra) && Object.keys(extra).length===1 &&
      record(extra.network) && Object.keys(extra.network).length===1 && extra.network.enabled===true;
    const fileRoot=operation==='file' && !!grantRoot?.trim() && !!files?.length;
    const restriction =
      (grantRoot !== undefined && !fileRoot) || (extra && !networkOnly) || p.networkApprovalContext
        ? 'broader_permission'
        : p.kind && p.kind !== 'command'
          ? 'unsupported_operation'
          : typeof p.itemId !== 'string' ||
              !p.itemId ||
              (operation === 'command'
                ? !command
                : !files?.length || files.some((file) => !file.path || file.operation === 'unknown'))
            ? 'missing_target'
            : undefined;
    const reviewScope = restriction ? undefined : networkOnly ? 'network' : fileRoot ? 'file_root' :
      p.managedWorkingDirectory === true && cwd ? 'working_directory' : undefined;
    const scopeLabel = reviewScope === 'network' ? '本次命令申请额外联网权限 / Network access for this command' :
      reviewScope === 'working_directory' ? '本次命令使用其他工作目录 / Different working directory' :
      reviewScope === 'file_root' ? '本次文件操作申请额外目录权限 / Additional file access' : undefined;
    const choices = (restriction ? ['decline', 'cancel'] : ['accept', 'decline', 'cancel']).filter(
      (c) => !Array.isArray(p.availableDecisions) || p.availableDecisions.includes(c),
    );
    if (!choices.length) return;
    return {
      kind: 'approval',
      operation,
      choices,
      command,
      cwd,
      files,
      grantRoot,
      restriction,
      nested: p.approvalId ? true : undefined,
      reviewScope,
      detail: [scopeLabel, p.reason, command, cwd, grantRoot, ...(files ?? []).map((f) => f.operation + ' ' + f.path)]
        .filter((v) => typeof v === 'string')
        .join('\n'),
    };
  }
}

export class Requests {
  private readonly pending = new Map<string, Pending>();
  private readonly calls = new Map<Origin, { turn: string; controller: AbortController }>();
  private readonly tools: LocalTool[];
  private readonly wire: Pick<Wire, 'respond' | 'decline'>;
  private readonly emit: (event: EngineEvent) => void;
  constructor(wire: Pick<Wire, 'respond' | 'decline'>, emit: (event: EngineEvent) => void, tools: LocalTool[] = []) {
    this.wire = wire;
    this.emit = emit;
    this.tools = tools;
  }
  get awaitingAnswer() {
    return this.pending.size > 0;
  }
  get size() {
    return this.pending.size + this.calls.size;
  }
  tracked(name: unknown) {
    return this.tools.some((t) => t.name === name && t.tracked);
  }

  private decline(origin: Origin, code?: number) {
    if (typeof origin === 'function') origin(false, code === -32800 ? 'cancelled' : 'tool_unavailable');
    else this.wire.decline(origin, code);
  }

  open(rpcId: Origin, method: string, p: Dict, files?: FileAction[]) {
    if (this.calls.has(rpcId) || [...this.pending.values()].some((v) => v.rpcId === rpcId)) return;
    const tool = method === 'item/tool/call' ? this.tools.find((t) => t.name === p.tool) : undefined;
    let job: JobReview | undefined;
    if (tool?.reviewJob && typeof p.turnId === 'string' && record(p.arguments) && this.size < 32) {
      try {
        job = tool.reviewJob(p.arguments);
      } catch (e) {
        const text = e instanceof Fault ? e.code : 'job_unavailable';
        if (typeof rpcId === 'function') rpcId(false, text);
        else this.wire.respond(rpcId, { success: false, contentItems: [{ type: 'inputText', text }] });
        return;
      }
    }
    if (tool && !tool.approval && !job && typeof p.turnId === 'string' && record(p.arguments) && this.size < 32) {
      const controller = new AbortController();
      this.calls.set(rpcId, { turn: p.turnId, controller });
      const imageMode = tool.name === 'attachment_read' && p.arguments.mode === 'image';
      const finish = (success: boolean, text: string) => {
        if (this.calls.get(rpcId)?.controller !== controller) return;
        this.calls.delete(rpcId);
        const image = imageMode && success && text.startsWith('data:image/') ? text : undefined;
        if (typeof rpcId === 'function') rpcId(success, image ? '' : text, image);
        else this.wire.respond(rpcId, { success, contentItems: [
          image ? { type: 'inputImage', imageUrl: image } : { type: 'inputText', text },
        ] });
      };
      void tool.run(p.arguments, controller.signal).then(
        (text) => finish(true, text),
        (e) => {
          const code = e instanceof Fault ? e.code : 'Tool failed';
          const hint = tool.failureHints?.[code];
          finish(false, typeof hint === 'string' ? code + '. ' + hint : code);
        },
      );
      return;
    }
    let request: Decision | undefined;
    try {
      request = job?.request ?? (tool?.approval ? tool.approval(object(p.arguments)) : parseRequest(method, p, files));
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
    }
    if (!request || typeof p.turnId !== 'string' || this.pending.size >= 32) {
      this.decline(rpcId);
      return;
    }
    const requestId = randomBytes(12).toString('hex');
    this.pending.set(requestId, { rpcId, turnId: p.turnId, request, dynamic: method === 'item/tool/call', job });
    this.emit({
      type: 'request.opened',
      requestId,
      turnId: p.turnId,
      request,
      // Legacy autoResolutionMs is only a hint. A nonblocking request
      // belongs to the provider until serverRequest/resolved or turn end.
      autoResolutionMs:
        request.kind === 'question' &&
        request.blocking &&
        typeof p.autoResolutionMs === 'number' &&
        Number.isSafeInteger(p.autoResolutionMs) &&
        p.autoResolutionMs > 0
          ? p.autoResolutionMs
          : undefined,
      via:
        method === 'item/tool/call'
          ? p.tool === consultTool.name
            ? 'botmeld_consult'
            : 'botmeld_ask'
          : 'native',
      itemId:
        typeof p.itemId === 'string'
          ? p.itemId
          : method === 'item/tool/call' && typeof p.callId === 'string'
            ? p.callId
            : undefined,
    });
  }

  answer(id: string, answer: Answer) {
    const pending = this.pending.get(id);
    if (!pending) throw new Fault('request_expired', 409);
    const { rpcId, request, dynamic } = pending;
    if (request.kind === 'approval') {
      if (pending.job && dynamic && 'decision' in answer && request.choices.includes(answer.decision)) {
        let text = JSON.stringify({
          started: false,
          reason: 'declined',
          next: 'Do not retry. Report the blocker.',
        });
        let success = true;
        if (answer.decision === 'accept') {
          try {
            text = JSON.stringify(pending.job.accept(id));
          } catch (e) {
            if (!(e instanceof Fault)) throw e;
            success = false;
            text = e.code;
          }
        }
        if (typeof rpcId === 'function') rpcId(success, text);
        else this.wire.respond(rpcId, { success, contentItems: [{ type: 'inputText', text }] });
        this.finish(id, pending, success ? 'answered' : 'resolved');
        return;
      }
      if (request.directory && dynamic && 'decision' in answer && request.choices.includes(answer.decision)) {
        const remote = request.directory.remote;
        const text = answer.decision !== 'accept' ? 'Directory access declined. Do not retry.'
          : remote ? JSON.stringify({ authorized: true, executed: false, grantId: remote.id, nodeId: remote.nodeId,
            path: remote.path, next: remote.mode === 'delete' ? 'Call remote_files apply with this grantId, then verify receipts.' : 'Use remote_files on this path now. Verify results.' })
          : 'Directory access granted for this work.';
        if (typeof rpcId === 'function') rpcId(true,text);
        else this.wire.respond(rpcId,{success:true,contentItems:[{type:'inputText',text}]});
        this.finish(id,pending,'answered');
        return;
      }
      if (
        typeof rpcId === 'function' ||
        !('decision' in answer) ||
        !request.choices.includes(answer.decision)
      )
        throw new Fault('invalid_decision', 400);
      this.wire.respond(rpcId, { decision: answer.decision });
    } else {
      const replies = selections(request.questions, answer);
      const answers: Dict = Object.create(null);
      for (const { q, selected } of replies) answers[q.id] = { answers: selected };
      if (typeof rpcId === 'function') rpcId(true, replies[0]!.selected.join('\n'));
      else
        this.wire.respond(
          rpcId,
          dynamic
            ? { success: true, contentItems: [{ type: 'inputText', text: replies[0]!.selected.join('\n') }] }
            : { answers },
        );
    }
    this.finish(id, pending, 'answered');
  }

  private finish(id: string, entry: Pending, reason: 'answered' | 'resolved' | 'cancelled') {
    this.pending.delete(id);
    this.emit({ type: 'request.closed', requestId: id, turnId: entry.turnId, reason });
  }
  resolve(rpcId: unknown, reason: 'resolved' | 'cancelled' = 'resolved') {
    if (typeof rpcId === 'string' || typeof rpcId === 'number' || typeof rpcId === 'function') {
      const key = rpcId as Origin;
      this.calls.get(key)?.controller.abort();
      this.calls.delete(key);
    }
    for (const [id, p] of this.pending) if (p.rpcId === rpcId) this.finish(id, p, reason);
  }
  cancel(turnId?: string) {
    for (const [id, call] of this.calls) {
      if (turnId !== undefined && call.turn !== turnId) continue;
      this.calls.delete(id);
      call.controller.abort();
      try {
        this.decline(id, -32800);
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
      }
    }
    for (const [id, p] of this.pending) {
      if (turnId !== undefined && p.turnId !== turnId) continue;
      this.finish(id, p, 'cancelled');
      try {
        this.decline(p.rpcId, -32800);
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
      }
    }
  }
}
