// Text conversations have a private native session per member and provider.
// Never open a personal thread, import project hooks or grant tools on this path.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, Fault, object, record, type Dict } from './common.ts';
import { planName, type EngineEvent } from './codex/events.ts';
import { Wire } from './codex/wire.ts';
import type { StopResult, inspectCodex } from './codex/session.ts';
import {
  directory,
  launchPersonal,
  nativeId,
  personalEnv,
  stamp,
  type PersonalCLI,
} from './native/personal.ts';

export type ChatProvider = 'claude' | 'antigravity';
type UsageGroup = { label: string; primary: Window; secondary: Window };
export type EngineInfo = Awaited<ReturnType<typeof inspectCodex>> & {
  groups?: UsageGroup[];
  measuredAt?: number;
};
export type ChatOptions = { root: string; claude?: PersonalCLI; antigravity?: PersonalCLI };
export type ChatBinding = { nativeId: string; model: string; accountKey: string };
type Output = (event: EngineEvent) => void;
type Window = NonNullable<Awaited<ReturnType<typeof inspectCodex>>['quota']>['primary'];
type Params = { model?: string; effort?: string; saved?: ChatBinding };
type Child = ReturnType<typeof launchPersonal>;

const agent = `---
name: botmeld-chat
description: Private text conversation
mainAgent: true
subagent: false
tools: []
excludeDefaultComponents: true
---
Answer the user's questions in their language. Text only. No tools or workspace access.
`;

function workspace(root: string, provider: ChatProvider) {
  const cwd = join(root, provider);
  for (const path of [
    root,
    cwd,
    ...(provider === 'antigravity' ? [join(cwd, '.agents'), join(cwd, '.agents/agents')] : []),
  ]) {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    directory(path);
    const info = lstatSync(path);
    if (info.uid !== process.getuid!() || info.mode & 0o077) throw new Fault('native_unverified');
  }
  if (provider === 'antigravity') {
    const path = join(cwd, '.agents/agents/botmeld-chat.md');
    if (!existsSync(path)) writeFileSync(path, agent, { mode: 0o600, flag: 'wx' });
    if (
      !stamp(path, true) ||
      readFileSync(path, 'utf8') !== agent ||
      existsSync(join(cwd, '.agents/hooks.json'))
    )
      throw new Fault('native_unverified');
  }
  return cwd;
}

export function claudeQuota(data: unknown) {
  if (!record(data) || !record(data.unifiedWindows)) return null;
  const window = (v: unknown, minutes: number): Window => {
    if (!record(v) || typeof v.utilization !== 'number' || !(v.utilization >= 0 && v.utilization <= 1))
      return null;
    return {
      minutes,
      remainingPercent: Math.round((1 - v.utilization) * 10000) / 100,
      resetsAt:
        typeof v.resetsAt === 'number' &&
        Number.isSafeInteger(v.resetsAt) &&
        v.resetsAt > 0 &&
        v.resetsAt < 253402300800
          ? v.resetsAt
          : undefined,
    };
  };
  const primary = window(data.unifiedWindows.five_hour, 300);
  const secondary = window(data.unifiedWindows.seven_day, 10080);
  return primary || secondary ? { primary, secondary } : null;
}

// ACP usage_update is context occupancy. The CLI's built-in /usage
// command separately exposes the account limits, grouped by model family.
export function agyGroups(data: unknown): UsageGroup[] {
  if (
    !record(data) ||
    !record(data.command) ||
    data.command.name !== 'usage' ||
    !record(data.command.data) ||
    !Array.isArray(data.command.data.groups)
  )
    return [];
  const result: UsageGroup[] = [];
  for (const g of data.command.data.groups.slice(0, 16)) {
    if (!record(g) || !Array.isArray(g.buckets)) continue;
    const label = planName(g.name);
    if (!label) continue;
    const group: UsageGroup = { label, primary: null, secondary: null };
    for (const b of g.buckets) {
      if (!record(b) || (b.window !== '5h' && b.window !== 'weekly')) continue;
      const left = b.remaining_fraction;
      if (typeof left !== 'number' || !(left >= 0 && left <= 1)) continue;
      const at = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN;
      group[b.window === '5h' ? 'primary' : 'secondary'] = {
        minutes: b.window === '5h' ? 300 : 10080,
        remainingPercent: Math.round(left * 10000) / 100,
        resetsAt: Number.isFinite(at) && at > 0 ? Math.floor(at / 1000) : undefined,
      };
    }
    if (group.primary || group.secondary) result.push(group);
  }
  return result;
}

