import { tr,translated } from './locale.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Globe, LockKeyhole, RotateCw, X } from 'lucide-react';
import { address, viewable, type PageCommand, type PageState } from './browser.ts';
import { value } from './api.ts';
import { useUI } from './context.ts';
import { Icon } from './shared.tsx';
import './browser.css';

const descriptions = translated({
  blocked: '已拦截此跳转，请在系统浏览器打开。',
  download: '下载已拦截。请在系统浏览器下载文件。',
  popup: '网站尝试打开新窗口，请在系统浏览器继续。',
  failed: '无法加载网页，请检查地址或网络。',
});

// A WebContentsView sits above the DOM, even above HTML dialogs. Hide it
// while a sheet is visible and whenever the dock is off screen. The page
// and its forms stay alive in the separate renderer.
function useViewBounds(failed: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const { api } = useUI();
  const bridge = api.platform.browser!;
  useLayoutEffect(() => {
    const el = ref.current,
      dock = el?.closest('aside');
    if (!el || !dock || failed) return;
    let last = '';
    const place = () => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const visible =
        !document.hidden &&
        !dock.inert &&
        !document.querySelector('dialog[open]') &&
        width > 100 &&
        height > 48;
      const rect = visible ? { x, y, width, height } : undefined;
      const signature = visible ? [x, y, width, height].join(',') : 'hidden';
      if (signature === last) return;
      last = signature;
      void bridge({ action: 'place', rect });
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(el);
    const modal = new MutationObserver((changes) => {
      // Do not force a layout pass on each streaming chat update.
      if (
        changes.some(
          (change) =>
            change.type === 'attributes' ||
            [...change.addedNodes, ...change.removedNodes].some((n) => n instanceof HTMLDialogElement),
        )
      )
        place();
    });
    modal.observe(document.body, {
      attributes: true,
      attributeFilter: ['open', 'inert'],
      childList: true,
      subtree: true,
    });
    document.addEventListener('visibilitychange', place);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('visibilitychange', place);
      window.removeEventListener('resize', place);
      modal.disconnect();
      size.disconnect();
      void bridge({ action: 'place' });
    };
  }, [bridge, failed]);
  return ref;
}

export function BrowserPane({ close }: { close: () => void }) {
  const { api, notifyError } = useUI();
  const platform = api.platform;
  const [state, set] = useState<PageState>();
  const [edit, write] = useState<string>();
  const [invalid, mark] = useState<string>();
  const bar = useRef<HTMLInputElement>(null);
  const area = useViewBounds(state?.problem === 'failed');
  const update = (next: PageState) =>
    set((prior) => (prior && prior.revision > next.revision ? prior : next));
  const send = (cmd: PageCommand) => void platform.browser!(cmd).then(value).then(update, notifyError);
  useEffect(() => {
    const off = platform.onBrowser?.((next) => {
      update(next);
      if (next.focusAddress) {
        bar.current?.focus();
        bar.current?.select();
      }
    });
    void platform.browser!({ action: 'status' }).then(value).then(update, notifyError);
    const select = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'l' &&
        bar.current &&
        !bar.current.closest('[inert]') &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        bar.current.focus();
        bar.current.select();
      }
    };
    document.addEventListener('keydown', select);
    return () => {
      off?.();
      document.removeEventListener('keydown', select);
    };
  }, [platform]);
  const url = state?.url ?? '';
  const problem = state?.problem;
  const openOutside = () => void platform.external(url).then(value).catch(notifyError);
  return (
    <section className="web-pane" aria-label={tr('本机浏览器')}>
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const target = address(edit ?? url);
          if (!target) {
            mark(tr('请输入有效的网址。'));
            return;
          }
          if (!viewable(target)) {
            mark(tr('远程 HTTP 地址请在系统浏览器打开。'));
            void platform.external(target.href).then(value).catch(notifyError);
            return;
          }
          mark(undefined);
          write(undefined);
          bar.current?.blur();
          send({ action: 'go', address: target.href });
        }}
      >
        <Icon
          label={tr('网页后退')}
          icon={ArrowLeft}
          disabled={!state?.back}
          onClick={() => send({ action: 'back' })}
        />
        <Icon
          label={tr('网页前进')}
          icon={ArrowRight}
          disabled={!state?.forward}
          onClick={() => send({ action: 'forward' })}
        />
        <Icon
          label={state?.loading ? tr('停止加载') : tr('刷新网页')}
          icon={state?.loading ? X : RotateCw}
          disabled={!url}
          onClick={() => send({ action: state?.loading ? 'stop' : 'reload' })}
        />
        <label className="web-location">
          {url.startsWith('https:') && !problem && !state?.loading && edit === undefined ? (
            <LockKeyhole size={13} />
          ) : (
            <Globe size={13} />
          )}
          <input
            aria-label={tr('网页地址')}
            spellCheck={false}
            autoComplete="off"
            ref={bar}
            inputMode="url"
            dir="ltr"
            placeholder={tr('输入网址')}
            value={edit ?? url}
            title={url}
            maxLength={4096}
            onChange={(e) => {
              mark(undefined);
              write(e.target.value);
            }}
            onFocus={(e) => e.target.select()}
            onBlur={() => {
              write(undefined);
              mark(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                bar.current?.blur();
              }
            }}
          />
        </label>
        <Icon label={tr('在系统浏览器打开')} icon={ArrowUpRight} disabled={!url} onClick={openOutside} />
        <Icon
          label={tr('关闭网页')}
          icon={X}
          onClick={() => {
            send({ action: 'close' });
            close();
          }}
        />
      </form>
      {(invalid || problem) && (
        <small className="web-problem" role="status">
          {invalid || (problem && descriptions[problem])}
        </small>
      )}
      <div ref={area} className="web-surface" aria-busy={state?.loading}>
        {!url && !state?.loading && (
          <div className="web-start">
            <Globe size={34} strokeWidth={1.35} />
            <strong>{tr('在本机浏览')}</strong>
            <small>{tr('输入网址并按 Enter 打开。切换助手时网页会保留，关闭网页后清除本次浏览数据。')}</small>
            <small>{tr('Bot 和 Worker 无法查看或操作此页面。')}</small>
          </div>
        )}
        {problem === 'failed' && url && (
          <button className="secondary" onClick={() => send({ action: 'go', address: url })}>
            {tr('重新打开')}
          </button>
        )}
      </div>
    </section>
  );
}
