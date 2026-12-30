// The host is positioned in the same coordinate space as the contact point.
// Only decorative nodes move outside the lane. They never capture input.
export function impact(host: HTMLElement, x: number, y: number, radius: number, axis: 'x' | 'y', sign: number) {
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const a = axis === 'x' ? sign : 0;
  const b = axis === 'y' ? sign : 0;
  function emit(kind: 'edge' | 'ring' | 'star', styles: Partial<CSSStyleDeclaration>, dx: number, dy: number, ms: number) {
    const el = document.createElement('span');
    el.className = 'pet-impact ' + kind;
    el.setAttribute('aria-hidden', 'true');
    if (kind === 'star') el.textContent = '✦';
    Object.assign(el.style, {
      position: 'absolute', pointerEvents: 'none', userSelect: 'none', left: x + 'px', top: y + 'px',
      borderRadius: '50%', lineHeight: '1', opacity: '0', ...styles,
    });
    host.append(el);
    const animation = el.animate([
      { transform:'translate(-50%,-50%) scale(.2)', opacity: .45 },
      { offset:.18, opacity:.95 },
      { transform:'translate(-50%,-50%) translate(' + dx + 'px,' + dy + 'px) scale(1.12) rotate(' +
          (kind === 'star' ? 68 : 0) + 'deg)', opacity:0 },
    ], {duration:ms,easing:'ease-out'});
    animation.onfinish = animation.oncancel = () => el.remove();
  }
  const r = radius;
  emit('edge', {width:(a ? 3 : r * 1.4) + 'px', height:(b ? 3 : r * 1.4) + 'px', background:'var(--pet-color)'},0,0,220);
  emit('ring', {width:r * 2.5 + 'px', height:r * 2.5 + 'px', border:'1.5px solid var(--pet-color)'},0,0,370);
  for (let i = -2; i <= 2; i++) {
    const t = i * .69, distance = (i % 2 ? 1.55 : 2.35) * r;
    emit('star', {fontSize:r * .45 + 7 + 'px', color:i % 2 ? 'var(--accent)' : 'var(--warn, #ffaa24)'},
      (-a * Math.cos(t) - b * Math.sin(t)) * distance, (-b * Math.cos(t) + a * Math.sin(t)) * distance, 430);
  }
}

export function clearImpacts(host: HTMLElement) {
  for (const el of host.querySelectorAll(':scope > .pet-impact')) {
    for (const animation of el.getAnimations()) animation.cancel();
    el.remove();
  }
}

export function petFlash(pop: HTMLElement, reduced: boolean) {
  return pop.animate(
    reduced
      ? [{ opacity: 1 }, { opacity: 1 }, { opacity: 0 }]
      : [
          { opacity: 0, transform: 'translateY(3px) scale(.55)' },
          { opacity: 1, transform: 'translateY(-1px) scale(1.12)', offset: 0.2 },
          { opacity: 1, transform: 'translateY(-3px)', offset: 0.72 },
          { opacity: 0, transform: 'translateY(-4px) scale(.92)' },
        ],
    820,
  );
}