export async function agyUsage(options: ChatOptions, account: string) {
  const cli = options.antigravity ?? {};
  const env = personalEnv(cli);
  const cwd = workspace(options.root, 'antigravity');
  const scope = join(env.XDG_CONFIG_HOME || join(env.HOME!, '.config'), 'antigravity/credential-user-scope');
  const matches = () => digest([directory(cwd), stamp(scope, true)]) === account;
  if (!matches() || existsSync(join(env.HOME!, '.gemini/config/hooks.json'))) return [];
  try {
    const { stdout } = await promisify(execFile)(
      cli.bin ?? 'agy',
      ['-p', '/usage', '--output-format', 'json', '--agent', 'botmeld-chat', '--sandbox'],
      { env, cwd, timeout: 12000, maxBuffer: 512 * 1024 },
    );
    return matches() ? agyGroups(JSON.parse(stdout)) : [];
  } catch {
    // Absence of a metering API doesn't disable a verified chat session.
    return [];
  }
}

function model(id: unknown, name: unknown, defaultId: unknown, levels?: unknown): EngineInfo['models'] {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(id)) return [];
  return [
    {
      id,
      name: typeof name === 'string' ? name.slice(0, 120) : id,
      isDefault: id === defaultId,
      efforts: Array.isArray(levels)
        ? levels.filter((x) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(x))
        : [],
    },
  ];
}

type Turn = {
  id: string;
  clientId: string;
  text: string;
  observed: boolean;
  stopping: boolean;
  done: ReturnType<typeof Promise.withResolvers<boolean>>;
};

export class ChatSession {
  readonly sharing = undefined;
  readonly needsTerminalCheck = false;
  readonly dynamicToolNames: string[] = [];
  readonly provider: ChatProvider;
  private readonly proc: Child;
  private readonly emit: Output;
  private wire?: Wire;
  private running?: Turn;
  private closed = false;
  private closing?: Promise<boolean>;
  private ready = false;
  threadId: string = randomUUID();
  accountKey = '';
  model = '';
  info: EngineInfo = { signedIn: false, models: [], quota: null, quotaError: undefined };

  private constructor(provider: ChatProvider, proc: Child, emit: Output) {
    this.provider = provider;
    this.proc = proc;
    this.emit = emit;
  }

  static async open(
    options: ChatOptions,
    provider: ChatProvider,
    params: Params,
    emit: Output,
    probe = false,
  ) {
    const cwd = workspace(options.root, provider);
    const cli = options[provider] ?? {};
    const env = personalEnv(cli);
    const id = params.saved?.nativeId ?? randomUUID();
    if (!nativeId.test(id)) throw new Fault('wrong_thread');
    const claude = provider === 'claude';
    if (!claude && existsSync(join(env.HOME!, '.gemini/config/hooks.json')))
      throw new Fault('native_unverified');
    const args = claude
      ? [
          '-p',
          '--verbose',
          '--restricted',
          '--safe-mode',
          '--strict-mcp-config',
          '--tools',
          '',
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--include-partial-messages',
          '--replay-user-messages',
          ...(probe ? ['--no-session-persistence'] : [params.saved ? '--resume' : '--session-id', id]),
          ...(params.model ? ['--model', params.model] : []),
          ...(params.effort ? ['--effort', params.effort] : []),
        ]
      : [
          'acp',
          '--stdio',
          '--process-per-session',
          '--agent',
          'botmeld-chat',
          '--sandbox',
          '--disable-telemetry',
        ];
    const proc = launchPersonal(cli.bin ?? (claude ? 'claude' : 'agy'), args, cwd, env);
    const session = new ChatSession(provider, proc, emit);
    session.threadId = id;
    try {
      if (claude) await session.initializeClaude(params);
      else await session.initializeAgy(cwd, env, params);
      if (params.saved && session.accountKey !== params.saved.accountKey) throw new Fault('profile_changed');
      if (params.model && !session.info.models.some((m) => m.id === params.model))
        throw new Fault('unknown_model');
      if (!session.info.signedIn && !probe) throw new Fault('login_required', 409);
      session.ready = true;
      return session;
    } catch (e) {
      await session.close();
      throw e;
    }
  }

