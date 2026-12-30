import { useId, useEffect, useRef, type RefObject } from 'react';
import { impact, clearImpacts } from './petImpact.ts';
import { tr } from './locale.ts';
import { advance, clamp, fling, hop, motion, overlaps, park, pull, rebound, sidestep, type Track } from './titlePhysics.ts';

type Props = {
  bar: RefObject<HTMLDivElement | null>;
  island: RefObject<HTMLDivElement | null>;
};

const body = 'M9 57C8 33 25 18 50 18C75 18 92 33 91 57C90 82 72 91 50 91C28 91 10 82 9 57Z';

export function PetBody() {
  const uid = useId();
  return (
    <svg className="pet-body" width="18" height="18" viewBox="-4 -4 108 108" aria-hidden="true">
      <defs>
        <radialGradient id={uid} cx=".34" cy=".24" r=".78">
          <stop stopColor="#fff" stopOpacity=".56" />
          <stop offset="55%" stopColor="var(--pet-color)" stopOpacity=".1" />
          <stop offset="100%" stopColor="#191330" stopOpacity=".28" />
        </radialGradient>
      </defs>
      <path d={body} fill="var(--pet-color)" />
      <path d={body} fill={`url(#${uid})`} />
      <g className="eyes-open">
        <circle cx="35" cy="50" r="15" fill="#fffefb" />
        <circle cx="65" cy="49" r="14.5" fill="#fffefb" />
        <g className="pet-pupils">
          <circle cx="35" cy="50" r="7.2" fill="#221d38" />
          <circle cx="32.6" cy="47.4" r="2.6" fill="#fff" />
          <circle cx="65" cy="49" r="7.2" fill="#221d38" />
          <circle cx="62.6" cy="46.4" r="2.6" fill="#fff" />
        </g>
      </g>
      <g className="eyes-sleep">
        <ellipse cx="20" cy="61" rx="5.2" ry="3" fill="#ffb3c6" opacity=".48" />
        <ellipse cx="80" cy="61" rx="5.2" ry="3" fill="#ffb3c6" opacity=".48" />
        <path
          d="M19 52 Q30 59 41 52 M59 52 Q70 59 81 52"
          fill="none"
          stroke="#1e1936"
          strokeWidth="5.4"
          strokeLinecap="round"
        />
      </g>
      <path
        className="eyes-squeeze"
        d="M20 42 L37 52 L20 62 M80 42 L63 52 L80 62"
        fill="none"
        stroke="#1e1936"
        strokeWidth="5.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TitlePet({ bar, island }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const wide = matchMedia('(min-width: 980px)');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let stop: (() => number) | undefined;
    function mount() {
      const position = stop?.();
      stop =
        wide.matches && !document.hidden
          ? attach(ref.current!, bar.current!, island.current!, reduced.matches, position)
          : undefined;
    }
    mount();
    wide.addEventListener('change', mount);
    reduced.addEventListener('change', mount);
    document.addEventListener('visibilitychange', mount);
    return () => {
      stop?.();
      wide.removeEventListener('change', mount);
      reduced.removeEventListener('change', mount);
      document.removeEventListener('visibilitychange', mount);
    };
  }, [bar, island]);
  return (
    <div className="pet-lane">
      <button
        type="button"
        ref={ref}
        className="title-pet"
        aria-label={tr('顶栏陪伴小宠')}
        aria-description={tr('点一下唤醒，拖动后松手甩出')}
        data-hint=""
      >
        <span className="pet-trail" />
        <svg className="pet-tether" width="20" height="20" aria-hidden="true">
          <path fill="var(--pet-color)" />
        </svg>
        <PetBody />
        <span className="pet-zzz" aria-hidden="true">
          zZz
        </span>
        <span className="pet-pop" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 16 16" fill="#f472b6">
            <path d="M8 14.2s-5.7-3.6-7.1-6.9C-.1 4.9 1.3 2 4.1 2c1.7 0 3 .9 3.9 2.2C8.9 2.9 10.2 2 11.9 2c2.8 0 4.2 2.9 3.2 5.3C13.7 10.6 8 14.2 8 14.2Z" />
          </svg>
          <svg width="10" height="10" viewBox="0 0 16 16" fill="var(--accent)">
            <path d="M9.4 1.2 2.8 9h4.6l-1 5.8L13.2 7H8.6l.8-5.8Z" />
          </svg>
        </span>
      </button>
    </div>
  );
}

