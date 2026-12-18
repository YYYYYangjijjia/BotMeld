// A controlled delegation experiment, not a general-purpose task dispatcher.
// No external account, conversation, task or file is selected by the model.
import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeOf, delay, Fault, inputText } from '../src/common.ts';
import { CodexSession } from '../src/codex/session.ts';
import { localCodex } from '../src/codex/host.ts';
import type { LocalTool } from '../src/codex/requests.ts';
import { Store } from '../src/store.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { listen } from '../src/http.ts';
import { Client } from './client.ts';

const dir = mkdtempSync(join(tmpdir(), 'botmeld-chat-'));
const cwd = join(dir, 'paper');
mkdirSync(cwd, { mode: 0o700 });
const db = join(dir, 'probe.sqlite'),
  reportFile = join(cwd, 'review.md');
const taskId = 'paper',
  sessionId = 'alice',
  worker = 'bob',
  source = { messageId: 'review', version: 1 };
const gate = Promise.withResolvers<string>();
const evidence = 'DATA' + randomBytes(5).toString('hex');
const change = process.argv.includes('--intervene') ? 'NOTE' + randomBytes(5).toString('hex') : undefined;
let waiting = false,
  finished = false,
  assigned = false;
const empty = { type: 'object', properties: {}, additionalProperties: false, required: [] };
const lead: LocalTool = {
  name: 'delegate_review',
  description: 'Assign the single paper review to Bob. Returns immediately. Do not poll.',
  inputSchema: empty,
  async run() {
    if (!assigned) {
      assigned = true;
      await app.command({
        id: 'work',
        sessionId: worker,
        role: 'worker',
        kind: 'send',
        taskId,
        text: 'You are Bob. Use read_sample once. Check the missing records and their percentage. Use submit_review once with a concise finding, percentage and exact sample code. No other tools. Then reply submitted.',
      });
      taskEvent('task.assigned');
    }
    return 'Review assigned. Reply briefly right away, do not wait or check. A result will be sent later.';
  },
};
const read: LocalTool = {
  name: 'read_sample',
  inputSchema: empty,
  description: 'Get the synthetic paper data once it becomes available.',
  async run(_, signal) {
    waiting = true;
    return Promise.race([
      gate.promise,
      new Promise<string>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Fault('cancelled')), { once: true });
      }),
    ]);
  },
};
const submit: LocalTool = {
  name: 'submit_review',
  description: 'Submit the review and its data code to Alice, once per paper.',
  inputSchema: {
    type: 'object',
    properties: { summary: { type: 'string' } },
    required: ['summary'],
    additionalProperties: false,
  },
  async run(args) {
    const summary = inputText(args.summary, 1024);
    if (!waiting || !summary.includes(evidence) || !summary.includes('6.25%'))
      return 'Include the supplied data code and missing percentage to two decimal places including %.';
    if (change && !summary.includes(change))
      return 'Include the user’s additional review code received during the task.';
    if (finished) return 'Already delivered.';
    writeFileSync(reportFile, summary + '\n', { flag: 'wx', mode: 0o600 });
    taskEvent('task.completed');
    const result = {
      id: 'report',
      sessionId,
      senderId: worker,
      taskId,
      text: 'review.md\n' + summary,
      references: [source],
    };
    const receipt = await app.report(result);
    const duplicate = await app.report(result);
    if (receipt.seq !== duplicate.seq) throw new Fault('duplicate_report');
    finished = true;
    return 'Submitted to Alice.';
  },
};
const instructions =
  'Isolated conversation test. No shell, external tools, files, or waiting. Use only the explicitly requested review tools. Alice: delegate only when the human requests a review. Respond to all new questions while the review is pending. When Bob returns the report, proactively tell the user the main conclusion, exact percentage, exact DATA code and review.md. Do not delegate again.';
const options = {
  launch: localCodex(cwd),
  session: { instructions },
  turn: { effort: 'low' },
  toolsFor: (id: string) => (id === worker ? [read, submit] : [lead]),
};
const store = new Store(db, workspaceKey(options));
const app = new Runtime(store, options);
function taskEvent(type: 'task.assigned' | 'task.completed' | 'task.accepted') {
  const state = store.sessions().find((s) => s.id === sessionId)!;
  store.record(
    state,
    { type, taskId, worker, source, report: type === 'task.assigned' ? undefined : 'review.md' },
    'server',
    false,
  );
}
const history = () => app.messages.page(sessionId).messages;
const replies = () => history().filter((m) => m.direction === 'out' && m.status === 'complete');
const snapshot = (id: string) => app.snapshot().sessions.find((s) => s.id === id);
async function until(label: string, predicate: () => unknown) {
  const end = Date.now() + 50_000;
  do {
    for (const state of app.snapshot().sessions) {
      if (state.review) throw new Fault(state.review.reason);
      if (state.active?.questions.length) throw new Fault('unexpected_prompt');
    }
    if (predicate()) return;
    await delay(25);
  } while (Date.now() < end);
  throw new Fault(label + '_timeout');
}

