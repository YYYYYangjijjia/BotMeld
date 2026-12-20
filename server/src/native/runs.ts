import { codeOf, Fault, safeId } from '../common.ts';
import type { Peer } from '../devices.ts';
import type { Store } from '../store.ts';
import { localId } from '../work/model.ts';
import type { NativeRun, NativeSource } from './contracts.ts';
import { sameBinding, type Link, type NativeJournal } from './journal.ts';
import type { NativeProvider, NativeResult, NativeTurn, NativeOutput } from './provider.ts';

type Active = {
  run: NativeRun;
  owner: string;
  grant?: string;
  turn?: NativeTurn;
  task?: Promise<void>;
  validate: () => void;
  reply?: (decision: boolean) => void;
  revoked?: boolean;
  aborted?: boolean;
  controlling?: boolean;
  settled?: boolean;
  detach?: AbortController;
};
export type Start = {
  peer: Peer;
  link: Link;
  provider: NativeProvider;
  commandId: string;
  external?: boolean;
  botId?: string;
  source?: NativeSource;
  text: string;
  images: string[];
  validate: () => void;
};
const reason = (e: unknown) => (codeOf(e).startsWith('native_') ? codeOf(e) : 'native_unavailable');

export class NativeRuns {
  private readonly store: Store;
  private readonly journal: NativeJournal;
  private readonly clock: () => number;
  private readonly change: (key: string, status: string) => void;
  private readonly active = new Map<string, Active>();
  private stopping = false;
  constructor(
    store: Store,
    journal: NativeJournal,
    clock: () => number,
    change: (key: string, status: string) => void,
  ) {
    this.store = store;
    this.journal = journal;
    this.clock = clock;
    this.change = change;
  }
  draining = false;
  get count(){return this.active.size;}
  latest(key: string) {
    return this.active.get(key)?.run ?? this.journal.receipts(key, 1)[0];
  }
  busy(key: string) {
    return this.active.has(key);
  }
  start(input: Start) {
    const { link, commandId, validate, provider } = input;
    if (this.draining) throw new Fault('maintenance',409);
    if (!(input.external ? provider.takeover : provider.run)) throw new Fault('native_unsupported', 409);
    if (this.stopping || this.active.has(link.key) || this.active.size >= 3)
      throw new Fault('native_busy', 409);
    const run: NativeRun = {
      id: localId('native', link.key, commandId),
      commandId,
      control: link.epoch,
      at: this.clock(),
      phase: 'opening',
      received: false,
      external: input.external,
      botId: input.botId,
      source: input.source,
    };
    this.journal.write(link.key, run);
    const slot: Active = { run, owner: input.peer.id, grant: input.botId, validate };
    if (input.external) slot.detach = new AbortController();
    this.active.set(link.key, slot);
    // Always finish the database admission transaction before opening a host.
    slot.task = Promise.resolve().then(() => this.drive(input, slot));
  }
  private persist(key: string, slot: Active, notice?: string) {
    this.store.transaction(() => {
      this.journal.write(key, slot.run);
      this.journal.touch(key);
      if (notice) this.change(key, notice);
    });
  }
  private async drive(input: Start, slot: Active) {
    const { link, provider } = input,
      { run } = slot,
      key = link.key;
    const validate = () => {
      if (this.stopping || slot.revoked || this.active.get(key) !== slot)
        throw new Fault('native_denied', 403);
      slot.validate();
    };
    const output = (event: NativeOutput) => {
      if (this.active.get(key) !== slot || !slot.turn || slot.revoked) return;
      if (event.kind === 'delta') {
        run.text = ((run.text ?? '') + event.text).slice(-128000);
      } else {
        const tools = (run.tools ??= []);
        const row = { id: event.id, name: event.name.slice(0, 180), state: event.state };
        const i = tools.findIndex((v) => v.id === event.id);
        if (i === -1) tools.push(row);
        else tools[i] = row;
        if (tools.length > 80) tools.shift();
      }
    };
    let submitted = false,
      result: NativeResult;
    try {
      validate();
      const execute = input.external ? provider.takeover! : provider.run!;
      result = await execute.call(provider, {
        detach: slot.detach?.signal,
        text: input.text,
        images: input.images,
        thread: link.thread,
        output,
        commit: () => {
          validate();
          if (submitted) throw new Fault('native_conflict', 409);
          run.phase = 'submitted';
          this.persist(key, slot);
          submitted = true;
        },
        started: (turn) => {
          if (!submitted || slot.turn || this.active.get(key) !== slot)
            throw new Fault('native_conflict', 409);
          if (input.external && turn.id !== link.thread.externalTurn)
            throw new Fault('native_control_changed', 409);
          slot.turn = turn;
          run.turnId = localId('turn', run.id, turn.id);
          run.received = true;
          run.phase = 'running';
          this.persist(key, slot);
          if (this.stopping || slot.revoked) this.revoke(key);
        },
        approval: async (id, description) => {
          validate();
          if (
            slot.reply ||
            !slot.turn ||
            run.phase !== 'running' ||
            !description ||
            description.length > 4096
          )
            return false;
          const answer = Promise.withResolvers<boolean>();
          slot.reply = answer.resolve;
          run.approval = { id: localId('approval', run.id, id), description };
          this.persist(key, slot, 'approval');
          const timer = setTimeout(() => answer.resolve(false), 300000);
          try {
            const accepted = await answer.promise;
            validate();
            return accepted && run.phase === 'running';
          } finally {
            clearTimeout(timer);
            slot.reply = undefined;
            delete run.approval;
            if (this.active.get(key) === slot) this.persist(key, slot, 'closed');
          }
        },
      });
      if ((!submitted || !slot.turn) && !slot.detach?.signal.aborted)
        throw new Fault('native_unverified', 409);
    } catch (e) {
      result = { status: submitted ? 'uncertain' : 'failed', reason: reason(e) };
    }
    slot.reply?.(false);
    slot.settled = true;
    // Record the resulting native revision before notifying subscribers.
    // A later details refresh or poll of that same revision is not new work.
    const current = this.journal.get(key);
    if (
      submitted &&
      !slot.revoked &&
      !this.stopping &&
      current &&
      (current.following || current.followers.length)
    ) {
      try {
        const { thread } = await provider.read(link.thread);
        const saved = this.journal.get(key);
        if (saved && saved.generation === link.generation && sameBinding(saved.thread, thread)) {
          saved.thread = thread;
          this.journal.put(saved);
        }
      } catch {
        // A history refresh cannot undo a verified terminal receipt. An
        // unavailable provider can be read again using the explicit read API.
      }
    }
    this.active.delete(key);
    run.phase =
      slot.detach?.signal.aborted && !slot.aborted ? 'released' : submitted ? result.status : 'rejected';
    run.reason = result.reason;
    run.endedAt = this.clock();
    this.store.transaction(() => {
      this.journal.write(key, run, true);
      this.journal.touch(key);
      this.change(key, run.phase);
    });
  }
  control(key: string, params: Record<string, unknown>) {
    const slot = this.active.get(key);
    if (!slot?.turn || slot.revoked || slot.settled) throw new Fault('native_control_changed', 409);
    const { run, turn } = slot;
    if (
      run.id !== safeId(params.runId) ||
      run.turnId !== safeId(params.turnId) ||
      run.control !== params.control
    )
      throw new Fault('native_control_changed', 409);
    if (params.kind === 'approval') {
      if (
        !slot.reply ||
        typeof params.approve !== 'boolean' ||
        !run.approval ||
        run.approval.id !== params.id
      )
        throw new Fault('native_control_changed', 409);
      if (params.approve) slot.validate();
      slot.reply(params.approve);
      slot.reply = undefined;
      delete run.approval;
      this.persist(key, slot);
      return;
    }
    if (!['paused', 'running'].includes(run.phase) || slot.aborted)
      throw new Fault('native_control_changed', 409);
    if (params.kind === 'interrupt') {
      if (!turn.interrupt) throw new Fault('native_unsupported', 409);
      run.phase = 'interrupting';
      slot.reply?.(false);
      this.persist(key, slot);
      // Explicitly bind the callback to this turn. Never look up a "current"
      // turn in an asynchronous retry.
      void this.stopOwned(slot);
      return;
    }
    if (slot.controlling) throw new Fault('native_control_changed', 409);
    slot.validate();
    const pause = params.kind === 'pause';
    const action = pause ? turn.pause : turn.resume;
    if (!action || run.phase !== (pause ? 'running' : 'paused')) throw new Fault('native_unsupported', 409);
    slot.controlling = true;
    void action()
      .then(
        () => {
          if (this.active.get(key) === slot && !slot.aborted) {
            run.phase = pause ? 'paused' : 'running';
            this.persist(key, slot);
          }
        },
        () => {
          if (this.active.get(key) === slot) {
            run.reason = 'native_unverified';
            this.persist(key, slot);
          }
        },
      )
      .finally(() => {
        slot.controlling = false;
      });
  }
  private async stopOwned(slot: Active) {
    if (slot.aborted || !slot.turn?.interrupt) return;
    slot.aborted = true;
    try {
      await slot.turn.interrupt();
    } catch {
      slot.run.reason = 'native_interrupted_unknown';
    }
  }
  revoke(key: string, removedBot?: string) {
    const slot = this.active.get(key);
    if (!slot || slot.settled || (removedBot && slot.grant !== removedBot)) return;
    slot.revoked = true;
    slot.reply?.(false);
    if (slot.detach) slot.detach.abort();
    else void this.stopOwned(slot);
  }
  revalidate() {
    for (const [key, slot] of this.active)
      if (!slot.revoked) {
        try {
          slot.validate();
        } catch {
          this.revoke(key);
        }
      }
  }
  revokeDevice(id: string) {
    for (const [key, slot] of this.active) if (slot.owner === id) this.revoke(key);
  }
  async close() {
    this.stopping = true;
    await Promise.allSettled(
      [...this.active].map(([key, slot]) => {
        this.revoke(key);
        return slot.task;
      }),
    );
  }
}
