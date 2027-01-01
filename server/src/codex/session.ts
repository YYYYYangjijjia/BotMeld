import { serverVersion } from '../version.ts';
import { compactSilenceMs, type CompactResult, type ContextReading } from '../context-policy.ts';
import { delay, digest, Fault, inputText, object, record, string, type Dict } from '../common.ts';
import { connectCodexSocket, withControlHost } from '../native/codex-socket.ts';
import { managedFile, writerState } from './writers.ts';
import { SharedClaim, SharedWriter } from './shared.ts';
import { resetCredits } from './reset-credits.ts';
import { RpcFault } from './rpc-fault.ts';
import { Host, type Launch } from './host.ts';
import { Wire, type RpcId } from './wire.ts';
import { limits, planName, notification, type Answer, type EngineEvent, type FileAction } from './events.ts';
import { askTool, consultTool, Requests, type LocalTool } from './requests.ts';
import { IntentCheck } from './intent.ts';
import { NativeActivity } from './native.ts';
import { registeredTools } from './registered.ts';
import { ResumeTools } from './resume-tools.ts';

export type SessionOptions = {
  nativeId?: string;
  replacing?: string;
  /** Explicit per-member opt-in. Never used to discover or adopt an unbound thread. */
  sharedSocket?: string;
  /** A sandbox override is sticky across native clients. Requires separate consent. */
  sharedWorkspaceWrite?: boolean;
  /** Opt in on managed resumption. Only persistent names, never relay tools. */
  resumeTools?: string[];
  legacyMemory?: boolean;
  model?: string;
  ephemeral?: boolean;
  instructions?: string;
  /** Keep mutable profile data separate from the shared turn instructions. */
  sharedProfile?: string;
  /** Changed managed profile only. Never used for direct native sessions. */
  profileUpdate?: string;
  reviewer?: 'user' | 'auto_review';
  approvalPolicy?: 'never' | 'on-request' | 'untrusted';
  sandbox?: 'read-only' | 'workspace-write';
  networkAccess?: boolean;
  accountKey?: string;
  tools?: LocalTool[];
};
export type TurnOptions = { model?: string; effort?: string; plan?: boolean };

// Codex reserves tool_search for deferred discovery. A client registration
// with that name can inline every MCP/App schema in the Code Mode description.
// Persist the actual wire names. Old threads retain their original catalog.
function codexCatalog(options: SessionOptions) {
  const tools = options.tools ?? [];
  const prefix = !options.nativeId || options.resumeTools?.some(name =>
    name.startsWith('botmeld_') && name !== askTool.name && name !== consultTool.name);
  const wireName = (name: string) => prefix && !name.startsWith('botmeld_') ? 'botmeld_' + name : name;
  const names = new Map(tools.map(t => [t.name, wireName(t.name)]));
  const registered = new Set([askTool.name, consultTool.name]);
  for (const name of names.values()) {
    if (registered.has(name)) throw new Fault('invalid_config');
    registered.add(name);
  }
  const describe = (s: string) => s.replace(/\b[a-z][a-z0-9_]+\b/g, word => names.get(word) ?? word);
  return {
    wireName,
    // Never rewrite user profiles, task data, tool arguments or result text.
    instructions: prefix && tools.length
      ? ['BotMeld tool names in instructions are shorthand. Use their botmeld_ prefixed functions (tool_search means botmeld_tool_search).', options.instructions].filter(Boolean).join('\n')
      : options.instructions,
    tools: prefix ? tools.map(t => ({
      ...t, name: wireName(t.name), description: describe(t.description),
      inputSchema: JSON.parse(JSON.stringify(t.inputSchema, (key, value) =>
        key === 'description' && typeof value === 'string' ? describe(value) : value)),
    })) : tools,
  };
}

export type StopResult = {
  model: 'interrupted' | 'ended' | 'unknown';
  localProcesses: 'exited' | 'unknown';
  effects: 'none' | 'unknown';
  finishedCommandsOnly?: true;
  native?: 'clear' | 'busy' | 'unknown';
};

