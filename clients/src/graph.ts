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
  // Start the most connected members near the centre. The actual layout
  // adapts to the panel aspect ratio, including narrow phone screens.
  const width = Math.sqrt(count * 19_600);
  const height = width;
  const nodes = ids.map((id, i) => {
    const a = i * Math.PI * (3 - Math.sqrt(5));
    const radius = 64 * Math.sqrt(i);
    const z = Math.max(-0.28, Math.min(0.32, (degree.get(id)!.size - 1) * 0.12 + Math.sin(i * 2.1) * 0.15));
    return { id, z, x: Math.cos(a) * radius, y: Math.sin(a) * radius };
  });
  return { nodes, edges: [...links.values()], width, height };
}

type Body = Point & { vx: number; vy: number };

// World coordinates survive camera changes, new evidence and archive filters.
// Hidden members keep their last position but exert no force on the graph.
export class OrbitLayout {
  points = new Map<string, Body>();
  private visible: Body[] = [];
  private links: [Body, Body][] = [];
  private width = 0;
  private height = 0;
  held?: Body;

  update(graph: Graph, hidden: Set<string>, width: number, height: number) {
    const next = new Map<string, Body>();
    for (const { id, x, y } of graph.nodes) next.set(id, this.points.get(id) ?? { x, y, vx: 0, vy: 0 });
    this.points = next;
    this.width = width;
    this.height = height;
    this.visible = [];
    for (const [id, p] of next) {
      if (!hidden.has(id)) this.visible.push(p);
      else p.vx = p.vy = 0;
    }
    if (this.held && !this.visible.includes(this.held)) this.held = undefined;
    this.links = [];
    const seen = new Set<string>();
    for (const { from, to } of graph.edges) {
      const pair = [from, to].sort().join('/');
      if (hidden.has(from) || hidden.has(to) || seen.has(pair)) continue;
      seen.add(pair);
      this.links.push([next.get(from)!, next.get(to)!]);
    }
  }

  tick() {
    const nodes = this.visible;
    // One spring per pair regardless of message count or direction.
    for (const [a, b] of this.links) {
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const pull = 0.045 * Math.max(0, 1 - 138 / Math.max(1, Math.hypot(dx, dy)));
      a.vx += dx * pull;
      a.vy += dy * pull;
      b.vx -= dx * pull;
      b.vy -= dy * pull;
    }
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = b.x - a.x || 0.01,
          dy = b.y - a.y || 0.01;
        const d2 = dx * dx + dy * dy;
        if (d2 > 420 * 420) continue;
        // Include the caption below each avatar in the collision envelope.
        const overlap = 1 - Math.max(Math.abs(dx) / 129, Math.abs(dy) / 108);
        const push = (Math.min(10, 45000 / d2) + 32 * Math.max(0, overlap)) / Math.sqrt(d2);
        a.vx -= dx * push;
        a.vy -= dy * push;
        b.vx += dx * push;
        b.vy += dy * push;
      }
    }
    const bound = (v: number, radius: number) => Math.max(-radius, Math.min(radius, v));
    let delta = 0;
    for (const p of nodes) {
      if (p === this.held) {
        p.vx = p.vy = 0;
        continue;
      }
      const x = p.x,
        y = p.y;
      p.vx = bound((p.vx - x * 0.012) * 0.75, 16);
      p.vy = bound((p.vy - y * 0.012) * 0.75, 16);
      p.x = bound(x + p.vx, Math.max(0, this.width / 2 - 62));
      p.y = bound(y + p.vy + 16, Math.max(0, this.height / 2 - 55)) - 16;
      delta = Math.max(delta, Math.abs(p.x - x), Math.abs(p.y - y));
    }
    return delta;
  }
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
