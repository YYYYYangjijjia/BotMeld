// Measure the icons and the unwrapped labels separately. Adding back the
// current label widths makes the result independent of the previous frame.
export function fitComposer(row: HTMLDivElement | null) {
  if (!row) return;
  const fill = row.querySelector('.fill')!;
  const send = row.querySelector('.send')!;
  const fit = () => {
    const bounds = row.getBoundingClientRect();
    if (!bounds.width) return;
    let room = bounds.right - send.getBoundingClientRect().right + fill.getBoundingClientRect().width;
    // Allocate in priority order. The model is the first detail to fold.
    const parts = ['recipient', 'provider', 'context', 'model'].flatMap(key => {
      const el = row.querySelector<HTMLElement>(`[data-detail="${key}"]`);
      if (!el) return [];
      room += el.getBoundingClientRect().width;
      // The audience switch scales on entry. Measure the unscaled text.
      const label = el.firstElementChild as HTMLElement;
      return [{ el, width: key === 'recipient' ? label.offsetWidth : label.getBoundingClientRect().width }];
    });
    for (const { el, width } of parts) {
      // Keep a small dead band when reversing. A fast drag may overtake
      // the fade, so cap each slot to the actual space left for this frame.
      const expand = room >= width + (el.hasAttribute('data-shown') ? 2 : 6);
      el.toggleAttribute('data-shown', expand);
      el.toggleAttribute('data-clipped', room < width - 4);
      el.style.width = expand ? width + 'px' : '0px';
      el.style.maxWidth = Math.max(0, room) + 'px';
      room -= width;
    }
  };
  fit();
  const size = new ResizeObserver(fit);
  size.observe(row);
  const changes = new MutationObserver(fit);
  changes.observe(row, { childList: true, characterData: true, subtree: true });
  return () => {
    size.disconnect();
    changes.disconnect();
  };
}
