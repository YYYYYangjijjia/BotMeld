import { Fault, inputText, safeId, type Dict } from '../common.ts';
import type { Attributes, Rule } from './coordination.ts';
import type { Incidents } from './incidents.ts';
import type { Ledger } from './ledger.ts';
import { identifiers, localId, oneOf, positive, terminal, type Member } from './model.ts';
import { value } from './notices.ts';
import { categories, conditions, importance, needs, urgency, type Tags } from './tags.ts';

export const ruleFields = [
  'ruleId',
  'create',
  'mode',
  'types',
  'author',
  'wake',
  'expiresAt',
  'tags',
  'needs',
  'importance',
  'urgency',
  'condition',
  'role',
  'priority',
  'purpose',
  'instructions',
  'until',
  'taskIds',
  'endOn',
  'eventId',
];
const optionalText = (v: unknown, size: number) => (v === undefined ? undefined : inputText(v, size).trim());
const optional = <T extends string>(v: unknown, options: readonly T[]) =>
  v === undefined ? undefined : oneOf(v, options);
const eligible = (scale: readonly string[], min?: string, actual?: string) =>
  !min || scale.indexOf(actual ?? 'normal') >= scale.indexOf(min);
const intersects = (filter?: string[], values?: string[]) =>
  !filter?.length || filter.some((f) => values?.includes(f));

// A second turn can use a different command ID for exactly the same duty.
// Compare parsed fields, allowing for order in set-valued filters only.
function duty(rule: Rule) {
  return JSON.stringify([rule.mode, rule.author, rule.wake, rule.expiresAt,
    rule.types.toSorted(), rule.tags?.toSorted() ?? [], rule.needs?.toSorted() ?? [],
    rule.importance, rule.urgency, rule.condition, rule.role, rule.priority, rule.purpose,
    rule.instructions, rule.until, rule.taskIds?.toSorted() ?? [], rule.endOn, rule.eventId, rule.epoch]);
}

