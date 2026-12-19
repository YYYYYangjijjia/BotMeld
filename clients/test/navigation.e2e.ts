import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { desktop, pair } from './desktop.ts';

test(
  'narrow navigation restores the project, Bot sheet, audience, draft and staged file',
  { timeout: 50000 },
  async (t) => {
    const server = await connected(t);
    t.after(() => server.server.close());
    server.cmd('home', 'project', {
      projectId: 'sample',
      name: '课题组',
      coordinatorName: 'Alice',
      team: [{ name: 'Bob', title: '数据分析' }],
    });
    const { page: p, size, close, shot } = await desktop();
    t.after(close);
    await pair(p, server.server.port, await server.invite(server.admin, true));
    const who = p.locator('main .who');
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const composer = p.locator('main #message');
    const grip = p.locator('aside .grip');
    const roster = p.locator('aside .team-roster');
    const work = p.locator('.show-right .right');
    const drag = async (dy: number) => {
      await p.waitForFunction(() => !document.querySelector('aside')!.getAnimations().length);
      const rect = (await grip.boundingBox())!;
      const x = rect.x + rect.width / 2,
        y = rect.y + rect.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x, y + dy, { steps: 5 });
      await p.mouse.up();
    };
    await who.filter({ hasText: 'Alice' }).waitFor();
    await composer.fill('你好');
    await composer.press('Enter');
    await p.locator('main .theirs').filter({ hasText: '你好' }).waitFor();
    await size(390, 805);
    await p.reload();
    const home = p.locator('.mobile-home');
    await home.locator('.mobile-record').filter({ hasText: 'Alice' }).waitFor();
    assert.equal(await home.locator('.mobile-record').filter({ hasText: 'Bob' }).count(), 0);
    await home.locator('.mobile-record').first().click();
    await composer.fill('私聊草稿');
    await p
      .getByLabel('选择文件')
      .setInputFiles({ name: '附录.md', mimeType: 'text/markdown', buffer: Buffer.from('notes') });
    await p.locator('main .scope').click();
    await composer.fill('共享板草稿');
    await who.click();
    await p.locator('.half-work .grip').waitFor();
    await shot('phone-work');
    await drag(-120);
    await shot('phone-work-full');
    await work.getByRole('button', { name: '缩小工作面板' }).waitFor();
    await work
      .locator('.panel-body:visible')
      .getByRole('button', { name: /课题组/ })
      .click();
    await roster.waitFor();
    assert.match(await roster.locator('button').first().innerText(), /Alice.*协调者/s);
    await roster.locator('button').filter({ hasText: 'Bob' }).click();
    await who.filter({ hasText: 'Bob' }).waitFor();
    assert.equal(await composer.inputValue(), '');
    await button('返回').click();
    await roster.waitFor();
    await work.getByRole('button', { name: '返回', exact: true }).click();
    await work.getByRole('button', { name: '缩小工作面板' }).waitFor();
    await drag(115);
    await p.locator('.half-work .grip').waitFor();
    await drag(115);
    await work.waitFor({ state: 'hidden' });
    assert.equal(await who.innerText(), 'Alice');
    assert.equal(await composer.inputValue(), '共享板草稿');
    await p.locator('main .scope').click();
    assert.equal(await composer.inputValue(), '私聊草稿');
    await button('移除 附录.md').waitFor();
    const link = p.locator('.project-route');
    await link.hover();
    await p.mouse.down();
    await p.locator('.quick-members[open]').waitFor();
    await p.mouse.up();
    await p.locator('.quick-members button').filter({ hasText: 'Bob' }).click();
    await who.filter({ hasText: 'Bob' }).waitFor();
    await button('返回').click();
    await who.filter({ hasText: 'Alice' }).waitFor();
    await button('返回').click();
    await home.getByRole('button', { name: '项目', exact: true }).click();
    await shot('phone-projects');
    await home.getByRole('button', { name: /课题组/ }).click();
    await roster.waitFor();
    await work.getByRole('button', { name: '返回', exact: true }).click();
    await home.getByRole('heading', { name: '项目' }).waitFor();
    await home.getByRole('button', { name: '消息', exact: true }).click();
    assert.equal(await home.locator('.mobile-record').filter({ hasText: 'Bob' }).count(), 0);
  },
);

