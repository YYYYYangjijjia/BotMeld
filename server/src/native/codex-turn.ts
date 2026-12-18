import { delay, digest, Fault, object, record, string, type Dict } from '../common.ts';
import type { Wire, RpcId } from '../codex/wire.ts';
import { notification, type FileAction } from '../codex/events.ts';
import { parseRequest } from '../codex/requests.ts';
import { NativeActivity } from '../codex/native.ts';
import type { NativeExecution, NativeResult } from './provider.ts';

type Handler = (method: string, p: unknown, id?: RpcId) => void;
type Borrowed = {
  id: string;
  attach: () => Promise<unknown[]>;
  verify: () => Promise<void>;
};
const uncertain = (reason = 'native_interrupted_unknown'): NativeResult => ({ status: 'uncertain', reason });

// Only a terminal event for the bound native turn finishes execution. An
// interrupt RPC returning {} is a receipt, not a completed interruption.
export async function execute(
  wire: Wire,
  input: NativeExecution,
  listen: (onFrame: Handler, disconnected: () => void) => void,
  adopted?: Borrowed,
): Promise<NativeResult> {
  const threadId = input.thread.id;
  const before: [string, Dict, RpcId | undefined][] = [];
  const tools = new Map<string, string>();
  const processes = new Map<string, string>();
  const files = new Map<string, FileAction[]>();
  const child = new NativeActivity();
  const done = Promise.withResolvers<NativeResult>();
  let turnId: string | undefined,
    ended = false,
    stopping = false;
  let timeout: NodeJS.Timeout | undefined;
  let part: string | undefined,
    visible = false;
  const finish = (result: NativeResult) => {
    if (ended) return;
    ended = true;
    clearTimeout(timeout);
    done.resolve(result);
  };
  const control = async () => {
    if (!turnId || ended || stopping) throw new Fault('native_control_changed', 409);
    stopping = true;
    timeout = setTimeout(() => finish(uncertain()), 18000);
    // Never retarget a delayed click at a new turn. The original client may
    // have continued, logged out or detached while this RPC was in flight.
    if (adopted) {
      try {
        await adopted.verify();
        if (ended || input.detach?.aborted) throw new Fault('native_control_changed', 409);
      } catch (e) {
        finish(uncertain('native_control_changed'));
        throw e;
      }
    }
    // Do not signal an OS process, clean a terminal list, or target another turn.
    await wire.request('turn/interrupt', { threadId, turnId }, 6000);
  };
  const respond = async (id: RpcId, method: string, p: Dict) => {
    // Unknown requests, secrets and session-wide grants must never be allowed.
    const question = parseRequest(method, p, files.get(String(p.itemId)));
    if (question?.kind !== 'approval') return wire.decline(id);
    const { detail, choices } = question;
    const yes = !!(
      choices.includes('accept') &&
      detail &&
      detail.length < 4096 &&
      input.approval &&
      (await input.approval(digest([id, turnId, p.itemId]), detail))
    );
    if (ended || stopping) return;
    if (!yes && !choices.includes('decline')) return wire.decline(id);
    wire.respond(id, { decision: yes ? 'accept' : 'decline' });
  };
  const incoming: Handler = (method, raw, id) => {
    if (adopted && id !== undefined) return;
    if (ended || !record(raw) || raw.threadId !== threadId) {
      if (id !== undefined) wire.decline(id);
      return;
    }
    if (!turnId) {
      if (before.length > 256) throw new Fault('frame_too_large');
      before.push([method, raw, id]);
      return;
    }
    if (id !== undefined) {
      if (raw.turnId !== turnId || stopping) wire.decline(id);
      else
        void respond(id, method, raw).catch(() => {
          try {
            wire.decline(id);
          } catch {
            finish(uncertain());
          }
        });
      return;
    }
    const event = notification(method, raw);
    if (!event || !('turnId' in event) || event.turnId !== turnId) return;
    if (event.type === 'turn.completed') {
      finish({ status: event.status });
    } else if (event.type === 'message.delta' || event.type === 'message.completed') {
      if (part !== event.itemId) {
        if (visible) input.output({ kind: 'delta', text: '\n\n' });
        part = event.itemId;
        visible = false;
      }
      if (event.text && (event.type === 'message.delta' || !visible)) {
        input.output({ kind: 'delta', text: event.text });
        visible = true;
      }
    } else if (event.type === 'tool.started' || event.type === 'tool.completed') {
      const start = event.type === 'tool.started';
      if (record(raw.item)) child.observe(raw.item, start);
      if (
        start &&
        record(raw.item) &&
        raw.item.type === 'commandExecution' &&
        typeof raw.item.processId === 'string'
      )
        processes.set(event.itemId, raw.item.processId);
      if (start) tools.set(event.itemId, event.tool);
      else tools.delete(event.itemId);
      if (event.files) files.set(event.itemId, event.files);
      const failed =
        ['failed', 'declined', 'cancelled', 'interrupted', 'errored'].includes(event.status ?? '') ||
        !!event.exitCode;
      input.output({
        kind: 'tool',
        id: event.itemId,
        name: event.tool,
        state: start ? 'running' : failed ? 'failed' : 'completed',
      });
    }
  };
  listen(incoming, () => finish(uncertain('native_unavailable')));
  let snapshot: unknown[] = [];
  if (adopted) {
    // Subscribe before the readback so the boundary cannot lose tool/turn
    // completions. A snapshot is never interpreted as a new request.
    snapshot = await adopted.attach();
    turnId = adopted.id;
    if (
      ended ||
      input.detach?.aborted ||
      before.some(([method, p]) => method === 'turn/completed' && record(p.turn) && p.turn.id === turnId)
    )
      throw new Fault('native_control_changed', 409);
    input.commit();
  } else {
    const data = {
      threadId,
      input: [
        { type: 'text', text: input.text },
        ...(input.images ?? []).map((path) => ({ type: 'localImage', path })),
      ],
    };
    input.commit();
    const response = object(await wire.request('turn/start', data));
    turnId = string(object(response.turn).id);
  }
  input.started({ id: turnId, interrupt: control });
  for (const item of snapshot) {
    if (!record(item) || !item.id || item.type === 'agentMessage' || item.type === 'userMessage') continue;
    const active = item.status === 'inProgress' || item.status === 'running';
    incoming(active ? 'item/started' : 'item/completed', { threadId, turnId, item });
  }
  for (const [method, p, id] of before) incoming(method, p, id);
  before.length = 0;
  const result = await done.promise;
  if (result.status === 'uncertain') return result;
  try {
    const sub = await child.status(wire);
    if (sub && sub !== 'clear') return uncertain('native_active_tools');
    const jobs = async () =>
      object(await wire.request('thread/backgroundTerminals/list', { threadId, limit: 64 }, 3000));
    let live = await jobs();
    if (!Array.isArray(live.data)) return uncertain('native_active_tools');
    if (live.data.length && !adopted && stopping && result.status === 'interrupted') {
      // A foreground command can outlive turn/completed. Only terminate its
      // exact engine handle, never a PID or another turn's background jobs.
      for (const job of live.data) {
        if (
          !record(job) ||
          typeof job.itemId !== 'string' ||
          typeof job.processId !== 'string' ||
          processes.get(job.itemId) !== job.processId
        )
          continue;
        await wire.request(
          'thread/backgroundTerminals/terminate',
          { threadId, processId: job.processId },
          2000,
        );
      }
    }
    if (live.data.length && stopping && result.status === 'interrupted') {
      // A borrowed turn has no authority to terminate the owner's shell.
      for (let n = 0; n < 10; n++) {
        await delay(120);
        live = await jobs();
        if (Array.isArray(live.data) && !live.data.length) break;
      }
    }
    if (!Array.isArray(live.data) || live.data.length || live.nextCursor)
      return uncertain('native_active_tools');
    const page = object(
      await wire.request(
        'thread/turns/list',
        { threadId, limit: 1, sortDirection: 'desc', itemsView: 'full' },
        5000,
      ),
    );
    const tail = Array.isArray(page.data) && page.data[0];
    if (!record(tail) || tail.id !== turnId || tail.status !== result.status) return uncertain();
    // Interrupted command items may be terminal only in the persisted
    // turn. Check the same turn and item after checking native terminals.
    if (tools.size && Array.isArray(tail.items)) {
      for (const item of tail.items) {
        if (!record(item) || typeof item.id !== 'string' || !tools.has(item.id)) continue;
        if (!['completed', 'failed', 'interrupted', 'cancelled', 'declined'].includes(String(item.status)))
          continue;
        input.output({
          kind: 'tool',
          id: item.id,
          name: tools.get(item.id)!,
          state: item.status === 'completed' ? 'completed' : 'failed',
        });
        tools.delete(item.id);
      }
    }
    if (tools.size) return uncertain('native_active_tools');
    return result;
  } catch {
    return uncertain();
  }
}
