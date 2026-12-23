import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { displayable } from '../repositories/paths.ts';
import { delay, digest, Fault, object, record, type Dict } from '../common.ts';
import {
  bound,
  directory,
  finish,
  launchPersonal,
  nativeId,
  page,
  personalEnv,
  stamp,
  worktree,
  type PersonalCLI,
} from './personal.ts';
import type {
  NativeExecution,
  NativeIdentity,
  NativeMessage,
  NativeProvider,
  NativeResult,
  NativeThread,
} from './provider.ts';

const engine = 'claude';
const exec = promisify(execFile);
const unavailable = () => new Fault('native_unavailable', 503);
const unverified = () => new Fault('native_unverified', 409);
const changed = () => new Fault('native_changed', 409);
const missing = () => new Fault('native_not_found', 404);
const busy = () => new Fault('native_busy', 409);
const launchFlags = [
  '-p',
  '--verbose',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--include-partial-messages',
  '--replay-user-messages',
  '--permission-prompt-tool',
  'stdio',
];

function fingerprint(cwd: string, config: string, version: string, tree = worktree(cwd)) {
  return digest([
    engine,
    version,
    tree,
    directory(config),
    ...[
      join(config, 'settings.json'),
      join(config, 'settings.local.json'),
      join(config, 'plugins', 'installed_plugins.json'),
      join(cwd, '.claude', 'settings.json'),
      join(cwd, '.claude', 'settings.local.json'),
      join(cwd, '.mcp.json'),
    ].map((path) => stamp(path)),
  ]);
}

async function identify(cwd: string, options: PersonalCLI) {
  const env = personalEnv(options);
  const bin = options.bin ?? 'claude';
  const run = (args: string[]) =>
    exec(bin, args, { env, cwd: env.HOME, timeout: 10000, maxBuffer: 64 * 1024 });
  directory(cwd);
  try {
    const [auth, v] = await Promise.all([run(['auth', 'status', '--json']), run(['--version'])]);
    const data = object(JSON.parse(auth.stdout));
    const { configDirectory: config, projectsDirectory: projects, email, orgId, apiProvider } = data;
    const version = v.stdout.match(/^(\d+\.\d+\.\d+)\b/)?.[1];
    if (
      data.loggedIn !== true ||
      typeof config !== 'string' ||
      typeof projects !== 'string' ||
      typeof email !== 'string' ||
      !email ||
      typeof orgId !== 'string' ||
      !orgId ||
      typeof apiProvider !== 'string' ||
      !version
    )
      throw unverified();
    directory(projects);
    const account = digest([engine, apiProvider, orgId, email]);
    const tree = worktree(cwd);
    const profile = fingerprint(cwd, config, version, tree);
    // Initialising git in an existing project preserves its directory. Older
    // links have only a profile, so reproduce the exact old hash as evidence.
    const beforeGit = Array.isArray(tree[1]) && tree[1].length === 3
      ? fingerprint(cwd, config, version, [tree[0]!, null])
      : undefined;
    return {
      env,
      bin,
      cwd,
      version,
      config,
      projects,
      profile,
      beforeGit,
      account,
      org: digest(orgId),
      login: digest([apiProvider, email, data.orgName]),
    };
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw unavailable();
  }
}
type Context = Awaited<ReturnType<typeof identify>>;

// Claude encodes the path as a project folder name. This is just an index:
// /a-b and /a/b can collide, so always verify the records inside as well.
function folder(c: Pick<Context, 'cwd' | 'projects'>) {
  const slug = c.cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const path = join(c.projects, slug);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  directory(path);
  return path;
}

// A disconnected stream can lose the final result after Claude has already
// committed the summary. Look only at new, complete records on the same file.
export function watchClaudeBoundary(config: string, cwd: string, id: string) {
  return journalEvidence(config, cwd, id);
}

// A resumed Claude session may redistribute tokens among messages, tools
// and instructions. Only a later root message or fold changes its idle clock.
export function claudeAdvanced(config: string, cwd: string, id: string, completedAt: number) {
  return journalEvidence(config, cwd, id, completedAt)?.() ?? false;
}

