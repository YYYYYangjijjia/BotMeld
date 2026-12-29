import WebSocket from 'ws';
import { newSpeechIdentity, openSpeechKey, speechPublicKey, validSpeechBox, type SealedSpeech } from './speechKey.ts';
import { SpeechStream, speechKeyValid } from './speech.ts';
import type { SpeechKeyCommand, VoiceInput } from '../src/speech.ts';
import { issueOverSsh, SshTunnel } from './ssh.ts';
import {
  parseInvite,
  reads,
  requestPath,
  serverProtocol,
  type Connection,
  type Pairing,
  type Transport,
  type Routes,
  type Frame,
  type Route,
  type Params,
  type Reply,
} from '../src/platform.ts';

export type Credential = Omit<Connection, 'persistent'> & {
  token: string;
  // This device's key lives inside the encrypted pairing, never in Connection.
  speechApiKey?: string;
  speechIdentity?: string;
  serverSpeech?: SealedSpeech;
  direct?: string;
  lastSsh?: { host: string; port: number };
};
export interface Vault {
  persistent: boolean;
  read(): Credential | null;
  write(value: Credential): void;
  forget(): void;
  drafts(value?: string): string;
}
export function serverAddress(raw: string) {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('bad_address');
  }
  if (url.username || url.password || url.search || url.hash || raw.includes('\\'))
    throw new Error('bad_address');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new Error('secure_connection_required');
  if (!/^\/[\w./-]*$/.test(url.pathname)) throw new Error('bad_address');
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.href.replace(/\/+$/, '');
}
const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
export function problem(e: unknown) {
  // Fetch nests the network cause. WebSocket reports it directly.
  const err = e as { cause?: { code?: string }; code?: string };
  const code = String(err?.cause?.code ?? err?.code);
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code)) return 'certificate_invalid';
  if (/TLS|SSL/.test(code)) return 'handshake_failed';
  if (code === 'EAI_AGAIN' || code === 'ENOTFOUND') return 'dns_failed';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'timeout';
  if (e instanceof Error) {
    if (['AbortError', 'TimeoutError'].includes(e.name)) return 'timeout';
    if (/^[a-z][a-z0-9_]{1,64}$/.test(e.message)) return e.message;
  }
  return 'connection_lost';
}
export async function result<T>(action: () => Promise<T> | T): Promise<Reply<T>> {
  try {
    return { ok: true, data: await action() };
  } catch (error) {
    return { ok: false, error: problem(error) };
  }
}
async function json(origin: string, path: string, body?: unknown, token?: string) {
  const response = await fetch(origin + '/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(path === 'engine' || path === 'engine/reset' ? 45000 : 25000),
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) throw new Error('unauthorized');
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    if ([429,502,503,504].includes(response.status)) throw new Error('gateway_busy');
    throw new Error('not_botmeld');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'request_failed');
  return data;
}
async function verify(origin: string, expected: string) {
  const identity = await json(origin, 'identity');
  if (identity.protocol !== serverProtocol) throw new Error('unsupported_version');
  if (!id(expected) || identity.instanceId !== expected) throw new Error('different_server');
}
async function testStream(endpoint: string, token: string, cursor: unknown) {
  const url = new URL(endpoint.replace(/^http/, 'ws') + '/v1/events');
  url.searchParams.set('after', Number.isSafeInteger(cursor) ? String(cursor) : '0');
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: { authorization: 'Bearer ' + token },
      handshakeTimeout: 12000,
      followRedirects: false,
      perMessageDeflate: false,
      maxPayload: 8 * 1024 * 1024,
    });
    ws.on('error', () => reject(new Error('connection_lost')));
    ws.once('close', () => reject(new Error('connection_lost')));
    ws.once('open', () => {
      resolve();
      ws.terminate();
    });
  });
}

