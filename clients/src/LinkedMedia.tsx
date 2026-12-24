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
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  ImageOff,
  LoaderCircle,
  Minus,
  Plus,
  X,
} from 'lucide-react';
import { value, type Member, type Results } from './api.ts';
import { useUI } from './context.ts';
import { backdrop, closeSheet, showSheet } from './sheet.ts';
import { mime } from './file-types.ts';
import type { LinkTarget } from './file-links.ts';
import { readProjectFile } from './files.ts';
import { explain } from './errors.ts';
import { tr } from './locale.ts';
import './linked-media.css';

export const ReportSpeaker = createContext<Member | undefined>(undefined);
type ImageFile = { name: string; bytes: Uint8Array<ArrayBuffer> };
type Detail = Results['fileLink'];
const nameOf = (target: LinkTarget) => target.path.split('/').at(-1)!;

// Bound automatic traffic even when loading a long page of history.
let active = 0;
const queue = new Set<() => void>();
function enqueue(job: () => Promise<void>) {
  const start = () => {
    queue.delete(start);
    active++;
    void job().finally(() => {
      active--;
      queue.values().next().value?.();
    });
  };
  if (active < 2) start();
  else queue.add(start);
  return () => {
    queue.delete(start);
  };
}

function hold(action: () => void) {
  let press: undefined | { x: number; y: number; timer: number };
  function cancel() {
    if (press) clearTimeout(press.timer);
    press = undefined;
  }
  return {
    cancel,
    handlers: {
      onContextMenu(e: React.MouseEvent) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        action();
      },
      onPointerDown(e: PointerEvent) {
        cancel();
        if (e.pointerType === 'mouse' || !e.isPrimary) return;
        press = { x: e.clientX, y: e.clientY, timer: window.setTimeout(action, 500) };
      },
      onPointerMove(e: PointerEvent) {
        if (press && Math.hypot(press.x - e.clientX, press.y - e.clientY) > 9) cancel();
      },
      onPointerUp: cancel,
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

function SaveMenu({ file, close }: { file: ImageFile; close: () => void }) {
  const { api, say } = useUI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { saveFile, savePhoto } = api.platform;
  async function save(photo: boolean) {
    const run = photo ? savePhoto : saveFile;
    if (!run || busy) return;
    setBusy(true);
    try {
      if (value(await run(file.name, file.bytes))) say(photo ? tr('已保存到相册') : tr('已保存副本'));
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
        {savePhoto && (
          <button disabled={busy} onClick={() => void save(true)}>
            {tr('保存到相册')}
          </button>
        )}
        {saveFile && (
          <button disabled={busy} onClick={() => void save(false)}>
            {savePhoto ? tr('存储到文件') : tr('另存为')}
          </button>
        )}
        {!!error && <small role="alert">{error}</small>}
        <button onClick={close}>{tr('取消')}</button>
      </div>
    </Modal>
  );
}

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function Photo({ file, move }: { file: ImageFile; move: (delta: number) => void }) {
  const { api } = useUI();
  const [source, setSource] = useState<string>();
  const [broken, fail] = useState(false);
  const [menu, setMenu] = useState(false);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const points = useRef(new Map<number, Point>());
  const start = useRef<Point | undefined>(undefined);
  const touch = useRef(hold(() => setMenu(true))).current;
  const canSave = !!api.platform.saveFile;
  const area = useRef<HTMLDivElement>(null);
  const lastTap = useRef(0);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([file.bytes], { type: mime(file.name) }));
    setSource(url);
    return () => {
      URL.revokeObjectURL(url);
      touch.cancel();
    };
  }, [file, touch]);
  function change(z: number, x = view.x, y = view.y) {
    const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));
    z = Math.max(1, Math.min(6, z));
    setView({
      z,
      x: clamp(x, ((z - 1) * (area.current?.clientWidth ?? 0)) / 2),
      y: clamp(y, ((z - 1) * (area.current?.clientHeight ?? 0)) / 2),
    });
  }
  return (
    <>
      <div
        className="photo-stage"
        ref={area}
        onWheel={(e) => {
          e.stopPropagation();
          change(view.z * (e.deltaY > 0 ? 0.83 : 1.2));
        }}
        onContextMenu={touch.handlers.onContextMenu}
        onDoubleClick={() => change(view.z === 1 ? 2.5 : 1)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          touch.handlers.onPointerDown(e);
          const p = { x: e.clientX, y: e.clientY };
          points.current.set(e.pointerId, p);
          start.current = points.current.size === 1 ? p : undefined;
        }}
        onPointerMove={(e) => {
          touch.handlers.onPointerMove(e);
          const before = points.current.get(e.pointerId);
          if (!before) return;
          const p = { x: e.clientX, y: e.clientY };
          points.current.set(e.pointerId, p);
          if (points.current.size === 2) {
            const other = [...points.current.values()].find((v) => v !== p)!;
            change((view.z * distance(p, other)) / Math.max(1, distance(before, other)));
          } else if (view.z > 1) change(view.z, view.x + p.x - before.x, view.y + p.y - before.y);
        }}
        onPointerCancel={() => {
          touch.cancel();
          points.current.clear();
          start.current = undefined;
        }}
        onPointerUp={(e) => {
          touch.cancel();
          points.current.delete(e.pointerId);
          const a = start.current;
          start.current = undefined;
          if (!a) return;
          const dx = e.clientX - a.x,
            dy = e.clientY - a.y;
          if (view.z === 1 && Math.abs(dx) > 42 && Math.abs(dx) > 1.4 * Math.abs(dy)) move(dx < 0 ? 1 : -1);
          if (e.pointerType !== 'mouse' && Math.hypot(dx, dy) < 8) {
            if (Date.now() - lastTap.current < 300) change(view.z === 1 ? 2.5 : 1);
            lastTap.current = Date.now();
          }
        }}
      >
        {broken
          ? tr('原图暂时无法显示')
          : source && (
              <img
                src={source}
                onError={() => fail(true)}
                alt={file.name}
                draggable={false}
                style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')' }}
              />
            )}
      </div>
      <div className="photo-tools">
        <button aria-label={tr('缩小图片')} onClick={() => change(view.z / 1.4)}>
          <Minus />
        </button>
        <button onClick={() => change(1)}>{Math.round(view.z * 100)}%</button>
        <button aria-label={tr('放大图片')} onClick={() => change(view.z * 1.4)}>
          <Plus />
        </button>
        {canSave && (
          <button aria-label={tr('保存副本')} onClick={() => setMenu(true)}>
            <Download />
          </button>
        )}
      </div>
      {menu && canSave && <SaveMenu file={file} close={() => setMenu(false)} />}
    </>
  );
}

