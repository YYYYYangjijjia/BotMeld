import { tr, translated } from './locale.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { AtSign, Eye, EyeOff, MessageCircle, Minus, Plus, Scan, UserRound } from 'lucide-react';
import type { Member } from './api.ts';
import { useUI, caption, memberName, status } from './context.ts';
import { Avatar, Empty, Icon, Time } from './shared.tsx';
import {
  human,
  OrbitLayout,
  type Graph,
  collaboration,
  hierarchy,
  participants,
  initialView,
  zoom,
  type Edge,
  type Point,
  type Camera,
} from './graph.ts';
import './relationships.css';

type Touch = Point & { vertex?: string };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const kinds = translated({
  team: '项目团队',
  worker: '创建',
  delegate: '委托',
  execute: '执行',
  mention: '点名',
});
const center = { x: 0, y: 0 };

// Two repeating paths instead of a DOM element or a timer for every star.
function scatter(seed: number, count: number) {
  const offset = () => ((seed = (seed * 48271) % 2147483647) % 500) + 2;
  return Array.from({ length: count }, () => `M${offset()} ${offset()}h.01`).join('');
}
const sky = [scatter(79, 180), scatter(271, 60)];

function MapPaper({ stars, view }: { stars: boolean; view: Camera }) {
  const id = useId();
  if (!stars)
    return (
      <>
        <defs>
          <pattern id={id} width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="7" cy="7" r=".8" fill="var(--line2)" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${id})`} />
      </>
    );
  return sky.map((d, i) => {
    const depth = i ? 0.18 : 0.055;
    return (
      <g key={i}>
        <defs>
          <pattern
            id={id + i}
            width="504"
            height="504"
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${view.x * depth} ${view.y * depth}) scale(${1 + (view.scale - 1) * depth})`}
          >
            <path
              d={d}
              fill="none"
              strokeLinecap="round"
              strokeWidth={i ? 1.8 : 1.25}
              stroke={i ? '#e0eeff' : '#a1c6ff'}
              opacity={i ? 0.61 : 0.28}
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${id + i})`} />
      </g>
    );
  });
}

function useCamera(stars: boolean) {
  const [view, render] = useState(initialView);
  const current = useRef(initialView),
    target = useRef(initialView),
    frame = useRef(0);
  const move = (next: Camera, instant = false) => {
    target.current = next;
    if (instant || matchMedia('(prefers-reduced-motion:reduce)').matches) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      current.current = next;
      render(next);
      return;
    }
    const step = () => {
      const c = current.current,
        d = target.current;
      const done = distance(c, d) < 0.3 && Math.abs(c.scale - d.scale) < 0.002;
      current.current = done
        ? d
        : {
            x: c.x + (d.x - c.x) * 0.26,
            y: c.y + (d.y - c.y) * 0.26,
            scale: c.scale + (d.scale - c.scale) * 0.26,
          };
      render(current.current);
      frame.current = done ? 0 : requestAnimationFrame(step);
    };
    if (!frame.current) frame.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return {
    view,
    current,
    move,
    step: (factor: number, at = center) => move(zoom(target.current, at, at, factor, stars)),
  };
}

// Settle only on a topology change or a drag. An unrelated snapshot,
// zoom, pan or selection must never restart the simulation.
function useOrbit(graph: Graph, hidden: Set<string>, width: number, height: number) {
  const [layout] = useState(() => new OrbitLayout());
  const [, render] = useState(0);
  const frame = useRef(0);
  const remaining = useRef(0);
  const topology = width ? JSON.stringify([graph.nodes.map((n) => n.id), graph.edges, [...hidden]]) : '';
  const wake = () => {
    remaining.current = 80;
    if (frame.current) return;
    const animate = () => {
      frame.current = 0;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      do {
        if (layout.tick() < 0.07) remaining.current = 0;
      } while (--remaining.current > 0 && reduced);
      render((n) => n + 1);
      if (remaining.current > 0) frame.current = requestAnimationFrame(animate);
    };
    frame.current = requestAnimationFrame(animate);
  };
  const seed = () => {
    layout.points.clear();
    layout.update(graph, hidden, width, height);
    for (let i = 0; i < 50; i++) layout.tick();
    render((n) => n + 1);
    wake();
  };
  useLayoutEffect(() => {
    if (!width) return;
    if (!layout.points.size) seed();
    else {
      layout.update(graph, hidden, width, height);
      wake();
    }
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [topology, width, height]);
  return {
    points: layout.points,
    drag(id: string, dx: number, dy: number) {
      const point = layout.points.get(id);
      if (!point) return;
      layout.held = point;
      point.x += dx;
      point.y += dy;
      render((n) => n + 1);
      wake();
    },
    release() {
      if (!layout.held) return;
      layout.held = undefined;
      wake();
    },
    seed,
  };
}

export function Relationships({ stars, leader, group }: { stars: boolean; leader: Member; group: Member[] }) {
  const { members, go, open, tasks, data, home, bot, show } = useUI();
  const canvas = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ width: 300, height: 324 });
  const [selected, pick] = useState<string>();
  const [showArchived, toggleArchived] = useState(true);
  const taps = useRef(new Map<number, Touch>()),
    moved = useRef(false);
  const camera = useCamera(stars);
  const prefix = useId();
  const posts = data.board?.items ?? [];
  const graph = stars ? collaboration(members, tasks, posts) : hierarchy(leader, group);
  const { view, move } = camera;
  const hidden = new Set(stars && !showArchived ? members.filter((m) => m.archived).map((m) => m.id) : []);
  const visible = (e: Edge) => !hidden.has(e.from) && !hidden.has(e.to);
  const fit = stars
    ? Math.max(
        0.35,
        Math.min(1.16, Math.sqrt((size.width * (size.height - 54)) / (graph.width * graph.height))),
      )
    : Math.max(0.52, Math.min(1.18, (size.width - 10) / graph.width, (size.height - 54) / graph.height));
  const orbit = useOrbit(graph, hidden, stars ? size.width / fit : 0, (size.height - 54) / fit);
  const scale = fit * view.scale;
  const detail = stars ? Math.min(1, Math.max(0, (view.scale - 0.34) / 0.38)) : 1;
  const labelDetail = stars ? Math.min(1, Math.max(0, (view.scale - 0.48) / 0.26)) : 1;
  const selectedNode = graph.nodes.find((n) => n.id === selected);
  const focused = selectedNode && !hidden.has(selectedNode.id) ? selectedNode.id : undefined;
  const active = members.find((m) => m.id === focused);
  const highlighted = new Set(
    graph.edges
      .filter(visible)
      .flatMap((e) => (e.from === focused || e.to === focused ? [e.from, e.to] : [])),
  );
  const project = (p: Point) => ({
    x: size.width / 2 + view.x + p.x * scale,
    y: (size.height - 42) / 2 + view.y + p.y * scale,
  });
  const nodes = graph.nodes.map((v) => {
    const p = (stars && orbit.points.get(v.id)) || v;
    return { ...project(p), id: v.id, z: v.z, depth: 1 / (1 - v.z * 0.35) };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  function local(e: { clientX: number; clientY: number }) {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left - size.width / 2, y: e.clientY - rect.top - (size.height - 42) / 2 };
  }
  const empty = nodes.length === 0;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const r = new ResizeObserver(() => {
      if (el.clientWidth && el.clientHeight) measure({ width: el.clientWidth, height: el.clientHeight });
    });
    r.observe(el);
    return () => r.disconnect();
  }, [empty]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!stars && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      camera.step(
        Math.exp(-Math.max(-100, Math.min(100, e.deltaY * (e.deltaMode === 1 ? 18 : 1))) * 0.0028),
        local(e),
      );
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || taps.current.size >= 2) return;
    const vertex = (e.target as Element).closest<HTMLElement>('[data-vertex]');
    if (!taps.current.size) moved.current = false;
    taps.current.set(e.pointerId, { ...local(e), vertex: stars ? vertex?.dataset.vertex : undefined });
    (vertex ?? e.currentTarget).setPointerCapture(e.pointerId);
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const pointers = taps.current;
    const old = pointers.get(e.pointerId);
    if (!old) return;
    const p = local(e);
    if (!moved.current && distance(p, old) < 3) return;
    moved.current = true;
    const pair = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
    const c = camera.current.current;
    if (pair) {
      orbit.release();
      move(
        zoom(
          c,
          midpoint(old, pair),
          midpoint(p, pair),
          distance(p, pair) / Math.max(1, distance(old, pair)),
          stars,
        ),
        true,
      );
      pair.vertex = undefined;
    } else if (old.vertex) {
      orbit.drag(old.vertex, (p.x - old.x) / scale, (p.y - old.y) / scale);
    } else move({ ...c, x: c.x + p.x - old.x, y: c.y + p.y - old.y }, true);
    pointers.set(e.pointerId, { ...p, vertex: pair ? undefined : old.vertex });
  };
  function release(e: PointerEvent<HTMLDivElement>) {
    if (taps.current.delete(e.pointerId)) orbit.release();
  }
  function reset() {
    move(initialView);
    if (stars) orbit.seed();
    pick(undefined);
  }
  function path(e: Edge) {
    const a = byId.get(e.from)!,
      b = byId.get(e.to)!;
    if (!stars) {
      const middle = (a.y + b.y) / 2;
      return `M${a.x} ${a.y} V${middle} H${b.x} V${b.y}`;
    }
    const len = Math.max(1, distance(a, b)),
      dx = (b.x - a.x) / len,
      dy = (b.y - a.y) / len;
    const bend = Math.min(60, len * (e.kind === 'mention' ? -0.27 : 0.2));
    const trim = Math.min(6 + detail * (Math.max(0.6, scale) * 28 - 6), len * 0.4);
    return `M${a.x + trim * dx} ${a.y + trim * dy} Q${(a.x + b.x) / 2 - bend * dy} ${(a.y + b.y) / 2 + bend * dx} ${b.x - trim * dx} ${b.y - trim * dy}`;
  }
  if (empty) return <Empty>{tr('有委派或共享板点名后，这里会显示协作关系。')}</Empty>;
  const name = (id: string) => (id === human ? tr('我') : memberName(home, id));
  const matching = tasks.filter((t) => !focused || participants(t).includes(focused));
  const mentions = posts.filter(
    (p) =>
      !p.withdrawn &&
      p.mentions.length &&
      (!focused || p.mentions.includes(focused) || (focused === human ? 'user' : focused) === p.senderId),
  );
  return (
    <>
      <div className={'relation-map ' + (stars ? 'orbit' : 'organization')}>
        <div
          ref={canvas}
          className="space"
          role="group"
          aria-label={stars ? tr('协作关系图') : tr('组织结构图')}
          onPointerDown={down}
          onPointerMove={drag}
          onLostPointerCapture={release}
          onPointerUp={release}
          onPointerCancel={release}
          onClick={(e) => {
            if (!moved.current && e.target === e.currentTarget) pick(undefined);
          }}
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) move(initialView);
          }}
        >
          <svg width="100%" height="100%" aria-hidden="true">
            <MapPaper stars={stars} view={view} />
            {stars && (
              <defs>
                {['delegate', 'execute', 'mention'].map((key) => (
                  <marker
                    key={key}
                    id={prefix + key}
                    viewBox="0 0 6 6"
                    refX="4"
                    refY="3"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto"
                  >
                    <path d="M0 0L6 3L0 6Z" className={key} />
                  </marker>
                ))}
              </defs>
            )}
            {graph.edges.map((e) => (
              <path
                key={[e.from, e.to, e.kind].join('/')}
                className={'orbit-path ' + e.kind}
                d={path(e)}
                opacity={!visible(e) ? 0 : focused && e.from !== focused && e.to !== focused ? 0.14 : 0.85}
                markerEnd={stars ? `url(#${prefix + e.kind})` : undefined}
              />
            ))}
          </svg>
          {nodes.map((p) => {
            const m = members.find((m) => m.id === p.id);
            const active = focused === p.id;
            const nodeScale = stars ? Math.max(0.6, scale * p.depth) : scale;
            const labelScale = Math.min(1.12, Math.max(0.78, 1 / nodeScale));
            const state = m
              ? status(
                  m,
                  home.sessions.find((s) => s.id === m.sessionId),
                )
              : '';
            const tag =
              m?.id === leader.id
                ? m.globalId
                  ? tr('全局助手')
                  : m.scope.kind === 'project'
                    ? tr('项目协调')
                    : tr('全局助手')
                : m
                  ? caption(m)
                  : '';
            const label = name(p.id);
            return (
              <button
                key={p.id}
                aria-label={label}
                data-vertex={p.id}
                aria-hidden={hidden.has(p.id) || undefined}
                disabled={hidden.has(p.id)}
                aria-pressed={active}
                title={[label, tag, state].filter(Boolean).join(' · ')}
                style={{
                  left: p.x,
                  top: p.y,
                  zIndex: active ? 6 : 3 + Math.round(p.z * 3),
                  scale: nodeScale,
                  opacity: hidden.has(p.id) ? 0 : focused && !highlighted.has(p.id) && !active ? 0.35 : 1,
                }}
                onClick={(e) => {
                  if (e.detail && moved.current) return;
                  pick(active ? undefined : p.id);
                }}
              >
                {stars && (
                  <i className={m?.needsHuman ? 'star waiting' : 'star'} style={{ opacity: 1 - detail }} />
                )}
                <span className="vertex-face" style={{ opacity: detail }}>
                  {m ? <Avatar member={m} size={stars ? 38 : 42} /> : <UserRound size={21} />}
                </span>
                <span
                  className="vertex-name clip"
                  style={{
                    opacity: labelDetail,
                    scale: stars ? labelScale : undefined,
                    maxWidth: stars ? Math.min(104, Math.max(48, (94 * scale) / (nodeScale * labelScale))) : undefined,
                    fontSize: stars ? undefined : Math.min(17, Math.max(13, 11 / scale)),
                  }}
                >
                  {label}
                </span>
                {!stars && (
                  <small className="clip" style={{ fontSize: Math.min(15, Math.max(11, 10 / scale)) }}>
                    {tag}
                  </small>
                )}
              </button>
            );
          })}
        </div>
        <div className="zoom-controls">
          {stars && (
            <Icon
              icon={showArchived ? Eye : EyeOff}
              size={16}
              label={showArchived ? tr('隐藏已归档成员') : tr('显示已归档成员')}
              aria-pressed={showArchived}
              onClick={() => {
                if (showArchived && active?.archived) pick(undefined);
                toggleArchived(!showArchived);
              }}
            />
          )}
          <Icon icon={Minus} label={tr('缩小关系图')} size={14} onClick={() => camera.step(0.8)} />
          <button className="zoom-label" title={tr('还原缩放')} onClick={() => move(initialView)}>
            {Math.round(view.scale * 100)}%
          </button>
          <Icon icon={Plus} label={tr('放大关系图')} size={14} onClick={() => camera.step(1.25)} />
          <Icon icon={Scan} label={tr('重置关系图')} size={15} onClick={reset} />
        </div>
        {stars && <span className="orbit-label">{tr('协作关系')}</span>}
      </div>
      {active && (
        <div className="selected-peer row">
          <Avatar member={active} />
          <div className="fill clip">
            <strong>{active.name}</strong>
            <small>{caption(active)}</small>
          </div>
          <Icon
            icon={MessageCircle}
            label={tr('打开 ') + active.name + tr(' 的会话')}
            onClick={() => go(active.sessionId)}
          />
          <button className="link" onClick={() => open({ kind: 'profile', member: active })}>
            {tr('设置')}
          </button>
        </div>
      )}
      {stars && (
        <>
          <div className="legend">
            {(['delegate', 'execute', 'mention'] as const)
              .filter((k) => graph.edges.some((e) => visible(e) && e.kind === k))
              .map((k) => (
                <span key={k} className={k}>
                  {kinds[k]}
                </span>
              ))}
          </div>
          {matching.map((t) => (
            <div className="relation" key={t.taskId}>
              <div>
                {participants(t).map((id, n) => (
                  <span key={id}>
                    {n > 0 && '→'}
                    <button
                      onClick={() => {
                        if (hidden.has(id)) toggleArchived(true);
                        pick(id);
                      }}
                    >
                      {name(id)}
                    </button>
                  </span>
                ))}
              </div>
              <button
                className="item"
                onClick={() => open({ kind: 'task', taskId: t.taskId, botId: bot?.id ?? leader.id })}
              >
                <span className="item-copy">
                  <span className="clip">{t.title}</span>
                  <small>
                    T-{t.number} · <Time at={t.updatedAt} />
                  </small>
                </span>
              </button>
            </div>
          ))}
          {mentions.map((p) => (
            <button key={p.messageId} className="item" onClick={() => show('board')}>
              <AtSign size={15} />
              <span className="item-copy">
                <span className="clip">{p.mentions.map(name).join('、')}</span>
                <small className="clip">{p.text}</small>
              </span>
            </button>
          ))}
        </>
      )}
    </>
  );
}