type Model = { id: string; name: string; efforts: string[]; isDefault: boolean };
async function catalog(wire: Wire) {
  const list: Model[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = object(await wire.request('model/list', cursor ? { cursor } : {}));
    if (!Array.isArray(page.data)) throw new Fault('invalid_engine_payload');
    for (const row of page.data) {
      const m = object(row);
      if (m.hidden === true) continue;
      const id = string(m.model ?? m.id);
      const efforts = Array.isArray(m.supportedReasoningEfforts)
        ? m.supportedReasoningEfforts.flatMap((o) =>
            record(o) && typeof o.reasoningEffort === 'string' ? [o.reasoningEffort] : [],
          )
        : [];
      list.push({
        id,
        name: typeof m.displayName === 'string' ? m.displayName : id,
        efforts,
        isDefault: m.isDefault === true,
      });
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    if (cursor) {
      if (seen.has(cursor) || seen.size >= 100) throw new Fault('invalid_model_cursor');
      seen.add(cursor);
    }
  } while (cursor);
  return list;
}

export async function initialize(wire: Wire) {
  await wire.request('initialize', {
    clientInfo: { name: 'botmeld', title: 'BotMeld', version: serverVersion },
    capabilities: { experimentalApi: true },
  });
  wire.notify('initialized');
}

export async function discoverSkills(launch: Launch) {
  const host = new Host(launch);
  const wire: Wire = new Wire(
    host.child,
    (_method, _params, id) => {
      if (id !== undefined) wire.decline(id);
    },
    () => {},
  );
  try {
    await initialize(wire);
    const { data } = object(await wire.request('skills/list', { cwds: [launch.cwd], forceReload: true }));
    if (!Array.isArray(data)) throw new Fault('invalid_engine_payload');
    const page = data.find((x) => record(x) && x.cwd === launch.cwd);
    if (!record(page) || !Array.isArray(page.skills)) throw new Fault('invalid_engine_payload');
    return {
      skills: page.skills.slice(0, 256).map((s: unknown) => {
        const skill = object(s);
        return {
          name: string(skill.name).slice(0, 160),
          scope: string(skill.scope).slice(0, 32),
          enabled: skill.enabled === true,
        };
      }),
      more: Math.max(0, page.skills.length - 256),
      warnings: Array.isArray(page.errors) ? page.errors.length : 0,
    };
  } finally {
    wire.end();
    await host.close();
  }
}

export async function accountKey(wire: Wire) {
  const { account } = object(await wire.request('account/read', { refreshToken: false }));
  if (!record(account)) throw new Fault('login_required', 409);
  // Only use a verifiable, locally logged-in profile for persistent conversations.
  if (account.type !== 'chatgpt' || typeof account.email !== 'string' || !account.email)
    throw new Fault('unidentified_profile', 409);
  return digest([account.type, account.email, account.workspaceName ?? null]);
}

async function withAccount<T>(launch: Launch, run: (wire: Wire, account: unknown) => Promise<T>) {
  const host = new Host(launch);
  const wire: Wire = new Wire(
    host.child,
    (_method, _params, id) => {
      if (id !== undefined) wire.decline(id);
    },
    () => {},
  );
  try {
    await initialize(wire);
    const { account } = object(await wire.request('account/read', { refreshToken: false }));
    return await run(wire, account);
  } finally {
    wire.end();
    await host.close();
  }
}

// Inspection never starts a model turn and never returns account identifiers or raw config.
export async function inspectCodex(launch: Launch) {
  return withAccount(launch, async (wire, account) => {
    const models = await catalog(wire);
    let summary: ReturnType<typeof resetCredits>['summary'] = {};
    let quota = null,
      quotaError: string | undefined;
    try {
      const result = object(await wire.request('account/rateLimits/read', {}));
      quota = limits(result.rateLimits);
      summary = resetCredits(account, result).summary;
      if (!quota) quotaError = 'unavailable';
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      quotaError = e.code;
    }
    const plan = record(account) ? planName(account.planType) : undefined;
    return { signedIn: !!account, models, quota, quotaError, ...(plan && { plan }), ...summary };
  });
}

export type ResetOutcome = 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed' |
  'selectionChanged' | 'unsupported' | 'unconfirmed';

export function redeemCodexReset(launch: Launch, selection: string, idempotencyKey: string, recheck: () => void) {
  return withAccount<ResetOutcome>(launch, async (wire, account) => {
    const result = object(await wire.request('account/rateLimits/read', {}));
    const creditId = resetCredits(account, result).ids.get(selection);
    // Omitting creditId would let the provider spend a different card.
    if (!creditId) return 'selectionChanged';
    recheck();
    try {
      const { outcome } = object(await wire.request('account/rateLimitResetCredit/consume', {
        creditId, idempotencyKey,
      }));
      if (outcome === 'reset' || outcome === 'nothingToReset' || outcome === 'noCredit' ||
          outcome === 'alreadyRedeemed') return outcome;
    } catch (error) {
      if (error instanceof RpcFault && error.code === 'unsupported_method') return 'unsupported';
      if (!(error instanceof Fault)) throw error;
    }
    // A lost reply may follow a successful redemption. Do not replay the operation.
    return 'unconfirmed';
  });
}

type Running = {
  claim?: SharedClaim;
  id?: string;
  stopping: boolean;
  commands: Set<string>;
  openCommands: Set<string>;
  commandCompleted: boolean;
  files: Map<string, FileAction[]>;
  effects: boolean;
  done: Promise<void>;
  complete: () => void;
  status?: string;
};

export class CodexSession {
  private readonly host?: Host;
  private shared?: SharedWriter;
  private limited = false;
  private sharedInstructions?: { base?: string; profile?: string };
  private readOnly = false;
  get sharing() {
    return this.shared && { limited: this.limited, readOnly: this.readOnly };
  }
  private readonly wire: Wire;
  private readonly requests: Requests;
  private readonly emit: (event: EngineEvent) => void;
  private running?: Running;
  private closing?: Promise<boolean>;
  private closed = false;
  private connected = false;
  private current = '';
  private selectedModel = '';
  private boundary?: Dict;
  private owner = '';
  private readonly finished = new Set<string>();
  private checkTerminals = false;
  private readonly review = new IntentCheck();
  async reviewProfile(policy: string, data: Dict, schema: Dict, signal: AbortSignal) {
    if (this.closed || !this.running || (await accountKey(this.wire)) !== this.owner)
      throw new Fault('stale_turn', 409);
    return this.review.structured(this.wire, this.model, policy, data, schema, signal);
  }
  async intent(text: string, signal: AbortSignal) {
    if (this.closed || !this.running || (await accountKey(this.wire)) !== this.owner)
      throw new Fault('stale_turn', 409);
    return this.review.check(this.wire, this.model, text, signal);
  }
  private readonly native = new NativeActivity();
  private registered: string[] = [];
  private bridge?: ResumeTools;
  get dynamicToolNames() {
    return this.registered.slice();
  }

  private bridgeLost() {
    if (this.closed) return;
    if (this.connected) this.emit({ type: 'engine.failed', code: 'resume_tools_unavailable' });
    void this.close();
  }

  private constructor(
    connection: Host | Awaited<ReturnType<typeof connectCodexSocket>>,
    emit: (event: EngineEvent) => void,
    tools?: LocalTool[],
  ) {
    this.emit = emit;
    if (connection instanceof Host) {
      this.host = connection;
      this.wire = new Wire(
        connection.child,
        (method, params, id) => this.receive(method, params, id),
        (error) => this.failed(error),
      );
    } else this.wire = connection.wire;
    this.requests = new Requests(this.wire, emit, tools);
  }

  private failed(error: Fault) {
    if (this.connected && !this.closed) {
      this.emit({ type: 'engine.failed', code: error.code });
      void this.close();
    }
  }

  static async open(launch: Launch, options: SessionOptions, emit: (event: EngineEvent) => void) {
    const { wireName, tools, instructions } = codexCatalog(options);
    let session: CodexSession | undefined;
    if (
      options.sharedSocket &&
      options.nativeId &&
      options.accountKey &&
      options.sandbox &&
      launch.threadConfig
    ) {
      const connection = await connectCodexSocket(
        options.sharedSocket,
        (method, params, id) => session?.receive(method, params, id),
        (error) => session?.failed(error),
      ).catch(() => undefined);
      // If Desktop is unavailable we can still use the dedicated managed
      // host. Once connected never change hosts after a failed verification.
      if (connection) {
        session = new CodexSession(connection, emit, tools);
        session.shared = new SharedWriter(connection, launch, options.nativeId);
      }
    }
    session ??= new CodexSession(new Host(launch), emit, tools);
    try {
      await initialize(session.wire);
      session.owner = await accountKey(session.wire);
      if (options.accountKey && options.accountKey !== session.owner) throw new Fault('profile_changed', 409);
      const replacing=options.replacing;
      if(replacing && launch.bin==='codex') {
        // A released process does not prove a different native client is idle.
        // Probe only the prior, already-bound thread, never take its writer.
        if(options.sharedSocket) {
          await withControlHost(options.sharedSocket,async host=>{
            if(await accountKey(host.wire)!==session!.owner) throw new Fault('profile_changed',409);
            await new SharedWriter(host,launch,replacing).cold();
          });
        } else {
          const previous=object(object(await session.wire.request('thread/read',{threadId:replacing,includeTurns:false})).thread);
          if(previous.id!==replacing || previous.cwd!==launch.cwd || object(previous.status).type!=='notLoaded')
            throw new Fault('thread_busy',409);
          const writers=writerState(new Set([managedFile(previous,launch).path]));
          if(!writers.known||writers.foreign.size)throw new Fault('thread_busy',409);
        }
      }
      const cold = await session.shared?.cold();
      // A hot shared thread cannot replace its session configuration. Supply
      // current managed instructions only on turns started through BotMeld.
      const profile = options.sharedProfile && 'Your BotMeld profile, set by the user: ' + options.sharedProfile;
      if (session.shared && !cold) session.sharedInstructions = { base: instructions, profile };
      const base = {
        cwd: launch.cwd,
        model: options.model,
        sandbox: cold && !options.sharedWorkspaceWrite ? 'read-only' : (options.sandbox ?? 'read-only'),
        approvalPolicy: options.approvalPolicy ?? 'never',
        ...(options.sandbox ? { approvalsReviewer: options.reviewer ?? 'user', runtimeWorkspaceRoots: [launch.cwd] } : {}),
        developerInstructions: profile ? [instructions, profile].filter(Boolean).join('\n') : instructions,
      };
      const dynamicTools = [
        askTool,
        ...(options.tools?.some((tool) => tool.name === 'work_current') ? [consultTool] : []),
        ...tools.map(({ name, description, inputSchema }) => ({
          type: 'function',
          name,
          description,
          inputSchema,
          deferLoading: false,
        })),
      ];
      const names = [...new Set(dynamicTools.map(({ name }) => name))];
      let config: Dict | undefined;
      if (!options.nativeId) session.registered = names;
      else if (options.resumeTools) {
        const saved = options.resumeTools;
        // An ordinary binding with all its tools has zero extra RPCs or processes.
        const registered = names.every((name) => saved.includes(name))
          ? saved
          : await registeredTools(session.wire, launch, options.nativeId, saved);
        session.registered = names.filter((name) => registered.includes(name));
        // Pre-catalog Codex threads retain the old parameter schemas even
        // after resume. Offer the current versions through the same scoped
        // MCP relay as the new capability tool. Leave native registrations
        // intact and do not mark these aliases persistent.
        const outdated = (name: string) => names.includes(wireName(name)) && !registered.includes(wireName(name));
        const oldDelegation = outdated('work_capabilities');
        const oldMaterials = outdated('attachment_search');
        const oldProfiles = outdated('bot_appearance');
        const oldWorkspace = outdated('workspace_files');
        const missing = names
          .filter((name) => !session.registered.includes(name) ||
            (options.legacyMemory && name === wireName('memory_write')) ||
            (oldWorkspace && ['attachment_read','work_list','work_configure_worker','history_read','memory_index','memory_write'].map(wireName).includes(name)) ||
            (oldProfiles && ['bot_propose', 'work_configure_bot', 'profile_update', 'memory_write'].map(wireName).includes(name)) ||
            (oldMaterials && ['attachment_read', 'work_delegate'].map(wireName).includes(name)) ||
            (oldDelegation && ['work_delegate', 'work_assign', 'work_routine', 'history_read'].map(wireName).includes(name)))
          .map((name) => dynamicTools.find((t) => t.name === name)!);
        if (session.sharedInstructions && missing.length) {
          session.limited = true;
          session.sharedInstructions.base = [instructions,
            'This already loaded Codex thread lacks the current BotMeld relay for: ' +
            missing.map(tool => tool.name).join(', ') +
            '. Do not retry closed MCP transports or report unconfirmed actions as completed.',
          ].filter(Boolean).join('\n');
        } else if (missing.length) {
          session.bridge = new ResumeTools(
            session.shared ?? session.host!,
            options.nativeId,
            missing,
            session.requests,
            () => (session.closed || session.running?.stopping ? undefined : session.running?.id),
            () => session.bridgeLost(),
          );
          config = await session.bridge.config();
        }
      }
      const reply = session.shared
        ? await session.shared.join(
            cold ? { ...base, config: { ...launch.threadConfig, ...config } } : undefined,
          )
        : object(
            options.nativeId
              ? await session.wire.request('thread/resume', {
                  ...base,
                  threadId: options.nativeId,
                  ...(config ? { config, excludeTurns: true } : {}),
                })
              : await session.wire.request('thread/start', {
                  ...base,
                  ephemeral: options.ephemeral ?? false,
                  dynamicTools,
                }),
          );
      const thread = object(reply.thread);
      if (!options.nativeId && options.ephemeral && thread.ephemeral === false)
        throw new Fault('native_policy_mismatch', 409);
      if (options.sandbox) {
        const policy = object(reply.sandbox);
        // A sandbox override persists in the loaded thread for both clients.
        // Do not widen the old read-only default without a separate opt-in.
        const inheritedReadOnly = session.shared && policy.type === 'readOnly';
        const write =
          options.sandbox === 'workspace-write' &&
          (!inheritedReadOnly || options.sharedWorkspaceWrite === true);
        session.readOnly = !write;
        const networkAccess = options.networkAccess === true;
        // readOnly starts offline. A loaded desktop thread can still carry the
        // previous turn's value. Always send the current value on turn/start.
        const hot = session.shared && !cold;
        const roots = reply.runtimeWorkspaceRoots;
        if (
          reply.cwd !== launch.cwd ||
          (reply.approvalPolicy !== base.approvalPolicy &&
            !(hot && base.approvalsReviewer === 'user' &&
              ((reply.approvalPolicy === 'never' && base.approvalPolicy === 'untrusted') ||
               (reply.approvalPolicy === 'untrusted' && base.approvalPolicy === 'never')))) ||
          reply.approvalsReviewer !== base.approvalsReviewer ||
          !Array.isArray(roots) ||
          roots.length !== 1 ||
          roots[0] !== launch.cwd ||
          policy.type !== (write && !inheritedReadOnly ? 'workspaceWrite' : 'readOnly') ||
          typeof policy.networkAccess !== 'boolean' ||
          (!hot && policy.networkAccess !== (policy.type === 'workspaceWrite' && networkAccess)) ||
          (write &&
            !inheritedReadOnly &&
            (policy.excludeTmpdirEnvVar !== true ||
              policy.excludeSlashTmp !== true ||
              !Array.isArray(policy.writableRoots) ||
              policy.writableRoots.some((x) => x !== launch.cwd)))
        )
          throw new Fault('native_policy_mismatch', 409);
        session.boundary = {
          cwd: launch.cwd,
          approvalPolicy: base.approvalPolicy,
          approvalsReviewer: base.approvalsReviewer,
          ...(session.shared ? { runtimeWorkspaceRoots: [launch.cwd] } : {}),
          sandboxPolicy: write
            ? {
                type: 'workspaceWrite',
                writableRoots: [],
                networkAccess,
                excludeTmpdirEnvVar: true,
                excludeSlashTmp: true,
              }
            : { type: 'readOnly', networkAccess },
        };
      }
      session.current = string(thread.id);
      if (options.nativeId && session.current !== options.nativeId) throw new Fault('wrong_thread');
      if (record(thread.status) && thread.status.type === 'active') throw new Fault('thread_busy', 409);
      session.selectedModel = string(reply.model);
      if (session.bridge) await session.bridge.verify(session.wire);
      if (options.nativeId && options.profileUpdate) {
        // Resume parameters alone may leave an older developer message in
        // model-visible history. Update it on this verified, idle thread.
        await session.injectProfile(options.profileUpdate);
      }
      session.connected = true;
      return session;
    } catch (e) {
      await session.close();
      throw e;
    }
  }
  get threadId() {
    return this.current;
  }
  private async injectProfile(text: string) {
    if (this.shared) await this.shared.idle();
    await this.wire.request('thread/inject_items', {
      threadId: this.current,
      items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }],
    });
  }

  async updateSharedProfile(text: string) {
    if (!this.shared || !this.connected || this.closed || this.busy) throw new Fault('thread_busy', 409);
    if (await accountKey(this.wire) !== this.owner) throw new Fault('profile_changed', 409);
    await this.injectProfile(text);
    if (this.sharedInstructions) this.sharedInstructions.profile = text;
  }

  get accountKey() {
    return this.owner;
  }
  get model() {
    return this.selectedModel;
  }
  get activeTurn() {
    return this.running?.id;
  }
  get processRoot() {
    return !this.closed && !this.shared ? this.host?.processRoot : undefined;
  }
  ownsChild(pid: number) {
    // A shared desktop daemon can own unrelated sessions and their children.
    return !this.closed && !this.shared && (this.host?.ownsChild(pid) ?? false);
  }
  get busy() {
    return !!this.running || this.requests.size > 0;
  }
  get stopped() {
    return this.closed;
  }
  get needsTerminalCheck() {
    return this.checkTerminals || this.native.pending;
  }

  // A finished turn may still own a background terminal. An unknown result cannot
  // prove that idle reclamation is safe.
  async idleCheck(): Promise<'clear' | 'busy' | 'unknown'> {
    if (this.busy) return 'busy';
    if (this.native.pending) {
      const state = await this.native.status(this.wire);
      if (state === 'busy' || state === 'unknown') return state;
    }
    if (!this.checkTerminals) return 'clear';
    try {
      const list = object(
        await this.wire.request(
          'thread/backgroundTerminals/list',
          { threadId: this.current, limit: 1 },
          3000,
        ),
      );
      if (!Array.isArray(list.data)) return 'unknown';
      if (list.data.length || list.nextCursor) return 'busy';
      this.checkTerminals = false;
      return 'clear';
    } catch (e) {
      if (e instanceof Fault) return 'unknown';
      throw e;
    }
  }

  private maintain?: (event: EngineEvent) => void;
  get canCompact() {
    return !this.closed && !this.shared && !this.maintain;
  }

  // A private thread may have advanced in another client after idle reclamation.
  // Do not fetch items, open a turn, or use the lifetime token total to verify it.
  private async latestTurn(itemsView: 'notLoaded' | 'full') {
    const page=object(await this.wire.request('thread/turns/list',{
      threadId:this.current, limit:1,sortDirection:'desc',itemsView,
    },3000));
    const last=Array.isArray(page.data) && page.data[0];
    return record(last) ? last : undefined;
  }
  async latestCompletedTurn() {
    const last = await this.latestTurn('notLoaded');
    return last && typeof last.id === 'string' && last.status === 'completed' ? last.id : undefined;
  }

  async compact(beforeSubmit: () => void): Promise<CompactResult> {
    if (!this.canCompact || this.busy) throw new Fault('not_idle', 409);
    if ((await accountKey(this.wire)) !== this.owner) throw new Fault('profile_changed', 409);
    beforeSubmit();
    const done = Promise.withResolvers<boolean>();
    let turn: string | undefined,
      item = false,
      reading: ContextReading | undefined;
    const timer = setTimeout(() => done.resolve(false), compactSilenceMs);
    const observe = async () => {
      if (!turn) return;
      try {
        const last = await this.latestTurn('notLoaded');
        if (!last || last.id !== turn) return;
        if (last.status === 'inProgress') {
          if (this.maintain === receive) timer.refresh();
          return;
        }
        if (last.status === 'failed' || last.status === 'interrupted') return done.resolve(false);
        if (last.status !== 'completed') return;
        if (item) return done.resolve(true);
        // An idle thread alone proves nothing. Only load the matching fold
        // turn when its item notification is missing.
        const full = await this.latestTurn('full');
        if (full?.id === turn && full.status === 'completed' && Array.isArray(full.items))
          done.resolve(full.items.some((v: unknown) => record(v) && v.type === 'contextCompaction' &&
            (v.status === undefined || v.status === 'completed')));
      } catch {
        // A failed read is not a failed fold. Still accept live events.
      }
    };
    const receive = (e: EngineEvent) => {
      if (e.type === 'engine.failed') return done.resolve(item);
      if (e.type === 'turn.started' && !turn) turn = e.turnId;
      if (!turn || !('turnId' in e) || e.turnId !== turn) return;
      timer.refresh();
      if (e.type === 'usage.updated' && e.capacity && e.postCompact)
        reading = { contextTokens: e.contextTokens, capacity: e.capacity };
      if (
        e.type === 'tool.completed' &&
        e.tool === 'contextCompaction' &&
        (!e.status || e.status === 'completed')
      )
        item = true;
      if (e.type === 'turn.completed') {
        if (item || e.status !== 'completed') done.resolve(item && e.status === 'completed');
        else void observe().then(() => done.resolve(false));
      }
    };
    this.maintain = receive;
    const poll = setInterval(observe, 30_000);
    try {
      // RPC success only acknowledges submission. The operation has its own turn.
      void this.wire.request('thread/compact/start', { threadId: this.current }).catch((e) => {
        if (!turn) done.reject(e);
      });
      const confirmed = await done.promise;
      return { confirmed, reading: confirmed ? reading : undefined };
    } finally {
      clearTimeout(timer);
      clearInterval(poll);
      this.maintain = undefined;
    }
  }

  private receive(method: string, params: unknown, id?: RpcId) {
    if (this.closed) return;
    if (method === 'account/rateLimits/updated' && record(params) && id === undefined) {
      this.emit({ type: 'quota.updated', limits: limits(params.rateLimits) });
      return;
    }
    if (id === undefined && record(params) && this.review.receive(method, params)) return;
    // A Codex host can emit native helper threads. Never settle or approve work for one of those.
    if (!record(params) || !this.current || params.threadId !== this.current) {
      if (!this.shared && id !== undefined) this.wire.decline(id);
      return;
    }
    const run = this.running;
    if (this.shared && !run?.id) {
      // Ignore foreign server requests entirely. Even a rejection could
      // settle an approval in the user's other client.
      if (id !== undefined || !run?.claim) return;
      const own = run.claim.observe(method, params);
      if (!own) return;
      run.id = own;
      this.emit({ type: 'turn.started', turnId: own });
    }
    if (id !== undefined) {
      if (!run || run.stopping || !run.id || run.id !== params.turnId) {
        if (!this.shared) this.wire.decline(id);
      } else {
        if (
          method === 'item/tool/call' &&
          params.tool !== askTool.name &&
          params.tool !== consultTool.name &&
          !this.requests.tracked(params.tool)
        )
          run.effects = true;
        const files =
          method === 'item/fileChange/requestApproval' && typeof params.itemId === 'string'
            ? run.files.get(params.itemId)
            : undefined;
        this.requests.open(id, method, params, files);
      }
      return;
    }
    if (method === 'serverRequest/resolved') {
      this.requests.resolve(params.requestId);
      return;
    }
    if (this.shared && (params.turnId ?? (record(params.turn) && params.turn.id)) !== run?.id) return;
    const event = notification(method, params);
    if (!event) return;
    if (this.maintain) return this.maintain(event);
    if (event.type === 'engine.failed') throw new Fault(event.code);
    if (!('turnId' in event)) return;
    if (this.finished.has(event.turnId)) {
      if (
        event.type === 'input.observed' ||
        event.type === 'tool.completed' ||
        event.type === 'tool.delta' ||
        event.type === 'message.delta' ||
        event.type === 'message.completed' ||
        event.type === 'usage.updated'
      )
        this.emit(event);
      return;
    }
    if (!run) return;
    if (event.type === 'turn.started' && !run.id) run.id = event.turnId;
    if (event.turnId !== run.id) return;
    if (event.type === 'tool.started' || event.type === 'tool.completed') {
      const item = object(params.item);
      this.native.observe(item, event.type === 'tool.started');
      if (event.type === 'tool.started' && event.files) run.files.set(event.itemId, event.files);
      if (event.type === 'tool.completed') run.files.delete(event.itemId);
      if (item.type === 'commandExecution') {
        this.checkTerminals = true;
        if (event.type === 'tool.started') run.openCommands.add(event.itemId);
        else if (!run.stopping && event.status === 'completed' && event.exitCode === 0 &&
                 run.openCommands.delete(event.itemId)) run.commandCompleted = true;
        else run.effects = true;
        this.host?.capture();
        if (typeof item.processId === 'string') {
          if (event.type === 'tool.started') run.commands.add(item.processId);
          else run.commands.delete(item.processId);
        }
      }
      if (item.type === 'mcpToolCall' && this.bridge?.observe(item, event.type === 'tool.started')) {
        if (item.tool !== askTool.name && item.tool !== consultTool.name && !this.requests.tracked(item.tool))
          run.effects = true;
      } else if (['mcpToolCall', 'fileChange'].includes(String(item.type)))
        run.effects = true;
    }
    if (event.type === 'turn.completed') {
      this.finished.add(event.turnId);
      if (this.finished.size > 32) this.finished.delete(this.finished.values().next().value!);
      run.status = event.status;
      this.requests.cancel(run.id);
      this.bridge?.reset();
      this.running = undefined;
      run.complete();
    }
    this.emit(event);
  }

  async send(
    input: string | (() => { text: string; clientUserMessageId?: string; images?: string[] }),
    options: TurnOptions = {},
  ) {
    if (typeof input === 'string') inputText(input);
    if (this.closed) throw new Fault('engine_closed', 409);
    if (this.busy) throw new Fault('turn_in_progress', 409);
    const completion = Promise.withResolvers<void>();
    const run: Running = {
      stopping: false,
      commands: new Set(),
      openCommands: new Set(),
      commandCompleted: false,
      files: new Map(),
      effects: false,
      done: completion.promise,
      complete: completion.resolve,
    };
    this.native.begin();
    this.running = run;
    try {
      if ((await accountKey(this.wire)) !== this.owner) throw new Fault('profile_changed', 409);
      if (this.shared) await this.shared.idle();
      // Resolve queued text after the last async profile check. A revision or
      // withdrawal during cold start must win before bytes reach the engine.
      const { text, clientUserMessageId, images } = typeof input === 'string' ? { text: input } : input();
      if (this.shared) run.claim = new SharedClaim(string(clientUserMessageId));
      const params: Dict = {
        ...this.boundary,
        threadId: this.current,
        input: [{ type: 'text', text }, ...(images ?? []).map((path) => ({ type: 'localImage', path }))],
        clientUserMessageId,
        model: options.model,
        effort: options.effort,
      };
      const instructions = this.sharedInstructions &&
        [this.sharedInstructions.base, this.sharedInstructions.profile].filter(Boolean).join('\n');
      params.collaborationMode = {
        mode: options.plan ? 'plan' : 'default',
        settings: {
          model: options.model ?? this.model, reasoning_effort: options.effort,
          ...(instructions && { developer_instructions: instructions }),
        },
      };
      const ack = object(await this.wire.request('turn/start', params));
      const id = string(object(ack.turn).id);
      if (run.claim && !(await run.claim.matches(id))) throw new Fault('native_conflict', 409);
      if (run.id && run.id !== id) throw new Fault('wrong_turn');
      // turn/started and even turn/completed may arrive before the RPC response.
      run.id = id;
      return id;
    } catch (e) {
      // An already observed turn outranks a late/lost acknowledgment.
      // A disconnected transport will be reconciled by the runtime.
      if (run.id && e instanceof RpcFault && e.method === 'turn/start' && !e.rejected) return run.id;
      if (this.running === run) {
        this.running = undefined;
        this.bridge?.reset();
      }
      run.complete();
      throw e;
    }
  }

  private target(turnId: string) {
    const run = this.running;
    if (!run || run.stopping || run.id !== turnId) throw new Fault('stale_turn', 409);
    return run;
  }
  async steer(turnId: string, text: string, clientUserMessageId?: string, timeoutMs = 10_000) {
    this.target(turnId);
    const response = object(
      await this.wire.request(
        'turn/steer',
        {
          threadId: this.current,
          expectedTurnId: turnId,
          clientUserMessageId,
          input: [{ type: 'text', text: inputText(text, 160_000) }],
        },
        timeoutMs,
      ),
    );
    if (response.turnId !== turnId) throw new Fault('wrong_turn');
  }
  // A dropped steer acknowledgment and its live item notification can be
  // recovered on the same authenticated connection. Read only the expected
  // turn, never infer non-delivery from absent or incomplete history.
  async checkSteer(turnId: string, clientId: string) {
    if (this.closed) return;
    let itemId: string;
    try {
      const page = object(
        await this.wire.request(
          'thread/turns/list',
          { threadId: this.current, limit: 4, sortDirection: 'desc', itemsView: 'full' },
          2000,
        ),
      );
      if (!Array.isArray(page.data)) return;
      const turns = page.data.filter((turn) => record(turn) && turn.id === turnId);
      const turn = turns[0];
      if (turns.length !== 1 || turn.itemsView !== 'full' || !Array.isArray(turn.items)) return;
      const inputs = turn.items.filter(
        (item: unknown) => record(item) && item.type === 'userMessage' && item.clientId === clientId,
      );
      if (inputs.length !== 1 || typeof inputs[0].id !== 'string' || !inputs[0].id) return;
      itemId = inputs[0].id;
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return;
    }
    if (!this.closed) this.emit({ type: 'input.observed', turnId, itemId, clientId });
  }

  answer(requestId: string, value: Answer) {
    this.requests.answer(requestId, value);
  }

  // An interrupt receipt cannot prove a command exited. Retire this conversation's host
  // and check its local descendants separately; external effects remain unverified.
  async interrupt(turnId: string): Promise<StopResult> {
    const run = this.target(turnId);
    run.stopping = true;
    this.bridge?.reset();
    this.host?.capture();
    const commands = [...run.commands];
    const interrupt = this.wire.request('turn/interrupt', { threadId: this.current, turnId }, 1500);
    const stops = this.shared
      ? []
      : commands.map((processId) =>
          this.wire.request(
            'thread/backgroundTerminals/terminate',
            { threadId: this.current, processId },
            1500,
          ),
        );
    await Promise.allSettled([interrupt, ...stops]);
    if (!run.status) await Promise.race([run.done, delay(750)]);
    const native = await this.native.status(this.wire);
    const exited = await this.close();
    return {
      model: run.status === 'interrupted' ? 'interrupted' : run.status ? 'ended' : 'unknown',
      localProcesses:
        exited && !(this.shared && (commands.length || this.checkTerminals)) ? 'exited' : 'unknown',
      effects: run.effects || run.commandCompleted || run.openCommands.size ? 'unknown' : 'none',
      ...(!run.effects && run.commandCompleted && !run.openCommands.size && !commands.length &&
        run.status === 'interrupted' && !this.shared && {finishedCommandsOnly:true as const}),
      ...(native ? { native } : {}),
    };
  }

  close(): Promise<boolean> {
    if (!this.closing) {
      this.closed = true;
      this.maintain?.({ type: 'engine.failed', code: 'engine_disconnected' });
      this.host?.capture();
      this.requests.cancel();
      this.bridge?.close();
      this.wire.end();
      // A shared close only releases our subscription. Never kill the
      // desktop daemon, its descendants or an external terminal.
      this.closing = this.host ? this.host.close() : Promise.resolve(true);
    }
    return this.closing;
  }
}
