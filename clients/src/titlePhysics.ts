// Positions refer to the centre of a 20px pet, in title-bar coordinates.
export type Track = { min: number; max: number; left: number; right: number };
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export const overlaps = (x: number, b: Track) => x > b.left - 10 && x < b.right + 10;
// A resting lane needs room for the whole pet and breathing space on both sides.
// A moving island pushes the pet ahead of it unless that lane has closed.
export function park(x: number, b: Track, previous?: Track) {
  const leftOK = b.left - b.min >= 44, rightOK = b.max - b.right >= 44;
  if (!leftOK && !rightOK) return;
  const left = b.left - 22, right = b.right + 22;
  const at = clamp(x, b.min, b.max);
  if (previous && x >= previous.right && at < right && rightOK) return right;
  if (previous && x <= previous.left && at > left && leftOK) return left;
  if ((leftOK && at <= left) || (rightOK && at >= right)) return at;
  if (previous && b.right > previous.right && rightOK) return right;
  if (previous && b.left < previous.left && leftOK) return left;
  return leftOK && (!rightOK || at - left < right - at) ? left : right;
}

export function motion(x: number) {
  return { x, y: 0, vx: 0, vy: 0, sx: 1, sy: 1, tilt: 0, squeeze: 0, kicks: 0, boost: 0 };
}
type Motion = ReturnType<typeof motion>;
const gravity = 1180;

// Layout motion never enters the collision / fling integrator.
export function sidestep(p: Motion, to: number, start: number) {
  const { x, y } = p;
  Object.assign(p, motion(x), { y });
  return {
    to,
    step(now: number) {
      const t = clamp((now - start) / 230, 0, 1);
      p.x = to + (x - to) * (1 - t) ** 3;
      p.y = t === 1 ? 0 : y * (1 - t) + 4.5 * Math.sin(Math.PI * t);
      return t < 1;
    },
  };
}

export function hop(p: Motion, b: Track, random = Math.random) {
  let direction = random() < 0.5 ? -1 : 1;
  if (p.x - b.min < 45) direction = 1;
  else if (b.max - p.x < 45) direction = -1;
  Object.assign(p, motion(p.x), {
    vx: direction * (176 + random() * 39),
    vy: Math.sqrt(2 * gravity * (4.65 + random() * 1.85)),
    sx: 0.9,
    sy: 1.14,
  });
  return direction;
}

// Sample the pointer, not the clamped anchor. A hold loses flick speed,
// but does not dissipate the energy stored in the stretched tether.
export function grab(e: PointerEvent, x: number, y: number) {
  const startX = e.clientX, startY = e.clientY;
  const samples = [{ t: e.timeStamp, x: startX, y: startY }];
  return {
    id: e.pointerId, x, y, moved: false,
    sample(event: PointerEvent) {
      const {clientX, clientY, timeStamp: t} = event;
      const a = clientX - startX, b = clientY - startY;
      if (Math.hypot(a, b) >= 5) this.moved = true;
      samples.push({ t, x: clientX, y: clientY });
      while (samples.length > 1 && t - samples[0].t > 75) samples.shift();
      const first = samples[0], dt = Math.max(.016, (t - first.t) / 1000);
      return { x: x + a, y: y + b, vx: (clientX - first.x) / dt, vy: (clientY - first.y) / dt };
    },
  };
}

export function elastic(distance: number, limit: number, space = Infinity) {
  if (limit <= 0 || space <= 0) return 0;
  // A physical edge clips the extension without changing the spring.
  return clamp(limit * Math.tanh(.8 * distance / limit), -space, space);
}

// Outside the rail both pulling faster and stretching farther add energy.
// Inside, a flick retains its direction and has no spring component.
export function releaseSpeed(offset: number, speed: number, gain: number, cap: number) {
  const flick = clamp(speed * .92, -cap, cap);
  if (!offset) return flick;
  return -Math.sign(offset) * Math.min(cap, Math.abs(offset) * gain + Math.abs(flick) * .46);
}

export function fling(p: Motion, speed: number, dx = 0, dy = 0, vertical = 0) {
  p.vx = releaseSpeed(dx, speed, 21, 920);
  p.vy = dy ? -releaseSpeed(dy, vertical, 3.4, 140) : Math.min(125, 55 + Math.abs(p.vx) * 0.08);
}

export const pullLimit = 38;

// The hit target stays inside the bar. Only the drawing can cross a stop.
export function pull(x: number, y: number, b: Track, top = 0) {
  const center = clamp(x, b.min, b.max);
  return { center, dx: elastic(x - center, pullLimit), dy: elastic(y, pullLimit, y < 0 ? top + 10 : Infinity) };
}

export function rebound(seconds: number) {
  return seconds >= .4 ? 0 : Math.exp(-14 * seconds) * Math.cos(21 * seconds);
}

