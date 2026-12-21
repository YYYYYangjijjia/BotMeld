import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { digest, Fault, record, type Dict } from '../common.ts';
import type { Host } from './host.ts';
import { toolContent, type Requests, type ToolReply } from './requests.ts';
import type { RpcId, Wire } from './wire.ts';

type Tool = { name: string; inputSchema: Dict; description: string };
type Ticket = {
  item?: Dict;
  call?: { id: RpcId; name: string; args: Dict; turnId: string };
  timer?: NodeJS.Timeout;
  reply?: ToolReply;
};
const unavailable = () => new Fault('resume_tools_unavailable', 409);

// One relay for one resumed thread. The registration lives in thread/resume
// overrides only. After the authenticated child connects, even the listener
// and its private directory go away. No TCP port, on-disk secret or shell.
export class ResumeTools {
  private readonly name: string;
  // The native status RPC must echo the challenge from this relay's
  // initialize response. Knowing the socket path or claiming a PID is not
  // enough to authorize a connection.
  private readonly challenge = '1.0.0+' + randomBytes(16).toString('hex');
  private readonly server = createServer((client) => this.accept(client));
  private readonly sockets = new Set<Socket>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly used = new Set<string>();
  private readonly host: Pick<Host, 'ownsChild'>;
  private readonly threadId: string;
  private readonly tools: Tool[];
  private readonly requests: Requests;
  private readonly active: () => string | undefined;
  private readonly disconnected: () => void;
  private dir?: string;
  private nonce = randomBytes(32).toString('hex');
  private peer?: Socket;
  private listed = false;
  private acpCall?: (name: string, args: Dict, reply: ToolReply) => void;
  private verified = false;
  private closed = false;

  constructor(
    host: Pick<Host, 'ownsChild'>,
    threadId: string,
    tools: Tool[],
    requests: Requests,
    active: () => string | undefined,
    disconnected: () => void,
  ) {
    this.host = host;
    this.threadId = threadId;
    this.tools = tools.map(({ name, inputSchema, description }) => ({ name, inputSchema, description }));
    // Codex includes this public alias in tool-change messages. Only change it
    // for a different thread or catalog. Socket credentials remain per launch.
    this.name = 'botmeld_' + digest(['resume-tools-v1', threadId, this.tools]).slice(0, 16);
    this.requests = requests;
    this.active = active;
    this.disconnected = disconnected;
  }

  async config() {
    if (process.platform !== 'linux') throw unavailable();
    try {
      this.dir = mkdtempSync('/tmp/botmeld-resume-');
      const path = join(this.dir, 'mcp');
      await new Promise<void>((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(path, resolve);
      });
      return {
        ['mcp_servers.' + this.name]: {
          command: process.execPath,
          args: ['--no-addons', join(import.meta.dirname, 'resume-relay.mjs')],
          cwd: '/',
          env: { BOTMELD_PIPE: path, BOTMELD_ONCE: this.nonce, NODE_OPTIONS: '' },
          required: true,
          startup_timeout_sec: 5,
          tool_timeout_sec: 86400,
          // Only our existing handlers authorize operations. A native approval
          // prompt here would bypass the original BotMeld question route.
          default_tools_approval_mode: 'approve',
          omit_tools_from: ['code_mode', 'deferred'],
        },
      };
    } catch {
      throw unavailable();
    }
  }

  // A dedicated ACP child has exactly one session and one prompt in flight.
  // The relay is authenticated by its one-use nonce and owned child PID.
  // This path is never used for a shared/resumed Codex host.
  async acpConfig(call: NonNullable<ResumeTools['acpCall']>) {
    const entry = Object.values(await this.config())[0]!;
    this.acpCall = call;
    return {
      name: 'botmeld',
      command: entry.command,
      args: entry.args,
      env: Object.entries(entry.env).map(([name, value]) => ({ name, value })),
    };
  }

  get connected() {
    return this.listed && !!this.peer && !this.peer.destroyed;
  }

  async verify(wire: Wire) {
    const result = await wire
      .request(
        'mcpServerStatus/list',
        {
          threadId: this.threadId,
          serverName: this.name,
          detail: 'full',
        },
        6000,
      )
      .catch(() => {
        throw unavailable();
      });
    const server = record(result) && Array.isArray(result.data) ? result.data[0] : undefined;
    if (
      !this.peer ||
      this.peer.destroyed ||
      !this.listed ||
      server?.name !== this.name ||
      server.runtimeStatus !== 'connected' ||
      server.serverInfo?.name !== this.name ||
      server.serverInfo?.version !== this.challenge ||
      server.toolsError ||
      !record(server.tools) ||
      Object.keys(server.tools).length !== this.tools.length ||
      !this.tools.every((t) => Object.hasOwn(server.tools, t.name))
    )
      throw unavailable();
    this.verified = true;
  }

  private stopListening() {
    this.nonce = '';
    if (this.server.listening) this.server.close();
    if (this.dir) {
      const dir = this.dir;
      this.dir = undefined;
      try {
        rmdirSync(dir);
      } catch (error) {
        // Never remove a foreign file, and never skip closing the child
        // because an already-unlinked transport directory changed.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !this.closed) throw unavailable();
      }
    }
  }

