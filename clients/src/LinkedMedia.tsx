import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { ChevronLeft, ChevronRight, Download, FileText, ImageOff, LoaderCircle, RefreshCw } from 'lucide-react';
import type { Api, Member, Results } from './api.ts';
import { useUI } from './context.ts';
import { mime } from './file-types.ts';
import type { GalleryRatio, LinkTarget } from './file-links.ts';
import { checkRaster, encode, readFile, readProjectFile, shrinkPicture, sizeLabel, type Part, type PendingPicture } from './files.ts';
import { cachedPreview, localPicture, MiB, pictureIdentity, previewOrigin } from './preview-cache.ts';
import { code, explain } from './errors.ts';
import { tr } from './locale.ts';
import { stripGlide } from './photoMotion.ts';
import { hold, Photo, previewFormat, SaveMenu, Viewer, type ImageFile, type SmallImage } from './PhotoViewer.tsx';
import './linked-media.css';

export const ReportSpeaker = createContext<Member | undefined>(undefined);
type SentImage = { file: Part; messageId: string; label: string; caption: (open?: () => void) => ReactNode };
type ImageTarget = LinkTarget | SentImage;
const imageKey = (target: ImageTarget) => 'file' in target ? target.file.id : target.path;
const nameOf = (target: LinkTarget) => target.path.split('/').at(-1)!;

// Batch observer notifications so older rows mounted first don't take both
// download slots. Recheck distance when a slot frees up after a fast scroll.
let active = 0;
let scheduled = false;
const queue = new Map<HTMLElement, () => Promise<void>>();
function schedulePictures() {
  if (scheduled || active >= 2 || !queue.size) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const pending = Array.from(queue, ([tile, job]) => {
      const box = tile.getBoundingClientRect();
      const log = tile.closest('.bubbles')?.getBoundingClientRect();
      const distance = Math.max(0, (log?.top ?? 0) - box.bottom, box.top - (log?.bottom ?? innerHeight),
        (log?.left ?? 0) - box.right, box.left - (log?.right ?? innerWidth));
      return { tile, job, distance };
    });
    for (const { tile, job } of pending.sort((a, b) => a.distance - b.distance)) {
      if (active >= 2) break;
      queue.delete(tile);
      active++;
      void job().finally(() => {
        active--;
        schedulePictures();
      });
    }
  });
}
function enqueue(tile: HTMLElement, job: () => Promise<void>) {
  queue.set(tile, job);
  schedulePictures();
  return () => {
    queue.delete(tile);
  };
}

async function submittedImage(api: Api, speaker: Member, target: SentImage) {
  const { items } = await api.call('attachments', { id: target.file.id });
  const item = items[0];
  if (!item?.ready || item.id !== target.file.id || item.sessionId !== speaker.sessionId ||
      item.messageId !== target.messageId || item.bytes !== target.file.bytes || item.name !== target.file.name)
    throw Error('attachment_changed');
  return item;
}

function previewSource(bytes: Uint8Array) {
  return 'data:image/' + previewFormat(bytes) + ';base64,' + encode(bytes);
}

async function localThumbnail(api: Api, speaker: Member, target: SentImage, valid: () => boolean) {
  const small = await localPicture(api, speaker.sessionId, target.messageId, target.file, 'thumbnail', valid);
  if (small) return previewSource(small);
  // The two entries can be cleared or evicted independently.
  const full = await localPicture(api, speaker.sessionId, target.messageId, target.file, 'original', valid);
  if (full) return previewSource(await shrinkPicture(new Blob([full], { type: mime(target.file.name) })));
}

