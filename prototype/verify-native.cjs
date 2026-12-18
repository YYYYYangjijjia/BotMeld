const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function exercise(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 680 : 846 },
    hasTouch: width < 500, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const box = page.locator('#box[open]');
  const field = box.locator('#nativeText');
  const button = key => box.locator('[data-do="' + key + '"]:visible').first();
  const tap = key => button(key).click();
  const action = key => page.evaluate(a => handle(a), key);
  const state = (i = 0) => page.evaluate(n => project().external[n], i);
  const untilIdle = (i = 0) => page.waitForFunction(n => !project().external[n].running, i);
  const fits = async () => assert.ok(await box.evaluate(b =>
    [b, ...b.querySelectorAll('section,.native-thread,.native-log,.native-row')].every(el =>
      el.scrollWidth <= el.clientWidth + 2)), await box.innerText());
  const effects = () => page.evaluate(() => [team().length, project().board.length, current().mem.length]);
  await page.goto(pathToFileURL(path.join(__dirname, 'BotMeld.html')).href + '#chat=a');
  const before = await effects();
  await action('external');
  await tap('externalOne 0');
  assert.equal((await state()).history, undefined);
  await tap('externalLink 0');
  const original = await state();
  assert.equal(original.history.length, 2);
  assert.equal(await button('nativeInterrupt 0 0').count(), 0);
  assert.equal(await page.locator('#flow [data-do="nativeRelay 1"]').count(), 1);
  const text = '  先核对 <样本> & 记录\n请原样保留行尾。  ';
  await field.fill(text);
  await action('nativeSend 0');
  assert.equal((await state()).history.length, 2);
  await tap('externalControl 0');
  await tap('externalPause 0');
  assert.equal(await field.inputValue(), text);
  assert.ok((await state()).paused);
  await fits();
  await tap('externalPause 0');
  await tap('nativeInterrupt 0 0');
  assert.ok((await state()).interrupting);
  await untilIdle();
  assert.match(await box.innerText(), /已中断/);
  await tap('externalControl 0');
  await tap('nativeFollow 0');
  await page.selectOption('#nativeVia','a');
  assert.equal(await field.inputValue(), '');
  await field.fill('Alice 的草稿');
  await page.selectOption('#nativeVia','');
  assert.equal(await field.inputValue(), text);
  if (width < 500) await tap('nativeSend 0');
  else await field.press('Enter');
  await action('nativeSend 0');
  await page.waitForFunction(() => project().external[0].history.at(-1).text.length > 0);
  await tap('externalPause 0 1');
  const paused = await state();
  assert.equal(paused.history[2].text, text);
  assert.equal(paused.history[2].role, 'user');
  assert.equal(paused.history.length, 4);
  assert.equal(paused.drafts.a.text, 'Alice 的草稿');
  await page.waitForTimeout(240);
  assert.deepEqual((await state()).history, paused.history);
  await tap('externalPause 0 1');
  await page.waitForFunction(n => project().external[0].history.at(-1).text.length > n,
    paused.history.at(-1).text.length);
  await tap('nativeInterrupt 0 1');
  await untilIdle();
  const interrupted = await state();
  assert.ok(interrupted.stoppedAt && !interrupted.paused);
  assert.deepEqual(await effects(), before);
  await page.selectOption('#nativeVia','a');
  await field.fill('');
  await tap('close');
  await action('nativeRelay 1');
  await tap('nativeRelay 1 0');
  const source = await page.evaluate(() => current().messages[1].text);
  assert.equal(await field.inputValue(), source);
  await page.evaluate(() => {current().messages[1].withdrawn = true;});
  await tap('nativeSend 0');
  assert.match(await box.innerText(), /已撤回或修改/);
  assert.equal((await state()).history.length, 4);
  await page.evaluate(() => {delete current().messages[1].withdrawn;});
  const relay = '只复核 S07，不修改文件。';
  await field.fill(relay);
  await tap('nativeSend 0');
  await action('nativeInterrupt 0 1'); // A delayed stop cannot interrupt a newer turn.
  await untilIdle();
  const sent = await state();
  assert.equal(sent.id, original.id);
  assert.deepEqual(sent.history.slice(0,4), interrupted.history);
  assert.equal(sent.history[4].text, relay);
  assert.deepEqual(Object.keys(sent.history[4]).sort(), ['at','role','text','time']);
  assert.equal(sent.receipts[4].actorId, 'a');
  assert.equal(sent.receipts[4].sourceIndex, 1);
  assert.ok(!sent.stoppedAt);
  assert.match(await box.innerText(), /Alice · 代发/);
  await tap('nativePreview 0');
  assert.doesNotMatch(await box.innerText(), /Alice|代发/);
  assert.equal(await field.count(),0);
  await tap('nativeOutside 0');
  const notifications = await page.evaluate(() => current().messages.filter(m => m.externalRef === 0));
  assert.equal(notifications.length,3);
  assert.match(notifications[0].text,/已中断/);
  assert.ok(notifications.every(m => !m.text.includes(relay) && !m.text.includes('复核完成')));
  await tap('nativePreview 0');
  await tap('nativeFollow 0');
  await tap('externalLink 0');
  assert.equal(await field.count(),0);
  assert.equal(await page.locator('#flow [data-do="nativeRelay 1"]').count(),0);
  await tap('externalLink 0');
  assert.equal((await state()).history.length,8);
  assert.ok(!(await state()).follow);
  await fits();

  // Project collaboration tools and native input are independent.
  await action('toolToggle 9 项目');
  for (const i of [1,2]) {
    await action('external');
    await tap('externalOne '+i);
    await tap('externalLink '+i);
    assert.equal(await box.locator('#externalReport').count(),0);
    if (i===2) assert.equal(await button('externalControl 2').count(),0);
    await field.fill('继续原生会话 '+i);
    await page.evaluate(()=>{online=false;});
    await action('nativeSend '+i);
    await page.evaluate(n=>{online=true;accountExamples[names[n]].expired=true;},i);
    await action('nativeSend '+i);
    assert.equal((await state(i)).history.length,2);
    await page.evaluate(n=>{accountExamples[names[n]].expired=false;},i);
    await action('externalOne '+i);
    assert.equal(await field.inputValue(),'继续原生会话 '+i);
    await tap('nativeSend '+i);
    assert.equal(await box.locator('[data-do^="externalPause"]').count(),0);
    await fits();
    await tap('nativeInterrupt '+i+' 1');
    await untilIdle(i);
    assert.equal((await state(i)).history[2].text,'继续原生会话 '+i);
    assert.ok((await state(i)).stoppedAt);
  }
  assert.deepEqual(await effects(), before);
  await action('externalOne 0');
  await tap('nativeManage 0');
  await tap('externalOne 0');
  assert.deepEqual(await effects(), before);
  await tap('nativeManage 0');
  await tap('nativeConfirm 0');
  assert.equal(await box.count(),0);
  assert.equal(await page.evaluate(()=>current().nativeBinding), original.id);
  assert.match(await page.evaluate(()=>current().loadedInstructions), /BotMeld 受管/);
  assert.equal((await effects())[0],before[0]+1);
  assert.ok(!(await state()).linked);
  await action('external');
  await tap('externalOne 0');
  assert.equal((await effects())[0],before[0]+1);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log(width,'原生直发、代发、跟进、中断、暂停与受管转换通过');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    for (const width of [1440, 390, 320]) await exercise(browser, width);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
