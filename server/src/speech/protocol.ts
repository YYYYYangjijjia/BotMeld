// Portable wire protocol for the Server relay and native client connections.
import { Fault, record, type Dict } from '../wire.ts';
import type { SessionHints } from './settings.ts';

export function frame(type: string, data: Dict = {}) {
  return JSON.stringify({ type, event_id: Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join(''), ...data });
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
      return 'speech_provider_limited';
    case 'server_overloaded':
      return 'speech_provider_busy';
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
