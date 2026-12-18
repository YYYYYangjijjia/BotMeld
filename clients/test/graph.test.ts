import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collaboration, hierarchy, human, initialView, zoom } from '../src/graph.ts';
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
