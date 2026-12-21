import { serverVersion } from './version.ts';
import { outcome } from './service-outcome.ts';
import { isAbsolute } from 'node:path';
import { Host } from './codex/host.ts';
import { RpcFault } from './codex/rpc-fault.ts';
import { Wire } from './codex/wire.ts';
import { digest, Fault, record, type Dict } from './common.ts';
import { maxFrame, McpHttp, modern, SessionExpired, validateEndpoint } from './mcp-http.ts';

export { validateEndpoint };
export interface McpSpec {
  url: string;
  token?: string;
}
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Dict;
  readOnly?: boolean;
}
export interface McpLaunch {
  command: string;
  args?: string[];
  cwd: string;
}
export interface McpOptions {
  timeoutMs?: number;
  idleMs?: number;
  // Supplied by the server operator only. The registry sees just stdio://<alias>.
  stdio?: Record<string, McpLaunch>;
  // In-process test harness only. Never read from service configuration or env.
  testLoopbackPort?: number;
}

const clientInfo = { name: 'BotMeld', version: serverVersion };
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const namePattern = /^[A-Za-z0-9_.-]{1,128}$/;

class McpStdio {
  private readonly host: Host;
  private readonly wire: Wire;
  private serial = 0;
  failed = false;

  constructor(launch: McpLaunch) {
    this.host = new Host({
      bin: launch.command,
      args: launch.args ?? [],
      cwd: launch.cwd,
      env: { PATH: '/usr/bin:/bin' },
    });
    this.wire = new Wire(
      this.host.child,
      (method, _params, id) => {
        if (id === undefined) return;
        if (method === 'ping') this.wire.respond(id, {});
        else this.wire.decline(id);
      },
      () => {
        this.failed = true;
      },
      maxFrame,
      true,
    );
  }

