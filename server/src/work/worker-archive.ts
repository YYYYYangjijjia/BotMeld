import { Fault } from '../common.ts';
import type { Ref } from '../commands.ts';
import type { Receipt, State } from '../store.ts';
import type { Ledger } from './ledger.ts';
import { localId, sameScope, scopeKey, type Member, type Scope, type Task } from './model.ts';
import type { WorkService } from './service.ts';

// Internal only. Client commands never supply the actor, provenance or checks.
export type WorkerArchiveCommand = {
  kind: 'archive';
  id: string;
  sessionId: string;
  archiveBy: { archiveSource: 'bot' | 'delegated'; actorId: string; turnId: string; instruction?: Ref };
  checkArchive: () => void;
};
export type ArchiveHost = {
  direct: (state: State) => Ref;
  unavailable: (session: string) => boolean;
  submit: (command: WorkerArchiveCommand) => Promise<Receipt>;
};
type Profile = ReturnType<Ledger['profile']>;
type Worker = Pick<Member, 'id' | 'sessionId' | 'managerId' | 'creatorId' | 'scope' | 'archived'>;

function privateOwner(actor: Member, worker: Worker) {
  return actor.scope.kind === 'private' && actor.scope.id === actor.id && sameScope(actor.scope, worker.scope) &&
    (worker.managerId ?? worker.creatorId) === actor.id;
}

// Routine-only assistants stay in their plan. A deliberately pinned private
// Worker must still be discoverable when archiving clears the pin.
function listed(actor: Member, worker: Worker & Pick<Member, 'routineId' | 'pinned' | 'resident'>) {
  return !worker.routineId || worker.pinned || (worker.resident && privateOwner(actor, worker));
}

export class WorkerArchives {
  private readonly work: WorkService;
  private readonly host: ArchiveHost;
  constructor(work: WorkService, host: ArchiveHost) {
    this.work = work;
    this.host = host;
  }

  // A pause is a barrier to automatic retirement only. Explicit archiving
  // neither resumes the session nor intervenes in ongoing work.
  blocker(worker: Worker) {
    const l = this.work.ledger;
    const s = l.state(worker.sessionId);
    if (s?.review) return 'review_required';
    if (s?.followups?.length || this.work.decisions.records.pendingForSession(worker.sessionId))
      return 'pending_request';
    if (s?.background || this.work.jobs?.pendingForWorker(worker.id)) return 'background_job';
    if (l.current(worker.id)) return 'open_task';
    if (s?.queue.length) return 'queued_input';
    if (s?.active || s?.flight || this.host.unavailable(worker.sessionId)) return 'not_idle';
  }

  private access(actor: Member, scope: Scope, turnId: string) {
    const l = this.work.ledger;
    if (sameScope(actor.scope, scope) && !l.removedScope(scope)) return 0;
    if (actor.scope.kind === 'private' && scope.kind === 'project') {
      const g = l.grant(actor.id, scope.id);
      if (g.mode !== 'none' && (!g.untilTurn || g.untilTurn === turnId) &&
          (!g.source || this.work.messages.sourceCurrent(actor.sessionId, g.source))) return g.epoch;
    }
    throw new Fault('worker_not_found', 404);
  }

  // Project grants (even join) and former assignments never confer access
  // to a Worker's private chat. Keep archived IDs addressable without waking.
  privateWorker(actor: Member, id: string) {
    const worker = this.work.ledger.lookup(id);
    if (actor.role !== 'bot' || actor.quick || actor.departure || actor.archived ||
        worker?.role !== 'worker' || worker.quick || worker.departure ||
        !listed(actor, worker) || !privateOwner(actor, worker))
      throw new Fault('worker_not_found', 404);
    return worker;
  }

  // Filter before pagination so the cost and page count do not depend on
  // the manager's other projects. Report contents still go through work_read.
  tasks(actor: Member, workerId: string, history: boolean, offset: number) {
    const worker = this.privateWorker(actor, workerId);
    const rows = this.work.ledger.db.prepare(
      'SELECT data FROM tasks WHERE scope=? AND executor=? AND open=? ORDER BY seq DESC LIMIT 21 OFFSET ?',
    ).all(scopeKey(actor.scope), worker.id, Number(!history), offset);
    return {
      workerId, name: worker.name, archived: worker.archived,
      tasks: rows.slice(0, 20).map(row => this.work.summary(actor, JSON.parse(String(row.data)) as Task)),
      more: rows.length > 20,
    };
  }

