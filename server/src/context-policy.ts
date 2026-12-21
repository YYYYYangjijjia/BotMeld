// Native window readings are snapshots. No cumulative or invoice counters.
import { Fault, record } from './common.ts';

export const nativeWindows = [0, 300_000, 400_000, 500_000, 1_000_000];
// Keep idle compaction and checkpoint rotation independent. Never infer a
// provider cache expiry from these preferences or override measured usage.
export const workerModes = { off: 0, frequent: 1, frequentOrIdle: 2 };
export const idleDefaults = {
  codex: 0,
  claude: 60,
  antigravity: 0, // Observe idle cache reads until a useful interval is established.
  codexReminder: 1,
  claudeReminder: 1,
  antigravityReminder: 1,
  codexRotation: workerModes.frequent,
  claudeRotation: workerModes.frequentOrIdle,
  antigravityRotation: workerModes.frequentOrIdle,
  minimum: 100_000,
  maximum: 200_000,
  claudeWindow: 0,
  antigravityWindow: 0,
};
export type IdlePolicy = typeof idleDefaults;

export function policyOverrides(input: unknown) {
  if (!record(input)) throw new Fault('invalid_option', 400);
  const overrides: Partial<IdlePolicy> = {};
  for (const [name, value] of Object.entries(input)) {
    if (!Object.hasOwn(idleDefaults, name) || typeof value !== 'number' || !Number.isSafeInteger(value))
      throw new Fault('invalid_option', 400);
    const valid = name.endsWith('Reminder') ? value === 0 || value === 1
      : name.endsWith('Rotation')
      ? Object.values(workerModes).includes(value)
      : name === 'claudeWindow'
        ? nativeWindows.includes(value)
        : name === 'antigravityWindow'
          ? [0, 300_000, 400_000, 512_000].includes(value)
          : name === 'minimum'
            ? value >= 64_000 && value <= 100_000
            : name === 'maximum'
              ? value >= 100_000 && value <= 1_000_000
              : value === 0 || (value >= 15 && value <= (name === 'claude' ? 60 : 360));
    if (!valid) throw new Fault('invalid_option', 400);
    overrides[name as keyof IdlePolicy] = value;
  }
  return overrides;
}

// Persist aggregate counts only. Never keep tool names, memory paths, or
// the raw get_context_usage payload. Deferred tools do not occupy the window.
const groups = [
  'messages',
  'system_tools',
  'mcp_tools',
  'memory_files',
  'skills',
  'system_prompt',
  'mcp_instructions',
  'autocompact_buffer',
  'free_space',
] as const;
export type Breakdown = Partial<Record<(typeof groups)[number], number>>;
function breakdown(items: unknown, capacity: number) {
  if (!Array.isArray(items)) return;
  const counts: Breakdown = {};
  for (const entry of items) {
    if (
      !record(entry) ||
      !groups.some((id) => id === entry.id) ||
      !positive(entry.tokens) ||
      entry.tokens > capacity
    )
      continue;
    const key = entry.id as keyof Breakdown;
    if (entry.kind !== (key === 'autocompact_buffer' ? 'buffer' : key === 'free_space' ? 'free' : 'used'))
      continue;
    counts[key] = entry.tokens;
  }
  return Object.keys(counts).length ? counts : undefined;
}

export type ContextReading = {
  contextTokens: number;
  capacity: number;
  threshold?: number;
  breakdown?: Breakdown;
};
export type CompactResult = { confirmed: boolean; reading?: ContextReading };
function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

export function claudeContext(data: unknown): ContextReading | undefined {
  if (!record(data)) return;
  const { totalTokens, autoCompactThreshold } = data;
  const capacity = data.rawMaxTokens ?? data.maxTokens;
  if (!positive(totalTokens) || !positive(capacity) || totalTokens > capacity) return;
  const detail = breakdown(data.categories, capacity);
  return {
    contextTokens: totalTokens,
    ...(detail && { breakdown: detail }),
    capacity,
    ...(data.isAutoCompactEnabled === true &&
      positive(autoCompactThreshold) &&
      autoCompactThreshold <= capacity && { threshold: autoCompactThreshold }),
  };
}

// Local evaluation points, never reported as the provider's own limits.
export function evaluationPoint(engine: string, capacity: number, threshold?: number, policy = idleDefaults) {
  const native = positive(threshold) && threshold <= capacity ? threshold : undefined;
  const relative = native ? native * (engine === 'claude' ? 0.8 : 0.75) : capacity * 0.75;
  return Math.max(policy.minimum, Math.min(policy.maximum, Math.floor(relative)));
}

export const minute = 60_000;
// Leave time to reopen a private host. Never infer the lifetime from plan or model.
export const idleLead = 5 * minute;
// Half of the pre-expiry wait, rounded down to five-minute intervals.
export const cooldown = (ttl = 60 * minute) =>
  Math.max(0, Math.floor((ttl - idleLead) / (10 * minute))) * 5 * minute;

export function worthCompacting(used: number, baseline?: number) {
  // First pass reserves 48K for retained context and summary overhead.
  // A subsequent pass must pay back even with the observed baseline.
  const retained = Math.max(48_000, (baseline ?? 0) + 8_000);
  return used - retained >= 32_000 && retained <= used / 2;
}
