import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { AtSign, BellPlus, Camera, Clipboard, Folder, Images, Plus, Workflow } from 'lucide-react';
import { tr } from './locale.ts';
import { useUI } from './context.ts';
import { showSheet } from './sheet.ts';

type Actions = {
  disabled: boolean;
  files?: (files: File[]) => void;
  paste: (text: string) => void;
  delegate?: () => void;
  remind?: () => void;
  mention?: () => void;
};

export function PhoneActions({ disabled, files, paste, delegate, remind, mention }: Actions) {
  const { say } = useUI();
  const [visible, show] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (visible) showSheet(menu.current!);
  }, [visible]);
  function picked(e: ChangeEvent<HTMLInputElement>) {
    const items = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (items.length && !disabled) files?.(items);
  }
  async function clipboard() {
    try {
      // A native paste can include both an image and its text counterpart.
      // Prefer the actual image when this chat accepts attachments.
      if (files && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        const images: File[] = [];
        for (const item of items) {
          const type = item.types.find((t) => /^image\/(png|jpeg|webp)$/.test(t));
          if (type)
            images.push(
              new File([await item.getType(type)], 'clipboard-' + (images.length + 1) + '.' + type.slice(6), {
                type,
              }),
            );
        }
        if (images.length) return picker.current?.isConnected ? files(images) : undefined;
        const plain = items.find((i) => i.types.includes('text/plain'));
        if (plain) return paste(await (await plain.getType('text/plain')).text());
      } else {
        const text = await navigator.clipboard.readText();
        if (text) return paste(text);
      }
    } catch {
      // WKWebView can require the system paste menu instead.
    }
    say(tr('请在输入框中长按粘贴'));
  }
  return (
    <>
      <button
        className="phone-plus"
        type="button"
        aria-label={tr('消息操作')}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => show(true)}
      >
        <Plus size={24} />
      </button>
      {files && (
        <>
          <input type="file" hidden ref={camera} accept="image/*" capture="environment" onChange={picked} />
          <input type="file" hidden ref={gallery} accept="image/*,video/*" multiple onChange={picked} />
          <input type="file" hidden ref={picker} multiple aria-label={tr('选择文件')} onChange={picked} />
        </>
      )}
      {visible && (
        <dialog
          className="sheet phone-actions"
          data-short
          onClose={() => show(false)}
          aria-label={tr('消息操作')}
          ref={menu}
          onKeyDown={(e) => e.stopPropagation()}
          onClickCapture={(e) => {
            if (e.target === menu.current || (e.target as Element).closest('button')) menu.current?.close();
          }}
        >
          <div>
            {files && (
              <>
                <button onClick={() => camera.current?.click()}>
                  <Camera />
                  {tr('拍照')}
                </button>
                <button onClick={() => gallery.current?.click()}>
                  <Images />
                  {tr('相册')}
                </button>
                <button onClick={() => picker.current?.click()}>
                  <Folder />
                  {tr('文件')}
                </button>
              </>
            )}
            <button onClick={() => void clipboard()}>
              <Clipboard />
              {tr('粘贴')}
            </button>
            {delegate && (
              <button onClick={delegate}>
                <Workflow />
                {tr('派工')}
              </button>
            )}
            {remind && (
              <button onClick={remind}>
                <BellPlus />
                {tr('定时提醒')}
              </button>
            )}
            {mention && (
              <button onClick={mention}>
                <AtSign />
                {tr('提及成员')}
              </button>
            )}
          </div>
          <button>{tr('取消')}</button>
        </dialog>
      )}
    </>
  );
}
