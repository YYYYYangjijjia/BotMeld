import type { Engine } from './api.ts';

type Group = NonNullable<Engine['groups']>[number];
type Window = NonNullable<Engine['quota']>['primary'];

export function selectedModel(engine: Engine | undefined, id?: string) {
  return engine?.models.find(m => id ? m.id === id : m.isDefault);
}

// Antigravity's /usage lists pools, not ACP model IDs. Only match an
// unambiguous family. A Claude model here uses Google's pool, not Claude Code.
function family(text: string) {
  return text.toLowerCase().match(/^(gemini|claude|gpt)(?:[^a-z0-9]|$)/)?.[1];
}
export function quotaGroup(engine: Engine | undefined, id?: string): Group | undefined {
  const groups = engine?.groups;
  if (!groups?.length) return;
  const model = selectedModel(engine, id);
  const key = (id || model?.id || '').toLowerCase();
  const exact = groups.filter(g => [key, model?.name.toLowerCase()].includes(g.label.toLowerCase()));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const provider = family(key) ?? family(model?.name ?? '');
  const families = (g: Group) => g.label.toLowerCase().split(/[\s+/,&]+/)
    .filter(word => word && !['and', 'model', 'models'].includes(word));
  if (provider) {
    const matches = groups.filter(g => {
      const names = families(g);
      return names.includes(provider) && names.every(name => family(name) === name);
    });
    if (matches.length === 1) return matches[0];
  }
  // Older CLIs may expose one unlabelled account-wide bucket.
  if (groups.length === 1 && /^(?:all|shared|default|global|account)(?: models)?$/i.test(groups[0].label))
    return groups[0];
}

export function validMeter(q: Window | undefined, now = Date.now()) {
  return q && Number.isFinite(q.remainingPercent) && q.remainingPercent >= 0 && q.remainingPercent <= 100 &&
    (q.resetsAt == null || q.resetsAt * 1000 > now) ? q : null;
}

export function remaining(engine: Engine | undefined, model?: string, now = Date.now()) {
  if (!engine?.signedIn) return;
  const quota = engine.groups?.length ? quotaGroup(engine, model) : engine.quota;
  const primary = validMeter(quota?.primary, now);
  const secondary = validMeter(quota?.secondary, now);
  return secondary?.remainingPercent === 0 ? 0 : primary?.remainingPercent ?? secondary?.remainingPercent;
}
