// Each member owns a separate binding per provider. Only explicitly managed
// sessions receive workspace tools. Discovery and quick chats remain isolated.
import { claudeContext, compactSilenceMs, type ContextReading, type CompactResult } from './context-policy.ts';
import { claudeAdvanced, watchClaudeBoundary } from './native/claude.ts';
import { compactAgy } from './native/agy-compact.ts';
import { PromptMeter } from './usage-meter.ts';
import type { InlineImage } from './materials.ts';
import { intentPolicy, parseIntent, type Intent } from './codex/intent.ts';
import { Host } from './codex/host.ts';
import { ResumeTools } from './codex/resume-tools.ts';
import { ManagedTools, type Managed } from './managed-tools.ts';
import type { Answer } from './codex/events.ts';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, Fault, object, record, type Dict } from './common.ts';
import { planName, type EngineEvent } from './codex/events.ts';
import { Wire } from './codex/wire.ts';
import type { StopResult, inspectCodex } from './codex/session.ts';
import { directory, nativeId, personalEnv, stamp, type PersonalCLI } from './native/personal.ts';

export type ChatProvider = 'claude' | 'antigravity';
type UsageGroup = { label: string; primary: Window; secondary: Window };
export type EngineInfo = Awaited<ReturnType<typeof inspectCodex>> & {
  groups?: UsageGroup[];
  measuredAt?: number;
};
export type ChatOptions = {
  root: string;
  claude?: PersonalCLI;
  antigravity?: PersonalCLI;
  antigravityWorkspaceResume?: boolean;
};
export type ChatBinding = {
  profileHash?: string;
  ephemeral?: true;
  workspace?: string;
  legacyCwd?: true;
  nativeId: string;
  model: string;
  accountKey: string;
};
type Output = (event: EngineEvent) => void;
type Window = NonNullable<Awaited<ReturnType<typeof inspectCodex>>['quota']>['primary'];
type Params = { nativeWindow?:number; ephemeral?: boolean; intent?: true | string; managed?: Managed; model?: string; effort?: string; saved?: ChatBinding; rotatingFrom?: ChatBinding };
type Child = Host['child'];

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

export function acpOnce(options: unknown[]) {
  for (const option of options) {
    if (record(option) && option.kind === 'allow_once' &&
        typeof option.optionId === 'string' && option.optionId.trim()) return option.optionId;
  }
}

// AGY 1.6 reports MCP calls as execute. Distinguish them by structured
// provider fields only, never a human-readable title containing a tool name.
// ManagedTools then checks the live catalog; the relay authorizes the actual
// arguments once more against the session and turn.
export function acpToolName(call: Dict) {
  const kind = String(call.kind);
  if (kind !== 'execute' && kind !== 'other') return kind.startsWith('mcp') ? 'unknown' : kind;
  const raw = call.rawInput;
  if (call.name === 'call_mcp_tool' && record(raw) && isDeepStrictEqual(raw, call.args) &&
      raw.ServerName === 'botmeld' && typeof raw.ToolName === 'string' &&
      Object.keys(raw).every(k => ['Arguments', 'ServerName', 'ToolName'].includes(k)) &&
      (record(raw.Arguments) || typeof raw.Arguments === 'string'))
    return 'mcp_botmeld_' + raw.ToolName;
  // Older AGY versions used kind=other without a tool name. Never map an
  // execute request, conflicting metadata or a raw command via this path.
  if (kind === 'other' && call.name === undefined && call.args === undefined &&
      typeof call.title === 'string' && /^Run mcp_botmeld_[a-z0-9_]+$/.test(call.title) &&
      (!raw || (record(raw) && !('CommandLine' in raw || 'ServerName' in raw || 'ToolName' in raw))))
    return call.title.slice(4);
  return kind;
}