// Keep animation and pointer samples local to the title bar, outside React updates.
function attach(
  pet: HTMLButtonElement,
  bar: HTMLElement,
  island: HTMLElement,
  reduced: boolean,
  position?: number,
) {
  const body = pet.querySelector<SVGElement>('.pet-body')!;
  const lane = pet.parentElement!;
  const tether = pet.querySelector<SVGPathElement>('.pet-tether path')!;
  const pupils = pet.querySelector<SVGGElement>('.pet-pupils')!;
  const pop = pet.querySelector<HTMLElement>('.pet-pop')!;
  const pin = bar.querySelector<HTMLElement>('.window-pin')!;
  const relay = bar.querySelector<HTMLElement>('.corner-compact')!;
  const center = island.parentElement!;
  const workspace = bar.parentElement!;
  const p = motion(0);
  let bounds: Track,
    target: Track | undefined,
    avoid: ReturnType<typeof sidestep> | undefined,
    origin = 0,
    top = 0,
    frame = 0,
    gaze = 0,
    nap = 0,
    last = 0;
  let mouse: { x: number; y: number } | undefined;
  let drag:
    | { id: number; start: number; startY: number; x: number; moved: boolean; samples: { t: number; x: number }[] }
    | undefined;
  let dx = 0, dy = 0, lastHit = -Infinity;
  let snap: { dx: number; dy: number; start: number } | undefined;
  let flash: Animation | undefined, kick: Animation | undefined;

  function look() {
    gaze = 0;
    if (!mouse) return;
    const dx = mouse.x - origin - p.x,
      dy = mouse.y - (top + 21) + p.y;
    const ratio = 5.4 / Math.max(35, Math.hypot(dx, dy));
    pupils.style.transform = 'translate(' + dx * ratio + 'px,' + dy * ratio + 'px)';
  }
  function strike(axis: 'x' | 'y', sign: number) {
    const now = performance.now();
    if (now - lastHit < 90) return;
    lastHit = now;
    impact(lane, p.x + (axis === 'x' ? sign * 7 : 0), 21 - p.y + (axis === 'y' ? sign * 7 : 0), 7, axis, sign);
  }
  function paint() {
    pet.style.transform = 'translate(' + (p.x - 10) + 'px,' + -p.y + 'px)';
    const length = Math.hypot(dx, dy);
    const stretch = Math.min(.46, length * .038);
    const pose = 'rotate(' + p.tilt + 'deg) scale(' + p.sx + ',' + p.sy + ')';
    pet.toggleAttribute('data-pulled', length > .1);
    if (length > .1) {
      const angle = Math.atan2(dy, dx);
      body.style.transform = 'translate(' + dx + 'px,' + dy + 'px) rotate(' + angle + 'rad) scale(' +
        (1 + stretch) + ',' + (1 - stretch * .44) + ') rotate(' + -angle + 'rad) ' + pose;
      tether.setAttribute('transform', 'translate(10 10) rotate(' + angle * 180 / Math.PI + ')');
      tether.setAttribute('d', 'M0 -4 Q' + length / 2 + ' -.4 ' + length + ' -4 V4 Q' + length / 2 +
        ' .4 0 4 A4 4 0 0 1 0 -4');
    } else body.style.transform = pose;
    pet.toggleAttribute('data-avoiding', !!avoid);
    pet.toggleAttribute('data-crossing', !avoid && (!!p.boost || (!drag && overlaps(p.x, bounds))));
    pet.toggleAttribute('data-squeeze', !!(p.squeeze || p.boost || stretch > .24));
    pet.toggleAttribute(
      'data-flip-zzz',
      p.x > bounds.max - 12 || (p.x < bounds.left && bounds.left - p.x < 26),
    );
    if (mouse && !gaze) look();
  }
  function measure() {
    const base = bar.getBoundingClientRect();
    const rect = island.getBoundingClientRect();
    origin = base.left;
    top = base.top;
    const left = rect.left - origin,
      right = rect.right - origin;
    const min = Number(getComputedStyle(relay).opacity) > 0
      ? relay.getBoundingClientRect().right - origin + 16 : 24;
    const max = pin.getBoundingClientRect().left - origin - 14;
    bounds = { min, max, left, right };
    if (drag) return;
    const previous = target;
    target = bounds;
    // Plan once for the destination, not for each intermediate grid width.
    // After the transition the actual painted edges are authoritative again.
    if (workspace.getAnimations().length || center.getAnimations().length) {
      const column = (side: string) => parseFloat(workspace.style.getPropertyValue('--' + side));
      const width = workspace.clientWidth - column('left');
      const work = workspace.classList.contains('expanded') ? 0 : column('right');
      const endMax = max + width - base.width;
      const safeEdge = parseFloat(getComputedStyle(bar).getPropertyValue('--relay-safe'));
      const endLeft = clamp((width - work - rect.width) / 2, safeEdge, endMax + 4 - rect.width);
      target = { min: Math.max(24, safeEdge + 6), max: endMax, left: endLeft, right: endLeft + rect.width };
    }
    const start = previous ? (avoid?.to ?? p.x) : (position ?? right + (max - right) * 0.48);
    const safe = park(start, target, previous);
    pet.hidden = safe === undefined;
    if (safe === undefined) {
      cancelAnimationFrame(frame);
      frame = 0;
      avoid = snap = undefined;
      dx = dy = 0;
      Object.assign(p, motion(p.x));
      sleep();
      return;
    }
    if (!previous || reduced) {
      p.x = safe;
    } else if (Math.abs(safe - start) > .1) {
      cancelAnimationFrame(frame);
      snap = undefined;
      dx = dy = 0;
      avoid = sidestep(p, safe, performance.now());
      frame = requestAnimationFrame(step);
    }
    paint();
  }
  function onTransition(e: TransitionEvent) {
    if ((e.target === workspace && e.propertyName === 'grid-template-columns') ||
        (e.target === center && e.propertyName === 'transform')) measure();
  }
  function sleep() {
    window.clearTimeout(nap);
    cancelAnimationFrame(gaze);
    gaze = 0;
    window.removeEventListener('pointermove', move);
    pet.removeAttribute('data-awake');
    mouse = undefined;
    pupils.style.transform = '';
  }
  function wake() {
    clearTimeout(nap);
    pet.setAttribute('data-awake', '');
    if (!reduced) window.addEventListener('pointermove', move, { passive: true });
  }
  function settle() {
    clearTimeout(nap);
    nap = window.setTimeout(sleep, 5500);
  }
  function show(kind: 'heart' | 'bolt', dir: number) {
    pop.dataset.kind = kind;
    pop.toggleAttribute('data-left', dir > 0);
    flash?.cancel();
    flash = pop.animate(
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
  function boost(dir: number) {
    strike('x', dir);
    kick?.cancel();
    kick = island.firstElementChild!.animate(
      [
        { transform: 'none' },
        {
          transform: 'translateX(' + dir * 3 + 'px) scale(1.045,.96)',
          boxShadow: '0 0 12px -2px var(--accent)',
          borderColor: 'var(--accent)',
          offset: 0.35,
        },
        { transform: 'none' },
      ],
      { duration: 220, easing: 'cubic-bezier(.2,.9,.2,1)' },
    );
    show('bolt', dir);
  }
  function step(now: number) {
    if (avoid) {
      if (!avoid.step(now)) {
        avoid = undefined;
        frame = 0;
        if (pet.hasAttribute('data-awake')) settle();
      } else frame = requestAnimationFrame(step);
      paint();
      return;
    }
    if (snap) {
      const t = Math.max(0, now - snap.start) / 1000;
      const k = rebound(t);
      dx = snap.dx * k;
      dy = snap.dy * k;
      if (t >= .4) snap = undefined;
    }
    const more = advance(p, bounds, clamp((now - last) / 1000, 0.001, 0.032), boost, strike) || !!snap;
    last = now;
    paint();
    frame = more ? requestAnimationFrame(step) : 0;
    if (!more) settle();
  }
  function launch() {
    last = performance.now();
    paint();
    frame = requestAnimationFrame(step);
  }
  function click() {
    avoid = snap = undefined;
    dx = dy = 0;
    wake();
    if (reduced) {
      show('heart', -1);
      settle();
    } else {
      cancelAnimationFrame(frame);
      show('heart', hop(p, bounds));
      launch();
    }
  }
  function down(e: PointerEvent) {
    if (reduced || e.button !== 0 || drag || avoid) return;
    e.preventDefault();
    pet.setPointerCapture(e.pointerId);
    cancelAnimationFrame(frame);
    frame = 0;
    wake();
    mouse = { x: e.clientX, y: e.clientY };
    snap = undefined;
    dx = dy = 0;
    drag = { id: e.pointerId, start: e.clientX, startY: e.clientY, x: p.x, moved: false, samples: [{ t: e.timeStamp, x: p.x }] };
    Object.assign(p, motion(p.x), { y: 2.5, sx: 1.08, sy: 1.08 });
    pet.setAttribute('data-held', '');
    paint();
  }
  function sample(e: PointerEvent) {
    if (!drag) return 0;
    const x = e.clientX - drag.start, y = e.clientY - drag.startY;
    if (Math.hypot(x, y) >= 5) drag.moved = true;
    const next = pull(drag.x + x, y, bounds);
    p.x = next.center;
    if (next.dx && !dx) strike('x', Math.sign(next.dx));
    if (Math.abs(next.dy) >= 6 && Math.abs(dy) < 6) strike('y', Math.sign(next.dy));
    dx = next.dx;
    dy = next.dy;
    const samples = drag.samples;
    samples.push({ t: e.timeStamp, x: p.x });
    while (samples.length > 1 && e.timeStamp - samples[0].t > 75) samples.shift();
    return (p.x - samples[0].x) / Math.max(0.016, (e.timeStamp - samples[0].t) / 1000);
  }
  function move(e: PointerEvent) {
    mouse = { x: e.clientX, y: e.clientY };
    if (drag?.id === e.pointerId) {
      p.tilt = clamp(sample(e) * 0.025, -20, 20);
      paint();
    } else if (!gaze && !frame) gaze = requestAnimationFrame(look);
  }
  function release(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return;
    const speed = e.type === 'pointerup' ? sample(e) : 0;
    const tap = !drag.moved && e.type === 'pointerup';
    if (tap) p.x = drag.x;
    drag = undefined;
    pet.removeAttribute('data-held');
    if (tap) return click();
    if (dx || dy) snap = { dx, dy, start: performance.now() };
    fling(p, speed);
    launch();
  }
  function activate(e: MouseEvent) {
    if (reduced || !e.detail) click();
  }
  const observer = new ResizeObserver(measure);
  for (const el of [bar, island, relay, workspace.querySelector('.stage')!]) observer.observe(el);
  // Both the grid and the transform transitions bubble here.
  workspace.addEventListener('transitionrun', onTransition);
  workspace.addEventListener('transitionend', onTransition);
  measure();
  pet.addEventListener('pointerdown', down);
  pet.addEventListener('pointerup', release);
  pet.addEventListener('pointercancel', release);
  pet.addEventListener('lostpointercapture', release);
  pet.addEventListener('click', activate);
  return () => {
    observer.disconnect();
    workspace.removeEventListener('transitionrun', onTransition);
    workspace.removeEventListener('transitionend', onTransition);
    pet.removeEventListener('pointerdown', down);
    pet.removeEventListener('pointerup', release);
    pet.removeEventListener('pointercancel', release);
    pet.removeEventListener('lostpointercapture', release);
    pet.removeEventListener('click', activate);
    if (drag && pet.hasPointerCapture(drag.id)) pet.releasePointerCapture(drag.id);
    pet.removeAttribute('data-held');
    pet.removeAttribute('data-avoiding');
    pet.removeAttribute('data-pulled');
    clearImpacts(lane);
    cancelAnimationFrame(frame);
    flash?.cancel();
    kick?.cancel();
    sleep();
    return p.x;
  };
}
