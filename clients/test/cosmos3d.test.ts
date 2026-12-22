import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Member, Task, Post } from '../src/api.ts';
import { collaboration, human } from '../src/graph.ts';
import { buildScene, visibleRings, reveal, ringPage, RING_PAGE_CAP } from '../src/cosmos/scene.ts';
import {
  StarCluster3D,
  EdgeSpring,
  frameBelts,
  ringPose,
  memberView,
  orbitPoint3D,
  orbitScale,
  archiveView,
  cruise,
  density,
  projection,
  presets,
  unprojectDelta,
  type Vec,
} from '../src/cosmos/physics.ts';
import { nextOverride, resolveSkyMode } from '../src/cosmos/palettes.ts';

function member(id: string, creatorId?: string, archived = false): Member {
  return {
    id,
    name: id,
    sessionId: id,
    role: creatorId ? 'worker' : 'bot',
    creatorId,
    archived,
    scope: { kind: 'project', id: 'lab' },
    pet: { kind: 'cat', color: '#0099ff' },
  };
}
function team(n: number, archives = 0) {
  const bots = Array.from({ length: n }, (_, i) => member('b' + i));
  const workers = Array.from({ length: archives }, (_, i) => member('w' + i, 'b0', true));
  const members = [...bots, ...workers];
  const tasks = workers.map((w, i) => ({ ownerId: 'b0', executor: { id: w.id }, updatedAt: i }) as Task);
  const posts = [{ senderId: 'b0', mentions: bots.slice(1).map((m) => m.id) } as Post];
  return buildScene(collaboration(members, tasks, posts), members, tasks, 'b0');
}
const delta = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const radius = (p: Vec) => Math.hypot(p.x, p.y * 1.12, p.z);
function checkBounds(layout: StarCluster3D) {
  for (const p of layout.stars.values()) {
    assert.ok([p.x, p.y, p.z, p.vx, p.vy, p.vz].every(Number.isFinite));
    if (p !== layout.held) assert.ok(radius(p) <= layout.radius * 0.9 * 1.24 + 1e-8, p.id);
  }
}
test('a dragged star moves its neighbour relative to a free cluster and settles within its shell', () => {
  const scene = team(6),
    cluster = new StarCluster3D(scene),
    control = new StarCluster3D(scene);
  const a = cluster.stars.get('b0')!,
    b = cluster.stars.get('b1')!,
    other = control.stars.get('b1')!;
  const spring = new EdgeSpring();
  const before = { ...spring.step(a, b, 'mention', 0, false) };
  cluster.drag('b0', { x: 190, y: 100, z: 40 });
  for (let i = 0; i < 200; i++) {
    if (i === 24) cluster.release();
    const last = { ...b };
    cluster.tick();
    control.tick();
    checkBounds(cluster);
    const mid = spring.step(a, b, 'mention', 0, false);
    assert.ok(delta(last, b) < 26);
    assert.ok(Number.isFinite(delta(mid, b)));
    if (i === 15) {
      assert.ok(delta(b, other) > 1);
      assert.ok(delta(mid, before) > 10);
      assert.ok(delta(mid, spring.step(a, b, 'mention', 0, true)) > 0);
    }
  }
});
test('only the held star can leave the V7 outer shell, until the first frame after release', () => {
  for (const zoom of [0.25, 0.4, 1, 1.5]) {
    const cluster = new StarCluster3D(team(7, 1));
    const star = cluster.stars.get('b0')!;
    const cam = { ...presets.hero, zoom };
    const project = projection(cam, cluster.radius, 1280, 480);
    const before = project(star.x, star.y, star.z)!;
    cluster.drag(star.id, unprojectDelta(930, -240, before.scale, cam));
    for (let i = 0; i < 60; i++) {
      cluster.tick();
      checkBounds(cluster);
    }
    const held = project(star.x, star.y, star.z)!;
    assert.ok(Math.abs(held.depth - before.depth) < 1e-6);
    assert.ok(Math.abs(held.sx - before.sx - 930) < 1e-6 && held.sx > 1280);
    assert.ok(Math.abs(held.sy - before.sy + 240) < 1e-6);
    const shell = cluster.radius * 0.9;
    assert.ok(radius(star) > shell * 1.24);
    cluster.release();
    cluster.tick();
    assert.ok(Math.abs(radius(star) - shell * 1.24) < 1e-8);
    let returned = false;
    for (let i = 1; i < 165; i++) {
      cluster.tick();
      checkBounds(cluster);
      if (radius(star) < shell) returned = true;
    }
    assert.ok(returned);
  }
});

