// Shared by the file viewer and the isolated report. The only input is a
// reader for one version of one file. No account or network access here.
import { createFile, MP4BoxBuffer } from 'mp4box';

export type RangeReader = { size: number; read: (offset: number) => Promise<ArrayBuffer> };
const Source =
  (globalThis as typeof globalThis & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ??
  globalThis.MediaSource;

export function attach(player: HTMLMediaElement, input: RangeReader, failed: (reason: Error) => void) {
  const media = new Source();
  const url = URL.createObjectURL(media);
  const events = new AbortController();
  const { signal } = events;
  let offset = 0,
    target: number | undefined,
    done = false,
    busy = false;
  let buffer: SourceBuffer | undefined;
  let segments: ArrayBuffer[] = [];
  const file = createFile();
  let managed = !('streaming' in media);

  function close() {
    if (signal.aborted) return;
    events.abort();
    file.stop();
    segments = [];
    URL.revokeObjectURL(url);
    if (player.getAttribute('src') === url) {
      player.removeAttribute('src');
      player.load();
    }
  }
  function error(reason: unknown) {
    if (signal.aborted) return;
    close();
    failed(reason instanceof Error ? reason : Error('media_unsupported'));
  }
  function ahead() {
    const ranges = player.buffered;
    for (let i = 0; i < ranges.length; i++)
      if (ranges.start(i) <= player.currentTime + 0.05 && ranges.end(i) > player.currentTime)
        return ranges.end(i) - player.currentTime;
    return 0;
  }
  file.onError = () => {
    throw Error('media_unsupported');
  };
  file.onSegment = (id, _user, chunk, next) => {
    segments.push(chunk);
    file.releaseUsedSamples(id, next);
  };
  file.onReady = (info) => {
    const tracks = [info.videoTracks[0], info.audioTracks[0]].filter(Boolean);
    const type =
      (info.videoTracks.length ? 'video' : 'audio') +
      '/mp4; codecs="' +
      tracks.map((t) => t.codec).join(',') +
      '"';
    if (!tracks.length || !Source.isTypeSupported(type)) throw Error('media_unsupported');
    buffer = media.addSourceBuffer(type);
    buffer.addEventListener('updateend', pump, { signal });
    buffer.addEventListener('error', error, { signal });
    if (info.duration > 0) media.duration = info.duration / info.timescale;
    for (const track of tracks)
      file.setSegmentOptions(track.id, null, { nbSamples: 24, rapAlignement: false });
    segments.push(file.initializeSegmentation().buffer);
    file.start();
  };
  // Read only after the previous append is accepted. Seeking while a read
  // is pending discards that result and jumps directly to a sync sample.
  async function step() {
    if (media.readyState !== 'open' || buffer?.updating || signal.aborted) return;
    if (target !== undefined && buffer) {
      offset = file.seek(target, true).offset;
      target = undefined;
      done = false;
      segments = [];
      buffer.abort();
    }
    if (buffer && segments.length) {
      if (buffer.buffered.length && buffer.buffered.start(0) < player.currentTime - 30) {
        buffer.remove(0, player.currentTime - 15);
        return;
      }
      buffer.appendBuffer(segments.shift()!);
      return;
    }
    if (done) {
      if (!buffer) throw Error('media_unsupported');
      media.endOfStream();
      return;
    }
    if (!managed || ahead() >= (player.paused ? 4 : 18)) return;
    const bytes = await input.read(offset);
    if (signal.aborted || target !== undefined || media.readyState !== 'open') return;
    if (!bytes.byteLength) throw Error('media_unsupported');
    const next = file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes, offset));
    if (!Number.isSafeInteger(next) || next === offset) throw Error('media_unsupported');
    offset = next;
    if (offset >= input.size) {
      file.flush();
      done = true;
    }
  }
  function pump() {
    if (signal.aborted || busy || media.readyState !== 'open' || buffer?.updating) return;
    busy = true;
    void step().then(() => {
      busy = false;
      if (target !== undefined || segments.length || done || (managed && ahead() < (player.paused ? 4 : 18)))
        pump();
    }, error);
  }
  media.addEventListener('sourceopen', pump, { signal });
  media.addEventListener(
    'startstreaming',
    () => {
      managed = true;
      pump();
    },
    { signal },
  );
  media.addEventListener(
    'endstreaming',
    () => {
      managed = false;
    },
    { signal },
  );
  media.addEventListener('sourceclose', close, { signal });
  player.addEventListener('error', error, { signal });
  player.addEventListener(
    'seeking',
    () => {
      if (!buffer) return;
      if (ahead() > 0.1) {
        target = undefined;
        return;
      }
      target = player.currentTime;
      if (media.readyState === 'ended') buffer.remove(player.currentTime, Infinity);
      pump();
    },
    { signal },
  );
  for (const event of ['play', 'waiting', 'timeupdate']) player.addEventListener(event, pump, { signal });
  player.disableRemotePlayback = true;
  player.src = url;
  return close;
}
