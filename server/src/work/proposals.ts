import { Fault, inputText, safeId, type Dict } from '../common.ts';
import { restricted } from '../history.ts';
import type { Independent } from '../independent.ts';
import { membership } from '../recall.ts';
import type { Entry, State } from '../store.ts';
import { botPet, label, localId, oneOf, type Member, type Pet } from './model.ts';
import { petInput } from './companions.ts';
import { localTool } from './tools.ts';
import type { WorkService } from './service.ts';

type Proposal = {
  id: string;
  messageId: string;
  sourceVersion: number;
  author: string;
  epoch: number;
  projectId?: string;
  at: number;
  hint?: string;
  boundAt?: number;
  boundBot?: string;
  profile?: {
    name: string;
    title: string;
    instructions: string;
    provider: 'codex' | 'claude' | 'antigravity';
    model?: string;
    delegation?: string;
    pet?: Pet;
  };
  status: 'pending' | 'created' | 'dismissed';
  resolvedAt?: number;
  memberId?: string;
  withdrawnByAuthor?: true;
  supersededBy?: string;
  replaces?: string;
};
const decode = (row: Record<string, unknown>): Proposal => JSON.parse(String(row.data));
const stale = (): never => {
  throw new Fault('stale_bot_proposal', 409);
};

// A suggestion has no executable authority. Bind its immutable contents to a
// specific human message revision. Only the human work command can resolve it.
export class BotProposals {
  private readonly work: WorkService;
  private readonly clock: () => number;
  constructor(work: WorkService, clock: () => number) {
    this.work = work;
    this.clock = clock;
    work.ledger.db.exec(`CREATE TABLE IF NOT EXISTS bot_proposals(
      id TEXT PRIMARY KEY, session TEXT NOT NULL, message TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS bot_proposal_source ON bot_proposals(session,message,revision)`);
  }
  private forMessage(session: string, message: string, version: number) {
    return this.work.ledger.db
      .prepare('SELECT data FROM bot_proposals WHERE session=? AND message=? AND revision=?')
      .all(session, message, version)
      .map(decode);
  }
  private available(m: Member, p: Proposal) {
    if (
      m.id !== p.author ||
      m.role !== 'bot' ||
      m.quick ||
      m.departure ||
      m.archived ||
      p.projectId !== (m.scope.kind === 'project' ? m.scope.id : undefined)
    )
      return false;
    try {
      return membership(this.work.ledger, m) === p.epoch;
    } catch (e) {
      if (e instanceof Fault && e.code === 'memory_unavailable') return false;
      throw e;
    }
  }
  page(session: string, messages: { id: string; version: number; withdrawn?: boolean; source: string }[]) {
    const m = this.work.ledger.actor(session);
    if (!m || m.role !== 'bot' || m.quick) return [];
    return messages.flatMap((msg) =>
      msg.source === 'user' && !msg.withdrawn
        ? this.forMessage(session, msg.id, msg.version).filter((p) => this.available(m, p))
        : [],
    );
  }
  project({ sessionId, event: e }: Entry) {
    if (e.type === 'input.edited' || e.type === 'input.withdrawn')
      this.work.ledger.db
        .prepare('DELETE FROM bot_proposals WHERE session=? AND message=? AND revision<?')
        .run(sessionId, String(e.messageId), Number(e.version));
  }
  private save(
    state: State,
    ref: { messageId: string; version: number },
    m: Member,
    details: Pick<Proposal, 'profile' | 'hint' | 'replaces'>,
  ) {
    const l = this.work.ledger;
    const epoch = membership(l, m);
    const id = localId('proposal', m.id, ref, epoch, details);
    const previous = this.forMessage(m.sessionId, ref.messageId, ref.version);
    const reply = (p: Proposal) => ({
      proposalId: p.id,
      name: p.profile?.name,
      status: p.boundAt ? 'bound' : p.status,
      memberId: p.memberId,
    });
    const same = previous.find((p) => p.id === id);
    if (same) return reply(same);
    const live = previous.filter(p => !p.withdrawnByAuthor && p.id !== details.replaces);
    if (live.length >= 6 || live.some((p) => p.profile?.name === details.profile?.name))
      throw new Fault('proposal_conflict', 409);
    if (details.replaces) this.withdraw(m, details.replaces, id);
    const p: Proposal = {
      id,
      messageId: ref.messageId,
      sourceVersion: ref.version,
      author: m.id,
      epoch,
      at: this.clock(),
      projectId: m.scope.kind === 'project' ? m.scope.id : undefined,
      ...details,
      status: 'pending',
    };
    l.db
      .prepare('INSERT INTO bot_proposals VALUES(?,?,?,?,?)')
      .run(id, state.id, p.messageId, p.sourceVersion, JSON.stringify(p));
    l.store.append(state.id, { type: 'session.botProposed', proposalId: id, messageId: p.messageId });
    return reply(p);
  }

