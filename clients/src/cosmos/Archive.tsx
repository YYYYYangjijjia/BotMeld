import { useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { tr } from '../locale.ts';
import { Avatar, Icon } from '../shared.tsx';
import { ringPage, type Star } from './scene.ts';

export type ArchiveProps = {
  star: Star;
  page: number;
  change: (id: string, page?: number) => void;
  directory: (id?: string) => void;
};

export function RingControls({ star, page, change, directory, narrow }: ArchiveProps & { narrow: boolean }) {
  const { index, totalPages } = ringPage(star.archive, page);
  const fold = (
    <button onClick={() => change(star.id)} aria-label={tr('收回 {0} 的休眠环', star.member?.name)}>
      ↙ {tr('收回')} {!narrow && star.archive.length}
    </button>
  );
  return (
    <>
      {narrow ? <strong className="clip">{star.member?.name}</strong> : fold}
      {totalPages > 1 && (
        <>
          <Icon
            icon={ChevronLeft}
            size={15}
            label={tr('上一页归档')}
            onClick={() => change(star.id, (index + totalPages - 1) % totalPages)}
          />
          {narrow ? (
            <span>
              {index + 1}/{totalPages}
            </span>
          ) : (
            <button onClick={() => directory(star.id)} data-hint={tr('归档目录')} aria-label={tr('归档目录')}>
              {index + 1}/{totalPages}
            </button>
          )}
          <Icon
            icon={ChevronRight}
            size={15}
            label={tr('下一页归档')}
            onClick={() => change(star.id, (index + 1) % totalPages)}
          />
        </>
      )}
      {(narrow || totalPages === 1) && (
        <Icon icon={Search} size={15} label={tr('归档目录')} onClick={() => directory(star.id)} />
      )}
      {narrow && fold}
    </>
  );
}

export function ArchiveDrawer({
  star,
  page,
  change,
  directory,
  focus,
}: ArchiveProps & { focus: (id: string) => void }) {
  const [query, search] = useState('');
  const [resultsPage, turn] = useState(0);
  const keyword = query.trim().toLowerCase();
  const results = keyword
    ? star.archive.filter((m) => (m.name + ' ' + (m.title ?? '')).toLowerCase().includes(keyword))
    : star.archive;
  const { items, index, totalPages } = ringPage(results, keyword ? resultsPage : page);
  const move = (by: number) => (keyword ? turn(index + by) : change(star.id, index + by));
  return (
    <section
      className="orbit-drawer"
      aria-label={tr('归档目录')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          directory();
        }
      }}
    >
      <header>
        <strong className="clip">
          {star.member?.name} · {tr('归档目录')}
        </strong>
        <Icon label={tr('关闭')} icon={X} onClick={() => directory()} />
      </header>
      <input
        type="search"
        autoFocus={document.documentElement.dataset.platform !== 'ios' && !matchMedia('(pointer: coarse), (max-width:759px)').matches}
        value={query}
        placeholder={tr('搜索归档 Worker')}
        aria-label={tr('搜索归档 Worker')}
        onChange={(e) => {
          search(e.target.value);
          turn(0);
        }}
      />
      <div>
        {items.map((m) => (
          <button key={m.id} onClick={() => focus(m.id)}>
            <Avatar member={m} size={25} prop="none" />
            <span className="clip">{m.name}</span>
          </button>
        ))}
        {!items.length && <small>{tr('没有匹配的成员')}</small>}
      </div>
      <footer>
        <button onClick={() => change(star.id)}>
          ↙ {tr('收回')} {star.archive.length}
        </button>
        {totalPages > 1 && (
          <>
            <Icon icon={ChevronLeft} label={tr('上一页归档')} disabled={!index} onClick={() => move(-1)} />
            <span aria-live="polite">
              {index + 1}/{totalPages}
            </span>
            <Icon
              icon={ChevronRight}
              label={tr('下一页归档')}
              disabled={index === totalPages - 1}
              onClick={() => move(1)}
            />
          </>
        )}
      </footer>
    </section>
  );
}
