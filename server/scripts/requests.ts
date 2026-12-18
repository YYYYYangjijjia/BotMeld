// Live Alice → Bob → Worker. Only synthetic values, never real permissions.
import { randomBytes, randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { codeOf, delay, Fault } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';
import { CodexSession } from '../src/codex/session.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { listen } from '../src/http.ts';
import { Client } from './client.ts';

const decline = process.argv.includes('--decline');
const native = process.argv.includes('--native');
if (decline && native) throw new Fault('choose_one_scenario');
const palette = ['GREEN', 'BLUE'].map((s) => s + randomBytes(3).toString('hex'));
const dir = mkdtempSync(join(tmpdir(), 'botmeld-requests-'));
const options = {
  launch: localCodex(dir),
  autoRegister: true,
  turn: { effort: 'low', plan: native },
  session: {
    approvalPolicy: decline ? ('untrusted' as const) : ('never' as const),
    instructions: decline
      ? 'Synthetic test of a user refusing one native command request. Only a Worker may request node --version once via shell. No other shell commands, files, network, or tools except work_assign, work_current and work_submit. When a colleague delegates, call work_assign immediately and end your turn. After refusal, no retry.'
      : native
        ? 'Synthetic planning exercise. No shell, files, web, implementation or other services. Use only work_* tools and request_user_input. ' +
          'As the Bot receiving an assignment from a colleague call work_assign once, then end the turn immediately. ' +
          'As Worker, collect the human palette preference with request_user_input. Send the plan back via work_submit. ' +
          'As Bot receiving a report, call work_read with reportVersion and tell the human the exact selected code. Do not accept or rework.'
        : 'Synthetic workflow test. Do not access the shell, web, files, other services or any tool except work_* and botmeld_ask. ' +
          'When receiving an assignment request as the owner, use work_assign once then end your turn. No polling. ' +
          'When executing as a Worker, ask the human for the sample code via botmeld_ask once with options []. ' +
          'After receiving the answer, call work_current then work_submit including the verbatim answer only in the Markdown. ' +
          'When alerted to a pending question, leave it to the human. When notified of a submitted report, use work_read with reportVersion then tell the human the exact code in the Markdown. No acceptance or task control.',
  },
};
const store = new Store(join(dir, 'runtime.sqlite'), workspaceKey(options));
const app = new Runtime(store, options);
const l = app.work.ledger;
const state = (id: string) => app.snapshot().sessions.find((s) => s.id === id);
async function until(label: string, check: () => unknown, cancelledSession?: string) {
  const end = Date.now() + 90000;
  do {
    for (const s of app.snapshot().sessions)
      if (s.review && !(s.id === cancelledSession && s.review.reason === 'turn_interrupted'))
        throw new Fault(s.review.reason);
    if (check()) return;
    await delay(80);
  } while (Date.now() < end);
  throw new Fault(label + '_timeout');
}
async function main() {
  const token = randomBytes(32).toString('hex');
  const server = await listen(app, { token });
  try {
    const client = new Client(server.port, token);
    const alice = await client.work({
      kind: 'project',
      sessionId: 'start',
      projectId: 'paper',
      name: 'Study',
      id: 'make',
      coordinatorName: 'Alice',
    });
    const a = alice.sessionId;
    const bob = await client.work({
      kind: 'bot',
      sessionId: a,
      id: 'member',
      name: 'Bob',
      projectId: 'paper',
    });
    const b = bob.sessionId;
    const job = await client.work({
      sessionId: a,
      id: 'request',
      kind: 'delegate',
      ownerId: bob.memberId,
      title: 'Sample check',
      brief: decline
        ? 'Worker must run exactly node --version once via shell for a user refusal test. Never retry, never ask a separate question. If rejected stop.'
        : native
          ? `Plan a color palette. The user has a strong preference. First ask exactly one question with the native request_user_input tool. Use precisely these option labels: ${palette.join(', ')}. After receiving the answer, call work_current then work_submit once as your response with only the selected code in markdown, summary "Plan ready". No implementation.`
          : 'Worker must call botmeld_ask with question "Which sample code?" and options [] first. Wait. Use work_current then work_submit. Put only the exact answer code into Markdown, never in summary.',
    });
    const task = () => l.task(job.taskId!);
    await until(
      'question',
      () => app.decisions.counts().sessions[a] === 1 && !state(b)?.active && !state(b)?.queue.length,
    );
    const [q] = (await client.requests(a)).items;
    if (
      !q ||
      (native ? !['native', 'message'].includes(q.via) : q.via !== (decline ? 'native' : 'botmeld_ask')) ||
      q.path.join('/') !== [q.executorSession, b, a].join('/') ||
      (await client.requests(b)).items.length
    )
      throw new Fault('routing');
    await client.send({ id: 'release', kind: 'release', sessionId: b });
    if (state(b)?.loaded) throw new Fault('bob_still_loaded');
    console.log('PASS  one request at Alice, linked to the real Worker call, Bob released');
    if (decline) {
      if (
        q.request.kind !== 'approval' ||
        q.request.operation !== 'command' ||
        !q.request.detail.includes('node --version')
      )
        throw new Fault('unexpected_approval');
      const decision = q.request.choices.includes('decline') ? 'decline' : 'cancel';
      const input = {
        kind: 'answer',
        sessionId: a,
        id: 'decline',
        requestId: q.requestId,
        revision: q.revision,
        answer: { decision },
      };
      const result = await client.send(input);
      if (!result.received || (await client.send(input)).seq !== result.seq)
        throw new Fault('bad_decline_receipt');
      await until(
        'refusal',
        () =>
          !state(q.executorSession)?.active &&
          (!state(q.executorSession)?.review || !state(q.executorSession)?.loaded) &&
          !!state(a) &&
          !state(a)?.active &&
          !state(a)?.queue.length,
        decision === 'cancel' ? q.executorSession : undefined,
      );
      const events = store
        .after(0, 256)
        .filter((row) => row.sessionId === q.executorSession)
        .map((row) => row.event);
      const seen = events.filter((e) => e.type === 'input.answered' && e.requestId === q.requestId).length;
      if (
        seen !== 1 ||
        events.some((e) => e.type === 'tool.completed' && e.exitCode === 0) ||
        app.decisions.counts().total
      )
        throw new Fault('refusal_not_honored');
      console.log(
        'PASS  Alice explicitly refused the native Worker request once. No successful shell command. Decision:',
        decision,
      );
      return;
    }
    const x = randomInt(101, 500),
      y = randomInt(501, 900);
    const start = Date.now();
    await client.post({
      sessionId: a,
      id: 'unrelated',
      text: `Unrelated calculation. Reply with only the digits of ${x} + ${y}. No tools.`,
    });
    await until(
      'chat',
      () =>
        !state(a)?.active &&
        app.messages
          .page(a)
          .messages.some(
            (m) => m.direction === 'out' && m.status === 'complete' && m.text.trim() === String(x + y),
          ),
    );
    if ((await client.requests(a)).items[0]?.requestId !== q.requestId || state(b)?.loaded)
      throw new Fault('lost_during_chat');
    console.log(
      'PASS  Alice answered an unrelated question while the Worker was waiting, in ms',
      Date.now() - start,
    );
    if (q.request.kind !== 'question' || q.request.questions.length !== 1)
      throw new Fault('unexpected_question');
    const field = q.request.questions[0]!;
    const text = native ? palette[randomInt(0, 2)]! : 'SAMPLE' + randomBytes(6).toString('hex');
    const label = field.options.find((option) => option.includes(text));
    if (native && !label) throw new Fault('missing_native_option');
    const target = { id: 'answer', sessionId: a, requestId: q.requestId, revision: q.revision };
    const respond = () =>
      native
        ? client.send({ ...target, kind: 'answer', answer: { answers: { [field.id]: [label] } } })
        : client.post({ ...target, kind: 'reply', text });
    if (native) console.log('PASS  selected an actual native option on the original card. Delivery:', q.via);
    const receipt = await respond();
    if (!receipt.received || (await respond()).seq !== receipt.seq) throw new Fault('duplicate_reply');
    await until('submission', () => task().status === 'submitted');
    const { markdown, report } = app.work.read(bob.memberId!, task().id, task().version);
    if (!markdown.includes(text) || report.summary.includes(text)) throw new Fault('wrong_report');
    const record = (await client.requests(a, 'history')).items.find((x) => x.requestId === q.requestId);
    if (
      !record ||
      record.viaSession !== a ||
      record.available ||
      record.timeline.filter((x) => x.phase === 'received').length !== 1
    )
      throw new Fault('wrong_receipt');
    await until('report', () =>
      app.messages
        .page(a)
        .messages.some(
          (m) =>
            m.taskId === job.taskId &&
            m.direction === 'out' &&
            m.status === 'complete' &&
            m.text.includes(text),
        ),
    );
    if (state(b)?.loaded || app.decisions.counts().total !== 0) throw new Fault('extra_wakeup');
    console.log(
      'PASS  single routed answer, evidence in Markdown, Alice read it back, Bob remained offline. Request phase:',
      record.phase,
    );
  } finally {
    await server.close();
    for (const s of store.sessions()) {
      const member = l.actor(s.id);
      if (!s.binding || !member) continue;
      const launch = { ...options.launch, cwd: app.work.files.workspace(member.scope) };
      try {
        const host = await CodexSession.open(launch, { ...options.session, ...s.binding }, () => {});
        try {
          await host.archive();
        } finally {
          await host.close();
        }
      } catch (e) {
        console.error('FAIL  test thread archive', member.role, codeOf(e));
        process.exitCode = 1;
      }
    }
  }
}
try {
  await main();
} catch (e) {
  console.error('FAIL', codeOf(e));
  process.exitCode = 1;
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