  private async initializeAgy(cwd: string, env: NodeJS.ProcessEnv, params: Params) {
    const wire: Wire = new Wire(
      this.proc,
      (method, value, id) => {
        if (id !== undefined) {
          wire.decline(id);
          return;
        }
        if (
          method !== 'session/update' ||
          !record(value) ||
          value.sessionId !== this.threadId ||
          !record(value.update) ||
          !this.running
        )
          return;
        const update = value.update;
        if (
          update.sessionUpdate === 'agent_message_chunk' &&
          record(update.content) &&
          update.content.type === 'text'
        )
          this.chunk(update.content.text);
      },
      () => this.lost(),
      4 * 1024 * 1024,
      true,
    );
    this.wire = wire;
    const init = object(await wire.request('initialize', { protocolVersion: 1, clientCapabilities: {} }));
    if (init.protocolVersion !== 1 || object(init.agentInfo).name !== 'Antigravity ACP Server')
      throw new Fault('native_unsupported');
    const scope = join(
      env.XDG_CONFIG_HOME || join(env.HOME!, '.config'),
      'antigravity/credential-user-scope',
    );
    if (!existsSync(scope)) throw new Fault('login_required', 409);
    this.accountKey = digest([directory(cwd), stamp(scope, true)]);
    if (params.saved && this.accountKey !== params.saved.accountKey) throw new Fault('profile_changed');
    const result = object(
      await wire.request(params.saved ? 'session/load' : 'session/new', {
        cwd,
        mcpServers: [],
        ...(params.saved && { sessionId: this.threadId }),
      }),
    );
    if (
      typeof result.sessionId !== 'string' ||
      !nativeId.test(result.sessionId) ||
      (params.saved && result.sessionId !== this.threadId)
    )
      throw new Fault('wrong_thread');
    this.threadId = result.sessionId;
    const models = object(result.models);
    const tier = record(result._meta) && record(result._meta.antigravity) && result._meta.antigravity.tier;
    const available = Array.isArray(models.availableModels)
      ? models.availableModels.flatMap((m) =>
          record(m) ? model(m.modelId, m.name, models.currentModelId) : [],
        )
      : [];
    this.info = {
      ...this.info,
      signedIn: true,
      models: available,
      plan: record(tier) ? planName(tier.name) : undefined,
    };
    this.model = params.model ?? String(models.currentModelId);
    if (
      params.model &&
      params.model !== models.currentModelId &&
      available.some((m) => m.id === params.model)
    ) {
      // availableModels IDs already encode effort. The model config option
      // takes a different, family-only ID and silently drops that selection.
      await wire.request('session/set_model', { sessionId: this.threadId, modelId: params.model });
    }
  }

