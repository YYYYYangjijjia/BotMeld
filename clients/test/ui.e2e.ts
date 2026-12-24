import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected, request } from '../../server/test/connected.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';

for (const layout of ['Windows', 'Mobile', 'Mobile read-only']) test(
  `${layout} quota card selection and cancellation with a fully simulated account`, { timeout: 45000 }, async t => {
  const phone = layout !== 'Windows', manage = layout !== 'Mobile read-only';
  const s = await connected(t, Date.now, [], undefined, { chatEngines: engineFixture(t) });
  t.after(() => s.server.close());
  s.w.register('papers', '文献助手');
  const calls: unknown[] = [];
  const cards = [
    { title: '模拟重置卡', selection: 'a'.repeat(64), expiresAt: 1801353600000, grantedAt: 1798761600000 },
    { title: '模拟重置卡', selection: 'b'.repeat(64), expiresAt: null, description: '仅供模拟' },
  ];
  // Both operations are test doubles. No account or native engine is contacted.
  s.app.inspect = async provider => provider === 'claude' ? {
    signedIn: true, models: [], quotaError: undefined,
    quota: { primary: { minutes: 300, remainingPercent: 93 }, secondary: { minutes: 10080, remainingPercent: 89 } },
  } : ({
    signedIn: true, models: [], quota: null, quotaError: undefined,
    resetCredits: cards.length, resetCards: cards, resetCreditsExpireAt: cards[0].expiresAt!,
  });
  s.app.redeemReset = async body => {
    calls.push(body);
    cards.pop();
    return { outcome: 'reset' };
  };
  const d = await desktop();
  t.after(d.close);
  const p = d.page;
  const button = (name: string) => p.getByRole('button', { name, exact: true });
  await d.size(1280, 800);
  await pair(p, s.server.port, await s.invite(s.admin, manage));
  if (phone) {
    await d.size(375, 667);
    await p.reload();
    await button('我的').click();
  }
  await button('设置').click();
  await p.getByText('引擎与用量', { exact: true }).click();
  const picker = p.locator('dialog').getByLabel('对话引擎');
  await picker.selectOption('claude');
  const unsupported = p.getByText('免费重置次数 · 暂不支持查询和使用', { exact: true });
  await unsupported.waitFor();
  await p.getByText('剩余 93%', { exact: true }).waitFor();
  await p.getByText('剩余 89%', { exact: true }).waitFor();
  assert.equal(await p.locator('.reset-cards').count(), 0);
  if (manage) await d.shot(phone ? 'phone-claude-resets' : 'desktop-claude-resets');
  await picker.selectOption('codex');
  const summary = p.locator('.reset-cards summary');
  await summary.getByText(manage ? '查看并使用' : '查看卡片').click();
  assert.equal(await unsupported.count(), 0);
  assert.match(await summary.innerText(), /· 2/);
  const item = p.locator('.reset-card').filter({ hasText: '#2' });
  await item.getByText(/无到期日/).waitFor();
  await item.scrollIntoViewIfNeeded();
  assert.ok(await item.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (!manage) {
    await p.getByText('仅管理设备可使用重置卡。').waitFor();
    assert.equal(await p.locator('.reset-card button').count(), 0);
    assert.equal(calls.length, 0);
    return;
  }
  await d.shot(phone ? 'phone-reset-cards' : 'mock-reset-cards');
  await item.getByRole('button').click();
  await p.locator('dialog .plain').filter({ hasText: '模拟重置卡 · #2' }).waitFor();
  if (phone) await d.shot('phone-reset-confirm');
  await button('返回').click();
  assert.equal(calls.length, 0);
  await item.getByRole('button').click();
  await button('确认使用 1 次').click();
  await summary.filter({ hasText: '· 1' }).waitFor();
  assert.equal(calls.length, 1);
  assert.equal((calls[0] as { selection: string }).selection, 'b'.repeat(64));
  assert.equal(await item.count(), 0);
});

test('desktop merges temporary and retired Workers, revealing the first row on every expansion',
  { timeout: 35000 }, async t => {
    const s = await connected(t);
    t.after(() => s.server.close());
    const sid = s.cmd('home','project',{projectId:'study', name:'Study', coordinatorName:'Alice'}).sessionId!;
    // 16 temporary Workers (one paused) and three older, durable Workers.
    for (let i=0; i<19; i++) {
      const w = s.cmd(sid, 'worker', {name:'Reader '+i});
      const m = s.l.member(w.workerId!);
      if (i<16) s.store.transaction(() => s.l.putMember({...m,pinned:false,temporary:true}));
      if (!i) {
        await s.chat(m.sessionId,'In progress');
        await until(() => s.replies(m.sessionId).at(-1)?.status === 'complete');
      }
      await s.app.command({kind:i===0?'pause':'archive', sessionId:w.sessionId!, id:'state'+i});
    }
    s.cmd(sid, 'worker', {name:'Permanent'});
    for (let i=0; i<5; i++) s.app.work.board.command({
      sessionId:sid,id:'notice'+i,kind:'post',text:'routine-silent',mentions:[s.l.actor(sid)!.id],
    });
    const {page:p,size,close,shot} = await desktop();
    t.after(close);
    await size(1280,800);
    await pair(p,s.server.port,await s.invite(s.admin,true));
    await p.evaluate(()=>Object.assign(localStorage,{language:'en',dark:'false'}));
    await p.reload();
    await p.locator('.right .tabs button').filter({hasText:'Members'}).click();
    const drawer=p.locator('.right .member-drawer');
    const header=drawer.locator('summary');
    const grid=drawer.locator('.seat-scroll');
    const filters=drawer.locator('.segments button');
    await header.waitFor();
    await p.locator('.right .team-views button').filter({hasText:'Desks'}).click();
    assert.equal(await p.locator('.right .panel-body:visible > .seats .seat').count(),2);
    await p.locator('.right .segments button').filter({hasText:'Collaboration'}).click();
    await p.locator('.right .orbit canvas').waitFor();
    const records=p.locator('.right .record-rows');
    await records.locator('.record-note').first().waitFor();
    assert.equal(await records.locator('.record-note').count(),1);
    const recordFrame = () => records.evaluate(el => {
      const left = el.getBoundingClientRect().left;
      const row = el.querySelector('.record-note')!;
      return [row, row.querySelector('.fill')!, row.querySelector('time')!].map(node => {
        const box = node.getBoundingClientRect();
        return [box.left - left, box.width];
      });
    });
    const preview = await recordFrame();
    const toggle = p.locator('.right .record-toggle');
    for (const expanded of [true, false]) {
      await toggle.click();
      await records.evaluate(el => {
        for (const animation of el.getAnimations()) {
          animation.pause();
          animation.currentTime = 90;
        }
      });
      assert.deepEqual(await recordFrame(), preview);
      await records.evaluate(el => el.getAnimations().forEach(a => a.finish()));
      assert.equal(await records.evaluate(el => el.scrollHeight > el.clientHeight), expanded);
      assert.deepEqual(await recordFrame(), preview);
      await shot(expanded ? 'records-expanded' : 'records-preview');
    }
    await header.scrollIntoViewIfNeeded();
    await shot('members-folded');
    assert.match(await header.innerText(),/19/);
    const reveal = async () => {
      const chevron = header.locator('svg');
      await p.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await chevron.evaluate(el=>getComputedStyle(el).transform),'none');
      await header.click();
      await p.waitForFunction(()=>{
        const d=document.querySelector<HTMLDetailsElement>('.member-drawer')!;
        const panel=d.closest('.panel-body')!.getBoundingClientRect();
        const grid=d.querySelector('.seat-scroll')!;
        return d.open && grid.scrollTop===0 && d.getBoundingClientRect().top>=panel.top-1 &&
          grid.getBoundingClientRect().bottom<=panel.bottom+1;
      });
      assert.notEqual(await chevron.evaluate(el=>getComputedStyle(el).transform),'none');
    };
    await reveal();
    assert.deepEqual(await filters.locator('small').allTextContents(),['19','1','18']);
    assert.equal(new Set(await grid.locator('strong').allTextContents()).size,19);
    assert.equal(await grid.locator('.seat').count(),19);
    assert.ok(await drawer.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await shot('members-merged');
    await filters.nth(1).click();
    assert.equal(await grid.locator('.seat').count(),1);
    assert.match(await grid.innerText(),/Paused/);
    await filters.nth(2).click();
    assert.equal(await grid.locator('.seat').count(),18);
    assert.ok((await grid.locator('strong').allTextContents()).includes('Reader 18'));
    assert.ok((await grid.locator('strong').allTextContents()).includes('Reader 1'));
    await grid.evaluate(el=>el.scrollTop=el.scrollHeight);
    assert.ok(await grid.evaluate(el=>el.scrollTop>0));
    await header.click();
    await grid.waitFor({state:'hidden'});
    await reveal();
    assert.equal(await grid.locator('.seat').count(),18);
    await shot('members-archived');
  });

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
      await button('通过 SSH 自动配对').click();
      const host = p.getByLabel('SSH 主机');
      assert.equal(await p.getByLabel('一次性配对码').count(), 0);
      const optional = p.getByLabel('HTTPS 地址（可选）');
      assert.equal(await optional.inputValue(), 'https://server.example.com/team');
      await optional.fill('');
      await host.fill('my-server');
      assert.ok(await button('自动配对并连接').isEnabled());
      await shot('pairing-auto');
      await host.fill('-invalid');
      await button('自动配对并连接').click();
      await p.getByRole('alert').filter({ hasText: 'SSH 别名' }).waitFor();
      await button('手动输入配对码').click();
      await address.fill('https://server.example.com/team');
      await button('SSH').click();
      await host.fill('my-server');
      assert.equal(await address.count(), 0);
      await shot('pairing-ssh');
      await button('本机').click();
      await button('SSH').click();
      assert.equal(await host.inputValue(), 'my-server');
      await button('本机').click();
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
      await p.locator('.fresh .primary').click();
      assert.equal(await sheet.getByLabel('名字', { exact: true }).inputValue(), '日常助手');
      assert.equal(await sheet.getByLabel('职责', { exact: true }).inputValue(), '日常助理');
      await button('取消').click();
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
      assert.equal(await sheet.getByLabel('自动返工的报告数上限').inputValue(), '10');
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
      await p.locator('.mine').filter({hasText:'exclude'}).locator('.question-quote').filter({hasText:'Sample policy?'}).waitFor();
      await shot('answer-context');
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
      const ids = app.work.ledger.db.prepare("SELECT id FROM members WHERE json_extract(data,'$.name') IN ('Alice','Bob')").all().map(r=>String(r.id));
      assert.equal(ids.length, 2);
      app.work.board.command({sessionId:sid,id:'inline-test',kind:'post',text:'routine-silent',mentions:ids});
      const receipt = p.locator('.board-post .responses');
      await receipt.locator('summary').filter({hasText:'2/2'}).click();
      assert.equal(await receipt.locator('button').count(), 2);
      assert.equal(await p.locator('.board-post').filter({hasText:'已回复，详见'}).count(), 0);
      await tab('成员').click();
      await button('工位').click();
      assert.equal(await p.locator('nav .identity').filter({hasText: '样本核查'}).count(), 0);
      await p.locator('.right summary').filter({hasText:'临时 Worker'}).click();
      await p.locator('.seat').filter({ hasText: '样本核查' }).waitFor();
      await button('展开右栏').click();
      await shot('team');
      assert.match(await p.locator('.seat-scroll .seat').first().innerText(), /导出审批/);
      await button('还原右栏').click();
      // Switching conversations must not tear down the project roster, even for one frame.
      const workerList = await p.locator('.right .seat-scroll').elementHandle();
      const seat = (name: string) => p.locator('.right .seat').locator(`button[aria-description="打开 ${name} 的会话"]`);
      for (const name of ['Bob', 'Alice']) {
        await seat(name).click();
        await p.locator('main .who').filter({ hasText: name }).waitFor();
        await p.locator('.right .seat.active').filter({ hasText: name }).waitFor();
        assert.ok(await workerList!.evaluate((el) => el.isConnected && el.closest('details')?.open));
      }
      await button('组织结构').click();
      await p.locator('.organization [data-vertex]').first().waitFor();
      await p.waitForFunction(() => document.querySelector('aside')!.clientWidth === 330);
      await shot('org');
      await button('协作').click();
      const stars = p.locator('.orbit .space');
      await stars.locator('canvas[data-detail="portraits"]').waitFor();
      const execution = p.locator('.orbit-legend .execute');
      await execution.click();
      assert.equal(await execution.getAttribute('aria-pressed'), 'false');
      await execution.click();
      // The most recent event in this project is a mention, not a task.
      await p.locator('.record-note').filter({hasText:'routine-silent'}).waitFor();
      assert.equal(await p.locator('.record-rows > *').count(), 1);
      const taskTab = p.locator('.cosmos-records header button').filter({hasText:'任务'});
      await taskTab.click();
      await p.locator('.record-task').first().waitFor();
      assert.equal(await p.locator('.record-rows > *').count(), 1);
      await shot('orbit');
      const node = stars.getByRole('button', { name: 'Bob', exact: true });
      // The cruise is continuous; target the projected centre without waiting for a stationary frame.
      const initial=(await node.boundingBox())!;
      await p.mouse.click(initial.x+initial.width/2,initial.y+initial.height/2);
      await p.locator('.selected-peer').getByText('Bob').waitFor();
      // A new star has its own record filter. Pick Bob's tasks before switching chats.
      await taskTab.click();
      const bobTask = await p.locator('.record-task').innerText();
      const sky = await stars.locator('canvas').elementHandle();
      const scale = p.locator('.orbit .zoom-label');
      await stars.locator('canvas').press('Equal');
      await scale.filter({ hasText: '125%' }).waitFor();
      await p.locator('.selected-peer button[aria-label*="Bob"]').click();
      await p.locator('main .who').filter({ hasText: 'Bob' }).waitFor();
      await p.locator('nav .identity').filter({ hasText: 'Alice' }).first().click();
      await p.locator('main .who').filter({ hasText: 'Alice' }).waitFor();
      await p.locator('.record-task').first().waitFor();
      assert.equal(await p.locator('.record-task').innerText(), bobTask);
      assert.ok(await sky!.evaluate((el) => el.isConnected));
      await p.locator('.selected-peer').getByText('Bob').waitFor();
      assert.equal(await scale.innerText(), '125%');
      await stars.locator('canvas').press('Minus');
      await scale.filter({ hasText: '100%' }).waitFor();
      await button('展开右栏').click();
      await p.waitForFunction(() => document.querySelector('main')!.clientWidth === 0);
      await node.hover({force:true});
      const pos = (await node.boundingBox())!;
      await p.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
      await p.mouse.down();
      await p.mouse.move(pos.x + pos.width / 2 + 108, pos.y + pos.height / 2 + 50, { steps: 6 });
      // The springs start pulling Bob back as soon as we let go.
      await p.waitForFunction(
        (start) => document.querySelector('.orbit [aria-pressed="true"][data-vertex]')!.getBoundingClientRect().x > start + 90,
        pos.x,
        { timeout: 2000 },
      );
      await p.mouse.up();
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
        () => document.querySelector('.orbit canvas')?.getAttribute('data-detail') === 'stars',
      );
      assert.ok((await node.boundingBox())!.width >= 30, 'A distant star must still have a usable target');
      await node.hover({force:true});
      assert.equal(await node.locator('.vertex-name').evaluate((el) => getComputedStyle(el).opacity), '1');
      await shot('orbit-distant');
      await button('重置关系图').click();
      await button('还原右栏').click();
      await button('工位').click();
      cmd(sid,'control',{taskId,version:app.work.ledger.task(taskId).version,action:'accept',from:'panel'});
      const drawer = p.locator('.right .member-drawer');
      const workers = drawer.locator('.seat-scroll');
      if (!(await workers.isVisible())) await drawer.locator('summary').click();
      await workers.locator('.seat').filter({hasText:'导出审批'}).getByText('已归档',{exact:true}).waitFor();
      const filters = drawer.locator('.segments button');
      if (await filters.count()) {
        await filters.nth(1).click();
        await workers.locator('.seat').filter({hasText:'导出审批'}).waitFor({state:'hidden'});
        await filters.first().click();
        await workers.locator('.seat').filter({hasText:'导出审批'}).waitFor();
      }
      await button('协作').click();
      const archived = stars.locator('[data-vertex]').filter({ hasText: '导出审批' });
      await stars.locator('[data-vault]').first().waitFor();
      assert.equal(await archived.count(), 0);
      await button('缩小关系图').click();
      await p.locator('.zoom-label').filter({hasText:'80%'}).waitFor();
      const vault=(await stars.locator('[data-vault]').first().boundingBox())!;
      await p.mouse.click(vault.x+vault.width/2,vault.y+vault.height/2);
      await archived.waitFor();
      const strip = p.locator('.orbit-strip');
      assert.equal(await strip.locator('button').count(), 2);
      assert.ok(await strip.getByRole('button', { name: '归档目录' }).isVisible());
      assert.doesNotMatch(await strip.innerText(), /1\/1/);
      assert.ok(await node.isVisible());
      assert.equal(await p.locator('.zoom-label').innerText(),'80%');
      await button('收回当前环').click();
      await archived.waitFor({state:'detached'});
      assert.equal(await p.locator('.zoom-label').innerText(),'80%');
      const expandRecords = p.locator('.record-toggle[aria-expanded=false]');
      if (await expandRecords.count()) await expandRecords.click();
      await p.locator('.record-route button').filter({hasText:'导出审批'}).first().click();
      await archived.waitFor();
      assert.equal(await archived.getAttribute('aria-pressed'), 'true');
      await button('工位').click();
      await button('查看 Codex 模型与额度').click();
      await sheet.getByText('12.50').waitFor();
      await sheet.getByText('pro', {exact:true}).waitFor();
      await sheet.locator('.meter time[datetime]').first().waitFor();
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
      await p.locator('.phone-head .project-route').click();
      await p.locator('.right .panel-head').waitFor();
      await shot('mobile-panel');
      assert.ok((await p.locator('aside.right').boundingBox())!.width >= 380);
      await p.locator('.right .panel-caption').getByRole('button', {name:'返回',exact:true}).click();
      await p.locator('.right').waitFor({state:'hidden'});
      await p.keyboard.press('Control+b');
      await p.locator('.nav-bottom .palette-trigger').click();
      await button('星砚雅青').focus();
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
