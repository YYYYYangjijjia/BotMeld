import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Archive,
  ChevronsDownUp,
  ChevronsUpDown,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  Scan,
  Settings2,
  Sun,
  X,
} from 'lucide-react';
import type { Member, Post } from '../api.ts';
import { caption, memberName, status, useUI } from '../context.ts';
import { collaboration, human } from '../graph.ts';
import { tr, translated } from '../locale.ts';
import { Empty, Icon } from '../shared.tsx';
import { ArchiveDrawer, RingControls } from './Archive.tsx';
import {
  edgeColors,
  palettes,
  rgba,
  nextOverride,
  resolveSkyMode,
  type LinkKind,
  type SkyMode,
} from './palettes.ts';
import { hue } from './portraits.ts';
import { cruise, presets } from './physics.ts';
import { Records } from './Records.tsx';
import { buildScene, visibleRings, reveal, ringPage, type Pages, type Star } from './scene.ts';
import { Stage } from './stage.ts';
import './cosmos.css';

const types = translated({
  delegate: '委托',
  execute: '执行',
  mention: '点名',
});
const angles = translated({
  hero: '斜俯 3D',
  side: '星盘侧视',
  top: '高空俯瞰',
});
const edges = Object.keys(types) as LinkKind[];
const noPosts: Post[] = [];

