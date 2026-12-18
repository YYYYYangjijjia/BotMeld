// Opt-in, isolated end-to-end smoke. Real inference, no existing BotMeld state.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { Fault, codeOf, delay } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';

async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const root = mkdtempSync(join(tmpdir(), 'bm-periodic-'));
  const provider = process.argv.includes('--claude')
    ? 'claude'
    : process.argv.includes('--antigravity')
      ? 'antigravity'
      : 'codex';
  const app = new Runtime(new Store(':memory:', 'isolated'), {
    launch:
      provider === 'codex' ? localCodex(root) : { bin: join(root, 'absent-codex'), cwd: root, args: [] },
    harness: { web: false, write: false, memory: false, apps: false, subagents: false, extensions: false },
    session: {
      ephemeral: true,
      instructions:
        'Isolated test. Use only BotMeld work tools, no files, web, or shell. Verify and accept correct reports.',
    },
    chatEngines: { root: join(root, 'engine') },
    autoRegister: true,
  });
  const sessionId = 'papers';
  let serial = 0;
  const base = () => ({ id: 'act' + ++serial, sessionId });
  const until = async (cond: () => boolean, reason: string) => {
    for (let i = 0; i < 900; i++) {
      if (cond()) return;
      await delay(100);
    }
    throw new Fault(reason);
  };
  try {
    if (provider !== 'codex') await app.inspect(provider);
    app.work.command({ ...base(), kind: 'bot', name: 'Probe', provider, model: null });
    const marker = randomBytes(5).toString('hex');
    const routine = (action: string, opt: Record<string, unknown>) =>
      app.work.board.command({ ...base(), kind: 'routine', action, ...opt }).routine!;
    const plan = routine('create', {
      mode: 'worker',
      timeZone: 'UTC',
      time: '12:00',
      weekdays: [1],
      title: 'Sample audit',
      text:
        'Return code ' +
        marker +
        ' as summary and markdown. Call work_current then work_submit. No other tools.',
    });
    routine('run', { routineId: plan.id, revision: plan.revision });
    const l = app.work.ledger;
    const id = app.work.desk(sessionId).routines[0]!.runs[0]!.taskId!;
    const task = () => l.task(id);
    await until(() => !!l.state(l.member(task().executorId!).sessionId)?.active, 'worker_start');
    if (
      l.state(sessionId)?.active ||
      l.member(task().executorId!).provider !== (provider === 'codex' ? undefined : provider)
    )
      throw new Fault('wrong_executor');
    await app.command({
      ...base(),
      kind: 'message',
      text: 'Reply exactly ORBIT while the scheduled task runs. Do not wait for the Worker.',
    });
    await until(
      () => app.messages.page(sessionId, 0, 100).messages.some((m) => m.text.trim() === 'ORBIT'),
      'missing_response',
    );
    console.log({ provider, chat: true, atReply: task().status });
    await until(() => !!task().reports.length, 'missing_report');
    if (!task().reports.at(-1)!.summary.includes(marker)) throw new Fault('wrong_report');
    await until(() => task().status === 'accepted', 'missing_acceptance');
    console.log({ provider, report: true, accepted: true });
  } finally {
    await app.shutdown();
    app.store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
