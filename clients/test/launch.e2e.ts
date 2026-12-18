// Opt-in integration from the actual interactive entry point. The PTY, app
// profile, conversation, database and sample are disposable. Never print the
// terminal transcript or invitation, including on a failed assertion.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { desktop, pair } from './desktop.ts';
import { parseInvite } from '../src/platform.ts';
import { until } from '../../server/test/util.ts';
import { localCodex } from '../../server/src/codex/host.ts';
import { CodexSession } from '../../server/src/codex/session.ts';
import type { State } from '../../server/src/store.ts';
import { WorkFiles } from '../../server/src/work/files.ts';
import type { Member } from '../../server/src/work/model.ts';
import type { Page } from 'playwright';
import type { Issue } from '../src/api.ts';

async function terminal(dir: string, port = 0) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('BOTMELD_')) delete env[k];
  const proc = spawn('script', ['-qefc', 'npm run desktop', '/dev/null'], {
    cwd: resolve(import.meta.dirname, '../../server'),
    env: {
      ...env,
      BOTMELD_PORT: String(port),
      BOTMELD_WORKDIR: join(dir, 'work'),
      BOTMELD_STATE_DIR: join(dir, 'state'),
    },
  });
  let output = '';
  let error = false;
  proc.on('error', () => {
    error = true;
  });
  proc.stdout.on('data', (bytes: Buffer) => {
    output = (output + bytes.toString()).slice(-4096);
  });
  proc.stderr.resume();
  const invitation = async () => {
    const read = () => output.match(/BM1\.[\w-]{22}\.[\w-]{16}\.[\w-]{16}/)?.[0];
    await until(() => !!read() || error || proc.exitCode !== null, 12000);
    if (!read()) throw Error('terminal_pairing_unavailable');
    return parseInvite(read()!);
  };
  let ended = false;
  const stop = async () => {
    if (ended) return;
    ended = true;
    if (proc.exitCode === null && !error) proc.stdin.write('\x04');
    try {
      await until(() => error || proc.exitCode !== null, 14000);
    } catch (e) {
      proc.kill('SIGTERM');
      throw e;
    }
    if (!error) assert.equal(proc.exitCode, 0);
  };
  try {
    const first = await invitation();
    const actual = Number(output.match(/port (\d+)/)?.[1]);
    assert.ok(actual > 0);
    output = '';
    proc.stdin.write('\r');
    const invite = await invitation();
    assert.ok(first.inviteId !== invite.inviteId);
    return { port: actual, invite, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function archiveTestConversation(dir: string) {
  const path = join(dir, 'state', 'server.sqlite');
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const files = new WorkFiles(join(dir, 'work'));
    for (const row of db
      .prepare('SELECT s.state, m.data FROM sessions s JOIN members m ON s.id=m.session')
      .all()) {
      const s: State = JSON.parse(String(row.state));
      if (!s.binding) continue;
      const member: Member = JSON.parse(String(row.data));
      const launch = localCodex(files.workspace(member.scope));
      const host = await CodexSession.open(launch, { ...s.binding }, () => {});
      try {
        await host.archive();
      } finally {
        await host.close();
      }
    }
  } finally {
    db.close();
  }
}

// The ordinary packaged workflow, with no test tool or extra system prompt.
// The question itself is the gate. A chat message must never release it.
async function handoff(p: Page, shot: (name: string) => Promise<void>) {
  const input = p.locator('#message');
  const ask = async (text: string) => {
    await input.fill(text);
    await input.press('Enter');
  };
  await ask(
    '请立即把一项样本复核任务派给一名新的 BotMeld Worker。240 个合成样本有 30 个缺失。要求 Worker 先通过一张向人类提问的卡片单独向我索取本次核查编号，允许自由填写，收到后才提交带有完整编号和缺失百分比的 Markdown 报告。你不要替它问或猜编号，派工后先简单回复我，等交回报告后你再核对并向我汇报完整编号和百分比。所有人只用 BotMeld 的协作能力，不读其他文件，不用网络或命令。',
  );
  const reply = p.getByRole('button', { name: '在输入框回答', exact: true });
  await reply.waitFor({ timeout: 74000 });
  const pending = async () =>
    p.evaluate(async () => {
      const result = await window.botmeld!.call('requests', { scope: 'related' });
      if (!result.ok) throw Error(result.error);
      return (result.data as { items: Issue[] }).items
        .filter((i) => i.available)
        .map((i) => ({
          id: i.requestId,
          path: i.path,
          origin: i.sessionId,
          worker: i.executorSession,
        }));
    });
  const [issue] = await pending();
  assert.equal(issue.path.length, 2);
  assert.equal(issue.worker, issue.path[0]);
  assert.equal(issue.origin, issue.path[1]);
  assert.notEqual(issue.worker, issue.origin);
  await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
  const n = randomInt(120, 316);
  await ask(`与核查无关，${n} 加 431 是多少？只回复数字。`);
  await p
    .locator('main .theirs')
    .filter({ hasText: String(n + 431) })
    .last()
    .waitFor({ timeout: 35000 });
  assert.deepEqual(await pending(), [issue]);
  console.log(
    'PASS  a real Worker asked through Alice, ordinary chat answered without resolving the question',
  );
  await shot('live-question');
  await reply.click();
  const label = 'HZ-' + randomInt(10000, 100000);
  await input.fill(label);
  await p.getByRole('button', { name: '提交回答', exact: true }).click();
  await reply.waitFor({ state: 'hidden', timeout: 14000 });
  const report = p.locator('main .theirs').filter({ hasText: label }).filter({ hasText: '12.5' }).last();
  await report.waitFor({ timeout: 80000 });
  await p.locator('.tabs').getByRole('button', { name: '文件', exact: true }).click();
  await p.locator('.right .item:visible').filter({ hasText: 'v1' }).first().click();
  await p.locator('.right .report .rich').filter({ hasText: label }).filter({ hasText: '12.5' }).waitFor();
  assert.deepEqual(await pending(), []);
  await p.getByLabel('停止回复', { exact: true }).waitFor({ state: 'hidden', timeout: 12000 });
  await shot('live-report');
  console.log(
    'PASS  human answer reached the Worker, the report and the original chat agree on label and ratio',
  );
}

const exerciseHandoff = process.env.BM_SMOKE_HANDOFF === '1';
test(
  exerciseHandoff
    ? 'actual desktop CLI, live Worker question, human reply at Alice and a verified report'
    : 'actual desktop CLI, Codex file read, disconnect and restart with retained device and offline chat',
  { timeout: 250000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-tty-'));
    mkdirSync(join(dir, 'work'), { mode: 0o700 });
    const { page: p, close, shot } = await desktop();
    let host: Awaited<ReturnType<typeof terminal>> | undefined;
    try {
      host = await terminal(dir);
      await pair(p, host.port, host.invite);
      const button = (s: string) => p.getByRole('button', { name: s, exact: true });
      await button('新建全局助手').click();
      const pane = p.locator('dialog .sheet-body:not([hidden])');
      await pane.getByLabel('名字').fill('Alice');
      await button('创建助手').click();
      await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
      console.log('PASS  interactive server, new invitation, first paired desktop and real Bot creation');
      if (exerciseHandoff) {
        await handoff(p, shot);
        return;
      }
      const input = p.locator('#message');
      const send = async (text: string) => {
        await input.fill(text);
        await input.press('Enter');
      };
      const number = String(randomInt(100000, 1000000));
      const read = p.locator('main .theirs');
      await p.getByLabel('选择文件').setInputFiles({
        name: 'sample.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('item,code\nsample,' + number + '\n'),
      });
      await p.locator('.pick').waitFor();
      await send(
        '请只读取本条上传的测试 CSV 文件，用只读工具找出 sample 对应的 code。不要访问其他文件，不用派工。最终只回复六位数字。',
      );
      await read.filter({ hasText: number }).waitFor({ timeout: 70000 });
      await p.getByLabel('停止回复', { exact: true }).waitFor({ state: 'hidden', timeout: 12000 });
      console.log(
        'PASS  model extracted the random code from uploaded CSV using ordinary read-only configuration',
      );
      await host.stop();
      await p.locator('.network').waitFor({ timeout: 10000 });
      const n = randomInt(180, 350);
      const text = '只回复计算结果。' + n + ' + 627 等于几？';
      await send(text);
      await p.getByText('等待连接', { exact: true }).waitFor();
      const port = host.port;
      host = await terminal(dir, port);
      await read
        .filter({ hasText: String(n + 627) })
        .last()
        .waitFor({ timeout: 60000 });
      await p.getByLabel('停止回复', { exact: true }).waitFor({ state: 'hidden', timeout: 12000 });
      await p.reload();
      await read.filter({ hasText: number }).waitFor({ timeout: 14000 });
      await read
        .filter({ hasText: String(n + 627) })
        .last()
        .waitFor();
      assert.equal(await p.locator('main .mine').filter({ hasText: text }).count(), 1);
      console.log(
        'PASS  same identity, rebooted process, offline question accepted once and both replies present after reload',
      );
    } finally {
      try {
        await close();
      } finally {
        try {
          await host?.stop();
          await archiveTestConversation(dir);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  },
);
