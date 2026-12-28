import { useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import type { Results } from './api.ts';
import { locale, tr, translated } from './locale.ts';
import { Empty, Field, Icon, Time } from './shared.tsx';

type Note = Results['memory']['items'][number];
const author = translated({ bot: 'Bot', human: '用户', dream: '记忆整理', legacy: '来源未记录' });
const orders = translated({ updated: '最近更新', oldest: '最早更新', reads: '读取最多', readAt: '最近读取', title: '按标题排序' });
const empty = { query: '', titleOnly: false, createdBy: '', editedBy: '', tag: '', from: '', to: '' };
const name = (n: Note) => n.title || Array.from(n.text.trim()).slice(0, 24).join('');
const byReads = (a: Note, b: Note) => (b.readCount || 0) - (a.readCount || 0)
  || (b.lastReadAt || 0) - (a.lastReadAt || 0) || b.updatedAt - a.updatedAt;

function dateKey(at: number) {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

function Entry({ note, mode, children }: {note: Note; mode: 'reads' | 'recent' | 'readAt'; children: ReactNode}) {
  return <details className="member-note">
    <summary>
      <ChevronDown size={14} aria-hidden />
      <span>{name(note)}</span>
      {mode === 'reads' ? <small>{tr('{0} 次', note.readCount || 0)}</small> :
        mode === 'readAt' ? <small>{note.lastReadAt ? <Time at={note.lastReadAt} /> : '—'}</small> :
          <small><Time at={note.updatedAt} /></small>}
    </summary>
    {children}
  </details>;
}

export function NoteInfo({ note }: { note: Note }) {
  if (note.readCount === undefined) return null;
  return <div className="note-info">
    {note.tags && <small>{note.tags.split(',').map(t => '#' + t).join('  ')}</small>}
    <small>{tr('创建者')} · {author[note.createdBy]}
      {note.editedBy && <>　{tr('最后修改')} · {author[note.editedBy]}</>}
    </small>
    <small>{tr('主动读取 {0} 次', note.readCount)}
      {!!note.lastReadAt && <> · {tr('上次读取')} <Time at={note.lastReadAt} full /></>}
    </small>
  </div>;
}

export function MemberMemories({ notes, render, extra, disabled }: {
  notes: Note[]; render: (note: Note) => ReactNode; extra: ReactNode; disabled: boolean;
}) {
  const [searching, search] = useState(false);
  const [filter, set] = useState(empty);
  const [filters, expand] = useState(false);
  const [order, sort] = useState<keyof typeof orders>('updated');
  const active = Object.keys(empty).filter(k => k !== 'query' && filter[k as keyof typeof empty]).length;
  if (!searching) {
    const popular = notes.filter(n => n.readCount > 0 && n.visibility !== 'human' && n.source?.valid !== false)
      .sort(byReads).slice(0, 3);
    const recent = notes.filter(n => !popular.includes(n)).slice(0, 5);
    return <>
      <button className="note-launch" disabled={disabled} onClick={() => search(true)}>
        <Search size={16} />{tr('检索记忆')}<small>{tr('全部 {0} 条',notes.length)}</small>
      </button>
      {extra}
      {!!popular.length && <section className="note-group">
        <h4>{tr('常用记忆')}</h4>
        {popular.map(n => <Entry key={n.id} note={n} mode="reads">{render(n)}</Entry>)}
      </section>}
      {!!recent.length && <section className="note-group">
        <h4>{tr('最近更新')}</h4>
        {recent.map(n => <Entry key={n.id} note={n} mode="recent">{render(n)}</Entry>)}
      </section>}
    </>;
  }
  const q = filter.query.trim().toLowerCase();
  const matching = notes.filter(n => {
    if (filter.createdBy && n.createdBy !== filter.createdBy) return false;
    if (filter.editedBy && n.editedBy !== filter.editedBy) return false;
    if (filter.tag && !n.tags?.split(',').includes(filter.tag)) return false;
    if (filter.from && dateKey(n.updatedAt) < filter.from) return false;
    if (filter.to && dateKey(n.updatedAt) > filter.to) return false;
    return !q || [name(n), ...filter.titleOnly ? [] : [n.text, n.tags || '']].some(s => s.toLowerCase().includes(q));
  });
  if (order === 'reads') matching.sort(byReads);
  if (order === 'oldest') matching.sort((a,b) => a.updatedAt - b.updatedAt);
  if (order === 'readAt') matching.sort((a,b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
  if (order === 'title') matching.sort((a,b) => name(a).localeCompare(name(b),locale()));
  const tags = [...new Set(notes.flatMap(n => n.tags ? n.tags.split(',') : []))];
  return <section className="note-search">
    <div className="note-tools">
      <Icon icon={ArrowLeft} label={tr('返回成员记忆')} onClick={() => { search(false); set(empty); expand(false); sort('updated'); }} />
      <input type="search" aria-label={tr('检索记忆')} placeholder={tr('搜索标题、正文或标签')}
        value={filter.query} onChange={e => set({...filter,query:e.target.value})} />
      <button className="link" aria-expanded={filters} aria-label={tr('筛选记忆')} onClick={() => expand(!filters)}>
        <SlidersHorizontal size={16}/>{active || null}
      </button>
    </div>
    {filters && <div className="note-filters">
      <label><input type="checkbox" checked={filter.titleOnly} onChange={e => set({...filter,titleOnly:e.target.checked})} />{tr('只搜标题')}</label>
      <button className="link" onClick={() => set({...empty,query:filter.query})}><X size={13}/>{tr('清除筛选')}</button>
      {(['createdBy','editedBy'] as const).map(key => <Field key={key} label={key==='createdBy'?tr('创建者'):tr('最后修改')}>
        <select value={filter[key]} onChange={e => set({...filter,[key]:e.target.value})}>
          <option value="">{tr('全部')}</option>
          {(Object.keys(author) as (keyof typeof author)[]).filter(k => key === 'createdBy' || k==='human' || k==='bot')
            .map(k => <option key={k} value={k}>{author[k]}</option>)}
        </select>
      </Field>)}
      <Field label={tr('更新起始日')}><input type="date" value={filter.from} max={filter.to} onChange={e => set({...filter,from:e.target.value})}/></Field>
      <Field label={tr('更新截止日')}><input type="date" value={filter.to} min={filter.from} onChange={e => set({...filter,to:e.target.value})}/></Field>
      {(tags.length > 0 || filter.tag) && <Field label={tr('标签')}>
        <select value={filter.tag} onChange={e => set({...filter,tag:e.target.value})}>
          <option value="">{tr('全部')}</option>
          {tags.map(t => <option key={t}>{t}</option>)}
        </select>
      </Field>}
    </div>}
    <div className="note-tools">
      <small className="fill" aria-live="polite">{tr('{0} 条记忆',matching.length)}</small>
      <select aria-label={tr('记忆排序')} value={order} onChange={e => sort(e.target.value as typeof order)}>
        {(Object.keys(orders) as (keyof typeof orders)[]).map(k => <option key={k} value={k}>{orders[k]}</option>)}
      </select>
    </div>
    {!matching.length && <Empty>{tr('尚无匹配项')}</Empty>}
    {matching.map(n => <Entry key={n.id} note={n} mode={order==='reads'||order==='readAt'?order:'recent'}>{render(n)}</Entry>)}
  </section>;
}
