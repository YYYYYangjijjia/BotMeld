import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type WebSocket from 'ws';
import { Fault, record, type Dict } from '../common.ts';

export type RpcId = number | string;
type Pending = {
  resolve: (result: unknown) => void;
  reject: (error: Fault) => void;
  timer: NodeJS.Timeout;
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

  constructor(
    child: ChildProcessWithoutNullStreams | WebSocket,
    onMessage: (method: string, params: unknown, id?: RpcId) => void,
    onFailure: (error: Fault) => void,
    frameLimit = 16 * 1024 * 1024,
  ) {
    this.transport = child;
    this.onMessage = onMessage;
    this.onFailure = onFailure;
    this.limit = frameLimit;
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
    if (!call) return; // Late response after timeout.
    this.pending.delete(id);
    clearTimeout(call.timer);
    if (record(frame.error)) {
      const code = frame.error.code;
      call.reject(
        new Fault(
          code === -32601 ? 'unsupported_method' : code === -32602 ? 'invalid_params' : 'engine_rpc_error',
        ),
      );
    } else if ('result' in frame) call.resolve(frame.result);
    else call.reject(new Fault('invalid_response'));
  }

  private send(frame: Dict) {
    if (this.failed) throw this.failed;
    const channel = this.transport;
    const data = JSON.stringify(frame);
    if (!('stdin' in channel)) {
      if (channel.readyState !== channel.OPEN) throw new Fault('engine_disconnected');
      if (Buffer.byteLength(data) + channel.bufferedAmount > this.limit) throw new Fault('request_too_large');
      channel.send(data);
      return;
    }
    const line = data + '\n';
    if (Buffer.byteLength(line) + channel.stdin.writableLength > this.limit)
      throw new Fault('request_too_large');
    channel.stdin.write(line);
  }

  request(method: string, params: Dict, timeoutMs = 30_000): Promise<unknown> {
    if (this.pending.size >= 128) return Promise.reject(new Fault('engine_overloaded', 503));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Fault('engine_timeout', 504));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ method, params, id });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  notify(method: string) {
    this.send({ method });
  }
  respond(id: RpcId, result: Dict) {
    this.send({ id, result });
  }
  decline(id: RpcId, code = -32601) {
    this.send({
      id,
      error: { code, message: code === -32601 ? 'Unsupported request' : 'Request unavailable' },
    });
  }

  private fail(error: Fault) {
    if (this.failed) return;
    this.failed = error;
    this.parts = [];
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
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
