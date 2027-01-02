import { usePreview } from '../Reveal.tsx';
import { useState } from 'react';
import { ArrowRight, AtSign, ChevronRight, GitBranch } from 'lucide-react';
import type { Post, Task } from '../api.ts';
import { useUI } from '../context.ts';
import { human, participants } from '../graph.ts';
import { tr } from '../locale.ts';
import { edgeColors, type SkyMode } from './palettes.ts';
import { Time } from '../shared.tsx';

type Props = {
  mode: SkyMode;
  selected?: string;
  tasks: Task[];
  posts: Post[];
  name: (id: string) => string;
  focus: (id: string) => void;
  leaderId: string;
};

const previewCount = 1;
// The scroller is at most 288px high (five rows). Keep a page on each
// side for momentum scrolling, with the full scroll extent from frame one.
const rowHeight = 66;
const pageSize = 6;

export function Records({ mode, selected, tasks, posts, name, focus, leaderId }: Props) {
  const { bot, show, open, phone } = useUI();
  const [filter, tab] = useState(0);
  const [position, scroll] = useState({ key: '', page: 0 });
  const { full: expanded, ref, toggle: togglePreview } = usePreview();
  const colors = edgeColors[mode];
  const jobs = tasks.filter((t) => !selected || participants(t).includes(selected));
  const notes = posts.filter(
    (p) =>
      !p.withdrawn &&
      p.mentions.length &&
      (!selected || p.mentions.includes(selected) || (selected === human ? 'user' : selected) === p.senderId),
  );
  const counts = [jobs.length + notes.length, jobs.length, notes.length];
  const index = counts[filter] ? filter : 0;
  const rows = [
    ...(index === 2 ? [] : jobs.map((task) => ({ at: task.updatedAt, task }))),
    ...(index === 1 ? [] : notes.map((post) => ({ at: post.at, post }))),
  ].sort((a, b) => b.at - a.at);
  if (!counts[0]) return null;
  const preview = !phone && !expanded;
  const key = index + '/' + (selected ?? '');
  if (position.key !== key || (preview && position.page !== 0)) scroll({ key, page: 0 });
  const windowed = !preview && rows.length > 64;
  const page = position.key === key ? position.page : 0;
  const start = windowed ? Math.max(0, Math.min((page - 1) * pageSize, rows.length - 3 * pageSize)) : 0;
  const end = preview ? previewCount : windowed ? Math.min(rows.length, start + 3 * pageSize) : rows.length;
  const toggle = expanded ? tr('收起协作记录') : tr('展开协作记录');
  return (
    <section className="cosmos-records" aria-label={tr('协作记录')}>
      <header>
        {!phone && rows.length > previewCount && (
          <button className="record-toggle" aria-expanded={expanded} aria-label={toggle}
            data-hint={toggle} onClick={togglePreview}>
            <ChevronRight size={15} />
          </button>
        )}
        {[tr('全部'), tr('任务'), tr('点名')].map((title, i) => (
          <button key={i} disabled={!counts[i]} aria-pressed={index === i} onClick={() => tab(i)}>
            {title}
            <small>{counts[i]}</small>
          </button>
        ))}
      </header>
      <div ref={ref} className="record-rows" data-preview={preview} key={key}
        style={{ '--record-height': rowHeight+'px' } as React.CSSProperties}
        onScroll={windowed ? event => {
          const next = Math.floor(Math.max(0, event.currentTarget.scrollTop) / (rowHeight * pageSize));
          if (page !== next) scroll({ key, page: next });
        } : undefined}>
        {start > 0 && <div aria-hidden="true" style={{height:start * rowHeight}} />}
        {rows.slice(start, end).map((row) => {
          if ('post' in row) {
            const p = row.post;
            return (
              <button key={'mention-' + p.messageId} className="record-note" onClick={() => show('board')}>
                <AtSign color={colors.mention} size={15} />
                <span className="fill clip">
                  <span className="clip">{p.mentions.map(name).join('、')}</span>
                  <small className="clip">{p.text}</small>
                </span>
                <small>
                  <Time at={p.at} />
                </small>
              </button>
            );
          }
          const t = row.task;
          return (
            <div key={'task-' + t.taskId} className="record-task">
              <GitBranch size={15} color={t.executor ? colors.execute : colors.delegate} />
              <div className="record-route">
                {participants(t).map((id, n) => (
                  <span key={id}>
                    {n > 0 && <ArrowRight size={12} />}
                    <button className="clip" aria-description={name(id)} onClick={() => focus(id)}>
                      {name(id)}
                    </button>
                  </span>
                ))}
              </div>
              <button
                onClick={() => open({ kind: 'task', taskId: t.taskId, botId: bot?.id ?? leaderId })}
                aria-description={t.title}
              >
                <small>T-{t.number}</small>
                <span className="clip">{t.title}</span>
                <small>
                  <Time at={t.updatedAt} />
                </small>
              </button>
            </div>
          );
        })}
        {windowed && end < rows.length && <div aria-hidden="true" style={{height:(rows.length-end) * rowHeight}} />}
      </div>
    </section>
  );
}
