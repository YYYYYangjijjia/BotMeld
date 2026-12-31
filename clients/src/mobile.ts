import { androidUpdates } from './androidUpdates.ts';
import { encode } from './files.ts';
import { registerPlugin } from '@capacitor/core';
import {
  parseInvite,
  reads,
  requestPath,
  type Frame,
  type Platform,
  type PreviewCommand,
  type PreviewDirectory,
  type Reply,
  type Params,
} from './platform.ts';
import { tr } from './locale.ts';
import { DirectSpeech } from './directSpeech.ts';
import type { VoiceInput } from './speech.ts';

type Event =
  | { kind:'petGravity'; x:number; y:number }
  | { kind: 'updateProgress'; percent:number }
  | { kind: 'back' }
  | Extract<Frame, { kind: 'lifecycle' | 'openInbox' | 'memoryWarning' }>
  | {
      kind: 'socket';
      name: 'speech' | 'events';
      key: string;
      state: 'ready' | 'closed' | 'data';
      text?: string;
      error?: string;
    };
export interface NativeBridge {
  invoke(args: Params): Promise<{ data: unknown }>;
  addListener(name: 'frame', fn: (event: Event) => void): Promise<unknown>;
}
export function httpsOrigin(address: string) {
  const url = new URL(address);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^[/a-zA-Z0-9._-]*$/.test(url.pathname) ||
    address.includes('\\')
  )
    throw Error('bad_address');
  return url.origin + url.pathname.replace(/\/+$/, '');
}
export function phoneInvitation(payload: string) {
  const { origin, invitation } = JSON.parse(payload);
  if (typeof origin !== 'string' || typeof invitation !== 'string') throw Error('bad_invitation');
  parseInvite(invitation);
  return { origin: httpsOrigin(origin), invitation };
}

type Speech = {
  id: string;
  start: string;
  direct?: DirectSpeech;
  ready: boolean;
  finishing: boolean;
  queue: {data: Params; duration: number}[];
  audioAt: number;
  sending: boolean;
  timer: ReturnType<typeof setTimeout>;
};

