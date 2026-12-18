import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { desktop, pair } from './desktop.ts';

test(
  'language is local, server presets sync live and user content stays unchanged',
  { timeout: 50000 },
  async (t) => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.w.register('papers', '论文助手');
    const a = await desktop();
    t.after(a.close);
    const b = await desktop();
    t.after(b.close);
    const p = a.page;
    const language = p.locator('select[aria-label^=Language]');
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    await a.size(1440, 900);
    await language.selectOption('en');
    await p.getByRole('heading', { name: 'Connect to your workspace' }).waitFor();
    await a.shot('en-pair');
    await a.size(390, 810);
    await a.shot('en-pair-mobile');
    await p.reload();
    await p.locator('html[lang=en]').waitFor();
    assert.equal(await language.inputValue(), 'en');
    await language.selectOption('zh-CN');
    await a.size(1440, 900);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    await pair(b.page, s.server.port, await s.invite());
    const draft = '设置 · 只保留我写的原文。';
    await p.getByRole('textbox', { name: '消息', exact: true }).fill(draft);
    await button('设置').click();
    await language.selectOption('en');
    await p.locator('dialog h2,dialog h1,dialog strong').filter({ hasText: 'Settings' }).first().waitFor();
    await a.shot('en-settings');
    await button('Close window').click();
    assert.equal(await p.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), draft);
    assert.equal(await b.page.locator('html').getAttribute('lang'), 'zh-CN');
    await p.locator('.who').filter({ hasText: '论文助手' }).waitFor();
    await a.shot('en-global');
    await a.size(770, 760);
    await a.shot('en-global-medium');
    await a.size(390, 810);
    await a.shot('en-global-phone');
    await a.size(1440, 900);
    await button('New Global Bot').click();
    await button('Researcher').click();
    const library = p.locator('dialog .presets');
    await library.locator('summary').click();
    assert.equal(await library.locator('input').getAttribute('placeholder'), 'Role preset name');
    await a.shot('en-role');
    // Keep another, independently paired client open while the first saves.
    const second = b.page;
    await second.getByRole('button', { name: '新建全局助手', exact: true }).click();
    await second.locator('dialog .presets summary').click();
    await library.locator('input').fill('中文课题');
    await library.locator('button.link').first().click();
    await second.getByRole('button', { name: '中文课题', exact: true }).click();
    assert.match(await second.getByRole('textbox', { name: '工作指令' }).inputValue(), /primary sources/);
    await second.getByRole('textbox', { name: '工作指令' }).fill('在第二台设备上修改');
    await second.getByRole('button', { name: '更新角色预设' }).click();
    await second.getByRole('button', { name: '更新', exact: true }).click();
    // Wait for the live library refresh in the first renderer, not merely a server read.
    await p.waitForFunction(() => {
      const target = Array.from(document.querySelectorAll<HTMLButtonElement>('dialog .presets .chip')).find(
        (e) => e.textContent === '中文课题',
      );
      const editor = document.querySelector<HTMLTextAreaElement>('dialog textarea');
      if (editor?.value === '在第二台设备上修改') return true;
      target?.click();
      return false;
    });
    assert.equal(await p.getByRole('textbox', { name: 'Instructions' }).inputValue(), '在第二台设备上修改');
    await button('Cancel').click();
    await button('New project').click();
    await p.getByRole('combobox', { name: 'Team template' }).selectOption({ label: 'Software development' });
    await a.shot('en-project');
    await second.getByRole('button', { name: '取消', exact: true }).click();
    await second.getByRole('button', { name: '新建项目', exact: true }).click();
    const teams = p.locator('dialog .presets').last();
    await teams.locator('summary').click();
    await teams.locator('input').fill('Custom team');
    await teams.getByRole('button', { name: 'Save team template' }).click();
    const select = second.getByRole('combobox', { name: '团队模板', exact: true });
    await select.selectOption({ label: 'Custom team' });
    assert.equal(await second.getByLabel('职责', { exact: true }).inputValue(), 'Coordinator');
    await second.getByRole('button', { name: '取消', exact: true }).click();
    await button('Cancel').click();
    await button('Settings').click();
    await language.selectOption('zh-CN');
    await button('关闭窗口').click();
    assert.equal(await p.getByRole('textbox', { name: '消息', exact: true }).inputValue(), draft);
  },
);
