// Run after build:ui with Playwright WebKit installed. Exercise the iOS adapter
// against a loopback fixture without loading a Keychain or contacting a device.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { until } from '../../server/test/util.ts';
import { join } from 'node:path';
import { build } from 'esbuild';
import { webkit, type Locator } from 'playwright';
import { connected, request } from '../../server/test/connected.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';

// WebKit's Playwright touchscreen exposes tap only. Replay the panel's
// cancelable touch stream and verify that competing scrollers keep ownership.
async function swipe(target: Locator, dx: number, dy: number) {
  return target.evaluate((el, [x,y]) => {
    function send(type:string, fraction:number) {
      const event = new Event(type, {bubbles:true,cancelable:true});
      Object.defineProperty(event, 'touches', {value: type === 'touchend' ? [] :
        [{clientX: 40+x*fraction, clientY: 180+y*fraction}]});
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }
    send('touchstart',0);
    const claimed = send('touchmove',.35);
    send('touchmove',1);
    send('touchend',1);
    return claimed;
  }, [dx,dy]);
}

test('iOS project panels return by level and sheets stay selectable only where intended', {timeout: 150000}, async t => {
  const s = await connected(t, Date.now, [], undefined, {chatEngines:engineFixture(t), harness:{}});
  t.after(() => s.server.close());
  const project = s.cmd('home', 'project', {
    projectId:'study', name:'Study', coordinatorName:'Alice',
    team:['Atlas','Sophia','Iris','Nova','Athena'].map(name => ({name, title:'项目成员的完整分工'})),
  });
  s.cmd('home', 'project', {projectId:'long', name:'General_Control', coordinatorName:'Iric'});
  const root = s.w.files.workspace({kind:'project', id:'study'});
  mkdirSync(join(root,'drafts','notes'), {recursive:true});
  writeFileSync(join(root,'drafts','notes','test.md'), '# Hello');
  const report = s.task(project.sessionId!, '项目报告', 'deliver');
  await until(() => !!s.l.task(report).reports.length);
  await s.chat(project.sessionId, 'Hello');
  s.cmd('notes', 'chat', {name:'会议笔记'});
  await s.chat('notes', '会议笔记');
  const device = await s.pair('ios', true);
  const browser = await webkit.launch({executablePath: webkit.executablePath()});
  t.after(() => browser.close());
  const adapter = await build({
    write:false, bundle:true, format:'iife', platform:'browser', entryPoints:['./src/mobile.ts'], globalName:'fixture',
  });
  for (const [width, height] of [[375,667], [393,852], [320,568]]) {
    const page = await browser.newPage({viewport:{width,height}, isMobile:true, hasTouch:true, deviceScaleFactor:2});
    page.setDefaultTimeout(6500);
    const errors: Error[] = [];
    page.on('pageerror', e => errors.push(e));
    await page.exposeFunction('respond', async ({action, path, body, kind}: {
      action:string; path?:string; body?:string; kind?:string;
    }) => {
      if (action === 'api') return request(device.c, '/' + path, body ? JSON.parse(body) : undefined);
      if (action === 'restore') return {
        origin:'https://example.invalid', deviceId:device.id, instanceId:'test', manage:true, persistent:true, name:'Phone',
      };
      if (action === 'permission') return 'ask';
      if (kind === 'list' && action.endsWith('Cache')) return {directory:'mock', items:[]};
      if (action === 'drafts') return '';
      return null;
    });
    await page.addInitScript({content:adapter.outputFiles[0].text + `
      let frame;
      window.botmeld = fixture.mobilePlatform({
        addListener: async (_, handler) => { frame = handler },
        invoke: async args => {
          if (args.action === 'watch')
            setTimeout(() => frame({kind:'socket',name:'events',state:'ready',key:args.key}), 0);
          return {data: await window.respond(args)};
        }
      });
      localStorage.setItem('dark', '${height === 852}');
      localStorage.setItem('palette', 'inkrose');
    `});
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1') return route.abort();
      return route.fulfill({path: join('build/ui', url.pathname === '/' ? 'index.html' : url.pathname)});
    });
    await page.goto('http://127.0.0.1/');
    const shot = async (name:string) => {
      if (process.env.BM_SCREENSHOTS) await page.screenshot({path:join(process.env.BM_SCREENSHOTS, width+'-'+name+'.png')});
    };
    const sheet = page.locator('dialog.sheet[open]');
    const button = (name: string) => page.getByRole('button', {name, exact:true});
    const expectSheet = async (fraction: number) => {
      await sheet.waitFor();
      const size = await sheet.evaluate(async el => {
        await Promise.all(el.getAnimations().map(a => a.finished));
        const box = el.getBoundingClientRect();
        return {bottom:box.bottom, height:box.height, left:box.left, right:box.right,
          focused:el === document.activeElement, outline:getComputedStyle(el).outlineStyle};
      });
      assert.ok(Math.abs(size.height - height * fraction) < 1);
      assert.ok(Math.abs(size.bottom - height) < 1);
      assert.equal(size.left, 0);
      assert.equal(size.right, width);
      assert.ok(size.focused);
      assert.equal(size.outline, 'none');
      assert.equal(await page.locator('.app-hint').count(), 0);
      assert.equal(await page.evaluate(() => getSelection()?.toString()), '');
    };
    const fits = async (selector = '.sheet-body') => {
      const overflow = await sheet.locator(selector).evaluate(el =>
        Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth));
      assert.ok(overflow <= 1, `${selector} exceeds ${width}×${height} by ${overflow}px`);
    };
    const closed = async () => {
      await sheet.waitFor({state:'hidden'});
      assert.equal(await page.locator('.app-hint').count(), 0);
    };
    const panel = page.locator('#work-panel');
    const panelBack = panel.locator('.panel-caption').getByRole('button',{name:'返回',exact:true});
    const tabs = panel.locator('.panel-head .tabs');
    const settle = () => panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
    await button('项目').tap();
    const card = page.locator('.project-card').filter({hasText:'Study'});
    const longName = page.locator('.project-card strong').filter({hasText:'General_Control'});
    await longName.waitFor();
    assert.ok(await longName.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await card.locator('.team-stack .avatar').count(), 4);
    assert.equal(await card.locator('.stack-extra').innerText(), '+2');
    await page.locator('.mobile-deck').evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
    await shot('projects');
    await card.tap();
    await panelBack.waitFor();
    await settle();
    assert.equal(await panel.getByLabel('关闭右栏').count(),0);
    assert.equal(await tabs.locator('button').count(),6);
    if (width >= 375) assert.ok(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await swipe(tabs, 145, 25), false);
    const file = panel.getByText('项目报告.md',{exact:true});
    await file.waitFor();
    await shot('workbench');
    await file.tap();
    await panel.locator('.report .rich').waitFor();
    await shot('report');
    const code = panel.locator('.report .rich');
    await code.evaluate(el => {
      const pre = document.createElement('pre');
      pre.style.cssText = 'width:100px;white-space:pre;overflow:auto';
      pre.textContent = 'A'.repeat(120);
      pre.className = 'wide-test';
      el.append(pre);
    });
    assert.equal(await swipe(code.locator('.wide-test'), 145, 25), false);
    await panelBack.tap();
    const folder = (name:string) => panel.locator('.panel-body:visible .item').getByText(name,{exact:true});
    await folder('drafts').tap();
    await folder('notes').tap();
    await folder('test.md').tap();
    await panel.locator('.project-file').waitFor();
    await page.keyboard.press('Escape');
    await folder('test.md').waitFor();
    assert.ok(await swipe(panel.locator('.panel-body:visible'), 156, -70));
    await folder('notes').waitFor();
    await panelBack.tap();
    await folder('drafts').waitFor();
    assert.ok(await swipe(panel.locator('.panel-body:visible'), 156, 60));
    await panel.waitFor({state:'hidden'});
    await button('消息').tap();
    await page.locator('.mobile-record').filter({hasText:'会议笔记'}).click({button:'right'});
    await expectSheet(.618);
    await fits();
    await sheet.getByText('重命名', {exact:true}).tap();
    await sheet.locator('input').waitFor();
    await fits('.sheet-body:not([hidden])');
    await button('返回上一页').tap();
    await sheet.getByText('删除独立对话', {exact:true}).tap();
    await sheet.getByText('确认删除', {exact:true}).waitFor();
    await fits('.sheet-body:not([hidden])');
    await button('关闭窗口').tap();
    await closed();
    const contact = page.locator('.mobile-record').filter({hasText:'Alice'});
    await contact.click({button:'right'});
    await expectSheet(.382);
    await fits();
    await button('关闭窗口').tap();
    await closed();
    await contact.tap();
    const who = page.locator('.phone-head .who');
    await who.tap();
    await panel.getByLabel('关闭右栏').waitFor();
    await settle();
    assert.ok(Math.abs((await panel.boundingBox())!.height - height * .618) < 1);
    await shot('bot');
    const work = panel.locator('.panel-body:visible');
    assert.ok(await swipe(work, 15, 120));
    await panel.waitFor({state:'hidden'});
    await who.tap();
    await button('展开工作面板').tap();
    await panelBack.waitFor();
    await settle();
    assert.equal(await panel.getByLabel('关闭右栏').count(),0);
    await shot('bot-full');
    assert.ok(await swipe(work, 160, 50));
    await panel.waitFor({state:'hidden'});
    await who.waitFor();
    await page.locator('.phone-head .project-route').click({button:'right'});
    await expectSheet(.618);
    assert.equal(await sheet.locator('.item').count(), 6);
    await fits();
    await button('关闭成员列表').tap();
    await closed();
    for (const action of ['close', 'backdrop', 'pull', 'search']) {
      await button('更多会话操作').tap();
      await expectSheet(.382);
      assert.equal(await sheet.getAttribute('data-tier'), 'sm');
      assert.equal(await sheet.getByText(/切换工作栏|打开导航/).count(), 0);
      await fits();
      if (action === 'close') await shot('menu');
      if (action === 'close') await sheet.getByRole('button', {name:'取消'}).tap();
      if (action === 'backdrop') await page.touchscreen.tap(8, 40);
      if (action === 'pull') {
        const header = (await sheet.locator('header').boundingBox())!;
        await page.mouse.move(width / 2, header.y + 10);
        await page.mouse.down();
        await page.mouse.move(width / 2, header.y + 100, {steps:5});
        await page.mouse.up();
      }
      if (action === 'search') {
        await sheet.getByRole('button', {name:'搜索'}).tap();
        await page.locator('.sheet-search').waitFor();
        await expectSheet(.618);
        const field = sheet.getByRole('searchbox');
        await field.fill('Alice');
        await field.selectText();
        assert.equal(await field.evaluate(el => (el as HTMLInputElement).selectionEnd), 5);
        await button('关闭窗口').tap();
      }
      await closed();
    }
    const checkActions = async (camera: string) => {
      await page.evaluate(() => {
        document.addEventListener('focusin', event => {
          if (event.target instanceof Element && event.target.closest('.phone-actions button'))
            document.body.dataset.autoFocused = 'true';
        }, {capture:true, once:true});
      });
      await page.locator('.phone-plus').tap();
      await expectSheet(.382);
      assert.equal(await page.getAttribute('body','data-auto-focused'), null);
      assert.equal(await sheet.locator('div > button').count(), 6);
      assert.equal(await button(camera).evaluate(el => el.matches(':focus-visible')), false);
      await fits(':scope > div');
      const clearance = await sheet.evaluate(el => {
        const range = document.createRange();
        const top = el.querySelector(':scope > button')!.getBoundingClientRect().top;
        return Math.min(...Array.from(el.querySelectorAll('div > button'), button => {
          range.selectNodeContents(button);
          return top - range.getBoundingClientRect().bottom;
        }));
      });
      assert.ok(clearance >= 6, `Only ${clearance}px before Cancel`);
      await sheet.locator(':scope > button').tap();
      await closed();
    };
    await checkActions('拍照');
    await page.locator('main .message-more').first().tap();
    await expectSheet(.618);
    await fits();
    await sheet.getByText('取消', {exact:true}).tap();
    await closed();
    await page.locator('.phone-head button[aria-label="返回"]').tap();
    await button('我的').tap();
    await button('状态概览').tap();
    await expectSheet(.618);
    await sheet.getByText('服务连接', {exact:true}).tap();
    await fits('.monitor-overlay');
    await button('关闭窗口').tap();
    await closed();
    await button('服务器与设备').tap();
    await expectSheet(.618);
    const label = sheet.locator('.notice > div').first();
    assert.equal(await label.evaluate(el => getComputedStyle(el).webkitUserSelect), 'none');
    // Simulate an iOS selection arriving after the opening animation.
    await label.evaluate(el => {
      getSelection()?.selectAllChildren(el);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.waitForFunction(() => getSelection()?.isCollapsed);
    const body = sheet.locator('.sheet-body');
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(await body.evaluate(el => el.scrollTop > 0));
    await page.evaluate(() => {
      document.dispatchEvent(new Event('pause'));
      document.dispatchEvent(new Event('resume'));
    });
    await button('关闭窗口').tap();
    await closed();
    await button('服务器与设备').tap();
    await expectSheet(.618);
    await page.touchscreen.tap(8, 40);
    await closed();
    await page.evaluate(() => localStorage.setItem('language', 'en'));
    await page.reload();
    await contact.tap();
    await checkActions('Camera');
    await page.locator('.phone-head .project-route').tap();
    await tabs.waitFor();
    await settle();
    assert.ok(await tabs.evaluate(el => el.scrollWidth > el.clientWidth && el.hasAttribute('data-after')));
    const memory = tabs.getByRole('button', {name:'Memory', exact:true});
    await memory.tap();
    await page.waitForFunction(() => document.querySelector('.panel-head .tabs[data-before]:not([data-after])'));
    await shot('tabs-en');
    assert.deepEqual(errors, []);
    await page.close();
  }
});
