import type { Member, Task } from '../api.ts';
import { human, type Graph } from '../graph.ts';
import type { LinkKind } from './palettes.ts';

export const RING_PAGE_CAP = 6;
export type Orbit = {
  radius: number;
  ecc: number;
  tiltX: number;
  tiltZ: number;
  phase: number;
  speed: number;
};
export type Planet = Orbit & { member: Member };
export type Star = {
  id: string;
  member?: Member;
  active: Planet[];
  archive: Member[];
  belt: Orbit;
  hubWeight: number;
};
export const beltGrowth = (total: number) => (total > RING_PAGE_CAP ? 42 : 22);
export type Link = { from: string; to: string; kind: LinkKind };
export type Scene = ReturnType<typeof buildScene>;
export type Pages = ReadonlyMap<string, number>;

export function ringPage<T>(archive: T[], page = 0) {
  const totalPages = Math.max(1, Math.ceil(archive.length / RING_PAGE_CAP));
  const index = Math.min(totalPages - 1, Math.max(0, Math.floor(page)));
  const start = index * RING_PAGE_CAP;
  return {
    index,
    totalPages,
    items: archive.slice(start, start + RING_PAGE_CAP),
    dust: totalPages === 1 ? 0 : Math.min(42, Math.max(14, archive.length - RING_PAGE_CAP)),
  };
}

function orbit(i: number): Orbit {
  const sign = i % 2 ? -1 : 1;
  return {
    radius: 54 + i * 18,
    ecc: 0.08 + (i % 4) * 0.02,
    tiltX: sign * (0.24 + (i % 5) * 0.045),
    tiltZ: -sign * (0.42 - (i % 4) * 0.06),
    phase: i * 2.4 + Math.PI,
    speed: 0.32 / (1 + i * 0.23),
  };
}

// Keep the creator's planetary system separate from the actual assignment
// edges. Only participants returned by collaboration() belong in the map.
export function buildScene(graph: Graph, members: Member[], tasks: Task[], leaderId: string) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const stars = new Map<string, Star>();
  const owner = new Map<string, string>();
  const archivePage = new Map<string, number>();
  const recent = new Map<string, Task>();
  for (const t of tasks) {
    const id = t.executor?.id;
    if (id && (!recent.has(id) || recent.get(id)!.updatedAt < t.updatedAt)) recent.set(id, t);
  }
  function add(id: string) {
    stars.set(id, { id, member: byId.get(id), active: [], archive: [], hubWeight: 0, belt: orbit(0) });
    owner.set(id, id);
  }
  const workers: Member[] = [];
  for (const { id } of graph.nodes) {
    const m = byId.get(id);
    if (m?.role === 'worker') workers.push(m);
    else if (m || id === human) add(id);
  }
  const time = (m: Member) => Math.max(m.recent?.at ?? 0, recent.get(m.id)?.updatedAt ?? 0);
  workers.sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id));
  for (const m of workers) {
    const parent = [m.creatorId, recent.get(m.id)?.ownerId, leaderId].find(
      (id) => id && stars.get(id)?.member?.role === 'bot',
    );
    if (!parent) {
      add(m.id);
      continue;
    }
    owner.set(m.id, parent);
    const s = stars.get(parent)!;
    if (m.archived) {
      archivePage.set(m.id, Math.floor(s.archive.length / RING_PAGE_CAP));
      s.archive.push(m);
    } else s.active.push({ ...orbit(s.active.length), member: m });
  }
  const links: Link[] = [],
    bridges: Link[] = [];
  for (const { from, to, kind } of graph.edges) {
    if (kind === 'team' || kind === 'worker') continue;
    const a = stars.get(from),
      b = stars.get(to);
    if (a) a.hubWeight++;
    if (b) b.hubWeight++;
    if (a && b) links.push({ from, to, kind });
    else if (a && owner.has(to) && owner.get(to) !== from && !archivePage.has(to))
      bridges.push({ from, to, kind });
  }
  const systems = [...stars.values()];
  let max = 1;
  for (const s of systems) {
    s.hubWeight += s.active.length + s.archive.length;
    max = Math.max(max, s.hubWeight);
  }
  for (const s of systems) s.hubWeight = 0.35 + (0.65 * s.hubWeight) / max;
  const rank = (star: Star) => (star.id === leaderId ? 0 : star.id === human ? 2 : 1);
  systems.sort((a, b) => rank(a) - rank(b) || b.hubWeight - a.hubWeight);
  systems.forEach((s, i) => {
    // Stagger the active planet and the vault across the star. Avoid
    // starting both on a foreshortened end of their orbits.
    let phase = i * 2.17 + 0.55;
    if (Math.abs(Math.cos(phase + 0.34)) < 0.9)
      phase = Math.round((phase + 0.34) / Math.PI) * Math.PI - 0.34;
    for (const planet of s.active) planet.phase += phase;
    s.belt = {
      radius: s.active.length >= 2 ? 92 + (s.active.length - 2) * 18 : s.active.length ? 78 : 62,
      ecc: 0.08 + (i % 3) * 0.015,
      tiltX: (i % 2 ? 1 : -1) * (0.18 + (i % 3) * 0.04),
      tiltZ: (i % 3 === 0 ? 1 : -1) * (0.14 + (i % 2) * 0.06),
      speed: 0.13 + (i % 4) * 0.016,
      phase,
    };
  });
  return { systems, stars, owner, archivePage, links, bridges, byId, leaderId };
}

export function reveal(scene: Scene, pages: Pages, id: string) {
  const page = scene.archivePage.get(id);
  if (page === undefined) return pages;
  const owner = scene.owner.get(id)!;
  return pages.get(owner) === page ? pages : new Map(pages).set(owner, page);
}

// The last touched ring remains primary when a desktop panel shrinks.
export function visibleRings(pages: Pages, narrow: boolean, primary?: string) {
  if (!narrow || pages.size <= 1) return pages;
  const id = primary && pages.has(primary) ? primary : [...pages.keys()].at(-1)!;
  return new Map([[id, pages.get(id)!]]);
}