  async request(method: string, params: Dict, _version: string, signal: AbortSignal): Promise<Dict> {
    if (method.startsWith('notifications/')) {
      this.wire.notify(method, params);
      return {};
    }
    // Wire assigns serial IDs to requests only. No other writer owns this pipe.
    const requestId = ++this.serial;
    const cancel = () => {
      try {
        if (method !== 'initialize') this.wire.notify('notifications/cancelled', { requestId });
      } catch {
        // The process can exit or close stdin concurrently with cancellation.
      } finally {
        this.wire.end();
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await this.wire.request(method, params, 120_000);
      if (!record(result)) throw new Fault('mcp_protocol');
      return result;
    } catch (error) {
      if (error instanceof RpcFault && error.rejected) throw new Fault('mcp_rpc');
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async close() {
    const stopped = this.host.close();
    this.wire.end();
    await stopped;
  }
}

// Strip secrets before slicing or serializing any upstream-controlled data.
// RPC errors, instructions, stderr, non-text blocks and response metadata are
// never forwarded. Tool annotations are hints and cannot confer authorization.
function scrub(value: string, secrets: string[]) {
  for (const secret of secrets) value = value.replaceAll(secret, '[redacted]');
  return value.replace(/\bBearer[ \t]+[\w./~+%=-]+/gi, 'Bearer [redacted]');
}

function cleanSchema(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 32) throw new Fault('mcp_too_large');
  if (Array.isArray(value)) return value.map((child) => cleanSchema(child, secrets, depth + 1));
  if (record(value)) {
    const entries = Object.entries(value).map(([key, child]) => {
      if (scrub(key, secrets) !== key) throw new Fault('mcp_protocol');
      return [key, cleanSchema(child, secrets, depth + 1)];
    });
    return Object.fromEntries(entries);
  }
  return typeof value === 'string' ? scrub(value, secrets) : value;
}

function output(result: Dict, secrets: string[], url: string) {
  if (result.resultType !== undefined && result.resultType !== 'complete') throw new Fault('mcp_protocol');
  if (result.isError !== undefined && typeof result.isError !== 'boolean') throw new Fault('mcp_protocol');
  let text: string;
  if (Array.isArray(result.content) && result.content.some((c) => record(c) && c.type === 'text')) {
    text = result.content
      .map((c) => {
        if (!record(c) || c.type !== 'text') return '[non-text content omitted]';
        if (typeof c.text !== 'string') throw new Fault('mcp_protocol');
        return c.text;
      })
      .join('\n');
  } else if ('structuredContent' in result) {
    text = JSON.stringify(cleanSchema(result.structuredContent, secrets));
  } else if (Array.isArray(result.content)) {
    text = result.content.length ? '[non-text content omitted]' : '';
  } else throw new Fault('mcp_protocol');
  const details = outcome(url, text, result.isError === true);
  const structured = record(result.structuredContent) ? outcome(url, result.structuredContent, false) : {};
  const state = structured.problem || (!details.problem && structured.empty) ? structured : details;
  const bytes = Buffer.from(scrub(text, secrets));
  const max = 8192;
  return {
    text: new TextDecoder().decode(bytes.subarray(0, max), { stream: true }),
    truncated: bytes.length > max,
    isError: !!state.problem,
    ...state,
  };
}

class Session {
  readonly transport: McpHttp | McpStdio;
  readonly url: string;
  readonly life = new AbortController();
  readonly token?: string;
  version = '';
  busy = false;
  dispatched = false;
  timer?: NodeJS.Timeout;

  constructor(spec: McpSpec, launch?: McpLaunch, testPort?: number) {
    this.url = spec.url;
    this.token = spec.token;
    this.transport = launch ? new McpStdio(launch) : new McpHttp(spec.url, spec.token, testPort);
  }

  get secrets() {
    const id = this.transport instanceof McpHttp && this.transport.session;
    const secrets = [...(this.token ? [this.token] : []), ...(id ? [id] : [])];
    return [...new Set(secrets.flatMap((value) => [value, encodeURIComponent(value)]))].sort(
      (a, b) => b.length - a.length,
    );
  }

  async start(signal: AbortSignal) {
    if (this.version) return;
    let result: Dict;
    try {
      result = await this.request(
        'initialize',
        { protocolVersion: versions[0], clientInfo, capabilities: {} },
        signal,
      );
    } catch (error) {
      // 2026-07-28 servers may reject the legacy handshake. Probe only
      // during setup. Never switch protocol or replay after tools/call.
      if (!(error instanceof Fault && error.code === 'mcp_rpc')) throw error;
      this.version = modern;
      const discovered = await this.request('server/discover', {}, signal);
      if (!record(discovered.capabilities) || !record(discovered.capabilities.tools))
        throw new Fault('mcp_protocol');
      return;
    }
    if (typeof result.protocolVersion !== 'string' || !versions.includes(result.protocolVersion))
      throw new Fault('mcp_protocol');
    this.version = result.protocolVersion;
    await this.request('notifications/initialized', {}, signal);
  }

  request(method: string, params: Dict, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.version === modern) {
      params._meta = {
        'io.modelcontextprotocol/protocolVersion': modern,
        'io.modelcontextprotocol/clientInfo': clientInfo,
        'io.modelcontextprotocol/clientCapabilities': {},
      };
    }
    if (method === 'tools/call') this.dispatched = true;
    return this.transport.request(method, params, this.version, signal);
  }

  async list(signal: AbortSignal) {
    const tools = new Map<string, McpTool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let size = 0;
    do {
      const result = await this.request('tools/list', cursor ? { cursor } : {}, signal);
      if (!Array.isArray(result.tools)) throw new Fault('mcp_protocol');
      size += Buffer.byteLength(JSON.stringify(result.tools));
      if (size > 8 * 1024 * 1024 || result.tools.length + tools.size > 4096) throw new Fault('mcp_too_large');
      const secrets = this.secrets;
      for (const tool of result.tools) {
        if (
          !record(tool) ||
          typeof tool.name !== 'string' ||
          !namePattern.test(tool.name) ||
          scrub(tool.name, secrets) !== tool.name ||
          tools.has(tool.name) ||
          !record(tool.inputSchema) ||
          (tool.inputSchema.type !== undefined && tool.inputSchema.type !== 'object')
        )
          throw new Fault('mcp_protocol');
        const schema = JSON.stringify(tool.inputSchema);
        if (Buffer.byteLength(schema) > 128 * 1024) throw new Fault('mcp_too_large');
        // Mirroring tool input into proxy-visible headers needs a separate policy.
        if (
          this.version === modern &&
          this.transport instanceof McpHttp &&
          schema.includes('"x-mcp-header":')
        )
          continue;
        const hint = record(tool.annotations) ? tool.annotations.readOnlyHint : undefined;
        tools.set(tool.name, {
          name: tool.name,
          description: scrub(typeof tool.description === 'string' ? tool.description : '', secrets).slice(
            0,
            2048,
          ),
          inputSchema: cleanSchema(tool.inputSchema, secrets) as Dict,
          ...(typeof hint === 'boolean' ? { readOnly: hint } : {}),
        });
      }
      if (result.nextCursor === undefined) break;
      if (
        typeof result.nextCursor !== 'string' ||
        !result.nextCursor ||
        result.nextCursor.length > 4096 ||
        cursors.has(result.nextCursor)
      )
        throw new Fault('mcp_protocol');
      if (cursors.size >= 127) throw new Fault('mcp_too_large');
      cursor = result.nextCursor;
      cursors.add(cursor);
    } while (cursor);
    return [...tools.values()];
  }
}

export class McpClient {
  private readonly options: McpOptions;
  private readonly sessions = new Map<string, Session>();
  private readonly closing = new Set<Promise<void>>();
  private closed = false;

  constructor(options: McpOptions = {}) {
    this.options = options;
  }

