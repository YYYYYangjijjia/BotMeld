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
    const { page: p, size, close } = await desktop();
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
    await drag(-120);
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
    await home.getByRole('button', { name: /课题组/ }).click();
    await roster.waitFor();
    await work.getByRole('button', { name: '返回', exact: true }).click();
    await home.getByRole('heading', { name: '项目' }).waitFor();
    await home.getByRole('button', { name: '消息', exact: true }).click();
    assert.equal(await home.locator('.mobile-record').filter({ hasText: 'Bob' }).count(), 0);
  },
);