function journalEvidence(config: string, cwd: string, id: string, completedAt?: number) {
  if (!nativeId.test(id)) return;
  try {
    const dir = folder({ cwd, projects: join(config, 'projects') });
    if (!dir) return;
    const file = join(dir, id + '.jsonl');
    const start = lstatSync(file);
    if (!start.isFile() || start.nlink !== 1) return;
    let offset = completedAt === undefined ? start.size : 0;
    const since = Date.now();
    return () => {
      let fd: number | undefined;
      try {
        directory(dir);
        fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = fstatSync(fd);
        if (info.dev !== start.dev || info.ino !== start.ino || info.nlink !== 1 || info.size <= offset)
          return false;
        // Skip oversized message bodies. Never parse a truncated record as evidence.
        const pos = Math.max(offset, info.size - 2 * 1024 * 1024);
        const buf = Buffer.alloc(info.size - pos);
        const bytes = buf.subarray(0, readSync(fd, buf, 0, buf.length, pos));
        const end = bytes.lastIndexOf(10);
        if (end < 0) return false;
        const from = pos === offset ? 0 : bytes.indexOf(10) + 1;
        offset = pos + end + 1;
        const lines = bytes.toString('utf8', from, end).split('\n');
        for (const line of lines.reverse()) {
          if (completedAt === undefined && !line.includes('compact_boundary')) continue;
          let event: unknown;
          try { event = JSON.parse(line); } catch { continue; }
          if (!record(event) || event.sessionId !== id || event.isSidechain ||
              typeof event.timestamp !== 'string') continue;
          const at = Date.parse(event.timestamp);
          const boundary = event.type === 'system' && event.subtype === 'compact_boundary';
          if (completedAt !== undefined) {
            if (at > completedAt && (boundary || event.type === 'assistant' ||
                (event.type === 'user' && !event.isMeta))) return true;
          } else if (boundary && event.cwd === cwd && at >= since &&
                     record(event.compactMetadata) && event.compactMetadata.trigger === 'manual') return true;
        }
      } catch {
        // The journal is optional. The live protocol still works without it.
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
      return false;
    };
  } catch {
    return;
  }
}

function registrationIndex(c: Context, ownPid?: number) {
  const dir = join(c.config, 'sessions');
  const other = new Set<string>();
  let own: string | undefined;
  try {
    directory(dir);
    for (const name of readdirSync(dir)) {
      if (!/^[1-9]\d*\.json$/.test(name)) continue;
      const pid = Number(name.slice(0, -5));
      if (!Number.isSafeInteger(pid) || pid > 2147483647) throw unverified();
      // Signal zero only checks process existence. Do not send any signal
      // to an externally registered process, even if its PID matches.
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') continue;
        throw unverified();
      }
      const path = join(dir, name);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024) throw unverified();
      const registration = object(
        JSON.parse(readFileSync(path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW })),
      );
      if (registration.pid !== pid || typeof registration.sessionId !== 'string') throw unverified();
      if (
        pid === ownPid &&
        registration.cwd === c.cwd &&
        registration.version === c.version &&
        registration.entrypoint === 'sdk-cli'
      )
        own = registration.sessionId;
      else other.add(registration.sessionId);
    }
  } catch {
    return () => 'unknown' as const;
  }
  return (id: string): NativeThread['state'] =>
    other.has(id) ? 'busy' : ownPid === undefined || own === id ? 'idle' : 'unknown';
}
function active(c: Context, id: string, pid?: number) {
  return registrationIndex(c, pid)(id);
}

// Read native JSONL without materializing full API request snapshots, tool
// results, private reasoning, file attachments or system prompt records.
function historyItem(item: Dict, messages: NativeMessage[]) {
  const msg = item.message;
  if (
    !record(msg) ||
    msg.role !== item.type ||
    typeof item.uuid !== 'string' ||
    item.isMeta ||
    item.isCompactSummary ||
    item.isVisibleInTranscriptOnly ||
    item.isApiErrorMessage
  )
    return;
  const at = typeof item.timestamp === 'string' ? Date.parse(item.timestamp) : NaN;
  const blocks = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : msg.content;
  if (!Array.isArray(blocks)) return;
  for (let n = 0; n < blocks.length; n++) {
    const part = blocks[n];
    if (!record(part)) continue;
    const role = part.type === 'tool_use' ? 'tool' : msg.role === 'user' ? 'user' : 'assistant';
    const text = part.type === 'text' ? part.text : part.type === 'tool_use' ? part.name : undefined;
    if (typeof text === 'string' && text.trim())
      messages.push({ id: digest([item.uuid, n]), role, text, at: Number.isFinite(at) ? at : undefined });
  }
}

function nativeFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || !stat.size) throw missing();
  return { updatedAt: stat.mtimeMs, stamp: stamp(path, true), size: stat.size };
}

// Discovery samples only bounded metadata from the head and tail. Reading
// and sending revalidate the whole selected session before exposing anything.
async function journal(c: Context, id: string, scan?: ReturnType<typeof registrationIndex>, ownPid?: number) {
  const metadata = scan !== undefined;
  if (!nativeId.test(id)) throw missing();
  const dir = folder(c);
  if (!dir) throw missing();
  const path = join(dir, id + '.jsonl');
  const file = nativeFile(path);
  if (file.size > 128 * 1024 * 1024) throw new Fault('native_unsupported', 409);
  const messages: NativeMessage[] = [];
  // Claude can change directories within a single journal. A verified
  // descendant is valid historical context, never a new launch directory.
  const children = new Set<string>();
  let mode: string | undefined, owner: string | undefined, model: string | undefined;
  let title = '',
    hasCwd = false,
    user = false,
    foreign = false;
  const parse = (line: string) => {
    // Native assistant records can place the envelope type *after* the
    // complete message (including long streamed content). Never assume a
    // fixed header size when deciding which visible messages to keep.
    if (
      !line.trim() ||
      /^\{"type":"(?:api-request[^"]*|attachment|cost-state|queue-operation)"[,}]/.test(line)
    )
      return;
    let item: Dict;
    try {
      item = object(JSON.parse(line));
    } catch {
      throw unverified();
    }
    if (
      item.isSidechain ||
      !['user', 'assistant', 'custom-title', 'ai-title', 'session-owner'].includes(String(item.type))
    )
      return;
    if (item.sessionId !== id) throw unverified();
    if (item.type === 'session-owner') {
      if (
        typeof item.accountUuid !== 'string' ||
        !item.accountUuid ||
        digest(item.organizationUuid) !== c.org
      )
        throw unverified();
      const next = digest(item.accountUuid);
      if (owner && owner !== next) throw unverified();
      owner = next;
    } else if (item.type === 'custom-title' && typeof item.customTitle === 'string') title = item.customTitle;
    else if (item.type === 'ai-title' && !title && typeof item.aiTitle === 'string') title = item.aiTitle;
    else if (item.type === 'user' || item.type === 'assistant') {
      if (item.cwd === c.cwd) hasCwd = true;
      else {
        const path = item.cwd;
        if (typeof path !== 'string' || !path.startsWith(c.cwd + sep)) throw unverified();
        if (!children.has(path)) {
          if (!path.slice(c.cwd.length + 1).split(sep).every(displayable)) throw unverified();
          try { directory(path); } catch { throw unverified(); }
          children.add(path);
        }
      }
      if (item.type === 'user' && !item.isMeta && !item.isCompactSummary) {
        user = true;
        if (typeof item.permissionMode === 'string') mode = item.permissionMode;
      }
      if (item.entrypoint === 'remote' || item.entrypoint === 'background') foreign = true;
      if (item.type === 'assistant' && record(item.message)) {
        const value = item.requestedModel ?? item.message.model;
        if (typeof value === 'string' && value && !value.startsWith('<')) model = value;
      }
      if (!metadata) historyItem(item, messages);
    }
  };
  const content = createHash('sha256').update(digest(file.stamp!.slice(0, 2)));
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw missing();
    const bytes = Buffer.allocUnsafe(128 * 1024);
    let pending = Buffer.alloc(0);
    for (let offset = 0; offset < file.size; ) {
      const skip = metadata && offset > 0 && offset < file.size - bytes.length;
      if (skip) {
        offset = file.size - bytes.length;
        pending = Buffer.alloc(0);
      }
      const count = readSync(fd, bytes, 0, Math.min(bytes.length, file.size - offset), offset);
      if (!count) throw changed();
      offset += count;
      content.update(bytes.subarray(0, count));
      if (!metadata && offset % (2 * 1024 * 1024) === 0) await yieldToServer();
      const data = Buffer.concat([pending, bytes.subarray(0, count)]);
      let start = skip ? data.indexOf(10) + 1 : 0;
      if (skip && !start) break;
      for (let end = data.indexOf(10, start); end !== -1; end = data.indexOf(10, start)) {
        parse(data.toString('utf8', start, end));
        start = end + 1;
      }
      pending = data.subarray(start);
      if (pending.length > 16 * 1024 * 1024) throw unverified();
    }
    if (!metadata && pending.length) parse(pending.toString('utf8'));
  } finally {
    closeSync(fd);
  }
  if (!hasCwd || !user) throw missing();
  const account = digest([c.account, owner]),
    profile = c.profile;
  const version = digest([account, profile, id, file.stamp]);
  const after = stamp(path, true)!;
  if (digest(after) !== digest(file.stamp)) {
    // A writer may have appended after our fixed-length metadata snapshot.
    // Full reads retry later, and a replaced/truncated file always fails.
    if (after[0] !== file.stamp![0] || after[1] !== file.stamp![1] || Number(after[2]) <= file.size)
      throw changed();
    if (!metadata) throw busy();
  }
  const state = scan ? scan(id) : active(c, id, ownPid);
  const send =
    /^2\.1\.\d+$/.test(c.version) &&
    Number(c.version.split('.')[2]) >= 325 &&
    !!owner &&
    !!mode &&
    !!model &&
    !children.size &&
    !foreign &&
    state === 'idle' &&
    mode !== 'bypassPermissions';
  const thread: NativeThread = {
    engine,
    id,
    cwd: c.cwd,
    account,
    profile,
    fileIdentity: digest(file.stamp!.slice(0, 2)),
    ...(c.beforeGit && { beforeGit: c.beforeGit }),
    title: title.trim().slice(0, 120) || 'Claude Code',
    updatedAt: Math.trunc(file.updatedAt),
    model,
    state,
    version,
    features: {
      read: true,
      send,
      observe: true,
      interrupt: send,
      takeover: false,
      pause: false,
      convert: false,
    },
    reason: send ? undefined : state === 'busy' ? 'native_busy' : children.size ? undefined : 'native_unverified',
  };
  return { thread, messages, mode, content: content.digest('hex') };
}

