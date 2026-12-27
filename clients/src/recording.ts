import { operationId, value, type Api } from './api.ts';
import { keywords, voiceRoute, type VoiceRoute, type VoiceInput, type SpeechStatus } from './speech.ts';
import { code } from './errors.ts';

export type Phase = 'starting' | 'recording' | 'paused' | 'finishing';
type Source = { deviceId: string; route?: VoiceRoute; projectId?: string };
type RecordingOptions = {
  deviceId?: string;
  route?: VoiceRoute;
  offline?: boolean;
  provisional?: boolean;
  projectId?: string;
  names: string[];
  files: string[];
  change: (phase: Phase, peak: number, text: string) => void;
  done: (text: string, reason?: string) => void;
};

// The last authorized direct route stays available in the open workspace
// through Server outages. Do not cache a secret or reuse another project's hints.
type Profile = { route: VoiceRoute; status: SpeechStatus };
type Warm = { key: string; ready: Promise<Profile>; profile?: Profile; at: number };
const warmed = new WeakMap<Api, Warm>();
const sourceKey = (s: Source) => JSON.stringify([s.deviceId, s.route, s.projectId]);
export function forgetSpeech(api: Api) {
  warmed.delete(api);
}
export function canDictateOffline(api: Api, source: Source) {
  if (!api.platform.speechKey || source.route === 'relay') return false;
  if (source.route === 'local') return true;
  const entry = warmed.get(api);
  return entry?.key === sourceKey(source) && entry.profile?.route === 'synced';
}
function prepare(api: Api, source: Source) {
  const { deviceId, projectId } = source;
  const key = sourceKey(source);
  const prior = warmed.get(api);
  const ready: Promise<Profile> = api.call('speech', { kind: 'status', projectId }).then(async status => {
    const route = voiceRoute(source.route, status, !!deviceId && !!api.platform.speechKey);
    if (warmed.get(api) !== entry) throw Error('speech_cancelled');
    if (route !== 'local' && (!status.configured || !status.enabled)) {
      entry.profile = undefined;
      throw Error(status.configured ? 'speech_disabled' : 'speech_not_configured');
    }
    if (entry.profile && (route !== entry.profile.route || entry.profile.status.revision !== status.revision))
      entry.profile = undefined;
    if (route === 'synced') value(await api.platform.speechKey!({ op: 'sync', deviceId, revision: status.revision }));
    entry.profile = { route, status };
    return entry.profile;
  });
  const entry: Warm = { key, ready, at: Date.now(), profile: prior?.key === key ? prior.profile : undefined };
  warmed.set(api, entry);
  void ready.catch(() => {
    if (warmed.get(api) !== entry) return;
    if (!entry.profile) warmed.delete(api);
    else entry.at = 0;
  });
  return entry;
}
export function warmSpeech(api: Api, source: Source) {
  if (source.route === 'relay') return;
  const last = warmed.get(api);
  if (last?.key !== sourceKey(source) || Date.now() - last.at > 1000) prepare(api, source);
}
export async function recordingProfile(api: Api, source: Source, offline = false) {
  const warm = warmed.get(api);
  const prior = warm?.key === sourceKey(source) ? warm : undefined;
  if (prior?.profile && prior.profile.route !== 'relay') {
    if (!offline && Date.now() - prior.at > 30_000) prepare(api,source);
    return prior.profile;
  }
  if (source.route === 'local' && api.platform.speechKey) {
    // Local credentials are independent of the Server, even on the first press.
    return { route:'local' as const, status: { delay:'medium' as const, useHotwords:false,
      hotwords:[], projectWords:[], includeFilenames:false } };
  }
  if (offline) throw Error('connection_lost');
  if (prior && !prior.profile && Date.now() - prior.at < 30_000) return prior.ready;
  return prepare(api,source).ready;
}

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
    const source = { deviceId: options.deviceId ?? '', route: options.route, projectId: options.projectId };
    const { status, route } = await recordingProfile(api,source,options.offline);
    if (!alive()) return;
    if (gesture) await gesture;
    if (!alive()) return;
    const words = keywords([...options.names, ...(status.includeFilenames ? options.files : [])]);
    await send({
      action: 'open',
      id,
      route,
      ...(route !== 'relay' && { hints: {
        delay: status.delay,
        keywords: status.useHotwords
          ? keywords([...(status.projectWords ?? []), ...status.hotwords, ...words]).slice(0, 32) : [],
      } }),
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
