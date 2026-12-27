import { billMonth, speechAllowance, speechPlan, volcBalance, type BillingAuth, type ServiceReading, type SpeechPlan } from '../monitors/accounts.ts';
import { WebSocket } from 'ws';
import { Fault, record, safeId } from '../common.ts';
import type { Devices, Peer } from '../devices.ts';
import type { Ledger } from '../work/ledger.ts';
import { sealSpeech, speechRecipient } from './envelope.ts';
import { fields } from '../work/model.ts';
import { checkSpeech, createSession, frame, openDoubao, providerError, speechModel, Transcript } from './doubao.ts';
import { SpeechSettings, hotwords, type SpeechStatus } from './settings.ts';

export type SpeechOptions = {
  directory?: string;
  apiKey?: string;
  billing?: BillingAuth;
  speechProject?: string;
  // Only server construction can replace the transport for isolated tests.
  connect?: typeof openDoubao;
};
function code(e: unknown, fallback: string) {
  return e instanceof Fault && e.code.startsWith('speech_') ? e.code : fallback;
}
function finish(client: WebSocket, error?: string) {
  if (client.readyState !== WebSocket.OPEN) return;
  if (error) client.send(JSON.stringify({ kind: 'error', error }));
  client.close();
  const timeout = setTimeout(() => client.terminate(), 1500);
  client.once('close', () => clearTimeout(timeout));
}

class Dictation {
  private readonly settings: SpeechSettings;
  private readonly connect: typeof openDoubao;
  private readonly client: WebSocket;
  private readonly release: () => void;
  private readonly transcript = new Transcript();
  private upstream?: WebSocket;
  private phase: 'waiting' | 'opening' | 'recording' | 'finishing' | 'closed' = 'waiting';
  private timer?: NodeJS.Timeout;
  private duration?: NodeJS.Timeout;
  private paused = false;
  private started = 0;
  private bytes = 0;
  private frames = 0;
  constructor(client: WebSocket, settings: SpeechSettings, connect: typeof openDoubao, release: Dictation['release']) {
    this.client = client;
    this.settings = settings;
    this.connect = connect;
    this.release = release;
    this.timeout(5000);
    client.once('close', () => this.stop());
    client.once('error', () => this.stop());
    client.on('message', (bytes, binary) => {
      if (this.phase === 'closed') return;
      try {
        if (!Buffer.isBuffer(bytes)) return this.stop('speech_protocol');
        if (binary) this.audio(bytes);
        else this.control(JSON.parse(bytes.toString('utf8')));
      } catch (e) {
        this.stop(code(e, 'speech_protocol'));
      }
    });
  }
  private timeout(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.stop('speech_timeout'), ms);
  }
  stop(error?: string, completed = false) {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    clearTimeout(this.timer);
    clearTimeout(this.duration);
    this.release();
    const upstream = this.upstream;
    if (completed && upstream?.readyState === WebSocket.OPEN) {
      upstream.close();
      const force = setTimeout(() => upstream.terminate(), 1500);
      upstream.once('close', () => clearTimeout(force));
    } else upstream?.terminate();
    finish(this.client, error);
  }
  private control(input: unknown) {
    if (!record(input)) return this.stop('speech_protocol');
    if (input.kind === 'cancel') return this.stop();
    if (input.kind === 'pause' || input.kind === 'resume') {
      fields(input, ['kind']);
      if (this.phase !== 'recording') return this.stop('speech_protocol');
      // Pausing stops audio capture. The absolute five-minute limit still applies.
      this.paused = input.kind === 'pause';
      this.timeout(this.paused ? 302000 : 15000);
      return;
    }
    if (input.kind === 'finish') {
      fields(input, ['kind']);
      if (this.phase !== 'recording') return this.stop('speech_protocol');
      if (!this.bytes) return this.stop('speech_no_audio');
      clearTimeout(this.duration);
      this.phase = 'finishing';
      this.timeout(15000);
      this.upstream!.send(frame('session.close'));
      return;
    }
    if (this.phase !== 'waiting' || input.kind !== 'start') return this.stop('speech_protocol');
    const { apiKey, hints } = this.settings.session(input);
    this.started = performance.now();
    this.phase = 'opening';
    this.timeout(10000);
    let remote: WebSocket;
    try {
      remote = this.upstream = this.connect(apiKey);
    } catch {
      return this.stop('speech_open_failed');
    }
    remote.on('error', () =>
      this.stop(this.phase === 'opening' ? 'speech_open_failed' : 'speech_incomplete'),
    );
    remote.once('unexpected-response', (_, response) => {
      const status = response.statusCode;
      this.stop(
        status === 401 || status === 403
          ? 'speech_auth'
          : status === 429
            ? 'speech_provider_limited'
            : 'speech_open_failed',
      );
      response.destroy();
    });
    remote.once('close', () => this.stop('speech_incomplete'));
    remote.once('open', () => {
      if (this.phase === 'opening') remote.send(createSession(hints));
    });
    remote.on('message', (bytes, binary) => {
      if (this.phase === 'closed') return;
      try {
        if (binary || !Buffer.isBuffer(bytes)) return this.stop('speech_provider');
        const event: unknown = JSON.parse(bytes.toString('utf8'));
        if (!record(event) || typeof event.type !== 'string') return this.stop('speech_provider');
        if (event.type === 'error' || event.type === 'session.failed')
          return this.stop(providerError(event.error));
        if (this.client.readyState !== WebSocket.OPEN) return this.stop();
        if (this.client.bufferedAmount > 256 * 1024) return this.stop('speech_incomplete');
        if (this.phase === 'opening') {
          if (event.type !== 'session.created') return this.stop('speech_provider');
          this.phase = 'recording';
          this.timeout(15000);
          this.duration = setTimeout(() => this.stop('speech_duration'), 302_000);
          this.client.send(JSON.stringify({ kind: 'ready' }));
          return;
        }
        const final = event.type === 'session.closed';
        if (final && this.phase !== 'finishing') return this.stop('speech_incomplete');
        const text = final ? this.transcript.final() : this.transcript.accept(event);
        if (text !== undefined) {
          if (text.includes(apiKey)) return this.stop('speech_provider');
          this.client.send(JSON.stringify({ kind: final ? 'final' : 'partial', text }));
        }
        if (final) this.stop(undefined, true);
      } catch (e) {
        this.stop(code(e, 'speech_provider'));
      }
    });
  }
  private audio(chunk: Buffer) {
    if (this.phase !== 'recording') return this.stop('speech_protocol');
    // 16 kHz, signed little-endian PCM16, one channel. Bound the total audio,
    // wall time, message rate and queue separately, including tiny frames.
    if (!chunk.length || chunk.length > 6400 || chunk.length % 2) return this.stop('speech_invalid_audio');
    const elapsed = performance.now() - this.started;
    this.bytes += chunk.length;
    if (this.bytes > 300 * 32000) return this.stop('speech_duration');
    if (this.bytes > 32 * (elapsed + 1500) || ++this.frames > 150 + elapsed / 10)
      return this.stop('speech_audio_rate');
    if (this.upstream?.readyState !== WebSocket.OPEN || this.upstream.bufferedAmount > 256 * 1024)
      return this.stop('speech_incomplete');
    if (!this.paused) this.timeout(15000);
    for (let offset = 0; offset < chunk.length; offset += 3200)
      this.upstream.send(
        frame('input_audio_buffer.append', { audio: chunk.toString('base64', offset, offset + 3200) }),
      );
  }
}