async function sentThumbnail(
  api: Api, speaker: Member, target: SentImage, valid: () => boolean,
  local: PendingPicture | undefined, remotePreview: boolean, requested: boolean,
) {
  const item = await submittedImage(api, speaker, target);
  const bytes = await cachedPreview(
    api, pictureIdentity(speaker.sessionId, target.messageId, item),
    item.name + ' · ' + tr('缩略图'), 'thumbnail', valid,
    async () => { /* submittedImage checked this binding immediately before lookup. */ },
    async () => {
      if (local) {
        const small = await local;
        if (small) return small;
      }
      if (!valid()) throw Error('connection_lost');
      const defer = !requested && item.bytes > MiB;
      if (remotePreview) {
        const result = await api.call('upload', {
          kind: 'thumbnail', sessionId: item.sessionId, messageId: item.messageId, id: item.id,
        });
        if (result.id !== item.id) throw Error('attachment_changed');
        if ('thumbnail' in result && result.thumbnail)
          return Uint8Array.from(atob(result.thumbnail), c => c.charCodeAt(0));
      }
      // Older messages may have no derivative. A large already-cached
      // original can still supply a preview without a network transfer.
      const full = await readFile(api, item, valid, () => {}, speaker, defer);
      return shrinkPicture(new Blob([full], { type: mime(item.name) }));
    },
    { origin: previewOrigin(speaker), sourceHash: item.hash },
  );
  return previewSource(bytes);
}

type BotLink = Omit<Results['fileLink'], 'thumbnail'>;
type GalleryStart = { index: number; menu: boolean; tiles: HTMLButtonElement[]; files: ImageTarget[] };
function makeAlbum() {
  return {
    tiles: new Map<HTMLButtonElement, ImageTarget>(),
    previews: new Map<string, string>(),
    links: new Map<string, BotLink>(),
    pending: new Map<string, Promise<Uint8Array<ArrayBuffer>>>(),
  };
}
type Album = ReturnType<typeof makeAlbum>;
const ReplyAlbum = createContext<Album | null>(null);

// Markdown may place several groups of images between paragraphs. Keep the
// layout intact and collect only the pictures rendered by this one reply.
export function ReplyPictures({ children }: { children: ReactNode }) {
  const [album] = useState(makeAlbum);
  return <ReplyAlbum value={album}>{children}</ReplyAlbum>;
}

function botPicture(api: Api, speaker: Member, target: LinkTarget, link: BotLink,
  valid: () => boolean, progress: (n: number) => void, cachedOnly = false) {
  const { item, path, folder } = link;
  const location = speaker.scope.kind === 'project' && !target.generated
    ? { projectId: speaker.scope.id, folder }
    : { memberId: speaker.id, generated: target.generated };
  return readProjectFile(api, location, path, item, valid, progress, {
    resolvedLink: true, source: speaker, cachedOnly,
  });
}

// Use the existing versioned file cache for the original. CSS scales the
// same bytes for the strip, without server transcoding or a second disk entry.
async function botTile(api: Api, speaker: Member, target: LinkTarget, album: Album,
  valid: () => boolean, online: boolean) {
  const { links, pending } = album;
  const link = online ? await api.call('fileLink', {
    memberId: speaker.id, path: target.path, generated: target.generated, preview: false,
  }) : links.get(target.path);
  if (!link || !valid()) throw Error('preview_not_cached');
  links.set(target.path, link);
  let read = pending.get(target.path);
  if (!read) {
    read = botPicture(api, speaker, target, link, valid, () => {}, !online)
      .finally(() => pending.delete(target.path));
    pending.set(target.path, read);
  }
  const blob = new Blob([await read], { type: mime(link.item.name) });
  await checkRaster(blob);
  if (valid()) return URL.createObjectURL(blob);
}

// Keep the error code until render so a language switch updates visible tiles.
// An unavailable path may also be hidden by the workspace policy.
function pictureFailure(reason: string) {
  switch (reason) {
    case 'project_link_ambiguous': return tr('路径不明确');
    case 'invalid_project_path': return tr('路径无效');
    case 'project_file_unavailable':
    case 'file_unavailable':
    case 'project_not_found':
    case 'attachment_not_found': return tr('文件不可用');
    case 'project_file_changed':
    case 'attachment_changed':
    case 'repository_changed': return tr('文件已变更');
    case 'project_file_too_large': return tr('文件过大');
    case 'permission_denied':
    case 'directory_denied':
    case 'repository_directory_denied':
    case 'forbidden':
    case 'device_revoked': return tr('权限受限');
    case 'timeout': return tr('连接超时');
    case 'gateway_busy':
    case 'server_busy': return tr('服务繁忙');
    case 'connection_lost':
    case 'stream_lost':
    case 'dns_failed':
    case 'handshake_failed': return tr('网络异常');
    default: return tr('预览失败');
  }
}

