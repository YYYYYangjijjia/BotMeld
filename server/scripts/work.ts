// Live vertical slice. Only synthetic sample data crosses the model boundary.
// Assignment, dispatch, intervention, evidence and wakeups use production paths.
import { randomBytes, randomInt } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { codeOf, delay, Fault } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';
import { CodexSession } from '../src/codex/session.ts';
import type { LocalTool } from '../src/codex/requests.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { listen } from '../src/http.ts';
import { Client } from './client.ts';

const dir = mkdtempSync(join(tmpdir(), 'botmeld-work-'));
const cwd = join(dir, 'work');
mkdirSync(cwd, { mode: 0o700 });
const gate = Promise.withResolvers<void>();
const waiting = new Set<string>();
const code = () => randomBytes(5).toString('hex');
const sample = new Map<string, string>();
const note = new Map<string, string>();
const sessionId = 'alice';
const options = {
  launch: localCodex(cwd),
  autoRegister: true,
  turn: { effort: 'low' },
  session: {
    instructions:
      'Isolated synthetic test. Do not use shell, web, external services, files or other tools. Only work_* and sample_data are allowed. ' +
      'Alice: assign exactly two private jobs via work_delegate when asked, then respond immediately. Do not wait or poll. Answer all math questions promptly. ' +
      'When given a submission use work_read with reportVersion to verify, then return the exact DATA code found ONLY inside the Markdown and the missing percentage to the user in this thread. Do not call work_control. A separate human will accept. ' +
      'Worker: for each assignment (including after interruption), FIRST call sample_data and wait for it. Then call work_current to check the latest version and changes, then work_submit once. ' +
      'The Markdown must contain the DATA code from sample_data verbatim, the exact additional NOTE code from the human, and the missing percentage with two decimal places. ' +
      'The short summary must NOT contain either code. Then end immediately.',
  },
  toolsFor: (sid: string): LocalTool[] =>
    sid === sessionId
      ? []
      : [
          {
            name: 'sample_data',
            tracked: true,
            description:
              'Fetch the current synthetic sample once per execution. Always wait for this tool to return.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false, required: [] },
            async run(_, signal) {
              const m = app.work.ledger.actor(sid)!;
              const job = app.work.ledger.current(m.id);
              if (!job) throw new Fault('missing_task');
              if (!sample.has(job.id)) sample.set(job.id, 'DATA' + code());
              waiting.add(job.id);
              await Promise.race([
                gate.promise,
                new Promise<void>((_, reject) =>
                  signal.addEventListener('abort', () => reject(new Fault('cancelled')), { once: true }),
                ),
              ]);
              return 'Synthetic study with 3 missing out of 48. Data code ' + sample.get(job.id) + '.';
            },
          },
        ],
};
const store = new Store(join(dir, 'runtime.sqlite'), workspaceKey(options));
const app = new Runtime(store, options);
const l = app.work.ledger;
const state = (id: string) => app.snapshot().sessions.find((s) => s.id === id);
const replies = () =>
  app.messages.page(sessionId).messages.filter((m) => m.direction === 'out' && m.status === 'complete');
