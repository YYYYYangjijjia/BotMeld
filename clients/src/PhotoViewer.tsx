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
import { createPortal } from 'react-dom';
import { Download, LoaderCircle, Minus, Plus, X } from 'lucide-react';
import { value } from './api.ts';
import { useUI } from './context.ts';
import { backdrop, closeSheet, showSheet } from './sheet.ts';
import { mime } from './file-types.ts';
import { sizeLabel } from './files.ts';
import { explain } from './errors.ts';
import { tr } from './locale.ts';
import { PhotoWindow } from './PhotoWindow.tsx';
import {
  dismissPhoto, distance, doubleTapDelay, maxPhoneZoom, pinchScale,
  tapDuration, tapSlop, zoomAt, type Point,
} from './photoMotion.ts';
import './linked-media.css';

export type ImageFile = { name: string; bytes: Uint8Array<ArrayBuffer>; underlay?: string; src?: string };
export type SmallImage = { name: string; preview: string; originalSize: number };
export function hold(action: () => void) {
  let press: undefined | (Point & { at: number; timer: number });
  let skipClick = false;
  function cancel() {
    if (press) clearTimeout(press.timer);
    press = undefined;
  }
  return {
    cancel,
    allowClick: (e: React.MouseEvent) => !skipClick || e.detail === 0,
    handlers: {
      onContextMenu(e: React.MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        // Touch holds have their own timer. Ignore delayed OS context menus.
        if (skipClick || (e.nativeEvent as globalThis.PointerEvent).pointerType === 'touch') return;
        cancel();
        action();
      },
      onPointerDown(e: PointerEvent) {
        cancel();
        skipClick = e.pointerType !== 'mouse';
        if (!skipClick || !e.isPrimary) return;
        press = { x: e.clientX, y: e.clientY, at: e.timeStamp, timer: window.setTimeout(() => {
          cancel();
          action();
        }, 500) };
      },
      onPointerMove(e: PointerEvent) {
        if (press && Math.hypot(press.x - e.clientX, press.y - e.clientY) >= tapSlop) cancel();
      },
      onPointerUp(e: PointerEvent) {
        if (press && e.timeStamp - press.at <= tapDuration &&
            Math.hypot(press.x - e.clientX, press.y - e.clientY) < tapSlop) skipClick = false;
        cancel();
      },
      onPointerLeave: cancel,
      onPointerCancel: cancel,
    },
  };
}

function Modal({
  label,
  close,
  children,
  keypress,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
  keypress?: (key: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    showSheet(el);
    return () => closeSheet(el);
  }, []);
  return createPortal(
    <dialog
      className="media-modal"
      ref={ref}
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        keypress?.(e.key);
      }}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (backdrop(e)) close();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

const DismissPhoto = createContext<(() => void) | undefined>(undefined);
export function Viewer(props: Parameters<typeof PhotoWindow>[0] & { anchor: () => HTMLImageElement | null | undefined }) {
  const { phone } = useUI();
  const surface = useRef<HTMLElement>(null);
  if (!phone) return <PhotoWindow {...props} />;
  const { title, label, close, keypress, children } = props;
  const dismiss = () => { if (surface.current) dismissPhoto(surface.current, props.anchor(), close); };
  return (
    <Modal label={label} close={dismiss} keypress={keypress}>
      <section ref={surface} className="photo-view">
        <header>
          {title}
          <button aria-label={tr('关闭图片')} onClick={dismiss}><X /></button>
        </header>
        <DismissPhoto.Provider value={dismiss}>{children}</DismissPhoto.Provider>
      </section>
    </Modal>
  );
}

