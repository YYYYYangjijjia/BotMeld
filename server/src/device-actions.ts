import { digest, Fault, record, safeId, type Dict } from './common.ts';
import { localTool } from './work/tools.ts';
import { refs, type Ref } from './commands.ts';
import { allowsNotification, type Devices, type Peer } from './devices.ts';
import type { WorkService } from './work/service.ts';
import { fields, label, localId, oneOf, positive, terminal, type Task } from './work/model.ts';
import { Capabilities, capabilities, type Capability } from './capabilities.ts';

type Status =
  | 'choose'
  | 'waiting'
  | 'permission'
  | 'attention'
  | 'ready'
  | 'executing'
  | 'uncertain'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'expired';
type Operation = {
  id: string;
  version: number;
  seq: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  sessionId: string;
  memberId: string;
  sourceId: string;
  targetId?: string;
  source?: Ref;
  taskId?: string;
  taskVersion?: number;
  run?: number;
  accessEpoch?: number;
  capability: Capability;
  args: { label: string; fireAt?: number };
  approved?: boolean;
  state: Status;
  reason?: string;
  claimedAt?: number;
  resourceId?: string;
};
const decode = (r: Record<string, unknown>) => JSON.parse(String(r.data)) as Operation;
const finished = (o: Operation) => ['done', 'failed', 'cancelled', 'expired'].includes(o.state);
const started = (o: Operation) => o.state === 'executing' || o.state === 'uncertain';

