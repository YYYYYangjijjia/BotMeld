import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, elastic, flightClock, fling, grab, hop, motion, overlaps, park, pull, rebound, sidestep, type Track } from '../src/titlePhysics.ts';

const track = { min: 24, max: 980, left: 315, right: 475 };
test('layout shifts preserve clear resting places, push ahead or evacuate a closing lane', () => {
  const shifted = { ...track, left: 455, right: 615 };
  assert.equal(park(100, shifted, track), 100);
  assert.equal(park(800, shifted, track), 800);
  assert.equal(park(505, shifted, track), 637);
  assert.equal(park(420, track, shifted), 293);
  assert.equal(park(505, { ...shifted, max: 658 }, track), 433);
  assert.equal(park(290, { ...track, min: 272 }), 497);
  assert.equal(park(290, { ...track, min: 271 }), 290);
  assert.equal(park(290, { ...track, min: 272, max: 518 }), undefined);
  for (const b of [track, shifted]) {
    for (let x = 0; x <= 1000; x += 2) {
      const next = park(x, b, b === track ? shifted : track)!;
      assert.ok(next >= b.min && next <= b.max && !overlaps(next, b));
      assert.equal(park(next, b), next);
    }
  }
});

test('layout sidesteps last 230 ms, reverse continuously and never arm a fling', () => {
  const p = {...motion(300), boost:1, squeeze:.4, vx:500};
  const slide = sidestep(p, 510, 0);
  assert.ok(slide.step(0));
  assert.deepEqual(p, motion(300));
  assert.ok(slide.step(115));
  assert.ok(p.x > 300 && p.x < 510 && p.y === 4.5);
  const pos = { ...p };
  const back = sidestep(p, 250, 115);
  back.step(115);
  assert.deepEqual(p, pos);
  for (let t = 116; t < 345; t++) {
    assert.ok(back.step(t));
    assert.equal(p.boost, 0);
    assert.equal(p.squeeze, 0);
  }
  assert.equal(back.step(345), false);
  assert.deepEqual(p, motion(250));
});

function run(p: ReturnType<typeof motion>, b: Track, fps = 60) {
  let kicks = 0,
    height = 0,
    squeezed = false,
    stretched = false;
  for (let i = 0; i < fps * 6; i++) {
    const more = advance(p, b, 1 / fps, () => kicks++);
    assert.ok(p.x >= b.min && p.x <= b.max);
    height = Math.max(height, p.y);
    squeezed ||= !!p.squeeze;
    stretched ||= p.sx > 1.25;
    if (!more) {
      assert.equal(overlaps(p.x, b), false);
      assert.deepEqual(p, motion(p.x));
      return { kicks, height, squeezed, stretched };
    }
  }
  assert.fail('did not settle at ' + JSON.stringify({ p, b, kicks }));
}

test('an unobstructed click is a short slide and a 4.5–6.5 px hop across refresh rates', () => {
  for (const fps of [32, 60, 90, 120, 144])
    for (const r of [0, 0.5, 1]) {
      const p = motion(685);
      hop(p, track, () => r);
      const { kicks, height } = run(p, track, fps);
      const slide = Math.abs(p.x - 685);
      assert.ok(slide >= 45 && slide <= 80, String(slide));
      assert.ok(height >= 4.5 && height <= 6.5, String(height));
      assert.equal(kicks, 0);
    }
});

test('the island kicks across in either direction, the walls bounce and the face relaxes', () => {
  for (const dir of [-1, 1]) {
    const p = motion(dir < 0 ? track.right + 28 : track.left - 28);
    fling(p, dir * 480);
    const result = run(p, track);
    assert.equal(result.kicks, 1);
    assert.ok(result.squeezed && result.stretched);
    assert.ok(dir < 0 ? p.x < track.left : p.x > track.right);
    const wall = motion(dir < 0 ? track.min + 1 : track.max - 1);
    fling(wall, dir * 1000);
    const hits: [string, number][] = [];
    advance(wall, track, 0.02, () => assert.fail('unexpected island boost'), (axis, sign) => hits.push([axis, sign]));
    assert.deepEqual(hits, [['x',dir]]);
    assert.ok(wall.vx * dir < 0 && wall.squeeze);
  }
});

test('a short wall return immediately kicks back through the island without stalling over text', () => {
  for (const fps of [30, 60, 120, 144]) {
    for (const b of [
      { min: 172, max: 1237, left: 221, right: 445 },
      { min: 24, max: 354, left: 86, right: 310 },
    ]) {
      const p = motion(b.right + 20);
      fling(p, -900);
      const kicks: number[] = [];
      let i = 0;
      for (; i < 3 * fps; i++) {
        if (!advance(p, b, 1 / fps, dir => kicks.push(dir))) break;
        if (p.x >= b.left && p.x <= b.right) {
          assert.ok(p.boost && p.squeeze && p.sx > 1.3 && Math.abs(p.vx) > 650);
        }
        if (kicks.length === 2 && i / fps > 0.9) assert.ok(p.x > b.right);
      }
      assert.deepEqual(kicks, [-1, 1]);
      assert.ok(i < 3 * fps && p.x > b.right && !overlaps(p.x, b));
    }
  }
});

