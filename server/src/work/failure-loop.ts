import { digest } from '../common.ts';
import type { EngineEvent } from '../codex/events.ts';

type Tool = Extract<EngineEvent,{type:'tool.started'|'tool.completed'}>;
// Never add tool payloads or their fingerprints to client events. Managed
// engines often only give us the command at start and the error at completion.
const signatures = new WeakMap<Tool, {input?:string; error?:string}>();
export function observeShell(event: Tool, command: unknown, cwd: unknown, error: unknown) {
  if (!/^(bash|execute|run_command)$/i.test(event.tool)) return;
  signatures.set(event, {
    input: typeof command === 'string' ? identity(command,cwd) : undefined,
    error: error == null ? undefined : digest(error),
  });
}

function identity(command: string, cwd: unknown) {
  if (!command.trim() || /\b(?:sleep|wait|watch|poll|status|healthz?|nvidia-smi|squeue|pgrep|tail)\b|^\s*(?:test\s|\[|kill\s+-0\b)/i.test(command)) return;
  return digest([cwd, command.trim()]);
}

// One instance per active Worker turn. A new tool id represents a real
// attempt. A replay of the same result cannot increase the streak.
export class FailureLoop {
  private started = new Map<string,string>();
  private finished = new Set<string>();
  private last?: string;
  private count = 0;
  private warned = false;
  track(e: Tool) {
    const meta = signatures.get(e);
    const shell = /^(commandExecution|bash|execute|run_command)$/i.test(e.tool);
    const key = meta ? meta.input : shell && e.command ? identity(e.command,e.cwd) : undefined;
    if (this.finished.has(e.itemId)) return;
    if (e.type === 'tool.started') {
      if (key) this.started.set(e.itemId,key);
      return;
    }
    this.finished.add(e.itemId);
    if (this.finished.size > 256) this.finished.delete(this.finished.values().next().value!);
    const input = key ?? this.started.get(e.itemId);
    this.started.delete(e.itemId);
    if (!input || e.truncated || e.status === 'cancelled' || e.status === 'declined' ||
        !(e.status === 'failed' || (e.exitCode != null && e.exitCode !== 0))) {
      this.last = undefined;
      this.count = 0;
      return;
    }
    const signature = digest([input, e.status, e.exitCode, meta?.error ?? e.output]);
    this.count = signature === this.last ? this.count + 1 : 1;
    this.last = signature;
    if (this.count >= 20) return 'pause';
    if (this.count >= 5 && !this.warned) {
      this.warned = true;
      return 'warn';
    }
  }
  stalled() { return this.count >= 20; }
}
