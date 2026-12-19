// Opt-in real engines, synthetic material only. No existing workspace or linked thread.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, Fault } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';

async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const root = mkdtempSync(join(tmpdir(), 'bm-reviews-'));
  const app = new Runtime(new Store(':memory:', 'isolated'), {
    launch: localCodex(root),
    harness: { web: false, write: false, memory: false, apps: false, subagents: false, extensions: false },
    chatEngines: { root: join(root, 'engine') },
    maxHosts: 4,
    autoRegister: true,
    session: {
      ephemeral: true,
      instructions:
        'Isolated synthetic review. Use BotMeld profile and work tools only, no files, web, shell or native subagents. When assigned as Worker, call work_current then work_submit. As owner, verify and accept each correct submission with work_control, then report to the user.',
    },
  });
  const sessionId = 'reviewer';
  const l = app.work.ledger;
  const tasks = () =>
    [...app.work.desk(sessionId).current, ...app.work.desk(sessionId).history].map((x) => l.task(x.taskId));
  const replies = () =>
    app.messages
      .page(sessionId, 0, 100)
      .messages.filter((m) => m.direction === 'out' && m.status === 'complete');
  const send = (id: string, text: string) =>
    app.store.fromDevice('server', () => app.command({ sessionId, id, kind: 'message', text }));
  const until = async (condition: () => boolean, reason: string) => {
    for (let i = 0; i < 900; i++) {
      if (condition()) return;
      if (app.snapshot().sessions.some((s) => s.review || s.recovery?.status === 'failed')) break;
      await delay(100);
    }
    throw new Fault(reason);
  };
  try {
    const verify = process.argv.includes('--profile');
    const provider = process.argv.includes('--claude')
      ? 'claude'
      : process.argv.includes('--antigravity')
        ? 'antigravity'
        : 'codex';
    if (provider !== 'codex') await app.inspect(provider);
    app.work.command({
      sessionId,
      kind: 'bot',
      id: 'setup',
      name: 'Verifier',
      provider,
      model: null,
      instructions: 'Test helper.',
    });
    if (verify) {
      await send(
        'preference',
        '以后正式审阅论文时，默认让 Codex、Claude Code 和 Antigravity 分别独立审阅，再综合三方意见。',
      );
      await until(() => !!replies().length && !l.state(sessionId)?.active, 'missing_response');
      if (provider === 'antigravity') {
        const [change] = app.work.preferences.page(sessionId, app.messages.page(sessionId, 0, 30).messages);
        if (change?.status !== 'pending' || l.bot(sessionId).delegation)
          throw new Fault('confirmation_missing');
        app.work.command({
          sessionId,
          id: 'confirm',
          kind: 'profileChange',
          action: 'apply',
          messageId: change.messageId,
          sourceVersion: change.sourceVersion,
          version: change.version,
        });
      }
      const m = l.bot(sessionId);
      if (
        m.profileVersion !== 2 ||
        !m.delegation?.includes('Antigravity') ||
        m.instructions !== 'Test helper.'
      )
        throw new Fault('profile_not_saved');
      console.log({ provider, profile: true, confirmation: provider === 'antigravity' });
      if (provider !== 'codex') {
        const challenge = randomBytes(6).toString('hex');
        const native = l.state(sessionId)!.chatBindings![provider]!.nativeId;
        app.work.command({
          sessionId,
          id: 'update',
          kind: 'profile',
          profileVersion: 2,
          instructions: 'Your synthetic test word is ' + challenge + '.',
        });
        const prior = replies().length;
        await send('recheck', 'Repeat your current synthetic test word only. Do not use tools.');
        await until(() => replies().length > prior && !l.state(sessionId)?.active, 'recheck_failed');
        if (
          !replies().at(-1)?.text.includes(challenge) ||
          l.state(sessionId)!.chatBindings![provider]!.nativeId !== native
        )
          throw new Fault('changed_profile_not_seen');
        console.log({ profileOnResume: true });
      }
      return;
    }
    const marker = randomBytes(5).toString('hex');
    await send(
      'reviews',
      'Please independently review this synthetic claim with three separate managed Workers, one each on codex, claude and antigravity. Check capabilities first and set each workerProvider explicitly. Give every Worker exactly this evidence: "Sample ' +
        marker +
        ' has 2 missing of 10 records. The claimed missing rate is 30%." Ask each to return the sample code and corrected percentage in both summary and markdown via work_submit. Immediately reply STARTED once dispatched. When all three reports arrive verify and accept them, then summarize the consensus, naming all three engines and the corrected percentage.',
    );
    await until(() => tasks().length === 3, 'dispatch_incomplete');
    const batch = tasks();
    if (
      new Set(batch.map((t) => t.engine?.provider)).size !== 3 ||
      new Set(batch.map((t) => t.executorId)).size !== 3 ||
      batch.some((t) => !t.executorId || !l.member(t.executorId).temporary || t.createdBy !== sessionId)
    )
      throw new Fault('wrong_assignment');
    await send('chat', 'Reply exactly ORBIT to this message without waiting for any review.');
    await until(() => replies().some((r) => r.text.includes('ORBIT')), 'missing_chat');
    console.log(
      'chat received',
      tasks().map((t) => t.status),
    );
    await until(
      () => tasks().length === 3 && tasks().every((t) => t.status === 'accepted'),
      'acceptance_incomplete',
    );
    if (
      tasks().some(
        (t) => !t.reports.at(-1)?.summary.includes(marker) || !t.reports.at(-1)?.summary.includes('20%'),
      )
    )
      throw new Fault('wrong_report');
    await until(
      () =>
        replies().some((r) =>
          ['codex', 'claude', 'antigravity', '20%'].every((a) => r.text.toLowerCase().includes(a)),
        ),
      'missing_consensus',
    );
    console.log({ accepted: 3, consensus: true });
  } finally {
    console.log(
      tasks().map((t) => ({
        provider: t.engine?.provider,
        model: t.engine?.observedModel,
        status: t.status,
        issue: t.dispatchIssue,
      })),
    );
    console.log(app.snapshot().sessions.map((s) => ({ review: !!s.review, reason: s.recovery?.reason })));
    await app.shutdown();
    app.store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
