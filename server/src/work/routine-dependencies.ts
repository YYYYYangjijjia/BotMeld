import { Fault, inputText, safeId } from '../common.ts';
import type { Member, Task } from './model.ts';
import type { Routine } from './routines.ts';
import type { WorkService } from './service.ts';

type Plan = Pick<Routine, 'mode' | 'projects' | 'dependencies' | 'workerId'>;
type Choice = {
  id: string;
  name: string;
  issue?: 'missing' | 'incompatible';
  requires?: string[];
  version?: number;
};

export function dependencyIds(input: unknown) {
  if (input === undefined) return;
  if (!Array.isArray(input) || input.length > 12) throw new Fault('invalid_routine', 400);
  const ids = [...new Set(input.map(value => inputText(value, 212)))];
  if (ids.some(id => !/^(skill|tool|extension):/.test(id))) throw new Fault('invalid_routine', 400);
  return ids.length ? ids : undefined;
}

// Resolve only explicitly named capabilities. A service is selected by its
// individual tool, never by granting every action available on that service.
export function routineChoices(work: WorkService, owner: Member, plan: Plan, actual?: Member) {
  const selected = new Set(plan.projects.map(p => p.id));
  const worker = plan.mode === 'worker' || plan.mode === 'track';
  const actor = actual ?? (plan.workerId ? work.ledger.lookup(plan.workerId) : owner);
  if (!actor || actor.departure || owner.quick || owner.archived || owner.departure) return [];
  const executor = work.ledger.effective(actor);
  const choices: Choice[] = [];
  const ids = plan.dependencies;
  const available = new Set<string>();
  for (const t of work.connections?.routineTools(owner, executor, selected, worker) ?? []) {
    const id = 'tool:' + t.id;
    choices.push({ id, name: t.service + ' · ' + t.name, version: t.version });
    // Only requested tools are delegated to a Worker. A Skill's declared
    // prerequisites may narrow the set; they never expand it implicitly.
    if (!worker || ids?.includes(id)) {
      available.add(t.name);
      available.add(t.id);
    }
  }
  if (!ids || ids.some(id => id.startsWith('skill:'))) {
    for (const s of work.library?.routineSkills(owner, executor, selected, available) ?? [])
      choices.push({ id: 'skill:' + s.id, name: s.name, requires: s.requires,
        issue: s.status === 'incompatible' || s.status === 'missing' ? s.status : undefined });
  }
  if (!executor.provider && (!ids || ids.some(id => id.startsWith('extension:')))) {
    try {
      for (const e of work.decisions.harness?.read({ memberId: executor.id }).extensions ?? [])
        if (e.enabled) choices.push({ id: 'extension:' + e.key, name: e.name });
    } catch (error) {
      // Invalid native configuration must not stop another member's clock.
      if (!(error instanceof Fault && ['invalid_codex_config','unsupported_config_key'].includes(error.code))) throw error;
    }
  }
  return choices;
}

export function missingDependencies(work: WorkService, owner: Member, plan: Plan, task?: Task) {
  if (!plan.dependencies?.length) return [];
  const worker = task?.executorId ? work.ledger.lookup(task.executorId) : undefined;
  const options = routineChoices(work, owner, plan, worker);
  return plan.dependencies.flatMap(id => {
    const option = options.find(o => o.id === id);
    let issue: string | undefined = option ? option.issue : 'unavailable';
    if (task && id.startsWith('tool:') &&
        !task.toolGrants?.some(g => 'tool:' + g.id === id && g.version === option?.version))
      issue = 'unavailable';
    if (task && id.startsWith('skill:') && !task.skillIds?.includes(id.slice(6))) issue = 'unavailable';
    return issue ? [{ id, issue }] : [];
  });
}

export function taskGrants(ids: string[] | undefined) {
  const skillIds = ids?.filter(id => id.startsWith('skill:')).map(id => safeId(id.slice(6)));
  const toolIds = ids?.filter(id => id.startsWith('tool:')).map(id => id.slice(5));
  return {
    ...(skillIds?.length && { skillIds }),
    ...(toolIds?.length && { toolIds }),
  };
}