// A native permission prompt is a one-call capability. Do not send file
// contents, shell environments or opaque MCP inputs to the approval inbox.
// Reject targets whose exact effect or path cannot be described safely.
function permissionObject(cwd: string, request: Dict) {
  const tool = request.tool_name,
    args = request.input;
  if (request.subtype !== 'can_use_tool' || !record(args)) return;
  if (
    tool === 'Bash' &&
    typeof args.command === 'string' &&
    !args.run_in_background &&
    /^(?:pwd|git (?:status(?: --short)?|diff --stat|branch --show-current))$/.test(args.command)
  )
    return { description: 'Claude Code · Bash · ' + args.command, target: digest(directory(cwd)) };
  if (tool !== 'Read' && tool !== 'Write' && tool !== 'Edit') return;
  if (typeof args.file_path !== 'string' || args.file_path.length > 400) return;
  const path = resolve(cwd, args.file_path);
  const file = relative(cwd, path);
  if (!file.split('/').every(displayable) || path !== args.file_path) return;
  try {
    const info = stamp(path, tool !== 'Write');
    const target = digest([directory(dirname(path)), info]);
    if (tool === 'Read') return { description: 'Claude Code · Read · ' + file, target };
    if (tool === 'Write' && typeof args.content === 'string')
      return {
        description:
          'Claude Code · Write ' +
          (info ? '(replace)' : '(new)') +
          ' · ' +
          file +
          ' · ' +
          Buffer.byteLength(args.content) +
          ' B',
        target,
      };
    if (tool === 'Edit' && typeof args.old_string === 'string' && typeof args.new_string === 'string')
      return {
        description:
          'Claude Code · ' +
          (args.replace_all ? 'Replace all' : 'Edit') +
          ' · ' +
          file +
          ' · ' +
          Buffer.byteLength(args.old_string) +
          ' B → ' +
          Buffer.byteLength(args.new_string) +
          ' B',
        target,
      };
  } catch {
    return;
  }
}

function expectCurrent(key: NativeThread, current: NativeThread, opened = false) {
  bound(key, current);
  if (!opened && key.version !== current.version) throw changed();
  if (current.state === 'busy') throw busy();
  if (!current.features.send) throw unverified();
}

