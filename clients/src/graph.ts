import type { Member, Task, Post } from './api.ts';

export type Point = { x: number; y: number };
export type Edge = { from: string; to: string; kind: 'team' | 'worker' | 'delegate' | 'execute' | 'mention' };
export type Vertex = Point & { id: string; z: number };
export type Graph = { nodes: Vertex[]; edges: Edge[]; width: number; height: number };
export const human = '@user';
export function participants(t: Task) {
  return [...new Set([t.originalRequester, t.ownerId, t.executor?.id].filter((id): id is string => !!id))];
}
// Structural membership only. A creator may be quite different from the
// owner who borrowed the Worker on a particular assignment.
export function hierarchy(leader: Member, all: Member[]): Graph {
  const crew = all.filter((m) => !m.archived);
  const bots = crew.filter((m) => m.role === 'bot' && m.id !== leader.id);
  const direct = crew.filter((m) => (m.managerId ?? m.creatorId) === leader.id && m.role === 'worker');
  const branches = [...bots, ...direct];
  const nodes: Vertex[] = [{ id: leader.id, x: 0, y: 0, z: 0 }];
  const edges: Edge[] = [];
  for (const [i, m] of branches.entries()) {
    const x = (i - (branches.length - 1) / 2) * 143;
    nodes.push({ id: m.id, x, y: 132, z: 0 });
    edges.push({ from: leader.id, to: m.id, kind: m.role === 'bot' ? 'team' : 'worker' });
    let y = 132;
    for (const w of crew.filter((c) => c.role === 'worker' && (c.managerId ?? c.creatorId) === m.id)) {
      y += 113;
      nodes.push({ id: w.id, x, y, z: 0 });
      edges.push({ from: m.id, to: w.id, kind: 'worker' });
    }
  }
  const last = nodes.at(-1);
  const high = last ? Math.max(...nodes.map((n) => n.y)) : 0;
  return {
    nodes: nodes.map((n) => ({ ...n, y: n.y - high / 2 })),
    edges,
    width: Math.max(1, branches.length) * 143,
    height: high + 110,
  };
}
// Only observed relationships. Neither team templates nor Worker ownership
// are evidence that a pair has actually worked together.
export function collaboration(members: Member[], tasks: Task[], posts: Post[]): Graph {
  const known = new Set([human, ...members.map((m) => m.id)]);
  const links = new Map<string, Edge>(),
    degree = new Map<string, Set<string>>();
  function pair(from: string | undefined, to: string | undefined, kind: Edge['kind']) {
    if (!from || !to || from === to || !known.has(from) || !known.has(to)) return;
    links.set([from, to, kind].join('/'), { from, to, kind });
    for (const [a, b] of [
      [from, to],
      [to, from],
    ]) {
      if (!degree.has(a)) degree.set(a, new Set());
      degree.get(a)!.add(b);
    }
  }
  for (const t of tasks) {
    pair(t.originalRequester, t.ownerId, 'delegate');
    pair(t.ownerId, t.executor?.id, 'execute');
  }
  for (const post of posts)
    if (!post.withdrawn)
      for (const id of post.mentions) pair(post.senderId === 'user' ? human : post.senderId, id, 'mention');
  const ids = [...degree.keys()].sort(
    (a, b) => degree.get(b)!.size - degree.get(a)!.size || a.localeCompare(b),
  );
  const count = ids.length;
  const width = Math.max(306, 100 + count * 64);
  const height = count === 2 ? 240 : Math.max(330, width * 0.82);
  const nodes = ids.map((id, i) => {
    const a = (2 * Math.PI * i) / count - (count === 2 ? 0 : Math.PI / 2);
    const z = Math.max(-0.28, Math.min(0.32, (degree.get(id)!.size - 1) * 0.12 + Math.sin(i * 2.1) * 0.15));
    return { id, z, x: Math.cos(a) * (width / 2 - 68), y: Math.sin(a) * (height / 2 - 60) };
  });
  return { nodes, edges: [...links.values()], width, height };
}

export type Camera = Point & { scale: number };
export const initialView: Camera = { x: 0, y: 0, scale: 1 };
// Pinch and wheel zoom keep the same point in the graph under the cursor.
export function zoom(view: Camera, start: Point, end: Point, factor: number, stars: boolean): Camera {
  const scale = Math.max(stars ? 0.22 : 0.45, Math.min(stars ? 2.25 : 1.85, view.scale * factor));
  return {
    scale,
    x: end.x - ((start.x - view.x) * scale) / view.scale,
    y: end.y - ((start.y - view.y) * scale) / view.scale,
  };
}