// Native notifications and simulated alarms share one authorization flow.
// No OS commands, arbitrary tool descriptors,
// or engine credentials cross this boundary. A target must explicitly pull
// its action and later report the outcome under the same authenticated ID.
export class DeviceActions {
  readonly registry: Capabilities;
  private readonly work: WorkService;
  constructor(devices: Devices, work: WorkService) {
    this.registry = new Capabilities(devices);
    this.work = work;
    this.db.exec(`CREATE TABLE IF NOT EXISTS device_actions(
      id TEXT PRIMARY KEY,seq INTEGER NOT NULL,closed INTEGER NOT NULL,data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS action_sync ON device_actions(seq);
    CREATE INDEX IF NOT EXISTS action_pending ON device_actions(closed);`);
    devices.onRevoke((id) =>
      this.store.transaction(() => {
        this.registry.forget(id);
        this.sweep();
      }),
    );
  }
  get devices() {
    return this.registry.devices;
  }
  get store() {
    return this.devices.store;
  }
  get db() {
    return this.store.db;
  }
  // A managed Bot can propose one notification per direct human request.
  // Derive the origin from the message, never from model-provided IDs.
  tool(sessionId: string, direct: () => { ref: Ref; device: string }) {
    return localTool(
      'device_notify',
      'List paired devices or request one immediate local system notification only when the human explicitly asks. Omit targetId for automatic routing. Use a brief non-sensitive label. Only done confirms device execution; permission or choose means the user must decide.',
      {
        action: { type: 'string', enum: ['list', 'request'] },
        targetId: { type: 'string' },
        label: { type: 'string' },
      },
      ['action'],
      (args) => {
        const { ref, device } = direct();
        const capability = 'notification.show';
        if (oneOf(args.action, ['list', 'request'] as const) === 'list')
          return this.registry
            .candidates(capability)
            .filter((d) => d.implementation === 'native')
            .map(({ id, name, platform, system, online }) => ({
              id,
              name,
              platform,
              system,
              online,
              current: id === device,
            }));
        const source = { messageId: ref.messageId, version: ref.version };
        const id = localId('notify', sessionId, source);
        this.sweep();
        const action = this.store.transaction(() => {
          const prior = this.db
            .prepare('SELECT data FROM device_actions WHERE id=?')
            .get(localId('operation', id));
          if (prior) return decode(prior);
          return this.create(
            { id: device, manage: false },
            {
              kind: 'request',
              id,
              sessionId,
              source,
              capability,
              targetId: args.targetId,
              args: { label: args.label },
              expiresAt: this.devices.clock() + 120000,
            },
          );
        });
        const { state, reason, targetId } = action;
        return { operationId: action.id, state, reason, targetId };
      },
    );
  }
  private get(id: string) {
    const row = this.db.prepare('SELECT data FROM device_actions WHERE id=?').get(id);
    if (!row) throw new Fault('operation_not_found', 404);
    return decode(row);
  }
  private save(o: Operation, state: Status, reason?: string) {
    o.state = state;
    o.reason = reason;
    o.version++;
    const e = this.store.append(o.sessionId, {
      type: 'device.operation',
      operationId: o.id,
      version: o.version,
      state,
      reason,
      memberId: o.memberId,
      sourceId: o.sourceId,
      targetId: o.targetId,
      taskId: o.taskId,
      capability: o.capability,
      taskVersion: o.taskVersion,
      run: o.run,
    });
    o.seq = e.seq;
    o.updatedAt = e.at;
    this.db
      .prepare('INSERT OR REPLACE INTO device_actions VALUES(?,?,?,?)')
      .run(o.id, o.seq, Number(finished(o)), JSON.stringify(o));
  }
  private inspect(o: Operation): [Status, string?] {
    const now = this.devices.clock();
    const unavailable = (why: string): [Status, string] => [started(o) ? 'uncertain' : 'cancelled', why];
    if (!this.devices.active(o.sourceId) || (o.targetId && !this.devices.active(o.targetId)))
      return unavailable('device_revoked');
    if (o.source && !this.work.messages.sourceCurrent(o.sessionId, o.source))
      return unavailable('source_changed');
    if (o.expiresAt <= now) return [started(o) ? 'uncertain' : 'expired', 'deadline'];
    const l = this.work.ledger;
    const t = o.taskId ? l.task(o.taskId) : undefined;
    if (t) {
      if (
        t.stale ||
        t.version !== o.taskVersion ||
        t.run !== o.run ||
        terminal(t) ||
        !['running', 'waiting'].includes(t.status) ||
        (t.executorId !== o.memberId && t.ownerId !== o.memberId)
      )
        return unavailable('task_changed');
      if (o.accessEpoch !== undefined) {
        const g = l.grant(t.origin.botId, t.scope.id);
        if (g.epoch !== o.accessEpoch || !['join', 'delegate'].includes(g.mode))
          return unavailable('access_changed');
      }
    }
    const target = o.targetId;
    if (!target) {
      const missing =
        o.capability === 'notification.show' &&
        !this.registry
          .candidates(o.capability)
          .some((d) => d.implementation === 'native' && d.online && d.system === 'granted');
      return ['choose', missing ? 'no_available_device' : undefined];
    }
    const permissions = [this.registry.permission(o.memberId, o.capability, target)];
    if (t && t.ownerId !== o.memberId)
      permissions.push(this.registry.permission(t.ownerId, o.capability, target));
    if (permissions.includes('deny')) return unavailable('permission_revoked');
    if (started(o)) {
      if (!o.approved && permissions.includes('ask')) return ['uncertain', 'permission_changed'];
      if (now - o.claimedAt! >= 60_000) return ['uncertain', 'receipt_missing'];
      return ['executing'];
    }
    const offer = this.registry.candidates(o.capability).find((d) => d.id === target);
    if (!offer) return ['attention', 'capability_missing'];
    if (o.capability === 'notification.show') {
      if (offer.implementation !== 'native') return ['attention', 'capability_missing'];
      const recipient = this.work.ledger.actor(o.sessionId);
      if (!allowsNotification(this.devices.notifications(target), recipient?.id ?? o.memberId))
        return ['attention', 'notifications_disabled'];
    }
    if (!offer.online) return ['waiting', 'offline'];
    if (offer.system !== 'granted') return ['attention', 'system_' + offer.system];
    if (offer.foreground && !offer.inForeground) return ['attention', 'foreground_required'];
    if (!o.approved && permissions.includes('ask')) return ['permission', 'user_decision'];
    if (offer.confirmation) return ['attention', 'local_confirmation'];
    return ['ready'];
  }
  private refresh(o: Operation, force = false) {
    if (finished(o) || o.state === 'uncertain') return;
    const [state, reason] = this.inspect(o);
    if (force || state !== o.state || reason !== o.reason) this.save(o, state, reason);
  }
  sweep() {
    const pending = this.db.prepare('SELECT data FROM device_actions WHERE closed=0').all().map(decode);
    if (pending.length)
      this.store.transaction(() => {
        for (const o of pending) this.refresh(o);
      });
  }
  private create(peer: Peer, input: Dict) {
    fields(input, [
      'kind',
      'id',
      'sessionId',
      'source',
      'taskId',
      'taskVersion',
      'capability',
      'args',
      'targetId',
      'expiresAt',
    ]);
    const id = safeId(input.id),
      sessionId = safeId(input.sessionId);
    if (peer.id === 'server') throw new Fault('paired_device_required', 403);
    if (/^(dispatch|tool|rule|halt|retire|notice)_/.test(id)) throw new Fault('reserved_command_id', 400);
    const prior = this.store.reserve(id, sessionId, digest(['operation', peer.id, input]));
    const operationId = localId('operation', id);
    if (prior) return this.get(operationId);
    const l = this.work.ledger;
    const m = l.actor(sessionId);
    if (!m || l.removedScope(m.scope)) throw new Fault('member_not_found', 404);
    let task: Task | undefined, source: Ref | undefined;
    let sourceId = peer.id,
      entry = sessionId,
      epoch;
    if (input.taskId !== undefined) {
      task = l.require(m, safeId(input.taskId));
      if (task.version !== positive(input.taskVersion) || input.source !== undefined)
        throw new Fault('stale_task', 409);
      if (m.id !== task.ownerId && m.id !== task.executorId) throw new Fault('not_assigned', 403);
      if (!task.origin.sourceDevice || task.origin.sourceDevice === 'server')
        throw new Fault('source_device_required', 409);
      sourceId = task.origin.sourceDevice;
      entry = task.origin.sessionId;
      if (task.scope.kind === 'project' && l.bot(task.origin.botId).scope.kind === 'private')
        epoch = l.grant(task.origin.botId, task.scope.id).epoch;
    } else {
      if (m.role !== 'bot' || input.taskVersion !== undefined) throw new Fault('assignment_required', 403);
      if (input.source !== undefined) {
        source = refs([input.source])![0]!;
        const device = this.work.messages.device(sessionId, source);
        if (!device || device === 'server' || !this.work.messages.sourceCurrent(sessionId, source))
          throw new Fault('stale_reference', 409);
        sourceId = device;
      }
    }
    const capability = oneOf(input.capability, capabilities);
    const targetId =
      input.targetId !== undefined
        ? this.devices.device(safeId(input.targetId)).id
        : this.registry.choose(sourceId, capability, m.id, l.actor(entry)?.id ?? m.id, task?.ownerId);
    const now = this.devices.clock();
    const args = input.args;
    fields(args, capability === 'alarm.create' ? ['fireAt', 'label'] : ['label']);
    const fireAt = capability === 'alarm.create' ? positive(args.fireAt) : undefined;
    const expiresAt = Math.min(positive(input.expiresAt), fireAt ?? Infinity);
    if (expiresAt <= now) throw new Fault('operation_expired', 409);
    const o: Operation = {
      id: operationId,
      version: 0,
      seq: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt,
      sessionId: entry,
      memberId: m.id,
      sourceId,
      targetId,
      source,
      capability,
      taskId: task?.id,
      taskVersion: task?.version,
      run: task?.run,
      accessEpoch: epoch,
      args: { label: label(args.label), fireAt },
      state: 'choose',
    };
    this.refresh(o, true);
    this.store.finish(id, { value: { id, sessionId, seq: o.seq, at: now, received: true } });
    return o;
  }

