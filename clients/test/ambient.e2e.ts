import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { connected } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';

async function study(t: TestContext) {
  const s = await connected(t);
  t.after(() => s.server.close());
  const sid = s.cmd('home', 'project', {
    projectId: 'study',
    name: '睡眠与记忆',
    coordinatorName: 'Alice',
    coordinator: { title: '项目协调', pet: { kind: 'bunny', color: '#EE89AB', item: 'bloom' } },
    team: [
      { name: 'Bob', title: '数据分析', pet: { kind: 'bear', color: '#54AD92', item: 'specs' } },
      { name: 'Clara', title: '文献综述', pet: { kind: 'cat', color: '#EF915E', item: 'leaf' } },
    ],
  }).sessionId!;
  s.cmd('papers', 'bot', { name: '论文助手', pet: { kind: 'fox', color: '#DE7751' } });
  s.cmd('finance', 'bot', { name: '财经助手', pet: { kind: 'pup', color: '#718DCF' } });
  return { ...s, sid };
}

test(
  'companion light, floating header and scroll anchors survive background, history and streaming',
  { timeout: 55000 },
  async (t) => {
    const s = await study(t);
    const { sid, app } = s;
    // Use the loopback engine fixture with short, realistic Markdown replies.
    const exchanges = [
      ['今天先核对哪些数据？', '先核对睡眠时长和次日回忆得分，再检查缺失记录。'],
      [
        '昨晚的数据跑完了吗？先告诉我异常样本对结论的影响。',
        '初步分析完成了。**45 份完整记录**里，睡眠时长和次日回忆得分呈弱正相关。\n\n另外 3 份缺少睡眠时长，我会单独核对原始记录。',
      ],
      [
        '这三份记录怎么处理比较好？',
        '建议先保留原始数据，把主分析和复核分开。\n\n| 样本 | 数量 | 处理方式 |\n| --- | ---: | --- |\n| 记录完整 | 45 | 纳入主分析 |\n| 时长缺失 | 3 | 核对设备日志 |\n\n如果能找回时间戳，就补做一次敏感性分析，比较两次结果。',
      ],
      ['好，报告里也写清楚缺失原因。', '好的。我会在结果表旁注明样本数量和排除原因，方便复查。'],
    ];
    const output = app.messages.output.bind(app.messages);
    let reply = '';
    app.messages.output = (state, turn, e) =>
      output(state, turn, e.type === 'message.completed' ? { ...e, text: reply } : e);
    for (const [question, answer] of exchanges) {
      reply = answer;
      await s.chat(sid, question);
      await until(
        () => !s.state(sid)?.active && app.messages.page(sid, 0, 1, true).messages.at(-1)?.text === answer,
      );
      if (question === exchanges[0][0]) {
        for (let i = 1; i <= 65; ++i) {
          const turnId = 'history' + i;
          output(s.l.state(sid)!, turnId, {
            type: 'message.completed',
            turnId,
            itemId: 'answer',
            text: '核对记录 ' + i + '。',
          });
        }
      }
    }

    const d = await desktop();
    t.after(d.close);
    const { page: p, instance } = d;
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await d.size(1440, 900);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const log = p.locator('.bubbles');
    const top = () => log.evaluate((el) => el.scrollTop);
    const header = p.locator('.pet-head .who');
    const choose = async (mode: string) => {
      await button('聊天背景').click();
      await p.locator('#ambient-options [data-mode=' + mode + ']').click();
      await p.locator('.workspace[data-ambient=' + mode + ']').waitFor();
      await p.mouse.move(5, 5);
    };
    const light = () =>
      p.locator('main .chat').evaluate((el) => {
        const style = getComputedStyle(el, '::before');
        return {
          name: style.animationName,
          state: style.animationPlayState,
          opacity: +style.opacity,
          tint: style.getPropertyValue('--companion-tint'),
          transform: style.transform,
        };
      });
    await p.getByText('好的。我会在结果表旁', { exact: false }).last().waitFor();
    await p.locator('.workspace[data-ambient=still]').waitFor();
    await p.waitForFunction(() => document.querySelector('.bubbles')!.scrollTop > 0);
    const who = await header.boundingBox();
    const avatar = await header.locator('.avatar').boundingBox();
    assert.equal(avatar?.width, 50);
    assert.ok(
      Math.abs(
        avatar!.x +
          25 -
          (await p.locator('main').evaluate((el) => el.getBoundingClientRect().x + el.clientWidth / 2)),
      ) < 2,
    );
    const mask = await log.evaluate((el) => getComputedStyle(el).maskImage);
    assert.match(mask, /radial-gradient/);
    assert.match(mask, /18px/);
    await p.waitForTimeout(500);
    const still = await light();
    assert.equal(still.name, 'none');
    assert.ok(still.opacity > 0);
    await d.shot('still');
    await choose('plain');
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.chat')!, '::before').opacity === '0',
    );
    await d.shot('plain');
    // Playwright emulates persistent focus. Let the real BrowserWindow blur for this test.
    const devtools = await p.context().newCDPSession(p);
    await devtools.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await devtools.send('Performance.enable');
    const sample = async (mode: 'plain' | 'motion' | 'hidden') => {
      const read = async () =>
        Object.fromEntries(
          (await devtools.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
        );
      const start = await read();
      // Install the probe before hiding. A hidden renderer may suspend both
      // requestAnimationFrame and Playwright's normal locator polling.
      const frames = await p.evaluateHandle((hidden) => {
        const workspace = document.querySelector('.workspace')!;
        const sample = { count: 0, id: 0, paused: [] as string[] };
        const observer = new MutationObserver(() => {
          if (!workspace.hasAttribute('data-paused')) return;
          sample.paused = document
            .querySelector('main .chat')!
            .getAnimations({ subtree: true })
            .filter((a) => a instanceof CSSAnimation && a.animationName === 'ambient-drift')
            .map((a) => a.playState);
        });
        if (hidden) observer.observe(workspace, { attributes: true, attributeFilter: ['data-paused'] });
        const tick = () => {
          if (!hidden || document.hidden || !document.hasFocus()) sample.count++;
          sample.id = requestAnimationFrame(tick);
        };
        sample.id = requestAnimationFrame(tick);
        return { sample, observer };
      }, mode === 'hidden');
      if (mode === 'hidden')
        await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      await delay(1000);
      if (mode === 'hidden')
        await instance.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          win.show();
          win.focus();
        });
      const end = await read();
      const { callbacks, paused } = await frames.evaluate(({ sample: { id, count, paused }, observer }) => {
        observer.disconnect();
        cancelAnimationFrame(id);
        return { callbacks: count, paused };
      });
      await frames.dispose();
      if (mode === 'hidden') assert.deepEqual(paused, ['paused', 'paused']);
      t.diagnostic(
        mode +
          ' ' +
          JSON.stringify({
            callbacks,
            layouts: end.LayoutCount - start.LayoutCount,
            taskMs: Math.round(1000 * (end.TaskDuration - start.TaskDuration)),
          }),
      );
    };
    await sample('plain');
    await choose('motion');
    await p.waitForTimeout(550);
    const first = await light();
    assert.equal(first.name, 'ambient-drift');
    assert.equal(first.state, 'running');
    if (process.env.BM_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.BM_SCREENSHOTS, 'motion.png') });
    await sample('motion');
    assert.notEqual((await light()).transform, first.transform);
    await button('展开右栏').click();
    await button('还原右栏').waitFor();
    assert.equal((await light()).state, 'paused');
    await button('还原右栏').click();
    await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
    await sample('hidden');
    await p.waitForFunction(() => !document.querySelector('.workspace')!.hasAttribute('data-paused'));
    assert.equal((await light()).state, 'running');
    await devtools.detach();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await light()).name, 'none');
    await p.emulateMedia({ reducedMotion: 'no-preference' });

    const input = p.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('下一轮再验证一下');
    await p
      .getByLabel('选择文件')
      .setInputFiles({ name: '附录.md', mimeType: 'text/markdown', buffer: Buffer.from('sample') });
    const remove = button('移除 附录.md');
    await remove.waitFor();
    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - 234;
    });
    await button('回到最新消息').waitFor();
    const read = await top();
    await choose('plain');
    await choose('still');
    assert.equal(await top(), read);
    assert.equal(await input.inputValue(), '下一轮再验证一下');
    await remove.click();
    await input.fill('');
    await p.waitForTimeout(550);
    assert.deepEqual(await header.boundingBox(), who);
    await log.evaluate((el) => {
      el.scrollTop += 29;
    });
    await d.shot('history');
    await button('切换明暗').click();
    await p.waitForTimeout(450);
    await d.shot('dark');
    await button('聊天背景').click();
    await d.shot('options');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#ambient-options').isVisible(), false);
    await button('切换明暗').click();
    await log.evaluate((el) => {
      el.scrollTop = 0;
    });
    await button('查看更早的消息').click();
    await p.getByText(exchanges[0][0], { exact: true }).first().waitFor({ state: 'attached' });
    await p.waitForFunction(() => document.querySelector('.bubbles')!.scrollTop > 0);
    const reading = await top();
    const stream = (text: string) =>
      output(s.l.state(sid)!, 'live', { type: 'message.delta', turnId: 'live', itemId: 'partial', text });
    stream('实时分析');
    await p.locator('main .theirs').filter({ hasText: '实时分析' }).last().waitFor();
    assert.equal(await top(), reading);
    await button('回到最新消息').click();
    const atEnd = () =>
      p.waitForFunction(() => {
        const el = document.querySelector('.bubbles')!;
        return el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
      });
    await atEnd();
    stream('\n\n' + '新增一行结果。\n\n'.repeat(25) + '追加完成');
    await p.locator('main .theirs').filter({ hasText: '追加完成' }).last().waitFor();
    await atEnd();
    await p.locator('nav .identity').filter({ hasText: 'Bob' }).first().click();
    await header.filter({ hasText: 'Bob' }).waitFor();
    await p.waitForTimeout(550);
    assert.notEqual((await light()).tint, still.tint);
    await button('关闭右栏').click();
    await button('切换导航').click();
    await p.locator('.pet-head .open-nav').waitFor();
    await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
    await d.shot('bob');
    await button('切换导航').click();
    await button('切换工作栏').click();
    await button('关闭右栏').waitFor();
    await d.size(390, 760);
    // The native window can resize before React commits the phone layout.
    await p.locator('.workspace > .home-layer').waitFor({ state: 'attached' });
    assert.equal(await button('聊天背景').count(), 0);
  },
);

