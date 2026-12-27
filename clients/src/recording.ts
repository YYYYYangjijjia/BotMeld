import { operationId, value, type Api } from './api.ts';
import { keywords, type VoiceInput } from './speech.ts';
import { code } from './errors.ts';

export type Phase = 'starting' | 'recording' | 'paused' | 'finishing';
type RecordingOptions = {
  provisional?: boolean;
  projectId?: string;
  names: string[];
  files: string[];
  change: (phase: Phase, peak: number, text: string) => void;
  done: (text: string, reason?: string) => void;
};

// One microphone at a time, even when the board and private chat are both visible.
let owner: string | undefined;
// Exercise the saved credential over the paired transport without opening
// a microphone, passing vocabulary, or writing into a conversation.
export async function checkDictation(api: Api) {
  if (owner || !api.platform.voice) throw Error('speech_busy');
  const id = operationId();
  owner = id;
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        off();
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(Error('speech_timeout')), 16000);
      const off = api.platform.subscribe((frame) => {
        if (frame.kind !== 'voice' || frame.event.id !== id) return;
        if (frame.event.kind === 'ready') finish();
        else if (frame.event.kind === 'error') finish(Error(frame.event.error));
      });
      void api.platform.voice!({ action: 'open', id, hotwords: [], projectHotwords: [], useHotwords: false })
        .then(value).catch(finish);
    });
  } finally {
    owner = undefined;
    await api.platform.voice({ action: 'cancel', id }).catch(() => {});
  }
}