// Only displayed frames advance the desktop pet. Learn the display cadence
// from regular frames, never turn a main-thread stall into a burst of speed.
export function flightClock(start: number) {
  let last = start, period = 1000 / 60;
  return (now: number) => {
    const elapsed = Math.max(0, now - last);
    last = Math.max(last, now);
    if (elapsed >= 4 && elapsed <= 34) period += (elapsed - period) * .2;
    return Math.min(elapsed, period * 1.25, 32) / 1000;
  };
}

// Subdivide long frames so the contact tests and click height are refresh-rate independent.
export function advance(p: Motion, b: Track, elapsed: number, kick: (dir: number) => void,
  strike?: (axis: 'x' | 'y', sign: number) => void) {
  const steps = Math.max(1, Math.ceil(elapsed * 120));
  const dt = elapsed / steps;
  for (let i = 0; i < steps; i++) {
    p.squeeze = Math.max(0, p.squeeze - dt);
    const ground = Math.abs(p.vx) < 240 ? 0.895 : 0.964;
    p.vx *= (p.boost ? 0.994 : p.y > 0.5 ? 0.986 : ground) ** (dt * 60);
    p.x += p.vx * dt;
    if (p.y > 0 || p.vy > 0) {
      p.y += (p.vy - (gravity * dt) / 2) * dt;
      p.vy -= gravity * dt;
      if (p.y > 7.5) {
        p.y = 7.5;
        if (!p.boost) {
          p.sx = 1.15;
          p.sy = 0.85;
          strike?.('y', -1);
        }
        p.vy = Math.min(0, p.vy);
      }
      if (p.y <= 0) {
        p.y = 0;
        p.vy = p.vy < -80 ? -p.vy * 0.32 : 0;
        if (p.vy && !p.boost) {
          strike?.('y', 1);
          p.sx = 1.15;
          p.sy = 0.85;
        }
      }
    }
    // Re-arm as soon as the wall sends the pet back. A timed lockout lets
    // short returns coast to a stop over the lettering. Only the outbound
    // and return passes add energy, even if both ends are very close.
    if (!p.boost && p.kicks < 2 && overlaps(p.x, b)) {
      const dir =
        b.left - 16 < b.min
          ? 1
          : b.right + 16 > b.max
            ? -1
            : Math.abs(p.vx) > 22
              ? Math.sign(p.vx)
              : p.x < (b.left + b.right) / 2
                ? -1
                : 1;
      p.boost = dir;
      p.kicks++;
      p.squeeze = 0.42;
      p.vx = dir * clamp(Math.abs(p.vx) * 2.15 + 540, 760, 1080);
      p.vy = Math.max(p.vy, 75);
      p.sx = 1.42;
      p.sy = 0.72;
      kick(dir);
    } else if (p.boost) {
      const ease = 1 - 0.75 ** (dt * 60);
      p.sx += (1.36 - p.sx) * ease;
      p.sy += (0.76 - p.sy) * ease;
    } else if (overlaps(p.x, b)) {
      // On a third contact, cushion the pet on the side it came from.
      if ((p.x < b.left && p.vx > 0) || (p.x > b.right && p.vx < 0)) p.vx *= -0.18;
    }
    if (p.boost && (p.boost > 0 ? p.x > b.right + 18 : p.x < b.left - 18)) {
      p.boost = 0;
      p.squeeze = Math.max(0.24, p.squeeze);
    }
    if (p.x < b.min || p.x > b.max) {
      p.x = clamp(p.x, b.min, b.max);
      if (Math.abs(p.vx) > 140) p.squeeze = Math.max(0.24, p.squeeze);
      if (Math.abs(p.vx) > 40) {
        strike?.('x', Math.sign(p.vx));
        p.vx *= -0.52;
        p.vy = Math.max(p.vy, 95);
        p.sx = 0.76;
        p.sy = 1.2;
      } else p.vx = 0;
      p.boost = 0;
    }
    if (!p.boost) {
      p.sx += (1 - p.sx) * dt * 14;
      p.sy += (1 - p.sy) * dt * 14;
    }
    p.tilt += (clamp(p.vx * 0.028, -22, 22) - p.tilt) * dt * 16;
  }
  if (Math.abs(p.vx) >= 8 || p.y || p.vy || Math.abs(p.sx - 1) >= 0.015 || p.squeeze) return true;
  const safe = park(p.x, b);
  if (safe !== undefined && Math.abs(safe - p.x) > 0.1) {
    // A second hop can overshoot a narrow parking gap and bounce forever.
    // Ease out of the hit area without injecting any more energy.
    p.x += (safe - p.x) * Math.min(1, elapsed * 16);
    p.vx = 0;
    return true;
  }
  Object.assign(p, motion(safe ?? p.x));
  return false;
}
