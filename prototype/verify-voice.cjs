const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const url=pathToFileURL(join(__dirname,'BotMeld.html')).href+'#chat=a';

async function exercise(browser,width,height) {
  const page=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(/^https?:/.test(request.url())) errors.push('Unexpected network request');});
  page.setDefaultTimeout(6000);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.goto(url);
  const tick=ms=>page.clock.runFor(ms);
  const check=async expr=>assert.ok(await page.evaluate(expr),expr+' @ '+width);
  const click=cmd=>page.locator('[data-do="'+cmd+'"]:visible').first().click();
  const input=page.locator('#send textarea');
  const pad=page.locator('.press-voice');
  const client=await page.context().newCDPSession(page);
  const touch=(type,point)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
  const start=async ()=>{
    const r=await pad.boundingBox();
    await touch('touchStart',{x:r.x+r.width/2,y:r.y+r.height/2});
    await tick(300);
    await check("dictation.quick && $('#voiceRoom').dataset.zone==='keep'");
  };
  const move=async (x,y,zone)=>{
    const bounds=await page.locator('.voice-arcs svg').boundingBox();
    // CDP coalesces touch moves on the real display clock, independent of the page clock.
    await page.evaluate(()=>{window.moveDone=false;document.addEventListener('pointermove',()=>{window.moveDone=true;},{once:true});});
    await touch('touchMove',{x:bounds.x+bounds.width*x/375,y:bounds.y+bounds.height*y/180});
    await page.waitForFunction(()=>window.moveDone,null,{polling:20});
    await tick(32);
    assert.equal(await page.getAttribute('#voiceRoom','data-zone'),zone);
  };
  const release=async ()=>{
    await touch('touchEnd');
    await check("dictation.phase==='finishing' && $('#voiceRoom [role=status]').innerText==='正在完成转写'");
    await tick(280);
    await check("!dictation && !$('#voiceRoom') && document.activeElement!==$('#send textarea')");
  };
  const sent=()=>page.evaluate(()=>current().messages.filter(m=>m.me).length);
  const initial=await sent();
  await check("Math.abs($('.pet-stage').getBoundingClientRect().x+$('.pet-stage').offsetWidth/2-innerWidth/2)<1");
  await check("$('.pet-head').offsetHeight>=90 && $('.pet-head').offsetHeight<=96 && $('.engine[data-do=profile]') && !$('#send .engine')");
  await check("$('.press-voice').offsetWidth>innerWidth*.45 && $('.press-voice').offsetHeight>=40");
  await check("$('#botSignal').innerText.includes('待审批') && $('.project-route').offsetWidth>52");
  await check("$('#send [data-do=phoneTools]').offsetWidth===42 && $('#send .primary').offsetWidth===42");
  await page.locator('#scope').tap();
  await check("scope==='全队决定' && $('#scope').innerText.includes('共享板')");
  await page.locator('#scope').tap();
  await check("scope==='当前成员'");
  await click('phoneTools');
  await check("['拍照','相册','文件','粘贴','派工','定时提醒'].every(label=>$('.phone-tools').innerText.includes(label))");
  for(const kind of ['camera','gallery']) {
    const chooser=page.waitForEvent('filechooser');
    await click('attach send '+kind);
    const picker=await chooser;
    assert.equal(picker.isMultiple(),kind==='gallery');
    assert.equal(await picker.element().getAttribute('accept'),'image/*');
    assert.equal(await picker.element().getAttribute('capture'),kind==='camera'?'environment':null);
    await picker.setFiles([]);
    await click('phoneTools');
  }
  await click('close');
  await input.fill('初稿 @Bob');
  await check("$('.pet-head.compact').offsetHeight<=54 && $('.press-voice').innerText.includes('按住补充')");
  await input.evaluate(el=>el.setSelectionRange(0,2));
  await pad.tap();
  await tick(50);
  await check("dictation.phase==='live' && !dictation.quick && !$('.voice-arcs')");
  await click('voicePause');
  await check("dictation.phase==='paused'");
  await click('voicePause');
  await tick(1700);
  await click('voiceFinish');
  await tick(300);
  const first=await input.inputValue();
  assert.ok(first.startsWith('初稿 @Bob\n')&&first.includes('核对'));
  await check("document.activeElement!==$('#send textarea')");
  await start();
  await move(80,44,'cancel');
  await touch('touchEnd');
  await tick(320);
  assert.equal(await input.inputValue(),first);
  await check("!dictation && !$('#voiceRoom')");
  await start();
  await move(295,44,'send');
  await move(295,77,'send'); // Hysteresis on the curved stroke.
  await move(187.5,35,'keep'); // Neither side owns the central gap.
  await move(187.5,128,'keep');
  await release();
  const second=await input.inputValue();
  assert.ok(second.startsWith(first+'\n') && second.length>first.length);
  assert.equal(await sent(),initial);

  await page.evaluate(()=>handle('quote 0'));
  await input.fill(second+'\n手改的结论');
  await click('phoneTools');
  const chooser=page.waitForEvent('filechooser');
  await click('attach send');
  await (await chooser).setFiles({name:'paper.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')});
  await page.evaluate(()=>addPaste($('#send'),'长文本'.repeat(320)));
  await start();
  await move(295,44,'send');
  await touch('touchEnd');
  await tick(200);
  assert.equal(await sent(),initial,'interim text must never dispatch');
  await tick(100);
  assert.equal(await sent(),initial+1);
  const final=await page.evaluate(()=>current().messages.findLast(m=>m.me));
  assert.equal(final.quote,0);
  assert.equal(final.attachments.length,2);
  assert.equal(final.text,second+'\n手改的结论\n'+await page.evaluate(()=>speechSamples.direct.at(-1)));
  await check("!dictation && !current().draft && !current().uploads.length && document.activeElement!==$('#send textarea')");
  await tick(3000);
  assert.equal(await sent(),initial+1);

  if(width===375) {
    await input.fill('保留手稿');
    await start();
    await move(295,44,'send');
    await touch('touchCancel');
    await tick(400);
    await check("!dictation && current().draft.startsWith('保留手稿') && current().draft.includes('核对')");
    await start();
    await move(295,44,'send');
    await touch('touchEnd');
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await tick(400);
    await check("!dictation && current().draft.startsWith('保留手稿')");
    await start();
    await move(295,44,'send');
    await touch('touchEnd');
    await page.evaluate(()=>addFiles([new File(['hello'],'new.txt')],'send',current()));
    await tick(400);
    await check("current().uploads.length===1 && current().draft.includes('核对')");
    assert.equal(await sent(),initial+1);
    await start();
    await move(295,44,'send');
    await touch('touchEnd');
    await page.evaluate(()=>go('b'));
    await tick(500);
    await check("!current().draft && !dictation && people.a.draft.startsWith('保留手稿') && people.a.uploads.length===1");
    await page.evaluate(()=>go('a'));
    assert.equal(await sent(),initial+1);
    await click('audience');
    await check("scope==='全队决定'");
    await start();
    await move(295,44,'send');
    await release();
    await check("box.open && $('#decision') && current().uploads.length===1 && scope==='全队决定'");
    assert.equal(await sent(),initial+1);
  }
  assert.deepEqual(errors,[]);
  console.log(width,height,'触屏听写、弧区、定稿、引用、附件、发送范围及草稿保护通过');
  await page.close();
}

(async()=>{
  const browser=await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined });
  try {
    await exercise(browser,375,667);
    await exercise(browser,430,932);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
