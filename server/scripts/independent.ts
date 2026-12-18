// Optional live check. The model sees synthetic data only. No prompt, account,
// token, original response or native thread id is printed by this driver.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fault, delay, codeOf } from '../src/common.ts';
import { localCodex } from '../src/codex/host.ts';
import { CodexSession } from '../src/codex/session.ts';
import { listen } from '../src/http.ts';
import { Runtime, workspaceKey } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { Client } from './client.ts';

const root = mkdtempSync(join(tmpdir(), 'botmeld-independent-'));
const cwd = join(root, 'work');
mkdirSync(cwd, { mode: 0o700 });
const options = { launch: localCodex(cwd), turn: { effort: 'low' } };
const store = new Store(join(root, 'runtime.sqlite'), workspaceKey(options));
const app = new Runtime(store, options);
const token = randomBytes(32).toString('hex');
const server = await listen(app, { token });
const client = new Client(server.port, token);
const l = app.work.ledger;
const idle = async (sid: string) => {
  for (let i = 0; i < 900; i++) {
    const s = l.state(sid);
    if (s?.review) throw new Fault(s.review.reason);
    if (s && !s.queue.length && !s.active) return;
    await delay(100);
  }
  throw new Fault('timeout');
};
const send = async (id: string, sessionId: string, text: string) => {
  await client.post({ id, sessionId, text });
  await idle(sessionId);
};
try {
  await client.work({ kind: 'chat', id: 'new', sessionId: 'private', name: '睡眠分期' });
  await client.work({ kind: 'bot', id: 'papers', sessionId: 'alice', name: '论文助手' });
  await send(
    'seed',
    'private',
    '请给虚构的睡眠分期练习随机取一个八位数字的论文代号。不要使用工具，只回复这八位数字。',
  );
  // Only the exact answer contains the value. The question contains the topic.
  const marker = app.messages
    .page('private')
    .messages.findLast((m) => m.direction === 'out')
    ?.text.match(/\d{8}/)?.[0];
  if (!marker) throw new Fault('seed_unverified');
  const original = l.state('private')?.binding?.nativeId;
  await app.quick.command('server', {
    commandId: 'archive',
    kind: 'archive',
    targets: [{ sessionId: 'private', version: app.quick.info('private', 'server').quickVersion }],
  });
  await send('find', 'alice', '你看一下我之前在独立对话里讨论的睡眠分期问题，告诉我论文代号。');
  if (
    !app.independent.links().some((x) => x.valid && x.kind === 'lookup') ||
    !app.messages.page('alice').messages.some((m) => m.direction === 'out' && m.text.includes(marker)) ||
    !l.state('private')?.archived
  )
    throw new Fault('lookup_unverified');
  console.log('PASS  Codex retrieved the direct answer from an archived conversation without waking it');
  await send('transfer', 'private', '把我们刚才讨论的事情交给论文助手继续跟进，请在交接摘要中注明论文代号。');
  await idle('alice');
  const links = app.independent.links().filter((x) => x.valid && x.kind === 'handoff');
  const replies = app.messages.page('alice').messages;
  const entry = replies.find((m) => m.id === links[0]?.messageId);
  if (
    links.length !== 1 ||
    !entry?.text.includes(marker) ||
    !replies.some((m) => m.direction === 'out' && m.seq > entry.seq) ||
    !original ||
    original !== l.state('private')?.binding?.nativeId
  )
    throw new Fault('handoff_unverified');
  console.log('PASS  same native thread resumed, one handoff delivered and answered by its recipient');
} catch (error) {
  console.error('FAIL', codeOf(error));
  process.exitCode = 1;
} finally {
  await server.close();
  try {
    for (const state of store.sessions()) {
      const actor = l.actor(state.id);
      if (!state.binding || !actor) continue;
      const host = await CodexSession.open(
        { ...options.launch, cwd: app.work.files.workspace(actor.scope) },
        state.binding,
        () => {},
      );
      try {
        await host.archive();
      } finally {
        await host.close();
      }
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