  validate(url: string) {
    if (typeof url !== 'string' || !/^stdio:\/\/[a-z][a-z0-9_-]{0,63}$/.test(url))
      return validateEndpoint(url);
    const key = url.slice('stdio://'.length);
    const launch = this.options.stdio && Object.hasOwn(this.options.stdio, key) && this.options.stdio[key];
    if (
      !launch ||
      typeof launch.command !== 'string' ||
      !isAbsolute(launch.command) ||
      typeof launch.cwd !== 'string' ||
      !isAbsolute(launch.cwd) ||
      (launch.args !== undefined &&
        (!Array.isArray(launch.args) || launch.args.some((arg) => typeof arg !== 'string')))
    )
      throw new Fault('mcp_endpoint_invalid', 400);
    return url;
  }

  list(spec: McpSpec, signal: AbortSignal): Promise<McpTool[]> {
    return this.withSession(spec, null, signal, async (session, current) => {
      try {
        return await session.list(current);
      } catch (error) {
        // A 404 on a stateful discovery session explicitly retires that ID.
        // Only a read-only listing may be restarted, with a fresh cursor.
        if (!(error instanceof SessionExpired)) throw error;
        session.version = '';
        await session.start(current);
        return session.list(current);
      }
    });
  }

  async call(spec: McpSpec, tool: string, args: Dict, identity: string, signal: AbortSignal) {
    if (!identity || typeof tool !== 'string' || !namePattern.test(tool) || !record(args))
      throw new Fault('mcp_protocol', 400);
    let bytes: number;
    try {
      bytes = Buffer.byteLength(JSON.stringify(args));
    } catch {
      throw new Fault('mcp_protocol', 400);
    }
    if (bytes > 256 * 1024) throw new Fault('mcp_too_large', 400);
    return this.withSession(spec, identity, signal, async (session, current) => {
      const result = await session.request('tools/call', { name: tool, arguments: args }, current);
      return output(result, session.secrets, spec.url);
    });
  }

  private async withSession<T>(
    spec: McpSpec,
    identity: string | null,
    signal: AbortSignal,
    run: (session: Session, signal: AbortSignal) => Promise<T>,
  ) {
    if (this.closed || signal.aborted) throw new Fault('mcp_cancelled', 409);
    const url = this.validate(spec.url);
    const local = url.startsWith('stdio://');
    if (
      spec.token !== undefined &&
      (local || typeof spec.token !== 'string' || !/^[!-~]{1,8192}$/.test(spec.token))
    )
      throw new Fault('mcp_auth', 400);
    const key = digest([url, spec.token, identity]);
    let session = this.sessions.get(key);
    if (session?.busy) throw new Fault('mcp_busy', 429);
    if (session?.transport instanceof McpStdio && session.transport.failed) {
      this.drop(key, session);
      session = undefined;
    }
    if (!session) {
      if (this.closing.size >= 12) throw new Fault('mcp_busy', 429);
      if (this.sessions.size >= 12) {
        const idle = [...this.sessions].find(([, value]) => !value.busy);
        if (!idle) throw new Fault('mcp_busy', 429);
        this.drop(...idle);
      }
      try {
        const launch = local ? this.options.stdio![url.slice('stdio://'.length)] : undefined;
        session = new Session({ ...spec, url }, launch, this.options.testLoopbackPort);
      } catch {
        throw new Fault('mcp_unavailable');
      }
      this.sessions.set(key, session);
    }
    session.busy = true;
    session.dispatched = false;
    clearTimeout(session.timer);
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000);
    const current = AbortSignal.any([signal, timeout, session.life.signal]);
    try {
      await session.start(current);
      const result = await run(session, current);
      current.throwIfAborted();
      session.busy = false;
      session.timer = setTimeout(() => this.drop(key, session), this.options.idleMs ?? 60_000).unref();
      return result;
    } catch (error) {
      const cancelled = signal.aborted || session.life.signal.aborted;
      this.drop(key, session, error instanceof Fault && error.code === 'mcp_auth');
      if (cancelled) throw new Fault('mcp_cancelled', 409);
      if (error instanceof SessionExpired) throw error;
      if (
        error instanceof Fault &&
        ['mcp_auth', 'mcp_forbidden', 'mcp_rate_limited', 'mcp_rpc', 'mcp_endpoint_invalid'].includes(
          error.code,
        )
      )
        throw error;
      if (session.dispatched) throw new Fault('mcp_uncertain');
      if (timeout.aborted) throw new Fault('mcp_timeout', 504);
      if (error instanceof Fault && error.code.startsWith('mcp_')) throw error;
      throw new Fault('mcp_unavailable');
    }
  }

  private drop(key: string, session: Session, revoked = false) {
    if (this.sessions.get(key) !== session) return;
    this.sessions.delete(key);
    clearTimeout(session.timer);
    session.life.abort();
    const done = session.transport.close(session.version, revoked);
    this.closing.add(done);
    void done.finally(() => this.closing.delete(done));
  }

  invalidate(url: string) {
    const endpoint = URL.parse(url)?.href ?? url;
    for (const [key, session] of this.sessions) if (session.url === endpoint) this.drop(key, session, true);
  }

  async close() {
    this.closed = true;
    for (const [key, session] of this.sessions) this.drop(key, session);
    await Promise.all(this.closing);
  }
}
