// Opt-in. Uses the signed-in host Codex with synthetic data only. A gated
// test tool keeps the Worker busy until both separate UI answers have arrived.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime, workspaceKey } from '../../server/src/runtime.ts';
import { Store } from '../../server/src/store.ts';
import { listen } from '../../server/src/http.ts';
import { administrator } from '../../server/src/devices.ts';
import { codeOf } from '../../server/src/common.ts';
import { localCodex } from '../../server/src/codex/host.ts';
import { CodexSession } from '../../server/src/codex/session.ts';
import type { LocalTool } from '../../server/src/codex/requests.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';
import { Resvg } from '@resvg/resvg-js';

test(
  'live Codex: two answers during a Worker run and one report back to Alice',
  { timeout: 230000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-live-'));
    const root = join(dir, 'work');
    mkdirSync(root, { mode: 0o700 });
    const gate = Promise.withResolvers<void>();
    let waiting = false;
    const sample = 32 + randomInt(40);
    const stamp = randomBytes(4).toString('hex').toUpperCase();
    const options = {
      launch: localCodex(root),
      autoRegister: true,
      turn: { effort: 'low' },
      session: {
        instructions:
          'Isolated synthetic UI test. Only use work_* or sample_data. Never access files, shell, web or other services. Reply in Chinese. Alice: for the study use work_delegate exactly once, right away. Do not poll or wait. Answer arithmetic yourself immediately. On a Worker submission use work_read with reportVersion, and return the verification label from inside the Markdown report and the calculated missing percentage to the user. Do not use work_control. Worker: call sample_data first, wait for it. Then use work_current and work_submit with a short summary and a Markdown table containing the counts, percentage and verification label. Keep the label only in the Markdown, never in the summary. End immediately after submission.',
      },
      toolsFor: (id: string): LocalTool[] =>
        id === 'alice'
          ? []
          : [
              {
                name: 'sample_data',
                description: 'Obtain synthetic records. Always wait for this tool.',
                tracked: true,
                inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
                async run(_, signal) {
                  waiting = true;
                  await Promise.race([
                    gate.promise,
                    new Promise<void>((_, reject) =>
                      signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
                    ),
                  ]);
                  return (
                    'Synthetic records: total ' +
                    sample * 8 +
                    ', missing ' +
                    sample +
                    '. Verification label: ' +
                    stamp
                  );
                },
              },
            ],
    };
    const store = new Store(join(dir, 'state.sqlite'), workspaceKey(options));
    const app = new Runtime(store, options);
    const server = await listen(app, { token: randomBytes(32).toString('hex') });
    const ledger = app.work.ledger;
    const command = app.work.command.bind(app.work);
    app.work.command = (input, caller) => {
      try {
        return command(input, caller);
      } catch (error) {
        console.error('Work command rejected:', codeOf(error));
        throw error;
      }
    };
    const { page: p, close, shot, size } = await desktop();
    const replies = () =>
      app.messages.page('alice').messages.filter((m) => m.direction === 'out' && m.status === 'complete');
    const send = async (text: string) => {
      const input = p.locator('#message');
      await input.fill(text);
      await input.press('Enter');
    };
    let stage = 'pair';
    try {
      await size(1440, 900);
      app.work.command({
        kind: 'bot',
        id: 'new',
        sessionId: 'alice',
        name: 'Alice',
        title: '研究助手',
        pet: { kind: 'bunny', color: '#EB95AB' },
      });
      const invite = app.devices.command(administrator, { kind: 'invite', manage: true });
      if (!('code' in invite)) throw Error('invite_failed');
      await pair(p, server.port, invite);
      await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
      stage = 'delegate';
      await send(
        '请派一个新 Worker 做样本核查，让它调用 sample_data 拿合成数据，算出缺失比例并交一份小表格。收到后再把比例和报告里的校验标签告诉我。',
      );
      await until(
        () =>
          (waiting && !ledger.state('alice')?.active && replies().length > 0) ||
          (!!replies().length &&
            !ledger.state('alice')?.active &&
            !ledger.list(ledger.member('alice')).length),
        65000,
      );
      const tasks = ledger.list(ledger.member('alice'));
      assert.equal(tasks.length, 1);
      const id = tasks[0].id;
      console.log('PASS  Alice delegated a real Worker through the desktop composer');
      stage = 'two questions';
      for (const [n, op, y] of [
        [randomInt(30, 55), '×', 13],
        [randomInt(160, 310), '+', 37],
      ] as const) {
        const result = String(op === '×' ? n * y : n + y),
          before = replies().length;
        await send(`${n} ${op} ${y} 等于多少？只回复数字。`);
        await until(
          () =>
            replies()
              .slice(before)
              .some((m) => m.text.includes(result)),
          35000,
        );
        await p.locator('.message.theirs').filter({ hasText: result }).last().waitFor();
        assert.equal(ledger.task(id).status, 'running');
      }
      console.log('PASS  two distinct model answers appeared while the Worker was busy');
      stage = 'report';
      gate.resolve();
      const complete = () =>
        replies().some((m) => m.taskId === id && m.text.includes('12.5') && m.text.includes(stamp));
      await until(complete, 70000);
      await p.locator('.message.theirs').filter({ hasText: stamp }).last().waitFor();
      const report = ledger.task(id).reports.at(-1)!;
      assert.ok(report && !report.summary.includes(stamp));
      assert.ok(app.work.read('alice', id, report.version).markdown.includes(stamp));
      await until(() => !ledger.state('alice')?.active, 20000);
      await p.locator('main .thinking').waitFor({ state: 'hidden' });
      await p.locator('.toast').waitFor({ state: 'hidden' });
      await shot('live');
      await size(390, 844);
      await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
      await shot('live-mobile');
      await size(1440, 900);
      await p.reload();
      await p.locator('.message.theirs').filter({ hasText: stamp }).last().waitFor();
      assert.equal(replies().filter((m) => m.text.includes(stamp)).length, 1);
      console.log(
        'PASS  report-only verification label and percentage came back to Alice once, including after reload',
      );
      stage = 'native image input';
      const digits = String(randomInt(100000, 1000000));
      const png = new Resvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="680" height="210"><rect width="100%" height="100%" fill="white"/><text x="340" y="150" font-family="DejaVu Sans" text-anchor="middle" font-size="130">' +
          digits +
          '</text></svg>',
      )
        .render()
        .asPng();
      const before = replies().length;
      await p.getByLabel('选择文件').setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: png });
      await p.locator('.pick img').waitFor();
      await send(
        '这是一张已随本条直接发给你的合成图片。只用视觉读取，不使用任何工具。只回复图中的六位数字。',
      );
      await until(
        () =>
          replies()
            .slice(before)
            .some((m) => m.text.includes(digits)),
        40000,
      );
      await p.locator('.message.theirs').filter({ hasText: digits }).last().waitFor();
      await until(() => !ledger.state('alice')?.active, 15000);
      console.log(
        'PASS  actual localImage input, model extracted a random number supplied only in the pixels',
      );
    } catch (e) {
      await shot('live-failure');
      console.error(
        'Tool events:',
        store
          .after(0, 200)
          .filter((r) => r.event.type === 'tool.completed')
          .map(({ event }) => (event.type === 'tool.completed' ? [event.tool, event.status] : [])),
      );
      console.error(
        'Stage:',
        stage,
        'reply count:',
        replies().length,
        'tasks:',
        ledger.list(ledger.member('alice')).map((t) => t.status),
        'status:',
        app.snapshot().sessions.map((s) => s.review?.reason ?? s.active?.phase ?? 'idle'),
      );
      throw e;
    } finally {
      gate.resolve();
      try {
        await close();
      } finally {
        await server.close();
        try {
          for (const state of store.sessions()) {
            const member = ledger.actor(state.id);
            if (!member || !state.binding) continue;
            const launch = { ...options.launch, cwd: app.work.files.workspace(member.scope) };
            const host = await CodexSession.open(launch, { ...options.session, ...state.binding }, () => {});
            try {
              await host.archive();
            } finally {
              await host.close();
            }
          }
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  },
);
