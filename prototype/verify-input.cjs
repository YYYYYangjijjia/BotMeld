const assert = require('node:assert/strict');
const fs = require('node:fs');
const { deflateRawSync, crc32 } = require('node:zlib');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

// Minimal deflated OOXML parts for the offline preview, without a dependency on an Office suite.
function office(parts) {
  const body=[],dir=[];
  let offset=0;
  for (const [part,xml] of Object.entries(parts)) {
    const name=Buffer.from(part),raw=Buffer.from(xml),data=deflateRawSync(raw);
    const h=Buffer.alloc(30),d=Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20,4);
    h.writeUInt16LE(8,8);
    h.writeUInt32LE(crc32(raw),14);
    h.writeUInt32LE(data.length,18);
    h.writeUInt32LE(raw.length,22);
    h.writeUInt16LE(name.length,26);
    d.writeUInt32LE(0x02014b50);
    h.copy(d,6,4,30);
    d.writeUInt32LE(offset,42);
    body.push(h,name,data);
    dir.push(d,name);
    offset+=h.length+name.length+data.length;
  }
  const end=Buffer.alloc(22),index=Buffer.concat(dir);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(dir.length/2,8);
  end.writeUInt16LE(dir.length/2,10);
  end.writeUInt32LE(index.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...body,index,end]);
}
const fixtures=[
  ['实验报告.docx',office({'word/document.xml':'<w:document xmlns:w="urn:w"><w:p><w:r><w:t>睡眠与记忆实验报告</w:t></w:r></w:p><w:p><w:r><w:t>48 条样本中，45 条记录完整，另有 3 条缺少睡眠时长。请核对原始日志。</w:t></w:r></w:p></w:document>'})],
  ['样本核对.xlsx',office({
    'xl/sharedStrings.xml':'<sst><si><t>样本</t></si><si><t>睡眠时长</t></si><si><t>状态</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="s"><v>2</v></c></row><row><c><v>1001</v></c><c><v>7.5</v></c><c t="inlineStr"><is><t>已核对</t></is></c></row><row><c><v>1002</v></c><c r="C3" t="inlineStr"><is><t>待补录</t></is></c></row></sheetData></worksheet>'})],
  ['组会.pptx',office({'ppt/slides/slide1.xml':'<a:sld xmlns:a="urn:a"><a:p><a:r><a:t>研究进度</a:t></a:r></a:p></a:sld>'})],
  ['原始信号.bin',Buffer.from([0,7,4,254])],
  ['损坏.docx',Buffer.from('broken')],
  ['<img>.svg',Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30" fill="green"/></svg>')],
  ['结果.pdf',null],
].map(([name,buffer])=>({name,buffer,mimeType:'application/octet-stream'}));

async function exercise(browser,width) {
  const page = await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce',hasTouch:width<500});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{if(/^https?:/.test(req.url())) errors.push('unexpected network request');});
  page.setDefaultTimeout(3200);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.goto(pathToFileURL(path.join(__dirname,'BotMeld.html')).href + '#chat=a');
  const run = expr=>page.evaluate(expr);
  const check = async expr=>assert.ok(await run(expr),expr);
  const act = a=>page.evaluate(a=>handle(a),a);
  const click = a=>page.locator('[data-do="'+a+'"]:visible').first().click();
  const tick = t=>page.clock.runFor(t);
  const input=page.locator('#send textarea');
  const fit=()=>check("[...document.querySelectorAll('#send,#post,#pane,.voice-controls,.compose-tools,.my-turn,.cache-page,#box[open]')].every(e=>e.scrollWidth<=e.clientWidth+3)");
  const add = async (scope,files)=>{
    if(width<760 && scope==='send') await click('phoneTools');
    const chooser=page.waitForEvent('filechooser');
    await click('attach '+scope);
    const picker=await chooser;
    assert.ok(picker.isMultiple());
    await picker.setFiles(files);
  };
  await input.fill('前原文后');
  await input.evaluate(el=>el.setSelectionRange(1,3));
  await click('voiceStart send');
  await tick(1600);
  if (width<760) await check("$('#send textarea').readOnly && $('#send textarea').value==='前原文后' && $('.voice-transcript').innerText.startsWith('请')");
  else await check("$('#send textarea').readOnly && $('#send textarea').value.startsWith('前请') && $('#send textarea').value.endsWith('后')");
  await fit();
  await click('voicePause');
  const transcript=()=>width<760?page.innerText('.voice-transcript'):input.inputValue();
  const paused=await transcript();
  await tick(1600);
  assert.equal(await transcript(),paused);
  await click('voicePause');
  await page.keyboard.press('Escape');
  assert.equal(await input.inputValue(),'前原文后');
  await act('voiceError send');
  await tick(1750);
  await check("dictation.phase==='error'");
  await click('voiceRetry');
  await tick(6000);
  await page.keyboard.press('Enter');
  await check("!dictation && current().draft.includes('实验') && !current().jobs?.length");
  await input.fill('');
  const pdf=await browser.newPage();
  await pdf.setContent('<h1>File preview</h1>');
  fixtures[6].buffer=await pdf.pdf();
  await pdf.close();
  await add('send',fixtures);
  await fit();
  await check("current().uploads.length===7 && !$('#send .primary').disabled");
  await act('localView asset7');
  await page.waitForSelector('.local-preview object[type="application/pdf"]',{state:'attached'});
  await page.keyboard.press('Escape');
  await click('detach send asset7');
  for (const [i,needle] of ['睡眠与记忆','待补录','研究进度','暂不支持','未能提取',''].entries()) {
    const key='asset'+(i+1);
    await page.locator('#send [data-do="localView '+key+'"]').click();
    await page.waitForFunction(k=>!!originals.get(k).preview,key);
    assert.ok((await page.locator('.local-preview').innerText()).includes(needle),key);
    if(i===1) assert.deepEqual(await page.locator('.local-preview tr').last().locator('td').allTextContents(),['1002','','待补录']);
    if(i===3) {
      const download=page.waitForEvent('download');
      await page.click('a[download]');
      assert.deepEqual(fs.readFileSync(await (await download).path()),fixtures[i].buffer);
    }
    if(i===5) await check("$('.local-preview img').naturalWidth===60");
    await page.keyboard.press('Escape');
  }
  await act('go b');
  await act('files');
  await check("!$('.local-item') && !$('.local-preview') && !$('.file-tabs [data-do^=localView]')");
  await act('go a');
  await page.click('#send .primary');
  await check("current().messages.findLast(m=>m.me).attachments.length===6 && !current().uploads.length");
  await fit();
  await act('recall chat '+await run("current().messages.findLastIndex(m=>m.me)"));
  await page.click('#changeMessage .primary');
  await check('originals.size===0');
  await act('voiceStart post');
  await tick(1800);
  await fit();
  await click('voiceFinish');
  await add('post',fixtures.slice(0,2));
  await fit();
  await page.selectOption('#post select','@Bob');
  await page.click('#post .primary');
  await check("project().board.at(-1).delivery[0].mirror.attachments.length===2");
  await act('revise board '+await run('project().board.length-1'));
  await page.fill('#changeMessage textarea','已更正');
  await page.click('#changeMessage .primary');
  await check('project().board.at(-1).attachments.length===2 && !project().board.at(-2).delivery[0].mirror.attachments');
  await act('recall board '+await run('project().board.length-1'));
  await page.click('#changeMessage .primary');
  await check('originals.size===0 && !project().board.at(-1).attachments');
  await act('go clean');
  await click('run');
  await run("for(const name of ['drop','paste']) {const data=new DataTransfer();data.items.add(new File(['note'],'说明.txt'));$('#send textarea').dispatchEvent(name==='drop'?new DragEvent(name,{dataTransfer:data,bubbles:true}):new ClipboardEvent(name,{clipboardData:data,bubbles:true}));}");
  await check("current().uploads.length===2");
  if(width<760) await click('phoneTools');
  await click('enqueue');
  await check('current().queue.at(-1).attachments.length===2');
  await act('editQueue 0');
  await click('run');
  await click('audience');
  await click('voiceStart send');
  await tick(1700);
  await click('voiceFinish');
  await tick(300);
  await page.click('#send .primary');
  await check("$('#decision') && current().uploads.length===2");
  await page.click('#decision .primary');
  await check("project().board.at(-1).decision && project().board.at(-1).attachments.length===2");
  await act('go a');
  await click('voiceStart send');
  await act('go b');
  await tick(1000);
  await check("!dictation && !current().draft && people.a.draft.includes('核对')");
  await page.reload();
  const paste = async (selector,text)=>page.locator(selector).evaluate((el,t)=>{
    const data=new DataTransfer();
    data.setData('text/plain',t);
    return el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  },text);
  const long='一'.repeat(900);
  assert.equal(await paste('#send textarea',long.slice(1)),true);
  await input.fill('请翻译');
  assert.equal(await paste('#send textarea',long),false);
  assert.equal(await input.inputValue(),'请翻译');
  await click('unfoldPaste send asset1');
  assert.equal(await input.inputValue(),'请翻译'+long);
  await input.fill('把它保存到项目');
  await paste('#send textarea','行\n'.repeat(11));
  await add('send',[fixtures[5],fixtures[0]]);
  await page.locator('#send .local-item img').evaluate(el=>el.decode());
  await check("current().uploads.length===3 && $('#send .local-item img').naturalWidth>0");
  await act('storage all');
  await check("!$('.cache-list input')");
  await click('close');
  await page.click('#send .primary');
  await act('storage chat');
  await check("box.querySelectorAll('.cache-list input:disabled').length===3");
  await tick(4600);
  await act('storage chat');
  await click('cachePin asset2');
  await check("$('.cache-list input[value=asset2]').disabled");
  await click('cacheSave asset4');
  await click('cacheCommit asset4');
  await check("project().files.at(-1).attachment==='asset4' && box.querySelectorAll('.cache-list input').length===2");
  await click('cacheDemo');
  await page.selectOption('#cache-days','90');
  await click('cacheSelect');
  await check('selectedCache().length===0');
  await page.selectOption('#cache-days','30');
  await click('cacheSelect');
  await check('selectedCache().length===2');
  await fit();
  await click('cacheClean');
  await click('cacheConfirm asset5,asset6');
  await check("originals.has('asset4') && !originals.has('asset6')");
  await page.check('.cache-list input[value=asset3]');
  await click('cacheClean');
  await click('cacheConfirm asset3');
  await check("$('.expired').textContent.includes('已清理') && originals.get('asset2').keep");
  await click('close');
  await act('recall chat '+await run("current().messages.findLastIndex(m=>m.me)"));
  await page.click('#changeMessage .primary');
  await check("originals.has('asset4') && originals.has('asset2')");
  await act('go b');
  await act('storage chat');
  await check("!$('.cache-list input')");
  await click('storage project');
  await check("box.querySelectorAll('.cache-list input').length===2");
  await click('close');
  await act('file '+await run('project().files.length-1'));
  await page.waitForFunction(()=>document.querySelector('.local-preview')?.textContent.includes('睡眠与记忆'));
  await act('tab 共享板');
  await paste('#post textarea',long);
  await check("project().uploads.length===1 && !$('#post textarea').value");
  await click('unfoldPaste post asset8');
  assert.equal(await page.inputValue('#post textarea'),long);
  await fit();
  console.log(width,'长文本引用、建议勾选、使用中保护、保留、清理标记和存入项目通过');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(width,'听写、草稿隔离、多选、Office 摘录、原件保存、引用范围、撤回和全队确认通过');
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try {for(const width of [390,320,1440]) await exercise(browser,width);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
