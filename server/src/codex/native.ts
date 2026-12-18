import { Fault, record, type Dict } from '../common.ts';
import type { Wire } from './wire.ts';

// Lifecycle belongs to Codex. This adapter keeps only unresolved observations
// from the parent. No child becomes a BotMeld session or receives a command.
const ended = new Set(['completed', 'interrupted', 'errored', 'shutdown']);
export class NativeActivity {
  private readonly active = new Set<string>();
  private readonly starting = new Set<string>();
  private observed = false;
  get pending() {
    return this.active.size > 0 || this.starting.size > 0;
  }
  begin() {
    this.observed = this.pending;
  }
  observe(item: Dict, started: boolean) {
    if (item.type === 'subAgentActivity' && typeof item.agentThreadId === 'string') {
      this.observed = true;
      const id = item.agentThreadId;
      if (ended.has(String(item.kind))) this.active.delete(id);
      else if (item.kind === 'started') this.active.add(id);
      return;
    }
    if (item.type !== 'collabAgentToolCall' || typeof item.id !== 'string') return;
    const activates = ['spawnAgent', 'resumeAgent', 'followupTask', 'sendInput'].includes(String(item.tool));
    const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
    const states = record(item.agentsStates) ? item.agentsStates : {};
    if (activates) {
      this.observed = true;
      if (started) this.starting.add(item.id);
      else this.starting.delete(item.id);
      if (item.status !== 'failed') {
        for (const id of ids) if (typeof id === 'string' && id) this.active.add(id);
        if (!ids.length && !Object.keys(states).length && item.status !== 'interrupted')
          this.starting.add(item.id);
      }
    }
    // A completed spawn RPC says nothing about whether its recipient ended.
    for (const [id, state] of Object.entries(states)) {
      if (record(state) && ended.has(String(state.status))) this.active.delete(id);
      else if (activates) this.active.add(id);
    }
  }
  async status(wire: Wire) {
    if (!this.observed && !this.pending) return;
    // A parent interruption is sent exactly once. If a terminal activity was
    // missing, ask the engine only for status, without fetching child turns.
    const checks = await Promise.all(
      [...this.active].slice(0, 16).map(async (threadId) => {
        try {
          const result = await wire.request('thread/read', { threadId, includeTurns: false }, 1200);
          if (
            !record(result) ||
            !record(result.thread) ||
            result.thread.id !== threadId ||
            !record(result.thread.status)
          )
            return;
          const status = result.thread.status.type;
          if (status === 'idle') this.active.delete(threadId);
          return status;
        } catch (e) {
          if (!(e instanceof Fault)) throw e;
        }
      }),
    );
    if (checks.includes('active')) return 'busy' as const;
    return this.pending ? ('unknown' as const) : ('clear' as const);
  }
}