test('V7 limits velocity before integrating, then applies the pull before projecting to the outer shell', () => {
  const cluster = new StarCluster3D(team(1, 1));
  const star = cluster.stars.get('b0')!;
  const shell = cluster.radius * 0.9;
  Object.assign(star, { x: 800, y: 0, z: 0, vx: -100, vy: 0, vz: 0 });
  const movement = cluster.tick();
  assert.ok(Math.abs(star.x - shell * 1.24) < 1e-8);
  assert.ok(Math.abs(star.vx - (-15 - (785 - shell) * 0.042)) < 1e-8);
  assert.ok(Math.abs(movement - (800 - star.x)) < 1e-8);
  const edge = star.x;
  cluster.tick();
  assert.equal(star.x, edge - 15);
});

test('a fast throw caps each release velocity, including at star-only zoom', () => {
  const cluster = new StarCluster3D(team(2));
  const star = cluster.stars.get('b0')!;
  cluster.drag(star.id, { x: 2000, y: -2000, z: 2000 });
  cluster.tick();
  cluster.release();
  assert.deepEqual([star.vx, star.vy, star.vz], [10, -10, 10]);
});

test('a borrowed Worker pulls its home star once, even with a reverse link and a second bridge', () => {
  const members = [member('a'), member('b'), member('w', 'b')];
  const jobs = [{ ownerId: 'a', executor: { id: 'w' } }] as Task[];
  const graph = collaboration(members, jobs, [{ senderId: 'b', mentions: ['a'] } as Post]);
  const scene = buildScene(graph, members, jobs, 'a');
  assert.equal(scene.bridges.length, 1);
  const bridged = new StarCluster3D({ ...scene, links: [] });
  const linked = new StarCluster3D({ ...scene, bridges: [] });
  const both = new StarCluster3D({ ...scene, bridges: [...scene.bridges, ...scene.bridges] });
  const free = new StarCluster3D({ ...scene, links: [], bridges: [] });
  for (const cluster of [bridged, linked, both, free]) {
    for (const [id, p] of cluster.stars)
      Object.assign(p, { x: id === 'a' ? 200 : -200, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
    cluster.drag('a', { x: 200, y: 0, z: 0 });
    for (let i = 0; i < 6; i++) cluster.tick();
  }
  const x = (cluster: StarCluster3D) => cluster.stars.get('b')!.x;
  assert.ok(x(bridged) > x(free));
  assert.equal(x(bridged), x(linked));
  assert.equal(x(both), x(linked));
});

test('folded rings never reframe and an open ring ignores the entire dragged system', () => {
  const scene = team(2, 4);
  const cluster = new StarCluster3D(scene);
  const clocks = new Map(scene.systems.map((s) => [s.id, { open: 0, time: 0, pulse: 1, page: 0 }]));
  const project = projection(presets.hero, cluster.radius, 500, 500);
  const frame = () => frameBelts(project, 500, 500, 1, cluster, scene, clocks);
  const other = cluster.stars.get('b1')!;
  cluster.drag('b0', { x: 1700, y: 750, z: 0 });
  for (let i = 0; i < 20; i++) cluster.tick();
  // Isolate the framing effect from the real spring force on the second star.
  Object.assign(other, { x: 0, y: 0, z: 0 });
  assert.equal(frame(), project);
  clocks.get('b0')!.open = 1;
  assert.deepEqual(frame()(0, 0, 0), project(0, 0, 0));
  cluster.release();
  assert.notEqual(frame(), project);
  clocks.get('b0')!.open = 0.0001;
  assert.equal(frame(), project);
});

test('the user and leader have no special restoring force after a drag', () => {
  const members = [member('lead')];
  const graph = collaboration(members, [], [{ senderId: 'user', mentions: ['lead'] } as Post]);
  const scene = buildScene(graph, members, [], 'lead');
  for (const id of [human, 'lead']) {
    const cluster = new StarCluster3D(scene);
    const dragged = cluster.stars.get(id)!;
    const other = cluster.stars.get(id === human ? 'lead' : human)!;
    cluster.drag(id, { x: 75, y: 32, z: 45 });
    for (let i = 0; i < 12; i++) cluster.tick();
    cluster.release(true);
    // With mirrored positions and no initial velocity all remaining forces are symmetric.
    Object.assign(other, { x: -dragged.x, y: -dragged.y, z: -dragged.z, vx: 0, vy: 0, vz: 0 });
    for (let i = 0; i < 30; i++) {
      cluster.tick();
      assert.ok(Math.hypot(dragged.x + other.x, dragged.y + other.y, dragged.z + other.z) < 1e-8);
    }
  }
});

test('24 participating Bots occupy distinct positions without a display cap', () => {
  const layout = new StarCluster3D(team(24));
  assert.equal(layout.stars.size, 24);
  assert.ok(layout.radius > new StarCluster3D(team(7)).radius);
  assert.equal(density(24), 0.76);
  for (let i = 0; i < 200; i++) {
    layout.tick();
    checkBounds(layout);
  }
  for (const a of layout.stars.values())
    for (const b of layout.stars.values()) if (a !== b) assert.ok(delta(a, b) > 1);
});
test('archive jump restores the most recent first page order and never materializes more than six', () => {
  const scene = team(3, 28),
    archive = scene.stars.get('b0')!.archive;
  assert.equal(archive[0].id, 'w27');
  assert.equal(RING_PAGE_CAP, 6);
  const prev = new Map([['b1', 1]]);
  archive.forEach((m, i) => {
    const pages = reveal(scene, prev, m.id);
    const page = ringPage(archive, pages.get('b0'));
    assert.equal(page.totalPages, 5);
    assert.equal(page.index, Math.floor(i / 6));
    assert.equal(page.items[i % 6], m);
    assert.ok(page.items.length <= 6);
    assert.equal(page.dust, 22);
    assert.equal(pages.get('b1'), 1);
  });
  assert.equal(prev.size, 1);
  assert.equal(ringPage(archive, 40).items.length, 4);
  assert.equal(ringPage(archive.slice(0, 6)).dust, 0);
  assert.equal(ringPage(Array(10000)).dust, 42);
  assert.equal(ringPage([]).items.length, 0);
});
test('ownership and task execution can differ, with withdrawn mentions excluded', () => {
  const members = [member('a'), member('b'), member('w', 'b'), member('orphan', 'missing'), member('never')];
  const tasks = ['w', 'orphan'].map((id) => ({ ownerId: 'a', executor: { id }, updatedAt: 2 }) as Task);
  const posts = [
    { senderId: 'user', mentions: ['b'] },
    { senderId: 'b', mentions: ['never'], withdrawn: true },
  ] as Post[];
  const scene = buildScene(collaboration(members, tasks, posts), members, tasks, 'b');
  assert.equal(scene.owner.get('w'), 'b');
  assert.equal(scene.owner.get('orphan'), 'a');
  assert.deepEqual(scene.bridges, [{ from: 'a', to: 'w', kind: 'execute' }]);
  assert.ok(scene.stars.has(human));
  assert.equal(scene.systems[0].id, scene.leaderId);
  const cluster = new StarCluster3D(scene);
  assert.ok(cluster.stars.get(human)!.z < cluster.stars.get(scene.leaderId)!.z);
  assert.ok(!scene.stars.has('never'));
});
test('sky follows global appearance, overrides both ways and resets on mode changes', () => {
  assert.equal(resolveSkyMode(true), 'dark');
  assert.equal(resolveSkyMode(false), 'light-day');
  assert.equal(resolveSkyMode(false, 'dark'), 'dark');
  assert.equal(resolveSkyMode(true, 'light-day'), 'light-day');
  assert.equal(nextOverride(true, true, 'light-day'), 'light-day');
  assert.equal(nextOverride(true, false, 'light-day'), null);
  assert.equal(nextOverride(false, true, 'dark'), null);
});
test('camera presets map a drag back to screen space independent of depth', () => {
  assert.deepEqual(cruise, [0, 0.022, 0.048, 0.092]);
  for (const cam of Object.values(presets)) {
    const fn = projection(cam, 252, 390, 395);
    const p = fn(25, 31, 12)!;
    const d = unprojectDelta(21, -18, p.scale, cam);
    const q = fn(25 + d.x, 31 + d.y, 12 + d.z)!;
    assert.ok(Math.abs(q.sx - p.sx - 21) < 1e-6 && Math.abs(q.sy - p.sy + 18) < 1e-6);
  }
});

test('locating an ordinary member faces its system and keeps the camera tilt and zoom', () => {
  for (const target of [
    { x: 24, y: 140, z: 55 },
    { x: -60, y: -1, z: -10 },
  ]) {
    for (const pitch of [-0.88, -0.36, -0.35, 0, 0.35, 0.36, 0.77]) {
      const cam = memberView(target, { yaw: -1, pitch, zoom: 1.25 });
      assert.equal(cam.pitch, Math.abs(pitch) < 0.36 ? 0.48 : pitch);
      assert.equal(cam.zoom, 1.25);
      assert.ok(Math.abs(target.x * Math.cos(cam.yaw) - target.z * Math.sin(cam.yaw)) < 1e-8);
      assert.ok(target.x * Math.sin(cam.yaw) + target.z * Math.cos(cam.yaw) < 0);
    }
  }
});

test('dense framing uses the drawn radii for active Workers and folded archives', () => {
  const scene = team(12, 2);
  const cluster = new StarCluster3D(scene);
  const star = scene.stars.get('b0')!;
  const center = cluster.stars.get(star.id)!;
  const active = { ...star.belt, radius: 54, member: member('active', 'b0') };
  star.active.push(active);
  const clock = { time: 0, open: 0, pulse: 1, focused: false };
  const clocks = new Map(scene.systems.map((s) => [s.id, s === star ? clock : { ...clock }]));
  scene.stars.get('b1')!.archive.push(member('sleeping', 'b1', true));
  clocks.get('b1')!.open = 1;
  const project = projection(presets.hero, cluster.radius, 300, 418);
  for (const focused of [false, true]) {
    clock.focused = focused;
    const points: Vec[] = [];
    const capture = (x: number, y: number, z: number) => {
      points.push({ x, y, z });
      return project(x, y, z);
    };
    frameBelts(capture, 300, 418, 1, cluster, scene, clocks);
    const scale = focused ? 1 : density(12);
    for (const orbit of [active, star.belt]) {
      const drawn = orbitPoint3D(center, { ...orbit, radius: orbit.radius * scale }, orbit.phase);
      assert.ok(points.some((p) => delta(p, drawn) < 1e-8));
    }
  }
  assert.equal(orbitScale(12, { ...clock, focused: false, page: 0 }), 1);
});

test('a belt near the edge of a phone remains visible with the other stars', () => {
  const scene = team(7, 28),
    cluster = new StarCluster3D(scene);
  const clocks = new Map(
    scene.systems.map((s) => [s.id, { open: s.id === 'b0' ? 1 : 0, time: 3, pulse: 1, page: 0 }]),
  );
  const b = cluster.stars.get('b0')!;
  b.x = 210;
  b.y = 40;
  b.z = -40;
  for (const w of [288, 358, 770]) {
    const frame = frameBelts(
      projection(presets.hero, cluster.radius, w, 420),
      w,
      420,
      1,
      cluster,
      scene,
      clocks,
    );
    const check = (p: Vec) => {
      const q = frame(p.x, p.y, p.z)!;
      assert.ok(q.sx >= 12 && q.sx <= w - 12 && q.sy >= 40 && q.sy <= 380);
    };
    for (const star of cluster.stars.values()) check(star);
    const ring = ringPose(scene.stars.get('b0')!, b, clocks.get('b0')!);
    assert.equal(ring.planets.length, 6);
    for (const planet of ring.planets) check(planet.point);
  }
});
test('closing a sidebar keeps one current ring and its real page', () => {
  const pages = new Map([
    ['a', 2],
    ['b', 1],
  ]);
  assert.equal(visibleRings(pages, false, 'a'), pages);
  assert.deepEqual([...visibleRings(pages, true, 'a')], [['a', 2]]);
  assert.deepEqual([...visibleRings(pages, true)], [['b', 1]]);
});

test('an explicit archive jump uses the selected page and leaves the current animation intact', () => {
  const scene = team(6, 28),
    cluster = new StarCluster3D(scene);
  const clocks = new Map(scene.systems.map((s) => [s.id, { time: 2, pulse: 1, open: 0 }]));
  const copy = structuredClone(clocks);
  for (const id of ['w0', 'w7', 'w27']) {
    const cam = archiveView(scene, cluster, clocks, id, presets.hero.yaw, presets.hero.pitch, 300, 418);
    assert.equal(cam.pitch, presets.hero.pitch);
    assert.equal(cam.zoom, 1);
    assert.ok(Math.abs(cam.yaw - presets.hero.yaw) <= 1.01);
  }
  assert.deepEqual(clocks, copy);
});

test('archive jumps preserve the current tilt except for grazing side views', () => {
  const scene = team(6, 28);
  const cluster = new StarCluster3D(scene);
  const clocks = new Map(scene.systems.map((s) => [s.id, { time: 2, pulse: 1, open: 0 }]));
  const locate = (pitch: number) => archiveView(scene, cluster, clocks, 'w7', -0.45, pitch, 1250, 478);
  for (const pitch of [0.36, -0.36, 0.67, -0.78, presets.top.pitch]) {
    assert.equal(locate(pitch).pitch, pitch);
  }
  for (const pitch of [0, presets.side.pitch, 0.359, -0.359]) {
    assert.equal(locate(pitch).pitch, 0.5);
  }
});

test('reused Workers count once under their creator, even with multiple owners and closed jobs', () => {
  const members = [
    member('lead'),
    member('author'),
    member('helper', 'author', true),
    member('shared', 'author'),
  ];
  const tasks = ['author', 'lead', 'lead', 'author'].map(
    (ownerId, i) =>
      ({
        ownerId,
        executor: { id: i < 3 ? 'helper' : 'shared' },
        status: i === 3 ? 'cancelled' : 'accepted',
        updatedAt: i,
      }) as Task,
  );
  const scene = buildScene(collaboration(members, tasks, []), members, tasks, 'lead');
  assert.deepEqual(
    scene.stars.get('author')!.archive.map((m) => m.id),
    ['helper'],
  );
  assert.deepEqual(
    scene.stars.get('author')!.active.map((p) => p.member.id),
    ['shared'],
  );
  assert.equal(scene.stars.get('lead')!.archive.length, 0);
  assert.equal(scene.archivePage.size, 1);
});
