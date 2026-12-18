import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';

test(
  'Electron desktop → paired Server → real protocol peer: project, conversation, delegation and decisions',
  { timeout: 120000 },
  async (t) => {
    const { server, admin, app, invite, cmd, replies, state } = await connected(t);
    t.after(() => server.close());
    const { page: p, close, size, shot } = await desktop();
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const sheet = p.locator('dialog .sheet-body:not([hidden])');
    const tab = (name: string) => p.locator('.tabs').getByRole('button', { name, exact: true });
    const composer = p.getByRole('textbox', { name: '消息', exact: true });
    const send = async (text: string) => {
      await composer.fill(text);
      await composer.press('Enter');
    };
    const closeSheet = () => button('关闭窗口').click();
    const see = (text: string) => p.locator('main .theirs').filter({ hasText: text }).last().waitFor();
    const start = async () => {
      await size(1440, 900);
      await p.getByLabel('一次性配对码').waitFor();
      await shot('pairing');
      const address = p.getByLabel('服务器地址');
      assert.equal(await address.inputValue(), '');
      assert.equal(await button('HTTPS 服务器').getAttribute('aria-pressed'), 'true');
      await address.fill('https://server.example.com/team');
      await button('本机 / SSH').click();
      assert.equal(await address.inputValue(), 'http://127.0.0.1:47380');
      await button('HTTPS 服务器').click();
      assert.equal(await address.inputValue(), 'https://server.example.com/team');
      await pair(p, server.port, await invite(admin, true));
      assert.equal(await p.evaluate(() => typeof (window as any).require), 'undefined');
      assert.equal(
        await p.evaluate(async () => Object.hasOwn(((await window.botmeld!.restore()) as any).data, 'token')),
        false,
      );
    };
    try {
      await start();
      await p.locator('.fresh').waitFor();
      await shot('empty');
      await button('新建全局助手').click();
      await sheet.getByLabel('名字').fill('论文助手');
      await sheet.getByLabel('职责').fill('跟进文献');
      await button('创建助手').click();
      await p.locator('.who').filter({ hasText: '论文助手' }).waitFor();
      await send('期刊筛选标准');
      await see('期刊筛选标准');
      await button('新建项目').click();
      await sheet.getByLabel('项目名称').fill('睡眠与记忆');
      await sheet.getByRole('combobox', { name: '团队模板' }).selectOption({ label: '科研探索' });
      await sheet.locator('.branch-row button').first().click();
      await sheet.getByLabel('名字').fill('Bob');
      await sheet.getByLabel('工作指令').fill('按数据完整性检查原始记录');
      await sheet.locator('summary').filter({ hasText: '角色预设' }).click();
      await sheet.getByLabel('角色预设名称').fill('完整性检查');
      await button('保存角色预设').click();
      await sheet.locator('.branch-row button').nth(1).click();
      await sheet.locator('summary').filter({ hasText: '角色预设' }).click();
      await button('完整性检查').click();
      assert.equal(await sheet.getByLabel('工作指令').inputValue(), '按数据完整性检查原始记录');
      assert.equal(await sheet.getByLabel('名字').inputValue(), '白川');
      await sheet.locator('summary').filter({ hasText: '团队模板' }).click();
      await sheet.getByLabel('团队模板名称').fill('课题组模板');
      await button('保存团队模板').click();
      await sheet.getByRole('combobox', { name: '团队模板' }).selectOption({ label: '轻量启动' });
      await sheet.getByRole('combobox', { name: '团队模板' }).selectOption({ label: '课题组模板' });
      await sheet.locator('.branch-row button').first().click();
      assert.equal(await sheet.getByLabel('名字').inputValue(), 'Bob');
      await shot('template');
      await button('创建项目').click();
      await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
      await p.locator('.team-roster button').filter({ hasText: 'Bob' }).waitFor();
      const alice = app.work.ledger.db
        .prepare("select session from members where json_extract(data,'$.name')='Alice'")
        .get()!;
      const sid = String(alice.session);
      await send('multi');
      await see('Done.');
      assert.equal(await p.locator('main .theirs').count(), 2);
      await send('tools');
      await see('tools');
      await p.locator('.tool-bar').last().click();
      await p.locator('.tool').filter({ hasText: 'note.md' }).waitFor();
      await p.locator('.tool-bar').last().click();
      await button('派工').click();
      await sheet.getByLabel('任务名称').fill('样本核查');
      await sheet.getByLabel('要求和交付物').fill('personal');
      await sheet.getByLabel('负责人').selectOption({ index: 1 });
      await button('确认派工').click();
      await sheet.locator('h2').filter({ hasText: '样本核查' }).waitFor();
      await closeSheet();
      await p.locator('.requests .request').filter({ hasText: 'Sample policy?' }).waitFor();
      const [issue] = app.decisions.list(sid).items;
      assert.equal(issue.path.length, 3);
      await send('继续讨论');
      await send('还有两点');
      await see('还有两点');
      assert.equal(app.decisions.list(sid).items.length, 1);
      await p.locator('.project-route').click();
      await tab('总览').click();
      await shot('workspace');
      await button('在输入框回答').click();
      await composer.fill('exclude');
      await button('提交回答').click();
      await p.locator('.requests').waitFor({ state: 'hidden' });
      await until(() => app.decisions.list(sid).items.length === 0);
      const taskId = cmd(sid, 'delegate', { title: '导出审批', brief: 'decision' }).taskId!;
      await button('查看审批').waitFor();
      const requestId = app.decisions.list(sid).items[0].requestId;
      const approval = p.locator('.right .item:visible').filter({ hasText: '审批' }).first();
      await composer.fill('保留这份草稿');
      await p.locator('.who').click();
      await approval.waitFor();
      await shot('bot-panel');
      await p.locator('.project-route').click();
      await approval.waitFor();
      await shot('project-panel');
      assert.equal(await composer.inputValue(), '保留这份草稿');
      assert.equal(app.decisions.list(sid).items[0].requestId, requestId);
      assert.equal(app.decisions.counts().total, 1);
      await send('同意');
      await see('同意');
      assert.equal(app.decisions.list(sid).items[0].request.kind, 'approval');
      await button('查看审批').click();
      await sheet.getByText('echo test', { exact: true }).first().waitFor();
      await shot('approval');
      await button('批准本次').click();
      await p.locator('dialog').waitFor({ state: 'hidden' });
      await see('approved by human');
      assert.equal(app.work.ledger.task(taskId).status, 'submitted');
      await tab('文件').click();
      await p.locator('.right .item:visible').filter({ hasText: 'v1' }).first().click();
      await p.locator('.right .report .rich').waitFor();
      await tab('共享板').click();
      await p.getByLabel('共享板消息', { exact: true }).fill('请仔细核对。');
      await button('发布消息').click();
      await p.locator('.board-post').filter({ hasText: '请仔细核对。' }).waitFor();
      await button('修改公告').click();
      await sheet.getByLabel('修改内容').fill('请核对缺失记录。');
      await button('提交更正').click();
      await p.locator('.board-post').filter({ hasText: '请核对缺失记录。' }).waitFor();
      await button('展开右栏').click();
      await shot('board');
      await button('还原右栏').click();
      await button('撤回公告').click();
      await button('确认撤回').click();
      await p.locator('.board-post').filter({ hasText: '消息已撤回' }).waitFor();
      await tab('成员').click();
      await p.locator('.seat').filter({ hasText: '样本核查' }).waitFor();
      await button('展开右栏').click();
      await shot('team');
      await button('还原右栏').click();
      await button('组织结构').click();
      await p.locator('.organization [data-vertex]').first().waitFor();
      await p.waitForFunction(() => document.querySelector('aside')!.clientWidth === 330);
      await shot('org');
      await button('协作').click();
      const stars = p.locator('.orbit .space');
      await stars.locator('path.execute.orbit-path').first().waitFor();
      await shot('orbit');
      const node = stars.getByRole('button', { name: 'Bob', exact: true });
      await node.click();
      await p.locator('.selected-peer').getByText('Bob').waitFor();
      await button('展开右栏').click();
      await p.waitForFunction(() => document.querySelector('main')!.clientWidth === 0);
      const pos = (await node.boundingBox())!;
      await p.mouse.move(pos.x + 12, pos.y + 22);
      await p.mouse.down();
      await p.mouse.move(pos.x + 120, pos.y + 72, { steps: 6 });
      await p.mouse.up();
      assert.ok((await node.boundingBox())!.x > pos.x + 90);
      await shot('orbit-wide');
      await button('缩小关系图').click();
      await p
        .locator('.zoom-label')
        .getByText('80%')
        .or(p.locator('.zoom-label').filter({ hasText: '80%' }))
        .first()
        .waitFor();
      for (let step = 0; step < 4; step++) await button('缩小关系图').click();
      await p.waitForFunction(
        () => document.querySelector<HTMLElement>('.orbit .star')?.style.opacity === '1',
      );
      assert.ok((await node.boundingBox())!.width >= 30, 'A distant star must still have a usable target');
      await node.hover();
      assert.equal(await node.locator('.vertex-name').evaluate((el) => getComputedStyle(el).opacity), '1');
      await shot('orbit-distant');
      await button('重置关系图').click();
      await button('还原右栏').click();
      await button('工位').click();
      await button('查看 Codex 模型与额度').click();
      await sheet.getByLabel('模型', { exact: true }).selectOption('large');
      await sheet.getByLabel('推理强度').selectOption('low');
      await button('保存').click();
      await p.locator('dialog').waitFor({ state: 'hidden' });
      await send('check-config');
      await see('large/low/large');
      await send('stream');
      await see('first');
      assert.ok(state(sid)?.active);
      await button('停止回复').click();
      await until(() => !state(sid)?.active);
      await send('phone');
      await see('phone');
      await p.reload();
      await p.locator('.connection').filter({ hasText: '已连接' }).waitFor();
      await see('phone');
      await size(390, 844);
      await p.waitForFunction(() => document.querySelector('main.stage')?.clientWidth === innerWidth);
      assert.ok((await composer.boundingBox())!.height < 50);
      await shot('mobile');
      await button('切换工作栏').click();
      await p.locator('.right .panel-head').waitFor();
      await shot('mobile-panel');
      assert.ok((await p.locator('aside.right').boundingBox())!.width >= 380);
      await button('关闭右栏').click();
      await button('打开导航').click();
      await button('星砚雅青').click();
      await p.locator('nav').getByRole('button', { name: '切换明暗' }).click();
      await shot('mobile-nav');
      assert.equal(Math.round((await p.locator('nav').boundingBox())!.x), 0);
      await button('关闭导航').click();
      await size(1440, 900);
      await shot('dark');
      assert.ok(replies(sid).length >= 6);
      const devices = await request<{ devices: { id: string }[] }>(admin, '/devices');
      await request(admin, '/devices', { kind: 'revoke', deviceId: devices.devices[0].id });
      await p.getByText('设备连接需要更新').waitFor();
    } catch (error) {
      await shot('failed');
      throw error;
    } finally {
      await close();
    }
  },
);
