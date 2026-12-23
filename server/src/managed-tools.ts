import { observeShell } from './work/failure-loop.ts';
import { serverVersion } from './version.ts';
import { callHelp } from './service-outcome.ts';
import { maxManagedCommand } from './work/approval.ts';
import { lstatSync } from 'node:fs';
import { join, relative, resolve as resolvePath } from 'node:path';
import { record, type Dict } from './common.ts';
import type { EngineEvent, Answer } from './codex/events.ts';
import type { NativePolicy } from './codex/host.ts';
import { toolContent, askTool, consultTool, Requests, type LocalTool, type ToolReply } from './codex/requests.ts';
import type { RpcId } from './codex/wire.ts';

export type Managed = {
  cwd: string;
  instructions: string;
  tools: LocalTool[];
  policy: NativePolicy;
  approvals: boolean;
  protectedWrite?: (path:string)=>boolean;
  outstandingReport?: () => {taskId:string; version:number} | undefined;
  attachmentPath?: (path: string) => boolean;
};

// A request to cross a workspace boundary cannot be granted by a broad
// "allow edits" answer. Also reject redirects via existing directory links.
function localPath(cwd: string, value: unknown) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.split('/').includes('..')) return;
  const file = relative(cwd, resolvePath(cwd, value));
  let dir = cwd;
  for (const part of file.split('/')) {
    if (!part || part.startsWith('.botmeld-') || ['..', '.git', '.agents', '.claude', '.gemini', '.botmeld', '.mcp.json'].includes(part))
      return;
    dir = join(dir, part);
    let st;
    try {
      st = lstatSync(dir, { throwIfNoEntry: false });
    } catch {
      return;
    }
    if (st && !(st.isDirectory() || (st.isFile() && st.nlink === 1))) return;
  }
  return file;
}