async function run(c: Context, input: NativeExecution): Promise<NativeResult> {
  const { thread: t } = input;
  const snapshot = await journal(c, t.id);
  expectCurrent(t, snapshot.thread);
  if (input.images?.length) throw new Fault('native_unsupported', 409);
  const proc = launchPersonal(c.bin, [...launchFlags, '--resume', t.id], t.cwd, c.env);
  const uid = randomUUID();
  const controls = new Map<string, ReturnType<typeof Promise.withResolvers<Dict>>>();
  const done = Promise.withResolvers<Dict>();
  const accepted = Promise.withResolvers<void>();
  const tools = new Map<string, string>();
  const tasks = new Set<string>();
  const approvals = new Set<string>();
  const seenApprovals = new Set<string>();
  let sent = false,
    terminal = false,
    confirmed = false,
    echo = false,
    streamed = false,
    conflict = false;
  let stopped: Promise<void> | undefined,
    interrupted = false,
    reason: Fault | undefined;
  let timer: NodeJS.Timeout | undefined, watch: NodeJS.Timeout | undefined;
  function fail(err: Fault) {
    if (terminal) return;
    terminal = true;
    reason = err;
    for (const call of controls.values()) call.reject(err);
    controls.clear();
    done.resolve({});
  }
  function write(message: Dict) {
    if (terminal || proc.stdin.destroyed || !proc.stdin.writable) throw reason ?? unavailable();
    proc.stdin.write(JSON.stringify(message) + '\n');
  }
  async function control(subtype: string, fields: Dict = {}) {
    const request_id = randomUUID(),
      pending = Promise.withResolvers<Dict>();
    controls.set(request_id, pending);
    const timeout = setTimeout(() => pending.reject(unverified()), 15000);
    try {
      write({ type: 'control_request', request_id, request: { subtype, ...fields } });
      return await pending.promise;
    } finally {
      clearTimeout(timeout);
      controls.delete(request_id);
    }
  }
  async function interrupt() {
    if (!sent || terminal || conflict) throw changed();
    if (!stopped)
      stopped = (async () => {
        // A pre-ack interrupt can leave the message in the CLI queue. Wait for
        // this exact user UUID before interrupting this single-prompt process.
        if (!echo) {
          const timeout = setTimeout(() => accepted.resolve(), 12000);
          try {
            await Promise.race([accepted.promise, done.promise]);
          } finally {
            clearTimeout(timeout);
          }
        }
        if (!echo || terminal || conflict) throw changed();
        const receipt = await control('interrupt');
        if (!Array.isArray(receipt.still_queued) || receipt.still_queued.length) throw unverified();
        interrupted = true;
      })();
    return stopped;
  }
  async function permission(id: string, request: Dict) {
    if (seenApprovals.has(id)) return;
    seenApprovals.add(id);
    approvals.add(id);
    try {
      const action = sent && !conflict && !stopped ? permissionObject(c.cwd, request) : undefined;
      const allow =
        action && input.approval ? await input.approval(id, action.description).catch(() => false) : false;
      if (terminal || !approvals.has(id)) return;
      const result =
        allow &&
        action &&
        !conflict &&
        !stopped &&
        active(c, t.id, proc.pid) === 'idle' &&
        permissionObject(c.cwd, request)?.target === action.target
          ? { behavior: 'allow', updatedInput: request.input }
          : { behavior: 'deny', message: 'Permission denied.' };
      write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: result } });
    } finally {
      approvals.delete(id);
    }
  }
  function frame(d: Dict) {
    if (terminal) return;
    if (d.type === 'control_response' && record(d.response)) {
      const a = d.response;
      if (typeof a.request_id !== 'string') return;
      const control = controls.get(a.request_id);
      if (a.subtype === 'success' && record(a.response)) control?.resolve(a.response);
      else control?.reject(unverified());
      return;
    }
    if (d.type === 'control_request' && typeof d.request_id === 'string' && record(d.request)) {
      void permission(d.request_id, d.request).catch(() => fail(unverified()));
      return;
    }
    if (d.type === 'control_cancel_request' && typeof d.request_id === 'string')
      approvals.delete(d.request_id);
    if (d.session_id !== undefined && d.session_id !== t.id) throw changed();
    if (!sent) {
      if (d.type === 'result') fail(unverified());
      return;
    }
    if (d.session_id !== t.id) return;
    if (d.type === 'system') {
      if (d.subtype === 'init') {
        if (d.cwd !== t.cwd || d.permissionMode !== snapshot.mode || d.model !== snapshot.thread.model)
          throw changed();
        confirmed = true;
      }
      if (typeof d.task_id === 'string') {
        if (d.subtype === 'task_started') tasks.add(d.task_id);
        if (d.subtype === 'task_notification') tasks.delete(d.task_id);
      }
    }
    if (d.type === 'result' && !d.parent_tool_use_id) {
      terminal = true;
      done.resolve(d);
      return;
    }
    if (!confirmed || d.parent_tool_use_id) return;
    if (d.type === 'user' && d.isReplay === true && d.uuid === uid && record(d.message)) {
      const parts = d.message.content;
      echo =
        parts === input.text ||
        (Array.isArray(parts) &&
          parts.length === 1 &&
          record(parts[0]) &&
          parts[0].type === 'text' &&
          parts[0].text === input.text);
      if (!echo) throw changed();
      accepted.resolve();
    }
    if (d.type === 'stream_event' && record(d.event)) {
      const ev = d.event;
      if (
        ev.type === 'content_block_delta' &&
        record(ev.delta) &&
        ev.delta.type === 'text_delta' &&
        typeof ev.delta.text === 'string'
      ) {
        streamed = true;
        input.output({ kind: 'delta', text: ev.delta.text });
      }
    }
    if (
      (d.type === 'assistant' || d.type === 'user') &&
      record(d.message) &&
      Array.isArray(d.message.content)
    ) {
      for (const p of d.message.content) {
        if (!record(p)) continue;
        if (
          d.type === 'assistant' &&
          p.type === 'text' &&
          typeof p.text === 'string' &&
          !streamed &&
          !stopped
        )
          input.output({ kind: 'delta', text: p.text });
        if (
          d.type === 'assistant' &&
          p.type === 'tool_use' &&
          typeof p.id === 'string' &&
          typeof p.name === 'string'
        ) {
          tools.set(p.id, p.name);
          input.output({ kind: 'tool', id: p.id, name: p.name, state: 'running' });
        }
        if (d.type === 'user' && p.type === 'tool_result' && typeof p.tool_use_id === 'string') {
          const id = p.tool_use_id,
            name = tools.get(id);
          if (name) input.output({ kind: 'tool', id, name, state: p.is_error ? 'failed' : 'completed' });
          tools.delete(id);
        }
      }
      if (d.type === 'assistant') streamed = false;
    }
  }

  let buffered = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    try {
      buffered += chunk;
      let index: number;
      while ((index = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, index);
        buffered = buffered.slice(index + 1);
        if (line.trim()) frame(object(JSON.parse(line)));
      }
      if (buffered.length > 8 * 1024 * 1024) throw unverified();
    } catch (e) {
      fail(e instanceof Fault ? e : unverified());
    }
  });
  proc.on('error', () => fail(unavailable()));
  for (const io of [proc.stdin, proc.stdout, proc.stderr]) io.on('error', () => fail(unavailable()));
  proc.once('close', () => fail(unavailable()));

  let result: Dict = {},
    clean = false;
  try {
    // These two control messages query the unmodified CLI. No model, tool,
    // environment, setting, prompt, permission or session override is supplied.
    const init = await control('initialize');
    if (
      init.pid !== proc.pid ||
      !proc.pid ||
      init.session_state !== 'idle' ||
      init.current_permission_mode !== snapshot.mode ||
      init.claude_code_version !== c.version ||
      !record(init.account) ||
      digest([init.account.apiProvider, init.account.email, init.account.organization]) !== c.login
    )
      throw unverified();
    const usage = await control('get_context_usage', { detail: 'summary' });
    if (usage.model !== snapshot.thread.model) throw new Fault('native_model_changed', 409);
    for (let n = 0; n < 20 && active(c, t.id, proc.pid) === 'unknown'; n++) await delay(50);
    // --resume touches the journal even when no messages were added. Across
    // launch, require unchanged inode and content instead of matching timestamps.
    const resumed = await journal(c, t.id, undefined, proc.pid);
    if (fingerprint(t.cwd, c.config, c.version) !== t.profile) throw changed();
    expectCurrent(t, resumed.thread, true);
    if (resumed.content !== snapshot.content) throw changed();
    if (terminal || proc.exitCode !== null) throw reason ?? unavailable();
    input.commit();
    sent = true;
    write({ type: 'user', uuid: uid, message: { role: 'user', content: input.text } });
    input.started({ id: uid, interrupt });
    // Native clients do not enforce a global lock. A second client can still
    // attach after our final check. Never stop it or silently replay a turn.
    watch = setInterval(() => {
      if (!terminal && active(c, t.id, proc.pid) !== 'idle') conflict = true;
    }, 250);
    timer = setTimeout(() => fail(unverified()), 30 * 60 * 1000);
    result = await done.promise;
  } catch (e) {
    if (!sent) throw e;
    fail(unverified());
  } finally {
    terminal = true;
    clearInterval(watch);
    clearTimeout(timer);
    for (const call of controls.values()) call.reject(changed());
    clean = await finish(proc);
  }
  if (conflict || active(c, t.id) !== 'idle') return { status: 'uncertain', reason: 'native_conflict' };
  if (
    !confirmed ||
    !clean ||
    reason ||
    !echo ||
    result.user_message_uuid !== uid ||
    tools.size ||
    tasks.size ||
    approvals.size ||
    result.queued_turn_count
  )
    return { status: 'uncertain', reason: stopped ? 'native_interrupted_unknown' : 'native_unverified' };
  if (result.terminal_reason === 'completed' && !result.is_error && proc.exitCode === 0)
    return { status: 'completed' };
  if (interrupted && result.terminal_reason === 'aborted_streaming') return { status: 'interrupted' };
  if (stopped) return { status: 'uncertain', reason: 'native_interrupted_unknown' };
  return { status: 'failed', reason: 'native_unavailable' };
}

