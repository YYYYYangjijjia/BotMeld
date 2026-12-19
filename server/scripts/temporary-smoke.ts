// Opt-in, real managed execution. Only the temporary worker calls a real model.
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { localCodex } from '../src/codex/host.ts';
import { Fault, codeOf, delay } from '../src/common.ts';

async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const root = mkdtempSync(join(tmpdir(), 'bm-ephemeral-'));
  const provider = process.argv.includes('--claude') ? 'claude' : 'codex';
  let ownerQueued = () => false;
  const app = new Runtime(new Store(':memory:', 'isolated'), {
    launch: localCodex(root),
    harness: { web: false, write: false, memory: false, apps: false, subagents: false, extensions: false },
    session: { instructions: 'Use only BotMeld work tools. No files, web or shell.' },
    // Hold the return notification at the owner's queue so this test cannot
    // open a persistent Bot. No test override controls Worker persistence.
    pressure: () => ownerQueued(),
    chatEngines: { root: join(root, 'engine') },
    autoRegister: true,
  });
  try {
    const sessionId = 'lead';
    app.work.command({ kind: 'bot', id: 'setup', sessionId, name: 'Lead' });
    const marker = randomBytes(5).toString('hex');
    const id = app.work.command({
      kind: 'delegate',
      id: 'test',
      sessionId,
      title: 'Isolated audit',
      workerProvider: provider,
      brief:
        'Test only. Call work_current and work_submit with summary and markdown equal to ' +
        marker +
        ' exactly. No other tools.',
    }).taskId!;
    const l = app.work.ledger,
      task = () => l.task(id);
    const sid = l.member(task().executorId!).sessionId;
    ownerQueued = () => !!l.state(sessionId)?.queue.length;
    const view = () => app.snapshot().sessions.find((s) => s.id === sid);
    for (let i = 0; i < 900; i++) {
      const s = view();
      if (s?.review || s?.recovery?.status === 'failed')
        throw new Fault(s.review?.reason || s.recovery?.reason || 'failed');
      if (s && !s.active && task().reports.length) break;
      await delay(100);
    }
    if (!view()?.ephemeral || !task().reports.at(-1)?.summary.includes(marker))
      throw new Fault('wrong_report');
    if (task().status === 'submitted') {
      app.work.command({
        kind: 'control',
        id: 'ok',
        sessionId,
        taskId: id,
        action: 'accept',
        version: task().version,
        from: 'panel',
      });
    }
    for (let i = 0; i < 100 && !view()?.archived; i++) await delay(100);
    if (!view()?.archived || view()?.loaded) throw new Fault('worker_not_released');
    if (!ownerQueued() || l.state(sessionId)?.binding) throw new Fault('unexpected_owner_start');
    console.log({ provider, ephemeral: true, report: true, archived: true });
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
