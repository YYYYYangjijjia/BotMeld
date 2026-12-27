import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { tr } from './locale.ts';

// Keep the actual select as the form control (including validation, form
// submission and React onChange). Only replace WebView's popup surface.
export function AndroidChoice() {
  const [field, set] = useState<HTMLSelectElement>();
  useEffect(() => {
    function activate(e: MouseEvent | KeyboardEvent) {
      const target = e.target;
      if (!(target instanceof HTMLSelectElement) || target.multiple || target.size > 1 ||
          target.matches(':disabled') || e.defaultPrevented) return;
      if (e instanceof KeyboardEvent) {
        if (!['Enter',' ','ArrowDown','ArrowUp','F4'].includes(e.key)) return;
      } else if (e.button !== 0) return;
      e.preventDefault();
      if (e.type === 'mousedown') return;
      e.stopPropagation();
      target.focus({preventScroll:true});
      set(target);
    }
    document.addEventListener('mousedown', activate, true);
    document.addEventListener('click', activate, true);
    document.addEventListener('keydown', activate, true);
    return () => {
      document.removeEventListener('mousedown', activate, true);
      document.removeEventListener('click', activate, true);
      document.removeEventListener('keydown', activate, true);
    };
  }, []);
  return field && createPortal(<Choice field={field} dismiss={() => set(undefined)} />, document.body);
}

function Choice({field, dismiss}: {field: HTMLSelectElement; dismiss: () => void}) {
  const modal = useRef<HTMLDialogElement>(null);
  const label = field.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
  label?.querySelectorAll('select,svg,small').forEach(el => el.remove());
  const title = field.getAttribute('aria-label') || label?.textContent?.trim() || field.title || tr('选择一项');
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    // The top layer escapes the parent sheet's clipping, but stays anchored
    // to the field even when the soft keyboard changes the visual viewport.
    const viewport = window.visualViewport;
    const position = () => {
      if (!field.isConnected || !field.offsetWidth) return dialog.close();
      const box = field.getBoundingClientRect();
      const style = getComputedStyle(dialog);
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const right = left + (viewport?.width ?? innerWidth) - 16;
      const top = (viewport?.offsetTop ?? 0) + (parseFloat(style.getPropertyValue('--safe-top')) || 0) + 8;
      const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)
        - (parseFloat(style.getPropertyValue('--safe-bottom')) || 0) - 8;
      const width = Math.min(right-left, Math.max(148,box.width));
      dialog.style.width = width+'px';
      dialog.style.left = Math.max(left, Math.min(box.left, right-width))+'px';
      const above = box.top-top-5, below = bottom-box.bottom-5;
      const height = Math.min(dialog.firstElementChild!.scrollHeight+2, 302);
      const up = height > below && above > below;
      const size = Math.min(height, up ? above : below);
      dialog.style.maxHeight = size+'px';
      dialog.style.top = (up ? box.top-size-5 : box.bottom+5)+'px';
      dialog.dataset.direction = up ? 'up' : 'down';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(field);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    window.addEventListener('resize', position);
    const current = dialog.querySelector<HTMLButtonElement>('[aria-selected=true]');
    current?.focus({preventScroll:true});
    current?.scrollIntoView({block:'center'});
    const changes = new MutationObserver(() => dialog.close());
    changes.observe(field, {childList:true, subtree:true, characterData:true, attributes:true,
      attributeFilter:['disabled','hidden','value','label']});
    const parent = field.closest('dialog');
    const close = () => dialog.close();
    parent?.addEventListener('close', close);
    return () => {
      parent?.removeEventListener('close', close);
      observer.disconnect();
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      window.removeEventListener('resize', position);
      changes.disconnect();
      dialog.close();
    };
  }, [field]);
  function select(option: HTMLOptionElement) {
    modal.current!.close();
    if (!field.isConnected || field.matches(':disabled') || option.closest('select') !== field ||
        option.matches(':disabled') || option.selected) return;
    field.selectedIndex = option.index;
    field.dispatchEvent(new Event('input', {bubbles:true}));
    field.dispatchEvent(new Event('change', {bubbles:true}));
  }
  return <dialog className="android-choice" ref={modal} aria-label={title} onClose={dismiss}
    onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.close(); }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const options = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]:enabled'));
      const i = options.indexOf(document.activeElement as HTMLButtonElement);
      options[e.key === 'Home' ? 0 : e.key === 'End' ? options.length-1 : i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }}>
    <div role="listbox" aria-label={title}>
      {Array.from(field.options).map((option, i) => {
        if (option.closest('[hidden]')) return null;
        const group = option.closest('optgroup');
        return <div key={i}>
          {group && group !== field.options[i-1]?.closest('optgroup') && <small>{group.label}</small>}
          <button type="button" role="option" aria-selected={option.selected} disabled={option.matches(':disabled')}
            onClick={() => select(option)}>
            {option.label}{option.selected && <Check size={19} aria-hidden />}
          </button>
        </div>;
      })}
    </div>
  </dialog>;
}
