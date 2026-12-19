const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const assert = require('node:assert/strict');
  page.on('pageerror', (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.setDefaultTimeout(3500);
  try {
    const url = pathToFileURL(path.join(__dirname, 'BotMeld.html')).href + '#chat=a';
    const preview = await browser.newPage({
      viewport: { width: 390, height: 844 },
      javaScriptEnabled: false,
    });
    await preview.goto(url);
    assert.ok(await preview.locator('#read-only-preview').isVisible());
    assert.match(await preview.locator('body').innerText(), /昨晚的数据跑完了吗/);
    await preview.close();
    await page.goto(url);
    assert.equal(await page.locator('#read-only-preview').count(), 0);
    // Original workstation and preview paths, using real time.
    {
      const c = async (key) =>
          page
            .locator(
              ((await page.locator('#board .tabs [data-do="' + key + '"]').count()) ? '#board .tabs ' : '') +
                '[data-do="' +
                key +
                '"]:visible',
            )
            .first()
            .click(),
        check = async (expr) => {
          if (!(await page.evaluate(expr))) throw Error(expr);
        },
        s = async (id) => page.locator('#' + id + ' button[type=submit]').click();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.reload();
      await page.locator('#send textarea').fill('测试保留');
      await c('expand tasks');
      await c('expand decisions');
      await c('expand handoffs');
      await c('expand raw');
      await page.keyboard.press('Escape');
      await check("!$('#board')&&$('#send textarea').value==='测试保留'");
      await page.click('#scope');
      await page.locator('#send button.primary').click();
      await s('decision');
      await check('decisions().length===2');
      await c('go check');
      await page.check('#ask-card input[value="0"]');
      await page.click('#ask-card .primary');
      await check('waiting().length===0');
      await c('go a');
      await c('approve yes');
      await check('project().files.some(f=>f[0]==="reports/clean.csv")');
      await c('tab 成员');
      await c('create worker');
      await page.fill('[name=name]', '研究');
      await page.fill('[name=role]', '辅助');
      await s('create');
      await check('current().owner==="a"');
      await c('openBoard sleep');
      await c('newTask');
      await page.fill('[name=name]', '校对');
      await s('newTask');
      await check('tasks().length===5');
      await c('notes');
      await page.fill('#note textarea', '想法');
      await s('note');
      const dl = page.waitForEvent('download');
      await c('export');
      console.log((await dl).suggestedFilename());
      await c('close');
      await c('back');
      await c('go papers');
      await c('routine');
      await page.fill('#routine [name=text]', '论文');
      await s('routine');
      await c('test 2');
      await check('routines.length===3');
      await c('tab 记忆');
      await c('remember bot');
      await page.fill('#remember input', '全文');
      await s('remember');
      await check('current().mem.length===2');
      await c('temp');
      await page.selectOption('#temp [name=engine]', 'Antigravity');
      await s('temp');
      await check('current().model==="Gemini Pro"');
      await page.fill('#send textarea', 'hi');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(2250);
      await check("current().messages.length===2&&current().messages.at(-1).text.includes('模拟')");
      await c('create project');
      await page.fill('#create [name=name]', '测试');
      await page.fill('#create [name=path]', 'demo');
      await s('create');
      await check('current().lead&&project().name==="测试"');
      await c('demo');
      await c('simulate');
      await c('recover');
      await c('close');
      await c('demo');
      await c('network');
      await check('!online');
      await c('server');
      await c('network');
      await check('online');
      await page.reload();
      await check('notes.length===1');
      console.log('对话、执行、审批、定时、笔记和断线通过');
    }
    {
      const click = async (key) =>
          page
            .locator('[data-do="' + key + '"]:visible')
            .first()
            .click(),
        verify = async (expr) => {
          if (!(await page.evaluate(expr))) throw Error(expr);
        };
      page.on('console', (m) => {
        if (m.type() === 'error') console.log('ERROR', m.text().slice(0, 95));
      });
      for (const width of [1440, 1000, 768, 390]) {
        await page.setViewportSize({ width, height: width === 1440 ? 900 : 700 });
        await page.reload();
        const field = page.locator('#send textarea');
        const height = () => field.evaluate((el) => el.clientHeight);
        await field.fill('第一行');
        const one = await height();
        await field.press('Shift+Enter');
        assert.ok((await height()) > one);
        await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
        assert.equal(await field.inputValue(), '第一行\n');
        await field.fill('连续输入自动折行'.repeat(60));
        const cap = await height();
        await field.fill('一行\n'.repeat(25));
        assert.ok(cap > one && (await height()) === cap);
        await verify(`$('#send textarea').scrollHeight > $('#send textarea').clientHeight &&
          $('#send textarea').clientHeight <= innerHeight * 0.30 + 1`);
        await page.evaluate(() => { go('b'); go('a'); });
        assert.equal(await height(), cap);
        await field.fill('');
        assert.equal(await height(), one);
        await page.evaluate(() => handle('tab 共享板'));
        await page.fill('#post textarea', '共享板\n'.repeat(20));
        await verify("$('#post textarea').clientHeight > 100 && $('#post textarea').scrollHeight > $('#post textarea').clientHeight");
        await page.reload();
        await click('profile');
        await page.selectOption('#profile [name=engine]', 'Codex');
        await page.selectOption('#profile [name=model]', 'GPT · 快速');
        await page.click('#profile button.primary');
        await verify('current().engine==="Codex"&&current().model==="GPT · 快速"');
        if (width < 760) await click('phoneTools');
        await click('files');
        await click('file 2');
        await page.frameLocator('iframe').locator('meter').waitFor();
        await verify(`$('aside header').offsetHeight <= 50 &&
          $('#pane iframe').clientHeight > $('aside').clientHeight * 0.75 &&
          $('#pane iframe').clientWidth >= $('#pane').clientWidth - 1`);
        await verify(`(() => {
          const rect = $('#pane iframe').getBoundingClientRect();
          return document.elementFromPoint(rect.x + 24, rect.bottom - 10) === $('#pane iframe');
        })()`);
        await page.click('aside [data-do=files]');
        await page.click('aside [data-do="file 0"]');
        await verify('!!$("article h1")');
        await click('source');
        await verify('!!$("#pane pre")');
        await page.click('aside [data-do="file 2"]');
        await click('zoom');
        if (width < 760) await page.click('aside [data-do=panel]');
        const appearance = async () => {
          if (width < 760) await click('chatMore');
          await click('theme');
        };
        for (const k of ['warm dark', 'warm light', 'mist dark', 'mist light']) {
          await appearance();
          await click('palette ' + k);
          await verify('document.body.scrollWidth<=innerWidth');
        }
        await appearance();
        await click('scale 18');
        await verify("getComputedStyle($('.msg')).fontSize==='18px'");
        if (width < 760) {
          await click('chatMore');
          await click('panel');
          await page.locator('aside').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
        }
        assert.deepEqual(
          await page.evaluate(() =>
            [...document.querySelectorAll('#chat,main,#top,aside,#flow,.compose,#pane,#chat>header')]
              .filter((e) => e.scrollWidth > e.clientWidth + 2)
              .map((e) => e.id || e.tagName),
          ),
          [],
        );
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    const items = await page.evaluate(() => checks.map((c) => c.id));
    const source = require('node:fs').readFileSync(path.join(__dirname, 'BotMeld.html'), 'utf8');
    const plan = require('node:fs').readFileSync(path.join(__dirname, '../shared/team-plan.cjs'), 'utf8');
    assert.ok(source.includes('// BEGIN shared/team-plan.cjs\n' + plan + '// END shared/team-plan.cjs'));
    const doc = require('node:fs').readFileSync(path.join(__dirname, 'requirements.md'), 'utf8');
    const rows = [...doc.matchAll(/^\| ([A-O]\d+) \| (.*?) \| (.*?) \| (.*?) \|$/gm)].map((m) => m.slice(1));
    assert.deepEqual(await page.evaluate(() => checks.map((x) => [x.id, x.title, x.path, x.tip])), rows);
    assert.equal(new Set(items).size, items.length);
    if (process.argv.includes('--all')) await page.emulateMedia({reducedMotion:'reduce'});
    if (process.argv.includes('--all'))
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 850 });
        for (const id of items) {
          await page.reload();
          if (width < 760) await page.click('#chat [data-do=chatMore]');
          await page.locator('[data-do=demo]:visible').last().click();
          await page.click('[data-do=checklist]');
          await page.click('[data-do="reviewGo ' + id + '"]');
          const bad = await page.evaluate(() =>
            [...document.querySelectorAll('dialog[open], #board,.compose, #chat>header, #pane, #flow,.stack')]
              .filter((e) => e.scrollWidth > e.clientWidth + 3)
              .map((e) => [e.id || e.tagName, e.clientWidth, e.scrollWidth]),
          );
          assert.deepEqual(bad, [], id + ' @ ' + width);
          if (errors.length) throw Error(id);
        }
        console.log(width, '打开全部', items.length, '项');
      }
    // Freeze the demo clock so intermediate task steps and failover are deterministic.

    const check = async (expr) => assert.ok(await page.evaluate(expr), expr);
    const click = async (action, scope = '') => {
      if (!scope)
        scope = (await page.locator('dialog[open]').count())
          ? 'dialog'
          : (await page.locator('#board').count())
            ? '#board'
            : '';
      await page
        .locator(scope + ' [data-do="' + action + '"]:visible')
        .first()
        .click();
    };
    const fill = (name, text) => page.fill('dialog [name=' + name + ']', text);
    const choose = (name, text) => page.selectOption('dialog [name=' + name + ']', text);
    const save = () => page.click('dialog form button[type=submit]');
    const tick = async (times) =>
      page.evaluate((n) => {
        for (let i = 0; i < n; i++) tickTasks();
      }, times);
    const task = async (name, scenario, target, dep) => {
      await click('newTask');
      await fill('name', name);
      if (scenario) await choose('scenario', scenario);
      if (target) await choose('target', target);
      if (dep !== undefined) await choose('dep', String(dep));
      await save();
    };
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.reload();
    await task('核对结果');
    await check("tasks()[4].state==='执行中'&&tasks()[4].from==='a'");
    await tick(1);
    await click('go new1');
    await page.click('#flow .log summary');
    await tick(3);
    await check("$('#flow .log').open&&$('#flow pre').textContent.includes('1/2')");
    await click('run');
    await tick(2);
    await check('tasks()[4].step===4');
    await click('run');
    await tick(2);
    await check("tasks()[4].state==='待审阅'&&people.a.messages.at(-1).text.includes('93.75%')");
    await click('task 4');
    await click('taskAct revise');
    await fill('text', '补充复核');
    await save();
    await tick(6);
    await check("tasks()[4].version===2&&project().files.filter(f=>f[0].includes('T-5-')).length===2");
    await click('taskAct accept');
    await task('依赖已经完成的任务', '首次测试失败', 'new1', 4);
    await tick(5);
    await check("tasks()[5].state==='测试失败'&&$('#board pre').textContent.includes('exit 1')");
    await click('taskAct retry');
    await tick(6);
    await click('taskAct accept');
    await task('中断验证', '执行中断，结果待核对', 'new1');
    await tick(7);
    await check("tasks()[6].state==='待核对'&&tasks()[6].version===1");
    await click('taskAct verify');
    await tick(1);
    await check("tasks()[6].state==='待审阅'&&tasks()[6].version===1");
    await click('taskAct accept');
    await task('协作', '正常提交', 'pool', 0);
    await click('taskAct claim');
    await choose('target', 'new1');
    await save();
    await check("tasks()[7].state==='等待依赖'");
    await click('task 0');
    await click('approve yes');
    await check("tasks()[7].state==='执行中'&&tasks()[2].state==='等待依赖'");
    await click('back');
    await click('fold b');
    await click('go check');
    await page.check('#ask-card input[value="1"]');
    await page.click('#ask-card .primary');
    await check("tasks()[1].state==='等待补录' && tasks()[2].state==='等待依赖'");
    await click('askSupplement');
    await check("tasks()[2].state==='执行中'");
    await click('server');
    await click('network');
    await tick(7);
    await click('server');
    await click('network');
    await check("tasks()[2].state==='待审阅'&&tasks()[7].state==='待审阅'");
    console.log('派工、分段命令、暂停、审阅、失败、中断、依赖、断线补齐通过');
    await page.reload();
    await click('tab 记忆');
    await click('remember project');
    await fill('text', '授权条目');
    await choose('visibility', '授权检索可见');
    await save();
    await click('dream');
    await save();
    await check('project().mem.length===3');
    await click('go papers');
    await click('tab 记忆');
    await click('retrieve');
    await page.click('#box [data-do^=useMemory]');
    await check('current().draft.includes("授权条目")');
    await click('go a');
    await click('tab 总览');
    await click('goals');
    await save();
    await click('goalStep stuck');
    await check('project().goal.state.includes("无进展")');
    await click('close');
    await click('projectInfo');
    await click('gitStep');
    await click('gitStep');
    await check('project().isolated');
    await click('close');
    await click('tab 共享板');
    await click('subscriptions');
    await choose('c', '始终订阅');
    await save();
    await click('tab 共享板');
    await page.fill('#post textarea', '群聊测试');
    await page.click('#post button.primary');
    await check('people.c.messages.some(m=>m.text.includes("群聊测试"))');
    await click('go b');
    await click('profile');
    await choose('policy', '等我决定');
    await save();
    await click('demo');
    await click('simulate');
    await click('recover');
    await check('people.b.hold===true');
    await click('release b');
    await click('close');
    await check('!blocked(people.b)');
    await click('server');
    await click('device Android');
    await click('invite Android');
    await choose('issue', '邀请过期');
    await save();
    await click('invite Android');
    await save();
    await click('pair');
    await click('perspective Android');
    await click('approve yes');
    await click('server');
    await click('perspective Windows');
    await click('inbox');
    await check('$("#box").textContent.includes("已批准 · Android")');
    console.log('记忆、目标、Git、订阅、手动额度恢复、配对和跨视角审批通过');

    await page.reload();
    await click('newTask');
    await fill('name', '自主审阅');
    await choose('review', '自动返工一次再验收');
    await save();
    await click('taskAct replay');
    await tick(13);
    await check("tasks().length===5&&tasks()[4].state==='已完成'&&tasks()[4].version===2");
    await click('back');
    await click('tab 成员');
    await click('roles');
    await click('role b');
    await choose('grant', '仅查看');
    await save();
    await task('授权验证', '正常提交', 'b');
    await check("tasks()[5].state==='权限受阻'");
    await click('role b');
    await choose('grant', '写入前询问');
    await save();
    await click('taskAct allow');
    await check("tasks()[5].state==='执行中'");
    await click('back');
    await click('settings');
    await page.check('dialog [name=fallback]');
    await page.check('dialog [name=switchBack]');
    await save();
    await click('demo');
    await click('simulate');
    await check("people.b.engine==='Codex'&&blocked(people.b)&&people.money.engine==='Claude Code'");
    await click('recover');
    await check("people.money.engine==='Codex'&&!blocked(people.b)");
    await click('close');
    await tick(6);
    await check("tasks()[5].state==='待审阅'");
    await page.reload();
    await click('newTask');
    await fill('name', '跨引擎报告');
    await choose('target', 'c');
    await choose('reviewer', 'b');
    await save();
    await click('back');
    await click('demo');
    await click('simulate');
    await click('close');
    await tick(6);
    await check("tasks()[4].state==='等审阅人恢复'&&!people.b.messages.at(-1).file");
    await click('demo');
    await click('recover');
    await click('close');
    await check("tasks()[4].state==='待审阅'&&people.b.messages.at(-1).file===tasks()[4].file");
    await page.reload();
    await click('go b');
    await click('memberSettings');
    await click('run');
    await page.click('#scope');
    await page.fill('#send textarea', '后续全部采用指标 B');
    await page.click('#send button.primary');
    await save();
    await check("ack(decisions().at(-1),'b')==='待处理'&&decisions().at(-1).source.includes('Bob')");
    await click('run');
    await click('memberSettings');
    await click('run');
    await check("ack(decisions().at(-1),'b')==='已采用'");
    await click('demo');
    await click('checklist');
    await page.check('[data-review=A1]');
    await click('reviewGo A1');
    await click('notes');
    await page.fill('#note textarea', '临时聊天建议');
    await save();
    await page.reload();
    await check("reviewed.has('A1')&&notes.at(-1).where.includes('A1')");
    console.log('自动返工、重放、授权、备用引擎、延后读取、回执与审阅进度通过');

    await click('server');
    await click('network');
    await click('server');
    await click('pushDemo');
    await check('!online && $("#box").textContent.includes("暂不可达")');
    await click('followPush a');
    await check('online && active==="a" && !!$("#ask-card")');
    await page.reload();
    await click('create project');
    await fill('name', '新建项目回归');
    await fill('path', 'samples/test');
    await choose('engine', 'Codex');
    await save();
    await task('同引擎独立会话');
    await tick(6);
    await check(
      "tasks().length===1&&tasks()[0].state==='待审阅'&&current().messages.at(-1).file===tasks()[0].file",
    );
    await click('taskAct accept');
    await click('back');
    await click('tab 成员');
    await click('create bot');
    await fill('name', '独立审阅');
    await choose('template', 'Reviser · 独立审阅');
    await save();
    await check("current().engine==='Antigravity'");
    await click('tab 成员');
    await click('roles');
    await click('coordinator ' + (await page.evaluate(() => active)));
    await check('lead(project())===current() && team().filter(o=>o.lead).length===1');
    console.log('断线提醒、从零建项目、同引擎委派、角色模板和协调者变更通过');
    if (errors.length) throw Error(errors.join('\n'));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