export function SaveMenu({ file, close, original }: {
  file: ImageFile | SmallImage; close: () => void; original?: () => void;
}) {
  const { api, say } = useUI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { saveFile, savePhoto, shareImage } = api.platform;
  const small = 'preview' in file;
  async function save(run: typeof saveFile) {
    if (!run || busy) return;
    setBusy(true);
    try {
      const bytes = small
        ? Uint8Array.from(atob(file.preview.slice(file.preview.indexOf(',') + 1)), c => c.charCodeAt(0))
        : file.bytes;
      const name = small ? 'BotMeld-preview.' + previewFormat(bytes) : file.name;
      if (value(await run(name, bytes)) && run !== shareImage)
        say(run === savePhoto ? tr('已保存到相册') : tr('已保存副本'));
      close();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }
  return (
    <Modal label={tr('保存副本')} close={close}>
      <div className="media-menu">
        <strong className="clip">{file.name}</strong>
        {small && original && (
          <button disabled={busy} onClick={() => { close(); original(); }}>
            {tr('查看原图')} · {sizeLabel(file.originalSize)}
          </button>
        )}
        {savePhoto && (
          <button disabled={busy} onClick={() => void save(savePhoto)}>
            {small ? tr('保存预览图到相册') : tr('保存到相册')}
          </button>
        )}
        {shareImage && (
          <button disabled={busy} onClick={() => void save(shareImage)}>
            {small ? tr('分享预览图') : tr('分享图片')}
          </button>
        )}
        {!small && saveFile && (
          <button disabled={busy} onClick={() => void save(saveFile)}>
            {savePhoto ? tr('存储到文件') : tr('另存为')}
          </button>
        )}
        {!!error && <small role="alert">{error}</small>}
        <button onClick={close}>{tr('取消')}</button>
      </div>
    </Modal>
  );
}

type PhotoDrag = Point & {
  view: Point & { z: number }; at: number; tap: 'first' | 'second' | 'extra'; axis?: 'x' | 'y';
  sample: Point; time: number; velocity: number;
};
export function Photo({ file, move, neighbor, original, progress = 0, retry = false, placeholder, children }: {
  file?: ImageFile | SmallImage; move: (delta: number) => void; original?: () => void; children?: ReactNode;
  // A neighbor without a source is loading. No neighbor means the album ends.
  neighbor?: (delta: number) => { src?: string } | undefined;
  progress?: number; retry?: boolean; placeholder?: string;
}) {
  const { api, online, phone } = useUI();
  const [source, setSource] = useState<string>();
  const [broken, fail] = useState(false);
  const [menu, setMenu] = useState(false);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  // Pointer events can share a render frame, notably the final move and up.
  const liveView = useRef(view);
  const [rebound, spring] = useState(false);
  const points = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; center: Point; view: typeof view } | undefined>(undefined);
  const start = useRef<PhotoDrag | undefined>(undefined);
  const touch = useRef(hold(() => { start.current = undefined; setMenu(true); })).current;
  const dismiss = useContext(DismissPhoto);
  const [pull, slide] = useState(0);
  const [switching, switchingTo] = useState(false);
  const canSave = !!file && ((phone && !!(api.platform.savePhoto || api.platform.shareImage)) ||
    (!!api.platform.saveFile && 'bytes' in file));
  const maxZoom = phone ? maxPhoneZoom : 6;
  const src = file && ('preview' in file ? file.preview : file.src ?? source);
  const underlay = file && 'bytes' in file ? file.underlay : undefined;
  const base = underlay ?? src ?? placeholder;
  const upgrade = underlay && src !== underlay ? src : undefined;
  const saveLabel = file && 'bytes' in file && (file.src || underlay);
  const loading = online && !original && file && 'preview' in file;
  const transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
  const area = useRef<HTMLDivElement>(null);
  // A timer means the first tap is waiting to dismiss. Once zoomed, keep
  // only the last tap's time and position until the burst goes quiet.
  const lastTap = useRef<(Point & { timer?: number; at: number }) | undefined>(undefined);
  const track = useRef<HTMLDivElement>(null);
  const cancelTap = () => {
    clearTimeout(lastTap.current?.timer);
    lastTap.current = undefined;
  };
  useEffect(() => cancelTap, []);
  useEffect(() => {
    if (!file || 'preview' in file || file.src) return () => touch.cancel();
    const url = URL.createObjectURL(new Blob([file.bytes], { type: mime(file.name) }));
    setSource(url);
    return () => {
      URL.revokeObjectURL(url);
      touch.cancel();
    };
  }, [file, touch]);
  function bounds(z: number) {
    const el = area.current, img = el?.querySelector('img');
    if (!el || !img?.naturalWidth || !img.naturalHeight) return { x: 0, y: 0 };
    // object-fit: contain leaves gutters. They are not part of the picture.
    const scale = Math.min(el.clientWidth / img.naturalWidth, el.clientHeight / img.naturalHeight) * z;
    return {
      x: Math.max(0, (img.naturalWidth * scale - el.clientWidth) / 2),
      y: Math.max(0, (img.naturalHeight * scale - el.clientHeight) / 2),
    };
  }
  function change(z: number, x = liveView.current.x, y = liveView.current.y) {
    const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));
    const limit = bounds(z);
    const next = { z, x: clamp(x, limit.x), y: clamp(y, limit.y) };
    const prev = liveView.current;
    if (next.x !== prev.x || next.y !== prev.y || next.z !== prev.z) {
      liveView.current = next;
      setView(next);
    }
    return { x: x - next.x, y: y - next.y };
  }
  function resize(z: number) {
    change(Math.max(1, Math.min(maxZoom, z)));
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => change(liveView.current.z));
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);
  function center(a: Point, b: Point) {
    const rect = area.current!.getBoundingClientRect();
    return { x: (a.x + b.x - rect.left - rect.right) / 2, y: (a.y + b.y - rect.top - rect.bottom) / 2 };
  }
  function toggleZoom(p: Point) {
    spring(true);
    if (liveView.current.z > 1) return change(1);
    const anchor = center(p, p);
    change(2.5, -1.5 * anchor.x, -1.5 * anchor.y);
  }
  function release(id: number) {
    if (!points.current.has(id)) return;
    touch.cancel();
    if (pinch.current) {
      const v = liveView.current;
      if (v.z < 1 || v.z > maxZoom) {
        const [a, b] = points.current.values();
        const next = zoomAt(v, v.z < 1 ? 1 : maxZoom, center(a, b));
        spring(true);
        change(next.z, next.x, next.y);
      }
      pinch.current = undefined;
    }
    points.current.delete(id);
  }
  function pan(a: PhotoDrag, p: Point, time: number) {
    const dx = p.x - a.x, dy = p.y - a.y;
    // Lock the gesture once it leaves the tap radius, even if it returns.
    if (!a.axis) {
      if (distance(a, p) < tapSlop) return 0;
      spring(false);
      a.axis = Math.abs(dy) > 1.12 * Math.abs(dx) ? 'y' : 'x';
    }
    const excess = change(a.view.z, a.view.x + dx, a.view.y + dy);
    const dt = time - a.time;
    if (dt >= 8 && (a.sample[a.axis] !== p[a.axis] || dt > 85)) {
      a.velocity = (p[a.axis] - a.sample[a.axis]) / dt;
      a.sample = p;
      a.time = time;
    }
    // Consume travel inside the image first, then pass only the remainder
    // to the gallery. A pinch never hands off to either one-finger action.
    const offset = excess[a.axis];
    if (offset * (a.axis === 'x' ? dx : dy) <= 0) return 0;
    return Math.sign(offset) * Math.max(0, Math.abs(offset) - (a.view.z > 1 ? 14 : 0));
  }
  function pullDown(y: number) {
    const viewer = area.current?.closest<HTMLElement>('.photo-view');
    if (!viewer) return;
    const ratio = Math.min(1, y / (viewer.clientHeight * .52));
    // Cancel an earlier snap-back in the same style update as the drag.
    viewer.toggleAttribute('data-snap-back', y === 0);
    viewer.style.setProperty('--photo-drag', y + 'px');
    viewer.style.setProperty('--photo-scale', String(1 - ratio * .26));
    // Fade the fixed backdrop faster than the photo shrinks. At the
    // dismissal threshold the chat should already be visible behind it.
    const shade = Math.max(0, 1 - y / Math.min(170, viewer.clientHeight * .21));
    viewer.style.setProperty('--photo-shade', String(shade * shade));
  }
  function resetPull() {
    spring(true);
    if (pull && matchMedia('(prefers-reduced-motion: reduce)').matches) slide(0);
    pullDown(0);
  }
  function cancelPointer(e: PointerEvent) {
    if (!points.current.has(e.pointerId)) return;
    release(e.pointerId);
    start.current = undefined;
    resetPull();
    cancelTap();
  }
  const adjacent = pull ? neighbor?.(pull < 0 ? 1 : -1) : undefined;
  return (
    <>
      <div
        className="photo-stage"
        data-rebound={rebound || undefined}
        ref={area}
        onWheel={(e) => {
          e.stopPropagation();
          spring(false);
          if (e.deltaY) resize(liveView.current.z * (e.deltaY > 0 ? 1 / 1.2 : 1.2));
        }}
        onContextMenu={canSave ? touch.handlers.onContextMenu : e => e.preventDefault()}
        onDoubleClick={phone ? undefined : e => {
          if (e.detail <= 2) toggleZoom({ x: e.clientX, y: e.clientY });
        }}
        onPointerDown={(e) => {
          if (switching || e.button !== 0 || points.current.size >= 2 || (e.target as Element).closest('button')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = { x: e.clientX, y: e.clientY };
          points.current.set(e.pointerId, p);
          const last = lastTap.current;
          const tap = last && e.timeStamp - last.at <= doubleTapDelay && distance(p, last) < 32
            ? last.timer === undefined ? 'extra' : 'second'
            : 'first';
          cancelTap();
          if (points.current.size === 1) {
            start.current = { ...p, view: liveView.current, at: e.timeStamp, tap, sample: p, time: e.timeStamp, velocity: 0 };
            if (canSave) touch.handlers.onPointerDown(e);
          } else {
            start.current = undefined;
            touch.cancel();
            spring(false);
            slide(0);
            pullDown(0);
            const [a, b] = points.current.values();
            pinch.current = { distance: Math.max(1, distance(a, b)), center: center(a, b), view: liveView.current };
          }
        }}
        onPointerMove={(e) => {
          touch.handlers.onPointerMove(e);
          if (!points.current.has(e.pointerId)) return;
          const p = { x: e.clientX, y: e.clientY };
          points.current.set(e.pointerId, p);
          const base = pinch.current;
          if (base) {
            const [a, b] = points.current.values();
            const raw = base.view.z * distance(a, b) / base.distance;
            const z = phone ? pinchScale(raw) : Math.max(1, Math.min(maxZoom, raw));
            const next = zoomAt(base.view, z, base.center, center(a, b));
            change(z, next.x, next.y);
          } else if (start.current) {
            const a = start.current, extra = pan(a, p, e.timeStamp);
            if (phone && a.axis === 'x') slide(neighbor?.(extra < 0 ? 1 : -1) ? extra : 32 * Math.tanh(extra / 96));
            if (phone && a.axis === 'y') {
              slide(0);
              pullDown(Math.max(0, extra));
            }
          }
        }}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={cancelPointer}
        onPointerUp={(e) => {
          if (!points.current.has(e.pointerId)) return;
          release(e.pointerId);
          const a = start.current;
          start.current = undefined;
          if (!a) return;
          const elapsed = e.timeStamp - a.at;
          const extra = pan(a, {x: e.clientX, y: e.clientY}, e.timeStamp);
          const flick = a.velocity * Math.sign(extra) > .6 && Math.abs(extra) > 32;
          if (dismiss && a.axis === 'y' && extra > 0 &&
              (extra > e.currentTarget.clientHeight * .16 || flick)) return dismiss();
          const threshold = a.view.z > 1 ? 58 : 42;
          const delta = extra < 0 ? 1 : -1;
          if (a.axis === 'x' && (Math.abs(extra) > threshold || flick) && neighbor?.(delta)) {
            if (!phone || !track.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return move(delta);
            switchingTo(true);
            const finish = track.current.animate(
              [{ transform: 'translateX(' + pull + 'px)' }, { transform: 'translateX(' + (-delta * 100) + '%)' }],
              { duration: 160, easing: 'ease-out', fill: 'forwards' });
            finish.onfinish = () => { if (track.current) move(delta); };
            return;
          }
          resetPull();
          if (dismiss && !a.axis && elapsed <= tapDuration) {
            const tap = { x: a.x, y: a.y, at: e.timeStamp };
            if (a.tap === 'first') lastTap.current = { ...tap, timer: window.setTimeout(dismiss, doubleTapDelay) };
            else {
              if (a.tap === 'second' && base) toggleZoom(a);
              lastTap.current = tap;
            }
          }
        }}
      >
        <div className="photo-track" ref={track} style={{transform:'translateX(' + (rebound ? 0 : pull) + 'px)'}}
          onTransitionEnd={e => {
            // Keep the adjacent photo painted until it slides out of view.
            if (rebound && e.target === e.currentTarget && e.propertyName === 'transform') slide(0);
          }}>
        {!file && !base && children}
        {broken
          ? tr('原图暂时无法显示')
          : base && (
              <img
                src={base}
                onLoad={e => { e.currentTarget.dataset.ready = ''; }}
                onError={() => fail(true)}
                alt={upgrade ? '' : file?.name ?? ''}
                aria-hidden={upgrade ? true : undefined}
                draggable={false}
                style={{ transform }}
              />
            )}
        {upgrade && file && (
          <img className="photo-upgrade" src={upgrade} alt={file.name} draggable={false}
            onLoad={e => { e.currentTarget.dataset.ready = ''; }} style={{ transform }} />
        )}
        {adjacent && (
          <div className="photo-adjacent" aria-hidden style={{ left: pull < 0 ? '100%' : '-100%' }}>
            {adjacent.src ? <img src={adjacent.src} alt="" draggable={false} /> : <LoaderCircle className="spin" />}
          </div>
        )}
        </div>
      </div>
      <div className="photo-tools" data-phone={phone || undefined} onPointerDown={cancelTap}>
        {!phone && file && <>
          <button aria-label={tr('缩小图片')} disabled={view.z <= 1} onClick={() => resize(view.z / 1.4)}>
            <Minus />
          </button>
          <button onClick={() => change(1)}>{Math.round(view.z * 100)}%</button>
          <button aria-label={tr('放大图片')} disabled={view.z >= maxZoom} onClick={() => resize(view.z * 1.4)}>
            <Plus />
          </button>
        </>}
        {file && 'preview' in file && (
          <button className="photo-original" onClick={original} disabled={!original || !online}
            aria-busy={loading || undefined}>
            {loading && (
              <svg className="photo-progress" viewBox="0 0 20 20" aria-hidden>
                <circle cx="10" cy="10" r="8" opacity=".25" />
                <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray="100"
                  strokeDashoffset={100 * (1 - progress)} />
              </svg>
            )}
            {!online ? tr('原图未缓存') : loading ? tr('加载中') + ' ' + Math.floor(progress * 100) + '%'
              : (retry ? tr('重试') : tr('查看原图')) + ' · ' + sizeLabel(file.originalSize)}
          </button>
        )}
        {canSave && !phone && (
          <button className={saveLabel ? 'photo-save' : undefined} aria-label={tr('保存副本')} onClick={() => setMenu(true)}>
            <Download />
            {saveLabel && tr('保存副本')}
          </button>
        )}
      </div>
      {menu && canSave && <SaveMenu file={file} original={online ? original : undefined} close={() => setMenu(false)} />}
    </>
  );
}

export function PicturePreview({ file, src, fail }: { file: ImageFile; src?: string; fail: () => void }) {
  const thumbnail = useRef<HTMLImageElement>(null);
  const [menu, open] = useState(false);
  const [big, expand] = useState(false);
  const press = useRef(hold(() => open(true))).current;
  useEffect(() => () => press.cancel(), [press]);
  return (
    <>
      <button
        className="picture-preview"
        type="button"
        aria-label={tr('查看原图')}
        {...press.handlers}
        onClick={e => {
          if (!menu && press.allowClick(e)) expand(true);
        }}
      >
        <img ref={thumbnail} className="file-view" src={src} alt={file.name} draggable={false} onError={fail} />
      </button>
      {menu && <SaveMenu file={file} close={() => open(false)} />}
      {big && (
        <Viewer anchor={() => thumbnail.current} label={tr('查看原图')} title={<strong className="clip">{file.name}</strong>} close={() => expand(false)}>
          <Photo file={file} move={() => {}} />
        </Viewer>
      )}
    </>
  );
}

export function previewFormat(bytes: Uint8Array) {
  return bytes[0] === 0x89 ? 'png' : bytes[0] === 0xff ? 'jpeg' : 'webp';
}