  // A Bot owns its unapproved member proposals only. Resolve and create the
  // successor in one transaction so a failed edit leaves the original usable.
  private own(m: Member, id: string) {
    const row = this.work.ledger.db.prepare('SELECT data FROM bot_proposals WHERE session=? AND id=?')
      .get(m.sessionId, id);
    if (!row) return stale();
    const p = decode(row);
    if (!p.profile || p.boundAt || !this.available(m,p) ||
        !this.work.messages.sourceCurrent(m.sessionId, {messageId:p.messageId, version:p.sourceVersion}))
      return stale();
    return p;
  }
  private withdraw(m: Member, id: string, successor?: string) {
    const p = this.own(m,id);
    if (p.withdrawnByAuthor && !successor) return;
    if (p.status !== 'pending') return stale();
    const l = this.work.ledger;
    p.status = 'dismissed';
    p.withdrawnByAuthor = true;
    p.supersededBy = successor;
    p.resolvedAt = this.clock();
    l.db.prepare('UPDATE bot_proposals SET data=? WHERE id=?').run(JSON.stringify(p),id);
    l.store.append(m.sessionId,{type:'session.botProposalResolved', proposalId:id,
      messageId:p.messageId, status:p.status, withdrawnByAuthor:true, supersededBy:successor});
  }

  managementTool(state: State) {
    const l = this.work.ledger;
    return localTool('bot_proposals',
      'List or read your own pending resident Bot proposals. Withdraw an obsolete one by ID. To revise in one step use bot_propose with replaces. Cannot create members or change decisions.',
      {
        action: {type:'string', enum:['list','read','withdraw']},
        proposalId: {type:'string', description:'Required for read and withdraw.'},
        offset: {type:'integer', minimum:0},
      }, ['action'], args => l.store.transaction(() => {
        const m = l.actor(state.id);
        if (!m || m.role !== 'bot' || m.departure || m.archived || m.quick ||
            state.active?.phase !== 'running' || state.active.taskId || state.active.silent ||
            this.work.board.routines.scope(m,state.active.turnId))
          throw new Fault('not_allowed',403);
        const action = oneOf(args.action,['list','read','withdraw'] as const);
        if (action === 'list') {
          const offset = args.offset ?? 0;
          if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
            throw new Fault('invalid_offset',400);
          const rows = l.db.prepare(`SELECT data FROM bot_proposals WHERE session=?
            AND json_extract(data,'$.epoch')=? AND json_extract(data,'$.author')=?
            AND json_extract(data,'$.status')='pending' AND json_extract(data,'$.profile') IS NOT NULL
            ORDER BY rowid DESC LIMIT 13 OFFSET ?`).all(state.id,membership(l,m),m.id,offset);
          return {items:rows.slice(0,12).map(decode).map(p => ({
            proposalId:p.id, name:p.profile!.name, title:p.profile!.title, pet:p.profile!.pet, at:p.at,
          })), ...(rows.length>12 && {nextOffset:offset+12})};
        }
        const proposalId = safeId(args.proposalId);
        if (action === 'read') {
          const p = this.own(m,proposalId);
          if (p.status !== 'pending') return stale();
          return {proposalId, profile:p.profile};
        }
        this.withdraw(m,proposalId);
        return {proposalId,status:'withdrawn'};
      }));
  }

  bindingTool(state: State, direct: () => ReturnType<Independent['direct']>) {
    const l = this.work.ledger;
    return localTool(
      'native_binding_propose',
      'Ask the human to choose an existing external thread and a project Bot in the client for read-only access. Use only on direct request. No discovery, sending, conversion or access before confirmation. Check native_session list after approval.',
      {
        hint: {
          type: 'string',
          description: 'Short purpose. Never include transcripts or credentials.',
          maxLength: 200,
        },
      },
      ['hint'],
      (args) =>
        l.store.transaction(() => {
          const { ref } = direct();
          const m = l.actor(state.id);
          if (
            !m ||
            m.scope.kind !== 'project' ||
            m.role !== 'bot' ||
            m.quick ||
            m.departure ||
            m.archived ||
            state.active?.taskId ||
            state.active?.silent
          )
            throw new Fault('human_instruction_required', 403);
          const hint = inputText(args.hint, 200).trim();
          if (restricted.test(hint) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(hint))
            throw new Fault('invalid_text', 400);
          return this.save(state, ref, m, { hint });
        }),
    );
  }

  // A native binding is a separate management-device action. Revalidate
  // the proposal inside the native journal transaction after provider I/O.
  bind(projectId: string, proposalId: string, botId: string) {
    const l = this.work.ledger;
    const row = l.db.prepare('SELECT data FROM bot_proposals WHERE id=?').get(proposalId);
    if (!row) return stale();
    const p = decode(row);
    const author = l.member(p.author);
    if (
      !this.available(author, p) ||
      p.projectId !== projectId ||
      p.boundAt ||
      (p.profile ? p.status !== 'created' || botId !== p.memberId : p.status !== 'pending') ||
      !this.work.messages.sourceCurrent(author.sessionId, {
        messageId: p.messageId,
        version: p.sourceVersion,
      })
    )
      return stale();
    p.boundAt = this.clock();
    p.boundBot = botId;
    l.db.prepare('UPDATE bot_proposals SET data=? WHERE id=?').run(JSON.stringify(p), p.id);
    l.store.append(author.sessionId, { type: 'session.botBound', proposalId: p.id, botId }, 'user');
  }