const jobs = () => l.list(l.bot(sessionId));
async function until(label: string, check: () => unknown) {
  const end = Date.now() + 110000;
  do {
    for (const s of app.snapshot().sessions) {
      if (s.review) throw new Fault(s.review.reason);
      if (s.active?.questions.length) throw new Fault('unexpected_question');
    }
    if (check()) return;
    await delay(60);
  } while (Date.now() < end);
  throw new Fault(label + '_timeout');
}
async function main() {
  const token = randomBytes(32).toString('hex');
  const server = await listen(app, { token });
  try {
    const c = new Client(server.port, token);
    const feed = await c.stream(0, sessionId);
    const start = Date.now();
    const request = {
      id: 'assign',
      sessionId,
      text: 'Please use work_delegate twice now. Assign a literature audit called LITERATURE and a separate sample review called REVIEW. Both Workers must call sample_data for their synthetic sample then work_current and work_submit with the codes and missing percentage. Reply right away after assigning. Do not wait for either.',
    };
    await c.post(request);
    await c.post(request);
    await until('two_jobs', () => waiting.size === 2 && replies().length > 0 && !state(sessionId)?.active);
    const desk = await c.desk(sessionId);
    if (desk.current.length !== 2) throw new Fault('assignment_count');
    const x = jobs().find((j) => j.title.includes('REVIEW'))!;
    const y = jobs().find((j) => j.id !== x?.id)!;
    if (!x || !y || !x.executorId || !y.executorId || x.executorId === y.executorId)
      throw new Fault('wrong_workers');
    console.log('PASS  two real delegates and free conversation after ms', Date.now() - start);
    const xs = l.member(x.executorId).sessionId,
      ys = l.member(y.executorId).sessionId;
    const original = state(ys)?.active?.turnId;
    const change = (sid: string, taskId: string, action: string, id: string, text?: string) =>
      c.work({
        kind: 'control',
        id,
        sessionId: sid,
        taskId,
        action,
        text,
        version: l.task(taskId).version,
        from: sid === sessionId ? 'panel' : 'worker',
      });
    await change(sessionId, x.id, 'pause', 'pause');
    await until('pause', () => l.task(x.id).status === 'paused');
    waiting.delete(x.id);
    for (const job of [y, x]) {
      note.set(job.id, 'NOTE' + code());
      await change(
        job === x ? xs : sessionId,
        job.id,
        'add',
        'add' + job.number,
        'Also include this exact human note code in your Markdown only: ' + note.get(job.id),
      );
    }
    await until('steer', () => l.task(y.id).interventions[0]?.outcome === 'delivered');
    if (state(ys)?.active?.turnId !== original || state(xs)?.active) throw new Fault('targeting');
    const before = store.latest(),
      sent = Date.now();
    const sums: number[] = [];
    for (let i = 0; i < 3; i++) {
      const a = randomInt(15, 70) + i * 100,
        b = randomInt(30, 85);
      sums.push(a + b);
      await c.post({
        sessionId,
        id: 'q' + i,
        text: `另一件事，${a} + ${b} 等于多少？若连续收到多道题，请把还没回答的都答了。数字即可。`,
      });
    }
    await until(
      'answers',
      () =>
        !state(sessionId)?.active &&
        !state(sessionId)?.queue.length &&
        sums.every((n) =>
          replies().some((m) => m.seq > before && new RegExp('\\b' + n + '\\b').test(m.text)),
        ),
    );
    if (l.task(x.id).status !== 'paused' || state(ys)?.active?.turnId !== original)
      throw new Fault('unexpected_change');
    console.log(
      'PASS  isolated pause, change delivered to the other Worker and three live answers within ms',
      Date.now() - sent,
    );
    await change(sessionId, x.id, 'resume', 'resume');
    await until('worker_resume', () => waiting.size === 2);
    await c.send({ sessionId, id: 'release', kind: 'release' });
    await feed.close();
    const cursor = feed.rows.at(-1)?.seq ?? 0;
    gate.resolve();
    await until('submitted', () => jobs().every((j) => j.status === 'submitted'));
    for (const job of jobs()) {
      const report = app.work.read(sessionId, job.id, job.version);
      if (
        !report.markdown.includes(sample.get(job.id)!) ||
        !report.markdown.includes(note.get(job.id)!) ||
        !report.markdown.includes('6.25%') ||
        report.report.summary.includes(sample.get(job.id)!)
      )
        throw new Fault('evidence');
      if (!job.interventions.every((i) => i.outcome === 'applied')) throw new Fault('change_unverified');
    }
    await until(
      'reported',
      () =>
        jobs().every((j) =>
          replies().some(
            (m) => m.taskId === j.id && m.text.includes(sample.get(j.id)!) && m.text.includes('6.25%'),
          ),
        ) && !state(sessionId)?.active,
    );
    const replay = await c.stream(cursor, sessionId);
    const latest = store.latest();
    await until('replay', () => (replay.rows.at(-1)?.seq ?? 0) >= latest);
    if (replay.rows.some((r, i) => r.seq !== cursor + i + 1)) throw new Fault('replay_gap');
    for (const job of jobs()) {
      const reports = replay.rows.filter(
        ({ event: e }) => e.type === 'input.accepted' && e.mode === 'result' && e.taskId === job.id,
      );
      if (reports.length !== 1) throw new Fault('duplicate_report');
      await change(sessionId, job.id, 'accept', 'accept' + job.number);
    }
    await until('archive', () => state(xs)?.archived && state(ys)?.archived);
    await replay.close();
    console.log(
      'PASS  resumed Worker, two verified Markdown reports, two unique offline wakeups, acceptance and archive',
    );
  } finally {
    await server.close();
    for (const s of store.sessions()) {
      const member = l.actor(s.id);
      if (!s.binding || !member) continue;
      const launch = { ...options.launch, cwd: app.work.files.workspace(member.scope) };
      const host = await CodexSession.open(launch, { ...options.session, ...s.binding }, () => {});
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
  const tasks = l.actor(sessionId)
    ? jobs().map((j) => [j.status, j.version, j.run, j.interventions.map((i) => i.outcome)])
    : [];
  console.error('FAIL', codeOf(e), tasks, 'replies', replies().length);
  process.exitCode = 1;
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