export function recordVoice(api: Api, options: RecordingOptions) {
  if (owner || !api.platform.voice) throw Error('speech_busy');
  const id = operationId();
  owner = id;
  let phase: Phase = 'starting',
    transcript = '',
    peak = 0;
  let input: MediaStream | undefined, context: AudioContext | undefined, node: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const alive = () => owner === id;
  const mobile = api.platform.kind === 'android' || api.platform.kind === 'ios';
  // Only this press can confirm the recording. Hold PCM in memory until the
  // current project's settings and this gesture have both been confirmed.
  let confirm = () => {};
  const gesture = options.provisional ? new Promise<void>(resolve => { confirm = resolve; }) : undefined;
  let connected = false;
  const buffered: VoiceInput[] = [];
  const draw = () => options.change(phase, peak, transcript);
  const release = () => {
    if (node) {
      node.port.onmessage = null;
      node.disconnect();
      node = undefined;
    }
    if (input)
      for (const track of input.getTracks()) {
        track.onended = track.onmute = null;
        track.stop();
      }
    if (context) {
      context.onstatechange = null;
      void context.close().catch(() => {});
    }
    context = undefined;
    input = undefined;
  };
  const done = (reason?: string) => {
    if (!alive()) return;
    owner = undefined;
    clearTimeout(timer);
    off();
    confirm();
    buffered.length = 0;
    release();
    if (reason) void api.platform.voice!({ action: 'cancel', id }).catch(() => {});
    options.done(transcript, reason);
  };
  const send = async (frame: VoiceInput) => {
    if (!alive()) return;
    if (!connected && frame.action !== 'open') {
      // Match the mobile transport's upper bound. Never discard just the
      // beginning of an utterance or submit a truncated recording.
      if (buffered.length >= 120) return done('speech_timeout');
      buffered.push(frame);
      return;
    }
    try {
      value(await api.platform.voice!(frame));
    } catch (e) {
      done(code(e));
    }
  };
  const off = api.platform.subscribe((frame) => {
    if (!alive() || frame.kind !== 'voice' || frame.event.id !== id) return;
    const event = frame.event;
    if (event.kind === 'error') return done(event.error);
    if (event.kind === 'ready') return;
    if (event.kind === 'partial') {
      transcript = event.text;
      draw();
      return;
    }
    if (event.kind === 'final') {
      if (phase !== 'finishing') return done('speech_protocol');
      if (!event.text.trim()) return done('speech_no_text');
      transcript = event.text;
      done();
    }
  });
  const finish = () => {
    if (!alive() || phase === 'finishing') return;
    if (!node) return done('speech_no_audio');
    phase = 'finishing';
    peak = 0;
    draw();
    clearTimeout(timer);
    timer = setTimeout(() => done('speech_incomplete'), 32000);
    node.port.postMessage('finish');
    for (const track of input?.getTracks() ?? []) track.enabled = false;
  };
  const pause = () => {
    if (!alive() || !node || phase === 'finishing') return;
    const paused = phase !== 'paused';
    phase = paused ? 'paused' : 'recording';
    for (const track of input?.getTracks() ?? []) track.enabled = !paused;
    node.port.postMessage(paused ? 'pause' : 'resume');
    void send({ action: paused ? 'pause' : 'resume', id });
    peak = 0;
    draw();
  };
  async function connect() {
    const status = await api.call('speech', { kind: 'status', projectId: options.projectId });
    if (!alive()) return;
    if (!status.configured || !status.enabled)
      return done(status.configured ? 'speech_disabled' : 'speech_not_configured');
    if (gesture) await gesture;
    if (!alive()) return;
    const words = keywords([...options.names, ...(status.includeFilenames ? options.files : [])]);
    await send({
      action: 'open',
      id,
      hotwords: status.useHotwords ? words.slice(0, 32) : [],
      projectHotwords: status.useHotwords ? (status.projectWords ?? []) : [],
      useHotwords: status.useHotwords,
    });
    if (!alive()) return;
    // The bridge enqueues synchronously and drains in order after ready.
    connected = true;
    for (const frame of buffered) void send(frame);
    buffered.length = 0;
  }
  async function capture() {
    if (!alive()) return;
    if (!navigator.mediaDevices?.getUserMedia) throw Error('speech_microphone');
    try {
      const acquire = async () => {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          video: false,
        });
        if (!alive()) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        input = stream;
        const mic = stream.getAudioTracks()[0];
        mic.onended = () => done('speech_microphone');
        mic.onmute = () => done('speech_cancelled');
        return stream;
      };
      // Prepare the bundled worklet alongside the mobile microphone, without
      // opening or reserving audio hardware before the user's gesture.
      const init = async () => {
        const ctx = (context = new AudioContext({ sampleRate: 16000 }));
        await ctx.audioWorklet.addModule(new URL('./microphone.js', document.baseURI).href);
        return ctx;
      };
      const [stream, ctx] = mobile ? await Promise.all([acquire(), init()]) : [await acquire(), alive() ? await init() : undefined] as const;
      if (!stream || !ctx) return;
      if (!alive()) return;
      await ctx.resume();
      if (!alive()) return;
      if (ctx.sampleRate !== 16000) return done('speech_invalid_audio');
      const recorder = (node = new AudioWorkletNode(ctx, 'microphone', {
        channelCount: 1,
        channelCountMode: 'explicit',
      }));
      recorder.onprocessorerror = () => done('speech_invalid_audio');
      recorder.port.onmessage = (e) => {
        if (!alive()) return;
        if (e.data.done) {
          release();
          void send({ id, action: 'finish' });
          return;
        }
        void send({ id, action: 'audio', bytes: e.data.bytes });
        peak = e.data.peak;
        draw();
      };
      ctx.createMediaStreamSource(stream).connect(recorder);
      // The worklet only consumes frames, the output is silent.
      recorder.connect(ctx.destination);
      // WebKit can interrupt an AudioContext during a call without ending
      // the track. Never let an interrupted session submit on release.
      ctx.onstatechange = () => {
        if (context === ctx && ctx.state !== 'running') done('speech_cancelled');
      };
      phase = 'recording';
      draw();
      clearTimeout(timer);
      timer = setTimeout(finish, 295000);
    } catch {
      done('speech_microphone');
    }
  }
  timer = setTimeout(() => done('speech_timeout'), 20000);
  // Keep the existing desktop permission order. A mobile user may finish
  // speaking before the status request has even returned.
  const start = mobile ? Promise.all([capture(), connect()]) : connect().then(capture);
  void start.catch((e) => done(code(e)));
  return { confirm, finish, pause, abort: (reason: string) => done(reason) };
}
