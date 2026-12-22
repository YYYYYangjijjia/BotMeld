import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type WebSocket from 'ws';
import { Fault, record, type Dict } from '../common.ts';
import { identify, RpcFault, type RpcCall } from './rpc-fault.ts';

export type RpcId = number | string;
type Pending = RpcCall & {
  resolve: (result: unknown) => void;
  reject: (error: RpcFault) => void;
  timer: NodeJS.Timeout;
  idle?: boolean;
};

// No implicit resends. A timed out request may already have started a real operation.
export class Wire {
  private readonly transport: ChildProcessWithoutNullStreams | WebSocket;
  private readonly onMessage: (method: string, params: unknown, id?: RpcId) => void;
  private readonly onFailure: (error: Fault) => void;
  private readonly pending = new Map<number, Pending>();
  private serial = 0;
  private failed?: Fault;
  private parts: Buffer[] = [];
  private bytes = 0;
  private readonly limit: number;
  private readonly jsonrpc: boolean;

  constructor(
    child: ChildProcessWithoutNullStreams | WebSocket,
    onMessage: (method: string, params: unknown, id?: RpcId) => void,
    onFailure: (error: Fault) => void,
    frameLimit = 16 * 1024 * 1024,
    jsonrpc = false,
  ) {
    this.transport = child;
    this.onMessage = onMessage;
    this.onFailure = onFailure;
    this.limit = frameLimit;
    this.jsonrpc = jsonrpc;
    if (!('stdout' in child)) {
      child.on('message', (frame, binary) => {
        if (this.failed) return;
        if (binary || !Buffer.isBuffer(frame) || frame.length > this.limit)
          return this.fail(new Fault('invalid_frame'));
        try {
          this.route(JSON.parse(frame.toString('utf8')));
        } catch (error) {
          this.fail(error instanceof Fault ? error : new Fault('invalid_frame'));
        }
      });
      child.on('error', () => this.fail(new Fault('engine_pipe_error')));
      child.once('close', () => this.fail(new Fault('engine_disconnected')));
      return;
    }
    child.stdout.on('data', (chunk: Buffer) => this.read(chunk));
    child.stderr.resume(); // Always drain, never persist unfiltered diagnostics.
    child.on('error', () => this.fail(new Fault('engine_launch_failed')));
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', () => this.fail(new Fault('engine_pipe_error')));
    }
    child.stdout.once('end', () =>
      this.fail(new Fault(this.bytes ? 'truncated_frame' : 'engine_disconnected')),
    );
    child.once('close', () => this.fail(new Fault('engine_disconnected')));
  }

  private read(chunk: Buffer) {
    if (this.failed) return;
    try {
      let start = 0;
      while (start < chunk.length) {
        const lf = chunk.indexOf(10, start);
        const part = chunk.subarray(start, lf < 0 ? chunk.length : lf);
        this.bytes += part.length;
        if (this.bytes > this.limit) throw new Fault('frame_too_large');
        this.parts.push(part);
        if (lf < 0) return;
        const line = Buffer.concat(this.parts, this.bytes).toString('utf8').trim();
        this.parts = [];
        this.bytes = 0;
        if (line) this.route(JSON.parse(line));
        if (this.failed) return;
        start = lf + 1;
      }
    } catch (error) {
      this.fail(error instanceof Fault ? error : new Fault('invalid_frame'));
    }
  }

  private route(frame: unknown) {
    if (!record(frame)) throw new Fault('invalid_frame');
    const { id, method } = frame;
    if (typeof method === 'string') {
      if (id !== undefined && typeof id !== 'string' && typeof id !== 'number')
        throw new Fault('invalid_rpc_id');
      this.onMessage(method, frame.params, id);
      return;
    }
    if (typeof id !== 'number') throw new Fault('invalid_response');
    const call = this.pending.get(id);
    if (!call || !call.sent) return; // Late response or an ID not yet written.
    this.pending.delete(id);
    clearTimeout(call.timer);
    if (
      ('jsonrpc' in frame && frame.jsonrpc !== '2.0') ||
      'method' in frame ||
      'params' in frame ||
      ('error' in frame && 'result' in frame)
    ) {
      call.reject(RpcFault.local(call, new Fault('invalid_response')));
    } else if (record(frame.error)) call.reject(RpcFault.response(call, frame.error));
    else if ('result' in frame) call.resolve(frame.result);
    else call.reject(RpcFault.local(call, new Fault('invalid_response')));
  }

  private send(frame: Dict, call?: Pending) {
    if (this.failed) throw this.failed;
    const channel = this.transport;
    let data: string;
    try {
      if (call && record(frame.params)) identify(call, frame.params);
      data = JSON.stringify(this.jsonrpc ? { jsonrpc: '2.0', ...frame } : frame);
    } catch {
      throw new Fault('invalid_params', 400);
    }
    if (!('stdin' in channel)) {
      if (channel.readyState !== channel.OPEN) throw new Fault('engine_disconnected');
      if (Buffer.byteLength(data) + channel.bufferedAmount > this.limit) throw new Fault('request_too_large');
      if (call) call.sent = true;
      channel.send(data);
      return;
    }
    const line = data + '\n';
    if (Buffer.byteLength(line) + channel.stdin.writableLength > this.limit)
      throw new Fault('request_too_large');
    if (call) call.sent = true;
    channel.stdin.write(line);
  }

  // Only explicitly opted-in long-running calls use an idle timer. Keep
  // absolute deadlines for initialization, interrupts and ordinary RPCs.
  activity(method: string) {
    for (const pending of this.pending.values())
      if (pending.idle && pending.method === method) pending.timer.refresh();
  }

  request(method: string, params: Dict, timeoutMs = 30_000, waiting?: () => boolean): Promise<unknown> {
    if (this.pending.size >= 128)
      return Promise.reject(RpcFault.local({ method, sent: false }, new Fault('engine_overloaded', 503)));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (waiting?.()) {
          timer.refresh();
          return;
        }
        this.pending.delete(id);
        reject(RpcFault.local(call, new Fault('engine_timeout', 504)));
      }, timeoutMs);
      const call: Pending = { method, sent: false, resolve, reject, timer, idle: !!waiting };
      this.pending.set(id, call);
      try {
        this.send({ method, params, id }, call);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        // A synchronous transport throw cannot prove that no bytes left.
        const fault = !call.sent && error instanceof Fault ? error : new Fault('engine_pipe_error');
        reject(RpcFault.local(call, fault));
      }
    });
  }

  notify(method: string, params?: Dict) {
    this.send({ method, params });
  }
  respond(id: RpcId, result: Dict) {
    this.send({ id, result });
  }
  decline(id: RpcId, code = -32601, message?: string) {
    this.send({
      id,
      error: { code, message: message ?? (code === -32601 ? 'Unsupported request' : 'Request unavailable') },
    });
  }

  private fail(error: Fault) {
    if (this.failed) return;
    this.failed = error;
    this.parts = [];
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(RpcFault.local(call, error));
    }
    this.pending.clear();
    this.onFailure(error);
  }

  end() {
    this.fail(new Fault('engine_closed'));
    if ('stdin' in this.transport) this.transport.stdin.end();
    else this.transport.terminate();
  }
}
