import { maxManagedCommand } from './approval.ts';
import { digest, Fault, inputText, safeId } from '../common.ts';
import type { Command } from '../commands.ts';
import { messageAnswer } from '../codex/requests.ts';
import type { Messages, Signal } from '../messages.ts';
import type { Ledger } from './ledger.ts';
import { binding, humanOnly, RequestRecords, type RequestRecord } from './requests.ts';
import { fields, localId, sameScope, type Member, type Task } from './model.ts';
import type { Harness } from '../harness.ts';
import type { DirectoryAccess } from '../directory-access.ts';

type Answer = Extract<Command, { kind: 'answer' }>;

// Reserved managed input ID. Direct reviews need no task or invented task version.
const directPrefix = 'dispatch_review_';
export function directReviewId(turn: string) {
  return turn.startsWith(directPrefix) ? turn.slice(directPrefix.length) : undefined;
}
export class Decisions {
  readonly l: Ledger;
  readonly messages: Messages;
  readonly clock: () => number;
  readonly records: RequestRecords;
  harness?: Harness;
  directories?: () => DirectoryAccess | undefined;
  ownerAway?: (session: string) => boolean;
  preapproved?: (q: RequestRecord,consume?:boolean) => 'accept' | 'decline' | undefined;
  constructor(l: Ledger, clock: () => number, messages: Messages) {
    this.l = l;
    this.clock = clock;
    this.messages = messages;
    this.records = new RequestRecords(l.store, (q) => this.route(q).sessionId, q => this.directOwner(q)?.binding);
  }
  // Freeze eligibility when the request opens. Pinning later or changing
  // manager, project access, or user input cannot transfer an old request.
  private directOwner(q: RequestRecord) {
    if (q.taskId || q.run !== undefined || q.via !== 'native' || q.request.kind !== 'approval') return;
    const w = this.l.actor(q.executorSession);
    const state = this.l.state(q.executorSession);
    if (!w?.pinned || w.role !== 'worker' || w.archived || w.departure || this.l.current(w.id) ||
        state?.active?.turnId !== q.turnId || state.active.taskId || state.active.silent ||
        this.l.delivery(q.turnId) || q.turnId.startsWith('notice_')) return;
    const id = w.managerId ?? w.creatorId;
    const owner = id && this.l.lookup(id);
    if (!owner || owner.role !== 'bot' || owner.quick || owner.archived || owner.departure ||
        !sameScope(owner.scope, w.scope) || this.l.removedSession(owner.sessionId)) return;
    const grant = owner.globalId && owner.scope.kind === 'project' ? this.l.grant(owner.globalId, owner.scope.id) : undefined;
    if (grant && (grant.mode !== 'join' || grant.memberId !== owner.id)) return;
    const inputs = this.messages.deliveredInputs(w.sessionId, q.turnId);
    if (!inputs.length) return;
    return { owner, binding: digest([w.id, w.scope, owner.id, owner.sessionId, grant?.epoch, inputs]) };
  }
  private route(q: RequestRecord) {
    const l = this.l;
    const state = l.state(q.executorSession);
    const d = l.delivery(q.turnId);
    const receiving = d?.kind === 'request';
    const t =
      d &&
      (receiving || d.kind === 'brief' || d.kind === 'supplement') &&
      d.taskId === q.taskId &&
      d.sessionId === q.executorSession
        ? l.task(d.taskId)
        : undefined;
    const member = l.actor(q.executorSession);
    const projectId =
      t?.scope.kind === 'project'
        ? t.scope.id
        : member?.scope.kind === 'project'
          ? member.scope.id
          : undefined;
    const path = [q.executorSession];
    const epochs: number[] = [];
    if (t) {
      // A colleague can need clarification before assigning any Worker.
      // Start with that colleague and visit only their actual predecessors.
      const chain = receiving ? t.chain.slice(0, -1) : t.chain;
      for (const id of [...chain].reverse()) {
        const b = l.lookup(id);
        if (!b || path.includes(b.sessionId) || !l.visible(b, t)) break;
        if (projectId && b.scope.kind === 'private') {
          const grant = l.grant(b.id, projectId);
          if (grant.mode !== 'delegate' && grant.mode !== 'join') break;
          epochs.push(grant.epoch);
        }
        path.push(b.sessionId);
      }
    }
    const revision = digest([
      q.requestId,
      q.turnId,
      q.request,
      q.taskId,
      q.taskVersion,
      q.run,
      path,
      epochs,
      q.binding,
    ]).slice(0, 32);
    const stale = !!(
      t &&
      (t.stale ||
        t.run !== q.run ||
        t.stop ||
        (receiving
          ? t.ownerId !== member?.id || t.status !== 'requested'
          : t.executorId !== member?.id || !['waiting', 'running'].includes(t.status)) ||
        (q.request.kind === 'approval' && t.version !== q.taskVersion))
    );
    const live =
      state &&
      (state.active?.questions.some((a) => a.requestId === q.requestId) ||
        state.followups?.some((a) => a.requestId === q.requestId));
    const available = !!(
      live &&
      q.phase === 'open' &&
      !stale &&
      (q.expiresAt === undefined || q.expiresAt > this.clock()) &&
      !state?.review &&
      binding(state) === q.binding
    );
    return {
      path,
      sessionId: path.at(-1)!,
      memberId: member?.id,
      projectId,
      revision,
      available,
      paused: !!state?.paused,
      scope: t?.scope ?? member?.scope,
      parentTaskId: t?.parentTaskId,
      delegatedBy: receiving ? t?.delegatedBy : t?.assignedBy,
    };
  }