function Thumb({ speaker, target, show, album }: {
  speaker: Member; target: ImageTarget; album: Album;
  show: (menu: boolean, tile: HTMLButtonElement) => void;
}) {
  const { api, online, client, home, data, say, onHome } = useUI();
  const { previews, links } = album;
  const reply = useContext(ReplyAlbum);
  const auto = 'path' in target && !!(reply || target.generated);
  const el = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const tile = el.current!;
    album.tiles.set(tile, target);
    return () => { album.tiles.delete(tile); };
  }, [album, target]);
  const [preview, set] = useState<string>();
  // A single photo adopts its natural aspect ratio. Keep the text below it
  // stationary if a placeholder above the reader grows or shrinks. WebKit
  // may apply the intrinsic size on load, after React's layout pass.
  const anchor = useRef<{ log: Element; height: number } | undefined>(undefined);
  function alignPreview() {
    const before = anchor.current;
    const tile = el.current;
    if (!before || !tile) return;
    const height = tile.offsetHeight;
    if (height !== before.height && before.log.scrollTop > 0 &&
        tile.getBoundingClientRect().top + before.height <= before.log.getBoundingClientRect().top) {
      before.log.scrollTop += height - before.height;
      // The list's resize observation must not compensate a second time.
      before.log.dispatchEvent(new Event('preview-aligned'));
    }
    before.height = height;
    if (tile.querySelector('img')?.complete) anchor.current = undefined;
  }
  useLayoutEffect(alignPreview, [preview]);
  const [failed, fail] = useState('');
  const [waiting, wait] = useState(false);
  const [requested, request] = useState(false);
  const [attempt, retry] = useState(0);
  const latest = useRef(show);
  latest.current = show;
  const press = useRef(hold(() => latest.current(true, el.current!))).current;
  const previewImage = () => show(false, el.current!);
  useEffect(() => () => press.cancel(), [press]);
  // A loaded tile owns its URL until it leaves the transcript. Scrolling
  // away must not collapse the image or make a second trip to the cache.
  useEffect(() => {
    if (!preview?.startsWith('blob:')) return;
    return () => {
      if (previews.get(imageKey(target)) === preview) previews.delete(imageKey(target));
      URL.revokeObjectURL(preview);
    };
  }, [preview, previews, imageKey(target)]);
  useEffect(() => {
    if (preview || (!online && !('file' in target) && !auto)) return;
    fail('');
    wait(false);
    let active = true,
      cancel: (() => void) | undefined;
    const valid = () => active && client.snapshot().scopeVersion === data.scopeVersion &&
      ('file' in target || client.snapshot().directoryRevision === data.directoryRevision) &&
      client.snapshot().account === data.account;
    const local = 'file' in target ? client.sentPicture(target.file.id) : undefined;
    const tile = el.current!;
    const log = tile.closest('.bubbles');
    // The cached phone transcript has no visible viewport until restored.
    if (onHome && log) return;
    const eager = local || requested || tile.closest('[data-preload-images]');
    // The transcript clips the page viewport. Expand the actual scroll root
    // even on WebKit versions without nested scrollMargin support.
    const screen = Math.max(480, log?.clientHeight ?? 0);
    const margin = log
      ? { root: log, rootMargin: 2 * screen + 'px 0px ' + screen + 'px', scrollMargin: '0px 112px' }
      : { rootMargin: '160px', scrollMargin: '80px 112px' };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!eager && !entries[entries.length - 1].isIntersecting) {
          cancel?.();
          cancel = undefined;
          return;
        }
        if (cancel) return;
        cancel = enqueue(tile, async () => {
          observer.disconnect();
          try {
            let thumbnail: string | undefined;
            if ('file' in target) {
              thumbnail = await localThumbnail(api, speaker, target, valid);
              if (!thumbnail && online && valid())
                thumbnail = await sentThumbnail(api, speaker, target, valid, local, !!home.attachmentThumbnails, requested);
            } else if (auto) {
              thumbnail = await botTile(api, speaker, target, album, valid, online);
            } else {
              const { thumbnail: encoded, ...link } = await api.call('fileLink', {
                memberId: speaker.id,
                path: target.path,
                generated: target.generated,
                preview: true,
              });
              if (!valid()) return;
              links.set(target.path, link);
              if (encoded) thumbnail = 'data:image/webp;base64,' + encoded;
            }
            if (valid()) {
              if (thumbnail) previews.set(imageKey(target), thumbnail);
              if (thumbnail && log && tile.closest('.chat-images.solo'))
                anchor.current = { log, height: tile.offsetHeight };
              set(thumbnail);
              fail(thumbnail ? '' : 'preview_failed');
            }
          } catch (error) {
            if (!valid()) return;
            previews.delete(imageKey(target));
            set(undefined);
            if ('file' in target && error instanceof Error && error.message === 'preview_not_cached') wait(true);
            else fail(code(error) || 'preview_failed');
          } finally {
            if (online && local && 'file' in target && valid()) client.releaseSentPicture(target.file.id);
          }
        });
      },
      margin,
    );
    observer.observe(tile);
    return () => {
      active = false;
      cancel?.();
      observer.disconnect();
    };
  }, [online, api, speaker.id, imageKey(target), album, requested, data.account, data.scopeVersion, data.directoryRevision, attempt, onHome]);
  const upload = 'file' in target;
  const placeholder = (upload || auto) && (failed || !preview)
    ? !online ? 'offline' : failed ? 'retry' : waiting ? 'download' : 'loading'
    : undefined;
  const hint = placeholder === 'retry' ? pictureFailure(failed) : placeholder === 'offline' ? tr('等待连接') : '';
  const label = placeholder === 'retry' ? tr('重试') + ' · ' + hint : placeholder === 'offline' ? hint
    : placeholder === 'loading' ? tr('正在读取附件') : upload ? tr('预览附件') : tr('查看原图');
  const button = (
    <button
      type="button"
      className="chat-thumb"
      data-placeholder={placeholder}
      aria-busy={placeholder === 'loading' || undefined}
      ref={el}
      {...(placeholder ? {} : press.handlers)}
      aria-description={upload ? undefined : nameOf(target)}
      aria-label={label + ' · ' + target.label}
      onClick={e => {
        if (!placeholder && !press.allowClick(e)) return;
        if (placeholder === 'offline') return say(tr('本机没有缓存这张图片，联网后再试。'));
        if (placeholder === 'loading') return;
        if (placeholder === 'retry') {
          previews.delete(imageKey(target));
          set(undefined);
          fail('');
          retry(n => n + 1);
          return;
        }
        if (!waiting) return previewImage();
        wait(false);
        request(true);
      }}
    >
      <span className={waiting ? 'load-picture' : undefined}>
        {hint ? (
          <small className="picture-hint">
            <RefreshCw aria-hidden size={17} strokeWidth={1.55} />
            {hint}
          </small>
        ) : placeholder === 'loading' ? (
          <RefreshCw aria-hidden size={21} strokeWidth={1.55} className="spin" />
        ) : failed ? (
          <ImageOff aria-label={tr('缩略图不可用')} />
        ) : waiting && upload ? (
          <><Download size={18} />{sizeLabel(target.file.bytes)}</>
        ) : preview ? (
          <img src={preview} alt={target.label} draggable={false} decoding="async"
            onLoad={e => {
              alignPreview();
              if (auto && e.currentTarget.naturalWidth * e.currentTarget.naturalHeight > 40_000_000) fail('preview_failed');
            }}
            onError={() => fail('preview_failed')} />
        ) : (
          <LoaderCircle className="spin" />
        )}
      </span>
      {!upload && <span className="clip">{target.label}</span>}
    </button>
  );
  if (!upload) return button;
  return <span className="sent-image">
    {button}
    {target.caption(online ? undefined : previewImage)}
  </span>;
}

