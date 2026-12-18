const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.setDefaultTimeout(3500);
  const click = async (action) => {
    const scope = (await page.locator('#studio[open]').count())
      ? '#studio'
      : (await page.locator('#box[open]').count())
        ? '#box'
        : (await page.locator('#board').count())
          ? '#board'
          : '';
    await page
      .locator(scope + ' [data-do="' + action + '"]:visible')
      .first()
      .click();
  };
  const check = async (expr) => assert.ok(await page.evaluate(expr), expr);
  const fill = (name, text) => page.fill('dialog[open] [name=' + name + ']', text);
  const choose = (name, text) => page.selectOption('dialog[open] [name=' + name + ']', text);
  const save = () => page.click('#box form button[type=submit]');
  try {
    // Run the sandboxed srcdoc preview before Playwright installs its frame clock script.
    const url = pathToFileURL(path.join(__dirname, 'BotMeld.html')).href + '#chat=a';
    await page.goto(url);
    await page.fill('#send textarea', '保留我的草稿');
    await click('maximize');
    await check("maximized&&!$('#board')&&$('aside').offsetWidth===$('main').clientWidth");
    for (const name of ['共享板', '成员', '记忆', '文件']) {
      await click('tab ' + name);
      await check("!!$('aside.maximized')&&tab==='" + name + "'");
    }
    await click('file 2');
    const preview = page.frameLocator('iframe').locator('details');
    await preview.locator('summary').click();
    await click('maximize');
    await check("!maximized&&tab==='文件'&&$('#send textarea').value==='保留我的草稿'");
    assert.equal(await preview.getAttribute('open'), '');
    await click('maximize');
    await click('tab 共享板');
    await page.fill('#post textarea', '保留共享板草稿');
    await click('expand tasks');
    await page.keyboard.press('Escape');
    await check("!!$('aside.maximized')&&!$('#board')");
    await page.keyboard.press('Escape');
    await check("!maximized&&$('#post textarea').value==='保留共享板草稿'&&!$('#chat').inert");
    await click('go papers');
    await click('maximize');
    await check("tab==='定时'&&!!$('aside.maximized')");
    await click('go a');
    await check("!maximized&&!$('#chat').inert");
    console.log('整栏展开、跨标签保持、网页状态、独立任务看板与 Esc 还原通过');

    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 2000));
    await page.goto(url);
    const prompts = await page.evaluate(() =>
      [1, 3, 6, 12, 100].map((size) => {
        const team = structuredClone(designs[0]);
        for (let i = 2; i <= size; i++) team.members.push(seedMember(i, 'writer', '作者' + i, 'm1'));
        return TeamPlan.resolve(team, { name: '团队实验', path: 'research' }, engines)[0].instructions;
      }),
    );
    assert.equal(new Set(prompts).size, 1, '增员不应改变统筹者的启动指令');
    await click('create project');
    for (let i = 0; i < 10; i++) {
      await click('category ' + (i < 4 ? 0 : 1));
      await click('blueprint ' + i);
      await check("document.querySelectorAll('#map .tree-node').length===designs[" + i + '].members.length');
    }
    await click('blueprint 5');
    await fill('name', '研究');
    await fill('path', 'research/test');
    await click('memberPick m2');
    await fill('botName', '研究助手');
    await fill('specialty', '查阅历史文献');
    await fill('extra', '内部要求只给我');
    await click('petEdit');
    await click('petPick 3');
    await choose('item', '小花');
    await fill('petName', '苔藓熊');
    for (const state of ['idle', 'working', 'asking', 'paused', 'done']) {
      await click('pose ' + state);
      await check("!!$('#petStage .pet-" + state + "')");
    }
    await click('petSave');
    await click('petApply');
    await click('memberPick m3');
    await choose('parent', 'm2');
    await choose('relation', '与其协作');
    await check(
      "$('#promptText').textContent.includes('研究助手')&&!/查阅历史文献|内部要求只给我/.test($('#promptText').textContent)",
    );
    await click('advisors');
    await click('advisors');
    await check('editor.team.members.length===6');
    await fill('saveTitle', '我的实验室');
    await click('storeTemplate');
    await check('saved.teams.length===1');
    await page.reload();
    await click('create project');
    await click('category 2');
    await click('blueprint 10');
    await fill('name', '实验室');
    await fill('path', 'research/lab');
    await save();
    await check(
      "team().length===6&&current().lead&&team().every(m=>m.loadedInstructions.includes('agents('))",
    );
    await check("team().some(m=>m.pet.name==='苔藓熊'&&m.loadedInstructions.includes('内部要求只给我'))");
    await check('!/研究助手|内部要求只给我|查阅历史文献/.test(current().loadedInstructions)');
    await check(
      "agents(current(),'历史文献').length===1&&!JSON.stringify(agents(current())).includes('内部要求只给我')",
    );
    await click('newTask');
    await check("!document.querySelector('#newTask [name=target]').textContent.includes('幕僚')");
    await click('close');
    await click('tab 共享板');
    await click('council');
    await fill('text', '比较两组实验');
    await save();
    await check('project().rounds[0].opinions.length===3');
    await choose('choice0', '采纳');
    await choose('choice1', '不采纳');
    await choose('choice2', '保留异议');
    await fill('reply1', '已添加对照');
    await click('synthesize 0');
    await save();
    await check("project().rounds[1].previous===0&&project().rounds[1].text.includes('小样本')");
    for (let i = 0; i < 3; i++) await choose('choice' + i, '采纳');
    await click('finishRound 1');
    await click('proposalTask 1');
    await save();
    await check("tasks()[0].round==='1'&&project().rounds.length===2");
    console.log('团队模板、协作关系、形象、持久化、指令隔离及多轮评议通过');
    await page.reload();
    await click('go b');
    await click('tab 共享板');
    await click('subscriptions');
    await choose('b', '仅点名与依赖');
    await save();
    const before = await page.evaluate(() => [people.b.loadedInstructions, people.b.messages.length]);
    await click('go a');
    await click('newTask');
    await fill('name', '撰写报告');
    await choose('target', 'smart');
    await save();
    await check("tasks()[4].id===team().find(o=>o.preset==='writer').id");
    await click('back');
    await click('tab 成员');
    await click('inspect b');
    await click('teamView b');
    await check(
      "$('#memberResults').textContent.includes('小简')&&!people.b.loadedInstructions.includes('小简')",
    );
    await page.fill('#memberQuery', '写作');
    await click('queryMembers');
    await check("$('#matchCount').textContent==='1 人'&&$('#memberResults').textContent.includes('小简')");
    assert.deepEqual(
      await page.evaluate(() => [people.b.loadedInstructions, people.b.messages.length]),
      before,
    );
    await check(
      "tasks()[4].selection.includes('新增')&&people[tasks()[4].id].loadedInstructions.includes('交付给 · Alice')",
    );
    await click('close');
    await click('newTask');
    await fill('name', '撰写文章');
    await choose('target', 'smart');
    await save();
    await check(
      "tasks()[4].id===tasks()[5].id&&tasks()[5].selection.includes('复用')&&team().filter(o=>o.preset==='writer').length===1",
    );
    await click('back');
    await click('memberSettings');
    await click('role a');
    await click('petEdit');
    await click('petPick 4');
    await click('petApply');
    await save();
    await check("people.a.pet.kind==='fox'");
    await click('project dev');
    await click('go d');
    await check("!people.d.loadedInstructions.includes('小简')&&agents(people.d).length===0");
    await page.fill('#send textarea', '保留草稿');
    await click('audience');
    await click('audience');
    await check("scope==='当前成员'&&$('#send textarea').value==='保留草稿'");
    console.log('按需查询、增员、复用、项目隔离、编辑与切换通过');
    await page.reload();
    await click('tab 成员');
    await click('create bot');
    assert.equal(await page.locator('#create [name=parent]').isVisible(), false);
    await check("$('#parentHint').textContent.includes('Alice')");
    await fill('name', '五月');
    await save();
    const id = await page.evaluate(() => active);
    await check("unassigned(current())&&current().parent==='a'&&current().messages.length===0&&status(current())==='空闲'");
    await check(
      "project().board.at(-1).text.includes('待分工')&&agents(people.b, '五月')[0].access==='待分工'",
    );
    await click('go a');
    await click('newTask');
    await check("!$('#newTask').textContent.includes('五月')");
    await click('close');
    await click('tab 成员');
    await click('inspect b');
    await click('teamView b');
    await page.fill('#memberQuery', '待分工');
    await check(
      "$('#memberResults').textContent.includes('五月')&&$('#memberResults').textContent.includes('空闲')",
    );
    await click('role ' + id);
    await choose('template', 'Writer · 写作');
    await fill('specialty', '整理研究稿件');
    await fill('extra', '只给五月的私人说明');
    await save();
    await check("agents(people.b,'研究稿件')[0].access==='可派工'&&agents(people.b,'待分工').length===0");
    await check(
      "project().board.at(-1).text.includes('分工更新')&&!JSON.stringify(project().board).includes('私人说明')",
    );
    await check(
      "!people.b.loadedInstructions.includes('五月')&&!people.a.loadedInstructions.includes('五月')",
    );
    await click('newTask');
    await fill('name', '撰写报告');
    await save();
    assert.equal(await page.evaluate(() => tasks()[4].id), id);
    await check(
      "people[tasks()[4].id].loadedInstructions.includes('私人说明')&&agents(people.b,'五月')[0].access==='可排队'",
    );
    await check('project().board.filter(e=>e.member).length===2');
    await page.reload();
    await click('create project');
    await fill('name', '自由组合');
    await fill('path', 'research/free');
    await click('memberAdd');
    await fill('botName', '六月');
    await save();
    await check(
      "agents(current(),'六月')[0].access==='待分工'&&!current().loadedInstructions.includes('六月')",
    );
    await check('TeamPlan.resolve(teamSnapshot(project()),contextOf(project()),engines).some(unassigned)');
    await click('tab 成员');
    await click('teamView ' + (await page.evaluate(() => active)));
    await page.fill('#memberQuery', '不存在的名字');
    await check("$('#memberResults').textContent.includes('没有匹配')");
    await page.fill('#memberQuery', '六月');
    await click('role ' + (await page.evaluate(() => agents(current(), '六月')[0].id)));
    await choose('template', 'Writer · 写作');
    await choose('grant', '仅查看');
    await save();
    await click('newTask');
    await fill('name', '撰写文章');
    await save();
    await check("!!$('#newTask')&&!!$('.inline-error')&&team().length===2&&tasks().length===0");
    console.log('无发言新成员、待分工、分配职责、按专长复用及模板往返通过');
    await page.reload();
    await check(`!$('#tree [data-do="go check"]') && $('#tree [data-do="go a"] .request-count').textContent==='2'`);
    await click('go check');
    await page.fill('#send textarea', '置顶时保留草稿');
    await click('pin');
    await check(`$('[data-do=pin]').getAttribute('aria-pressed')==='true' &&
      $('#tree .sub .sub button').dataset.do==='go check' && $('#tree [data-do="go check"] .pin-mark')`);
    await click('pin');
    await check(`$('[data-do=pin]').getAttribute('aria-pressed')==='false' &&
      !$('#tree [data-do="go check"] .pin-mark') && $('#send textarea').value==='置顶时保留草稿'`);
    await click('go b');
    await check(`!$('#tree [data-do="go check"]') && $('#tree [data-do="go a"] .request-count').textContent==='2'`);
    await click('tab 成员');
    await click('create worker');
    await check("!$('.member-advanced').open && $('#parentHint').textContent.includes('Bob')");
    await fill('name', '独立核对');
    await fill('role', '核对');
    await save();
    const worker = await page.evaluate(() => active);
    await check("current().owner==='b' && current().parent==='b'");
    await click('pin');
    await click('go b');
    await check(`!$('#tree [data-do="go ${worker}"]')`);
    await click('tab 成员');
    await click('inspect ' + worker);
    await click('pin ' + worker);
    await check(`!!$('#tree [data-do="go ${worker}"] .pin-mark')`);
    await click('archive ' + worker);
    await check(`people.${worker}.archived&&!people.${worker}.pin&&!$('#tree [data-do="go ${worker}"]')`);
    await click('archive ' + worker);
    await check(`!people.${worker}.archived&&!people.${worker}.pin`);
    console.log('置顶排序、待处理汇总、取消置顶、归档与唤醒通过');
    await page.setViewportSize({ width: 390, height: 840 });
    await page.reload();
    for (const [id, pct] of [['a', '84%'], ['c', '58%'], ['b', '72%']]) {
      await page.evaluate((id) => go(id), id);
      await check(`$('.engine .quota-value').innerText==='${pct}'&&$('.engine').scrollWidth<=$('.engine').clientWidth+1`);
    }
    await click('profile');
    await check(`[...$('#profile [name=engine]').options].every(el=>el.text.includes(quotaLabel(el.value)))`);
    await click('close');
    await page.evaluate(() => handle('simulate'));
    await check("$('.engine .quota-value').innerText==='0%'");
    await click('close');
    await page.evaluate(() => handle('engineInfo'));
    assert.deepEqual(await page.locator('#box .quota-value').allTextContents(), ['剩余 0%', '剩余 84%', '剩余 58%']);
    await click('quota');
    await click('recover');
    await check("$('.engine .quota-value').innerText==='72%'");
    console.log('三引擎余量、窄屏、耗尽隔离和恢复通过');
    await page.setViewportSize({ width: 1440, height: 900 });
    const tick = () => page.evaluate(() => { for (let n = 0; n < 6; n++) tickTasks(); });
    const assign = async (name, target = 'smart') => {
      await click('newTask');
      await fill('name', name);
      await choose('target', target);
      await save();
    };
    await page.reload();
    await assign('归并样本', 'auto');
    await check("!people.new1.pin&&!$('#tree [data-do=\"go new1\"]')");
    await page.evaluate(()=>handle('fold a'));
    await check("!!$('#tree [data-do=\"go new1\"]')");
    await page.evaluate(()=>handle('fold a'));
    await check("!$('#tree [data-do=\"go new1\"]') && tasks()[4].state==='执行中'");
    await tick();
    await check("tasks()[4].state==='待审阅'&&!people.new1.archived");
    await click('taskAct accept');
    await check("people.new1.archived&&!agents(people.a).some(x=>x.id==='new1')&&!$('#tree [data-do=\"go new1\"]')");
    const report = await page.evaluate(() => project().files[tasks()[4].file]);
    await click('taskAct follow');
    await check("people.new1.archived&&$('#newTask').elements.target.value==='new1'");
    await fill('name', '补充对照组');
    await save();
    await check("!people.new1.archived&&tasks()[5].id==='new1'&&tasks()[5].previous===4&&people.new1.loadedInstructions.includes('T-5-v1.md')");
    await tick();
    await click('taskAct accept');
    assert.deepEqual(await page.evaluate(() => project().files[tasks()[4].file]), report);
    await assign('归并样本');
    await check("tasks()[6].id==='new1'&&tasks()[6].previous===4&&tasks()[6].selection.includes('唤醒')");
    await click('pin new1');
    await tick();
    await click('taskAct accept');
    await check('people.new1.pin&&!people.new1.archived');
    await click('pin new1');
    await assign('任务甲', 'new1');
    await assign('任务乙', 'new1');
    await tick();
    await click('task 7');
    await click('taskAct accept');
    await check("!people.new1.archived&&tasks()[8].state==='执行中'");
    await tick();
    await click('task 8');
    await click('taskAct accept');
    await check('people.new1.archived');
    await click('back');
    await click('tab 成员');
    await page.click('.worker-archive summary');
    await click('go new1');
    await check("people.new1.archived&&!!$('.worker-history')");
    await page.fill('#send textarea', '请说明一下这次归并');
    await page.click('#send button.primary');
    await check("!people.new1.archived&&people.new1.messages.some(m=>m.task===4)");
    console.log('验收归档、主动接续、同名复用、置顶保护、并行派工、查阅及发消息唤醒通过');

    await page.reload();
    await assign('核对附录', 'auto');
    await tick();
    await page.evaluate(() => { people.new1.queue = [{ me: true, text: '还有一个问题' }]; });
    await click('taskAct accept');
    await check('!people.new1.archived&&people.new1.archiveAfter===4');
    await page.clock.runFor(4200);
    await check('people.new1.archived&&!people.new1.queue.length&&!people.new1.jobs.length');
    await click('back');
    await click('tab 共享板');
    const post = async (type) => {
      await page.selectOption('#post [name=type]', type);
      await page.fill('#post textarea', '检查唤醒范围');
      await page.click('#post button.primary');
    };
    await post('普通消息');
    await check('people.new1.archived');
    await post('@执行员 5');
    await check('!people.new1.archived');
    console.log('消息排队延后归档、普通消息不唤醒和共享板点名唤醒通过');
    await page.reload();
    await click('create global');
    await check("!$('#create [name=parent]') && !$('.member-advanced').open");
    await fill('name', '速记');
    await save();
    await check("!current().p && !current().parent && !current().owner");
    await click('go a');
    await click('tab 成员');
    await click('create worker');
    await fill('name', '交叉审查');
    await choose('engine', 'Claude Code');
    await choose('model', 'Opus');
    await page.click('.member-advanced > summary');
    await choose('parent', 'c');
    await check("$('#parentHint').textContent.includes('Clara')");
    await fill('extra', '提交英文版');
    await save();
    await check("current().owner==='c' && current().model==='Opus' && current().loadedInstructions.includes('提交英文版')");
    const cross = await page.evaluate(() => active);
    await click('tab 成员');
    await check(`!!$('[data-do="inspect c"]').parentElement.querySelector('[data-do="inspect ${cross}"]')`);
    await click('teamMode activity');
    await check(`!$('[data-do="peer ${cross}"]')`);
    await click('go b');
    await click('newTask');
    await fill('name', '跨组核查');
    await choose('from', 'b');
    await choose('target', cross);
    await save();
    await click('back');
    await click('tab 成员');
    await check(`!!$('#network [data-from=b][data-to="${cross}"]') && people.${cross}.owner==='c'`);
    await click('teamMode org');
    await check(`!!$('[data-do="inspect c"]').parentElement.querySelector('[data-do="inspect ${cross}"]')`);
    console.log('全局独立、默认归属、高级设置、跨组派工与组织结构分离通过');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
