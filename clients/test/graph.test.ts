import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delegatedWorkers } from '../src/context.ts';
import { OrbitLayout, collaboration, hierarchy, human, initialView, zoom } from '../src/graph.ts';
import type { Member, Task, Post } from '../src/api.ts';

test('the collaboration graph uses the delegator, not the Worker creator, and suppresses withdrawn mentions', () => {
  const member = (id: string, creatorId?: string): Member => ({
    id,
    name: id,
    creatorId,
    role: creatorId ? 'worker' : 'bot',
    sessionId: id,
    pet: { color: '#22AA99', kind: 'cat' },
    scope: { id: 'lab', kind: 'project' },
  });
  const lead = member('lead');
  const members = [lead, member('peer'), member('worker', 'peer')];
  const org = hierarchy(lead, members);
  assert.ok(org.edges.some((e) => e.from === 'peer' && e.to === 'worker'));
  const job = { originalRequester: 'lead', ownerId: 'lead', executor: { id: 'worker' } } as Task;
  const post = { senderId: 'user', mentions: ['peer', 'unknown'] } as Post;
  const { edges } = collaboration(members, [job, job], [post]);
  assert.deepEqual(edges, [
    { from: 'lead', to: 'worker', kind: 'execute' },
    { from: human, to: 'peer', kind: 'mention' },
  ]);
  assert.deepEqual(collaboration(members, [], [{ ...post, withdrawn: true }]).edges, []);
});
test('delegated Workers are scoped to the requesting desk, live tasks and current manager', () => {
  const lead = {id:'sophia'} as Member;
  const worker = {id:'worker',managerId:'atlas',creatorId:lead.id} as Member;
  const task = {ownerId:'atlas', related:true, executor:{id:worker.id,name:"Worker",sessionId:"one"}, updatedAt:2} as Task;
  const desk = {botId:lead.id, current:[{...task, updatedAt:1}, task,
    {...task,related:false,executor:{id:'unrelated'}}, {...task,stale:true,executor:{id:'withdrawn'}},
    {...task,ownerId:lead.id,executor:{id:'direct'}}, {...task,executor:undefined}]} as import('../src/api.ts').Desk;
  assert.deepEqual(delegatedWorkers(lead,[worker],desk),[task]);
  assert.deepEqual(delegatedWorkers(lead,[{...worker, archived:true}],desk),[]);
  assert.deepEqual(delegatedWorkers(lead,[{...worker, managerId:lead.id}],desk),[]);
  assert.deepEqual(delegatedWorkers(lead,[worker],{...desk, botId:'atlas'}),[]);
});
test('the graph anchors zoom at the gesture midpoint and clamps only the zoom factor', () => {
  const p = { x: 61, y: 55 },
    q = { x: -275, y: 402 };
  const next = zoom(initialView, p, q, 1.5, true);
  assert.equal(p.x * next.scale + next.x, q.x);
  assert.equal(p.y * next.scale + next.y, q.y);
  for (const [stars, low, high] of [
    [true, 0.22, 2.25],
    [false, 0.45, 1.85],
  ] as const) {
    assert.equal(zoom(initialView, p, p, 0.02, stars).scale, low);
    assert.equal(zoom(initialView, p, p, 200, stars).scale, high);
  }
});

test('dragging one vertex moves its neighbour, hidden nodes keep their position and rejoin without a reset', () => {
  const orbit = new OrbitLayout();
  const members = ['Alice', 'guest'].map((id) => ({ id }) as Member);
  const graph = collaboration(members, [], [{ senderId: 'Alice', mentions: ['guest'] }] as Post[]);
  orbit.update(graph, new Set(), 720, 480);
  for (let i = 0; i < 90; i++) orbit.tick();
  const a = orbit.points.get('Alice')!,
    b = orbit.points.get('guest')!;
  const x = b.x;
  orbit.held = a;
  a.x = 295;
  for (let i = 0; i < 15; i++) orbit.tick();
  assert.equal(a.x, 295);
  assert.ok(b.x > x + 20);
  orbit.held = undefined;
  orbit.update(graph, new Set(['guest']), 720, 480);
  const last = { ...b };
  for (let i = 0; i < 40; i++) orbit.tick();
  assert.deepEqual(b, last);
  orbit.update(graph, new Set(), 720, 480);
  assert.equal(orbit.points.get('guest'), b);
  assert.equal(orbit.points.get('Alice'), a);
  assert.deepEqual(b, last);
});

test('dense collaboration layouts keep everyone in view even when nodes coincide', () => {
  const orbit = new OrbitLayout();
  const members = Array.from({ length: 24 }, (_, i) => ({ id: String(i) }) as Member);
  const graph = collaboration(
    members,
    [],
    members.slice(1).map(({ id }, i) => ({ senderId: String(i % 4), mentions: [id] }) as Post),
  );
  orbit.update(graph, new Set(), 625, 750);
  for (const p of orbit.points.values()) p.x = p.y = 0;
  for (let i = 0; i < 130; i++) orbit.tick();
  const points = [...orbit.points.values()];
  assert.equal(points.length, 24);
  for (const a of points) {
    assert.ok(Math.abs(a.x) < 260 && Math.abs(a.y) < 340);
    for (const b of points) if (b !== a) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 68);
  }
});

test('delegated Workers rank attention before execution, then paused, newest first within each group', () => {
  const lead = {id:'lead'} as Member;
  const task = (id:string,status:string,updatedAt:number,attention=0) =>
    ({taskId:id,ownerId:'other',related:true,status,updatedAt,attention,executor:{id}} as Task);
  const current = [task('paused','paused',10),task('active','running',8),task('ask','waiting',5,1),
    task('check','needs_check',2),task('new','running',9),task('old','running',1)];
  const desk = {botId:lead.id,current} as import('../src/api.ts').Desk;
  assert.deepEqual(delegatedWorkers(lead,[],desk).map(t=>t.taskId),['ask','check','new','active','old','paused']);
});