test('resizing and dropping onto an asymmetric island never strand the pet or loop', () => {
  assert.equal(park(110, { min: 100, max: 124, left: 86, right: 130 }), undefined);
  for (const b of [
    track,
    { ...track, min: 182, left: 160, right: 285 },
    { ...track, max: 479 },
    { min: 24, max: 278, left: 160.5, right: 258.5 },
    { min: 24, max: 301, left: 134, right: 333 },
    { min: 24, max: 326, left: 84, right: 268 },
  ])
    for (const x of [b.min, (b.left + b.right) / 2, b.max])
      for (const speed of [-1200, 0, 1200]) {
        const p = motion(x);
        fling(p, speed);
        run(p, b);
        assert.equal(park(p.x, b), p.x);
      }
});

test('a pull preserves the hit target, resists all four edges and springs to rest', () => {
  assert.deepEqual(pull(500,0,track), {center:500,dx:0,dy:0});
  for (const dir of [-1,1]) {
    const wall = dir < 0 ? track.min : track.max;
    const mid = pull(wall + dir * 6,6 * dir,track);
    const far = pull(wall + dir * 120,120 * dir,track);
    assert.equal(far.center,wall);
    assert.ok(mid.dx * dir > 0 && far.dx * dir > mid.dx * dir && Math.abs(far.dx) > 35 && Math.abs(far.dx) <= 38);
    assert.ok(mid.dy * dir > 0 && far.dy * dir > mid.dy * dir && far.dy >= -10 && far.dy <= 38);
  }
  assert.equal(rebound(0),1);
  assert.ok(rebound(.1) < 0 && rebound(.25) > 0);
  assert.equal(rebound(.4),0);
});

test('horizontal and vertical pulls share resistance and reach until a physical edge', () => {
  for (const distance of [1, 12, 40, 120, 1000]) {
    const down = pull(500, distance, track).dy;
    assert.equal(pull(track.max + distance, 0, track).dx, down);
    assert.equal(pull(track.min - distance, 0, track).dx, -down);
    assert.equal(pull(500, -distance, track, 90).dy, -down);
    assert.equal(pull(500, -distance, track).dy, -Math.min(10, down));
    for (const sign of [-1, 1]) {
      const mobile = elastic(sign * distance, 82);
      assert.equal(elastic(sign * distance, 82, 95), mobile);
      assert.equal(elastic(sign * distance, 82, 28), sign * Math.min(28, Math.abs(mobile)));
    }
  }
});

test('upper and lower contacts fire once for a strong launch, never a soft landing', () => {
  // The held pet sits above the ground before release.
  const p = { ...motion(700), y: 2.5 };
  fling(p,1000);
  const hits: [string,number][] = [];
  for (let i = 0; i < 32; i++) advance(p,track,1/120,()=>{},(axis,sign) => hits.push([axis,sign]));
  assert.deepEqual(hits,[['y',-1],['y',1]]);
});

test('held pulls spring inward in proportion to stretch, and flicks add energy', () => {
  for (const dir of [-1, 1]) {
    const wall = dir === 1 ? track.max : track.min;
    const launch = (distance: number, speed: number) => {
      const p = motion(wall);
      const { dx, dy } = pull(wall + dir * distance, distance, track);
      fling(p, dir * speed, dx, dy, speed);
      return p;
    };
    const soft = launch(8, 0), held = launch(32, 0), fast = launch(32, 600);
    assert.ok(soft.vx * dir < 0 && held.vx * dir < soft.vx * dir && fast.vx * dir < held.vx * dir);
    assert.ok(soft.vy < held.vy && held.vy < fast.vy);
    for (const p of [soft, held, fast]) advance(p, track, .12, () => {});
    assert.ok(Math.abs(soft.x-wall)<Math.abs(held.x-wall) && Math.abs(held.x-wall)<Math.abs(fast.x-wall));
  }
});

test('grab keeps displacement across many small events, reversals and a stationary release', () => {
  const event=(x:number,t:number)=>({clientX:x,clientY:2*x,pointerId:4,timeStamp:t}) as PointerEvent;
  const drag=grab(event(10,0),300,7);
  for(let i=1;i<=100;i++)drag.sample(event(10+i,i*8));
  assert.deepEqual(drag.sample(event(110,1100)),{x:400,y:207,vx:0,vy:0});
  assert.ok(drag.sample(event(10,1120)).vx<0);
  assert.deepEqual(drag.sample(event(10,1300)),{x:300,y:7,vx:0,vy:0});
  assert.ok(drag.moved);
});

test('a desktop fling keeps normal refresh cadence and never repays a stalled frame in one jump', () => {
  for (const hz of [60, 90, 120, 144, 240]) {
    const tick = flightClock(10);
    const period = 1000 / hz;
    assert.equal(tick(9), 0);
    let now = 10;
    for (let i = 0; i < hz; i++) {
      now += period;
      assert.ok(Math.abs(tick(now) * hz - 1) < .001);
    }
    const p = motion(760);
    fling(p, -1000);
    const dt = tick(now += 120);
    assert.ok(dt > 0 && dt * hz <= 1.26);
    advance(p, track, dt, () => assert.fail('should still be on the right'));
    assert.ok(760 - p.x <= 920 * dt);
    assert.ok(Math.abs(tick(now + period) * hz - 1) < .001);
  }
});