function agyProfile(root: string, work: Managed) {
  const tools = ['read_file'];
  if (work.policy.write) tools.push('write_file', 'edit_file');
  if (work.approvals) tools.push('run_command');
  const name = 'botmeld-work-' + tools.length;
  const path = join(root, '.agents/agents', name + '.md');
  const source = [
    '---',
    'name: ' + name,
    'description: Managed BotMeld workspace',
    'mainAgent: true',
    'subagent: false',
    'tools: ' + JSON.stringify(tools),
    'excludeDefaultComponents: true',
    '---',
    'Use the assigned workspace only. Use absolute paths. Use the provided BotMeld MCP tools for collaboration.',
  ].join('\n');
  if (!existsSync(path)) writeFileSync(path, source, { flag: 'wx', mode: 0o600 });
  if (!stamp(path, true) || readFileSync(path, 'utf8') !== source) throw new Fault('native_unverified');
  return name;
}
// get_usage reports used percentages and ISO timestamps. Stream events
// report fractions and epoch seconds, including when utilization equals 1.
export function claudeQuota(data: unknown, source: 'event' | 'get_usage' = 'event') {
  if (!record(data)) return null;
  const probe = source === 'get_usage';
  const windows = probe
    ? data.rate_limits_available === true && data.rate_limits
    : data.unifiedWindows;
  const read = (key: string) => (record(windows) ? windows[key] : undefined) ??
    (!probe && data.rateLimitType === key ? data : undefined);
  const window = (v: unknown, minutes: number): Window => {
    if (!record(v) || typeof v.utilization !== 'number' ||
        !(v.utilization >= 0 && v.utilization <= (probe ? 100 : 1)))
      return null;
    const at = probe
      ? typeof v.resets_at === 'string' ? Math.floor(Date.parse(v.resets_at) / 1000) : undefined
      : v.resetsAt;
    return {
      minutes,
      remainingPercent: Math.round((100 - v.utilization * (probe ? 1 : 100)) * 100) / 100,
      resetsAt: typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at < 253402300800
        ? at : undefined,
    };
  };
  const primary = window(read('five_hour'), 300);
  const secondary = window(read('seven_day'), 10080);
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

// Never copy provider text or a provider-supplied URL into the public journal.
function verificationError(frame: Dict) {
  if (frame.error === 'verification_required') return true;
  const text = frame.result;
  return frame.is_error === true && typeof text === 'string' &&
    text.startsWith("API Error: Your account can't receive replies from Claude right now.") &&
    text.includes('Anthropic Verification Portal');
}

// Only resolve the organization on explicit request, using the same identity as initializeClaude.
export async function verificationOrg(cli: PersonalCLI, binding: ChatBinding) {
  const env = personalEnv(cli);
  let auth: Dict;
  try {
    const { stdout } = await promisify(execFile)(cli.bin ?? 'claude', ['auth', 'status', '--json'],
      { cwd: env.HOME, env, timeout: 10000, maxBuffer: 65536 });
    auth = object(JSON.parse(stdout));
  } catch {
    throw new Fault('native_unverified', 409);
  }
  if (auth.loggedIn !== true || !auth.email ||
      digest([auth.apiProvider, auth.email, auth.orgName]) !== binding.accountKey)
    throw new Fault('profile_changed', 409);
  if (typeof auth.orgId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(auth.orgId))
    throw new Fault('native_unverified', 409);
  return auth.orgId;
}

// ACP may stream this provider diagnostic as an ordinary end_turn. Hold only
// its short, leading warning prefix; prose containing it still streams normally.
const quotaBanner = /^⚠\uFE0F?\s*Individual quota reached\. Please upgrade your subscription to increase your limits\.(?: Resets in (?:\d+[dhms]\s*)+\.?)?$/;

type Turn = {
  heldWarning?: boolean;
  verification?: boolean;
  activity?: boolean;
  id: string;
  clientId: string;
  text: string;
  observed: boolean;
  // A Claude result can cover several user inputs or race an input still
  // in stdin. Keep those identities private to this native invocation.
  steers: Map<string, { clientId: string; observed: boolean; followup?: true }>;
  continuation?: NodeJS.Timeout;
  receiptTimeoutMs?: number;
  outputId: string;
  humanInput: boolean;
  observedModel?: string;
  stopping: boolean;
  done: ReturnType<typeof Promise.withResolvers<boolean>>;
};

export class ChatSession {
  readonly sharing = undefined;
  readonly needsTerminalCheck = false;
  readonly dynamicToolNames: string[] = [];
  readonly provider: ChatProvider;
  private readonly options: ChatOptions;
  private readonly proc: Child;
  private readonly host: Host;
  private tools?: ManagedTools;
  private bridge?: ResumeTools;
  private allowed?: string[];
  private readonly emit: Output;
  private wire?: Wire;
  private running?: Turn;
  private usageRequest?: { id: string; finish: (quota: EngineInfo['quota']) => void };
  private usageProbe = false;
  private contextRequest?: { id: string; finish: (reading?: ContextReading) => void };
  private compactCommand?: boolean;
  onCompactChange?: (available: boolean) => void;
  private claudeJournal?: { config: string; cwd: string };
  private maintenance?: {
    id: string;
    boundary?: boolean;
    progress?: () => void;
    reading?: ContextReading;
    finish: (confirmed: boolean) => void;
  };
  private nativeCompact?: string;
  private cacheMinutes?: number;
  private acpReading?: ContextReading;
  private agyLogin?: string;
  private meter = new PromptMeter();
  private closed = false;
  private closing?: Promise<boolean>;
  private ready = false;
  private confirmedToolFree = false;
  private imageInput = false;
  threadId: string = randomUUID();
  accountKey = '';
  model = '';
  info: EngineInfo = { signedIn: false, models: [], quota: null, quotaError: undefined };

  private constructor(provider: ChatProvider, host: Host, emit: Output, options: ChatOptions) {
    this.options = options;
    this.provider = provider;
    this.host = host;
    this.proc = host.child;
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
    if ((probe && params.saved) || (params.intent && (!probe || !claude || params.managed)))
      throw new Fault('native_unverified');
    if (!claude && existsSync(join(env.HOME!, '.gemini/config/hooks.json')))
      throw new Fault('native_unverified');
    const work = params.managed;
    if (!claude && work && params.nativeWindow)
      env.AGY_CLI_AUTO_COMPACT_OVERRIDE = String(params.nativeWindow);
    // Transient Workers still go through login, policy, MCP and model checks.
    // The probe path is unrelated and cannot resume managed state.
    if (params.saved?.ephemeral || (params.ephemeral && (!claude || !work || work.policy.write || params.saved || probe)))
      throw new Fault('native_unverified');
    if (work && params.saved?.workspace && digest(directory(work.cwd)) !== params.saved.workspace)
      throw new Fault('native_changed', 409);
    const legacy = !!params.saved && (!params.saved.workspace || params.saved.legacyCwd);
    const allowed = [
      'Read',
      'Glob',
      'Grep',
      ...(work?.policy.write ? ['Edit', 'Write'] : []),
      ...(work?.approvals ? ['Bash'] : []),
      ...(work?.policy.web ? ['WebSearch'] : []),
      ...(work?.policy.subagents ? ['Agent'] : []),
    ];
    const args = claude
      ? [
          '-p',
          '--verbose',
          '--restricted',
          '--strict-mcp-config',
          ...(work && params.nativeWindow ? ['--settings', JSON.stringify({autoCompactWindow:params.nativeWindow})] : []),
          ...(work
            ? [
                '--tools',
                allowed.join(','),
                '--permission-prompt-tool',
                'stdio',
                '--permission-mode',
                'default',
                '--mcp-config',
                JSON.stringify({ mcpServers: { botmeld: { type: 'sdk', name: 'botmeld' } } }),
                ...(legacy ? ['--add-dir', work.cwd] : []),
              ]
            : ['--safe-mode', '--tools', '']),
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--include-partial-messages',
          '--replay-user-messages',
          ...(probe && !work && !params.intent ? [] : [params.saved ? '--resume' : '--session-id', id]),
          ...(probe || params.ephemeral ? ['--no-session-persistence'] : []),
          ...(params.intent ? [
            '--system-prompt',
            typeof params.intent === 'string' ? params.intent : intentPolicy + '\nReturn only one JSON object with keys "action" (search, handoff, none) and "subject" (string).',
          ] : []),
          ...(params.model ? ['--model', params.model] : []),
          ...(params.effort ? ['--effort', params.effort] : []),
        ]
      : [
          'acp',
          '--stdio',
          '--process-per-session',
          '--agent',
          work ? agyProfile(cwd, work) : 'botmeld-chat',
          '--sandbox',
          '--disable-telemetry',
        ];
    const launchCwd = claude && work && !legacy ? work.cwd : cwd;
    const host = new Host({
      bin: cli.bin ?? (claude ? 'claude' : 'agy'),
      args,
      cwd: launchCwd,
      env,
    });
    const session = new ChatSession(provider, host, emit, options);
    if (work) {
      session.allowed = allowed.includes('Agent') ? [...allowed, 'Task'] : allowed;
      session.tools = new ManagedTools(
        work,
        () =>
          session.running && !session.running.stopping && !session.closed ? session.running.id : undefined,
        emit,
      );
    }
    session.threadId = id;
    try {
      if (claude) {
        await session.initializeClaude(params);
        if (!params.ephemeral && !probe) {
          const config = env.CLAUDE_CONFIG_DIR || join(env.HOME!, '.claude');
          session.claudeJournal = { config, cwd: launchCwd };
        }
        session.usageProbe = probe && !params.intent && !work && session.info.signedIn;
      }
      else await session.initializeAgy(cwd, env, params);
      if (params.saved && session.accountKey !== params.saved.accountKey) throw new Fault('profile_changed');
      if (params.model && !session.info.models.some((m) => m.id === params.model))
        throw new Fault('unknown_model');
      if (params.effort && !session.info.models.find((m) => m.id === params.model)?.efforts.includes(params.effort))
        throw new Fault('unsupported_effort', 409);
      if (!session.info.signedIn && !probe) throw new Fault('login_required', 409);
      session.ready = true;
      return session;
    } catch (e) {
      await session.close();
      throw e;
    }
  }

  private async initializeAgy(cwd: string, env: NodeJS.ProcessEnv, params: Params) {
    // ACP can announce commands before session/new returns the authoritative ID.
    let opening: Map<string, boolean> | undefined = new Map();
    const wire: Wire = new Wire(
      this.proc,
      (method, value, id) => {
        if (id !== undefined) {
          if (
            method === 'session/request_permission' &&
            record(value) &&
            value.sessionId === this.threadId &&
            this.tools &&
            this.running &&
            record(value.toolCall) &&
            Array.isArray(value.options)
          ) {
            const tc = value.toolCall;
            const once = acpOnce(value.options);
            // Never present a one-time approval that the provider cannot apply.
            if (!once) {
              wire.decline(id, -32602, 'No allow_once option for this operation. Request a one-time decision.');
              return;
            }
            const name = acpToolName(tc);
            const turn = this.running;
            this.ack(turn);
            wire.activity('session/prompt');
            this.tools.permission(id, name, record(tc.rawInput) ? tc.rawInput : {}, (ok, reason) => {
              if (!this.closed && this.running === turn) {
                wire.activity('session/prompt');
                if (reason) return wire.decline(id, -32602, reason);
                wire.respond(id, {
                  outcome:
                    ok
                      ? { outcome: 'selected', optionId: once }
                      : { outcome: 'cancelled' },
                });
              }
            }, tc.locations);
            return;
          }
          wire.decline(id);
          return;
        }
        if (method !== 'session/update' || !record(value) || !record(value.update)) return;
        const update = value.update;
        if (update.sessionUpdate === 'available_commands_update') {
          if (this.closed || typeof value.sessionId !== 'string' || !Array.isArray(update.availableCommands)) return;
          const available = update.availableCommands.some((c) => record(c) && c.name === 'compact');
          if (opening) opening.set(value.sessionId, available);
          else if (value.sessionId === this.threadId && this.compactCommand !== available) {
            this.compactCommand = available;
            this.onCompactChange?.(available);
          }
          return;
        }
        if (value.sessionId !== this.threadId) return;
        if (
          update.sessionUpdate === 'usage_update' &&
          Number.isSafeInteger(update.used) &&
          Number.isSafeInteger(update.size) &&
          Number(update.used) > 0 &&
          Number(update.size) >= Number(update.used)
        ) {
          if ((this.running || this.maintenance) &&
              (this.acpReading?.contextTokens !== update.used || this.acpReading?.capacity !== update.size))
            wire.activity('session/prompt');
          this.acpReading = { contextTokens: Number(update.used), capacity: Number(update.size) };
          if (this.maintenance) this.maintenance.reading = this.acpReading;
        }
        if ((this.running || this.maintenance) &&
            ['agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update'].includes(String(update.sessionUpdate)))
          wire.activity('session/prompt');
        if (!this.running) return;
        if (update.sessionUpdate === 'usage_update' && record(update._meta) && record(update._meta.antigravity)) {
          const sample = this.meter.acp(update._meta.antigravity.turnUsage);
          if (sample) this.emit({
            type: 'usage.sample', turnId: this.running.id, sample,
            acpSource: this.tools?.reportOnly ? undefined : 'acp_update',
          });
        }
        // ACP's live meter is distinct from cumulative billing or quota.
        if (update.sessionUpdate === 'usage_update' && typeof update.used === 'number' &&
            typeof update.size === 'number' && Number.isSafeInteger(update.used) && update.used >= 0 &&
            Number.isSafeInteger(update.size) && update.size > 0 && update.used <= update.size) {
          this.emit({type:'usage.updated', turnId:this.running.id, contextTokens:update.used,capacity:update.size});
        }
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          this.ack(this.running);
          const name = update.kind && acpToolName(update).replace(/^mcp_botmeld_/, '');
          this.tools?.activity(update.toolCallId, name, update.status, update.rawInput, update.rawOutput ?? update.content);
          this.host.capture();
        }
        if (
          update.sessionUpdate === 'agent_message_chunk' &&
          record(update.content) &&
          update.content.type === 'text'
        )
          this.chunk(update.content.text);
      },
      () => this.lost(),
      26 * 1024 * 1024,
      true,
    );
    this.wire = wire;
    const init = object(await wire.request('initialize', { protocolVersion: 1, clientCapabilities: {} }));
    if (init.protocolVersion !== 1 || object(init.agentInfo).name !== 'Antigravity ACP Server')
      throw new Fault('native_unsupported');
    this.imageInput = record(init.agentCapabilities) && record(init.agentCapabilities.promptCapabilities) &&
      init.agentCapabilities.promptCapabilities.image === true;
    const scope = join(
      env.XDG_CONFIG_HOME || join(env.HOME!, '.config'),
      'antigravity/credential-user-scope',
    );
    if (!existsSync(scope)) throw new Fault('login_required', 409);
    const login = digest([directory(cwd), stamp(scope, true)]);
    this.agyLogin = login;
    this.accountKey = login;
    const previous = params.saved ?? params.rotatingFrom;
    if (previous && previous.accountKey !== login) {
      const project = this.tools?.config.cwd;
      if (!this.options.antigravityWorkspaceResume || !project || previous.legacyCwd ||
          previous.workspace !== digest(directory(project)))
        throw new Fault('profile_changed', 409);
      // ACP may return unrelated projects even when cwd was supplied. Check
      // the returned pair before attaching any tools or sending instructions.
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (;;) {
        const page = object(await wire.request('session/list', { cwd: project, cursor }));
        if (!Array.isArray(page.sessions)) throw new Fault('native_unsupported', 409);
        const found = page.sessions.find(row => record(row) && row.sessionId === previous.nativeId);
        if (found) {
          if (found.cwd !== project) throw new Fault('native_changed', 409);
          break;
        }
        if (typeof page.nextCursor !== 'string' || !page.nextCursor || seen.has(page.nextCursor))
          throw new Fault('native_not_found', 404);
        cursor = page.nextCursor;
        seen.add(cursor);
      }
      // Keep the original namespace for history, handoffs and delivery receipts.
      // Probes have no previous binding and always report the live login.
      this.accountKey = previous.accountKey;
    }
    const mcpServers = [];
    const tools = this.tools;
    if (tools) {
      this.bridge = new ResumeTools(
        this.host,
        this.threadId,
        tools.catalog,
        tools.requests,
        () => (!this.running?.stopping ? this.activeTurn : undefined),
        () => this.lost(),
      );
      mcpServers.push(
        await this.bridge.acpConfig((name, args, reply) => {
          if (this.running) this.ack(this.running);
          wire.activity('session/prompt');
          tools.call(name, args, reply);
        }),
      );
    }
    const result = object(
      await wire.request(params.saved ? 'session/load' : 'session/new', {
        cwd: tools?.config.cwd ?? cwd,
        mcpServers,
        ...(tools && { _meta: { antigravity: { systemPrompt: { append: tools.config.instructions } } } }),
        ...(params.saved && { sessionId: this.threadId }),
      }),
    );
    if (
      typeof result.sessionId !== 'string' ||
      !nativeId.test(result.sessionId) ||
      (params.saved && result.sessionId !== this.threadId)
    )
      throw new Fault('wrong_thread');
    if (previous && previous.accountKey !== login &&
        (login !== digest([directory(cwd), stamp(scope, true)]) ||
         previous.workspace !== digest(directory(this.tools!.config.cwd))))
      throw new Fault('native_changed', 409);
    this.threadId = result.sessionId;
    this.compactCommand = opening.get(this.threadId);
    opening = undefined;
    if (this.bridge && !this.bridge.connected) throw new Fault('resume_tools_unavailable', 409);
    if (tools) {
      const mode = Array.isArray(result.configOptions) && result.configOptions.find((o) => o.id === 'mode');
      if (mode?.currentValue !== 'default') {
        const changed = object(
          await wire.request('session/set_config_option', {
            sessionId: this.threadId,
            configId: 'mode',
            value: 'default',
          }),
        );
        if (
          !Array.isArray(changed.configOptions) ||
          !changed.configOptions.some((o) => o.id === 'mode' && o.currentValue === 'default')
        )
          throw new Fault('native_policy_mismatch');
      }
    }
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

  // Only the short-lived, tool-free inspection host may request account
  // usage. Old CLIs can ignore or reject this without losing their catalog.
  async readClaudeUsage() {
    if (!this.usageProbe || this.closed || this.running) return null;
    this.usageProbe = false;
    const id = randomUUID();
    const result = Promise.withResolvers<EngineInfo['quota']>();
    this.usageRequest = { id, finish: result.resolve };
    const timer = setTimeout(() => result.resolve(null), 4500);
    try {
      this.write({ type: 'control_request', request_id: id, request: { subtype: 'get_usage' } });
      return await result.promise;
    } finally {
      clearTimeout(timer);
      this.usageRequest = undefined;
    }
  }

  private async initializeClaude(params: Params) {
    const init = Promise.withResolvers<Dict>();
    const request_id = randomUUID();
    const failure = () => {
      this.contextRequest?.finish();
      this.maintenance?.finish(false);
      this.usageRequest?.finish(null);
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
          if (d.type === 'control_response' && record(d.response)) {
            if (d.response.request_id === request_id) init.resolve(object(d.response.response));
            else if (this.contextRequest && d.response.request_id === this.contextRequest.id)
              this.contextRequest.finish(
                d.response.subtype === 'success' ? claudeContext(d.response.response) : undefined,
              );
            else if (this.usageRequest && d.response.request_id === this.usageRequest.id)
              this.usageRequest.finish(d.response.subtype === 'success'
                ? claudeQuota(d.response.response, 'get_usage') : null);
          } else this.claudeFrame(d);
        }
      } catch {
        failure();
      }
    });
    const timer = setTimeout(() => init.reject(new Fault('engine_timeout')), 20000);
    try {
      this.write({
        type: 'control_request',
        request_id,
        request: {
          subtype: 'initialize',
          ...(params.managed && { appendSystemPrompt: params.managed.instructions }),
        },
      });
      const reply = await init.promise;
      this.compactCommand =
        Array.isArray(reply.commands) && reply.commands.some((c) => record(c) && c.name === 'compact');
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

  async currentContext() {
    if (this.busy) return;
    if (this.provider === 'claude') return this.context();
    return this.acpReading;
  }

  advancedSince(completedAt: number) {
    const journal = this.claudeJournal;
    return !!journal && claudeAdvanced(journal.config, journal.cwd, this.threadId, completedAt);
  }

  private context(): Promise<ContextReading | undefined> {
    this.contextRequest?.finish();
    if (this.closed || !this.proc.stdin.writable) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const id = randomUUID();
      const timer = setTimeout(() => finish(), 2500);
      const finish = (reading?: ContextReading) => {
        clearTimeout(timer);
        if (this.contextRequest?.id === id) this.contextRequest = undefined;
        resolve(reading);
      };
      this.contextRequest = { id, finish };
      this.write({
        type: 'control_request',
        request_id: id,
        request: { subtype: 'get_context_usage', detail: 'summary' },
      });
    });
  }

  get canCompact() {
    return this.compactCommand === true && !this.closed && !this.maintenance;
  }

  async compactInTerminal(project: string, beforeSubmit: () => void) {
    if (!this.wire || this.busy || this.closed || this.canCompact || !this.tools || !this.options.antigravityWorkspaceResume)
      throw new Fault('native_unsupported', 409);
    const cli = this.options.antigravity ?? {};
    const env = personalEnv(cli);
    const work = this.tools.config.cwd;
    const scope = join(env.XDG_CONFIG_HOME || join(env.HOME!, '.config'), 'antigravity/credential-user-scope');
    const verify = () => {
      if (digest(directory(work)) !== project) throw new Fault('native_changed', 409);
      if (existsSync(join(env.HOME!, '.gemini/config/hooks.json'))) throw new Fault('native_unverified');
    };
    if (!await this.close()) throw new Fault('exit_unconfirmed', 409);
    const base = workspace(this.options.root, 'antigravity');
    if (digest([directory(base), stamp(scope, true)]) !== this.agyLogin) throw new Fault('profile_changed', 409);
    verify();
    const cwd = workspace(join(this.options.root, 'compact'), 'antigravity');
    return compactAgy(cli, cwd, this.threadId, () => {
      // agy recreates the scope file during startup. Never read it or
      // replace the account key that owns this thread's history.
      stamp(scope, true);
      verify();
      beforeSubmit();
    });
  }

  // A maintenance-only host has no user turn to wait for. Give session/load
  // a short discovery window without delaying normal conversation startup.
  async waitForCompactCommand() {
    if (!this.wire || this.closed || this.compactCommand !== undefined) return;
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        this.onCompactChange = undefined;
        resolve();
      };
      const timer = setTimeout(finish, 2000);
      this.onCompactChange = finish;
    });
  }

  // Never send a slash command to a provider that hasn't advertised it.
  async compact(beforeSubmit: () => void): Promise<CompactResult> {
    if (!this.canCompact || this.busy) throw new Fault('native_unsupported', 409);
    const journal = this.claudeJournal;
    const check = journal && watchClaudeBoundary(journal.config, journal.cwd, this.threadId);
    beforeSubmit();
    const id = randomUUID();
    const done = Promise.withResolvers<boolean>();
    const op: NonNullable<ChatSession['maintenance']> = { id, finish: done.resolve };
    this.maintenance = op;
    let timeout: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    try {
      if (this.wire) {
        const result = await this.wire.request(
          'session/prompt',
          {
            sessionId: this.threadId,
            prompt: [{ type: 'text', text: '/compact' }],
          },
          compactSilenceMs,
          () => false, // Use the wire's activity timer for this session.
        );
        // ACP end_turn is a prompt receipt, not a compact_boundary.
        return {
          confirmed: false,
          reading: record(result) && result.stopReason === 'end_turn' ? op.reading : undefined,
        };
      }
      timeout = setTimeout(() => op.finish(false), compactSilenceMs);
      op.progress = () => timeout?.refresh();
      poll = setInterval(() => {
        if (op.boundary || check?.()) op.finish(true);
      }, 15_000);
      this.write({ type: 'user', uuid: id, message: { role: 'user', content: '/compact' } });
      const confirmed = (await done.promise) || !!op.boundary || !!check?.();
      return { confirmed, reading: confirmed ? await this.context() : undefined };
    } finally {
      clearTimeout(timeout);
      clearInterval(poll);
      this.maintenance = undefined;
    }
  }

  private claudeFrame(d: Dict) {
    const current = this.running;
    const tools = this.tools;
    if (d.type === 'control_cancel_request' && typeof d.request_id === 'string') {
      tools?.cancel(d.request_id);
      return;
    }
    if (d.type === 'control_request') {
      const id = d.request_id;
      if (!tools || typeof id !== 'string' || !record(d.request)) throw new Fault('native_unsupported');
      const req = d.request;
      const reply = (response: Dict) => {
        if (!this.closed)
          this.write({
            type: 'control_response',
            response: { subtype: 'success', request_id: id, response },
          });
      };
      if (req.subtype === 'mcp_message' && req.server_name === 'botmeld' && record(req.message)) {
        if (current && req.message.method === 'tools/call') {
          current.activity = true;
          this.ack(current);
        }
        tools.sdk(id, req.message, (mcp_response) => reply({ mcp_response }));
      } else if (
        req.subtype === 'can_use_tool' &&
        current &&
        record(req.input) &&
        typeof req.tool_name === 'string'
      ) {
        current.activity = true;
        this.ack(current);
        tools.permission(id, req.tool_name, req.input, (ok, reason) =>
          reply(
            ok
              ? { behavior: 'allow', updatedInput: req.input }
              : { behavior: 'deny', message: reason ?? 'Not authorized for this workspace' },
          ),
        );
      } else
        this.write({
          type: 'control_response',
          response: { subtype: 'error', request_id: id, error: 'unsupported_method' },
        });
      return;
    }
    const op = this.maintenance;
    if (op && d.session_id === this.threadId && !d.parent_tool_use_id && !d.isReplay) {
      if (d.type === 'stream_event' || (d.type === 'system' && d.subtype === 'status' && d.status === 'compacting'))
        op.progress?.();
      if (d.type === 'system' && d.subtype === 'compact_boundary') op.boundary = true;
      if (d.type === 'result' && d.user_message_uuid === op.id)
        op.finish(!!op.boundary && d.subtype === 'success' && !d.is_error);
      return;
    }
    if (!current || d.parent_tool_use_id) return;
    if (d.session_id !== undefined && d.session_id !== this.threadId) throw new Fault('wrong_thread');
    if (d.session_id !== this.threadId) return;
    if (d.type === 'assistant') {
      if (!d.isReplay) {
        current.verification = verificationError(d);
        if (!current.verification) current.activity = true;
      }
      const usage = record(d.message) && record(d.message.usage) ? d.message.usage : undefined;
      const cache = usage && record(usage.cache_creation) ? usage.cache_creation : undefined;
      if (!d.isReplay && usage && this.cacheMinutes !== 5)
        this.cacheMinutes =
          cache && typeof cache.ephemeral_5m_input_tokens === 'number' && cache.ephemeral_5m_input_tokens>0
            ? 5 : cache &&
          typeof cache.ephemeral_1h_input_tokens === 'number' &&
          Number.isSafeInteger(cache.ephemeral_1h_input_tokens) &&
          cache.ephemeral_1h_input_tokens > 0 &&
          cache.ephemeral_5m_input_tokens === 0
            ? 60
            : this.cacheMinutes;
      const sample = this.meter.claude(d);
      if (sample)
        this.emit({
          type: 'usage.sample',
          turnId: current.id,
          sample,
          lastInput: this.meter.lastClaudeInput,
        });
    }
    if (
      d.type === 'system' &&
      d.subtype === 'init' &&
      Array.isArray(d.tools) &&
      d.tools.some(
        (name) =>
          typeof name !== 'string' ||
          !tools ||
          (!this.allowed?.includes(name) &&
            !tools.catalog.some((t) => name === 'mcp__botmeld__' + t.name) &&
            name !== 'ToolSearch'),
      )
    )
      throw new Fault('native_policy_mismatch');
    if (d.type === 'system' && d.subtype === 'init')
      this.confirmedToolFree = Array.isArray(d.tools) && d.tools.length === 0;
    const actual = d.type === 'system' && d.subtype === 'init' ? d.model :
      d.type === 'assistant' && record(d.message) ? d.message.model : undefined;
    if (typeof actual === 'string' && current.observedModel !== actual && /^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(actual)) {
      // Common CLI selectors such as "sonnet" resolve to dated model IDs.
      // A different model family, however, must not pass as the chosen one.
      const family = (id: string) => /(?:^|-)(sonnet|opus|haiku)(?:-|$)/i.exec(id)?.[1]?.toLowerCase();
      current.observedModel = actual;
      const requested = family(this.model);
      const rerouted = !!(requested && family(actual) && requested !== family(actual));
      this.emit({ type: 'turn.model', turnId: current.id, model: actual, ...(rerouted && { rerouted: true as const }) });
    }
    if (record(d.message) && Array.isArray(d.message.content)) {
      for (const block of d.message.content) {
        if (!record(block)) continue;
        if (block.type === 'tool_use' || block.type === 'tool_result') current.activity = true;
        if (!tools) {
          if (block.type === 'tool_use') throw new Fault('native_policy_mismatch');
          continue;
        }
        if (d.type === 'assistant' && block.type === 'tool_use') {
          this.ack(current);
          this.host.capture();
          tools.activity(block.id, block.name, 'in_progress', block.input);
        }
        if (d.type === 'user' && block.type === 'tool_result')
          tools.activity(block.tool_use_id, null, block.is_error ? 'failed' : 'completed', null, block.content);
      }
    }
    if (d.type === 'user' && d.isReplay === true && typeof d.uuid === 'string') {
      if (d.uuid === current.id && !current.observed) this.ack(current);
      else this.observeSteer(current, d.uuid);
    }
    if (
      d.type === 'stream_event' &&
      record(d.event) &&
      record(d.event.delta) &&
      d.event.delta.type === 'text_delta'
    )
      this.chunk(d.event.delta.text);
    if (
      d.type === 'system' &&
      d.subtype === 'status' &&
      d.status === 'compacting' &&
      !d.isReplay &&
      !this.nativeCompact
    ) {
      current.activity = true;
      this.nativeCompact = randomUUID();
      this.emit({
        type: 'tool.started',
        turnId: current.id,
        itemId: this.nativeCompact,
        tool: 'contextCompaction',
      });
    }
    if (d.type === 'system' && d.subtype === 'compact_boundary' && !d.isReplay) {
      this.emit({
        type: 'tool.completed',
        turnId: current.id,
        itemId: this.nativeCompact ?? (typeof d.uuid === 'string' ? d.uuid : current.id),
        tool: 'contextCompaction',
        status: 'completed',
      });
      this.nativeCompact = undefined;
    }
    if (d.type === 'rate_limit_event') {
      const quota = claudeQuota(d.rate_limit_info);
      if (quota) this.emit({ type: 'quota.updated', limits: quota });
    }
    if (d.type === 'result') this.claudeResult(current, d);
  }

  // A repeated terminal frame from the previous input must not finalize
  // or disconnect a different, already running input on this same CLI.
  private lastResultIds = new Set<string>();

  private observeSteer(turn: Turn, uuid: string) {
    const extra = turn.steers.get(uuid);
    if (!extra || extra.observed) return;
    extra.observed = true;
    // A native follow-up has started. Its tools / approvals may run for
    // much longer than the deadline for an initial receipt.
    clearTimeout(turn.continuation);
    turn.continuation = undefined;
    this.emit({
      type: 'input.observed',
      turnId: turn.id,
      itemId: uuid,
      clientId: extra.clientId,
      followup: extra.followup,
    });
  }

  private claudeResult(turn: Turn, frame: Dict) {
    const batch = Array.isArray(frame.user_message_uuids) ? frame.user_message_uuids : [];
    const ids = [frame.user_message_uuid, ...batch].filter((id): id is string => typeof id === 'string');
    if (ids.length && ids.every(id => this.lastResultIds.has(id))) return;
    const primary = frame.user_message_uuid;
    const belongs = (id: string) => id === turn.id || turn.steers.has(id);
    if (typeof primary === 'string' ? !belongs(primary) : !ids.some(belongs)) throw new Fault('wrong_turn');
    this.lastResultIds = new Set(ids);
    if (turn.steers.size || ids.some(id => id !== turn.id)) turn.activity = true;
    const verification = verificationError(frame);
    if (verification) turn.verification = true;
    const sample = this.meter.claude(frame);
    if (sample) this.emit({ type: 'usage.sample', turnId: turn.id, sample });
    for (const id of this.lastResultIds) {
      this.observeSteer(turn, id);
      turn.steers.delete(id);
    }
    const rejected = frame.is_error || verification || (turn.verification && frame.terminal_reason !== 'completed');
    if (!turn.text && !rejected) this.chunk(frame.result);
    const status = frame.terminal_reason === 'completed' && !rejected
      ? 'completed' : frame.terminal_reason === 'aborted_streaming' ? 'interrupted' : 'failed';
    // A zero queued_turn_count can arrive *before* the later line reaches
    // the CLI queue. Do not release the Worker or start another invocation
    // while any sent UUID is absent from this result.
    const pending = [...turn.steers.values()];
    const missingReceipt = pending.some(input => !input.observed);
    const queued = typeof frame.queued_turn_count === 'number' && frame.queued_turn_count > 0;
    if (!turn.stopping && status === 'completed' && pending.length && (batch.length || queued || missingReceipt)) {
      for (const input of pending) input.followup = true;
      if (turn.text) {
        this.emit({ type: 'message.completed', turnId: turn.id, itemId: turn.outputId,
          text: turn.text, phase: 'commentary' });
        turn.text = '';
        turn.outputId = randomUUID();
      }
      clearTimeout(turn.continuation);
      // Wait only for a missing receipt. An observed native continuation
      // can legitimately run much longer, e.g. awaiting an approval.
      if (missingReceipt) {
        turn.continuation = setTimeout(() => {
          if (!this.closed && this.running === turn && !turn.stopping) this.lost();
        }, turn.receiptTimeoutMs ?? 15_000);
        turn.continuation.unref();
      }
      return;
    }
    if (status === 'completed' && !this.usageProbe) {
      const cacheMinutes = this.cacheMinutes;
      void this.context().then((reading) => {
        if (reading && !this.closed && !this.running && !this.maintenance)
          this.emit({ type: 'usage.updated', turnId: turn.id, ...reading, cacheMinutes });
      });
    }
    this.complete(turn, status);
  }

  private ack(turn: Turn) {
    // Receiving output or a tool request proves activity even if the
    // continuation's UUID is only available in its eventual result.
    clearTimeout(turn.continuation);
    turn.continuation = undefined;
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
    if (this.provider === 'antigravity' && turn.text.length <= 240 &&
        !turn.text.slice(0,-delta.length).trim() && turn.text.trimStart().startsWith('⚠'))
      turn.heldWarning = true;
    if (turn.heldWarning) {
      if (turn.text.length <= 240) return;
      turn.heldWarning = false;
      delta = turn.text;
    }
    this.emit({ type: 'message.delta', turnId: turn.id, itemId: turn.outputId, text: delta as string });
  }
  private complete(turn: Turn, status: 'completed' | 'interrupted' | 'failed') {
    if (this.running !== turn || this.closed) return;
    clearTimeout(turn.continuation);
    if (status === 'completed') this.ack(turn);
    // ACP may end a denied file read with end_turn and no answer at all.
    // Report the failed interaction instead of acknowledging a blank reply.
    const empty = status === 'completed' && turn.humanInput && !turn.text.trim();
    const exhausted = status !== 'interrupted' && turn.heldWarning && quotaBanner.test(turn.text.trim());
    if (exhausted) turn.text = '';
    if (empty || exhausted) status = 'failed';
    if (turn.text)
      this.emit({
        type: 'message.completed',
        turnId: turn.id,
        itemId: turn.outputId,
        text: turn.text,
        phase: 'final_answer',
      });
    this.tools?.end();
    this.bridge?.reset();
    this.running = undefined;
    turn.done.resolve(status !== 'failed');
    const blocked = status === 'failed' && turn.verification && !empty;
    this.emit({ type: 'turn.completed', turnId: turn.id, status,
      ...(exhausted && { issue: 'quota_exhausted' as const }),
      ...(empty && { issue: 'empty_response' as const }),
      ...(blocked && { issue: 'verification_required' as const }),
      ...(blocked && turn.humanInput && !turn.activity && !turn.text && turn.observed && { verificationOnly: true as const }),
    });
  }
  private lost(code = 'engine_disconnected') {
    if (this.closed) return;
    // The execution prompt already returned end_turn. The only permitted
    // follow-up effects are reading the assignment and submitting its report.
    // Close the execution using the durable submission, or let the owner
    // reconcile a missing report. Never promote a partial stream to an answer.
    const turn = this.running;
    if (turn && this.tools?.reportOnly && !turn.stopping) {
      turn.text = '';
      this.complete(turn, 'completed');
    }
    this.running?.done.resolve(false);
    if (this.ready) this.emit({ type: 'engine.failed', code });
    void this.close();
  }

  get activeTurn() {
    return this.running?.id;
  }
  get processRoot() {
    return this.closed ? undefined : this.host.processRoot;
  }
  ownsChild(pid: number) {
    return !this.closed && this.host.ownsChild(pid);
  }
  get busy() {
    return !!this.running || !!this.tools?.requests.size;
  }
  get stopped() {
    return this.closed;
  }
  async idleCheck() {
    return this.busy ? ('busy' as const) : ('clear' as const);
  }
  async send(input: () => { text: string; clientUserMessageId: string; inlineImages?: InlineImage[]; humanInput?: boolean }) {
    if (this.closed || !this.proc.stdin.writable) throw new Fault('engine_closed');
    if (this.running) throw new Fault('turn_in_progress');
    this.contextRequest?.finish();
    this.cacheMinutes = undefined;
    this.nativeCompact = undefined;
    const { text, clientUserMessageId, inlineImages = [], humanInput = true } = input();
    if (inlineImages.length && (!this.tools || (this.wire && !this.imageInput)))
      throw new Fault('text_only_engine', 409);
    const id = randomUUID();
    const turn: Turn = {
      id,
      outputId: id,
      steers: new Map(),
      clientId: clientUserMessageId,
      text: '',
      observed: false,
      humanInput,
      stopping: false,
      done: Promise.withResolvers<boolean>(),
    };
    this.meter = new PromptMeter();
    this.tools?.begin();
    this.running = turn;
    if (this.wire) {
      // A long-context report can take several minutes. Both prompts share the
      // activity-based timeout. A slow submission must never be sent twice.
      const prompt = (content: Dict[]) => this.wire!.request('session/prompt',
        { sessionId: this.threadId, prompt: content }, 600_000, () => !!this.tools?.requests.awaitingAnswer);
      const finishMeter = (result: Dict) => {
        if (this.running !== turn) return;
        const sample = this.meter.acp(result.usage, true);
        if (sample) this.emit({
          type: 'usage.sample', turnId: turn.id, sample,
          acpSource: this.tools?.reportOnly ? undefined : 'acp_total',
        });
      };
      void prompt([{ type: 'text', text }, ...inlineImages.map((image) => ({ type: 'image', ...image }))])
        .then(async (raw) => {
          finishMeter(object(raw));
          let reason = object(raw).stopReason;
          // ACP can return end_turn after rejected tools with neither text nor
          // a submission. Stay on the same native thread and logical attempt.
          const tools = this.tools;
          if (reason === 'end_turn' && !turn.humanInput && this.running === turn &&
              !this.closed && !turn.stopping && tools && this.wire) {
            const due = tools.config.outstandingReport?.();
            if (due && !quotaBanner.test(turn.text.trim())) {
              tools.reportOnly = true;
              this.ack(turn);
              const follow = await prompt([{
                type:'text', text:'Report only. No task execution, commands or file access. Summarize verified work so far using mcp_botmeld_work_submit with key, taskId, version, summary and markdown. Explicitly mark incomplete work, denied calls and blockers. Never claim unverified success. ' +
                  (tools.commandLimitHit ? 'An overlong command was rejected by BotMeld before execution, not denied by the user. ' : '') +
                  JSON.stringify(due)
              }]);
              finishMeter(object(follow));
              reason = object(follow).stopReason;
            }
          }
          this.complete(
            turn,
            reason === 'end_turn' ? 'completed' : reason === 'cancelled' ? 'interrupted' : 'failed',
          );
        })
        .catch((error) => this.lost(error instanceof Fault && error.code === 'engine_timeout' ? error.code : undefined));
    } else {
      const content = inlineImages.length
        ? [{ type: 'text', text }, ...inlineImages.map(({ mimeType, data }) => ({
            type: 'image', source: { type: 'base64', media_type: mimeType, data },
          }))]
        : text;
      this.write({ type: 'user', uuid: turn.id, message: { role: 'user', content } });
    }
    this.emit({ type: 'turn.started', turnId: turn.id });
    return turn.id;
  }
  get canSteer() {
    const turn = this.running;
    return this.provider === 'claude' && !!turn?.observed && !turn.stopping && !turn.continuation &&
      !this.closed && this.proc.stdin.writable;
  }
  async steer(turnId: string, text: string, clientId: string, timeoutMs?: number) {
    if (this.provider !== 'claude') throw new Fault('unsupported_method', 409);
    const turn = this.running;
    if (!turn || turn.id !== turnId || !this.canSteer) throw new Fault('stale_turn', 409);
    // No await between checking the live turn and recording the write.
    // "next" is cooperative. "now" could interrupt a running command.
    const uuid = randomUUID();
    turn.receiptTimeoutMs = timeoutMs;
    turn.steers.set(uuid, { clientId, observed: false });
    this.write({ type: 'user', uuid, priority: 'next', message: { role: 'user', content: text } });
  }
  async checkSteer() {
    // Only a matching live replay/result is evidence on these transports.
    // An ambiguous write must not be redirected to a new invocation.
  }
  // Classify the observed human input in a separate, private Claude process.
  // Never register MCP tools here, persist the probe, or fall back to another account.
  async intent(text: string, signal: AbortSignal): Promise<Intent> {
    return parseIntent(await this.classify({utterance:text}, signal),text);
  }
  async classify(data: Dict, signal: AbortSignal, policy?: string): Promise<Dict> {
    if (this.provider !== 'claude' || !this.tools) throw new Fault('unsupported_method', 409);
    const turn = this.running;
    const current = () =>
      turn && this.running === turn && !turn.stopping && !this.closed && !signal.aborted;
    if (!current()) throw new Fault('stale_turn', 409);
    const done = Promise.withResolvers<boolean>();
    const stop = () => done.resolve(false);
    const timer = setTimeout(stop, 30000);
    signal.addEventListener('abort', stop);
    let result: string | undefined;
    let probe: ChatSession | undefined;
    try {
      probe = await ChatSession.open(
        this.options,
        'claude',
        { intent: policy ?? true, model: this.model === 'default' ? undefined : this.model },
        (event) => {
          if (event.type === 'message.completed') result = event.text;
          if (event.type === 'turn.completed') done.resolve(event.status === 'completed');
          if (event.type === 'engine.failed') stop();
        },
        true,
      );
      if (!current()) throw new Fault('stale_turn', 409);
      if (!probe.info.signedIn || probe.accountKey !== this.accountKey) throw new Fault('profile_changed');
      await probe.send(() => ({ text: JSON.stringify(data), clientUserMessageId: 'intent' }));
      if (!(await done.promise) || !probe.confirmedToolFree || !result || !current())
        throw new Fault('intent_unavailable', 409);
      let value: Dict;
      try {
        value = object(JSON.parse(result));
      } catch {
        throw new Fault('intent_unavailable', 409);
      }
      return value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      await probe?.close();
    }
  }
  answer(id: string, answer: Answer) {
    if (this.tools) {
      this.tools.answer(id, answer);
      this.wire?.activity('session/prompt');
      return;
    }
    throw new Fault('request_expired', 409);
  }
  async interrupt(turnId: string): Promise<StopResult> {
    const turn = this.running;
    if (!turn || turn.id !== turnId || turn.stopping) throw new Fault('stale_turn', 409);
    turn.stopping = true;
    this.tools?.end();
    this.bridge?.reset();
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
      effects: this.tools?.effects ? 'unknown' : 'none',
    };
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    this.onCompactChange = undefined;
    clearTimeout(this.running?.continuation);
    this.tools?.end();
    this.bridge?.close();
    this.wire?.end();
    return (this.closing = this.host.close());
  }
}