export function PicturePreview({ file, src, fail }: { file: ImageFile; src?: string; fail: () => void }) {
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
        onClick={() => {
          if (!menu) expand(true);
        }}
      >
        <img className="file-view" src={src} alt={file.name} draggable={false} onError={fail} />
      </button>
      {menu && <SaveMenu file={file} close={() => open(false)} />}
      {big && (
        <Modal label={tr('查看原图')} close={() => expand(false)}>
          <section className="photo-view">
            <header>
              <strong className="clip">{file.name}</strong>
              <button aria-label={tr('关闭图片')} onClick={() => expand(false)}>
                <X />
              </button>
            </header>
            <Photo file={file} move={() => {}} />
          </section>
        </Modal>
      )}
    </>
  );
}

function Thumb({
  speaker,
  target,
  show,
  revisions,
}: {
  speaker: Member;
  target: LinkTarget;
  show: (menu: boolean) => void;
  revisions: Map<string, string>;
}) {
  const { api, online } = useUI();
  const el = useRef<HTMLButtonElement>(null);
  const [detail, set] = useState<Detail>();
  const [failed, fail] = useState(false);
  const latest = useRef(show);
  latest.current = show;
  const press = useRef(hold(() => latest.current(true))).current;
  useEffect(() => () => press.cancel(), [press]);
  useEffect(() => {
    if (!online || detail) return;
    let active = true,
      cancel: (() => void) | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        cancel = enqueue(async () => {
          try {
            const result = await api.call('fileLink', {
              memberId: speaker.id,
              path: target.path,
              generated: target.generated,
              preview: true,
            });
            if (active) {
              if (result.item.revision) revisions.set(target.path, result.item.revision);
              set(result);
              fail(!result.thumbnail);
            }
          } catch {
            if (active) fail(true);
          }
        });
      },
      { rootMargin: '160px' },
    );
    observer.observe(el.current!);
    return () => {
      active = false;
      cancel?.();
      observer.disconnect();
    };
  }, [online, detail, api, speaker.id, target.path, revisions]);
  return (
    <button
      type="button"
      className="chat-thumb"
      ref={el}
      {...press.handlers}
      aria-description={nameOf(target)}
      aria-label={tr('查看原图') + ' · ' + target.label}
      onClick={() => show(false)}
    >
      <span>
        {failed ? (
          <ImageOff aria-label={tr('缩略图不可用')} />
        ) : detail?.thumbnail ? (
          <img src={'data:image/webp;base64,' + detail.thumbnail} alt={target.label} draggable={false} />
        ) : (
          <LoaderCircle className="spin" />
        )}
      </span>
      <span className="clip">{target.label}</span>
    </button>
  );
}