export function createClaudeProvider(options: PersonalCLI = {}): NativeProvider {
  return {
    engine,
    async locate(cwd, id, allow) {
      if (!nativeId.test(id)) throw missing();
      const c = await identify(cwd, options);
      const paths = readdirSync(c.projects, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => join(c.projects, e.name, id + '.jsonl'))
        .filter((p) => lstatSync(p, { throwIfNoEntry: false })?.isFile());
      if (paths.length !== 1) throw missing();
      const path = paths[0]!;
      directory(dirname(path));
      const file = nativeFile(path);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const bytes = Buffer.alloc(Math.min(file.size, 128 * 1024));
      try {
        if (!fstatSync(fd).isFile()) throw missing();
        readSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
      for (const line of bytes.toString().split('\n')) {
        if (!line.includes('"cwd"')) continue;
        let record;
        try {
          record = object(JSON.parse(line));
        } catch {
          continue;
        }
        if (record.sessionId !== id || typeof record.cwd !== 'string' || record.isSidechain) continue;
        allow(record.cwd);
        const origin = await identify(record.cwd, options);
        if (folder(origin) !== dirname(path) || origin.account !== c.account) throw changed();
        return (await journal(origin, id, registrationIndex(origin))).thread;
      }
      throw missing();
    },
    async inspectReadOnly(key) {
      const c = await identify(key.cwd, options);
      const { thread } = await journal(c, key.id, registrationIndex(c));
      bound(key, thread);
      return thread;
    },
    async scan(cwd) {
      const c = await identify(cwd, options);
      const dir = folder(c);
      if (!dir) return [];
      const rows: NativeThread[] = [];
      const names = readdirSync(dir).filter(
        (name) => name.endsWith('.jsonl') && nativeId.test(name.slice(0, -6)),
      );
      const recent = names
        .map((name) => ({ name, time: lstatSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
        .sort((a, b) => b.time - a.time)
        .slice(0, 150);
      const registrations = registrationIndex(c);
      for (const [index, { name }] of recent.entries()) {
        if (index > 0 && index % 8 === 0) await yieldToServer();
        try {
          rows.push((await journal(c, name.slice(0, -6), registrations)).thread);
        } catch (e) {
          if (!(e instanceof Fault) && !(e as NodeJS.ErrnoException).code) throw e;
        }
      }
      return rows;
    },
    async read(key: NativeIdentity, before) {
      if (key.engine !== engine || !nativeId.test(key.id)) throw missing();
      const c = await identify(key.cwd, options);
      const { thread, messages } = await journal(c, key.id);
      bound(key, thread);
      return page(thread, messages, before);
    },
    async run(input) {
      if (input.thread.engine !== engine || !nativeId.test(input.thread.id)) throw missing();
      return run(await identify(input.thread.cwd, options), input);
    },
  };
}