export class Link {
  private credentials: Credential | null = null;
  private close?: () => void;
  private busy = false;
  private epoch = 0;
  private vault: Vault;
  private tunnel: SshTunnel;
  private verifiedTunnel?: string;
  private issue: typeof issueOverSsh;
  private pairing?: AbortController;
  private emit: (frame: Frame) => void;
  readonly speech = new SpeechStream((event) => this.emit({ kind: 'voice', event }));
  private syncedSpeech?: SealedSpeech;
  private speechGeneration = 0;
  private authorizedSpeechRevision?: string;
  private forgetSyncedSpeech() {
    this.speechGeneration++;
    this.authorizedSpeechRevision = undefined;
    this.syncedSpeech = undefined;
    if (this.speech.synced) this.speech.stop('speech_cancelled');
  }
  private removeServerKey() {
    this.forgetSyncedSpeech();
    const c = this.credentials ?? this.vault.read();
    if (!c?.serverSpeech) return;
    const next = { ...c, serverSpeech: undefined };
    this.vault.write(next);
    if (this.credentials) this.credentials = next;
  }
  async speechKey(command: SpeechKeyCommand): Promise<boolean> {
    const c = this.current();
    if (command?.deviceId !== c.deviceId) throw Error('not_paired');
    switch (command.op) {
      case 'has':
        return speechKeyValid(c.speechApiKey);
      case 'hasSynced':
        return !!(c.manage && id(command.revision) && c.speechIdentity &&
          c.serverSpeech?.revision === command.revision && validSpeechBox(c.serverSpeech.box));
      case 'save':
      case 'clear': {
        if (this.busy) throw Error('pairing_busy');
        if (!this.vault.persistent) throw Error('keyring_unavailable');
        if (command.op === 'save' && !speechKeyValid(command.apiKey)) throw Error('speech_invalid_settings');
        const next = { ...c, speechApiKey: command.op === 'save' ? command.apiKey : undefined };
        this.vault.write(next);
        this.credentials = next;
        return command.op === 'save';
      }
      case 'forget':
        this.removeServerKey();
        return true;
      case 'sync': {
        if (!c.manage) throw Error('device_admin_required');
        if (!id(command.revision)) throw Error('speech_invalid_settings');
        if (this.syncedSpeech?.revision === command.revision) return true;
        // Never accept a persisted key based only on a renderer-supplied revision.
        if (command.revision === this.authorizedSpeechRevision &&
            c.speechIdentity && c.serverSpeech?.revision === command.revision && validSpeechBox(c.serverSpeech.box)) {
          this.syncedSpeech = c.serverSpeech;
          return true;
        }
        this.removeServerKey();
        const generation = this.speechGeneration;
        if (this.busy) throw Error('pairing_busy');
        if (!c.speechIdentity) {
          const speechIdentity = await newSpeechIdentity();
          if (this.busy || generation !== this.speechGeneration) throw Error('speech_cancelled');
          const next = { ...this.current(), speechIdentity };
          // Persist before the first request so a lost reply cannot lose the pinned identity.
          if (this.vault.persistent) this.vault.write(next);
          this.credentials = next;
        }
        const recipient = speechPublicKey(this.current().speechIdentity!);
        // Keep this header and the result out of the generic renderer request bridge.
        const response = await fetch(this.endpoint(c) + '/v1/speech-key', {
          headers: { authorization: 'Bearer ' + c.token, 'X-BotMeld-Speech-Key': 'sync',
            'X-BotMeld-Speech-Public': recipient },
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
        if (response.status === 401) throw Error('unauthorized');
        if (response.status === 403) throw Error('device_admin_required');
        if (response.status === 409) {
          const reason = (await response.json())?.error;
          throw Error(reason === 'speech_key_mismatch' ? reason : 'speech_stale_settings');
        }
        if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json'))
          throw Error('speech_open_failed');
        const data = await response.json();
        if (generation !== this.speechGeneration || this.current().deviceId !== c.deviceId)
          throw Error('speech_cancelled');
        if (data?.revision !== command.revision) throw Error('speech_stale_settings');
        if (!validSpeechBox(data.box)) throw Error('speech_key_mismatch');
        const serverSpeech = { revision: data.revision, box: data.box };
        const next = { ...this.current(), serverSpeech };
        this.vault.write(next);
        this.credentials = next;
        this.syncedSpeech = serverSpeech;
        return true;
      }
      default:
        throw Error('speech_invalid_settings');
    }
  }
  voice(frame: VoiceInput) {
    const c = this.current();
    let apiKey: string | undefined;
    if (frame?.action === 'open') {
      if (frame.route === 'local') apiKey = c.speechApiKey;
      if (frame.route === 'synced') {
        if (!c.manage) throw Error('device_admin_required');
        if (!this.syncedSpeech || !c.speechIdentity) throw Error('speech_not_configured');
        apiKey = openSpeechKey(c.speechIdentity, c.deviceId, this.syncedSpeech);
      }
    }
    const relay = frame?.action === 'open' && !apiKey;
    return this.speech.command(frame, relay ? this.endpoint(c) : '', relay ? c.token : '', apiKey);
  }
  constructor(vault: Vault, emit: (frame: Frame) => void, tunnel = new SshTunnel(), issue = issueOverSsh) {
    this.issue = issue;
    this.tunnel = tunnel;
    this.vault = vault;
    this.emit = emit;
  }
  transports(): Routes | null {
    const c = this.credentials ?? this.vault.read();
    if (!c) return null;
    return {
      ssh: !!c.sshHost,
      host: c.sshHost ?? c.lastSsh?.host,
      port: c.sshHost ? Number(new URL(c.origin).port || 80) : c.lastSsh?.port,
      direct: c.sshHost ? c.direct : c.origin,
    };
  }

  // Only a pinned address or the HTTPS address advertised over an already
  // authenticated SSH connection may receive the existing device token.
  private rememberDirect(c: Credential, advertised: unknown) {
    if (c.sshHost && !c.direct && typeof advertised === 'string' && advertised.startsWith('https://')) {
      c = { ...c, direct: serverAddress(advertised) };
      this.vault.write(c);
    }
    return c;
  }

  async switchTransport(target: Transport) {
    if (this.busy) throw new Error('pairing_busy');
    const c = this.credentials ?? this.vault.read();
    if (!c) throw new Error('not_paired');
    if (this.speech.active) throw new Error('speech_busy');
    const epoch = this.epoch;
    this.busy = true;
    try {
      let next: Credential;
      if (target.kind === 'ssh' && !c.sshHost) {
        if (!Number.isSafeInteger(target.port) || target.port < 1 || target.port > 65535)
          throw new Error('ssh_invalid_target');
        next = {
          ...c,
          direct: c.origin,
          origin: 'http://127.0.0.1:' + target.port,
          sshHost: target.host,
          lastSsh: { host: target.host, port: target.port },
        };
        if (!next.sshHost) throw new Error('ssh_invalid_target');
      } else if (target.kind === 'direct' && c.sshHost && c.direct) {
        next = {
          ...c,
          sshHost: undefined,
          origin: serverAddress(c.direct),
          lastSsh: { host: c.sshHost, port: Number(new URL(c.origin).port || 80) },
        };
      } else throw new Error('invalid_route');

      const url = await this.verified(next, c.instanceId);
      if (epoch !== this.epoch) throw new Error('not_paired');
      const data = await json(url, 'devices', undefined, c.token);
      if (data.instanceId !== c.instanceId || data.self?.id !== c.deviceId)
        throw new Error('different_server');
      await testStream(url, c.token, data.cursor);
      if (epoch !== this.epoch) throw new Error('not_paired');
      if (this.speech.active) throw new Error('speech_busy');
      if (this.endpoint(next) !== url) throw new Error('connection_lost');
      next.manage = !!data.self.manage;
      this.vault.write(next);
      this.forgetSyncedSpeech();
      this.epoch++;
      this.unwatch();
      if (c.sshHost) {
        this.tunnel.close();
        this.verifiedTunnel = undefined;
      }
      return this.opened(next);
    } catch (error) {
      if (!c.sshHost) {
        this.tunnel.close();
        this.verifiedTunnel = undefined;
      }
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private opened(value: Credential) {
    if (this.credentials?.deviceId !== value.deviceId) this.forgetSyncedSpeech();
    this.credentials = value;
    if (!value.manage) this.removeServerKey();
    const { origin, sshHost, name, instanceId, deviceId, manage } = value;
    return {
      origin,
      ...(sshHost ? { sshHost } : {}),
      name,
      instanceId,
      deviceId,
      manage,
      persistent: this.vault.persistent,
    };
  }
  private endpoint(c: Credential) {
    if (c.sshHost === undefined) return c.origin;
    if (this.verifiedTunnel !== this.tunnel.url()) throw new Error('connection_lost');
    return this.verifiedTunnel;
  }
  private async verified(c: Pick<Credential, 'origin' | 'sshHost'>, expected: string) {
    const origin = serverAddress(c.origin);
    if (c.sshHost === undefined) {
      await verify(origin, expected);
      return origin;
    }
    const url = await this.tunnel.open(c.sshHost, origin);
    try {
      await verify(url, expected);
    } catch (error) {
      if (problem(error) === 'connection_lost') throw new Error('ssh_service');
      throw error;
    }
    if (this.tunnel.url() !== url) throw new Error('connection_lost');
    this.verifiedTunnel = url;
    return url;
  }
  previewScope() {
    const pair = this.credentials ?? this.vault.read();
    if (!pair) throw new Error('not_paired');
    return { deviceId: pair.deviceId, instanceId: pair.instanceId };
  }
  private current() {
    if (!this.credentials) throw new Error('not_paired');
    return this.credentials;
  }
  async restore() {
    if (this.busy) throw new Error('pairing_busy');
    const c = this.credentials ?? this.vault.read();
    if (!c) return null;
    const epoch = this.epoch;
    try {
      const endpoint = await this.verified(c, c.instanceId);
      if (epoch !== this.epoch) throw new Error('not_paired');
      const d = await json(endpoint, 'devices', undefined, c.token);
      if (d.instanceId !== c.instanceId || d.self?.id !== c.deviceId) throw new Error('different_server');
      if (epoch !== this.epoch) throw new Error('not_paired');
      return this.opened(
        this.rememberDirect(
          { ...(this.credentials ?? c), origin: serverAddress(c.origin), manage: !!d.self.manage },
          d.publicOrigin,
        ),
      );
    } catch (error) {
      if (epoch === this.epoch && problem(error) === 'unauthorized') this.removeServerKey();
      if (c.sshHost && epoch === this.epoch) this.tunnel.close();
      throw error;
    }
  }
  async pair(input: Pairing) {
    if (this.busy) throw new Error('pairing_busy');
    if (this.credentials || this.vault.read()) throw new Error('already_paired');
    const name = input.name.trim();
    if (!name || name.length > 80) throw new Error('invalid_device');
    this.busy = true;
    const epoch = ++this.epoch;
    this.pairing = new AbortController();
    try {
      let origin: string;
      let invitation: string;
      if (input.pairViaSsh !== undefined) {
        if (input.sshHost !== undefined || input.invitation !== undefined) throw new Error('invalid_pairing');
        const expected = input.origin ? serverAddress(input.origin) : '';
        if (expected && !expected.startsWith('https://')) throw new Error('secure_connection_required');
        const issued = await this.issue(input.pairViaSsh, this.pairing.signal);
        origin = serverAddress(issued.origin);
        if (!origin.startsWith('https://')) throw new Error('secure_connection_required');
        if (expected && expected !== origin) throw new Error('ssh_origin_mismatch');
        invitation = issued.invitation;
      } else {
        origin = serverAddress(input.origin);
        invitation = input.invitation;
      }
      if (epoch !== this.epoch) throw new Error('not_paired');
      const invite = parseInvite(invitation);
      const endpoint = await this.verified({ origin, sshHost: input.sshHost }, invite.instanceId);
      if (epoch !== this.epoch) throw new Error('not_paired');
      const r = await json(endpoint, 'pair', { ...invite, name, platform: 'windows' });
      if (
        r.instanceId !== invite.instanceId ||
        r.protocol !== serverProtocol ||
        !id(r.device?.id) ||
        !id(r.token)
      )
        throw new Error('invalid_pairing');
      const cred = {
        origin,
        ...(input.sshHost ? { sshHost: input.sshHost } : {}),
        name,
        token: r.token,
        instanceId: r.instanceId,
        deviceId: r.device.id,
        manage: !!r.device.manage,
      };
      if (epoch !== this.epoch) throw new Error('not_paired');
      const paired = this.rememberDirect(cred, r.publicOrigin);
      if (paired === cred) this.vault.write(cred);
      return this.opened(paired);
    } finally {
      if (!this.credentials) this.tunnel.close();
      this.pairing = undefined;
      this.busy = false;
    }
  }
  disconnect() {
    this.epoch++;
    this.forgetSyncedSpeech();
    this.pairing?.abort();
    this.speech.stop('speech_cancelled');
    this.unwatch();
    this.tunnel.close();
    this.verifiedTunnel = undefined;
    this.credentials = null;
  }
  forget() {
    if (this.busy) throw new Error('pairing_busy');
    this.disconnect();
    this.vault.forget();
    return null;
  }
  async call(route: Route, params: Params = {}) {
    const c = this.current();
    const path = requestPath(route,params);
    const epoch = this.epoch;
    const response = await json(this.endpoint(c), path, reads.has(route) ? undefined : params, c.token)
      .catch(error => {
        if (epoch === this.epoch && problem(error) === 'unauthorized') this.removeServerKey();
        throw error;
      });
    if (epoch !== this.epoch) throw new Error('not_paired');
    if (route === 'speech' && (!response.manage || !response.enabled || !response.syncAvailable ||
        (c.serverSpeech && response.revision !== c.serverSpeech.revision && c.serverSpeech === this.current().serverSpeech)))
      this.removeServerKey();
    if (route === 'speech' && response.manage && response.enabled && response.syncAvailable)
      this.authorizedSpeechRevision = response.revision;
    if (route === 'devices' && response.self?.manage === false) this.removeServerKey();
    return response as unknown;
  }
  drafts(deviceId?: string, contents?: string) {
    const c = this.current();
    if (contents !== undefined) {
      if (c.deviceId !== deviceId || typeof contents !== 'string' || contents.length > 4_000_000)
        throw new Error('invalid_drafts');
      this.vault.drafts(contents);
      return null;
    }
    return this.vault.drafts();
  }
  unwatch() {
    if (!this.speech.direct) this.speech.stop('speech_cancelled');
    this.close?.();
    this.close = undefined;
  }
  watch(key: string, after: number, session?: string) {
    const c = this.current();
    if (!id(key) || !Number.isSafeInteger(after) || after < 0 || (session !== undefined && !id(session)))
      throw new Error('invalid_cursor');
    this.unwatch();
    const url = new URL(this.endpoint(c).replace(/^http/, 'ws') + '/v1/events');
    url.searchParams.set('after', String(after));
    if (session) url.searchParams.set('watch', session);
    const socket = new WebSocket(url, {
      headers: { authorization: 'Bearer ' + c.token },
      perMessageDeflate: false,
      handshakeTimeout: 12000,
      maxPayload: 8 * 1024 * 1024,
      followRedirects: false,
    });
    let batch: unknown[] = [];
    let timer: NodeJS.Timeout | undefined;
    let active = true,
      alive = true;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (active && batch.length) this.emit({ kind: 'batch', key, entries: batch });
      batch = [];
    };
    const heartbeat = setInterval(() => {
      if (!alive) return end('stream_lost');
      if (socket.readyState === WebSocket.OPEN) {
        alive = false;
        socket.ping();
      }
    }, 20000);
    const end = (error?: string) => {
      if (!active) return;
      clearInterval(heartbeat);
      flush();
      active = false;
      socket.terminate();
      if (error) {
        if (error === 'unauthorized') this.removeServerKey();
        this.emit({ kind: 'closed', key, error });
      }
    };
    this.close = () => end();
    socket.on('pong', () => {
      alive = true;
    });
    socket.on('open', () => {
      if (active) this.emit({ kind: 'ready', key });
    });
    socket.on('message', (buf) => {
      if (!active) return;
      try {
        batch.push(JSON.parse(buf.toString()));
      } catch {
        return end('invalid_frame');
      }
      if (batch.length >= 48) flush();
      else timer ??= setTimeout(flush, 16);
    });
    socket.on('unexpected-response', (_, res) => {
      res.destroy();
      end(
        res.statusCode === 401
          ? 'unauthorized'
          : res.statusCode === 409
            ? 'invalid_cursor'
            : [429,502,503,504].includes(res.statusCode ?? 0) ? 'gateway_busy' : 'connection_lost',
      );
    });
    socket.on('error', e => {
      const reason = problem(e);
      end(['dns_failed','handshake_failed','certificate_invalid','timeout'].includes(reason) ? reason : 'stream_lost');
    });
    socket.on('close', () => end('stream_lost'));
    return null;
  }
}