// No recording, transcript, authorization or word list goes into the journal.
// Each socket owns one utterance session and is cancelled on device revocation.
export class SpeechService {
  private readonly settings: SpeechSettings;
  private readonly connect: typeof openDoubao;
  private checking?: AbortController;
  private bill?: { at: number; pending: boolean; value: Promise<SpeechPlan> };
  async plan(manual = false) {
    const { auth, project } = this.settings.allowance();
    if (!auth) return;
    const now = Date.now();
    const last = this.bill;
    if (last && billMonth(last.at) === billMonth(now) &&
        (last.pending || now - last.at < (manual ? 5000 : 86400_000))) return last.value;
    // Share one bounded check across monitoring targets and simultaneous manual refreshes.
    const entry = { at: now, pending: true, value: speechPlan(auth, project, AbortSignal.timeout(8000), now) };
    this.bill = entry;
    try {
      return await entry.value;
    } finally {
      entry.pending = false;
    }
  }
  async testIam(peer: Peer, input: unknown): Promise<SpeechStatus> {
    fields(input, ['kind', 'revision', 'iam']);
    this.settings.checkRevision(peer, input.revision);
    const { auth, project } = this.settings.allowance(input.iam);
    if (!auth || !input.iam) throw new Fault('speech_invalid_settings', 400);
    const signal = AbortSignal.timeout(8000);
    const [pack, billing] = await Promise.all([speechAllowance(auth, project, signal), volcBalance(auth, signal)]);
    this.settings.checkRevision(peer, input.revision);
    return { ...this.settings.status(peer), iamTest: { pack: pack.state, balance: billing?.state === 'verified' } };
  }
  async probe(signal: AbortSignal): Promise<ServiceReading> {
    const base = { kind: 'service', provider: 'doubao' } as const;
    if (this.active.size || this.checking) return { ...base, state: 'busy' };
    const controller = (this.checking = new AbortController());
    try {
      const { apiKey, hints } = this.settings.session({ kind: 'start', useHotwords: false });
      const current = AbortSignal.any([controller.signal, signal]);
      const { auth, project } = this.settings.allowance();
      const accountSignal = AbortSignal.any([current, AbortSignal.timeout(8000)]);
      const [state, billing, speechPack, plan] = await Promise.all([
        checkSpeech(this.connect, apiKey, hints.delay, current),
        volcBalance(auth, accountSignal),
        speechAllowance(auth, project, accountSignal),
        this.plan(),
      ]);
      if (controller.signal.aborted) return { ...base, state: 'busy' };
      return { ...base, state, speechModel, billing, speechPack, speechPlan: plan,
        ...(this.settings.sharedIam && { sharedIam: true }) };
    } catch (e) {
      return {
        ...base,
        state:
          e instanceof Fault && ['speech_disabled', 'speech_not_configured'].includes(e.code)
            ? 'disabled'
            : 'unknown',
      };
    } finally {
      this.checking = undefined;
    }
  }
  private readonly active = new Map<string, Dictation>();
  private readonly starts = new Map<string, number[]>();
  private readonly unbind: () => void;
  private readonly ledger: Ledger;
  constructor(devices: Devices, ledger: Ledger, options: SpeechOptions = {}) {
    this.ledger = ledger;
    ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS speech_projects(project TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
    );
    ledger.db.exec('CREATE TABLE IF NOT EXISTS speech_devices(device TEXT PRIMARY KEY, recipient TEXT NOT NULL) STRICT');
    this.settings = new SpeechSettings(options.directory, options.apiKey, options.billing, options.speechProject);
    this.connect = options.connect ?? openDoubao;
    this.unbind = devices.onRevoke((id) => {
      ledger.db.prepare('DELETE FROM speech_devices WHERE device=?').run(id);
      this.active.get(id)?.stop('speech_cancelled');
      this.starts.delete(id);
    });
  }
  syncKey(peer: Peer, header: unknown) {
    const settings = this.settings.syncKey(peer);
    const { key, pin } = speechRecipient(header);
    // First authenticated sync binds this pairing. Rotations replace only the
    // encrypted speech key. Replacing the recipient requires a new pairing.
    const db = this.ledger.db;
    const row = db.prepare('SELECT recipient FROM speech_devices WHERE device=?').get(peer.id);
    if (row && row.recipient !== pin) throw new Fault('speech_key_mismatch', 409);
    const sealed = sealSpeech(key, peer.id, settings);
    if (!row) db.prepare('INSERT INTO speech_devices VALUES(?,?)').run(peer.id, pin);
    return sealed;
  }
  command(peer: Peer, input: unknown): SpeechStatus {
    if (!record(input)) throw new Fault('speech_invalid_settings', 400);
    const project =
      input.projectId === undefined ? undefined : this.ledger.project(safeId(input.projectId)).id;
    if (input.kind === 'status') fields(input, ['kind', 'projectId']);
    else if (input.kind === 'project') {
      fields(input, ['kind', 'projectId', 'revision', 'projectWords', 'includeFilenames']);
      this.settings.checkRevision(peer, input.revision);
      if (!project || typeof input.includeFilenames !== 'boolean')
        throw new Fault('speech_invalid_settings', 400);
      const record = { projectWords: hotwords(input.projectWords), includeFilenames: input.includeFilenames };
      this.settings.checkWords(record.projectWords);
      this.ledger.db
        .prepare('INSERT OR REPLACE INTO speech_projects VALUES(?,?)')
        .run(project, JSON.stringify(record));
      this.settings.renewed();
    } else {
      const stop = this.settings.save(peer, input);
      this.bill = undefined;
      if (stop) for (const session of this.active.values()) session.stop('speech_cancelled');
    }
    const status = this.settings.status(peer);
    if (project) {
      const item = this.ledger.db.prepare('SELECT data FROM speech_projects WHERE project=?').get(project);
      const config = item ? JSON.parse(String(item.data)) : { projectWords: [], includeFilenames: false };
      this.settings.checkWords(config.projectWords);
      status.projectWords = config.projectWords;
      status.includeFilenames = config.includeFilenames;
    }
    return status;
  }
  accept(peer: Peer, client: WebSocket) {
    client.on('error', () => client.terminate());
    if (this.active.size >= 3 || this.active.has(peer.id)) return finish(client, 'speech_busy');
    // Only guard rapid reconnect loops. Short utterances have no minute quota.
    const now = performance.now();
    const starts = (this.starts.get(peer.id) ?? []).filter(t => now - t < 5000);
    if (starts.length >= 10) return finish(client, 'speech_device_limit');
    this.starts.set(peer.id, [...starts, now]);
    this.checking?.abort();
    this.active.set(
      peer.id,
      new Dictation(client, this.settings, this.connect, () => this.active.delete(peer.id)),
    );
  }
  close() {
    this.unbind();
    this.checking?.abort();
    for (const session of this.active.values()) session.stop();
  }
}
