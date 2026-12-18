// Opt in to real engine calls. Isolated app DB, new identities, ephemeral Codex, no personal sessions.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, Fault } from '../src/common.ts';

async function probe() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const dir = mkdtempSync(join(tmpdir(), 'botmeld-switch-'));
  const open = () =>
    new Runtime(new Store(join(dir, 'test.db'), 'isolated'), {
      launch: localCodex(dir),
      chatEngines: { root: join(dir, 'engines') },
      harness: { write: false, web: false, memory: false, apps: false, extensions: false, subagents: false },
      session: {
        ephemeral: true,
        instructions: 'Isolated continuity test. Only answer the question. Do not use tools or write files.',
      },
      autoRegister: true,
    });
  let app = open(),
    seq = 0;
  const close = async () => {
    await app.shutdown();
    app.store.close();
  };
  const sessionId = 'probe';
  const header = () => ({ sessionId, id: 'cmd' + ++seq });
  const state = () => app.work.ledger.state(sessionId)!;
  const view = () => app.snapshot().sessions.find((v) => v.id === sessionId)!.threads!;
  const token = randomBytes(5).toString('hex');
  async function ask(text: string, stage: string) {
    const h = header();
    await app.command({ ...h, kind: 'message', text });
    for (let i = 0; i < 900; i++) {
      await delay(100);
      const s = state();
      if (s.review || s.recovery || s.active?.questions.length)
        throw new Fault(s.review?.reason ?? s.recovery?.reason ?? 'probe_blocked');
      if (s.active || s.queue.length) continue;
      const msg = app.messages.page(sessionId, 0, 100).messages;
      const ok = msg.at(-1)?.id !== h.id && msg.at(-1)?.text.trim().includes(token);
      console.log({ stage, match: !!ok });
      if (!ok) throw new Fault('marker_lost');
      return;
    }
    throw new Fault('probe_timeout');
  }
  try {
    await app.inspect('claude');
    app.work.command({ ...header(), kind: 'bot', name: 'Probe', provider: 'claude', model: null });
    await ask('请记住测试代号 ' + token + '，只回复这个代号。', 'claude');
    const original = view().revision;
    const question = '刚才的测试代号是什么？只回复代号。';
    for (const provider of ['codex', 'antigravity', 'claude'] as const) {
      if (provider === 'claude') {
        await close();
        app = open();
      }
      if (provider !== 'codex') await app.inspect(provider);
      app.work.command({ ...header(), kind: 'model', provider, model: null });
      await ask(question, provider);
    }
    if (view().revision !== original) throw new Fault('resume_changed');
    await app.command({ ...header(), kind: 'rotate', revision: original });
    await ask(question, 'fresh Claude');
    if (view().revision === original || !view().recent.some((r) => r.reason === 'manual' && r.archived))
      throw new Fault('rotation_failed');
    console.log({ resumed: true, rotated: true });
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
}
probe().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
