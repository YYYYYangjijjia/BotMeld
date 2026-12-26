import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { Fault, record, type Dict } from '../common.ts';
import type { SessionHints } from './settings.ts';

export function openDoubao(apiKey: string) {
  return new WebSocket('wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime', {
    headers: { 'X-Api-Key': apiKey },
    followRedirects: false,
    rejectUnauthorized: true,
    perMessageDeflate: false,
    maxPayload: 256 * 1024,
    handshakeTimeout: 8000,
  });
}
export function frame(type: string, data: Dict = {}) {
  return JSON.stringify({ type, event_id: randomBytes(12).toString('hex'), ...data });
}
export const speechModel = 'seed-asr-realtime-2.0';
export function createSession({ delay, keywords }: SessionHints) {
  return frame('session.create', {
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'pcm', rate: 16000 },
          transcription: {
            model: speechModel,
            delay,
            ...(keywords.length ? { keywords } : {}),
          },
          turn_detection: { type: 'server_vad', silence_duration_ms: 800 },
        },
      },
    },
  });
}

// Only stable local errors cross the device boundary. Upstream messages may
// contain credential details, echoed request data or internal identifiers.
export function providerError(error: unknown) {
  const code = record(error) ? error.code : undefined;
  switch (code) {
    case 'authentication_error':
    case 'authorization_error':
      return 'speech_auth';
    case 'insufficient_quota':
    case 'insufficient_balance':
      return 'speech_quota';
    case 'rate_limit_error':
    case 'server_overloaded':
      return 'speech_rate_limited';
    case 'empty_audio':
      return 'speech_no_audio';
    case 'invalid_audio':
    case 'unsupported_audio_format':
    case 'audio_decoder_error':
      return 'speech_invalid_audio';
    case 'audio_input_timeout':
    case 'session_expired':
      return 'speech_timeout';
    default:
      return 'speech_provider';
  }
}

type Sentence = { text: string; done: boolean };
const partial = 'conversation.item.input_audio_transcription.partial';
const completed = 'conversation.item.input_audio_transcription.completed';

// VAD announces sentences in audio order. A partial replaces the previous
// hypothesis for that item. An item.done event is not a final transcript.
export class Transcript {
  private readonly items = new Map<string, Sentence>();
  private latest = '';
  durationMs?: number;
  accept(event: Dict) {
    const type = event.type;
    if (
      type !== partial &&
      type !== completed &&
      type !== 'input_audio_buffer.committed' &&
      type !== 'input_audio_buffer.speech_started'
    )
      return;
    const id = event.item_id;
    if (typeof id !== 'string' || !id || id.length > 256) throw new Fault('speech_provider');
    let item = this.items.get(id);
    if (!item) {
      if (this.items.size >= 1024) throw new Fault('speech_provider');
      item = { text: '', done: false };
      this.items.set(id, item);
    }
    if (item.done || (type !== partial && type !== completed)) return;
    const text = type === completed ? event.transcript : event.partial_transcript;
    if (typeof text !== 'string' || text.includes('\0') || text.length > 32768)
      throw new Fault('speech_provider');
    // The provider reports a cumulative duration, not a per-sentence delta.
    const usage = event.usage;
    if (record(usage) && usage.type === 'duration' && typeof usage.audio_duration_ms === 'number' &&
        Number.isSafeInteger(usage.audio_duration_ms) && usage.audio_duration_ms > 0 && usage.audio_duration_ms <= 300_000)
      this.durationMs = Math.max(this.durationMs ?? 0, usage.audio_duration_ms);
    item.text = text;
    item.done = type === completed;
    const next = [...this.items.values()].map((i) => i.text).join('');
    if (next.length > 32768) throw new Fault('speech_provider');
    if (next === this.latest) return;
    this.latest = next;
    return next;
  }
  final() {
    if ([...this.items.values()].some((item) => !item.done)) throw new Fault('speech_incomplete');
    if (!this.latest.trim()) throw new Fault('speech_no_text');
    return this.latest;
  }
}

// Authenticate and negotiate the actual realtime model. Never send audio or hotwords.
export function checkSpeech(
  connect: typeof openDoubao,
  apiKey: string,
  delay: SessionHints['delay'],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const ws = connect(apiKey);
  return new Promise<import('../monitors/accounts.ts').Health>((resolve) => {
    let done = false;
    const abort = () => finish('unknown');
    function finish(state: import('../monitors/accounts.ts').Health) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      resolve(state);
      ws.terminate();
    }
    ws.on('error', abort);
    ws.once('close', abort);
    ws.once('unexpected-response', (_, response) => {
      const code = response.statusCode;
      finish(
        code === 401
          ? 'auth'
          : code === 403
            ? 'denied'
            : code === 429
              ? 'limited'
              : code === 402
                ? 'quota'
                : 'upstream',
      );
      response.destroy();
    });
    ws.once('open', () => {
      if (!done) ws.send(createSession({ delay, keywords: [] }));
    });
    ws.once('message', (bytes, binary) => {
      try {
        if (binary) return finish('invalid');
        const evt: unknown = JSON.parse(bytes.toString());
        if (!record(evt)) return finish('invalid');
        if (evt.type === 'session.created') return finish('verified');
        const reason = providerError(evt.error);
        finish(
          reason === 'speech_auth'
            ? 'auth'
            : reason === 'speech_rate_limited'
              ? 'limited'
              : reason === 'speech_quota'
                ? 'quota'
                : 'upstream',
        );
      } catch {
        finish('invalid');
      }
    });
    signal.addEventListener('abort', abort, { once: true });
  });
}
