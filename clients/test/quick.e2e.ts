import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { desktop, pair } from './desktop.ts';

test('Solo labels preserve automatic titles on the existing server', { timeout: 30000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('papers', 'Papers');
  const { page:p, shot, close, size } = await desktop();
  t.after(close);
  await size(1280, 800);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await p.evaluate(() => localStorage.setItem('language', 'en'));
  await p.reload();
  await p.getByRole('button', { name:'New Solo chat', exact:true }).click();
  await p.getByLabel('Solo chat · Quick start').fill('A small experiment');
  await p.getByRole('button', { name:'Send and start' }).click();
  await p.locator('.quick-preview').getByText('A small experiment').waitFor();
  await p.getByRole('button', { name:'Solo chats and archives' }).click();
  await p.locator('dialog').getByText('A small experiment').waitFor();
  await shot('solo-history');
});

test('desktop and mobile independent conversations', { timeout: 50000 }, async (t) => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const { page: p, shot, close, size } = await desktop();
  t.after(close);
  s.w.register('papers', '论文助手');
  const button = (name: string) => p.getByRole('button', { name, exact: true });
  const sheet = p.locator('dialog .sheet-body:not([hidden])');
  const closed = () => p.locator('dialog').waitFor({ state: 'hidden' });
  await size(1440, 900);
  try {
    await pair(p, s.server.port, await s.invite(s.admin, true));
    await button('新建独立对话').click();
    await sheet.getByLabel('快速对话').fill('sleep clues');
    await button('发送并开始').click();
    await closed();
    await p.locator('main .theirs').waitFor();
    const entry = p.locator('.quick-preview').filter({ hasText: 'sleep clues' });
    await entry.waitFor();
    await shot('quick-sidebar');
    await entry.click({ button: 'right' });
    await sheet.getByText('重命名').click();
    await sheet.getByLabel('话题名称').fill('睡眠分期');
    await sheet.getByRole('button', { name: '保存' }).click();
    await sheet.getByText('睡眠分期').waitFor();
    await sheet.getByText('置顶', { exact: true }).click();
    await closed();
    await p.locator('.quick-preview svg.lucide-pin').waitFor();
    await button('隐藏独立对话').click();
    await p.locator('.quick-preview').waitFor({ state: 'hidden' });
    await button('独立对话与归档').click();
    await sheet.getByText('睡眠分期').waitFor();
    await sheet.getByLabel('归档', { exact: true }).click();
    await sheet.getByRole('heading', { name: /已归档/ }).waitFor();
    await sheet.getByText('睡眠分期').click();
    await closed();
    await p
      .locator('main')
      .getByText(/查看记录/)
      .waitFor();
    const composer = p.getByRole('textbox', { name: '消息', exact: true });
    await composer.fill('continue');
    await composer.press('Enter');
    await p.locator('main .theirs').filter({ hasText: 'continue' }).waitFor();
    await button('显示独立对话').click();
    await p.locator('.quick-preview').waitFor();
    await p.locator('.quick-preview').click({ button: 'right' });
    await sheet.getByText('交给 Bot 跟进').click();
    await sheet.locator('select').selectOption('papers');
    await sheet.getByLabel(/跟进目标/).fill('review now');
    await sheet.getByLabel(/交接摘要/).fill('summary approved by me');
    await button('转交并打开对话').click();
    await closed();
    await p.locator('main .who').filter({ hasText: '论文助手' }).waitFor();
    await p.locator('main .theirs').filter({ hasText: 'summary approved by me' }).waitFor();
    await size(390, 844);
    await p.reload();
    const home = p.locator('.mobile-home');
    await home.getByText('睡眠分期').waitFor();
    await shot('mobile-home');
    await home.getByRole('button', { name: '我的', exact: true }).click();
    await home.getByRole('button', { name: '独立对话与归档', exact: true }).click();
    await sheet.getByText('睡眠分期').waitFor();
    await button('关闭窗口').click();
    await home.getByRole('button', { name: '消息', exact: true }).click();
    const row = home.locator('.mobile-record').filter({ hasText: '睡眠分期' });
    const drag = async (offset: number, duration = 0) => {
      // Coordinates for the trailing action zone are only valid once the page has settled.
      await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="messages"]')!.getBoundingClientRect().x) < 0.5);
      const pos = (await row.boundingBox())!;
      await p.mouse.move(pos.x + pos.width - 20, pos.y + 20);
      await p.mouse.down();
      if (duration) await new Promise((resolve) => setTimeout(resolve, duration));
      await p.mouse.move(pos.x + pos.width - 20 - offset, pos.y + 20, { steps: 10 });
      await p.mouse.up();
    };
    await drag(90);
    await home.locator('.revealed').waitFor();
    await shot('swipe');
    await home.getByText('归档', { exact: true }).click();
    await row.waitFor({ state: 'hidden' });
    await home.getByRole('button', { name: '撤销归档', exact: true }).click();
    await row.waitFor();
    await drag(0, 510);
    await sheet.getByText('置顶', { exact: true }).click();
    await closed();
    await row.locator('.lucide-pin').waitFor();
    await drag(265);
    await row.waitFor({ state: 'hidden' });
    await home.getByRole('button', { name: '我的', exact: true }).click();
    await home.getByRole('button', { name: '独立对话与归档', exact: true }).click();
    await sheet.getByText('多选').click();
    await sheet.getByRole('checkbox').check();
    await sheet.getByText('删除', { exact: true }).click();
    await button('确认删除').click();
    await sheet.getByText(/发送第一条消息/).waitFor();
    assert.ok(!(await sheet.getByText('睡眠分期').count()));
  } catch (err) {
    await shot('quick-failed');
    throw err;
  }
});