test('phone message actions, WebKit viewport and background navigation', { timeout: 50000 }, async (t) => {
  const server = await connected(t);
  t.after(() => server.server.close());
  server.w.register('anna', 'Anna');
  const { page: p, size, close, shot } = await desktop();
  t.after(close);
  await pair(p, server.server.port, await server.invite(server.admin, true));
  const composer = p.locator('main #message');
  await composer.fill('我的第一条消息');
  await composer.press('Enter');
  await p.locator('main .theirs').filter({ hasText: '我的第一条消息' }).waitFor();
  await size(320, 568);
  await p.reload();
  const home = p.locator('.mobile-home');
  const contact = home.locator('.mobile-record').filter({ hasText: 'Anna' });
  await contact.waitFor();
  await home.getByRole('button', { name: '找人或新建全局助手' }).click();
  await home.getByRole('button', { name: /Anna/ }).waitFor();
  await home.getByRole('button', { name: '找人或新建全局助手' }).click();
  await shot('phone-small');
  await home.getByRole('button', { name: '我的', exact: true }).click();
  await home.getByRole('button', { name: '状态概览' }).waitFor();
  await home.getByRole('button', { name: '切换明暗' }).click();
  await shot('phone-me');
  await home.getByRole('button', { name: '消息', exact: true }).click();
  await contact.click();
  const bubble = p.locator('main .mine .bubble').first();
  await bubble.hover();
  await p.mouse.down();
  const menu = p.locator('.message-sheet[open]');
  await menu.waitFor({ timeout: 2500 });
  await p.mouse.up();
  for (const name of ['引用', '复制消息', '撤回消息', '修改消息']) {
    await menu.getByRole('button', { name }).waitFor();
  }
  await shot('phone-menu');
  await p.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await p.locator('main .mine .message-more').first().click();
  await menu.getByRole('button', { name: '引用' }).click();
  await p.getByLabel('取消引用').waitFor();
  assert.ok(
    await p.locator('main .composer-buttons').evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await composer.fill('保存我的草稿');
  const oneLine = (await composer.boundingBox())!.height;
  await composer.fill('保存我的草稿\n'.repeat(20));
  const tall = (await composer.boundingBox())!.height;
  assert.ok(tall > oneLine && tall <= 150);
  await shot('phone-typing');
  await composer.fill('保存我的草稿');
  await size(430, 900);

  // Simulate a panned visual viewport without resizing the layout viewport.
  await p.evaluate(() => {
    Object.defineProperties(visualViewport!, {
      height: { configurable: true, value: 454 },
      offsetTop: { configurable: true, value: 22 },
    });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => document.querySelector('.shell')!.getBoundingClientRect().bottom === 476);
  assert.ok(await p.locator('main .send').evaluate((el) => el.getBoundingClientRect().bottom <= 476));
  await shot('phone-keyboard');
  await p.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'height');
    Reflect.deleteProperty(visualViewport!, 'offsetTop');
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => !document.documentElement.style.getPropertyValue('--viewport-height'));
  await p.locator('main .who').click();
  await p.locator('.half-work .grip').waitFor();

  const resume = (minutes: number) =>
    p.evaluate((elapsed) => {
      const now = Date.now;
      try {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        Date.now = () => now() + elapsed * 60_000;
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        Date.now = now;
      }
    }, minutes);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await size(844, 390);
  await p.locator('.half-work .grip').waitFor({ timeout: 2000 });
  await shot('phone-landscape');
  await size(430, 900);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();
  await resume(1);
  await p.locator('.half-work .grip').waitFor();
  await resume(16);
  await contact.waitFor();
  await contact.click();
  await p.getByLabel('取消引用').waitFor();
  assert.equal(await composer.inputValue(), '保存我的草稿');
  await shot('phone-large');
});
