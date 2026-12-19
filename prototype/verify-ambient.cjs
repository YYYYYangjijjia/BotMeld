const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 804}});
    page.setDefaultTimeout(3500);
    const click = action => page.locator('[data-do="' + action + '"]:visible').first().click();
    const scroll = () => page.locator('#flow').evaluate(el => el.scrollTop);
    const tint = () => page.locator('#chat').evaluate(el => el.style.getPropertyValue('--companion-tint'));
    const animated = () => page.locator('#chat').evaluate(el => getComputedStyle(el, '::before').animationName);
    await page.goto(pathToFileURL(join(__dirname, 'BotMeld.html')).href + '#chat=a');
    await click('switchMode');
    const head = page.locator('#chat header .identity');
    const before = await head.boundingBox();
    const hue = await tint();
    assert.equal(await page.getAttribute('body','data-ambient'), 'still');
    await page.fill('#send textarea', '这是一份草稿');
    await page.locator('#flow').evaluate(el => { el.scrollTop = 95; });
    const position = await scroll();
    assert.equal(position, 95);
    assert.ok(await page.locator('.pet-head').evaluate(el => getComputedStyle(el).position === 'absolute'));
    assert.deepEqual(await head.boundingBox(), before);
    assert.equal(await head.evaluate(el => getComputedStyle(el).opacity), '1');
    assert.equal(await page.locator('.pet-stage').evaluate(el => getComputedStyle(el).backgroundImage), 'none');
    await page.locator('.bot-face').evaluate(el => el.classList.add('is-busy'));
    assert.equal(await page.locator('.pet-stage').evaluate(el => getComputedStyle(el, '::after').content), 'none');
    await page.locator('.bot-face').evaluate(el => el.classList.remove('is-busy'));
    assert.notEqual(await page.locator('#flow').evaluate(el => getComputedStyle(el).maskImage), 'none');
    await click('backgroundMenu');
    await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#ambientOptions'));
    for (const mode of ['plain', 'still', 'motion']) {
      await click('backgroundMenu');
      await click('ambient ' + mode);
      assert.equal(await page.getAttribute('body','data-ambient'), mode);
      assert.equal(await scroll(), position);
      assert.equal(await page.inputValue('#send textarea'), '这是一份草稿');
      assert.equal(await animated(), mode === 'motion' ? 'ambient-drift' : 'none');
    }
    await page.emulateMedia({reducedMotion: 'reduce'});
    assert.equal(await animated(), 'none');
    await click('go papers');
    assert.notEqual(await tint(), hue);
    await page.reload();
    assert.equal(await page.getAttribute('body','data-ambient'), 'motion');
    for (const action of ['menu', 'panel']) {
      const button = page.locator('[data-do="' + action + '"]:visible');
      assert.equal(await button.count(), 1);
      await click(action);
      assert.equal(await button.count(), 1);
      assert.ok(await page.isVisible('#chat [data-do="' + action + '"]'));
      await click(action);
    }
    await page.setViewportSize({width: 1080, height: 720});
    await page.locator('#split-right').press('ArrowLeft');
    await click('theme');
    await click('ambient plain');
    assert.equal(await page.getAttribute('body','data-ambient'), 'plain');
    await page.keyboard.press('Escape');
    await page.locator('#split-right').press('End');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 390, height: 844});
    assert.equal(await page.locator('#ambientToggle:visible, .fold-nav:visible').count(), 0);
    console.log('Bot 顶部、阅读位置、草稿、背景模式、动效和导航切换通过');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
