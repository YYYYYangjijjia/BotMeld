import dns from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { Fault, record, type Dict } from './common.ts';

// DNS names only. No URL credentials, opaque query credentials, or alternate
// spellings of IP literals. URL() canonicalizes numeric and hex IPv4 first.
export function validateEndpoint(value: string) {
  const url = typeof value === 'string' && value.length <= 2048 && URL.parse(value);
  if (
    !url ||
    url.protocol !== 'https:' ||
    !/^https:\/\/[\w.-]+(?::\d+)?(?:\/[\w./~+-]*)?$/i.test(value) ||
    !url.hostname.includes('.') ||
    isIP(url.hostname) ||
    url.hostname.length > 253 ||
    url.port === '0' ||
    url.hostname.split('.').some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label)) ||
    /\.(?:localhost|local|internal|home|lan|arpa)$/.test(url.hostname)
  ) {
    throw new Fault('mcp_endpoint_invalid', 400);
  }
  return url.href;
}

const blocked = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '168.63.129.16/32',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [ip, bits] = range.split('/') as [string, string];
  blocked.addSubnet(ip, Number(bits), ip.includes(':') ? 'ipv6' : 'ipv4');
}

export function publicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address);
  // Only global unicast, excluding translation, transition and documentation addresses.
  return family === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !blocked.check(address, 'ipv6');
}

