import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { Copy, CornerUpLeft, Forward, ImageDown, Pencil, Send, Undo2, X } from 'lucide-react';
import { value, type Message } from './api.ts';
import { useUI } from './context.ts';
import { explain } from './errors.ts';
import { useUrl } from './FilePreview.tsx';
import { tr } from './locale.ts';
import { renderMessage } from './messageImage.ts';
import { copyText } from './platform.ts';
import { assistant } from './quick.ts';
import { showSheet } from './sheet.ts';
import { Field, Row } from './shared.tsx';
import './messageImage.css';

function ExportImage({ source, plainText, back }: { source: HTMLElement; plainText?: string; back: () => void }) {
  const { api, say } = useUI();
  const { savePhoto, shareImage, saveFile } = api.platform;
  const [image, setImage] = useState<{ blob: Blob; width: number }>();
  const url = useUrl(image?.blob);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void renderMessage(source, plainText, abort.signal).then(file => {
      if (!abort.signal.aborted) setImage(file);
    }, () => {
      if (!abort.signal.aborted) setError(tr('长图生成失败，请返回重试。'));
    });
    return () => abort.abort();
  }, [source, plainText]);
  async function save(action: typeof saveFile) {
    if (!image || !action || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = value(await action('BotMeld-' + Date.now() + '.png', new Uint8Array(await image.blob.arrayBuffer())));
      if (saved) {
        if (action === savePhoto) say(tr('已保存到相册'));
        back();
      }
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="message-export">
      <strong>{tr('导出为长图')}</strong>
      {url ? (
        <>
          <div className="export-preview scroll">
            <img src={url} style={{ maxWidth: image?.width }} alt={tr('消息长图预览')} />
          </div>
          <div className="row">
            {savePhoto && <button disabled={busy} className="secondary" onClick={() => void save(savePhoto)}>{tr('保存到相册')}</button>}
            {(shareImage || saveFile) && <button disabled={busy} className="primary" onClick={() => void save(shareImage ?? saveFile)}>
              {shareImage ? tr('分享图片') : tr('另存为')}
            </button>}
          </div>
        </>
      ) : !error && <span role="status">{tr('正在生成长图…')}</span>}
      {error && <small role="alert">{error}</small>}
      <button className="link" onClick={back}>{tr('取消')}</button>
    </div>
  );
}

function ForwardDraft({ text, mine, cancel }: { text: string; mine: boolean; cancel: () => void }) {
  const { members, home, current, go, client, data } = useUI();
  const [recipient, select] = useState('');
  const bots = members.filter(m => assistant(m) && m.sessionId !== current?.sessionId && !m.nativeAway);
  const target = bots.find(m => m.sessionId === recipient);
  const previous = target && data.drafts[target.sessionId];
  const sender = mine ? tr('我') : current?.name ?? tr('助手');
  const excerpt = tr('转发自 {0}', sender) + '\n' + text.replace(/^/gm, '> ');
  return (
    <div className="message-export">
      <Field label={tr('转发给其他 Bot')}>
        <select value={recipient} onChange={e => select(e.target.value)}>
          <option value="">{bots.length ? tr('请选择接手方') : tr('暂无其他可接收的 Bot')}</option>
          {bots.map(m => (
            <option key={m.sessionId} value={m.sessionId}>
              {m.name} · {m.scope.kind === 'project' ? home.projects.find(p => p.id === m.scope.id)?.name : tr('全局助手')}
            </option>
          ))}
        </select>
      </Field>
      <div className="plain export-preview scroll">{excerpt}</div>
      <small>{previous ? tr('正文会追加到已有草稿，确认发送后对方才能看到。') : tr('只转发正文，可在对话中补充说明后发送。')}</small>
      <div className="row">
        <button className="secondary" onClick={cancel}>{tr('取消')}</button>
        <button className="primary" disabled={!target} onClick={() => {
          if (!target) return;
          client.draft(target.sessionId, (previous?.text ? previous.text + '\n\n' : '') + excerpt + '\n\n',
            previous?.quote, previous?.paste);
          cancel();
          go(target.sessionId);
        }}>{tr('打开草稿')}</button>
      </div>
    </div>
  );
}

