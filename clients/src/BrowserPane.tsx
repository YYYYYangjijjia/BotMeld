import { tr, translated } from './locale.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Globe, LockKeyhole, PanelLeftOpen, Plus, RotateCw, X } from 'lucide-react';
import { address, viewable, type PageCommand, type PageState } from './browser.ts';
import { value } from './api.ts';
import { useUI } from './context.ts';
import { Icon } from './shared.tsx';
import './browser.css';

const descriptions = translated({
  blocked: '已拦截此跳转，请在系统浏览器打开。',
  download: '下载已拦截。请在系统浏览器下载文件。',
  popup: '网站尝试打开新窗口，请在系统浏览器继续。',
  limit: '最多同时打开 12 个标签页，请先关闭一个。',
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
    // The panel keeps its inner width while its outer grid track slides
    // into view. The native view still needs the new screen coordinates.
    size.observe(dock);
    dock.addEventListener('transitionend', place);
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
      dock.removeEventListener('transitionend', place);
      modal.disconnect();
      size.disconnect();
      void bridge({ action: 'place' });
    };
  }, [bridge, failed]);
  return ref;
}

export function BrowserPane({ close, controls }: { close: () => void; controls: React.ReactNode }) {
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
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    mark(undefined);
    write(undefined);
    strip.current
      ?.querySelector('[aria-selected=true]')
      ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (state && !state.url && state.tabs.length > 1) {
      bar.current?.focus();
      bar.current?.select();
    }
  }, [state?.active]);
  const remove = (tab: number) => {
    if (state?.tabs.length === 1) close();
    send({ action: 'remove', tab });
  };
  const url = state?.url ?? '';
  const problem = state?.problem;
  const openOutside = () => void platform.external(url).then(value).catch(notifyError);
  return (
    <section className="web-pane" aria-label={tr('本机浏览器')}>
      <div className="web-tabs">
        <Icon label={tr('返回工作面板')} icon={PanelLeftOpen} size={16} onClick={close} />
        <div
          className="web-strip"
          role="tablist"
          aria-label={tr('网页标签')}
          ref={strip}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {state?.tabs.map((tab, index) => {
            const active = tab.id === state.active;
            const title = tab.title || (tab.url ? new URL(tab.url).host : tr('新标签页'));
            return (
              <div
                key={tab.id}
                className={'web-tab' + (active ? ' active' : '')}
                onAuxClick={(e) => {
                  if (e.button === 1) remove(tab.id);
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  aria-description={tab.url || title}
                  aria-label={title}
                  onClick={() => send({ action: 'select', tab: tab.id })}
                  onKeyDown={(e) => {
                    if (e.key === 'Delete') return remove(tab.id);
                    if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
                    e.preventDefault();
                    const step = e.key === 'ArrowRight' ? 1 : -1;
                    const next = (index + step + state.tabs.length) % state.tabs.length;
                    send({ action: 'select', tab: state.tabs[next].id });
                    strip.current?.querySelectorAll('button[role=tab]')[next]?.closest('button')?.focus();
                  }}
                >
                  {tab.loading ? <RotateCw size={13} className="spin" /> : <Globe size={13} />}
                  <bdi className="clip">{title}</bdi>
                </button>
                <Icon
                  size={13}
                  label={state.tabs.length === 1 ? tr('关闭网页') : tr('关闭标签页 · {0}', title)}
                  icon={X}
                  onClick={() => remove(tab.id)}
                />
              </div>
            );
          })}
        </div>
        <Icon label={tr('新建标签页')} icon={Plus} onClick={() => send({ action: 'new' })} />
        <span className="fill" />
        {controls}
      </div>
      <form
        className="web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const target = address(bar.current?.value ?? edit ?? url);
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
            disabled={!state}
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
            <small>{tr('输入网址并按 Enter 打开。切换助手保留标签页，关闭最后一页清除浏览数据。')}</small>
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