// Pass the checked records directly to net.connect. A separate preflight lookup
// followed by the default lookup would let a rebinding host change its answer.
export const pinnedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true }, (error, addresses) => {
    if (error || !addresses.length) return callback(new Fault('mcp_unavailable'), '');
    let own: Set<string | undefined>;
    try {
      own = new Set(
        Object.values(networkInterfaces())
          .flat()
          .map((item) => item?.address),
      );
    } catch {
      return callback(new Fault('mcp_unavailable'), '');
    }
    if (addresses.some((a) => !publicAddress(a.address) || own.has(a.address)))
      return callback(new Fault('mcp_endpoint_invalid', 400), '');
    const first = addresses[0]!;
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

export const maxFrame = 4 * 1024 * 1024;
export const modern = '2026-07-28';
export class SessionExpired extends Fault {
  constructor() {
    super('mcp_unavailable');
  }
}

function response(data: string, id: number) {
  let rpc: unknown;
  try {
    rpc = JSON.parse(data);
  } catch {
    throw new Fault('mcp_protocol');
  }
  if (!record(rpc) || rpc.jsonrpc !== '2.0') throw new Fault('mcp_protocol');
  if (rpc.id === undefined && typeof rpc.method === 'string' && rpc.method.startsWith('notifications/'))
    return;
  if (rpc.id !== id || 'method' in rpc || 'result' in rpc === 'error' in rpc) throw new Fault('mcp_protocol');
  if (record(rpc.error) && Number.isInteger(rpc.error.code)) {
    if (rpc.error.code === -32601 || rpc.error.code === -32602) throw new Fault('mcp_rpc');
    throw new Fault('mcp_protocol');
  }
  if (!record(rpc.result)) throw new Fault('mcp_protocol');
  return rpc.result;
}

// Bound the entire response, including comments and progress frames. Dispatch
// SSE events as they arrive: the server need not close after its last event.
async function readResult(res: IncomingMessage, id: number) {
  const type = res.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json' && type !== 'text/event-stream') throw new Fault('mcp_protocol');
  let bytes = 0;
  let pending = '';
  let trailingCr = false;
  let data: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of res) {
    bytes += chunk.length;
    if (bytes > maxFrame) throw new Fault('mcp_too_large');
    let text = decoder.decode(chunk, { stream: true });
    if (type === 'application/json') {
      pending += text;
      continue;
    }
    if (!text) continue;
    if (trailingCr && text.startsWith('\n')) text = text.slice(1);
    trailingCr = text.endsWith('\r');
    let start = 0;
    for (const end of text.matchAll(/\r\n|\n|\r/g)) {
      const line = pending + text.slice(start, end.index);
      pending = '';
      start = end.index + end[0].length;
      if (!line) {
        const event = data.join('\n');
        data = [];
        if (!event.trim()) continue;
        const result = response(event, id);
        if (result) return result;
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    pending += text.slice(start);
  }
  pending += decoder.decode();
  const result = type === 'application/json' && response(pending, id);
  if (!result) throw new Fault('mcp_protocol');
  return result;
}

export class McpHttp {
  private readonly endpoint: URL;
  private readonly token?: string;
  private readonly testPort?: number;
  private readonly agent = new https.Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 1 });
  private serial = 0;
  private closed = false;
  private cancelling?: Promise<void>;
  session?: string;

  constructor(url: string, token?: string, testPort?: number) {
    this.endpoint = new URL(validateEndpoint(url));
    this.token = token;
    if (this.endpoint.origin === 'https://mcp.test') this.testPort = testPort;
  }

  private async send(signal: AbortSignal, version: string, message?: Dict) {
    const body = message ? JSON.stringify(message) : '';
    if (Buffer.byteLength(body) > maxFrame) throw new Fault('mcp_too_large');
    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
    };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (version) headers['Mcp-Protocol-Version'] = version;
    if (this.session) headers['Mcp-Session-Id'] = this.session;
    if (version === modern && message) {
      headers['Mcp-Method'] = String(message.method);
      if (message.method === 'tools/call' && record(message.params))
        headers['Mcp-Name'] = String(message.params.name);
    }
    const options = { signal, headers, method: message ? 'POST' : 'DELETE' };
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = this.testPort
        ? http.request({
            ...options,
            agent: false,
            hostname: '127.0.0.1',
            port: this.testPort,
            path: this.endpoint.pathname,
          })
        : https.request(this.endpoint, { ...options, agent: this.agent, lookup: pinnedLookup });
      req.once('error', reject);
      req.once('response', resolve);
      req.end(body);
    });
  }

  async request(method: string, params: Dict, version: string, signal: AbortSignal): Promise<Dict> {
    const id = method.startsWith('notifications/') ? undefined : ++this.serial;
    const message = { jsonrpc: '2.0', id, method, params };
    try {
      const res = await this.send(signal, version, message);
      try {
        const status = res.statusCode ?? 0;
        if (status === 401) throw new Fault('mcp_auth');
        if (status === 403) throw new Fault('mcp_forbidden', 403);
        if (status === 429) throw new Fault('mcp_rate_limited', 429);
        if ((status === 400 || status === 404) && method === 'initialize') throw new Fault('mcp_rpc');
        if (status === 404 && this.session) {
          this.session = undefined;
          throw new SessionExpired();
        }
        // node:https never follows redirects or sends auth to the Location.
        if (status < 200 || status >= 300) throw new Fault('mcp_unavailable');
        if (id === undefined) return {};
        const result = await readResult(res, id);
        if (method === 'initialize') {
          const session = res.headers['mcp-session-id'];
          if (session !== undefined && (typeof session !== 'string' || !/^[!-~]{1,512}$/.test(session)))
            throw new Fault('mcp_protocol');
          this.session = session;
        }
        return result;
      } finally {
        if (!res.complete || !res.readableEnded) res.destroy();
      }
    } catch (error) {
      if (!this.closed && signal.aborted && version && version !== modern && id !== undefined) {
        this.cancelling = this.cleanup(version, {
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: id },
        });
      }
      throw error;
    }
  }

  private async cleanup(version: string, message?: Dict) {
    try {
      const response = await this.send(AbortSignal.timeout(750), version, message);
      response.destroy();
    } catch {
      // The session may already be gone. Never replay an operation on cleanup.
    }
  }

  async close(version: string, revoked: boolean) {
    this.closed = true;
    if (this.cancelling) await this.cancelling;
    if (this.session && !revoked) await this.cleanup(version);
    this.agent.destroy();
  }
}
