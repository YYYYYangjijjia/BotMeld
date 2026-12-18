const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function exercise(browser,base,width) {
  const page = await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce',hasTouch:width<500});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  page.setDefaultTimeout(4000);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.goto(pathToFileURL(path.join(__dirname,'BotMeld.html')).href + '#chat=a');
  const open = a=>page.evaluate(a=>handle(a),a);
  const tick = t=>page.clock.runFor(t);
  const check = async e=>assert.ok(await page.evaluate(e),e);
  const tap = async a=>{
    const prefix=await page.locator('#box').isVisible()?'#box ':await page.locator('aside').count()?'aside ':'';
    await page.locator(prefix+'[data-do="'+a+'"]:visible').first().click();
  };
  const fit = ()=>check("[...document.querySelectorAll('#pane,#box[open],.web-control,.web-demo,.web-foot')].every(d=>d.scrollWidth<=d.clientWidth+2)");
  const frame = page.frameLocator('.web-frame:visible');
  const visit = async value=>{
    await page.fill('#webAddress input',value);
    await page.press('#webAddress input','Enter');
    await tick(50);
  };
  const ask = async text=>{
    await page.fill('#send textarea',text);
    await page.press('#send textarea','Enter');
    await tick(1200);
  };
  await open('files');
  await tap('webNew');
  await fit();
  for (const value of ['javascript:alert(1)','data:text/html,hello','file:///x','https://u:p@example.org']) {
    await visit(value);
    assert.match(await page.innerText('#webError'),/有效/);
    await check('!activeWeb().frame');
  }
  await check("webAddress('localhost:3000')==='http://localhost:3000/' && webAddress('example.org')==='https://example.org/' && webAddress('睡眠 记忆').includes('search?q=')");
  await visit(base+'/one');
  await frame.locator('#title').waitFor();
  assert.equal(await frame.locator('#title').innerText(),'/one');
  await frame.locator('#memo').fill('未提交的表单');
  await frame.locator('#count').click();
  await tap('maximize');
  await tick(100);
  await check("Math.abs(visibleFrame.clientWidth-$('#webStage').clientWidth)<2");
  await tap('maximize');
  await tap('files');
  await tap('file 0');
  await tap('webShow web1');
  await tap('panel');
  await check("!visibleFrame && webTabs.get('web1').frame.hidden");
  await open('go b');
  await open('webOpen');
  await tick(100);
  assert.equal(await frame.locator('#memo').inputValue(),'未提交的表单');
  assert.equal(await frame.locator('#count').innerText(),'1');
  await visit(base+'/two');
  await tap('webBack');
  assert.equal(await frame.locator('#title').innerText(),'/one');
  await tap('webForward');
  await tap('webReload');
  assert.equal(await frame.locator('#title').innerText(),'/two');
  assert.equal(await page.locator('.web-foot a').getAttribute('href'),base+'/two');
  await tap('webQuote');
  await check("current().draft.endsWith('/two')");
  await open('go d');
  await open('webOpen');
  await check("!activeWeb().frame && !visibleFrame");
  await open('go a');
  await ask('请打开 '+base+'/three');
  assert.equal(await frame.locator('#title').innerText(),'/three');
  await tap('webClose web3');
  await check("!webTabs.has('web3')");
  await open('panel');
  await page.locator('#flow .web-link').first().click();
  assert.equal(await frame.locator('#title').innerText(),'/three');
  await open('panel');
  await ask('演示共享浏览器检索文献');
  await check("activeWeb().holder==='agent' && activeWeb().engine==='Claude Code'");
  await tick(3000);
  await tap('webTake');
  await tick(10000);
  await check("activeWeb().query==='睡眠' && !activeWeb().filtered && activeWeb().holder==='human'");
  await fit();
  await page.fill('#webSearch input','记忆任务');
  await page.press('#webSearch input','Enter');
  await tap('webArticle 2');
  await tap('webReturn');
  await tap('webPause');
  await tick(5000);
  await check("!activeWeb().saved.length && activeWeb().holder==='paused'");
  await tap('webMore');
  await tap('webExhaust');
  await tap('webReturn');
  await check("activeWeb().reason.includes('额度耗尽')");
  const same=await page.evaluate(()=>activeWeb().key);
  await tap('webTransfer');
  await page.click('#webTransfer button[type=submit]');
  assert.match(await page.innerText('#box'),/额度耗尽/);
  await page.selectOption('#webTransfer [name=actor]','b');
  await page.fill('#webTransfer [name=note]','继续保留当前文章');
  await fit();
  await page.click('#webTransfer button[type=submit]');
  await check("activeWeb().engine==='Codex' && activeWeb().agent==='b' && activeWeb().query==='记忆任务'");
  await tick(3900);
  await check("activeWeb().holder==='human' && activeWeb().saved.join()==='2' && current().engine==='Claude Code'");
  assert.equal(await page.evaluate(()=>activeWeb().key),same);
  await tap('webLog');
  assert.match(await page.innerText('#box'),/继续保留当前文章/);
  await tap('close');
  await tap('webReturn');
  await open('network');
  await open('network');
  await tick(5000);
  await check("activeWeb().holder==='paused'");
  await tap('webTake');
  const tool = await page.evaluate(()=>browserTool);
  await open('toolToggle '+tool+' 项目');
  await tap('close');
  await tap('webReturn');
  await check("activeWeb().reason.includes('MCP 已停用') && activeWeb().holder==='paused'");
  await tap('webTake');
  await tap('webArticle 2');
  await page.locator('.web-content article p').evaluate(el=>window.getSelection().selectAllChildren(el));
  await tap('webQuote');
  await check("current().draft.includes('记忆任务') && current().draft.includes('练习效应')");
  await fit();
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(width,'真实 HTTP、表单保留、跨项目隔离、接管交还、额度与跨引擎接续通过');
}

(async()=>{
  const server=http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end('<h1 id="title">'+(req.url==='/two'?'/two':req.url==='/three'?'/three':'/one')+'</h1>'+
      '<input id="memo"><button id="count" onclick="this.textContent=1">0</button>');
  });
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    for (const width of [390,1440,320]) await exercise(browser,'http://127.0.0.1:'+server.address().port,width);
  } finally {await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