test(
  'desktop background is per device, persists on relaunch and fits all palettes and scales',
  { timeout: 45000 },
  async (t) => {
    const s = await study(t);
    const profile = await mkdtemp(join(tmpdir(), 'bm-appearance-'));
    try {
      let previous = 'still';
      for (const scale of [1, 1.25, 1.5, 2]) {
        const d = await desktop(false, { scale, profile });
        const p = d.page;
        const button = (name: string) => p.getByRole('button', { name, exact: true });
        try {
          await d.size(scale === 2 ? 820 : 1060, scale === 2 ? 540 : 700);
          // Linux CI has no credential store. Only the appearance should persist there.
          await button('本机').or(p.locator('.workspace')).first().waitFor();
          if (await button('本机').isVisible()) await pair(p, s.server.port, await s.invite(s.admin, true));
          await p.locator('.workspace[data-ambient=' + previous + '] .pet-head').waitFor();
          assert.ok(Math.abs((await p.evaluate(() => devicePixelRatio)) - scale) < 0.02);
          const avatar = p.locator('.who .avatar');
          const w = (await avatar.boundingBox())!.width;
          assert.ok(Math.abs(w - 50) < 1);
          await button('聊天背景').click();
          const menu = p.locator('#ambient-options');
          const box = (await menu.boundingBox())!;
          const stage = (await p.locator('main').boundingBox())!;
          assert.ok(box.x >= stage.x && box.x + box.width <= stage.x + stage.width + 1);
          assert.equal(await menu.locator('[aria-pressed=true]').getAttribute('data-mode'), previous);
          previous = scale === 1 ? 'motion' : scale === 1.25 ? 'plain' : 'still';
          await menu.locator('[data-mode=' + previous + ']').click();
          if (scale === 1) {
            await d.size(1400, 850);
            for (const theme of ['暖陶', '星砚雅青', '雾蓝']) {
              await button(theme).click();
              for (let i = 0; i < 2; ++i) {
                await button('切换明暗').click();
                await p.waitForFunction(() => {
                  const el = document.querySelector('.chat')!;
                  return (
                    Number(getComputedStyle(el, '::before').opacity) ===
                    (document.body.classList.contains('dark') ? 0.066 : 0.094)
                  );
                });
              }
            }
            await button('设置').click();
            await p.locator('.ambient-choices [data-mode=motion][aria-pressed=true]').waitFor();
            await p.locator('.ambient-choices [data-mode=plain]').click();
            await p.locator('.workspace[data-ambient=plain]').waitFor();
            await p.locator('.ambient-choices [data-mode=motion]').click();
            await button('关闭窗口').click();
          }
        } finally {
          await d.close();
        }
      }
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