  private status(actor: Member, worker: Worker) {
    const l = this.work.ledger;
    const manager = l.lookup(worker.managerId ?? worker.creatorId ?? '');
    if (!manager || manager.role !== 'bot' || !sameScope(manager.scope, worker.scope))
      throw new Fault('worker_not_found', 404);
    const paused = !!l.state(worker.sessionId)?.paused;
    const manages = this.work.board.canManage(actor, manager);
    const archiveBlocker = worker.archived ? 'already_archived' : this.blocker(worker) ??
      (manages ? undefined : sameScope(actor.scope, worker.scope) ? 'manager_required' : 'read_only');
    return {
      canConfigure: manages && !worker.archived,
      managerId: manager.id, managerName: manager.name, paused, canArchive: !archiveBlocker, archiveBlocker,
      ...(archiveBlocker === 'manager_required' && { archiveRequiresUserRequest: true }),
    };
  }

  configurable(actor: Member, turnId: string, id: string) {
    const worker = this.work.ledger.lookup(id);
    if (worker?.role !== 'worker' || !listed(actor, worker)) throw new Fault('worker_not_found', 404);
    this.access(actor, worker.scope, turnId);
    if (!this.status(actor, worker).canConfigure) throw new Fault('manager_required', 403);
    return worker;
  }

  page(actor: Member, turnId: string, offset: number, members?: Profile[], projectId?: string) {
    const l = this.work.ledger;
    if (projectId) {
      this.access(actor, { kind: 'project', id: projectId }, turnId);
      const lead = l.bot(l.project(projectId).coordinatorId);
      l.usage(actor, projectId, 'tasks', turnId);
      members = l.roster(lead);
    }
    const rows = (members ?? []).filter(w => w.role === 'worker' && listed(actor, w))
      .sort((a, b) => Number(a.archived) - Number(b.archived) || Number(b.pinned) - Number(a.pinned));
    const workers = rows.slice(offset, offset + 24).map(w => ({
      id: w.id, name: w.name, busy: w.busy, archived: w.archived, pinned: w.pinned,
      profileVersion: w.profileVersion, title: w.title,
      ...(w.archived && privateOwner(actor, w) && { canRestore: !this.blocker(w) }),
      provider: w.provider, model: w.model, effort: w.effort, ...this.status(actor, w),
    }));
    return { workers, nextWorkerOffset: offset + workers.length < rows.length ? offset + workers.length : undefined };
  }

  async archive(botId: string, turnId: string, workerId: string, key: string, userRequested: boolean, signal: AbortSignal) {
    const l = this.work.ledger;
    const inspect = () => {
      if (signal.aborted) throw new Fault('cancelled', 409);
      if (this.work.draining) throw new Fault('maintenance', 409);
      const actor = l.bot(botId);
      const state = l.state(actor.sessionId);
      if (actor.departure || actor.archived || state?.archived || state?.paused || state?.review ||
          state?.active?.turnId !== turnId || state.active.phase !== 'running' || state.active.silent)
        throw new Fault('stale_turn', 409);
      if (this.work.board.routines.scope(actor, turnId)) throw new Fault('routine_read_only', 403);
      const worker = l.lookup(workerId);
      if (worker?.role !== 'worker') throw new Fault('worker_not_found', 404);
      const epoch = this.access(actor, worker.scope, turnId);
      const status = this.status(actor, worker);
      return { actor, state, worker, epoch, status };
    };
    const { actor, state, worker, epoch, status } = inspect();
    const result = { workerId, name: worker.name, ...status };
    if (worker.archived) return { ...result, archived: true, alreadyArchived: true };
    if (status.archiveBlocker && !(userRequested && status.archiveBlocker === 'manager_required'))
      return { ...result, archived: false, ...(status.archiveBlocker === 'manager_required' && {
        next: 'Contact the manager via board_post if appropriate. Only for a direct user request set userRequested=true.',
      }) };

    // The model interprets intent. The Server binds a delegation to a live
    // input, never to a model-supplied message, device or permission claim.
    const instruction = userRequested ? this.host.direct(state) : undefined;
    const checkArchive = () => {
      const live = inspect();
      if (live.epoch !== epoch || live.worker.pinned !== worker.pinned || live.status.managerId !== status.managerId ||
          live.status.paused !== status.paused || live.status.archiveBlocker !== status.archiveBlocker)
        throw new Fault('worker_changed', 409);
      if (instruction) {
        const now = this.host.direct(live.state);
        if (now.messageId !== instruction.messageId || now.version !== instruction.version)
          throw new Fault('invalid_source', 409);
      }
    };
    // One human input version can only target one Worker, even under different
    // tool keys. Runtime reserves the command and commits its receipt atomically.
    const id = instruction
      ? localId('tool', actor.id, 'archive', instruction.messageId, instruction.version)
      : localId('tool', actor.id, turnId, 'archive', key);
    await this.host.submit({
      id, sessionId: worker.sessionId, kind: 'archive', checkArchive,
      archiveBy: { archiveSource: instruction ? 'delegated' : 'bot', actorId: actor.id, turnId, instruction },
    });
    const archived = l.member(worker.id).archived;
    return { workerId, name: worker.name, archived, ...(!archived && { archiveBlocker: 'already_processed' }) };
  }
}
