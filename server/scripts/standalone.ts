// Opt-in acceptance test for a Claude-only host. Isolated data, no shell, no user threads.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { codeOf, delay, Fault } from '../src/common.ts';
import { Client } from './client.ts';

async function run() {
  if (!process.argv.includes('--live')) throw new Fault('live_opt_in_required');
  const executable = spawnSync('which', ['claude'], { encoding: 'utf8' }).stdout.trim();
  if (!executable.startsWith('/')) throw new Fault('claude_required');
  const root = mkdtempSync(join(tmpdir(), 'bm-standalone-'));
  const token = randomBytes(32).toString('hex');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BOTMELD_'))),
    PATH: root + ':/usr/bin:/bin',
    CODEX_HOME: join(root, 'unusable'),
    BOTMELD_WORKDIR: join(root, 'work'),
    BOTMELD_STATE_DIR: join(root, 'private'),
    BOTMELD_PORT: '0',
    BOTMELD_TOKEN: token,
  };
  const start = async () => {
    const child = spawn(process.execPath, ['src/main.ts'], {
      cwd: dirname(import.meta.dirname),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exit = once(child, 'exit');
    const port = await Promise.race([
      once(child.stdout, 'data').then(([data]) => Number(/port (\d+)/.exec(String(data))?.[1])),
      exit.then(() => 0),
    ]);
    if (!port) {
      child.kill('SIGTERM');
      throw new Fault('startup_failed');
    }
    return {
      client: new Client(port, token),
      stop: async () => {
        child.kill('SIGTERM');
        if ((await exit)[0] !== 0) throw new Fault('shutdown_failed');
      },
    };
  };
  let service: Awaited<ReturnType<typeof start>> | undefined;
  try {
    symlinkSync(executable, join(root, 'claude'));
    mkdirSync(env.CODEX_HOME);
    mkdirSync(env.BOTMELD_WORKDIR);
    writeFileSync(join(env.CODEX_HOME, 'config.toml'), '[unreadable');
    if (spawnSync('which', ['codex'], { env }).status !== 1) throw new Fault('unexpected_codex');
    service = await start();
    const c = service.client;
    const inspection = await fetch(c.root + '/engine?provider=claude', { headers: c.headers });
    if (!inspection.ok) throw new Fault('claude_unavailable');
    const { sessionId, memberId } = await c.work({
      id: 'team',
      sessionId: 'admin',
      kind: 'project',
      projectId: 'review',
      name: 'Synthetic',
      coordinator: {
        provider: 'claude',
        model: null,
        instructions: 'Synthetic test. No file operations or shell commands. Accept reports when correct.',
      },
    });
    const marker = randomBytes(6).toString('hex');
    async function waitFor(check: () => Promise<boolean>, reason: string) {
      for (let n = 0; n < 300; n++) {
        if (await check()) return;
        await delay(250);
      }
      throw new Fault(reason);
    }
    const answer = async (client: Client, id: string, text: string) => {
      const count = (await client.messages(sessionId)).messages.length;
      await client.post({ sessionId, id, text });
      await waitFor(
        async () =>
          (await client.messages(sessionId)).messages
            .slice(count)
            .some((r) => r.direction === 'out' && r.status === 'complete' && r.text.includes(marker)),
        id + '_failed',
      );
    };
    await answer(c, 'first', 'Remember the test code ' + marker + ' and echo only the code.');
    const post = await fetch(c.root + '/board', {
      headers: { ...c.headers, 'Content-Type': 'application/json' },
      method: 'POST',
      body: JSON.stringify({ sessionId, id: 'brief', kind: 'post', text: 'Synthetic team brief' }),
    });
    if (!post.ok) throw new Fault('post_failed');
    const { taskId } = await c.work({
      id: 'delegate',
      kind: 'delegate',
      sessionId,
      title: 'Test',
      brief:
        'Call work_current then work_submit with the word BREEZE in both summary and markdown. No other tools.',
    });
    await waitFor(async () => {
      const desk = await c.desk(memberId ?? sessionId);
      const t = [...desk.current, ...desk.history].find((t) => t.taskId === taskId);
      if (t?.status === 'submitted')
        await c.work({
          sessionId,
          kind: 'control',
          id: 'verify',
          from: 'panel',
          action: 'accept',
          taskId,
          version: t.version,
        });
      return t?.status === 'accepted';
    }, 'no_submission');
    const drained = async (client: Client) =>
      waitFor(
        async () =>
          (await client.snapshot()).sessions.every(
            (s) => !s.active && !s.queue.length && !s.review && !s.background,
          ),
        'not_idle',
      );
    await drained(c);
    await service.stop();
    service = undefined;
    service = await start();
    await answer(service.client, 'resume', 'What test code did you remember? Echo only that code.');
    await drained(service.client);
    const desk = await service.client.desk(memberId ?? sessionId);
    if (
      !desk.history.some(
        (t) => t.taskId === taskId && t.status === 'accepted' && t.engine?.provider === 'claude',
      )
    )
      throw new Fault('missing_history');
    console.log({ codexAvailable: false, claude: true, board: true, accepted: true, resumed: true });
  } finally {
    if (service) await service.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(codeOf(e));
  process.exitCode = 1;
});
