import { Fault } from '../common.ts';
import type { Member } from './model.ts';

export type Provider = 'codex' | 'claude' | 'antigravity';
export type ModelDefaults = Partial<Record<Provider, { model: string; effort?: string }>>;

// Machine-specific selectors live outside the repo. ACP encodes reasoning
// levels in the model id. Never pass it a separate effort flag.
export function modelDefaults(env: NodeJS.ProcessEnv): ModelDefaults {
  const result: ModelDefaults = {};
  for (const key of ['codex', 'claude', 'antigravity'] as const) {
    const prefix = 'BOTMELD_DEFAULT_' + key.toUpperCase();
    const model = env[prefix + '_MODEL'];
    const effort = env[prefix + '_EFFORT'];
    if (!model && !effort) continue;
    if (!model || !/^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(model) ||
        (effort && (key === 'antigravity' || !/^[a-z][a-z0-9_-]{0,30}$/.test(effort))))
      throw new Fault('invalid_model_default');
    result[key] = { model, ...(effort && { effort }) };
  }
  return result;
}

// Apply defaults at read / dispatch only. Do not turn an inherited setting
// into a permanent override when someone edits a name or avatar.
export function effectiveMember(m: Member, defaults: ModelDefaults): Member {
  const preference = defaults[m.provider ?? 'codex'];
  if (!preference || (m.model && m.model !== preference.model)) return m;
  return { ...m, model: preference.model, effort: m.effort ?? preference.effort };
}