function Gallery({
  speaker,
  first,
  close,
  album,
}: {
  speaker: Member;
  first: GalleryStart;
  close: () => void;
  album: Album;
}) {
  const { api, client, data, home, online, phone } = useUI();
  const { files, tiles } = first;
  const { previews, links, pending } = album;
  const [index, go] = useState(first.index);
  const target = files[index];
  const [full, loadFull] = useState(first.menu && !(phone && 'file' in target));
  const [file, set] = useState<ImageFile | SmallImage>();
  const [error, fail] = useState('');
  const [progress, report] = useState(0);
  const [retry, again] = useState(0);
  const [saveOnly, menu] = useState(first.menu);
  const [notice, notify] = useState('');
  const interrupted = tr('下载中断，重试将重新下载。');
  const download = () => {
    notify('');
    fail('');
    report(0);
    loadFull(true);
  };
  const neighbor = (delta: number) => {
    const next = files[index + delta];
    return next && { src: previews.get(imageKey(next)) };
  };
  const move = (delta: number) => {
    // Boundary buttons stay focusable so arrow keys can reverse direction.
    if (!files[index + delta]) return;
    menu(false);
    loadFull(false);
    set(undefined);
    report(0);
    fail('');
    notify('');
    go(index + delta);
  };
  useEffect(() => {
    const sent = 'file' in target;
    if ((sent || !online) && file && 'bytes' in file) return;
    if (sent && !online && full) {
      loadFull(false);
      if (file) notify(interrupted);
      return;
    }
    let active = true;
    const valid = () =>
      active &&
      client.snapshot().scopeVersion === data.scopeVersion &&
      client.snapshot().directoryRevision === data.directoryRevision &&
      client.snapshot().account === data.account;
    void (async () => {
      if ('file' in target) {
        const { file: image, messageId } = target;
        const original = await localPicture(api, speaker.sessionId, messageId, image, 'original', valid);
        if (!valid()) return;
        if (original) {
          set({ name: image.name, bytes: original, underlay: previews.get(image.id) });
          return;
        }
        if (!full) {
          let preview = previews.get(image.id);
          if (!preview) {
            const small = await localPicture(api, speaker.sessionId, messageId, image, 'thumbnail', valid);
            if (small) preview = previewSource(small);
          }
          if (!valid()) return;
          if (!preview && online) preview = await sentThumbnail(
            api, speaker, target, valid, client.sentPicture(image.id), !!home.attachmentThumbnails, false);
          if (!valid()) return;
          if (!preview) throw Error('preview_not_cached');
          previews.set(image.id, preview);
          fail('');
          set({ name: image.name, preview, originalSize: image.bytes });
          return;
        }
        // No partial files: downloadAttachment checks every offset and the
        // final digest before the native store atomically replaces its entry.
        const item = await submittedImage(api, speaker, target);
        const current = () => valid() && client.snapshot().status === 'ready';
        const bytes = await readFile(api, item, current, n => {
          if (current()) report(n / item.bytes);
        }, speaker);
        if (current()) set({ name: item.name, bytes, underlay: previews.get(image.id) });
        return;
      }
      const prior = links.get(target.path);
      const link = online ? await api.call('fileLink', {
        memberId: speaker.id,
        path: target.path,
        generated: target.generated,
        preview: false,
      }) : prior;
      if (!valid()) return;
      if (!link) throw Error('preview_not_cached');
      if (prior && (prior.item.revision !== link.item.revision || prior.path !== link.path || prior.folder !== link.folder))
        throw Error('project_file_changed');
      links.set(target.path, link);
      const bytes = await (pending.get(target.path) ?? botPicture(api, speaker, target, link,
        valid, n => report(n / Math.max(1, link.item.bytes)), !online));
      if (valid()) {
        fail('');
        // Bot tiles already show the original. Only report thumbnails
        // need a separate layer when their higher resolution file arrives.
        const preview = previews.get(target.path);
        set({ name: link.item.name, bytes, ...(preview?.startsWith('blob:') ? { src: preview } : { underlay: preview }) });
      }
    })().catch((e) => {
      if (valid()) {
        if (sent && full && file && 'preview' in file) {
          notify(['connection_lost', 'stream_lost', 'timeout', 'dns_failed', 'gateway_busy'].includes(code(e))
            ? interrupted : explain(e));
          loadFull(false);
          return;
        }
        set(undefined);
        fail(code(e) === 'preview_not_cached'
          ? online ? tr('缩略图不可用') : tr('本机没有缓存这张图片，联网后再试。') : explain(e));
      }
    });
    return () => {
      active = false;
    };
  }, [
    index,
    online,
    'generated' in target ? target.generated : undefined,
    speaker.id,
    speaker.scope.id,
    speaker.scope.kind,
    client,
    api,
    data.scopeVersion,
    data.directoryRevision,
    data.account,
    retry,
    full,
  ]);
  if (saveOnly && file && api.platform.saveFile)
    return <SaveMenu file={file} close={close} original={online ? () => { menu(false); download(); } : undefined} />;
  return (
    <Viewer
      anchor={() => tiles[index]?.querySelector('img')}
      label={'file' in target ? tr('预览附件') : tr('查看原图')}
      title={<><strong className="clip">{target.label}</strong><span>{index + 1} / {files.length}</span></>}
      close={close}
      keypress={(key) => {
        if (key === 'ArrowLeft') move(-1);
        if (key === 'ArrowRight') move(1);
      }}
    >
      <Photo key={index} file={file} move={move} neighbor={neighbor}
        placeholder={!file && !error ? previews.get(imageKey(target)) : undefined}
        original={full ? undefined : download} progress={progress} retry={!!notice}>
        {error ? (
          <div className="photo-error">
            {error}
            {'file' in target && !full && online && (
              <button onClick={download}>
                {tr('查看原图')} · {sizeLabel(target.file.bytes)}
              </button>
            )}
            <button
              onClick={() => {
                fail('');
                if ('path' in target) {
                  links.delete(target.path);
                  previews.delete(target.path);
                }
                again((n) => n + 1);
              }}
            >
              {tr('刷新')}
            </button>
          </div>
        ) : (
          <progress aria-label={tr('正在读取文件')} value={progress} max={1} />
        )}
      </Photo>
      {notice && <span className="photo-notice" role="status">{notice}</span>}
      {!phone && files.length > 1 && (
          <>
            <button className="photo-prev" aria-label={tr('上一张图片')} aria-disabled={index === 0} onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <button className="photo-next" aria-label={tr('下一张图片')} aria-disabled={index === files.length - 1} onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </>
        )}
    </Viewer>
  );
}

