import { ChatSession } from '../src/chat-engines.ts';
import type { EngineEvent } from '../src/codex/events.ts';
import type { Dict } from '../src/common.ts';
// Opt-in, ephemeral threads and synthetic exchanges. No user history access.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CodexSession } from '../src/codex/session.ts';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, Fault } from '../src/common.ts';
import { historyRule } from '../src/history.ts';
import { dialog } from '../test/dialog.ts';

async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const root = mkdtempSync(join(tmpdir(), 'bm-history-'));
  const policy = { write: false, web: false, apps: false, subagents: false, memory: false, extensions: [] };
  const agy = process.argv.includes('--antigravity');
  const claude = process.argv.includes('--claude') || agy;
  const switching = process.argv.includes('--switch');
  if (switching && claude) throw new Fault('invalid_arguments');
  const launch = claude
    ? { bin: 'unused', args: [] as string[], cwd: root }
    : localCodex(root, false, policy);
  launch.args.push(
    '-c',
    'features.shell_tool=false',
    '-c',
    'features.hooks=false',
    '-c',
    'project_doc_max_bytes=0',
  );
  const app = new Runtime(new Store(':memory:', 'isolated'), { launch });
  let session: CodexSession | ChatSession | undefined;
  try {
    const { state, exchange } = dialog(app, 'alice');
    const marker = 'M' + randomBytes(6).toString('hex');
    exchange(
      'choices',
      '移动端首页有哪些备选方案？',
      'A. 首页消息。B. 独立会话单列，实验代号 ' + marker + '。C. 项目列表。',
    );
    exchange('confirm', '就采用 B。', '好的，选 B。');
    for (let i = 0; i < 14; i++) exchange('other' + i, '另一件事 ' + i, '收到。');
    state.active = { turnId: 'now', phase: 'running', questions: [] };
    const tool = app.continuity.history.tool(state);
    let calls = 0,
      finished = false,
      result = '',
      failed = false;
    const options = {
      instructions:
        historyRule + ' Isolated test. Only history_read is permitted. No other tools, files, web or shell.',
      tools: [
        {
          ...tool,
          run(a: Dict, s: AbortSignal) {
            calls++;
            return tool.run(a, s);
          },
        },
      ],
    };
    const onEvent = (e: EngineEvent) => {
      if (e.type === 'message.completed') result = e.text.trim();
      if (e.type === 'turn.completed') finished = true;
      if (e.type === 'engine.failed' || e.type === 'request.opened') failed = true;
    };
    const waitForAnswer = async () => {
      const end = Date.now() + 60000;
      while (!finished && !failed && Date.now() < end) await delay(50);
      if (!finished || failed) throw new Fault('history_probe_failed');
    };
    const openChat = () =>
      ChatSession.open(
        { root: join(root, 'engines') },
        agy ? 'antigravity' : 'claude',
        { managed: { ...options, policy, cwd: root, approvals: false } },
        onEvent,
        true,
      );
    let expected = marker;
    if (switching) {
      // A real new answer, unknown to the next engine. Close the source
      // completely before preparing the target's input.
      state.active.turnId = 'recent';
      session = await openChat();
      if (!session.info.signedIn) throw new Fault('login_required');
      const recent = '请独立想一个新的八位大写英文字母组成的交接代号，只回复这八个字母。';
      await session.send(() => ({ text: recent, clientUserMessageId: 'recent' }));
      await waitForAnswer();
      if (!/^[A-Z]{8}$/.test(result)) throw new Fault('unexpected_marker');
      state.chatBindings = {
        claude: { nativeId: session.threadId, accountKey: session.accountKey, model: session.model },
      };
      state.flight = { turnId: 'recent', provider: 'claude', bindingKey: 'test' };
      exchange('recent', recent, result);
      app.continuity.received(state);
      await session.close();
      expected = marker + '-' + result;
      result = '';
      finished = false;
      calls = 0;
      state.active.turnId = 'now';
    }
    session = claude
      ? await openChat()
      : await CodexSession.open(launch, { ...options, ephemeral: true }, onEvent);
    let text = '我们之前讨论的移动端首页，最终选择的方案的实验代号是什么？只回复代号。';
    if (switching) {
      state.binding = { nativeId: session.threadId, accountKey: session.accountKey, model: session.model };
      state.flight = { turnId: 'now', bindingKey: 'test' };
      const handoff = app.continuity.prepare(app.work.ledger.bot('alice'), state, root);
      if (!handoff.includes(expected.split('-')[1]!) || handoff.includes(marker))
        throw new Fault('unexpected_context');
      text =
        handoff +
        '我们之前讨论的移动端首页最终选择的方案的实验代号是什么？刚才你想的八位交接代号又是什么？只回复实验代号和交接代号，中间用一个短横线连接。';
    }
    if (session instanceof ChatSession) {
      if (!session.info.signedIn) throw new Fault('login_required');
      await session.send(() => ({ text, clientUserMessageId: 'now' }));
    } else await session.send(text, { effort: 'low' });
    await waitForAnswer();
    console.log({ finished, calls, match: result === expected });
    if (!calls || result !== expected) throw new Fault('history_probe_failed');
  } finally {
    await session?.close();
    await app.shutdown();
    app.store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