  private async initializeClaude(params: Params) {
    const init = Promise.withResolvers<Dict>();
    const request_id = randomUUID();
    const failure = () => {
      init.reject(new Fault('engine_disconnected'));
      this.lost();
    };
    const proc = this.proc;
    proc.on('error', failure);
    proc.once('close', failure);
    proc.stdin.on('error', failure);
    proc.stdout.on('error', failure);
    proc.stderr.on('error', failure);
    let buffer = '';
    proc.stdout.setEncoding('utf8').on('data', (part: string) => {
      if (this.closed) return;
      buffer += part;
      if (buffer.length > 4 * 1024 * 1024) return failure();
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      try {
        for (const line of lines) {
          if (!line.trim()) continue;
          const d = object(JSON.parse(line));
          if (d.type === 'control_response' && record(d.response) && d.response.request_id === request_id)
            init.resolve(object(d.response.response));
          else this.claudeFrame(d);
        }
      } catch {
        failure();
      }
    });
    const timer = setTimeout(() => init.reject(new Fault('engine_timeout')), 20000);
    try {
      this.write({ type: 'control_request', request_id, request: { subtype: 'initialize' } });
      const reply = await init.promise;
      const account = object(reply.account);
      if (reply.pid !== proc.pid || reply.session_state !== 'idle') throw new Fault('native_unverified');
      this.accountKey = digest([account.apiProvider, account.email, account.organization]);
      const available = Array.isArray(reply.models)
        ? reply.models.flatMap((m) =>
            record(m) ? model(m.value, m.displayName, 'default', m.supportedEffortLevels) : [],
          )
        : [];
      this.model = params.model ?? 'default';
      this.info = {
        ...this.info,
        signedIn: typeof account.email === 'string' && !!account.email,
        models: available,
        plan: planName(account.subscriptionType),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private write(frame: Dict) {
    this.proc.stdin.write(JSON.stringify(frame) + '\n');
  }

  private claudeFrame(d: Dict) {
    const current = this.running;
    if (d.type === 'control_request') throw new Fault('native_unsupported');
    if (!current || d.parent_tool_use_id) return;
    if (d.session_id !== undefined && d.session_id !== this.threadId) throw new Fault('wrong_thread');
    if (d.session_id !== this.threadId) return;
    if (d.type === 'system' && d.subtype === 'init' && Array.isArray(d.tools) && d.tools.length)
      throw new Fault('native_policy_mismatch');
    if (d.type === 'user' && d.uuid === current.id && d.isReplay === true) this.ack(current);
    if (
      d.type === 'stream_event' &&
      record(d.event) &&
      record(d.event.delta) &&
      d.event.delta.type === 'text_delta'
    )
      this.chunk(d.event.delta.text);
    if (d.type === 'rate_limit_event') {
      const quota = claudeQuota(d.rate_limit_info);
      if (quota) this.emit({ type: 'quota.updated', limits: quota });
    }
    if (d.type === 'result') {
      if (d.user_message_uuid !== current.id) throw new Fault('wrong_turn');
      if (!current.text && !d.is_error) this.chunk(d.result);
      this.complete(
        current,
        d.terminal_reason === 'completed' && !d.is_error
          ? 'completed'
          : d.terminal_reason === 'aborted_streaming'
            ? 'interrupted'
            : 'failed',
      );
    }
  }

  private ack(turn: Turn) {
    if (turn.observed) return;
    turn.observed = true;
    this.emit({ type: 'input.observed', turnId: turn.id, clientId: turn.clientId, itemId: turn.id });
  }
  private chunk(delta: unknown) {
    const turn = this.running;
    if (!turn || turn.stopping || typeof delta !== 'string' || !delta) return;
    if (turn.text.length + delta.length > 1024 * 1024) throw new Fault('frame_too_large');
    this.ack(turn);
    turn.text += delta;
    this.emit({ type: 'message.delta', turnId: turn.id, itemId: turn.id, text: delta });
  }
  private complete(turn: Turn, status: 'completed' | 'interrupted' | 'failed') {
    if (this.running !== turn || this.closed) return;
    if (status === 'completed') this.ack(turn);
    if (turn.text)
      this.emit({
        type: 'message.completed',
        turnId: turn.id,
        itemId: turn.id,
        text: turn.text,
        phase: 'final_answer',
      });
    this.running = undefined;
    turn.done.resolve(status !== 'failed');
    this.emit({ type: 'turn.completed', turnId: turn.id, status });
  }
  private lost() {
    if (this.closed) return;
    this.running?.done.resolve(false);
    if (this.ready) this.emit({ type: 'engine.failed', code: 'engine_disconnected' });
    void this.close();
  }

  get activeTurn() {
    return this.running?.id;
  }
  get busy() {
    return !!this.running;
  }
  get stopped() {
    return this.closed;
  }
  async idleCheck() {
    return this.busy ? ('busy' as const) : ('clear' as const);
  }
  async send(input: () => { text: string; clientUserMessageId: string }) {
    if (this.closed || !this.proc.stdin.writable) throw new Fault('engine_closed');
    if (this.running) throw new Fault('turn_in_progress');
    const { text, clientUserMessageId } = input();
    const turn: Turn = {
      id: randomUUID(),
      clientId: clientUserMessageId,
      text: '',
      observed: false,
      stopping: false,
      done: Promise.withResolvers<boolean>(),
    };
    this.running = turn;
    if (this.wire) {
      void this.wire
        .request('session/prompt', { sessionId: this.threadId, prompt: [{ type: 'text', text }] }, 600000)
        .then((raw) => {
          const reason = object(raw).stopReason;
          this.complete(
            turn,
            reason === 'end_turn' ? 'completed' : reason === 'cancelled' ? 'interrupted' : 'failed',
          );
        })
        .catch(() => this.lost());
    } else this.write({ type: 'user', uuid: turn.id, message: { role: 'user', content: text } });
    this.emit({ type: 'turn.started', turnId: turn.id });
    return turn.id;
  }
  async steer(): Promise<never> {
    throw new Fault('unsupported_method', 409);
  }
  async checkSteer() {
    throw new Fault('unsupported_method', 409);
  }
  async intent(): Promise<never> {
    throw new Fault('unsupported_method', 409);
  }
  answer(): never {
    throw new Fault('request_expired', 409);
  }
  async interrupt(turnId: string): Promise<StopResult> {
    const turn = this.running;
    if (!turn || turn.id !== turnId || turn.stopping) throw new Fault('stale_turn', 409);
    turn.stopping = true;
    let timer: NodeJS.Timeout | undefined;
    let confirmed = false;
    try {
      if (this.wire) this.wire.notify('session/cancel', { sessionId: this.threadId });
      else
        this.write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
      confirmed = await Promise.race([
        turn.done.promise,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 5000);
        }),
      ]);
    } catch {
      // Closing this connection cannot establish whether a remote turn stopped.
    } finally {
      clearTimeout(timer);
    }
    const exited = await this.close();
    return {
      model: confirmed ? 'interrupted' : 'unknown',
      localProcesses: exited ? 'exited' : 'unknown',
      effects: 'none',
    };
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    const proc = this.proc;
    this.closing = new Promise<boolean>((resolve) => {
      if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return resolve(true);
      const term = setTimeout(() => proc.kill('SIGTERM'), 2200);
      const timeout = setTimeout(() => resolve(false), 5000);
      proc.once('close', () => {
        clearTimeout(term);
        clearTimeout(timeout);
        resolve(true);
      });
      this.wire?.end();
      proc.stdin.end();
    });
    return this.closing;
  }
}
