import type { Runtime } from '../src/runtime.ts';
import type { State } from '../src/store.ts';

// Synthetic past turns for the isolated history tests. No native session.
export function dialog(app: Runtime, sessionId: string) {
  app.work.register(sessionId);
  const state: State = { id: sessionId, role: 'bot', archived: false, paused: false, queue: [] };
  function exchange(id: string, text: string, reply: string) {
    app.store.reserve(id, sessionId, id);
    app.messages.accept(state, { id, sessionId, kind: 'message', text }, { id, sessionId });
    const work = state.queue.shift()!;
    app.messages.transition(state, work, 'sending', id, 'start');
    app.messages.observed(state, id, { type: 'input.observed', turnId: id, clientId: id, itemId: id });
    app.messages.output(state, id, {
      type: 'message.completed',
      turnId: id,
      itemId: id,
      phase: 'final_answer',
      text: reply,
    });
  }
  return { state, exchange };
}