  // A live assignment always uses its assigning Bot. The direct chat path
  // cannot inherit task permissions or grant persistent authority.
  private approval(q: RequestRecord, path: string[]) {
    if (q.request.kind === 'approval' && (q.request.restriction || humanOnly(q.request) ||
        !q.request.choices.includes('accept'))) return;
    const worker = this.l.actor(q.executorSession);
    const state = this.l.state(q.executorSession);
    if (!worker || worker.departure || worker.archived || state?.active?.turnId !== q.turnId ||
        state.active.phase !== 'running' || state.paused || state.review) return;
    if (q.directBinding && q.request.kind === 'approval') {
      const direct = this.directOwner(q);
      if (!direct || direct.binding !== q.directBinding || this.absent(direct.owner.sessionId)) return;
      const result = this.harness?.evaluate(worker, direct.owner, q.request);
      if (result) return { ...result, personal: true, sessionId: direct.owner.sessionId };
      return;
    }
    const owner = worker.role === 'worker' ? path[1] && this.l.actor(path[1]) : worker;
    if (!owner || owner.role !== 'bot' || owner.archived || owner.departure ||
        !sameScope(owner.scope, worker.scope)) return;
    let policy: string | undefined;
    if (worker.role === 'worker') {
      const t = this.l.current(worker.id);
      if (!t || t.id !== q.taskId || t.executorId !== worker.id || t.run !== q.run || t.stale ||
          t.stop || t.assignedBy !== owner.id || t.ownerId !== owner.id ||
          !sameScope(t.scope, worker.scope) || !['waiting', 'running'].includes(t.status)) return;
      // The Worker may still be reading the previous brief while an add is
      // in flight. A consultation resolves one live question, not an operation.
      if (q.via === 'botmeld_consult' && q.request.kind === 'question' && q.request.routine &&
          q.request.questions.length === 1 && q.request.questions[0]?.id === 'answer')
        return { consult:true, personal:true, commandGrant:'work_preference', sessionId:owner.sessionId };
      if (t.version !== q.taskVersion) return;
      policy = t.commandPolicy;
    }
    if (q.request.kind !== 'approval') return;
    if (q.via === 'botmeld_ask' && q.request.directory && !q.request.directory.remote &&
        this.directories?.()?.coversRead(state, q.request.directory))
      return { automatic: true, sessionId: owner.sessionId };
    if (!this.harness) return;
    if (q.via === 'botmeld_ask' && worker.role === 'worker') {
      const { directory, job } = q.request;
      const grant = directory?.remote
        ? this.directories?.()?.remote.review(state, directory)
        : job?.reviewable && this.harness.jobPolicy(worker, owner)?.version === job.policy
          ? job.pin
          : undefined;
      if (!grant) return;
      return {
        consult: true,
        personal: true,
        automatic: false,
        commandGrant: grant,
        sessionId: owner.sessionId,
      };
    }
    if (q.via !== 'native') return;
    const result = this.harness.evaluate(worker, owner, q.request);
    // Only collapse requests that would otherwise go to this exact owner.
    // Never override a pending referral, explicit refusal or a human-only check.
    if (policy && !q.referral && result?.consult && this.canGrant(q) &&
        policy === this.harness.taskCommandPolicy(worker, owner))
      return { automatic: true, sessionId: owner.sessionId };
    if (result) return { ...result, sessionId: owner.sessionId };
  }
  private canGrant(q: RequestRecord) {
    const r = q.request;
    return q.via === 'native' && r.kind === 'approval' && r.operation === 'command' &&
      !!r.command?.trim() && r.command.length <= maxManagedCommand && !r.reviewScope && !r.job && !r.directory && !r.files?.length &&
      // Unresolved targets have a fingerprint but no blanket authorization.
      !r.protectionTarget && !humanOnly(r) && !r.restriction;
  }
  grantCommands(t: Task, owner: Member) {
    const policy = t.executorId && t.ownerId === owner.id && t.assignedBy === owner.id &&
      !t.routine && !t.stale && !t.stop &&
      this.harness?.taskCommandPolicy(this.l.member(t.executorId), owner);
    if (!policy) throw new Fault('native_capability_denied', 403);
    t.commandPolicy = policy;
    this.l.record(t, 'commands_granted', { actor: owner.id, workerId: t.executorId });
  }

