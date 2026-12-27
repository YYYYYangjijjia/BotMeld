import { createSession, providerError } from './protocol.ts';
export { createSession, providerError, frame, speechModel, Transcript } from './protocol.ts';
import { WebSocket } from 'ws';
import { record } from '../common.ts';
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
            : reason === 'speech_provider_limited' || reason === 'speech_provider_busy'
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
