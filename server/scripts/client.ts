// Tiny driver shared by the offline protocol tests and the live two-conversation probe.
import { WebSocket } from 'ws';
import { Fault } from '../src/common.ts';
import type { Runtime } from '../src/runtime.ts';
import type { Entry, Receipt } from '../src/store.ts';
import type { WorkReceipt } from '../src/work/model.ts';

export class Client {
  readonly root: string;
  readonly headers: Record<string, string>;
  constructor(port: number, token: string) {
    this.root = `http://127.0.0.1:${port}/v1`;
    this.headers = { Authorization: 'Bearer ' + token };
  }

  private async load<T>(path: string, command?: unknown, publicRoute = false): Promise<T> {
    const resp = await fetch(this.root + path, {
      method: command ? 'POST' : 'GET',
      headers: { ...(publicRoute ? {} : this.headers), 'Content-Type': 'application/json' },
      body: command ? JSON.stringify(command) : undefined,
      signal: AbortSignal.timeout(40_000),
      redirect: 'error',
    });
    const data = await resp.json();
    if (!resp.ok) throw new Fault((data as { error: string }).error, resp.status);
    return data as T;
  }
  identity() {
    return this.load<Runtime['devices']['identity']>('/identity', undefined, true);
  }
  device() {
    return this.load<Runtime['devices']['identity'] & { self: { id: string } }>('/devices');
  }
  ack(cursor: number) {
    return this.load<{ cursor: number }>('/devices', { kind: 'ack', cursor });
  }
  send(input: unknown) {
    return this.load<Receipt>('/commands', input);
  }
  post(input: unknown) {
    return this.load<Receipt>('/messages', input);
  }
  work(input: unknown) {
    return this.load<WorkReceipt>('/work', input);
  }
  desk(botId: string) {
    return this.load<ReturnType<Runtime['work']['desk']>>('/work?botId=' + encodeURIComponent(botId));
  }
  requests(sessionId: string, scope = 'pending') {
    const query = new URLSearchParams({ sessionId, scope });
    return this.load<ReturnType<Runtime['decisions']['list']>>('/requests?' + query);
  }
  messages(sessionId: string, after = 0) {
    return this.load<ReturnType<Runtime['messages']['page']>>(
      '/messages?sessionId=' + encodeURIComponent(sessionId) + '&after=' + after,
    );
  }
  snapshot() {
    return this.load<ReturnType<Runtime['snapshot']>>('/snapshot');
  }
  page(after = 0, limit = 100) {
    return this.load<{ entries: Entry[]; cursor: number; latest: number }>(
      `/events?after=${after}&limit=${limit}`,
    );
  }
  async stream(after = 0, watch?: string) {
    const rows: Entry[] = [];
    const url = new URL(this.root + '/events');
    url.protocol = 'ws:';
    url.searchParams.set('after', String(after));
    if (watch) url.searchParams.set('watch', watch);
    const ws = new WebSocket(url, {
      headers: this.headers,
      handshakeTimeout: 3000,
      perMessageDeflate: false,
    });
    ws.on('message', (bytes) => rows.push(JSON.parse(bytes.toString())));
    await new Promise<void>((resolve, reject) => {
      ws.on('error', () => reject(new Fault('stream_failed')));
      ws.once('open', resolve);
    });
    return {
      rows,
      ws,
      async close() {
        if (ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close();
        });
      },
    };
  }
}