function Gallery({
  speaker,
  files,
  first,
  close,
  revisions,
}: {
  speaker: Member;
  files: LinkTarget[];
  first: { index: number; menu: boolean };
  close: () => void;
  revisions: Map<string, string>;
}) {
  const { api, client, data } = useUI();
  const [index, go] = useState(first.index);
  const target = files[index];
  const [file, set] = useState<ImageFile>();
  const [error, fail] = useState('');
  const [progress, report] = useState(0);
  const [retry, again] = useState(0);
  const [saveOnly, menu] = useState(first.menu);
  const move = (delta: number) => {
    if (files.length < 2) return;
    menu(false);
    set(undefined);
    report(0);
    fail('');
    go((index + delta + files.length) % files.length);
  };
  useEffect(() => {
    let active = true;
    const valid = () =>
      active &&
      client.snapshot().scopeVersion === data.scopeVersion &&
      client.snapshot().directoryRevision === data.directoryRevision &&
      client.snapshot().account === data.account;
    void (async () => {
      const { path, item, folder } = await api.call('fileLink', {
        memberId: speaker.id,
        path: target.path,
        generated: target.generated,
        preview: false,
      });
      const revision = revisions.get(target.path);
      if (revision && revision !== item.revision) throw new Error('project_file_changed');
      const location =
        speaker.scope.kind === 'project' && !target.generated
          ? { projectId: speaker.scope.id, folder }
          : { memberId: speaker.id, generated: target.generated };
      const bytes = await readProjectFile(api, location, path, item, valid, (n) =>
        report(n / Math.max(1, item.bytes)),
        { resolvedLink: true, source: speaker },
      );
      if (valid()) set({ name: item.name, bytes });
    })().catch((e) => {
      if (valid()) fail(explain(e));
    });
    return () => {
      active = false;
    };
  }, [
    target.path,
    target.generated,
    speaker.id,
    speaker.scope.id,
    speaker.scope.kind,
    client,
    api,
    data.scopeVersion,
    data.directoryRevision,
    data.account,
    retry,
  ]);
  if (saveOnly && file && api.platform.saveFile) return <SaveMenu file={file} close={close} />;
  return (
    <Modal
      label={tr('查看原图')}
      close={close}
      keypress={(key) => {
        if (key === 'ArrowLeft') move(-1);
        if (key === 'ArrowRight') move(1);
      }}
    >
      <section className="photo-view">
        <header>
          <strong className="clip">{target.label}</strong>
          <span>
            {index + 1} / {files.length}
          </span>
          <button aria-label={tr('关闭图片')} onClick={close}>
            <X />
          </button>
        </header>
        {file ? (
          <Photo key={index} file={file} move={move} />
        ) : error ? (
          <div className="photo-error">
            {error}
            <button
              onClick={() => {
                fail('');
                revisions.delete(target.path);
                again((n) => n + 1);
              }}
            >
              {tr('刷新')}
            </button>
          </div>
        ) : (
          <progress aria-label={tr('正在读取文件')} value={progress} max={1} />
        )}
        {files.length > 1 && (
          <>
            <button className="photo-prev" aria-label={tr('上一张图片')} onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <button className="photo-next" aria-label={tr('下一张图片')} onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </>
        )}
      </section>
    </Modal>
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

function ImageGroup({ files, current }: { files: LinkTarget[]; current: Member }) {
  const [first, open] = useState<{ index: number; menu: boolean }>();
  const revisions = useRef(new Map<string, string>()).current;
  return (
    <span className={'chat-images' + (files.length === 1 ? ' solo' : files.length === 2 ? ' pair' : '')}>
      {files.map((target, index) => (
        <Thumb
          key={target.path + ':' + index}
          speaker={current}
          target={target}
          revisions={revisions}
          show={(menu) => open({ index, menu })}
        />
      ))}
      {first && files[first.index] && (
        <Gallery {...{ speaker: current, files, first, revisions }} close={() => open(undefined)} />
      )}
    </span>
  );
}
