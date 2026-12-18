import { digest, Fault, safeId } from '../common.ts';
import type { Runtime } from '../runtime.ts';
import type { NativeProvider } from './provider.ts';
import type { NativeRow } from './contracts.ts';
import { bindingKey, sameBinding, type NativeJournal } from './journal.ts';

// Reverse handover never creates a second team member. The bound thread stays
// out of personal discovery whether the engine or the Bot currently owns it.
export class ManagedHandover {
  private readonly app: Runtime;
  private readonly provider?: NativeProvider;
  private readonly journal: NativeJournal;
  private readonly transitions = new Set<string>();
  constructor(app: Runtime, journal: NativeJournal, provider?: NativeProvider) {
    this.app = app;
    this.journal = journal;
    this.provider = provider;
  }
  away(sessionId: string) {
    return this.transitions.has(sessionId) || !!this.journal.away(sessionId);
  }
  rows(projectId: string): NativeRow[] {
    if (!this.provider?.inspectManaged) return [];
    const l = this.app.work.ledger;
    const rows: NativeRow[] = [];
    for (const s of this.app.store.sessions()) {
      if (!s.binding || s.role !== 'bot' || s.archived) continue;
      const bot = l.actor(s.id);
      if (!bot || bot.scope.kind !== 'project' || bot.scope.id !== projectId || bot.globalId || bot.quick)
        continue;
      const key = bindingKey(projectId, { engine: 'codex', id: s.binding.nativeId });
      const away = this.journal.away(s.id);
      const busy = !!(
        bot.provider || this.app.threads.view({sessionId:s.id,engine:'codex',...s.binding}).pending ||
        s.paused ||
        s.active ||
        s.background ||
        s.review ||
        s.queue.length ||
        s.followups?.length
      );
      const version = digest([key, away, s.binding, this.journal.boundary(s.id), busy]);
      const command = away ? 'codex resume ' + safeId(s.binding.nativeId) : undefined;
      rows.push({
        key,
        version,
        title: bot.name,
        engine: 'codex',
        model: s.binding.model,
        updatedAt: 0,
        state: busy ? 'busy' : away ? 'unknown' : 'idle',
        linked: true,
        controller: away ? 'other' : 'mine',
        writable: false,
        allowedBots: [],
        following: false,
        followers: [],
        features: {
          read: false,
          send: false,
          observe: false,
          takeover: true,
          convert: false,
          interrupt: false,
          pause: false,
        },
        managed: { sessionId: s.id, name: bot.name, command },
      });
    }
    return rows;
  }
  async transfer(
    projectId: string,
    row: NativeRow,
    release: boolean,
    check: () => string,
    commit: () => void,
  ) {
    const { sessionId } = row.managed!;
    const verify = () => {
      const cwd = check();
      const current = this.rows(projectId).find((r) => r.key === row.key);
      if (current?.version !== row.version || current.managed?.sessionId !== sessionId)
        throw new Fault('native_changed', 409);
      if (row.state === 'busy' || (row.controller === 'mine') !== release)
        throw new Fault('native_busy', 409);
      return cwd;
    };
    const cwd = verify();
    if (this.transitions.has(sessionId)) throw new Fault('native_busy', 409);
    this.transitions.add(sessionId);
    try {
      if (release) await this.app.releaseForNative(sessionId);
      const binding = this.app.work.ledger.state(sessionId)!.binding!;
      const thread = await this.provider!.inspectManaged!(cwd, binding.nativeId);
      const saved = this.journal.handoff(sessionId);
      if (
        thread.cwd !== cwd ||
        thread.id !== binding.nativeId ||
        thread.account !== binding.accountKey ||
        (!release && (!saved || !sameBinding(thread, saved)))
      )
        throw new Fault('native_changed', 409);
      if (thread.state !== 'idle') throw new Fault(thread.reason ?? 'native_busy', 409);
      if (verify() !== cwd) throw new Fault('native_changed', 409);
      this.app.store.transaction(() => {
        commit();
        this.journal.transfer(sessionId, row.key, projectId, release ? thread : undefined);
      });
      return this.rows(projectId).find((r) => r.key === row.key)!;
    } finally {
      this.transitions.delete(sessionId);
    }
  }
}
