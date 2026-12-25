export function paletteRail(row: HTMLElement, panel: HTMLElement) {
  return loopRail(row, panel, width => width < 150 ? 3 : 5, true);
}

// Keep one button per item for keyboard and screen readers. The caller
// reserves at least one extra item so buttons can wrap fully offscreen.
export function loopRail(row: HTMLElement, panel: HTMLElement, visibleSlots: (width: number) => number,
  centerSelection = false) {
  const buttons = Array.from(row.querySelectorAll('button'));
  const n = buttons.length;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0, step = 1, slots = 5, start = 0, target = 0, frame = 0;
  const wrap = (value: number) => ((value % n) + n) % n;
  const middle = () => (slots - 1) / 2;
  let drag: { id: number; x: number; start: number; moved: boolean } | undefined;

  function paint(value: number) {
    start = value;
    for (let i = 0; i < n; i++) {
      const slot = wrap(i - start + 1) - 1;
      buttons[i]!.style.transform = 'translateX(' + slot * step + 'px)';
    }
  }
  function move(value: number, animate = true) {
    cancelAnimationFrame(frame);
    target = value;
    if (!animate || reduced.matches) return paint(value);
    const from = start, time = performance.now();
    function tick(now: number) {
      const t = Math.min(1, Math.max(0, now - time) / 180);
      paint(target + (from - target) * (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }
  function fit() {
    const next = row.clientWidth;
    if (!next || next === width) return;
    // The initial observer notification can follow a keyboard focus change.
    // Only the first layout uses selection. Resizing retains the viewed slot.
    const center = width ? target + middle() : buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true');
    width = next;
    slots = visibleSlots(width);
    step = width / slots;
    row.style.setProperty('--step', step + 'px');
    move(centerSelection ? center - middle() : target, false);
  }
  function center(index: number) {
    const delta = wrap(index - start - middle() + n / 2) - n / 2;
    move(Math.round(start + delta));
  }
  function advance(direction: number, focus = false) {
    move(Math.round(target) + direction);
    if (focus) buttons[wrap(target + Math.floor(middle()))]!.focus({ preventScroll: true });
  }
  let travel = 0, lastWheel = 0;
  function wheel(e: WheelEvent) {
    if (e.ctrlKey) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!delta) return;
    e.preventDefault();
    // A trackpad gesture delivers many small deltas per detent.
    if (e.timeStamp - lastWheel > 150 || travel * delta < 0) travel = 0;
    lastWheel = e.timeStamp;
    travel += e.deltaMode === 0 ? delta : delta * step;
    if (Math.abs(travel) < step * 0.65) return;
    travel = 0;
    advance(Math.sign(delta));
  }
  function down(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, start, moved: false };
  }
  function slide(e: PointerEvent) {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = drag.x - e.clientX;
    if (!drag.moved) {
      if (Math.abs(dx) < 5) return;
      row.setPointerCapture(e.pointerId);
      drag.moved = true;
    }
    move(drag.start + dx / step, false);
  }
  function release(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return;
    if (drag.moved) move(Math.round(start));
    drag = undefined;
  }
  function reveal(e: FocusEvent) {
    const i = buttons.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    if (!drag && wrap(i - target) >= slots) move(i - Math.floor(middle()), false);
  }
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(row);
  panel.addEventListener('wheel', wheel, { passive: false });
  row.addEventListener('pointerdown', down);
  row.addEventListener('pointermove', slide);
  row.addEventListener('pointerup', release);
  row.addEventListener('pointercancel', release);
  row.addEventListener('focusin', reveal);
  return {
    advance,
    center,
    destroy() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      panel.removeEventListener('wheel', wheel);
      row.removeEventListener('pointerdown', down);
      row.removeEventListener('pointermove', slide);
      row.removeEventListener('pointerup', release);
      row.removeEventListener('pointercancel', release);
      row.removeEventListener('focusin', reveal);
    },
  };
}
