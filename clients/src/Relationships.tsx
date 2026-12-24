import { tr } from './locale.ts';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { MessageCircle, Minus, Plus, Scan, UserRound } from 'lucide-react';
import type { Member } from './api.ts';
import { useUI, caption, memberName, status } from './context.ts';
import { Avatar, Empty, Icon } from './shared.tsx';
import { human, hierarchy, initialView, zoom, type Edge, type Point, type Camera } from './graph.ts';

import './relationships.css';
import { Collaboration } from './cosmos/Collaboration.tsx';

type Props = { stars: boolean; leader: Member; group: Member[] };
export function Relationships({ stars, leader, group }: Props) {
  return stars ? (
    <Collaboration leader={leader} renderPeer={(active) => <SelectedPeer active={active} />} />
  ) : (
    <Organization leader={leader} group={group} />
  );
}
function SelectedPeer({ active }: { active: Member }) {
  const { go, open } = useUI();
  return (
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
  );
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

const center = { x: 0, y: 0 };
function MapPaper() {
  const id = useId();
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
}
function useCamera() {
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
    step: (factor: number, at = center) => move(zoom(target.current, at, at, factor, false)),
  };
}

function Organization({ leader, group }: Omit<Props, 'stars'>) {
  const { members, home } = useUI();
  const canvas = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ width: 300, height: 324 });
  const [selected, pick] = useState<string>();
  const taps = useRef(new Map<number, Point>()),
    moved = useRef(false);

  const camera = useCamera();
  const graph = hierarchy(leader, group);
  const { view, move } = camera;
  const fit = Math.max(
    0.52,
    Math.min(1.18, (size.width - 10) / graph.width, (size.height - 54) / graph.height),
  );
  const scale = fit * view.scale;
  const focused = graph.nodes.find((n) => n.id === selected)?.id;
  const active = members.find((m) => m.id === focused);
  const highlighted = new Set(
    graph.edges.flatMap((e) => (e.from === focused || e.to === focused ? [e.from, e.to] : [])),
  );
  const project = (p: Point) => ({
    x: size.width / 2 + view.x + p.x * scale,
    y: (size.height - 42) / 2 + view.y + p.y * scale,
  });

  const nodes = graph.nodes.map((v) => ({ ...project(v), id: v.id, z: v.z }));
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
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (!e.deltaY) return;
    e.preventDefault();
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 18 :
      e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? size.height : 1;
    camera.step(Math.exp(-Math.max(-100, Math.min(100, e.deltaY * unit)) * 0.0028), local(e));
  });
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [empty]);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || taps.current.size >= 2) return;
    const vertex = (e.target as Element).closest<HTMLElement>('[data-vertex]');
    if (!taps.current.size) moved.current = false;
    taps.current.set(e.pointerId, local(e));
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
      move(
        zoom(
          c,
          midpoint(old, pair),
          midpoint(p, pair),
          distance(p, pair) / Math.max(1, distance(old, pair)),
          false,
        ),
        true,
      );
    } else move({ ...c, x: c.x + p.x - old.x, y: c.y + p.y - old.y }, true);
    pointers.set(e.pointerId, p);
  };
  function release(e: PointerEvent<HTMLDivElement>) {
    taps.current.delete(e.pointerId);
  }
  function reset() {
    move(initialView);
    pick(undefined);
  }
  function path(e: Edge) {
    const a = byId.get(e.from)!,
      b = byId.get(e.to)!;
    const middle = (a.y + b.y) / 2;
    return `M${a.x} ${a.y} V${middle} H${b.x} V${b.y}`;
  }
  if (empty) return <Empty>{tr('有委派或共享板点名后，这里会显示协作关系。')}</Empty>;
  const name = (id: string) => (id === human ? tr('我') : memberName(home, id));
  return (
    <>
      <div className="relation-map organization">
        <div
          ref={canvas}
          className="space"
          role="group"
          aria-label={tr('组织结构图')}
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
            <MapPaper />
            {graph.edges.map((e) => (
              <path
                key={[e.from, e.to, e.kind].join('/')}
                className={'orbit-path ' + e.kind}
                d={path(e)}
                opacity={focused && e.from !== focused && e.to !== focused ? 0.14 : 0.85}
              />
            ))}
          </svg>
          {nodes.map((p) => {
            const m = members.find((m) => m.id === p.id);
            const active = focused === p.id;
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
                aria-pressed={active}
                aria-description={[label, tag, state].filter(Boolean).join(' · ')}
                style={{
                  left: p.x,
                  top: p.y,
                  zIndex: active ? 6 : 3 + Math.round(p.z * 3),
                  scale,
                  opacity: focused && !highlighted.has(p.id) && !active ? 0.35 : 1,
                }}
                onClick={(e) => {
                  if (e.detail && moved.current) return;
                  pick(active ? undefined : p.id);
                }}
              >
                <span className="vertex-face">
                  {m ? <Avatar member={m} size={42} /> : <UserRound size={21} />}
                </span>
                <span
                  className="vertex-name clip"
                  style={{
                    fontSize: Math.min(17, Math.max(13, 11 / scale)),
                  }}
                >
                  {label}
                </span>
                <small className="clip" style={{ fontSize: Math.min(15, Math.max(11, 10 / scale)) }}>
                  {tag}
                </small>
              </button>
            );
          })}
        </div>
        <div className="zoom-controls">
          <Icon icon={Minus} label={tr('缩小关系图')} size={14} onClick={() => camera.step(0.8)} />
          <button className="zoom-label" aria-description={tr('还原缩放')} onClick={() => move(initialView)}>
            {Math.round(view.scale * 100)}%
          </button>
          <Icon icon={Plus} label={tr('放大关系图')} size={14} onClick={() => camera.step(1.25)} />
          <Icon icon={Scan} label={tr('重置关系图')} size={15} onClick={reset} />
        </div>
      </div>

      {active && <SelectedPeer active={active} />}
    </>
  );
}
