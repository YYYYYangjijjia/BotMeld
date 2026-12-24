// One hint for the whole client, including buttons mounted later in a dialog.
// The accessible name stays stable when a more detailed description is shown.
const selector = '[data-hint], button[aria-description], button.icon[aria-label]';

export function installHints() {
  const tip = document.createElement('div');
  tip.className = 'app-hint';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  let anchor: HTMLElement | undefined;
  let timer: number | undefined;
  let last = -Infinity;
  const changes = new MutationObserver(hide);

  function hide() {
    if (!anchor) return;
    window.clearTimeout(timer);
    anchor = undefined;
    changes.disconnect();
    if (tip.isConnected) {
      last = performance.now();
      tip.remove();
    }
  }
  function show() {
    if (!anchor?.isConnected || !anchor.getClientRects().length) return hide();
    const text = anchor.dataset.hint ?? anchor.getAttribute('aria-description') ?? anchor.getAttribute('aria-label');
    if (!text) return hide();
    changes.observe(anchor, { attributes: true, attributeFilter: ['aria-description', 'aria-label', 'data-hint'] });
    tip.textContent = text;
    const rect = anchor.getBoundingClientRect();
    const row = anchor.closest('.composer-buttons')?.getBoundingClientRect();
    const left = Math.max(8, row?.left ?? 0);
    const right = Math.min(innerWidth - 8, row?.right ?? innerWidth);
    tip.style.maxWidth = Math.min(380, right - left) + 'px';
    // Render in the active top layer, outside clipped or scrolling controls.
    (anchor.closest('dialog[open]') ?? document.body).append(tip);
    tip.showPopover?.();
    const { width, height } = tip.getBoundingClientRect();
    tip.style.left = Math.max(left, Math.min(right - width, rect.left + (rect.width - width) / 2)) + 'px';
    const above = rect.top - height - 7;
    tip.style.top = (above >= 8 ? above : Math.min(innerHeight - height - 8, rect.bottom + 7)) + 'px';
  }
  function enter(event: PointerEvent | FocusEvent) {
    if (event instanceof PointerEvent && (event.pointerType === 'touch' || event.buttons)) return;
    const target = event.target instanceof Element && event.target.closest<HTMLElement>(selector);
    if (!target || target === anchor || (event.type === 'focusin' && !target.matches(':focus-visible'))) return;
    hide();
    anchor = target;
    if (event.type === 'focusin') show();
    else timer = window.setTimeout(show, performance.now() - last < 350 ? 60 : 280);
  }
  function leave(event: PointerEvent) {
    if (anchor && (!(event.relatedTarget instanceof Node) || !anchor.contains(event.relatedTarget))) hide();
  }
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  document.addEventListener('pointerover', enter, options);
  document.addEventListener('pointerout', leave, options);
  document.addEventListener('focusin', enter, options);
  document.addEventListener('focusout', hide, options);
  document.addEventListener('pointerdown', hide, options);
  document.addEventListener('keydown', hide, options);
  document.addEventListener('scroll', e => {
    if (anchor && e.target instanceof Node && e.target.contains(anchor)) hide();
  }, options);
  window.addEventListener('blur', hide, options);
  window.addEventListener('resize', hide, options);
  return () => {
    hide();
    controller.abort();
  };
}