// Claude's SDK and ACP both use a dedicated process per member. Only this
// process can invoke these closures. Never accept a caller ID from a model.
export class ManagedTools {
  readonly catalog;
  readonly requests: Requests;
  readonly config: Managed;
  private readonly active: () => string | undefined;
  private readonly emit: (e: EngineEvent) => void;
  private readonly authorizations = new Map<RpcId, (approved: boolean) => void>();
  private readonly pending = new Map<string, ToolReply>();
  private readonly seen = new Set<string>();
  private readonly names = new Map<string, string>();
  effects = false;
  reportOnly = false;
  commandLimitHit = false;
  constructor(config: Managed, active: () => string | undefined, emit: (event: EngineEvent) => void) {
    this.config = config;
    this.active = active;
    this.emit = emit;
    this.catalog = [
      askTool,
      ...(config.tools.some((t) => t.name === 'work_current') ? [consultTool] : []),
      ...config.tools,
    ].map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const settle = (id: RpcId, yes: boolean) => {
      const resolve = this.authorizations.get(id);
      this.authorizations.delete(id);
      resolve?.(yes);
    };
    this.requests = new Requests(
      { respond: (id, r) => settle(id, r.decision === 'accept'), decline: (id) => settle(id, false) },
      emit,
      config.tools,
    );
  }
  begin() {
    this.reportOnly = false;
    this.commandLimitHit = false;
    this.effects = false;
    this.seen.clear();
  }
  end() {
    this.requests.cancel();
    this.pending.clear();
    this.authorizations.clear();
    this.names.clear();
  }
  answer(id: string, answer: Answer) {
    this.requests.answer(id, answer);
  }
  cancel(id: string) {
    this.requests.resolve(id, 'cancelled');
    this.authorizations.delete(id);
    const pending = this.pending.get(id);
    if (pending) this.requests.resolve(pending, 'cancelled');
    this.pending.delete(id);
  }
  call(name: string, args: Dict, reply: ToolReply) {
    const turnId = this.active();
    if (!turnId || !this.catalog.some((t) => t.name === name)) return reply(false, 'tool_unavailable');
    if (this.reportOnly && name !== 'work_submit' && name !== 'work_current') return reply(false,'report_only');
    if (name === 'tool_call') {
      // ACP can produce alias fields. Never infer the grant version or invent an operation key.
      if (Object.hasOwn(args, 'idempotencyKey') && !Object.hasOwn(args, 'key')) {
        const { idempotencyKey, ...rest } = args;
        args = { ...rest, key: idempotencyKey };
      }
      if (
        Object.keys(args).length !== 4 ||
        typeof args.toolId !== 'string' ||
        typeof args.key !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(args.key) ||
        !Number.isSafeInteger(args.version) ||
        !record(args.arguments)
      )
        return reply(false, 'Not dispatched. ' + callHelp);
    }
    // Some ACP clients expose MCP names without the argument schema. Return
    // the contract on validation failure, never fill in a version or a key.
    const respond: ToolReply = (ok, text, image) => {
      if (!ok && ['unknown_field', 'missing_field', 'invalid_id', 'invalid_text'].includes(text)) {
        if (name === 'work_current') return reply(false, text + '. Use work_current with no arguments: {}');
        if (name === 'work_control') return reply(false, text +
          '. Required: key (string such as review), taskId (string), version (integer), action. For accept use ONLY these four. For rework add text (feedback).');
        if (name === 'work_submit') return reply(false, text +
          '. Use only key (string such as final), taskId (string), version (integer), summary (short text), markdown (full evidence as text). Get taskId and version from work_current({}).');
      }
      if (!ok && text === 'action_unavailable' && name === 'work_control')
        return reply(false, text + '. Read work_read for task status, responsible Bot and allowed actions. Never reopen an accepted report. Check work_list.followUp for a remaining authorized step.');
      reply(ok, text, image);
    };
    this.requests.open(respond, 'item/tool/call', { turnId, tool: name, arguments: args });
  }
  sdk(id: string, msg: Dict, respond: (r: Dict) => void) {
    const send = (result: Dict) => respond({ jsonrpc: '2.0', id: msg.id, result });
    if (msg.method === 'initialize')
      return send({
        protocolVersion: record(msg.params) ? msg.params.protocolVersion : undefined,
        capabilities: { tools: {} },
        serverInfo: { name: 'botmeld', version: serverVersion },
      });
    if (msg.method === 'tools/list') return send({ tools: this.catalog });
    if (msg.method === 'ping' || String(msg.method).startsWith('notifications/')) return send({});
    if (
      msg.method !== 'tools/call' ||
      !record(msg.params) ||
      typeof msg.params.name !== 'string' ||
      !record(msg.params.arguments ?? {}) ||
      this.seen.has(id) ||
      this.seen.size >= 4096 ||
      this.pending.size >= 32
    )
      return respond({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'tool_unavailable' } });
    this.seen.add(id);
    const reply: ToolReply = (ok, text, image) => {
      this.pending.delete(id);
      send({ isError: !ok, content: toolContent(text, image) });
    };
    this.pending.set(id, reply);
    this.call(msg.params.name, (msg.params.arguments ?? {}) as Dict, reply);
  }
  permission(id: RpcId, name: string, input: Dict, resolve: (ok: boolean, reason?: string) => void, locations?: unknown) {
    const turnId = this.active();
    if (!turnId || this.authorizations.has(id)) return resolve(false);
    if (this.reportOnly && !/^mcp(?:__botmeld__|_botmeld_)work_(current|submit)$/.test(name)) return resolve(false);
    if (this.catalog.some((t) => name === 'mcp__botmeld__' + t.name || name === 'mcp_botmeld_' + t.name))
      return resolve(true);
    const { cwd, policy, approvals } = this.config;
    const permittedPath = (value:unknown) => {
      if (typeof value !== 'string' || !value) return false;
      const absolute = resolvePath(cwd,value);
      if (policy.account && /\/(?:\.ssh\/id_[^/]+|\.aws\/credentials|\.netrc|\.env|\.credentials\.json)$/.test(absolute))return false;
      return !!localPath(cwd,value) || (!!policy.account && !!localPath('/',absolute));
    };
    if (['Read', 'read', 'read_file'].includes(name)) {
      // ACP versions use different input field names. A location without
      // an explicit target can authorize only a live attachment copy.
      // Never trust a title, an ambiguous operation or a batch of paths.
      const fields = ['file_path', 'Path', 'path', 'filePath', 'FilePath', 'AbsolutePath', 'absolutePath', 'absolute_path', 'TargetFile'];
      const paths = fields.filter(k => Object.hasOwn(input, k)).map(k => input[k]);
      if (locations !== undefined) {
        if (!Array.isArray(locations) || locations.length > 1) return resolve(false);
        for (const location of locations) paths.push(record(location) ? location.path : undefined);
      }
      const [file] = paths;
      if (typeof file !== 'string' || paths.some(p => p !== file)) return resolve(false);
      const explicit = fields.some(k => input[k] === file) && (name === 'Read' || file.startsWith('/'));
      return resolve((explicit && permittedPath(file)) || this.config.attachmentPath?.(file) === true);
    }
    if (name === 'WebSearch') return resolve(policy.web);
    if (name === 'Glob' || name === 'Grep')
      return resolve(!input.path || input.path === cwd || permittedPath(input.path));
    if (!policy.write) return resolve(false);
    if (['Write', 'Edit', 'edit'].includes(name)) {
      const target=input.file_path ?? input.Path;
      const allowed = permittedPath(target);
      if (allowed && typeof target==='string' && this.config.protectedWrite?.(resolvePath(cwd,target))) {
        if (!approvals) return resolve(false);
        this.authorizations.set(id,ok=>{if(ok)this.effects=true;resolve(ok);});
        this.requests.open(id,'item/fileChange/requestApproval',{turnId,itemId:String(id),cwd},
          [{path:resolvePath(cwd,target),operation:'update'}]);
        return;
      }
      if (allowed) this.effects = true;
      return resolve(allowed);
    }
    const command = name === 'Bash' ? input.command : name === 'execute' ? input.CommandLine : undefined;
    if (
      !approvals ||
      typeof command !== 'string' ||
      !command.trim() ||
      input.run_in_background ||
      input.dangerouslyDisableSandbox ||
      (input.Cwd !== undefined && (typeof input.Cwd !== 'string' || !input.Cwd.startsWith('/') ||
        input.Cwd.length > 4096 || /[\x00-\x1f]/.test(input.Cwd)))
    )
      return resolve(false);
    const limit=policy.account?128_000:maxManagedCommand;
    if (command.length > limit) {
      this.commandLimitHit = true;
      return resolve(false, 'BotMeld command input exceeds ' + limit +
        ' characters. Not executed. Use a shorter request within existing permissions. Never bypass a denial.');
    }
    this.authorizations.set(id, (ok) => {
      if (ok) this.effects = true;
      resolve(ok);
    });
    this.requests.open(id, 'item/commandExecution/requestApproval', {
      turnId,
      itemId: String(id),
      command,
      cwd: input.Cwd ?? cwd,
      managedWorkingDirectory: input.Cwd !== undefined && input.Cwd !== cwd,
    });
  }
  activity(id: unknown, name: unknown, status: unknown, raw: unknown, output?: unknown) {
    const turnId = this.active();
    if (!turnId || typeof id !== 'string' || !id || id.length > 512) return;
    const previous = this.names.get(id);
    const tool = previous ?? (typeof name === 'string' ? name.slice(0, 150) : '');
    if (!tool) return;
    const done = status === 'completed' || status === 'failed' || status === 'cancelled';
    if (!done && previous) return;
    if (!done) this.names.set(id, tool);
    else this.names.delete(id);
    const input = record(raw) ? raw : {};
    const path = localPath(this.config.cwd, input.file_path ?? input.Path);
    const command = input.command ?? input.CommandLine;
    const write = ['Write', 'Edit', 'edit', 'Bash', 'execute', 'Agent', 'Task'].includes(tool);
    if (write) this.effects = true;
    const event: Extract<EngineEvent, {type:'tool.started'|'tool.completed'}> = {
      type: done ? 'tool.completed' : 'tool.started',
      turnId,
      itemId: id,
      tool,
      status: done ? String(status) : 'inProgress',
      ...(typeof command === 'string' &&
        ['Bash', 'execute'].includes(tool) && { command: command.slice(0, 2048) }),
      ...(path && write && { files: [{ path, operation: 'update' }] }),
    };
    observeShell(event, command, input.Cwd ?? input.cwd ?? this.config.cwd, status === 'failed' ? output : undefined);
    this.emit(event);
  }
}
