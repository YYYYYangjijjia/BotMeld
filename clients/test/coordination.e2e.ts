import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connected } from '../../server/test/connected.ts';
import { desktop, pair } from './desktop.ts';

test(
  'project board edits tags, rules and incidents across desktop and narrow screens',
  { timeout: 90000 },
  async (t) => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.cmd('home', 'project', {
      projectId: 'study',
      name: '实验组',
      coordinatorName: 'Alice',
      team: [{ name: 'Atlas', title: '工程' }],
    });
    const { page: p, size, close, shot } = await desktop();
    t.after(close);
    try {
      await size(1440, 900);
      await pair(p, s.server.port, await s.invite(s.admin, true));
      const side = p.locator('.board-panel:visible');
      const modal = p.locator('dialog .sheet-body:not([hidden])');
      const button = (name: string) => side.getByRole('button', { name, exact: true });
      const save = () => modal.getByRole('button', { name: '保存', exact: true }).click();
      await p.locator('main .who').filter({ hasText: 'Alice' }).waitFor();
      await p.locator('.project-route').first().click();
      await p.locator('.tabs').getByRole('button', { name: '共享板', exact: true }).click();
      await side.getByLabel('共享板消息', { exact: true }).fill('实验因磁盘配额不足而中断，请协调空间。');
      await button('消息属性与标签').click();
      await modal.getByLabel('消息类型').selectOption('exception');
      await modal.getByLabel('工作状态').selectOption('blocked');
      await modal.getByLabel('重要程度').selectOption('important');
      await modal.getByLabel('主题标签').fill('磁盘空间, GPU, #gpu');
      await modal.getByLabel('需要协助').check();
      await save();
      await button('发布消息').click();
      await side.locator('.board-post').getByText('#GPU', { exact: true }).waitFor();
      await shot('board-post');
      await button('标签').click();
      await side.locator('summary').filter({ hasText: '#GPU' }).click();
      await side.getByLabel('管理标签').first().selectOption('rename');
      await side.getByLabel('新名称').fill('计算资源');
      await button('重命名').click();
      await side.getByText('#计算资源', { exact: true }).waitFor();
      await button('订阅与职责').click();
      await button('新建订阅').click();
      await modal.getByLabel('订阅成员').selectOption({ label: 'Atlas' });
      await modal.getByLabel('职责摘要').fill('整理实验缓存并提醒负责人');
      await modal.getByLabel('订阅优先级').selectOption('high');
      await modal.getByLabel('处理角色').selectOption('assist');
      await modal.getByLabel('有匹配消息时唤醒').uncheck();
      await modal.getByRole('button', { name: '#磁盘空间' }).click();
      await modal.getByLabel('由 Bot 判断的结束条件').fill('实验复核结束');
      await shot('board-rule-editor');
      await save();
      await side.getByText('整理实验缓存并提醒负责人').waitFor();
      await button('编辑订阅').click();
      assert.equal(await modal.getByLabel('订阅优先级').inputValue(), 'high');
      await modal.getByLabel('处理角色').selectOption('lead');
      await save();
      await side.getByText('主责', { exact: true }).waitFor();
      await size(390, 844);
      await p.locator('.project-route').first().click();
      await p.locator('.tabs').getByRole('button', { name: '共享板', exact: true }).click();
      await button('消息').click();
      const post = side.locator('.board-text').filter({hasText:'实验因磁盘配额不足'});
      await post.hover();
      await p.mouse.down();
      const exportMenu = p.locator('dialog.message-sheet[open]');
      await exportMenu.waitFor();
      await p.mouse.up();
      await exportMenu.getByText('导出为长图').click();
      await exportMenu.locator('.export-preview img').waitFor();
      await exportMenu.getByText('取消').click();
      await button('订阅与职责').click();
      await shot('board-phone-rules');
      const fits = async () =>
        assert.equal(await side.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
      await fits();
      await button('事件处理').click();
      await side.locator('summary').filter({ hasText: '磁盘配额' }).click();
      await side.getByLabel('事件操作').selectOption('claim');
      await button('接手').click();
      await side.locator('summary').filter({ hasText: '处理中' }).waitFor();
      await side.getByLabel('事件操作').selectOption('claim');
      await button('接手').click();
      await p.getByText('未更改 · 处理中 · Alice').waitFor();
      await side.getByLabel('事件操作').selectOption('restore');
      await side.getByLabel('进展说明').fill('已核查可用空间');
      await button('标记已恢复').click();
      await side.locator('summary').filter({ hasText: '已恢复' }).waitFor();
      await fits();
      await shot('board-phone-events');
      await side.getByLabel('事件操作').selectOption('resolve');
      await button('确认已解决').click();
      await side.getByText('没有待处理的事件').waitFor();
      await size(1440, 900);
      if (!(await side.isVisible())) {
        await p.locator('.project-route').first().click();
        await p.locator('.tabs').getByRole('button', { name: '共享板', exact: true }).click();
      }
      await button('订阅与职责').click();
      await button('批量管理').click();
      await side.getByLabel('全选').check();
      await button('停用').click();
      await modal.getByRole('button', { name: '确认', exact: true }).click();
      await side.getByText('没有符合条件的订阅').waitFor();
      await button('历史订阅').click();
      await side.getByText('整理实验缓存并提醒负责人').waitFor();
    } catch (e) {
      await shot('board-error');
      console.error((await p.locator('body').innerText()).slice(-510));
      throw e;
    }
  },
);
