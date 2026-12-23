import type { Rule } from './api.ts';

export function subscriptionParams(rule: Partial<Rule>, sessionId: string, projectId: string) {
  return {
    kind: 'subscribe',
    sessionId,
    projectId,
    ...(rule.id ? { ruleId: rule.id } : { create: true }),
    mode: rule.mode ?? 'always',
    types: rule.types ?? [],
    wake: rule.wake ?? true,
    author: rule.author || undefined,
    tags: rule.tags?.length ? rule.tags : undefined,
    needs: rule.needs?.length ? rule.needs : undefined,
    importance: rule.importance || undefined,
    urgency: rule.urgency || undefined,
    condition: rule.condition || undefined,
    role: rule.role,
    priority: rule.priority,
    purpose: rule.purpose?.trim() || undefined,
    instructions: rule.instructions?.trim() || undefined,
    until: rule.until?.trim() || undefined,
    expiresAt: rule.expiresAt,
    taskIds: rule.taskIds?.length ? rule.taskIds : undefined,
    endOn: rule.taskIds?.length ? (rule.endOn ?? 'all') : undefined,
    eventId: rule.eventId || undefined,
  };
}

export function localTime(epoch?: number) {
  if (!epoch) return '';
  const d = new Date(epoch);
  return new Date(epoch - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function activeRule(rule: Rule, now: number) {
  return (
    rule.mode !== 'off' && rule.active !== false && !rule.claimed && (!rule.expiresAt || rule.expiresAt > now)
  );
}

export function splitTags(text: string) {
  const names = new Map<string, string>();
  for (const raw of text.normalize('NFKC').split(/[,，、\n]+/)) {
    const name = raw.trim().replace(/^#+/, '').trim().replace(/\s+/g, ' ');
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}
export function invalidTags(tags: string[] = []) {
  return tags.length > 32 || tags.some((t) => t.length > 96);
}
