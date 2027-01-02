import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Palette } from 'lucide-react';
import { tr } from './locale.ts';
import { Icon } from './shared.tsx';

const names = { plain: '纯色', still: '静态环境光', motion: '动态环境光' } as const;
type Mode = keyof typeof names;
const storageKey = 'botmeld.chat.ambient.v1';

export function useAmbient(desktop: boolean, notify: (text: string) => void,
  workspace: RefObject<HTMLDivElement | null>, covered: boolean) {
  const [mode, setMode] = useState<Mode>(() => {
    const saved = localStorage.getItem(storageKey);
    return saved === 'plain' || saved === 'motion' ? saved : 'still';
  });
  // Pausing the backdrop must not re-render every conversation on Alt+Tab.
  useLayoutEffect(() => {
    const el = workspace.current;
    if (!desktop || mode !== 'motion' || !el) return;
    const sync = () => el.toggleAttribute('data-paused', covered || document.hidden || !document.hasFocus());
    sync();
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      el.removeAttribute('data-paused');
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [desktop, mode, workspace, covered]);
  function select(next: Mode) {
    setMode(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      notify(tr('无法保存聊天背景，本次更改仅在当前窗口生效。'));
    }
  }
  return desktop ? { mode, select } : undefined;
}

type Preference = NonNullable<ReturnType<typeof useAmbient>>;
export function AmbientOptions({ mode, select }: Preference) {
  return (Object.keys(names) as Mode[]).map((value) => (
    <button
      key={value}
      type="button"
      data-mode={value}
      aria-pressed={mode === value}
      onClick={() => select(value)}
    >
      {tr(names[value])}
    </button>
  ));
}

export function AmbientPicker(preference: Preference) {
  const [open, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  function close() {
    show(false);
    root.current?.querySelector('button')?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) show(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div className="ambient-picker" ref={root}>
      <Icon
        icon={Palette}
        label={tr('聊天背景')}
        title={tr('聊天背景') + ' · ' + tr(names[preference.mode])}
        aria-controls="ambient-options"
        aria-expanded={open}
        onClick={() => show(!open)}
      />
      <div id="ambient-options" hidden={!open} inert={!open} role="group" aria-label={tr('聊天背景')}>
        <small>{tr('聊天背景')}</small>
        <AmbientOptions
          {...preference}
          select={(mode) => {
            preference.select(mode);
            close();
          }}
        />
      </div>
    </div>
  );
}
