import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

function motion() {
  return window.botmeld?.kind === 'windows' &&
    matchMedia('(min-width: 810px) and (prefers-reduced-motion: no-preference)').matches;
}

const timing = { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' };

// Keep the contents for the exit only. Measuring on an explicit toggle avoids
// observers on every conversation, as well as animations on first paint.
export function Reveal({ open, children, id, className }: {
  open: boolean;
  children: ReactNode | (() => ReactNode);
  id?: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const running = useRef<Animation>(undefined);
  const [present, keep] = useState(open);
  // Keep the final frame until React commits the hidden placeholder. An id
  // preserves this DOM node across closes, including its filling animations.
  const settled = useRef<Animation>(undefined);
  useLayoutEffect(() => {
    if (present && !open) return;
    settled.current?.cancel();
    settled.current = undefined;
  }, [present, open]);
  useLayoutEffect(() => () => {
    running.current?.cancel();
    settled.current?.cancel();
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    const previous = running.current;
    if (!el || (!previous && present === open)) return;
    const start = previous ? el.getBoundingClientRect().height : open ? 0 : el.offsetHeight;
    const alpha = previous ? getComputedStyle(el).opacity : open ? '0' : '1';
    previous?.cancel();
    running.current = undefined;
    if (!motion()) {
      keep(open);
      return;
    }
    keep(true);
    const end = open ? el.offsetHeight : 0;
    const animation = el.animate([
      { height: start + 'px', opacity: alpha, overflow: 'clip' },
      { height: end + 'px', opacity: open ? 1 : 0, overflow: 'clip' },
    ], { ...timing, fill: 'forwards' });
    running.current = animation;
    animation.onfinish = () => {
      if (running.current !== animation) return;
      running.current = undefined;
      if (open) animation.cancel();
      else {
        settled.current = animation;
        keep(false);
      }
    };
  }, [open]);
  if (!present && !open) return id ? <div id={id} hidden /> : null;
  return <div ref={box} className={className} id={id} inert={!open} aria-hidden={!open}>
    {typeof children === 'function' ? children() : children}
  </div>;
}

// A preview already has content on both sides of the toggle. Animate only
// its viewport so line heights and scrollable rows keep their final sizes.
export function usePreview() {
  const [full, set] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const prior = useRef<number>(undefined);
  const active = useRef<Animation>(undefined);
  useLayoutEffect(() => () => active.current?.cancel(), []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || prior.current === undefined) return;
    active.current?.cancel();
    const height = el.getBoundingClientRect().height;
    // Unlike clip, hidden preserves a stable scrollbar gutter mid-animation.
    active.current = el.animate([
      { height: prior.current + 'px', opacity: .75, overflow: 'hidden' },
      { height: height + 'px', opacity: 1, overflow: 'hidden' },
    ], timing);
    prior.current = undefined;
  }, [full]);
  const toggle = () => {
    if (motion()) prior.current = ref.current?.getBoundingClientRect().height;
    set(!full);
  };
  return { full, ref, toggle };
}