export function LinkedMedia({ files }: { files: LinkTarget[] }) {
  const { home, current: chat, data, showFile } = useUI();
  const current = useContext(ReportSpeaker) ?? chat;
  const one = files[0];
  const name = nameOf(one);
  if (!current || !home.fileLinks) return <span>{files.map((f) => f.label).join(' · ')}</span>;
  if (!mime(name)?.startsWith('image/'))
    return (
      <button
        className="chat-file"
        type="button"
        aria-description={one.path}
        onClick={() => showFile(current, one.path)}
      >
        <FileText size={17} />
        <span>
          {one.label}
          {one.label !== name && <small>{name}</small>}
        </span>
      </button>
    );
  return (
    <ImageGroup
      key={JSON.stringify([current.id, data.scopeVersion, data.directoryRevision, one.generated ?? files])}
      files={files}
      current={current}
    />
  );
}

// Touch and trackpad already carry their own inertia. Only a mouse drag
// needs a velocity estimate, edge resistance and a glide to the nearest tile.
function useStripDrag(visiblePictures: number) {
  const drag = useRef<{ x: number; left: number; last: number; time: number; velocity: number } | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  function stop(el: HTMLElement) {
    cancelAnimationFrame(frame.current);
    drag.current = null;
    delete el.dataset.dragging;
    el.style.removeProperty('translate');
  }
  function release(e: PointerEvent<HTMLSpanElement>) {
    const el = e.currentTarget;
    const d = drag.current;
    if (!d || (e.target !== el && e.type === 'lostpointercapture')) return;
    drag.current = null;
    const limit = el.scrollWidth - el.clientWidth;
    if (!limit || !el.hasAttribute('data-dragging') || e.type !== 'pointerup' ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return stop(el);
    const from = el.scrollLeft;
    const { distance, duration } = stripGlide(from, limit, el.childElementCount - visiblePictures,
      el.style.translate ? 0 : d.velocity, e.timeStamp - d.time);
    if (Math.abs(distance) < 1) return stop(el);
    const start = performance.now();
    const glide = (time: number) => {
      const t = Math.max(0, Math.min(1, (time - start) / duration));
      el.scrollLeft = from + distance * (1 - (1 - t) ** 3);
      if (t < 1) frame.current = requestAnimationFrame(glide);
      else stop(el);
    };
    frame.current = requestAnimationFrame(glide);
  }
  return {
    onPointerDown(e: PointerEvent<HTMLSpanElement>) {
      const el = e.currentTarget;
      if (e.pointerType !== 'mouse' || e.button !== 0) return stop(el);
      cancelAnimationFrame(frame.current);
      drag.current = { x: e.clientX, left: el.scrollLeft, last: e.clientX, time: e.timeStamp, velocity: 0 };
      (e.target as Element).closest('button')?.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLSpanElement>) {
      const d = drag.current, el = e.currentTarget;
      if (!d || e.pointerType !== 'mouse') return;
      if (!(e.buttons & 1)) return stop(el);
      const dx = e.clientX - d.x;
      if (!el.hasPointerCapture(e.pointerId)) {
        if (Math.abs(dx) < 5) return;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = '';
      }
      const dt = Math.max(1, e.timeStamp - d.time);
      d.velocity += ((d.last - e.clientX) / dt - d.velocity) * (1 - Math.exp(-dt / 40));
      d.last = e.clientX;
      d.time = e.timeStamp;
      const next = d.left - dx;
      el.scrollLeft = next;
      const excess = el.scrollLeft - next;
      el.style.translate = Math.abs(excess) > 1 ? 26 * Math.tanh(excess / 76) + 'px' : '';
    },
    onPointerUp: release,
    onPointerCancel: release,
    onLostPointerCapture: release,
    onWheel(e: React.WheelEvent<HTMLSpanElement>) { stop(e.currentTarget); },
  };
}

function PictureStrip({ count, visible, ratio, children }: {
  count: number; visible: number; ratio?: GalleryRatio; children: ReactNode;
}) {
  const indicator = useRef<HTMLElement>(null);
  const handlers = useStripDrag(visible);
  const [start, setStart] = useState(0);
  const last = count - visible;
  return (
    <span className="sent-strip">
      <span className="strip-viewport">
      <span
        className="chat-images"
        data-ratio={ratio}
        data-visible={visible}
        {...handlers}
        onScroll={({ currentTarget: el }) => {
          const range = el.scrollWidth - el.clientWidth;
          if (!range) return;
          el.toggleAttribute('data-before', el.scrollLeft > 1);
          el.toggleAttribute('data-end', el.scrollLeft >= range - 1);
          const offset = Math.max(0, Math.min(last, el.scrollLeft / range * last));
          indicator.current!.style.transform = 'translateX(' + (offset / visible) * 100 + '%)';
          setStart(Math.round(offset));
        }}
      >
        {children}
      </span>
      <ChevronLeft className="strip-hint prev" aria-hidden strokeWidth={3.5} />
      <ChevronRight className="strip-hint next" aria-hidden strokeWidth={3.5} />
      </span>
      <span className="sent-position">
        <span aria-hidden="true"><i ref={indicator} style={{ width: (visible / count) * 100 + '%' }} /></span>
        <span>{start + 1}{visible > 1 && '–' + (start + visible)} / {count}</span>
      </span>
    </span>
  );
}

export function ImageGroup({ files, current }: { files: ImageTarget[]; current: Member }) {
  const [first, open] = useState<GalleryStart>();
  const [own] = useState(makeAlbum);
  const reply = useContext(ReplyAlbum);
  const album = reply ?? own;
  const botGroup = files.length > 1 && 'path' in files[0] && (reply || files[0].generated) ? files[0] : undefined;
  const ratio = botGroup ? botGroup.ratio ?? '4:3' : undefined;
  const visible = botGroup?.columns ?? (ratio === '16:9' ? 2 : 3);
  const show = (menu: boolean, tile: HTMLButtonElement) => {
    const tiles = [...album.tiles.keys()].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const index = tiles.indexOf(tile);
    if (index >= 0) open({ menu, index, tiles, files: tiles.map(t => album.tiles.get(t)!) });
  };
  const items = files.map((target, index) => (
    <Thumb
      key={imageKey(target) + ':' + index}
      speaker={current}
      target={target}
      album={album}
      show={show}
    />
  ));
  return (
    <>
      {files.length > visible && (ratio || 'file' in files[0]) ? (
        <PictureStrip count={files.length} visible={visible} ratio={ratio}>{items}</PictureStrip>
      ) : (
        <span data-ratio={ratio} data-inline={files.length === 1 && !!reply || undefined}
          className={'chat-images' + (files.length === 1 ? ' solo' : files.length === 2 ? ' pair' : '')}>
          {items}
        </span>
      )}
      {first && <Gallery speaker={current} first={first} album={album} close={() => open(undefined)} />}
    </>
  );
}
