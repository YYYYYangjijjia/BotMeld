const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function exercise(browser,width) {
  const page = await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce',hasTouch:width<500});
  const errors = [];
  page.on('pageerror', e=>{ errors.push(e.message); console.error(e.message); });
  page.setDefaultTimeout(3200);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.goto(pathToFileURL(path.join(__dirname,'BotMeld.html')).href + '#chat=a');
  const open = action => page.evaluate(a=>handle(a),action);
  const check = async expr => assert.ok(await page.evaluate(expr),expr);
  const scope = async () => (await page.locator('#roleLibrary[open]').count()) ? '#roleLibrary ' :
    (await page.locator('#box[open]').count()) ? '#box ' : '';
  const tap = async action => {
    if (width<760 && ['accessDesk','delegate'].includes(action) && !await scope())
      await page.click('#send [data-do=phoneTools]');
    await page.locator((await scope())+'[data-do="'+action+'"]:visible').first().click();
  };
  const fill = async (name,value) => page.fill((await scope())+'[name="'+name+'"]',value);
  const select = async (name,value) => page.selectOption((await scope())+'[name="'+name+'"]',value);
  const submit = async () => page.click((await scope())+'button[type=submit]');
  const tick = () => page.evaluate(()=>{for(let i=0;i<7;i++)tickTasks()});
  const fit = async () => check("[...document.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+2)");

  // Write a reusable standard inside a Bot draft, then select another engine.
  await open('create bot');
  await fill('name','甲');
  await tap('presetUse custom');
  await fill('role','顶会审稿人');
  await fill('prompt','先独立判断，列出证据和修改建议。');
  await fill('extra','仅第一份论文，关注图五。');
  await tap('presetMember');
  await fit();
  await fill('family','Reviewer');
  await submit();
  await check("saved.roles.length===1 && !JSON.stringify(saved.roles).includes('图五')");
  const key = await page.evaluate(()=>saved.roles[0].key);
  await tap('presetUse '+key);
  await select('engine','Claude Code');
  await select('model','Opus');
  await submit();
  await check("current().model==='Opus' && current().loadedInstructions.includes('图五')");
  await open('create bot');
  await fill('name','乙');
  await select('template','Reviewer · 顶会审稿人');
  await submit();
  await check("current().engine==='Codex' && current().prompt===people.new1.prompt && !current().loadedInstructions.includes('图五')");
  await open('roleLibrary');
  await tap('presetEdit '+key);
  await fill('prompt','只核对复现性。');
  await submit();
  await check("!current().prompt.includes('复现性') && saved.roles[0].prompt.includes('复现性')");
  await tap('presetCopy designer');
  await fill('title','交互设计');
  await submit();
  await check("roleGroups().get('Designer').length===2");
  await tap('presetCopy '+await page.evaluate(()=>roleGroups().get('Designer')[0].key));
  await fill('title','交互设计');
  await submit();
  await check("$('#roleNotice').textContent.includes('同名')");
  await tap('roleLibrary');
  await tap('presetEdit designer');
  await fill('prompt','优化跨屏视觉。');
  await submit();
  await check("designs[4].members[1].prompt.includes('跨屏')");
  await tap('presetEdit designer');
  page.once('dialog', dialog=>dialog.accept());
  await tap('presetRemove designer');
  await check("!designs[4].members[1].prompt.includes('跨屏')");
  await page.reload();
  await open('create project');
  await fill('name','新研究');
  await fill('path','research/next');
  await tap('memberAdd');
  await select('template','Reviewer · 顶会审稿人');
  await submit();
  await check("team().some(m=>m.prompt.includes('复现性') && m.presetTitle==='Reviewer · 顶会审稿人')");
  await page.reload();
  await open('reviewGo G10');
  await fill('brief','本轮仅核实记录。');
  await submit();
  await check("people.new1.loadedInstructions.includes('本轮仅核实') && !people.new1.prompt.includes('本轮仅核实') && saved.roles.length===2");
  await tick();
  await tap('taskAct accept');
  await tap('taskAct follow');
  await fill('name','改查来源');
  await submit();
  await check("!people.new1.loadedInstructions.includes('本轮仅核实')");
  await page.reload();

  // Global orchestration must not create a project or leak one paper into another.
  await open('reviewGo G11');
  await fit();
  await page.click('#delegateWork summary');
  await select('choice',key);
  await select('preferred','Antigravity');
  await submit();
  await check("tasks()[0].id==='new1' && people.new1.engine==='Antigravity' && people.new1.prompt.includes('复现性')");
  await tap('taskAct togglePause');
  await tick();
  await check('tasks()[0].userPaused && tasks()[0].step===0');
  await tap('taskAct togglePause');
  await tick();
  await check("tasks()[0].state==='已完成' && people.new1.archived && Object.keys(projects).length===2");
  await tap('reviewAgain');
  await fill('name','复审 A 的修订稿');
  await submit();
  await check("tasks()[1].previous===0 && people.new1.loadedInstructions.includes('T-1-v1.md')");
  await tick();
  await tap('go reviewDesk');
  await page.fill('#send textarea','请审阅论文 B');
  await page.press('#send textarea','Enter');
  await page.clock.runFor(4000);
  await tick();
  await check("tasks().length===3 && tasks()[2].id!=='new1' && !people[tasks()[2].id].loadedInstructions.includes('论文 A')");
  await tap('delegate');
  await select('destination','sleep');
  await select('mode','join');
  await fill('name','请审阅论文 C');
  await submit();
  await tick();
  await check("current().link==='reviewDesk' && project()===projects.sleep && current().prompt===people.reviewDesk.prompt && tasks().at(-1).state==='已完成'");
  await check("!JSON.stringify(project()).includes('论文 A') && !JSON.stringify(people.reviewDesk).includes('论文 C')");
  await check("!JSON.stringify(teamSnapshot(project())).includes('论文 C')");
  await check("saved.roles.length===2 && !people.reviewDesk.mem.length");
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(width,'角色另存、多配置、独立引擎、跨项目复用、自由分工、私下委派与跨项目审稿通过');
}
(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined});
  try {
    for (const width of [390,1440,320]) await exercise(browser,width);
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
