import { type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { fixture, until } from './util.ts';
import type { Action } from '../src/work/model.ts';

export function team(t: TestContext, options: Partial<ConstructorParameters<typeof Runtime>[1]> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bm-team-'));
  const store = new Store(join(root, 'test.db'), 'testing', options.clock);
  const app = new Runtime(store, {
    autoRegister: true,
    maxHosts: 8,
    launch: { ...fixture, cwd: root, env:options.harness?.network ? {TEST_NETWORK:'1'} : fixture.env },
    ...options,
  });
  t.after(async () => {
    await app.shutdown();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  let serial = 0;
  const w = app.work;
  const l = w.ledger;
  const cmd = (sessionId: string, kind: string, extra: Record<string, unknown> = {}) =>
    w.command({ sessionId, kind, id: 'op' + ++serial, ...extra });
  const control = (
    sessionId: string,
    taskId: string,
    action: Action,
    text?: string,
    extra: Record<string, unknown> = {},
  ) =>
    cmd(sessionId, 'control', {
      taskId,
      version: l.task(taskId).version,
      action,
      text,
      from: l.actor(sessionId)?.role === 'worker' ? 'worker' : 'panel',
      ...extra,
    });
  const chat = (sessionId: string, text: string, id = 'chat' + ++serial) =>
    app.command({ kind: 'message', text, sessionId, id });
  const replies = (sid: string) => app.messages.page(sid).messages.filter((m) => m.direction === 'out');
  const script = async (sid: string, tool: string, args: Record<string, unknown>) => {
    // Count only replies to new turns, even after the first message page fills.
    const after = store.latest();
    const reply = () => app.messages.page(sid, after).messages.findLast(m => m.direction === 'out');
    await chat(sid, 'Test tool:' + JSON.stringify({ tool, args }));
    await until(() => reply()?.status === 'complete');
    return reply()!.text;
  };
  const task = (sid: string, title: string, brief = 'research', extra: Record<string, unknown> = {}) =>
    cmd(sid, 'delegate', { title, brief, ...extra }).taskId!;
  const worker = (id: string) => l.member(l.task(id).executorId!);
  const state = (id: string) => app.snapshot().sessions.find((s) => s.id === id);
  return { root, app, store, w, l, cmd, control, chat, replies, script, task, worker, state };
}