async function main() {
  const token = randomBytes(32).toString('hex');
  const server = await listen(app, { token });
  try {
    const client = new Client(server.port, token);
    const feed = await client.stream(0, sessionId);
    await client.post({
      sessionId,
      id: source.messageId,
      taskId,
      text: 'Please arrange the review of paper A. Call delegate_review once. Reply briefly and immediately after assignment.',
    });
    await until('delegate', () => assigned && waiting && replies().length && !snapshot(sessionId)?.active);
    if (change) {
      await client.send({
        id: 'change',
        kind: 'steer',
        sessionId: worker,
        turnId: 'work',
        text:
          'Additional user requirement for Bob: include my exact review code ' +
          change +
          ' inside the summary sent to submit_review. Keep both this and the data verification code.',
      });
      if (history().some((m) => m.text.includes(change))) throw new Fault('cross_thread_input');
    }
    const questions = Array.from({ length: 3 }, (_, i) => [randomInt(11, 46) + 100 * i, randomInt(46, 91)]);
    const before = store.latest();
    const begin = Date.now();
    for (const [i, pair] of questions.entries()) {
      const text = `另一个小问题，${pair[0]} + ${pair[1]} 等于几？请给出数字。若收到多条，依次回答尚未回答的各道算术题。`;
      const receipt = await client.post({
        sessionId,
        id: 'q' + i,
        text,
        references: i ? [{ messageId: 'q' + (i - 1), version: 1 }] : [],
      });
      if (!receipt.received) throw new Fault('missing_receipt');
    }
    await until('answers', () => {
      const text = replies()
        .filter((m) => m.seq > before)
        .map((m) => m.text)
        .join(' ');
      return (
        questions.every(([a, b]) => new RegExp(`\\b${a! + b!}\\b`).test(text)) &&
        !snapshot(sessionId)?.active &&
        !snapshot(sessionId)?.queue.length
      );
    });
    if (finished || !snapshot(worker)?.active) throw new Fault('worker_not_in_flight');
    for (const [i, [a, b]] of questions.entries()) {
      const request = history().find((m) => m.id === 'q' + i)!;
      const reply = replies().find((m) => m.seq > before && new RegExp(`\\b${a! + b!}\\b`).test(m.text))!;
      const elapsed = (at: number | undefined) => (at === undefined ? null : at - begin);
      const completion = store
        .after(before, 256)
        .find((r) => r.event.type === 'turn.completed' && r.event.turnId === reply.turnId);
      console.log('question', i + 1, {
        route: request.route,
        receivedMs: elapsed(request.at),
        dispatchMs: elapsed(request.dispatchAt),
        observedMs: elapsed(request.observedAt),
        firstDeltaMs: elapsed(reply.firstDeltaAt),
        replyMs: elapsed(reply.completedAt),
        turnMs: elapsed(completion?.at),
      });
      if (!reply.firstDeltaAt || !request.dispatchAt || !request.observedAt || !completion)
        throw new Fault('missing_timing');
      if (
        request.delivery !== 'delivered' ||
        request.at > request.dispatchAt ||
        request.dispatchAt > request.observedAt ||
        request.observedAt > reply.completedAt!
      )
        throw new Fault('missing_input_evidence');
      if (
        request.turnId !== reply.turnId ||
        !reply.references.some((ref) => ref.valid && ref.messageId === request.id)
      )
        throw new Fault('unrelated_answer');
    }
    await until('stream', () =>
      feed.rows.some(({ seq, event: e }) => seq > before && e.type === 'message.delta' && e.text.length > 0),
    );
    console.log('PASS  Alice delegated and answered three live questions while Bob waited for data');
    await client.send({ id: 'free', kind: 'release', sessionId });
    await feed.close();
    const cursor = feed.rows.at(-1)?.seq ?? 0;
    if (snapshot(sessionId)?.loaded) throw new Fault('host_not_released');
    gate.resolve(
      'Synthetic paper A. Of 48 records, 3 have missing duration. The data verification code is ' +
        evidence +
        '.',
    );
    await until(
      'return',
      () =>
        finished &&
        replies().some(
          (m) =>
            m.taskId === taskId &&
            m.text.includes(evidence) &&
            m.text.includes('review.md') &&
            m.text.includes('6.25%'),
        ) &&
        !snapshot(sessionId)?.active &&
        !snapshot(worker)?.active,
    );
    const replay = await client.stream(cursor, sessionId);
    if (change) {
      const adjusted = (await client.messages(worker)).messages.find((m) => m.id === 'change');
      if (adjusted?.delivery !== 'delivered' || adjusted.taskId !== taskId)
        throw new Fault('missing_adjustment');
      console.log('PASS  direct Worker intervention retained and applied in the submitted report');
    }
    const latest = store.latest();
    await until('replay', () => (replay.rows.at(-1)?.seq ?? 0) >= latest);
    if (replay.rows.some((r, i) => r.seq !== cursor + i + 1)) throw new Fault('replay_gap');
    if (replay.rows.filter(({ event: e }) => e.type === 'turn.started' && e.turnId === 'report').length !== 1)
      throw new Fault('report_not_unique');
    const result = (await client.messages(sessionId)).messages.find(
      (m) => m.direction === 'out' && m.text.includes(evidence),
    );
    if (!result?.references.some((ref) => ref.messageId === source.messageId && ref.valid))
      throw new Fault('missing_reply_source');
    taskEvent('task.accepted');
    await replay.close();
    console.log(
      'PASS  verified the report in the original thread after offline delivery, one wake and separate acceptance',
    );
  } finally {
    await server.close();
    for (const s of store.sessions()) {
      if (!s.binding) continue;
      const host = await CodexSession.open(options.launch, { ...options.session, ...s.binding }, () => {});
      try {
        await host.archive();
      } finally {
        await host.close();
      }
    }
  }
}

try {
  await main();
} catch (e) {
  console.error(
    'FAIL',
    codeOf(e),
    history().map((m) => [m.direction, m.delivery ?? m.status, m.route ?? m.phase, m.references.length]),
  );
  process.exitCode = 1;
} finally {
  store.close();
  if (existsSync(reportFile)) unlinkSync(reportFile);
  unlinkSync(db);
  rmdirSync(cwd);
  rmdirSync(dir);
}
