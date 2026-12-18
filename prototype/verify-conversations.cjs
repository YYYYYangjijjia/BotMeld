const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function exercise(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 844 }, hasTouch: width < 600, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(3200);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  await page.goto(pathToFileURL(path.join(__dirname, 'BotMeld.html')).href + '#chat=a');
  const check = async expr => assert.ok(await page.evaluate(expr), expr);
  const tick = ms => page.clock.runFor(ms);
  const click = async action => {
    if (width < 760 && ['menu','panel','demo','memberSettings'].includes(action) && !await page.locator('[data-do="'+action+'"]:visible').count())
      await page.click('#chat [data-do=chatMore]');
    return page.locator('[data-do="' + action + '"]:visible').last().click();
  };
  const send = async text => {
    if (text) await page.fill('#send textarea', text);
    await page.press('#send textarea', 'Enter');
    await check("!box.open && document.activeElement===$('#send textarea') && !current().draft");
    await check("$('#send .primary').type==='submit' && $('#send .primary').ariaLabel==='发送' && !$('#send [data-do=enqueue]')");
  };
  const fit = () => check("[...document.querySelectorAll('#flow,#send,.work-context,.bot-speech,.my-turn,.delegation')].every(el=>el.scrollWidth<=el.clientWidth+2)");
  await check("$('#flow.bot-flow .day time') && $('#flow .bot-speech') && !$('#flow .msg > .flex > .companion')");
  await send('在吗');
  await send('我想再对一下数据');
  await tick(2600);
  await check("!current().jobs.length && !$('#flow .writing')");
  await check("current().messages.at(-1).text.includes('补充') && current().messages.at(-2).me");
  await check("document.querySelectorAll('#flow .my-turn').length===3 && !$('#flow .bot-speech:empty')");
  if (!await page.locator('#tree [data-do="go papers"]').isVisible()) await click('menu');
  await click('go papers');
  await check("$('#chat-msg-0 .bot-speech').children.length===2 && current().messages.length===1");
  await click('quote 0');
  await check("current().quoted===0 && $('#send .message-reference').textContent.includes('缺失值')");
  await click('unquote chat');
  await page.evaluate(() => {
    const o=current();
    o.messages.push({text:'早上的提醒', ...stamp(Date.now()-7*60000)});
    o.messages.push({text:'**第一点**\n\n这是第二点。', ...stamp()});
    render(true);
  });
  await check("document.querySelectorAll('#flow .day').length>=2 && $('#chat-msg-2 .bot-speech strong') && $('#chat-msg-2 .bot-speech').children.length===2");
  await fit();

  // Clara's engine cannot steer. A follow-up appears immediately and is never delivered twice.
  if (!await page.locator('#tree [data-do="go c"]').isVisible()) await click('menu');
  await click('go c');
  await send('查一查');
  await send('再看一下文献');
  await check("current().messages.at(-1).pending && !$('.queue button') && !$('#chat [data-do=stop]')");
  const position = await page.evaluate(() => current().messages.length-1);
  await click('recall chat '+position);
  await page.click('#changeMessage .primary');
  await check("current().messages.at(-1).withdrawn && !current().queue.length");
  await send('明白了');
  await tick(5300);
  await check("current().messages.filter(m=>m.text==='明白了').length===1 && !current().jobs.length && !current().queue.length");

  await page.reload();
  await click('demo');
  await click('reviewChat');
  await send();
  await send('进展怎么样了？');
  await tick(4000);
  await check("tasks().length===1 && tasks()[0].state==='执行中' && !current().jobs.length");
  await check("$('#flow .delegation .work-owner') && current().loadedInstructions.includes('常驻 Bot')");
  await check("current().messages.at(-1).text.includes('审稿人正在') && !$('#send [data-do=stop]')");
  await fit();
  if (width !== 390) {
    await page.click('#flow .delegation .work-owner');
    await check("$('#flow.worker-flow [data-trace]') && !$('#flow .bot-speech') && current().loadedInstructions.includes('协作方式 · Worker')");
    await check("$('#send .primary').dataset.do==='stop' && $('.work-context .work-goal').dataset.do==='task 0'");
    await page.click('#flow .log summary');
    await click('run');
    const step = await page.evaluate(() => tasks()[0].step);
    await tick(3800);
    assert.equal(await page.evaluate(() => tasks()[0].step), step);
    await click('run');
    await fit();
    await page.click('.work-context .work-owner');
  }
  await send('在吗');
  await tick(1700);
  await check("current().id==='reviewDesk' && current().messages.at(-1).text.includes('我在') && tasks()[0].state==='执行中'");
  await page.fill('#send textarea','这个想法先留着');
  await tick(17000);
  await check("tasks()[0].state==='已完成' && people[tasks()[0].id].archived && !current().jobs.length");
  await check("current().messages.filter(m=>m.file!=null).length===1 && $('#flow .file') && $('#send textarea').value==='这个想法先留着'");
  await check("document.activeElement===$('#send textarea') && current().messages.at(-1).text.includes('审稿意见')");
  await fit();
  await page.click('#flow .delegation .work-owner');
  await check("current().archived && $('#flow .chat-rich li') && $('#flow .file') && $('#flow .log')");
  await fit();
  await page.click('.work-context .work-owner');
  await check("current().id==='reviewDesk' && $('#send textarea').value==='这个想法先留着'");
  assert.deepEqual(errors, []);
  await page.close();
  console.log(width, '双向气泡、连发、忙时撤回、异步委派、直接介入、回报和草稿通过');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    for (const width of [1440, 390, 320, 768]) await exercise(browser, width);
  } finally { await browser.close(); }
})();