// One adapter per WebView. Only native code sees the device token. Frames from
// superseded streams are discarded even if an old socket closes during a switch.
export function mobilePlatform(native = registerPlugin<NativeBridge>('BotMeld'), kind: 'ios' | 'android' = 'ios'): Platform {
  let back: (() => boolean) | undefined;
  const subscribers = new Set<(f: Frame) => void>();
  let pending: (Event & { kind: 'openInbox' }) | undefined;
  const emit = (frame: Frame) => {
    if (!subscribers.size && frame.kind === 'openInbox') pending = frame;
    subscribers.forEach((fn) => fn(frame));
  };
  async function call<T>(action: string, params: Params = {}): Promise<Reply<T>> {
    try {
      return { ok: true, data: (await native.invoke({ ...params, action })).data as T };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error && /^[a-z_]+$/.test(e.message) ? e.message : 'connection_lost',
      };
    }
  }
  let speech: Speech | undefined;
  function stopVoice(error?: string) {
    const t = speech;
    if (!t) return;
    speech = undefined;
    clearTimeout(t.timer);
    void call('stop', { name: 'speech', key: t.id });
    if (error) emit({ kind: 'voice', event: { kind: 'error', id: t.id, error } });
  }
  async function drain(t: Speech) {
    if (t.sending || !t.ready) return;
    t.sending = true;
    while (speech === t && t.queue.length) {
      const {data,duration} = t.queue.shift()!;
      if (duration) {
        // The microphone can start before the transport is ready. A fast
        // drain after a slow open must not look like faster-than-live PCM.
        // Android may buffer while the speech socket opens. Leave at least
        // 500 ms of the Server's 1500 ms allowance for scheduling jitter.
        const wait = t.audioAt - performance.now() - (kind === 'android' ? 900 : 300);
        if (wait > 0) {
          await new Promise(resolve => setTimeout(resolve, wait));
          if (speech !== t) return;
        }
        t.audioAt = Math.max(t.audioAt,performance.now()) + duration;
      }
      const r = await call('audio', { key: t.id, ...data });
      if (!r.ok && speech === t) stopVoice(r.error);
    }
    t.sending = false;
  }
  async function voice(input: VoiceInput): Promise<Reply<null>> {
    const { id, action } = input;
    if (action === 'open') {
      if (speech) return { ok: false, error: 'speech_busy' };
      const { hotwords, projectHotwords, useHotwords } = input;
      const direct = input.route === 'synced' || input.route === 'local'
        ? new DirectSpeech(input.hints!) : undefined;
      speech = {
        direct,
        id,
        ready: false,
        finishing: false,
        sending: false,
        queue: [],
        audioAt: 0,
        start: direct?.start() ?? JSON.stringify({ kind: 'start', hotwords, projectHotwords, useHotwords }),
        timer: setTimeout(() => stopVoice('speech_timeout'), 14000),
      };
      const r = await call<null>('speech', { key: id, ...(direct && { route: input.route }) });
      if (!r.ok && speech?.id === id) stopVoice();
      return r;
    }
    if (action === 'cancel') {
      if (speech?.id === id) stopVoice();
    } else {
      const t = speech;
      if (!t || t.id !== id || t.finishing) return { ok: false, error: 'speech_cancelled' };
      if (t.queue.length >= 120 || (action === 'audio' && input.bytes.length > 3200)) {
        stopVoice('speech_timeout');
        return { ok: false, error: 'speech_timeout' };
      }
      if (t.direct && (action === 'pause' || action === 'resume')) return { ok: true, data: null };
      if (action === 'finish') {
        t.finishing = true;
        if (t.ready) {
          clearTimeout(t.timer);
          t.timer = setTimeout(() => stopVoice('speech_incomplete'), 18000);
        }
      }
      const audio = action === 'audio' ? btoa(String.fromCharCode(...input.bytes)) : '';
      t.queue.push(
        action === 'audio'
          ? { data: t.direct ? { line: t.direct.audio(audio) } : { bytes: audio }, duration: input.bytes.length / 32 }
          : { data: { line: t.direct?.finish() ?? JSON.stringify({ kind: action }) }, duration: 0 },
      );
      void drain(t);
    }
    return { ok: true, data: null };
  }
  function transcript(e: Event & { kind: 'socket' }) {
    const t = speech;
    if (!t || t.id !== e.key) return;
    const id = t.id;
    if (e.state === 'ready') {
      void call('audio', { key: id, line: t.start }).then((r) => {
        if (!r.ok && speech === t) stopVoice(r.error);
      });
      return;
    }
    if (e.state === 'closed')
      return stopVoice(e.error && /^speech_[a-z_]+$/.test(e.error) ? e.error : 'speech_open_failed');
    try {
      const event = JSON.parse(e.text!);
      const result = t.direct ? t.direct.receive(event) : event;
      if (t.direct && !result) return;
      const { kind, error, text } = result;
      if (kind === 'error') return stopVoice(/^speech_[a-z_]{1,60}$/.test(error) ? error : 'speech_provider');
      if (kind === 'ready' && !t.ready) {
        t.ready = true;
        clearTimeout(t.timer);
        t.timer = t.finishing ? setTimeout(() => stopVoice('speech_incomplete'), 18000) : setTimeout(() => stopVoice('speech_duration'), 310000);
        void drain(t);
        emit({ kind: 'voice', event: { id, kind } });
      } else if (
        t.ready &&
        (kind === 'partial' || (kind === 'final' && t.finishing)) &&
        typeof text === 'string' &&
        text.length <= 128000
      ) {
        if (kind === 'final') stopVoice();
        emit({ kind: 'voice', event: { id, kind, text } });
      } else stopVoice('speech_protocol');
    } catch {
      stopVoice('speech_protocol');
    }
  }
  let key = '',
    entries: unknown[] = [],
    timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (entries.length) emit({ kind: 'batch', key, entries: entries.splice(0) });
  }
  const updates = kind==='android' ? androidUpdates(call) : undefined;
  let gravity: ((x:number,y:number)=>void) | undefined;
  const listening = native.addListener('frame', (event) => {
    if (event.kind==='petGravity') return gravity?.(event.x,event.y);
    if (event.kind==='updateProgress') return updates?.progress(event.percent);
    if (event.kind==='lifecycle' && event.active) updates?.resume();
    if (event.kind === 'back') {
      const choice = kind === 'android' && typeof document !== 'undefined' && document.querySelector<HTMLDialogElement>('dialog.android-choice[open],dialog.coat-picker[open]');
      if (choice) return choice.close();
      if (kind === 'android' && !back?.()) void call('background');
      return;
    }
    if (event.kind !== 'socket') {
      if (event.kind === 'lifecycle' && !event.active) stopVoice('speech_cancelled');
      return emit(event);
    }
    if (event.name === 'speech') return transcript(event);
    if (!key || key !== event.key) return;
    if (event.state === 'ready') return emit({ kind: 'ready', key });
    if (event.state === 'data') {
      try {
        entries.push(JSON.parse(event.text!));
        if (entries.length >= 48) flush();
        else timer ??= setTimeout(flush, 16);
        return;
      } catch {
        /* invalidate malformed streams and resync from the server */
      }
    }
    flush();
    const reason = event.error;
    emit({ kind: 'closed', key: event.key, error: reason &&
      ['dns_failed','handshake_failed','certificate_invalid','timeout','gateway_busy'].includes(reason)
      ? reason : 'stream_lost' });
  });
  async function cache(action: string, command: PreviewCommand, scope: Params = {}) {
    const request = command.kind === 'write'
      ? { kind: 'write', key: command.key, content: encode(command.bytes) } : command;
    const reply = await call<PreviewDirectory | string | null>(action, { ...request, ...scope });
    if (!reply.ok) return reply;
    if (typeof reply.data !== 'string') return { ok: true as const, data: reply.data };
    const raw = atob(reply.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return { ok: true as const, data: bytes };
  }
  return {
    kind,
    voice,
    speechKey: command => call<boolean>('speechKey', { ...command }),
    savePhoto: (name, bytes) => call('savePhoto', { name, content: encode(bytes) }),
    shareImage: (name, bytes) => call('shareImage', { name, content: encode(bytes) }),
    previewCache: command => cache('previewCache', command),
    historyCache: (command, deviceId, instanceId) => cache('historyCache', command, { deviceId, instanceId }),
    saveFile: (name, bytes) => call('saveFile', { name, content: encode(bytes) }),
    ...(kind === 'ios' ? {
      petGravity(sample,unavailable) {
        gravity=sample;
        void listening.then(async()=>{
          if (gravity!==sample) return;
          const result=await call<boolean>('petGravity',{enabled:true});
          if (gravity===sample && (!result.ok || !result.data)) unavailable();
        });
        return ()=>{
          if (gravity!==sample) return;
          gravity=undefined;
          void call('petGravity',{enabled:false});
        };
      },
      iosCatalog: () => call<import('./iosUpdates.ts').IOSVersion>('iosCatalog') } : {
      ...updates!.bridge,
      onBack(handler: () => boolean) {
        back = handler;
        return () => { if (back === handler) back = undefined; };
      },
    }),
    setPageBackground: (color, appearance) => { void call('pageBackground', { color, appearance }); },
    haptic: () => { void call('haptic'); },
    restore: () => call('restore'),
    async pair(input) {
      if (!input.invitation || input.sshHost) return { ok: false, error: 'bad_invitation' };
      try {
        return call('pair', {
          ...parseInvite(input.invitation),
          name: input.name,
          origin: httpsOrigin(input.origin),
        });
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error && e.message === 'bad_invitation' ? 'bad_invitation' : 'bad_address',
        };
      }
    },
    forget: () => call('forget'),
    async call(route, params = {}) {
      try {
        return call('api', {
          path: requestPath(route, params),
          ...(reads.has(route) ? {} : { body: JSON.stringify(params) }),
        });
      } catch {
        return { ok: false, error: 'invalid_route' };
      }
    },
    replay: (key, after) => call('replay', { key, after: String(after) }),
    async watch(next, cursor, session) {
      key = next;
      entries = [];
      try {
        await listening;
      } catch {
        return { ok: false, error: 'unsupported_version' };
      }
      if (key !== next) return { ok: true, data: null };
      return call('watch', { key, after: String(cursor), session });
    },
    unwatch() {
      if (key) void call('stop', { name: 'events', key });
      key = '';
      entries = [];
      if (!speech?.direct) stopVoice('speech_cancelled');
    },
    subscribe(fn) {
      subscribers.add(fn);
      if (pending) {
        fn(pending);
        pending = undefined;
      }
      return () => subscribers.delete(fn);
    },
    readDrafts: () => call('drafts'),
    saveDrafts: (deviceId, contents) => call('drafts', { deviceId, contents }),
    copyText: (text) => call('copy', { text }),
    external: (url) => call('external', { url }),
    notificationPermission: () => call('permission'),
    dismiss: (item) => {
      void call('dismiss', { item });
    },
    testNotification: () => call('notify', { ask: true, item: '', body: tr('测试通知') }),
    async notify(item, _title, body) {
      const result = await call<boolean>('notify', { item, body });
      return result.ok && result.data;
    },
  };
}