export function Collaboration({
  leader,
  renderPeer,
}: {
  leader: Member;
  renderPeer: (active: Member) => ReactNode;
}) {
  const { members, tasks: currentTasks, home, data, project, dark, theme } = useUI();
  const pending = project && project.id === data.projectActivity?.projectId ? data.projectActivity : undefined;
  const tasks = pending?.tasks ?? currentTasks;
  const posts = pending?.posts ?? data.board?.items ?? noPosts;
  const scene = useMemo(
    () => buildScene(collaboration(members, tasks, posts), members, tasks, leader.id),
    [members, tasks, posts, leader.id],
  );
  const [choice, select] = useState<string>();
  const [expanded, expand] = useState<Pages>(new Map());
  const [narrow, setNarrow] = useState(false);
  const [drawer, directory] = useState<string>();
  const [enabled, filter] = useState<Set<LinkKind>>(new Set(edges));
  const [config, configure] = useState(false);
  const [speed, setSpeed] = useState<number>(cruise[2]);
  const [paused, pause] = useState(false);
  const [sky, setSky] = useState<{ global: boolean; override: SkyMode | null }>({
    global: dark,
    override: null,
  });
  const override = nextOverride(sky.global, dark, sky.override);
  if (sky.global !== dark) setSky({ global: dark, override: null });
  const mode = resolveSkyMode(dark, override);
  const root = useRef<HTMLDivElement>(null),
    stage = useRef<Stage | null>(null);
  const selected = choice && scene.owner.has(choice) ? choice : undefined;
  const active = selected ? scene.byId.get(selected) : undefined;
  const host = selected ? scene.stars.get(scene.owner.get(selected)!) : undefined;
  const archives = scene.systems.filter((s) => s.archive.length);
  const pages = useMemo(() => {
    const next = new Map<string, number>();
    for (const [id, page] of expanded) {
      const group = scene.stars.get(id);
      if (group?.archive.length) next.set(id, ringPage(group.archive, page).index);
    }
    const result = selected ? reveal(scene, next, selected) : next;
    return visibleRings(
      result,
      narrow,
      selected && scene.archivePage.has(selected) ? scene.owner.get(selected) : undefined,
    );
  }, [scene, expanded, selected, narrow]);
  const primary = [...pages.keys()].at(-1);
  useLayoutEffect(() => {
    if (narrow && expanded.size > 1) expand(pages);
  }, [narrow, expanded, pages]);
  const currentDrawer = drawer && pages.has(drawer) ? scene.stars.get(drawer) : undefined;
  const name = (id: string) => (id === human ? tr('我') : (scene.byId.get(id)?.name ?? memberName(home, id)));
  const vaultLabel = (s: Star) => tr('展开 {0} 的 {1} 个归档 Worker', name(s.id), s.archive.length);
  function change(owner: string, page?: number) {
    const next = new Map(pages);
    next.delete(owner);
    if (page === undefined) directory(undefined);
    else next.set(owner, page);
    const result = visibleRings(next, narrow, owner);
    if (
      selected &&
      host &&
      scene.archivePage.has(selected) &&
      result.get(host.id) !== scene.archivePage.get(selected)
    )
      select(undefined);
    expand(result);
  }
  function promote(id: string) {
    const owner = scene.owner.get(id);
    const next = new Map(reveal(scene, pages, id));
    if (owner && next.has(owner)) {
      const page = next.get(owner)!;
      next.delete(owner);
      next.set(owner, page);
      expand(visibleRings(next, narrow, owner));
    }
  }
  const controls = (star: Star) => ({
    star,
    page: pages.get(star.id) ?? 0,
    change,
    directory,
  });
  function focus(id: string) {
    select(id);
    promote(id);
    directory(undefined);
    stage.current?.locate(id);
    root.current?.scrollIntoView({ block: 'nearest' });
  }
  function choose(id?: string) {
    if (id) promote(id);
    select(id === selected ? undefined : id);
    configure(false);
    directory(undefined);
  }
  function reset() {
    stage.current?.setView(presets.hero);
    choose();
  }
  const empty = !scene.systems.length;
  useLayoutEffect(() => {
    if (!root.current) return;
    setNarrow(root.current.clientWidth < 520);
    const ro = new ResizeObserver(([box]) => setNarrow(box.contentRect.width < 520));
    ro.observe(root.current);
    const s = (stage.current = new Stage(root.current));
    return () => {
      ro.disconnect();
      s.dispose();
      stage.current = null;
    };
  }, [empty]);
  useLayoutEffect(() => {
    stage.current?.update(
      { scene, theme, mode, pages, selected, enabled, speed, paused },
      { choose, expand: (id) => change(id, 0) },
    );
  });
  if (empty) return <Empty>{tr('有委派或共享板点名后，这里会显示协作关系。')}</Empty>;
  const sessions = new Map(home.sessions.map((s) => [s.id, s]));
  const vertex = (id: string) => {
    const m = scene.byId.get(id),
      label = name(id);
    const day = mode === 'light-day';
    const role = id === human ? 'human' : scene.stars.has(id) ? 'bot' : 'worker';
    const accent = id === human ? (day ? palettes[theme]['light-day'].accent : '#fbbf24') : hue(m);
    const labelStyle = {
      '--vertex-rim': rgba(accent, id === human ? 0.72 : day ? 0.45 : 0.28),
      '--vertex-focus-rim': rgba(accent, role === 'worker' ? 0.8 : 0.92),
    } as CSSProperties;
    return (
      <button
        key={id}
        data-vertex={id}
        data-role={role}
        data-archived={!!m?.archived}
        aria-label={label}
        aria-pressed={id === selected}
        title={m ? [label, caption(m), status(m, sessions.get(m.sessionId))].join(' · ') : label}
        onClick={(e) => {
          if (!e.detail) {
            stage.current?.locate(id);
            choose(id);
          }
        }}
      >
        <span className="vertex-name clip" style={labelStyle}>
          {label}
        </span>
      </button>
    );
  };
  return (
    <>
      <div
        className="relation-map orbit"
        data-mode={mode}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            choose();
            return;
          }
          if (e.target !== root.current?.querySelector('canvas')) return;
          if (e.key === '+' || e.key === '=') stage.current?.zoom(1.25);
          else if (e.key === '-') stage.current?.zoom(0.8);
          else if (e.key === '0') reset();
          else if (e.key === ' ') pause((p) => !p);
          else return;
          e.preventDefault();
        }}
      >
        <div className="space" ref={root}>
          <canvas tabIndex={0} role="application" aria-label={tr('协作关系图')} />
          {scene.systems.map((s) => vertex(s.id))}
          {scene.systems.flatMap((s) => s.active.map((w) => vertex(w.member.id)))}
          {archives.map((s) =>
            pages.has(s.id) ? (
              ringPage(s.archive, pages.get(s.id)).items.map((vertexMember) => vertex(vertexMember.id))
            ) : (
              <button
                key={'vault-' + s.id}
                data-vault={s.id}
                aria-label={vaultLabel(s)}
                title={vaultLabel(s)}
                onClick={(e) => {
                  if (!e.detail) change(s.id, 0);
                }}
              />
            ),
          )}
        </div>
        {archives
          .filter((s) => pages.has(s.id))
          .map((s) => (
            <div
              key={(narrow ? 'strip-' : 'dock-') + s.id}
              data-dock={narrow ? undefined : s.id}
              data-primary={primary === s.id}
              title={name(s.id)}
              className={narrow ? 'orbit-strip orbit-glass' : 'orbit-dock orbit-glass'}
            >
              {s.id === primary ? (
                <RingControls {...controls(s)} narrow={narrow} />
              ) : (
                <button
                  aria-label={tr('聚焦 {0} 的休眠环', name(s.id))}
                  onClick={() => change(s.id, pages.get(s.id))}
                >
                  ◎ {s.archive.length}
                </button>
              )}
            </div>
          ))}
        <div className="orbit-legend orbit-glass">
          {edges.map((k) => (
            <button
              key={k}
              className={k}
              aria-pressed={enabled.has(k)}
              onClick={() => {
                const next = new Set(enabled);
                if (!next.delete(k)) next.add(k);
                filter(next);
              }}
            >
              <i style={{ backgroundColor: edgeColors[mode][k] }} />
              {types[k]}
            </button>
          ))}
        </div>
        <div className="orbit-options orbit-glass">
          <Icon
            icon={paused ? Play : Pause}
            size={15}
            label={paused ? tr('继续公转') : tr('暂停公转')}
            aria-pressed={paused}
            onClick={() => pause(!paused)}
          />
          <Icon
            icon={Settings2}
            size={16}
            label={tr('视角与漫巡')}
            aria-expanded={config}
            aria-pressed={config}
            onClick={() => configure(!config)}
          />
        </div>
        {config && (
          <div className="orbit-settings orbit-glass">
            <strong>{tr('视角')}</strong>
            {(Object.keys(presets) as (keyof typeof presets)[]).map((k) => (
              <button
                key={k}
                onClick={() => {
                  stage.current?.setView(presets[k]);
                  configure(false);
                }}
              >
                {angles[k]}
              </button>
            ))}
            <strong>{tr('星际漫巡')}</strong>
            {[tr('关闭'), tr('极缓'), tr('舒缓'), tr('标准')].map((label, i) => (
              <button key={i} aria-pressed={speed === cruise[i]} onClick={() => setSpeed(cruise[i])}>
                {label}
              </button>
            ))}
          </div>
        )}
        <span className="orbit-guide">{tr('拖动旋转 · 双击回正')}</span>
        <div className="orbit-hud orbit-glass">
          {!!archives.length && (!narrow || !!pages.size) && (
            <Icon
              icon={pages.size ? ChevronsDownUp : ChevronsUpDown}
              size={16}
              label={narrow ? tr('收回当前环') : pages.size ? tr('收回全部休眠环') : tr('展开全部休眠环')}
              aria-pressed={!!pages.size}
              onClick={() => {
                if (pages.size && selected && scene.archivePage.has(selected)) select(host?.id);
                expand(pages.size ? new Map() : new Map(archives.map((s) => [s.id, 0])));
              }}
            />
          )}
          <Icon
            icon={mode === 'dark' ? Sun : Moon}
            size={16}
            label={mode === 'dark' ? tr('切换为昼间星盘') : tr('切换为深色星空')}
            className={override ? 'orbit-override' : ''}
            aria-pressed={!!override}
            onClick={() =>
              setSky({
                global: dark,
                override: override ? null : resolveSkyMode(!dark),
              })
            }
          />
          <Icon icon={Minus} size={15} label={tr('缩小关系图')} onClick={() => stage.current?.zoom(0.8)} />
          <button
            className="zoom-label"
            aria-label={tr('还原缩放')}
            title={tr('还原缩放')}
            onClick={() => stage.current?.setView(presets.hero)}
          >
            100%
          </button>
          <Icon icon={Plus} size={15} label={tr('放大关系图')} onClick={() => stage.current?.zoom(1.25)} />
          <Icon icon={Scan} size={15} label={tr('重置关系图')} onClick={reset} />
        </div>
        {currentDrawer && <ArchiveDrawer key={currentDrawer.id} {...controls(currentDrawer)} focus={focus} />}
      </div>
      {active && renderPeer(active)}
      {host && selected && (
        <div className="orbit-selection">
          <button
            className="clip"
            aria-label={tr('取消选中 {0}', name(selected))}
            onClick={() => select(undefined)}
          >
            <X size={13} />
            {name(selected)}
          </button>
          {host.id !== selected ? (
            <small className="clip" title={name(host.id)}>
              {tr('归属 {0}', name(host.id))}
            </small>
          ) : (
            host.member?.role === 'bot' && (
              <small>{tr('未归档 {0} · 已归档 {1}', host.active.length, host.archive.length)}</small>
            )
          )}
          {!!host.archive.length && (
            <Icon
              icon={Archive}
              label={tr('搜索归档 Worker')}
              onClick={() => {
                if (!pages.has(host.id)) change(host.id, 0);
                directory(host.id);
              }}
            />
          )}
        </div>
      )}
      <Records
        key={selected}
        mode={mode}
        selected={selected}
        posts={posts}
        tasks={tasks}
        leaderId={leader.id}
        name={name}
        focus={focus}
      />
    </>
  );
}