  private accept(client: Socket) {
    if (!this.nonce || this.sockets.size >= 4) return client.destroy();
    this.sockets.add(client);
    client.setTimeout(2000, () => client.destroy());
    client.on('error', () => client.destroy());
    client.on('close', () => {
      this.sockets.delete(client);
      if (client === this.peer && !this.closed) this.disconnected();
    });
    let line = '';
    client.setEncoding('utf8');
    client.on('data', (chunk: string) => {
      try {
        for (const [i, part] of chunk.split('\n').entries()) {
          if (i && line) {
            const frame: unknown = JSON.parse(line);
            if (!record(frame)) return client.destroy();
            if (client !== this.peer) {
              if (
                !this.nonce ||
                frame.nonce !== this.nonce ||
                typeof frame.pid !== 'number' ||
                !Number.isSafeInteger(frame.pid) ||
                !this.host.ownsChild(frame.pid)
              )
                return client.destroy();
              this.peer = client;
              client.setTimeout(0);
              this.stopListening();
              for (const other of this.sockets) if (other !== client) other.destroy();
            } else this.route(frame);
            line = '';
          }
          line += part;
          if (line.length > (this.peer === client ? 512 * 1024 : 256)) return client.destroy();
        }
      } catch {
        client.destroy();
      }
    });
  }

  private send(id: RpcId, result: Dict, error = false) {
    const client = this.peer;
    if (!client || client.destroyed) return;
    const line = JSON.stringify({ jsonrpc: '2.0', id, [error ? 'error' : 'result']: result }) + '\n';
    if (Buffer.byteLength(line) + client.writableLength > 16 * 1024 * 1024) return client.destroy();
    client.write(line);
  }

  private route({ id, method, params }: Dict) {
    const p = record(params) ? params : {};
    if (method === 'notifications/cancelled') {
      for (const [key, t] of this.tickets) if (t.call && t.call.id === p.requestId) this.drop(key);
      return;
    }
    if (typeof id !== 'string' && typeof id !== 'number') return;
    if (method === 'initialize')
      return this.send(id, {
        protocolVersion: p.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: this.name, version: this.challenge },
      });
    if (method === 'ping') return this.send(id, {});
    if (method === 'tools/list') {
      this.listed = true;
      return this.send(id, { tools: this.tools });
    }
    if (method !== 'tools/call') return this.send(id, { code: -32601, message: 'unsupported_method' }, true);
    if (this.acpCall) {
      const key = JSON.stringify(id);
      const args = p.arguments ?? {};
      const turnId = this.active();
      if (
        !this.connected ||
        !turnId ||
        this.used.has(key) ||
        !record(args) ||
        typeof p.name !== 'string' ||
        !this.tools.some((t) => t.name === p.name) ||
        this.tickets.size >= 32
      )
        return this.respond(id, false, 'tool_unavailable');
      this.used.add(key);
      const reply: ToolReply = (success, text, image) => {
        if (!this.tickets.delete(key)) return;
        this.respond(id, success, text, image);
      };
      this.tickets.set(key, { reply, call: { id, name: p.name, args, turnId } });
      this.acpCall(p.name, args, reply);
      return;
    }
    const meta = record(p._meta) ? p._meta : {};
    const context = meta['x-codex-turn-metadata'];
    const turnId = this.active();
    const key = meta.callId;
    const args = p.arguments ?? {};
    if (
      !this.verified ||
      !turnId ||
      meta.threadId !== this.threadId ||
      !record(context) ||
      context.thread_id !== this.threadId ||
      context.turn_id !== turnId ||
      typeof key !== 'string' ||
      !key ||
      key.length > 256 ||
      this.used.has(key) ||
      typeof p.name !== 'string' ||
      !this.tools.some((t) => t.name === p.name) ||
      !record(args) ||
      this.tickets.size >= 64 ||
      [...this.tickets.values()].some((t) => t.call?.id === id)
    )
      return this.respond(id, false, 'tool_unavailable');
    const ticket: Ticket = this.tickets.get(key) ?? {};
    this.used.add(key);
    ticket.call = { id, name: p.name, args, turnId };
    this.tickets.set(key, ticket);
    // The app-server event and the local socket travel on separate pipes.
    ticket.timer = setTimeout(() => this.drop(key), 2000);
    this.dispatch(key, ticket);
  }

  // Called only for verified events of the current thread and turn.
  observe(item: Dict, started: boolean) {
    if (item.server !== this.name || typeof item.id !== 'string') return false;
    if (!started) this.drop(item.id);
    else if (this.active() && this.tickets.size < 64) {
      const ticket: Ticket = this.tickets.get(item.id) ?? {};
      ticket.item = item;
      this.tickets.set(item.id, ticket);
      this.dispatch(item.id, ticket);
    }
    return true;
  }
  private respond(id: RpcId, ok: boolean, text: string, image?: string) {
    this.send(id, { isError: !ok, content: toolContent(text, image) });
  }
  private dispatch(key: string, t: Ticket) {
    const { item, call } = t;
    if (!item || !call || t.reply) return;
    clearTimeout(t.timer);
    if (
      this.active() !== call.turnId ||
      item.tool !== call.name ||
      !isDeepStrictEqual(item.arguments ?? {}, call.args)
    )
      return this.drop(key);
    t.reply = (success, text, image) => {
      this.tickets.delete(key);
      this.respond(call.id, success, text, image);
    };
    this.requests.open(t.reply, 'item/tool/call', {
      turnId: call.turnId,
      callId: key,
      tool: call.name,
      arguments: call.args,
    });
  }
  private drop(key: string) {
    const t = this.tickets.get(key);
    if (!t) return;
    clearTimeout(t.timer);
    this.tickets.delete(key);
    if (t.reply) this.requests.resolve(t.reply, 'cancelled');
    if (t.call) this.respond(t.call.id, false, 'cancelled');
  }
  reset() {
    for (const key of this.tickets.keys()) this.drop(key);
    this.used.clear();
  }
  close() {
    this.closed = true;
    this.verified = false;
    this.reset();
    this.stopListening();
    for (const client of this.sockets) client.destroy();
  }
}