// Shared by delivered messages and the device's local outbox. A revision or
// withdrawal invalidates both the menu and any pending image render.
export function useMessageMenu(id: string, version: number, removed = false) {
  const bubble = useRef<HTMLDivElement>(null);
  const [opened, show] = useState<number>();
  const press = useRef<{ timer: number; x: number; y: number }>(undefined);
  const cancel = () => {
    clearTimeout(press.current?.timer);
    press.current = undefined;
  };
  useLayoutEffect(() => cancel, [id, version, removed]);
  const open = () => {
    cancel();
    window.getSelection()?.removeAllRanges();
    show(version);
  };
  const events: HTMLAttributes<HTMLDivElement> = {
    onPointerDown(e) {
      if (!e.isPrimary || e.button !== 0 || removed ||
        (e.pointerType === 'mouse' && innerWidth >= 810) ||
        (e.target as Element).closest('a, button, input, video, audio')) return;
      cancel();
      press.current = { x: e.clientX, y: e.clientY, timer: window.setTimeout(open, 480) };
    },
    onPointerMove(e) {
      const start = press.current;
      if (start && Math.hypot(start.x - e.clientX, start.y - e.clientY) > 9) cancel();
    },
    onPointerCancel: cancel,
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onContextMenu(e) {
      if (!press.current) return;
      e.preventDefault();
      open();
    },
  };
  return { bubble, events, open, source: !removed && opened === version ? bubble.current : null, close: () => show(undefined) };
}

// Other message surfaces have no private chat recipient or edit actions.
export function ShareableText({ text, children }: { text: string; children?: ReactNode }) {
  const { phone, api } = useUI();
  const menu = useMessageMenu(text, 0);
  const className = children ? 'board-text' : 'native-body';
  if (!phone && api.platform.kind !== 'ios') return children ?? <div className={className}>{text}</div>;
  return <>
    <div className={className} ref={menu.bubble} {...menu.events}>{children ?? text}</div>
    {menu.source && <MessageActions source={menu.source} close={menu.close} text={text} />}
  </>;
}

export function MessageActions({ source, close, text, mine, quote, relay, edit }: {
  source: HTMLElement; close: () => void; text: string; mine?: boolean;
  quote?: () => void; relay?: () => void; edit?: Message;
}) {
  const { api, phone, say, open } = useUI();
  const mobile = phone || api.platform.kind === 'ios';
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<'export' | 'forward'>();
  const dismiss = () => dialog.current?.close();
  useLayoutEffect(() => {
    const node = dialog.current!;
    showSheet(node);
    const hide = () => { if (document.hidden) node.close(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      node.close();
    };
  }, []);
  return (
    <dialog className="sheet message-sheet" ref={dialog} aria-label={tr('消息')}
      onClose={close} onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}
      onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
      <div className="sheet-body" key={page ?? 'actions'}>
        {page === 'export' ? <ExportImage source={source} plainText={mine ? text : undefined} back={dismiss} />
          : page === 'forward' ? <ForwardDraft text={text} mine={!!mine} cancel={dismiss} /> : <>
            {quote && <Row icon={CornerUpLeft} titleText={tr('引用')} tail={null} onClick={() => { dismiss(); quote(); }} />}
            {text && <Row icon={Copy} titleText={tr('复制消息')} tail={null} onClick={() => {
              dismiss();
              void copyText(text).then(() => say(tr('已复制')), () => say(tr('无法访问剪贴板，可选中文字后复制')));
            }} />}
            {mobile && (api.platform.savePhoto || api.platform.saveFile) &&
              <Row icon={ImageDown} titleText={tr('导出为长图')} onClick={() => setPage('export')} />}
            {mobile && mine !== undefined && text && <Row icon={Forward} titleText={tr('转发给其他 Bot')} onClick={() => setPage('forward')} />}
            {relay && <Row icon={Send} titleText={tr('转达给原生会话')} onClick={() => { dismiss(); relay(); }} />}
            {edit && <>
              <Row icon={Pencil} titleText={tr('修改消息')} tail={null} onClick={() => {
                dismiss();
                open({ kind: 'revise', message: edit });
              }} />
              <Row className="withdraw" icon={Undo2} titleText={tr('撤回消息')} tail={null} onClick={() => {
                dismiss();
                open({ kind: 'revise', message: edit, withdraw: true });
              }} />
            </>}
            <Row icon={X} titleText={tr('取消')} tail={null} onClick={dismiss} />
          </>}
      </div>
    </dialog>
  );
}
