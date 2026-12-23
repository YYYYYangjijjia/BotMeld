import { Fault, inputText, safeId, type Dict } from '../common.ts';
import type { Attributes, BoardTag } from './coordination.ts';
import type { Ledger } from './ledger.ts';
import { fields, identifiers, oneOf } from './model.ts';
import { value } from './notices.ts';

export const categories = [
  'message',
  'progress',
  'result',
  'exception',
  'risk',
  'change',
  'request',
  'handoff',
  'discussion',
  'decision',
] as const;
export const needs = ['inform', 'feedback', 'help', 'execute', 'review', 'decide', 'user'] as const;
export const importance = ['normal', 'important', 'critical'] as const;
export const urgency = ['normal', 'soon', 'urgent'] as const;
export const conditions = ['normal', 'blocked', 'waiting', 'restored', 'resolved'] as const;

// Preserve the first display spelling. Prefixes are cosmetic, but a trailing # (e.g. C#) matters.
const clean = (text: string) =>
  text
    .normalize('NFKC')
    .trim()
    .replace(/^[#\s]+/u, '')
    .replace(/\s+/gu, ' ');
const key = (name: string) => name.toLowerCase();
const displayName = (raw: unknown) => inputText(clean(inputText(raw)), 96);

export class Tags {
  private readonly ledger: Ledger;
  private readonly clock: () => number;
  private readonly lookup;

  constructor(l: Ledger, clock: () => number) {
    this.ledger = l;
    this.clock = clock;
    // Only the current spelling holds data. All previous spellings point directly
    // at it, including across multiple renames and merges. No post or rule rewrite.
    l.db.exec(`CREATE TABLE IF NOT EXISTS board_tags(
      project TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, data TEXT,
      PRIMARY KEY(project,name)
    ) STRICT;`);
    this.lookup = l.db.prepare(`
      SELECT t.data FROM board_tags a JOIN board_tags t ON t.project=a.project AND t.name=a.target
      WHERE a.project=? AND a.name=?
    `);
  }

  private find(project: string, name: string) {
    const row = this.lookup.get(project, key(name));
    return row && value<BoardTag>(row);
  }

  private save(project: string, tag: BoardTag) {
    const name = key(tag.name);
    this.ledger.db
      .prepare(
        `
      INSERT INTO board_tags VALUES(?,?,?,?)
      ON CONFLICT(project,name) DO UPDATE SET target=excluded.target, data=excluded.data
    `,
      )
      .run(project, name, name, JSON.stringify(tag));
    return tag;
  }

  private resolve(project: string, raw: unknown) {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > 32) throw new Fault('invalid_list', 400);
    const tags = new Map<string, BoardTag>();
    for (const item of raw) {
      const name = displayName(item);
      const tag = this.find(project, name) ?? { name, count: 0, lastAt: 0 };
      if (!tags.has(key(tag.name))) tags.set(key(tag.name), tag);
    }
    return [...tags.values()];
  }

  canonical(project: string, tags: unknown): string[] {
    return this.resolve(project, tags).map((tag) => key(tag.name));
  }

  parse(project: string, raw: unknown, decision: boolean): Attributes | undefined {
    if (raw === undefined) return decision ? { category: 'decision' } : undefined;
    fields(raw, ['category', 'importance', 'urgency', 'needs', 'condition', 'tags', 'taskId']);
    const attrs: Attributes = {};
    if (decision) attrs.category = 'decision';
    else if (raw.category !== undefined) {
      if (raw.category === 'decision') throw new Fault('decision_confirmation_required', 409);
      attrs.category = oneOf(raw.category, categories);
    }
    if (raw.importance !== undefined) attrs.importance = oneOf(raw.importance, importance);
    if (raw.urgency !== undefined) attrs.urgency = oneOf(raw.urgency, urgency);
    if (raw.condition !== undefined) attrs.condition = oneOf(raw.condition, conditions);
    if (raw.taskId !== undefined) attrs.taskId = safeId(raw.taskId);
    const flags = identifiers(raw.needs).map((item) => oneOf(item, needs));
    if (flags.length) attrs.needs = flags;
    const tags = this.resolve(project, raw.tags).map((tag) => tag.name);
    if (tags.length) attrs.tags = tags;
    return Object.keys(attrs).length ? attrs : undefined;
  }

  record(project: string, attrs?: Attributes) {
    if (!attrs?.tags?.length) return;
    const now = this.clock();
    for (const tag of this.resolve(project, attrs.tags))
      this.save(project, { ...tag, count: tag.count + 1, lastAt: now });
  }

  list(project: string, query = ''): BoardTag[] {
    const term = key(clean(query));
    return this.ledger.db
      .prepare('SELECT data FROM board_tags WHERE project=? AND data IS NOT NULL')
      .all(project)
      .map(value<BoardTag>)
      .filter(
        (t) =>
          !term ||
          [t.name, ...(t.aliases ?? []), t.description ?? ''].some((s) => key(clean(s)).includes(term)),
      )
      .sort(
        (a, b) => Number(!!a.archived) - Number(!!b.archived) || b.count - a.count || b.lastAt - a.lastAt,
      );
  }

  // Board commands wrap this change and the command receipt in the same transaction.
  command(project: string, c: Dict): BoardTag {
    const tag = this.find(project, displayName(c.name));
    if (!tag) throw new Fault('tag_not_found', 404);
    const action = oneOf(c.action, ['rename', 'merge', 'archive', 'restore', 'describe'] as const);
    if (action === 'describe') {
      if (c.description === '' || c.description === undefined) delete tag.description;
      else tag.description = inputText(c.description, 600).trim();
    } else if (action === 'archive') tag.archived = true;
    else if (action === 'restore') delete tag.archived;
    else {
      let name = displayName(c.target);
      const target = this.find(project, name);
      const same = target?.name === tag.name;
      if (action === 'merge') {
        if (!target) throw new Fault('tag_not_found', 404);
        if (same) return tag;
        name = target.name;
        tag.count += target.count;
        tag.lastAt = Math.max(tag.lastAt, target.lastAt);
        tag.description = target.description ?? tag.description;
        tag.archived = target.archived;
      } else if (target && !same) throw new Fault('tag_already_exists', 409);
      const aliases = [tag.name, ...(tag.aliases ?? []), ...(target?.aliases ?? [])];
      tag.aliases = [...new Set(aliases.filter((s) => key(s) !== key(name)))];
      this.ledger.db
        .prepare('UPDATE board_tags SET target=?,data=NULL WHERE project=? AND target=?')
        .run(key(name), project, key(tag.name));
      tag.name = name;
    }
    return this.save(project, tag);
  }
}