  tool(state: State, direct: () => ReturnType<Independent['direct']>) {
    const l = this.work.ledger;
    const providers = ['codex', 'claude', 'antigravity'] as const;
    return localTool(
      'bot_propose',
      'Suggest one permanent Bot per call for the current project or global conversation on direct human request. Check existing members first. For task execution use work_delegate instead. Only the human can create a Bot by approving its card in the client. A pending proposal is NOT a member. Use work_list after approval.',
      {
        name: { type: 'string', maxLength: 120 },
        title: { type: 'string', maxLength: 60 },
        instructions: {
          type: 'string',
          maxLength: 4000,
          description:
            'Full standing duties shown to the human. No secrets, private transcripts or permission grants.',
        },
        provider: { type: 'string', enum: this.work.managedEngines ? providers : ['codex'] },
        model: {
          type: 'string',
          description: 'Optional exact model ID from work_capabilities. Otherwise use engine default.',
        },
        delegation: { type: 'string', maxLength: 320, description: 'Optional delegation preference.' },
        pet: petInput,
        replaces: {type:'string', description:'Optional pending ID from bot_proposals. Supersede your prior draft atomically.'},
      },
      ['name', 'title', 'instructions'],
      (args) =>
        l.store.transaction(() => {
          const { ref } = direct();
          const m = l.actor(state.id);
          if (
            !m ||
            m.role !== 'bot' ||
            m.quick ||
            m.departure ||
            m.archived ||
            state.active?.taskId ||
            state.active?.silent
          )
            throw new Fault('human_instruction_required', 403);
          const profile: Omit<NonNullable<Proposal['profile']>, 'pet'> = {
            name: label(args.name),
            title: inputText(args.title, 60).trim(),
            instructions: inputText(args.instructions, 4000).trim(),
            provider: oneOf(args.provider ?? m.provider ?? 'codex', providers),
            ...(args.model !== undefined && { model: inputText(args.model, 160) }),
            ...(args.delegation !== undefined && { delegation: inputText(args.delegation, 320).trim() }),
          };
          if (!this.work.managedEngines && profile.provider !== 'codex')
            throw new Fault('native_unsupported', 409);
          if (
            Object.values(profile).some(
              (v) =>
                restricted.test(v) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(v.replace(/[\n\t\r]/g, '')),
            ) ||
            [profile.name, profile.title, profile.model ?? ''].some((v) => /[\p{Cc}]/u.test(v))
          )
            throw new Fault('invalid_text', 400);
          return this.save(state, ref, m, {
            ...(args.replaces !== undefined && {replaces: safeId(args.replaces)}),
            profile: args.pet === undefined ? profile : { ...profile, pet: botPet(args.pet) },
          });
        }),
    );
  }

  // Runs inside the same transaction as member creation and command receipts.
  resolve(
    m: Member,
    input: Dict,
    create: (proposal: Proposal & { profile: NonNullable<Proposal['profile']> }) => Member,
  ) {
    const l = this.work.ledger;
    const row = l.db
      .prepare('SELECT data FROM bot_proposals WHERE session=? AND id=?')
      .get(m.sessionId, safeId(input.proposalId));
    if (!row) return stale();
    const p = decode(row);
    const status =
      oneOf(input.action, ['approve', 'dismiss'] as const) === 'approve' ? 'created' : 'dismissed';
    if (
      !this.available(m, p) ||
      !this.work.messages.sourceCurrent(m.sessionId, { messageId: p.messageId, version: p.sourceVersion })
    )
      return stale();
    if (p.boundAt) return stale();
    if (p.status === status) return p.memberId;
    if (p.status !== 'pending') return stale();
    if (status === 'created') {
      if (!p.profile) return stale();
      const duplicate = l.db
        .prepare(
          `SELECT 1 FROM members WHERE json_extract(data,'$.role')='bot'
        AND json_extract(data,'$.quick') IS NULL AND json_extract(data,'$.name')=?
        AND json_extract(data,'$.scope.kind')=? AND (? IS NULL OR json_extract(data,'$.scope.id')=?)`,
        )
        .get(p.profile.name, m.scope.kind, p.projectId ?? null, p.projectId ?? null);
      if (duplicate) throw new Fault('proposal_conflict', 409);
      p.memberId = create({ ...p, profile: p.profile }).id;
    }
    p.status = status;
    p.resolvedAt = this.clock();
    l.db.prepare('UPDATE bot_proposals SET data=? WHERE id=?').run(JSON.stringify(p), p.id);
    l.store.append(
      m.sessionId,
      {
        type: 'session.botProposalResolved',
        proposalId: p.id,
        messageId: p.messageId,
        status,
        memberId: p.memberId,
      },
      'user',
    );
    return p.memberId;
  }
}
