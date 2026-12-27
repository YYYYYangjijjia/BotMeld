import { createSession, frame, providerError, Transcript } from '../../server/src/speech/protocol.ts';
import type { SessionHints } from '../../server/src/speech/settings.ts';
import { Fault, record } from '../../server/src/wire.ts';

// Transport-neutral. Only native code attaches credentials, to one fixed host.
export class DirectSpeech {
  private readonly transcript = new Transcript();
  private readonly hints: SessionHints;
  private ready = false;
  private finishing = false;
  constructor(hints: SessionHints) {
    if (!hints || !['medium', 'high'].includes(hints.delay) || !Array.isArray(hints.keywords) ||
        hints.keywords.length > 32 || hints.keywords.some(w => typeof w !== 'string' || [...w].length > 32))
      throw Error('speech_invalid_settings');
    this.hints = hints;
  }
  start() { return createSession(this.hints); }
  audio(base64: string) { return frame('input_audio_buffer.append', { audio: base64 }); }
  finish() {
    this.finishing = true;
    return frame('session.close');
  }
  receive(event: unknown): {kind:'ready'} | {kind:'partial'|'final';text:string} | {kind:'error';error:string} | undefined {
    const fail = (error: string) => ({ kind: 'error' as const, error });
    if (!record(event) || typeof event.type !== 'string') return fail('speech_provider');
    if (event.type === 'error' || event.type === 'session.failed') return fail(providerError(event.error));
    if (!this.ready) {
      if (event.type !== 'session.created') return fail('speech_provider');
      this.ready = true;
      return { kind: 'ready' };
    }
    try {
      if (event.type === 'session.closed')
        return this.finishing ? { kind: 'final', text: this.transcript.final() } : fail('speech_incomplete');
      const text = this.transcript.accept(event);
      if (text !== undefined) return { kind: 'partial', text };
    } catch (e) {
      return fail(e instanceof Fault ? e.code : 'speech_provider');
    }
  }
}