  // Never wait on a model before delivering a human-only request. The owner
  // can decide one live call. Approvals also require the same task version.
  private referee(q: RequestRecord, path: string[]) {
    const f = q.referral;
    if (!f || this.unavailable(f) || q.reason === 'manual_required') return;
    const grant = this.approval(q, path);
    if (!grant?.consult || grant.commandGrant !== f.grant || grant.sessionId !== f.session) return;
    const r = this.route(q);
    if (r.available && !r.paused && r.revision === f.revision) return f;
  }
  private unavailable(f: NonNullable<RequestRecord['referral']>) {
    if (f.choice || f.response) return;
    const deadline = f.until ?? f.queuedUntil;
    if (!f.compacting && deadline !== undefined && deadline <= this.clock()) return 'owner_timeout';
    if (this.absent(f.session)) return 'owner_unavailable';
  }
  private absent(session: string) {
    const owner = this.l.state(session);
    return owner?.paused || owner?.review || owner?.recovery?.status === 'failed' || this.ownerAway?.(session);
  }
  commandFor(id: string, session: string) {
    const q = this.records.get(id);
    if (!q) return;
    const f = this.referee(q, this.route(q).path);
    if (f && !f.choice && !f.response && f.session === session) {
      if (q.request.kind === 'question') return { question: q.request.questions[0] };
      const remote = q.request.directory?.remote;
      if (remote)
        return {
          remoteDirectory: {
            node: remote.nodeId,
            path: remote.path,
            mode: remote.mode,
            scope: remote.scope,
            expires: remote.expires,
          },
        };
      const worker = this.l.actor(q.executorSession);
      const owner = this.l.actor(session);
      return { command: q.request.command, cwd: q.request.cwd, files:q.request.files, grantRoot:q.request.grantRoot,
        background: !!q.request.job, reviewScope:q.request.reviewScope, previousRun: q.request.job?.repeat,
        canGrantTaskCommands: !!(worker && owner && this.canGrant(q) && q.taskId && !this.l.task(q.taskId).routine &&
          this.harness?.taskCommandPolicy(worker, owner)) };
    }
  }
  decide(id: string, session: string, decision: 'accept' | 'decline' | 'ask' | 'answer_worker', text?: unknown) {
    const q = this.records.get(id);
    if (!q || !this.commandFor(id, session)) throw new Fault('stale_request', 409);
    if (decision === 'ask') this.records.manual(id, 'owner_escalated');
    else if (decision === 'answer_worker' && q.request.kind === 'question') {
      const response = inputText(text, 8192);
      messageAnswer(q.request, { answers: { answer: [response] } });
      this.records.refer(q, { ...q.referral!, response });
    } else if (decision !== 'answer_worker' && q.request.kind === 'approval' && q.request.choices.includes(decision)) {
      this.records.refer(q, { ...q.referral!, choice: decision });
    } else throw new Fault('invalid_decision', 400);
  }
  // Scope a refusal to one concrete Worker operation. Volatile call IDs
  // and the explanation may vary. Never reuse an affirmative decision.
  private operation(q: RequestRecord, path: string[], policy?: string) {
    const r = q.request;
    if ((!q.taskId && !q.directBinding) || r.kind !== 'approval' || !r.choices.includes('decline') ||
        !(r.command?.trim() || r.directory || r.files?.length || r.job) ||
        this.l.actor(q.executorSession)?.role !== 'worker') return;
    const t = q.taskId ? this.l.task(q.taskId) : undefined;
    const epochs = t?.scope.kind === 'project' ? path.map(sid => {
      const m = this.l.actor(sid);
      return m?.scope.kind === 'private' ? this.l.grant(m.id, t.scope.id).epoch : undefined;
    }) : [];
    // A remote plan gets a fresh confirmation nonce and expiry on prepare.
    // Include the exact folder identities, mode, scope and grant revisions.
    const remote = r.directory?.remote;
    const target = remote && policy
      ? [remote.nodeId,remote.host,remote.user,remote.project,remote.root,remote.path,remote.identity,
         remote.folderIdentity,remote.nodeVersion,remote.roleVersion,remote.mode,remote.scope,remote.minutes]
      : r.directory;
    return digest([q.taskId ?? q.directBinding, q.run, q.taskVersion, q.binding, q.via, path, epochs, policy, t?.commandPolicy,
      r.operation, r.cwd, r.command, r.files, target, r.grantRoot, r.restriction, r.job, r.nested, ...(r.reviewScope ? [r.reviewScope] : [])]);
  }
  start(c: Answer) {
    let key: string | undefined;
    if ('decision' in c.answer && c.answer.decision === 'decline') {
      const q = this.records.get(c.requestId);
      if (q) {
        const {path} = this.route(q);
        key = this.operation(q, path, this.approval(q, path)?.commandGrant);
      }
    }
    const q = c.id.startsWith('rule_') && this.records.get(c.requestId);
    const rule=q?this.rule(q,this.route(q).path):undefined;
    return this.l.store.transaction(()=>{
      if(q&&rule?.reason==='user_preapproval'&&rule.decision==='accept'&&this.preapproved?.(q,true)!=='accept')
        throw new Fault('request_expired',409);
      return this.records.start(c,key,rule?.reason);
    });
  }
  referCommands(enqueue: (owner: Member, signal: Signal) => boolean) {
    const reviewing = new Set<string>();
    // Referring updates seq. Process existing referrals first even when a
    // simultaneous duplicate now sorts ahead of its original.
    const open = this.records.unresolved().sort((a,b)=>Number(!!b.referral)-Number(!!a.referral));
    for (const q of open) {
      if (q.phase !== 'open' || (!q.taskId && !q.directBinding) || q.reason === 'manual_required' ||
          (q.request.kind !== 'approval' && q.via !== 'botmeld_consult')) continue;
      const route = this.route(q);
      if (q.referral) {
        if (route.available && !route.paused && this.trustedPending(q, route.path)) continue;
        if (!this.referee(q, route.path)) this.records.manual(q.requestId, this.unavailable(q.referral));
        else {
          const key = this.operation(q, route.path, q.referral.grant);
          if (key) reviewing.add(key);
        }
        continue;
      }
      if (!route.available || route.paused) continue;
      if (q.request.kind === 'question' ? this.rule(q,route.path) : this.authorized(q)) continue;
      if (q.directBinding) {
        const direct = this.directOwner(q);
        if (!direct || direct.binding !== q.directBinding || this.absent(direct.owner.sessionId)) {
          this.records.manual(q.requestId, direct?.binding === q.directBinding ? 'owner_unavailable' : 'authorization_invalid');
          continue;
        }
      }
      const grant = this.approval(q, route.path);
      if (!grant?.consult || !grant.commandGrant) continue;
      const key = this.operation(q, route.path, grant.commandGrant);
      if (key) {
        if (reviewing.has(key) || this.records.declined(q, key)) continue;
        reviewing.add(key);
      }
      if (this.absent(grant.sessionId)) {
        this.records.manual(q.requestId, 'owner_unavailable');
        continue;
      }
      if (!q.taskId) {
        const owner = this.l.actor(grant.sessionId)!;
        const signal: Signal = { id: directPrefix + q.requestId, sessionId: owner.sessionId,
          senderId: route.memberId!, text: 'Worker access review',
          managed: { kind: 'exception', source: 'worker', version: 1 } };
        this.l.store.transaction(() => {
          this.records.refer(q, { session: owner.sessionId, revision: route.revision, grant: grant.commandGrant!,
            queuedUntil: this.clock() + (this.harness?.accountReview() ? 120_000 : 45_000) });
          if (!enqueue(owner, signal)) this.records.manual(q.requestId, 'owner_unavailable');
        });
        continue;
      }
      const t = this.l.task(q.taskId);
      this.l.store.transaction(() => {
        this.records.refer(q, {session:grant.sessionId, revision:route.revision, grant:grant.commandGrant!});
        this.l.post(t, 'exception', t.ownerId, t.executorId!, {reason:'command_review',requestId:q.requestId});
      });
    }
  }
  // An exact human response may cover an otherwise human-only command. It
  // never widens the operation or overrides an unavailable engine choice.
  private authorized(q: RequestRecord) {
    const r = q.request;
    if (q.via !== 'native' || r.kind !== 'approval' || r.operation !== 'command' || !r.command?.trim() ||
        r.restriction || r.nested || r.reviewScope || r.job || r.directory || r.grantRoot || r.files?.length ||
        !r.choices.includes('accept')) return;
    const decision = this.preapproved?.(q);
    if (decision && r.choices.includes(decision)) return decision;
  }
  // A project grant can arrive after escalation or while the owner is
  // reviewing. Re-run today's actual policy, never match command text.
  private trustedPending(q: RequestRecord, path: string[]) {
    if (q.directBinding || q.referral?.choice === 'decline' || q.routingReason === 'authorization_invalid' ||
        !this.canGrant(q)) return;
    const grant = this.approval(q, path);
    if (grant && 'projectTrusted' in grant && grant.projectTrusted) return grant;
  }
  private rule(q: RequestRecord, path: string[]) {
    if (q.request.kind === 'approval') {
      const trusted = q.reason === 'manual_required' || q.referral ? this.trustedPending(q, path) : undefined;
      if (q.reason === 'manual_required' && !trusted) return;
      const decision = this.authorized(q);
      if (decision) return { sessionId:q.executorSession, decision, reason:'user_preapproval' as const };
      if (q.request.restriction || humanOnly(q.request) || !q.request.choices.includes('accept')) return;
      const referral = this.referee(q, path);
      if (referral?.choice) return {sessionId:referral.session, decision:referral.choice, reason:'owner_decided' as const};
      if (q.referral && !trusted) return;
      const grant = trusted ?? this.approval(q, path);
      const key = this.operation(q, path, grant?.commandGrant ?? q.referral?.grant);
      if (key && this.records.declined(q, key))
        return {sessionId:grant?.sessionId ?? path[1] ?? q.executorSession, decision:'decline' as const, reason:'previous_refusal' as const};
      if (grant?.automatic) return { sessionId: grant.sessionId, decision: 'accept' as const, reason:'automatic_policy' as const };
      return;
    }
    if (
      q.via !== 'botmeld_consult' ||
      q.reason === 'manual_required' ||
      q.request.kind !== 'question' ||
      !q.request.routine ||
      q.request.questions.length !== 1
    )
      return;
    const question = q.request.questions[0]!;
    if (q.referral) {
      const referral = this.referee(q, path);
      if (referral?.response) return {sessionId:referral.session, answer:referral.response, reason:'owner_decided' as const};
      return;
    }
    if (!question.options.length) return;
    const source = this.l.actor(q.executorSession);
    for (const sid of path) {
      const m = this.l.actor(sid);
      if (!m || m.scope.kind !== source?.scope.kind || m.scope.id !== source.scope.id) continue;
      const row = this.l.db
        .prepare('SELECT answer FROM routine_rules WHERE member=? AND question=?')
        .get(m.id, question.text);
      if (row && question.options.includes(String(row.answer)))
        return { sessionId: sid, answer: String(row.answer), reason:'standing_answer' as const };
    }
  }
  preference(m: Member, question: unknown, answer: unknown) {
    const key = inputText(question, 4096);
    if (answer === null)
      this.l.db.prepare('DELETE FROM routine_rules WHERE member=? AND question=?').run(m.id, key);
    else
      this.l.db
        .prepare('INSERT OR REPLACE INTO routine_rules VALUES(?,?,?)')
        .run(m.id, key, inputText(answer, 1024));
    this.l.store.append(m.sessionId, {
      type: 'session.preference',
      cleared: answer === null,
      memberId: m.id,
    });
  }
  private view(q: RequestRecord) {
    const route = this.route(q);
    const { binding: _binding, directBinding: _direct, referral: _referral, declinedOperation: _decline, ...card } = q;
    const automatic = route.available && !route.paused ? this.rule(q, route.path) : undefined;
    const grant = route.available && !automatic ? this.approval(q, route.path) : undefined;
    const commandGrant = grant?.personal ? undefined : grant?.commandGrant;
    return { ...card, ...route, automatic: automatic?.sessionId ?? this.referee(q,route.path)?.session, commandGrant };
  }
  get(id: string) {
    const q = this.records.get(id);
    return q ? this.view(q) : undefined;
  }
  // On-demand evidence for a delegate following up after a human stepped
  // into the Worker. Keep reply text and private device metadata out of tools.
  outcomes(sessionId: string, taskId: string) {
    return this.records
      .recent(taskId)
      .filter((q) => this.route(q).path.includes(sessionId))
      .map((q) => ({
        requestId: q.requestId,
        kind: q.request.kind,
        run: q.run,
        taskVersion: q.taskVersion,
        actor: q.actor,
        phase: q.phase,
        reviewedAt: q.reviewedAt,
        updatedAt: q.updatedAt,
        reason: q.reason,
        routingReason: q.routingReason,
        decision: q.answer && 'decision' in q.answer ? q.answer.decision : undefined,
      }));
  }
  list(
    sessionId?: string,
    projectId?: string,
    scope = 'pending',
    after = 0,
    taskId?: string,
    requestId?: string,
    manage = true,
    range?: { from: number; until: number },
  ) {
    if (sessionId !== undefined) safeId(sessionId);
    if (projectId !== undefined) safeId(projectId);
    if (taskId !== undefined) safeId(taskId);
    if (!['pending', 'related', 'history'].includes(scope)) throw new Fault('invalid_scope', 400);
    if (!Number.isSafeInteger(after) || after < 0 || after > this.l.store.latest())
      throw new Fault('invalid_cursor', 409);
    const history = scope === 'history';
    if (range && (!history || requestId !== undefined || range.from < 0 || range.until <= range.from))
      throw new Fault('invalid_query', 400);
    let rows: RequestRecord[];
    if (requestId !== undefined) {
      const q = this.records.get(safeId(requestId));
      rows = q && (history ? q.seq > after : q.phase === 'open') ? [q] : [];
    } else rows = history ? this.records.history(after, range) : this.records.unresolved();
    // History is scanned in journal order. Even an empty filtered page may
    // have a continuation. A notification deep link bypasses pagination.
    const more = history && rows.length > 100;
    if (more) rows.pop();
    const items = rows
      .filter((q) => !this.l.removedSession(q.executorSession))
      .map((q) => this.view(q))
      .filter(
        (q) =>
          (!sessionId || (scope === 'pending' ? sessionId === q.sessionId : q.path.includes(sessionId))) &&
          (!projectId || projectId === q.projectId) &&
          (!taskId || taskId === q.taskId) &&
          (scope !== 'pending' || (q.available && !q.automatic)),
      );
    if (!manage) for (const item of items) {
      const r = item.request;
      if (item.available && r.kind === 'approval' && (r.job || r.reviewScope || r.protectionTarget || humanOnly(r))) {
        item.request = { ...r, choices:r.choices.filter(c => c !== 'accept'),
          detail: r.detail+'\n请在管理设备上批准本次操作。 / Approve on a management device.' };
      }
    }
    return { items, after: rows.at(-1)?.seq ?? after, cursor: this.l.store.latest(), more };
  }
  counts() {
    const sessions: Record<string, number> = Object.create(null);
    const projects: Record<string, number> = Object.create(null);
    const { items, cursor } = this.list();
    for (const i of items) {
      sessions[i.sessionId] = (sessions[i.sessionId] ?? 0) + 1;
      if (i.projectId) projects[i.projectId] = (projects[i.projectId] ?? 0) + 1;
    }
    return { sessions, projects, total: items.length, cursor };
  }
  automatic(): Answer[] {
    const pending: Answer[] = [];
    for (const q of this.records.unresolved()) {
      const route = this.route(q);
      if (!route.available || route.paused) continue;
      const rule = this.rule(q, route.path);
      if (!rule) continue;
      pending.push({
        id: localId('rule', q.requestId, route.revision, rule),
        sessionId: rule.sessionId,
        kind: 'answer',
        requestId: q.requestId,
        revision: route.revision,
        answer: rule.decision
          ? {
              decision: rule.decision,
              ...(rule.decision === 'accept' &&
                q.request.kind === 'approval' &&
                q.request.directory?.remote && { remoteId: q.request.directory.remote.id }),
            }
          : { answers: { answer: [rule.answer] } },
      });
    }
    return pending;
  }
  mayDefer(requestId: string, revision: string) {
    const q = this.records.get(requestId);
    if (!q || q.via !== 'message' || q.phase !== 'received') return false;
    // Recheck the original route after awaiting a definite RPC refusal.
    const route = this.route({ ...q, phase: 'open' });
    return route.available && route.revision === revision;
  }
  target(c: Answer) {
    const q = this.records.get(c.requestId);
    if (!q) throw new Fault('request_expired', 409);
    const r = this.route(q);
    // The manager may only submit the exact server-generated rule below.
    // Human fallback and all ordinary replies stay in the Worker window.
    const directRule = c.id.startsWith('rule_') && q.directBinding && this.directOwner(q)?.owner.sessionId === c.sessionId;
    if (!r.available || (!r.path.includes(c.sessionId) && !directRule)) throw new Fault('request_expired', 409);
    // A session-only pause blocks starting future inputs, not user
    // responses to an existing call. Pausing the task invalidates its run.
    if (r.paused && c.id.startsWith('rule_')) throw new Fault('rule_expired', 409);
    if (
      (c.revision !== undefined || c.sessionId !== q.executorSession || q.run !== undefined) &&
      c.revision !== r.revision
    )
      throw new Fault('stale_request', 409);
    if (c.id.startsWith('rule_')) {
      const current = this.rule(q, r.path);
      if (
        !current ||
        (q.request.kind === 'approval' && (!('decision' in c.answer) || c.answer.decision !== current.decision)) ||
        (q.request.kind === 'question' && (!('answers' in c.answer) ||
          c.answer.answers.answer?.length !== 1 || c.answer.answers.answer[0] !== current.answer)) ||
        c.sessionId !== current.sessionId ||
        c.id !== localId('rule', q.requestId, r.revision, current)
      )
        throw new Fault('rule_expired', 409);
    }
    if (q.request.kind === 'approval') {
      if (!('decision' in c.answer) || !q.request.choices.includes(c.answer.decision))
        throw new Fault('invalid_decision', 400);
      if (c.answer.decision === 'accept' && q.request.directory?.remote?.id !== c.answer.remoteId)
        throw new Fault('invalid_decision', 400);
      if (c.answer.rememberProject && (!r.projectId || !c.revision || c.answer.decision !== 'accept' ||
          c.id.startsWith('rule_') || this.approval(q, r.path)?.personal ||
          this.approval(q, r.path)?.commandGrant !== c.answer.rememberProject))
        throw new Fault('stale_request', 409);
    } else messageAnswer(q.request, c.answer);
    return { ...r, executorSession: q.executorSession,
      directory: q.request.kind === 'approval' ? q.request.directory : undefined };
  }
  // Explicit composer reply. Unaddressed ordinary chat never enters here.
  reply(input: unknown) {
    fields(input, ['kind', 'id', 'sessionId', 'requestId', 'revision', 'text']);
    const id = safeId(input.id),
      sessionId = safeId(input.sessionId);
    const hash = digest([sessionId, input.text, input.requestId, input.revision]);
    const known = this.l.db.prepare('SELECT * FROM request_replies WHERE id=?').get(id);
    if (known && known.hash !== hash) throw new Fault('command_id_conflict', 409);
    const requested = known
      ? String(known.request)
      : input.requestId === undefined
        ? undefined
        : safeId(input.requestId);
    let q: RequestRecord | undefined;
    if (requested) q = this.records.get(requested);
    else {
      const choices = this.list(sessionId).items.filter((i) => i.request.kind === 'question');
      if (choices.length !== 1) throw new Fault('clarification_required', 409);
      q = this.records.get(choices[0]!.requestId);
    }
    if (!q || !this.route(q).path.includes(sessionId)) throw new Fault('request_expired', 409);
    if (q.request.kind !== 'question') throw new Fault('explicit_approval_required', 403);
    if (q.request.questions.length !== 1) throw new Fault('use_question_form', 409);
    const key = q.request.questions[0]!.id;
    const revision = known
      ? String(known.revision)
      : input.revision !== undefined
        ? safeId(input.revision)
        : this.route(q).revision;
    const answer = { answers: { [key]: [inputText(input.text, 8192)] } };
    messageAnswer(q.request, answer);
    const command: Answer = { kind: 'answer', id, sessionId, requestId: q.requestId, revision, answer };
    if (!known) {
      this.target(command);
      this.l.db.prepare('INSERT INTO request_replies VALUES(?,?,?,?)').run(id, hash, q.requestId, revision);
    }
    return command;
  }
}
