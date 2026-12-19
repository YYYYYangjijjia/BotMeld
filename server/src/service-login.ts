// RFC 8628. Only operator-registered public clients, never issuer URLs from an
// MCP response. No HTTP callbacks on the desktop or new public listener.
import { request } from 'node:https';
import { Fault, record, type Dict } from './common.ts';
import { pinnedLookup, validateEndpoint } from './mcp-http.ts';
import { validateToken } from './extension-sources.ts';

type Registration = { device: string; token: string; clientId: string; scope: string; verification: string };
export type Registrations = Record<string, Registration>;
export type Login = { verification: string; code: string; expiresAt: number; interval: number };
type Pending = { secret: string; screen: Login; next: number; busy: boolean };
type Submit = (url: string, fields: Record<string, string>) => Promise<Dict>;

const fail = () => new Fault('oauth_failed', 409);
const submit: Submit = (url, fields) =>
  new Promise((resolve, reject) => {
    const body = new URLSearchParams(fields).toString();
    const req = request(
      url,
      {
        method: 'POST',
        agent: false,
        lookup: pinnedLookup,
        signal: AbortSignal.timeout(10000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        if (res.statusCode !== 200 && res.statusCode !== 400) {
          res.destroy();
          return reject(fail());
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('error', () => reject(fail()));
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 32768) {
            res.destroy();
            reject(fail());
          }
        });
        res.on('end', () => {
          try {
            const data = JSON.parse(text);
            if (record(data) && (res.statusCode === 200 || data.error)) return resolve(data);
          } catch {
            /* Errors must never include provider bodies. */
          }
          reject(fail());
        });
      },
    );
    req.on('error', () => reject(fail()));
    req.end(body);
  });

export class DeviceLogin {
  private readonly configs = new Map<string, Registration>();
  private readonly waiting = new Map<string, Pending>();
  private readonly send: Submit;
  private readonly now: () => number;
  constructor(registrations: Registrations = {}, clock = Date.now, post: Submit = submit) {
    this.send = post;
    this.now = clock;
    if (!record(registrations)) throw fail();
    for (const [url, value] of Object.entries(registrations)) {
      if (
        !record(value) ||
        typeof value.clientId !== 'string' ||
        !value.clientId ||
        typeof value.scope !== 'string'
      )
        throw fail();
      const device = validateEndpoint(value.device),
        token = validateEndpoint(value.token);
      if (new URL(device).origin !== new URL(token).origin) throw fail();
      this.configs.set(validateEndpoint(url), {
        device,
        token,
        clientId: value.clientId,
        scope: value.scope,
        verification: validateEndpoint(value.verification),
      });
    }
  }
  info(url: string) {
    const c = this.configs.get(url);
    if (c) return { verification: c.verification, scope: c.scope };
  }
  async start(key: string, url: string) {
    const config = this.configs.get(url);
    if (!config) throw fail();
    for (const [id, p] of this.waiting) if (p.screen.expiresAt <= this.now()) this.waiting.delete(id);
    if (this.waiting.size >= 16) throw new Fault('mcp_busy', 409);
    const result = await this.send(config.device, {
      client_id: config.clientId,
      scope: config.scope,
      resource: url,
    });
    const { device_code: secret, user_code: code, expires_in: ttl, interval = 5 } = result;
    if (
      typeof secret !== 'string' ||
      !secret ||
      typeof code !== 'string' ||
      !/^[a-zA-Z0-9 -]{3,32}$/.test(code) ||
      typeof ttl !== 'number' ||
      !Number.isSafeInteger(ttl) ||
      ttl <= 0 ||
      typeof interval !== 'number' ||
      !Number.isSafeInteger(interval) ||
      interval <= 0 ||
      validateEndpoint(String(result.verification_uri ?? result.verification_url)) !== config.verification
    )
      throw fail();
    const screen = {
      code,
      verification: config.verification,
      expiresAt: this.now() + Math.min(ttl, 900) * 1000,
      interval,
    };
    this.waiting.set(key, { secret, screen, next: this.now() + interval * 1000, busy: false });
    return screen;
  }
  async poll(key: string, url: string) {
    const config = this.configs.get(url);
    const p = this.waiting.get(key);
    if (!config || !p || p.screen.expiresAt <= this.now()) throw fail();
    if (this.now() < p.next || p.busy) return { login: p.screen };
    p.busy = true;
    try {
      const result = await this.send(config.token, {
        client_id: config.clientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: p.secret,
        resource: url,
      });
      if (this.waiting.get(key) !== p || p.screen.expiresAt <= this.now()) throw fail();
      if (result.error === 'authorization_pending' || result.error === 'slow_down') {
        if (result.error === 'slow_down') p.screen.interval += 5;
        p.next = this.now() + p.screen.interval * 1000;
        return { login: p.screen };
      }
      this.waiting.delete(key);
      if (result.error || String(result.token_type).toLowerCase() !== 'bearer') throw fail();
      return { token: validateToken(result.access_token) };
    } finally {
      p.busy = false;
    }
  }
}
