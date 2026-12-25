export type Point = { x: number; y: number };
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const tapSlop = 6;
export const tapDuration = 240;
export const doubleTapDelay = 250;
export const maxPhoneZoom = 5;

// Match the finger's speed at the boundary and slow to a stop at the cap.
function resistance(extra: number, limit: number) {
  const t = Math.min(1, extra / (2 * limit));
  return limit * t * (2 - t);
}

export function pinchScale(raw: number) {
  if (raw < 1) return 1 - resistance(1 - raw, .3);
  if (raw > maxPhoneZoom) return maxPhoneZoom + resistance(raw - maxPhoneZoom, 1);
  return raw;
}

// Keep the same picture detail under the fingers during a pinch or rebound.
export function zoomAt(view: Point & { z: number }, z: number, from: Point, to = from) {
  const ratio = z / view.z;
  return { z, x: to.x - (from.x - view.x) * ratio, y: to.y - (from.y - view.y) * ratio };
}

export function stripGlide(from: number, limit: number, steps: number, velocity: number, idle: number) {
  const step = limit / steps;
  const speed = Math.max(-3, Math.min(3, velocity)) * Math.exp(-idle / 60);
  const projected = from + speed * 155;
  const distance = Math.max(0, Math.min(limit, Math.round(projected / step) * step)) - from;
  const duration = Math.min(500, Math.max(150, 3 * Math.abs(distance) / Math.max(.7, Math.abs(speed))));
  return { distance, duration };
}

// Keep the current frame in screen coordinates, including any pan, zoom and
// downward drag. Only the clipping rectangle changes shape for square tiles.
function returnToTile(dialog: HTMLDialogElement, view: HTMLElement, target: HTMLImageElement) {
  const stage = view.querySelector<HTMLElement>('.photo-stage');
  const image = stage?.querySelector<HTMLImageElement>('.photo-track > img:not([aria-hidden])');
  if (!stage || !image?.naturalWidth || !target.isConnected || !target.naturalWidth) return;
  const tile = target.getBoundingClientRect();
  if (!tile.width || !tile.height || tile.left < -1 || tile.right > innerWidth + 1 ||
      tile.top < 0 || tile.bottom > innerHeight) return;
  for (const parent of [target.closest('.chat-images'), target.closest('.bubbles, .sheet-body')]) {
    const clip = parent?.getBoundingClientRect();
    if (clip && (tile.left < clip.left - 1 || tile.right > clip.right + 1 ||
        tile.top < clip.top - 1 || tile.bottom > clip.bottom + 1)) return;
  }

  const from = image.getBoundingClientRect(), clip = stage.getBoundingClientRect();
  const fit = Math.min(from.width / image.naturalWidth, from.height / image.naturalHeight);
  if (!fit) return;
  const width = image.naturalWidth * fit, height = image.naturalHeight * fit;
  const left = from.left + (from.width - width) / 2, top = from.top + (from.height - height) / 2;
  const cover = getComputedStyle(target).objectFit === 'cover';
  const scale = (cover ? Math.max : Math.min)(tile.width / width, tile.height / height);
  const dx = tile.left - left + (tile.width - width) / 2;
  const dy = tile.top - top + (tile.height - height) / 2;
  const cropX = Math.max(0, (width - tile.width / scale) / 2);
  const cropY = Math.max(0, (height - tile.height / scale) / 2);
  const bounds = dialog.getBoundingClientRect();
  const frame = document.createElement('img');
  frame.src = image.currentSrc || image.src;
  frame.alt = '';
  frame.style.cssText = `position:absolute;pointer-events:none;max-width:none;max-height:none;
    width:${width}px;height:${height}px;left:${left - bounds.left}px;top:${top - bounds.top}px`;
  dialog.append(frame);
  // Fade the background independently so the old image doesn't linger
  // behind the shrinking copy. Keep it until the copy can paint.
  const hideOriginal = () => { stage.style.visibility = 'hidden'; };
  if (frame.complete && frame.naturalWidth) hideOriginal();
  else frame.onload = hideOriginal;
  dialog.dataset.returning = 'true';
  view.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' });
  const trim = [clip.top - top, left + width - clip.right, top + height - clip.bottom, clip.left - left]
    .map(n => Math.max(0, n) + 'px').join(' ');
  return frame.animate([
    { transform: 'none', clipPath: 'inset(' + trim + ' round 0px)', opacity: 1 },
    { opacity: 1, offset: .82 },
    { transform: `translate(${dx}px,${dy}px) scale(${scale})`,
      clipPath: `inset(${cropY}px ${cropX}px round ${10 / scale}px)`, opacity: 0 },
  ], { duration: 260, easing: 'cubic-bezier(.22,.66,.29,1)', fill: 'forwards' });
}

export function dismissPhoto(view: HTMLElement, target: HTMLImageElement | null | undefined, close: () => void) {
  const dialog = view.closest('dialog');
  if (!dialog || dialog.dataset.leaving) return;
  dialog.dataset.leaving = 'true';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const exit = (!reduce && target && returnToTile(dialog, view, target)) || dialog.animate([
    { opacity: 1, transform: 'none' },
    { opacity: 0, transform: reduce ? 'none' : 'translateY(14px) scale(.92)' },
  ], { duration: reduce ? 80 : 180, easing: 'ease-out', fill: 'forwards' });
  exit.onfinish = () => { if (dialog.isConnected) close(); };
}