export class Subscriptions {
  readonly l: Ledger;
  readonly tags: Tags;
  readonly events: Incidents;
  private readonly clock: () => number;
  constructor(l: Ledger, tags: Tags, events: Incidents, clock: () => number) {
    this.l = l;
    this.tags = tags;
    this.events = events;
    this.clock = clock;
    // Keep the single-rule slot for older clients. They cannot replace named rules.
    l.db.exec(`CREATE TABLE IF NOT EXISTS board_rules(
      id TEXT PRIMARY KEY, project TEXT NOT NULL, member TEXT NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS board_rules_member ON board_rules(project,member);`);
    events.availableRule = (project, id, member, eventId) =>
      this.current(project, member, [id]).some((r) => !r.claimed || r.claimed === eventId);
    events.onFallback = (project, id, member, eventId) =>
      this.consume(this.current(project, member, [id]), eventId);
  }
  legacy(project: string, member: string) {
    const row = this.l.db
      .prepare('SELECT data FROM subscriptions WHERE project=? AND member=?')
      .get(project, member);
    if (row) return { ...value<Rule>(row), legacy: true };
  }
  private rows(project: string, member?: string) {
    const sql = member ? ' AND member=?' : '';
    const args = member ? [project, member] : [project];
    return this.l.db
      .prepare(
        `SELECT data,1 as legacy FROM subscriptions WHERE project=?${sql}
      UNION ALL SELECT data,0 as legacy FROM board_rules WHERE project=?${sql}`,
      )
      .all(...args, ...args)
      .map((row) => ({ ...value<Rule>(row), legacy: !!row.legacy }));
  }
  private reason(s: Rule, finalTask?: string) {
    if (s.mode === 'off') return 'off';
    if (s.expiresAt !== undefined && s.expiresAt <= this.clock()) return 'expired';
    const m = this.l.lookup(s.memberId);
    if (!m || m.archived || m.departure || m.role === 'worker') return 'inactive';
    if (s.epoch !== undefined && this.l.grant(s.memberId, s.projectId).epoch !== s.epoch) return 'revoked';
    if (s.eventId) {
      const event = this.events.get(s.projectId, s.eventId);
      if (!event || event.state === 'resolved') return 'resolved';
    }
    if (s.taskIds?.length) {
      const done = s.taskIds.map((id) => {
        const t = this.l.findTask(id);
        // A submitted report can still be awaiting delivery when its task is accepted.
        return !t || t.stale || (terminal(t) && !(t.status === 'accepted' && id === finalTask));
      });
      if (s.endOn === 'any' ? done.some(Boolean) : done.every(Boolean)) return 'finished';
    }
  }
  list(project: string, viewer?: Member, history = false) {
    const items: Rule[] = [];
    for (const s of this.rows(project)) {
      const reason = this.reason(s) ?? (s.claimed ? 'matched' : undefined);
      if (reason && !history) continue;
      if (viewer && viewer.id !== s.memberId) {
        if (reason || s.epoch !== undefined) continue;
        delete s.instructions;
        delete s.until;
      }
      items.push({ ...s, active: !reason, reason });
    }
    return items;
  }
  current(project: string, member: string, ids: string[], finalTask?: string) {
    if (!ids.length) return [];
    return this.rows(project, member).filter((s) => ids.includes(s.id) && !this.reason(s, finalTask));
  }
  private save(s: Rule) {
    const db = this.l.db;
    if (s.legacy)
      db.prepare('INSERT OR REPLACE INTO subscriptions VALUES(?,?,?)').run(
        s.projectId,
        s.memberId,
        JSON.stringify(s),
      );
    else
      db.prepare('INSERT OR REPLACE INTO board_rules VALUES(?,?,?,?)').run(
        s.id,
        s.projectId,
        s.memberId,
        JSON.stringify(s),
      );
  }
  change(m: Member, project: string, c: Dict, agent: boolean) {
    const id = c.ruleId === undefined ? undefined : safeId(c.ruleId);
    const old = id
      ? this.rows(project, m.id).find((r) => r.id === id)
      : c.create
        ? undefined
        : this.legacy(project, m.id);
    if (id && !old) throw new Fault('subscription_changed', 409);
    const mode = oneOf(c.mode, ['always', 'once', 'off'] as const);
    if (m.role !== 'bot' && !(old && mode === 'off' && !agent)) throw new Fault('bot_required', 409);
    const grant = m.scope.kind === 'private' ? this.l.grant(m.id, project) : undefined;
    if (
      agent &&
      (old?.owner === 'user' ||
        (grant &&
          (!this.l.visitsAllowed(project) || (grant.mode === 'view' && !grant.automatic) || grant.untilTurn)))
    )
      throw new Fault('human_preference', 403);
    if (c.wake !== undefined && typeof c.wake !== 'boolean') throw new Fault('invalid_subscription', 400);
    const closing = mode === 'off' && old;
    // A topic alone must also catch tagged exceptions and progress. Only
    // the legacy single slot defaults to ordinary posts when types is omitted.
    const legacy = old?.legacy ?? !c.create;
    const types = identifiers(c.types ?? (legacy ? ['message'] : [])).map((v) => oneOf(v, categories));
    const author = c.author === undefined ? undefined : safeId(c.author);
    if (!closing && author && author !== 'user') {
      const a = this.l.member(author);
      if (a.scope.kind !== 'project' || a.scope.id !== project || a.departure)
        throw new Fault('project_not_found', 404);
    }
    const expiresAt = c.expiresAt === undefined ? undefined : positive(c.expiresAt);
    if (!closing && expiresAt !== undefined && expiresAt <= this.clock())
      throw new Fault('invalid_time', 400);
    const taskIds = identifiers(c.taskIds, 64);
    if (!closing)
      for (const taskId of taskIds) {
        const t = this.l.require(m, taskId);
        if (t.scope.kind !== 'project' || t.scope.id !== project) throw new Fault('task_not_found', 404);
      }
    const eventId = c.eventId === undefined ? undefined : safeId(c.eventId);
    if (!closing && eventId && !this.events.get(project, eventId)) throw new Fault('event_not_found', 404);
    const s: Rule = {
      types,
      author,
      expiresAt,
      wake: typeof c.wake === 'boolean' ? c.wake : !grant,
      tags: this.tags.parse(project, { tags: c.tags }, false)?.tags,
      needs: identifiers(c.needs).map((v) => oneOf(v, needs)),
      importance: optional(c.importance, importance),
      urgency: optional(c.urgency, urgency),
      condition: optional(c.condition, conditions),
      role: optional(c.role, ['lead', 'assist', 'backup', 'watch'] as const),
      priority: optional(c.priority, ['high', 'normal', 'low'] as const),
      purpose: optionalText(c.purpose, 400),
      instructions: optionalText(c.instructions, 2000),
      until: optionalText(c.until, 600),
      taskIds,
      endOn: optional(c.endOn, ['any', 'all'] as const),
      eventId,
      ...(closing ? old : {}),
      mode,
      owner: agent ? 'agent' : 'user',
      projectId: project,
      memberId: m.id,
      id: localId('sub', c.id),
      epoch: grant?.epoch,
      legacy,
    };
    if (agent && !old && !legacy && mode !== 'off') {
      const requested = duty(s);
      const existing = this.rows(project, m.id).find(r =>
        !r.legacy && !r.claimed && duty(r) === requested && !this.reason(r));
      if (existing) return existing;
    }
    // Rotate the ID on edit so queued notifications cannot inherit different instructions.
    if (old && !old.legacy) this.l.db.prepare('DELETE FROM board_rules WHERE id=?').run(old.id);
    this.save(s);
    this.l.store.append(m.sessionId, {
      type: 'board.subscription',
      memberId: m.id,
      projectId: project,
      mode,
      subscriptionId: s.id,
    });
    return s;
  }
  match(project: string, author: string, attrs: Attributes, mentions?: string[], skip?: Set<string>,
    restoredIncident?: string) {
    const matches: Rule[] = [];
    const type = attrs.category ?? 'message';
    const tags = this.tags.canonical(project, attrs.tags);
    for (const s of this.rows(project)) {
      // A recovery wait must not be consumed by another incident or by a
      // free-form post that merely claims a resource is back online.
      if ((s.condition === 'restored' ? s.eventId : undefined) !== restoredIncident) continue;
      if (
        s.memberId === author ||
        s.claimed ||
        skip?.has(s.memberId) ||
        (s.author && s.author !== author) ||
        (s.types.length && !s.types.includes(type)) ||
        this.reason(s)
      )
        continue;
      // A broad feed does not eavesdrop on ordinary handoffs. Explicit topics
      // (including exceptions) are independent of who was asked to act.
      if (
        mentions?.length &&
        !(mentions.includes(s.memberId) && (!s.legacy || s.author === author)) &&
        !(
          s.tags?.length ||
          s.condition ||
          s.needs?.length ||
          s.importance ||
          s.urgency ||
          (type !== 'message' && s.types.includes(type))
        )
      )
        continue;
      if (
        !intersects(this.tags.canonical(project, s.tags), tags) ||
        !intersects(s.needs, attrs.needs) ||
        !eligible(importance, s.importance, attrs.importance) ||
        !eligible(urgency, s.urgency, attrs.urgency) ||
        (s.condition && s.condition !== (attrs.condition ?? 'normal'))
      )
        continue;
      matches.push(s);
    }
    return matches;
  }
  consume(rules: Rule[], key: string) {
    for (const s of rules) if (s.mode === 'once') this.save({ ...s, claimed: key });
  }
}