  private update(peer: Peer, input: Dict) {
    const key = safeId(input.operationId);
    const o = this.get(key);
    const check = (...keys: string[]) => fields(input, ['kind', 'operationId', 'version', ...keys]);
    if (input.kind === 'result') {
      // Reconcile an in-flight or uncertain result, never repeat the action.
      check('outcome', 'resourceId');
      if (peer.id !== o.targetId || !o.claimedAt) throw new Fault('not_executor', 403);
      const outcome = oneOf(input.outcome, ['done', 'failed', 'opened', 'unknown'] as const);
      const resourceId = outcome === 'done' ? safeId(input.resourceId) : undefined;
      const next: Status = outcome === 'done' || outcome === 'failed' ? outcome : 'uncertain';
      if (finished(o)) {
        if (next !== o.state || resourceId !== o.resourceId) throw new Fault('operation_closed', 409);
        return o;
      }
      if (!started(o)) throw new Fault('not_claimed', 409);
      if (o.state === next && o.reason === outcome) return o;
      o.resourceId = resourceId;
      this.save(o, next, outcome);
      return o;
    }
    if (o.version !== positive(input.version)) throw new Fault('stale_operation', 409);
    if (finished(o)) throw new Fault('operation_closed', 409);
    if (input.kind === 'cancel') {
      check();
      this.save(o, started(o) ? 'uncertain' : 'cancelled', 'user_cancelled');
      return o;
    }
    if (started(o)) throw new Fault('already_claimed', 409);
    if (input.kind === 'select') {
      check('targetId');
      o.targetId = this.devices.device(safeId(input.targetId)).id;
      o.approved = false;
      this.refresh(o, true);
      return o;
    }
    if (input.kind === 'authorize') {
      check('allow');
      if (o.state !== 'permission' || typeof input.allow !== 'boolean')
        throw new Fault('not_awaiting_authorization', 409);
      if (!input.allow) this.save(o, 'cancelled', 'user_declined');
      else {
        o.approved = true;
        this.refresh(o, true);
      }
      return o;
    }
    if (input.kind === 'claim') {
      check('confirmed');
      if (o.targetId !== peer.id) throw new Fault('not_executor', 403);
      if (
        o.state !== 'ready' &&
        !(o.state === 'attention' && o.reason === 'local_confirmation' && input.confirmed === true)
      )
        throw new Fault('operation_not_ready', 409);
      o.claimedAt = this.devices.clock();
      this.save(o, 'executing');
      return { ...o, execute: { capability: o.capability, version: 1, args: o.args } };
    }
    throw new Fault('invalid_operation', 400);
  }
  command(peer: Peer, input: unknown) {
    if (!record(input) || typeof input.kind !== 'string') throw new Fault('invalid_operation', 400);
    if (!this.devices.active(peer.id)) throw new Fault('device_revoked', 403);
    this.sweep();
    return this.store.transaction(() => {
      if (input.kind === 'register' || input.kind === 'prefer' || input.kind === 'grant') {
        if (input.kind !== 'register' && !peer.manage) throw new Fault('device_admin_required', 403);
        const data =
          input.kind === 'register'
            ? this.registry.register(peer, input)
            : input.kind === 'prefer'
              ? this.registry.prefer(input)
              : this.registry.grant(this.work.ledger.member(safeId(input.memberId)).id, input);
        this.store.append('server', { type: 'device.settings', deviceId: peer.id, kind: input.kind }, 'user');
        this.sweep();
        return data;
      }
      if (input.kind === 'request') {
        if (safeId(input.id).startsWith('notify_')) throw new Fault('reserved_command_id', 400);
        return this.create(peer, input);
      }
      return this.update(peer, input);
    });
  }
  page(peer: Peer, after: number, capability?: string) {
    if (after < 0 || after > this.store.latest() || !Number.isSafeInteger(after))
      throw new Fault('invalid_cursor', 409);
    if (!this.devices.active(peer.id)) throw new Fault('device_revoked', 403);
    this.sweep();
    const cap = capability === undefined ? undefined : oneOf(capability, capabilities);
    const items = this.db
      .prepare('SELECT data FROM device_actions WHERE seq>? ORDER BY seq LIMIT 100')
      .all(after)
      .map(decode);
    return {
      items,
      after: items.at(-1)?.seq ?? after,
      cursor: this.store.latest(),
      candidates: cap ? this.registry.candidates(cap) : undefined,
      preference: cap ? this.registry.preference(peer.id, cap) : undefined,
    };
  }
}
