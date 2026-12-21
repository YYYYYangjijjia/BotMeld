import { record, type Dict } from './common.ts';

// These are model token counters, not prices, quota points or context occupancy.
// Missing counters remain unknown. "fresh" excludes cache reads and writes.
export type Tokens = { fresh: number | null; output: number; reads: number | null; writes: number | null };
export type Sample = Tokens & { observations: number };
const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null);

export function codexReading(usage: Dict) {
  if (!record(usage.last) || !record(usage.total)) return;
  const marker = count(usage.total.totalTokens);
  const input = count(usage.last.inputTokens);
  const reads = count(usage.last.cachedInputTokens);
  const output = count(usage.last.outputTokens);
  if (input === null || output === null || !marker || (reads !== null && reads > input)) return;
  // last belongs to this inference, total is the thread's cumulative watermark.
  // In particular do not charge the whole thread on a resume.
  return { marker, fresh: reads === null ? null : input - reads, output, reads };
}

function counters(raw: unknown, claude: boolean): Tokens | undefined {
  if (!record(raw)) return;
  const fresh = count(claude ? raw.input_tokens : raw.inputTokens);
  const output = count(claude ? raw.output_tokens : raw.outputTokens);
  if (fresh === null || output === null) return;
  return {
    fresh,
    output,
    reads: count(claude ? raw.cache_read_input_tokens : raw.cachedReadTokens),
    writes: count(claude ? raw.cache_creation_input_tokens : raw.cachedWriteTokens),
  };
}

const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
function sum(a: Sample | undefined, b: Sample): Sample {
  return !a
    ? b
    : {
        observations: a.observations + b.observations,
        fresh: plus(a.fresh, b.fresh),
        output: a.output + b.output,
        reads: plus(a.reads, b.reads),
        writes: plus(a.writes, b.writes),
      };
}

// One instance per logical turn. Only numerical snapshots ever leave this adapter.
export class PromptMeter {
  // Per-frame estimate, never derived from the cumulative prompt/turn totals.
  // undefined = no new inference, null = its input breakdown is incomplete.
  lastClaudeInput?: number | null;
  private lastAssistant?: string;
  private completed?: Sample;
  private current?: Sample;
  private readonly messages = new Map<string, Sample>();
  private readonly results = new Set<string>();

  private finish() {
    if (this.current) this.completed = sum(this.completed, this.current);
    this.current = undefined;
    this.messages.clear();
  }

  claude(d: Dict) {
    this.lastClaudeInput = undefined;
    if (d.type === 'assistant' && !d.isReplay && record(d.message) && typeof d.message.id === 'string') {
      const tokens = counters(d.message.usage, true);
      if (!tokens) return;
      // A response can be split across several blocks with the same message ID.
      const update = { ...tokens, observations: 1 };
      const existing = this.messages.has(d.message.id);
      if (!existing) this.lastAssistant = d.message.id;
      if (d.message.id === this.lastAssistant)
        this.lastClaudeInput = count(plus(plus(tokens.fresh, tokens.reads), tokens.writes));
      this.messages.set(d.message.id, update);
      if (!existing) this.current = sum(this.current, update);
      else {
        this.current = undefined;
        for (const sample of this.messages.values()) this.current = sum(this.current, sample);
      }
      if (this.current) return sum(this.completed, this.current);
      return;
    }
    if (d.type !== 'result') return;
    if (typeof d.uuid === 'string') {
      if (this.results.has(d.uuid)) return;
      this.results.add(d.uuid);
    }
    // result.usage covers the prompt. modelUsage may include prior prompts.
    const final = counters(d.usage, true);
    if (final) this.current = { ...final, observations: this.messages.size };
    this.finish();
    return this.completed;
  }

  acp(raw: unknown, final = false) {
    const tokens = counters(raw, false);
    // Both _meta.antigravity.turnUsage and the final response report cumulative
    // counters within ONE prompt. outputTokens already includes thoughtTokens.
    if (tokens && (tokens.output || tokens.fresh || tokens.reads || tokens.writes)) {
      const last = this.current;
      const changed =
        !last ||
        last.fresh !== tokens.fresh ||
        last.output !== tokens.output ||
        last.reads !== tokens.reads ||
        last.writes !== tokens.writes;
      if (changed) this.current = { ...tokens, observations: (last?.observations ?? 0) + (final ? 0 : 1) };
      if (!changed && !final) return;
    } else if (!final) return;
    if (final) {
      this.finish(); // A report-only follow-up starts another prompt in this turn.
      return this.completed;
    }
    if (this.current) return sum(this.completed, this.current);
  }
}
