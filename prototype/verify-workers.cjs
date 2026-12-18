const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');

async function exercise(browser, width) {
  const page = await browser.newPage({
    viewport: {width, height: 844}, hasTouch: width < 768, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(3500);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.goto(pathToFileURL(join(__dirname, 'BotMeld.html')).href + '#chat=a');
  const check = async expr => assert.ok(await page.evaluate(expr), expr);
  const act = action => page.evaluate(a => handle(a), action);
  const tap = async action => {
    if (width < 760 && ['menu','panel','demo','memberSettings'].includes(action) && !await page.locator('[data-do="'+action+'"]:visible').count())
      await page.click('#chat [data-do=chatMore]');
    return page.locator('[data-do="'+action+'"]:visible').last().click();
  };
  const send = async (text, ms=1500) => {
    await page.fill('#send textarea', text);
    await page.press('#send textarea', 'Enter');
    await page.clock.runFor(ms);
  };
  const fit = () => check("[...document.querySelectorAll('#pane,.desk-item,#tree,.worker-row,dialog[open],#flow')].every(x=>x.scrollWidth<=x.clientWidth+2)");
  const finish = () => page.evaluate(()=>{for (let n=0;n<24;n++) tickTasks()});
  const openTree = async () => {
    if (!(await page.locator('#tree .brand').isVisible()) || await page.locator('#tree').evaluate(el=>el.getBoundingClientRect().right<50))
      await tap('menu');
  };

  await check("!$('#tree .worker-list') && $('#tree [data-do=\"go a\"] .request-count').textContent==='2'");
  await act('fold b');
  await check("$('#tree [data-do=\"go clean\"] .worker-orb').dataset.tool==='wrench' && $('#tree [data-do=\"go check\"] .worker-orb').dataset.tool==='lens'");
  await check("petOf(people.check)===petOf(people.b) && !$('#tree [data-do=\"go b\"] .worker-orb')");
  await act('role check');
  await page.selectOption('#memberForm select[name=tool]','brush');
  await tap('petEdit');
  await tap('petPick 2');
  await tap('petApply');
  await page.click('#box .builder-footer [type=submit]');
  await check("petOf(people.check).kind==='bunny' && toolFor(people.check)==='brush'");
  await act('role check');
  await tap('inheritPet');
  await page.click('#box .builder-footer [type=submit]');
  await check("petOf(people.check)===petOf(people.b) && toolFor(people.check)==='brush'");
  await act('role b');
  await tap('petEdit');
  await tap('petPick 4');
  await tap('petApply');
  await page.click('#box .builder-footer [type=submit]');
  await check("petOf(people.check).kind==='fox' && petOf(people.clean).kind==='fox'");
  await page.reload();

  await tap('demo');
  await tap('workDemo');
  await page.press('#send textarea','Enter');
  await page.clock.runFor(1500);
  await check("tasks().length===2 && tasks().every(t=>t.state==='执行中') && $('#flow .delegation')");
  await check("!$('#tree .global-row + .worker-list') && $('#tree .global-row [data-do=\"workDesk papers\"]')");
  await openTree();
  await tap('fold papers');
  await check("$('#tree .global-row + .worker-list').querySelectorAll('.worker-row').length===2");
  await fit();
  await tap('fold papers');
  await tap('workDesk papers');
  await check("$('#pane [data-work-desk]').querySelectorAll('time').length===2");
  await fit();
  await page.click('#pane [data-do="task 0"]');
  await check("$('#privateTask').innerText.includes('查看 Worker') && $('#privateTask').textContent.includes('只读示例')");
  await fit();
  await page.click('#privateTask .pin-toggle');
  await check("people[tasks()[0].id].pin && $('#tree .global-row + .worker-list .pin-mark')");
  await page.click('#privateTask .pin-toggle');
  await check("!people[tasks()[0].id].pin && !$('#tree .global-row + .worker-list')");
  await tap('taskAct togglePause');
  await check("tasks()[0].userPaused && !tasks()[1].userPaused");
  await tap('taskAct togglePause');
  await page.click('#box [data-do=close]');
  if (width<1080) await page.click('aside [data-do=panel]');
  await send('第二个任务先停一下');
  await send('文献调研只看顶会');
  await send('在吗');
  await check("tasks()[1].userPaused && !tasks()[0].userPaused && tasks()[0].instruction.includes('顶会') && !tasks()[1].instruction");
  await check("current().messages.at(-1).text.includes('我在') && !$('#send [data-do=stop]')");
  await fit();
  await send('让我直接和那个审稿人聊聊');
  await page.locator('#flow .delegation .work-owner').last().click();
  await check("current().id===tasks()[1].id && $('#tree [data-do=\"go '+active+'\"]')");
  await send('请补充置信区间',2400);
  await page.click('.work-context .work-owner');
  await check("active==='papers' && tasks()[1].instruction.includes('置信区间')");
  await send('恢复 T-2');
  await finish();
  await check("tasks().every(t=>t.state==='已完成' && people[t.id].archived) && current().files[tasks()[1].file][2].includes('置信区间')");
  await send('复审 T-2 的修订稿');
  await check("tasks().length===3 && tasks()[2].id===tasks()[1].id && !people[tasks()[2].id].archived");
  await finish();
  await check("workItems(current()).length===3 && !$('#tree .global-row + .worker-list')");

  if (width===1440) {
    await page.reload();
    await act('go papers');
    await send('请在睡眠与记忆项目审阅论文 A');
    await check("projects.sleep.tasks.length===4 && !current().tasks && current().messages.at(-1).cross==='accessDesk'");
    await page.evaluate(()=>{current().access.sleep.delegate=true});
    await send('请在睡眠与记忆项目审阅论文 A');
    await act('workDesk papers');
    await check("projects.sleep.tasks.length===5 && !current().tasks && $('#pane [data-do=\"projectWork sleep 4\"]')");
    await tap('projectWork sleep 4');
    await check("current().p==='sleep' && taskId===4");
    await act('go papers');
    await page.evaluate(()=>{delete current().access.sleep;render()});
    await finish();
    await check("!workItems(current()).length && !current().messages.at(-1).text.includes('已交回')");
    await act('go money');
    await send('请论文助手审阅论文 B');
    await check("!current().tasks && workItems(current()).length===1 && people.papers.tasks[0].requester==='money'");
    await finish();
    await check("current().messages.at(-1).desk && !current().files?.length");
    await act('go papers');
    await send('帮我做文献调研，再审阅论文 C');
    await send('暂停任务');
    await check("!tasks().some(t=>t.userPaused) && current().messages.at(-1).text.includes('任务编号')");
    await send('暂停 T-2 还是 T-3');
    await check("!tasks().some(t=>t.userPaused) && current().messages.at(-1).desk");
    await send('把 T-3 交给 Codex 再独立检查一次');
    await check("tasks()[3].independentOf===2 && tasks()[3].id!==tasks()[2].id && people[tasks()[3].id].engine==='Codex'");
    await check("!tasks()[1].assignment.includes('论文 C') && !tasks()[2].assignment.includes('文献调研')");
  }
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(width,'小球、继承、工具、默认收起、任务面板、直接干预与复用通过');
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
  try { for (const width of [1440,390,768,320]) await exercise(browser,width); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
