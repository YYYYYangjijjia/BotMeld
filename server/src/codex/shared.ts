import { readFileSync, readlinkSync } from 'node:fs';
import { digest, Fault, object, record, type Dict } from '../common.ts';
import { connectCodexSocket } from '../native/codex-socket.ts';
import type { Launch } from './host.ts';
import { managedFile, ownerOf, writerState } from './writers.ts';

type Connection = Awaited<ReturnType<typeof connectCodexSocket>>;

// Only the already-bound, managed thread may be joined. No enumeration,
// loading a personal thread, taking a lock, or changing the daemon's config.
export class SharedWriter {
  private readonly connection: Connection;
  private readonly launch: Launch;
  private readonly threadId: string;
  private identity?: string;

  constructor(connection: Connection, launch: Launch, threadId: string) {
    this.connection = connection;
    this.launch = launch;
    this.threadId = threadId;
  }

  // Only authenticate a relay launched directly by this connection's
  // verified daemon. Never enumerate, manage or signal its children.
  ownsChild(pid: number) {
    try {
      this.connection.check();
      const dir = '/proc/' + pid;
      const status = readFileSync(dir + '/status', 'utf8');
      return (
        Number(status.match(/^PPid:\s*(\d+)/m)?.[1]) === this.connection.pid &&
        readlinkSync(dir + '/exe') === process.execPath
      );
    } catch {
      return false;
    }
  }

  private verify(thread: Dict, cold = false) {
    if (
      thread.id !== this.threadId ||
      thread.cwd !== this.launch.cwd ||
      thread.originator !== 'botmeld' ||
      thread.ephemeral ||
      thread.forkedFromId ||
      thread.attachedToThreadId ||
      thread.parentThreadId ||
      thread.agentRole ||
      thread.agentNickname
    )
      throw new Fault('native_changed', 409);
    if (object(thread.status).type !== (cold ? 'notLoaded' : 'idle')) throw new Fault('thread_busy', 409);
    const file = cold ? managedFile(thread, this.launch).file : ownerOf(thread, this.launch, this.connection);
    if (cold) {
      const writers = writerState(new Set([String(thread.path)]));
      if (!writers.known || writers.foreign.size) throw new Fault('thread_busy', 409);
    }
    const identity = digest([thread.path, file]);
    if (this.identity && this.identity !== identity) throw new Fault('native_changed', 409);
    this.identity = identity;
  }

  async cold() {
    this.connection.check();
    const result = object(
      await this.connection.wire.request(
        'thread/read',
        {
          threadId: this.threadId,
          includeTurns: false,
        },
        3000,
      ),
    );
    const thread = object(result.thread);
    const unloaded = object(thread.status).type === 'notLoaded';
    this.verify(thread, unloaded);
    return unloaded;
  }

  async idle() {
    const { wire } = this.connection;
    const threadId = this.threadId;
    this.connection.check();
    const read = async () => {
      const result = object(await wire.request('thread/read', { threadId, includeTurns: false }, 3000));
      this.verify(object(result.thread));
    };
    await read();
    const [goal, queue, terminals] = await Promise.all([
      wire.request('thread/goal/get', { threadId }, 3000),
      wire.request('thread/queue/list', { threadId }, 3000),
      wire.request('thread/backgroundTerminals/list', { threadId, limit: 1 }, 3000),
    ]);
    if (!record(goal) || (goal.goal != null && (!record(goal.goal) || goal.goal.status !== 'complete')))
      throw new Fault('thread_busy', 409);
    for (const page of [queue, terminals])
      if (!record(page) || !Array.isArray(page.data) || page.nextCursor || page.data.length)
        throw new Fault('thread_busy', 409);
    // A peer may have started work while the queues were being checked.
    await read();
  }

  async join(load?: Dict) {
    if (load) {
      if (!(await this.cold())) throw new Fault('thread_busy', 409);
    } else await this.idle();
    const reply = object(
      await this.connection.wire.request('thread/resume', {
        ...load,
        threadId: this.threadId,
        excludeTurns: true,
      }),
    );
    this.verify(object(reply.thread));
    return reply;
  }
}

// turn/start can also steer an already-running native turn. Neither a "started"
// packet nor the RPC response grants us control of that turn. Only bind if we
// witnessed a fresh start and its first input was the exact version we sent.
export class SharedClaim {
  private readonly clientId: string;
  private readonly candidates = new Set<string>();
  private readonly proof = Promise.withResolvers<string | undefined>();

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  observe(method: string, p: Dict) {
    if (method === 'turn/started' && record(p.turn) && typeof p.turn.id === 'string') {
      if (this.candidates.size < 8) this.candidates.add(p.turn.id);
    }
    if (
      (method === 'item/started' || method === 'item/completed') &&
      record(p.item) &&
      p.item.type === 'userMessage' &&
      typeof p.turnId === 'string' &&
      this.candidates.delete(p.turnId) &&
      p.item.clientId === this.clientId
    ) {
      this.proof.resolve(p.turnId);
      return p.turnId;
    }
  }

  async matches(id: string) {
    const timer = setTimeout(() => this.proof.resolve(undefined), 3500);
    try {
      return (await this.proof.promise) === id;
    } finally {
      clearTimeout(timer);
    }
  }
}
