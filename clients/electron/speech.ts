import WebSocket from 'ws';
import type { VoiceInput, VoiceOutput } from '../src/speech.ts';

type Turn = {
  id: string;
  socket: WebSocket;
  pending: Buffer[];
  ready: boolean;
  paused?: boolean;
  finishing: boolean;
  timeout: NodeJS.Timeout;
};
// The only destination is the verified pairing origin. No device token, server key or socket
// handle is ever given to the renderer. Keep only a short pre-roll during the provider handshake.
export class SpeechStream {
  private turn?: Turn;
  private readonly emit: (event: VoiceOutput) => void;
  constructor(emit: (event: VoiceOutput) => void) {
    this.emit = emit;
  }
  get active() {
    return this.turn !== undefined;
  }
  stop(error?: string) {
    const t = this.turn;
    if (!t) return;
    this.turn = undefined;
    clearTimeout(t.timeout);
    t.pending.length = 0;
    if (t.socket.readyState === WebSocket.OPEN) {
      if (!t.finishing) t.socket.send(JSON.stringify({ kind: 'cancel' }));
      t.socket.close();
    } else t.socket.terminate();
    if (error) this.emit({ id: t.id, kind: 'error', error });
  }
  command(frame: VoiceInput, origin: string, token: string) {
    if (typeof frame?.id !== 'string' || !/^[-\w]{1,100}$/.test(frame.id)) throw Error('speech_protocol');
    const { id } = frame;
    if (frame.action === 'open') {
      if (this.turn) throw Error('speech_busy');
      const { hotwords, projectHotwords, useHotwords } = frame;
      for (const words of [hotwords, projectHotwords])
        if (
          !Array.isArray(words) ||
          words.length > 32 ||
          words.some((w) => typeof w !== 'string' || w.length > 64)
        )
          throw Error('speech_invalid_settings');
      const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/v1/speech', {
        headers: { authorization: 'Bearer ' + token },
        perMessageDeflate: false,
        followRedirects: false,
        handshakeTimeout: 10000,
        maxPayload: 512 * 1024,
      });
      const fail = (reason = 'connection_lost') => {
        if (this.turn === t) this.stop(reason);
      };
      const t: Turn = {
        id,
        socket,
        pending: [],
        ready: false,
        finishing: false,
        timeout: setTimeout(() => fail('speech_timeout'), 14000),
      };
      this.turn = t;
      socket.on('open', () => {
        if (this.turn === t)
          socket.send(
            JSON.stringify({ kind: 'start', hotwords, projectHotwords, useHotwords: useHotwords === true }),
          );
      });
      socket.on('message', (data, binary) => {
        if (this.turn !== t) return;
        if (binary) return fail('speech_protocol');
        try {
          const event = JSON.parse(data.toString());
          if (event.kind === 'error')
            return fail(/^speech_[a-z_]{1,60}$/.test(event.error) ? event.error : 'speech_provider');
          if (!t.ready && event.kind === 'ready') {
            t.ready = true;
            clearTimeout(t.timeout);
            t.timeout = setTimeout(() => fail('speech_duration'), 310000);
            for (const chunk of t.pending) socket.send(chunk);
            t.pending.length = 0;
            if (t.finishing) this.finish(t);
            else if (t.paused) socket.send(JSON.stringify({ kind: 'pause' }));
            this.emit({ id, kind: 'ready' });
          } else if (
            t.ready &&
            (event.kind === 'partial' || (event.kind === 'final' && t.finishing)) &&
            typeof event.text === 'string' &&
            event.text.length <= 128000
          ) {
            this.emit({ id, kind: event.kind, text: event.text });
            if (event.kind === 'final') this.stop();
          } else fail('speech_protocol');
        } catch {
          fail('speech_protocol');
        }
      });
      socket.on('error', () => fail());
      socket.on('close', () => fail());
      socket.on('unexpected-response', (_, res) => {
        res.destroy();
        fail(
          res.statusCode === 429 || res.statusCode === 409
            ? 'speech_busy'
            : res.statusCode === 404
              ? 'speech_not_configured'
              : 'speech_open_failed',
        );
      });
      return null;
    }
    const t = this.turn;
    if (frame.action === 'cancel') {
      if (t?.id === id) this.stop();
      return null;
    }
    if (!t || t.id !== id || t.finishing) throw Error('speech_cancelled');
    if (frame.action === 'pause' || frame.action === 'resume') {
      t.paused = frame.action === 'pause';
      if (t.ready) t.socket.send(JSON.stringify({ kind: frame.action }));
    } else if (frame.action === 'finish') {
      t.finishing = true;
      if (t.ready) this.finish(t);
    } else if (
      frame.action === 'audio' &&
      frame.bytes instanceof Uint8Array &&
      frame.bytes.length &&
      frame.bytes.length <= 3200 &&
      frame.bytes.length % 2 === 0
    ) {
      if (t.pending.length >= 120 || t.socket.bufferedAmount > 400000) {
        this.stop('speech_timeout');
        throw Error('speech_timeout');
      }
      if (!t.ready) t.pending.push(Buffer.from(frame.bytes));
      else if (t.socket.readyState === WebSocket.OPEN) t.socket.send(frame.bytes);
      else throw Error('connection_lost');
    } else throw Error('speech_protocol');
    return null;
  }
  private finish(t: Turn) {
    clearTimeout(t.timeout);
    t.timeout = setTimeout(() => {
      if (this.turn === t) this.stop('speech_incomplete');
    }, 18000);
    t.socket.send(JSON.stringify({ kind: 'finish' }));
  }
}
