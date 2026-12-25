// Run after build:ui with Playwright WebKit installed. Exercise the iOS adapter
// against a loopback fixture without loading a Keychain or contacting a device.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { until } from '../../server/test/util.ts';
import { join } from 'node:path';
import { build } from 'esbuild';
import { webkit, type Locator } from 'playwright';
import { connected, request } from '../../server/test/connected.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';

// WebKit's Playwright touchscreen exposes tap only. Replay the panel's
// cancelable touch stream and verify that competing scrollers keep ownership.
async function swipe(target: Locator, dx: number, dy: number, from = 40) {
  return target.evaluate((el, [x,y,origin]) => {
    function send(type:string, fraction:number) {
      const event = new Event(type, {bubbles:true,cancelable:true});
      Object.defineProperty(event, 'touches', {value: type === 'touchend' ? [] :
        [{clientX: origin+x*fraction, clientY: 180+y*fraction}]});
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }
    send('touchstart',0);
    const claimed = send('touchmove',.35);
    send('touchmove',1);
    send('touchend',1);
    return claimed;
  }, [dx,dy,from]);
}

// Sample the end of the animation and the next paint. Merely waiting for
// hidden misses a one-frame return to the finger's release point in WebKit.
async function expectExit(surface: Locator, target: Locator, axis: 'left' | 'top') {
  const probe = await surface.evaluateHandle((node, axis) => {
    const edge = axis === 'left' ? innerWidth : innerHeight;
    const position = () => !node.isConnected || !node.clientHeight || getComputedStyle(node).visibility === 'hidden'
      ? edge : node.getBoundingClientRect()[axis];
    const start = position();
    let end: Promise<number[]> | undefined, released = 0;
    node.addEventListener('touchend', () => {
      released = position();
      const exit = node.getAnimations().find(a => (a.effect as KeyframeEffect).getKeyframes().some(k => k.translate));
      end = exit?.finished.then(async () => {
        const atFinish = position();
        await new Promise(requestAnimationFrame);
        return [atFinish, position()];
      });
    }, {once:true});
    return async () => ({edge, start, released, frames:await end});
  }, axis);
  assert.ok(await swipe(target, axis === 'left' ? 156 : 2, axis === 'top' ? 114 : 15));
  const result = await probe.evaluate(read => read());
  await probe.dispose();
  assert.ok(Math.abs(result.released - result.start - (axis === 'left' ? 156 : 114)) < 1, JSON.stringify(result));
  assert.ok(result.frames?.every(p => p >= result.edge - 1), JSON.stringify(result));
  await surface.waitFor({state:'hidden'});
}

async function phoneFixture(t: TestContext, s: Awaited<ReturnType<typeof connected>>) {
  const device = await s.pair('ios', true);
  const browser = await webkit.launch({executablePath: webkit.executablePath()});
  t.after(() => browser.close());
  const adapter = await build({
    write:false, bundle:true, format:'iife', platform:'browser', entryPoints:['./src/mobile.ts'], globalName:'fixture',
  });
  return async (width:number, height:number, palette:string, dark:boolean) => {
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
      localStorage.setItem('dark', '${dark}');
      localStorage.setItem('palette', '${palette}');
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
    return {page,shot,errors};
  };
}

test('iOS pin boundary spans the full list while Solo slides and project members expand', {timeout:90000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna', '我的小助手');
  const project = s.cmd('home','project',{projectId:'work', name:'Work4', coordinatorName:'Alice',
    team:['Atlas','Sophia','Nova'].map(name=>({name,title:'项目成员'}))});
  await s.chat('anna','新的文献摘要已经整理好了。');
  await s.chat(project.sessionId,'已和大家对齐，下午继续推进。');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  s.cmd('anna','pinConversation',{pinned:true});
  s.cmd('notes','chat',{name:'会议笔记'});
  await s.chat('notes','明天的会议议程');
  await until(() => s.replies('notes').at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852]]) {
    for (const palette of ['inkrose','mist','berry']) {
      const {page,shot,errors} = await phone(width,height,palette,palette==='mist');
      const boundary = page.locator('.message-rows > [data-after-pins]');
      const solo = boundary.locator('.mobile-record[data-quick]');
      await solo.waitFor();
      const check = async () => {
        assert.equal(await boundary.count(),1);
        const layout = await boundary.evaluate(el => {
          const inbox = document.querySelector('.mobile-inbox')!.getBoundingClientRect();
          const list = el.parentElement!;
          const end = getComputedStyle(list,'::after');
          const regular = list.querySelector('.mobile-contact + .mobile-contact:not([data-after-pins]) > .mobile-record')!;
          const record = el.querySelector('.mobile-record')!;
          const line = getComputedStyle(record.hasAttribute('data-quick') ? el : record,'::before');
          return {
            edges:[el,list].every(n => {
              const box = n.getBoundingClientRect();
              return Math.abs(box.left-inbox.left)<.5 && Math.abs(box.right-inbox.right)<.5;
            }),
            end:end.borderTopWidth, opacity:end.opacity, color:end.borderTopColor,
            regular:getComputedStyle(regular,'::before').borderTopColor,
            width:parseFloat(line.width), expected:inbox.width,
            left:line.left,height:line.height,border:line.borderTopWidth,gradient:line.backgroundImage,
            count:[el,record].filter(n=>!['none','normal'].includes(getComputedStyle(n,'::before').content)).length,
          };
        });
        assert.ok(layout.edges && Math.abs(layout.width-layout.expected)<.5, JSON.stringify(layout));
        assert.equal(layout.end,'1px');
        assert.equal(layout.opacity,'1');
        assert.equal(layout.color,layout.regular);
        assert.equal(layout.left,'0px');
        assert.equal(layout.height,'1px');
        assert.equal(layout.border,'0px');
        assert.equal(layout.count,1);
        assert.ok(layout.gradient.includes('linear-gradient'));
      };
      await check();
      const pos=(await solo.boundingBox())!;
      await page.mouse.move(pos.x+pos.width-20,pos.y+24);
      await page.mouse.down();
      await page.mouse.move(pos.x+pos.width-112,pos.y+24,{steps:8});
      await check();
      await page.mouse.up();
      await page.locator('.mobile-contact.revealed').waitFor();
      await solo.evaluate(async el=>{await Promise.all(el.getAnimations().map(a=>a.finished));});
      await check();
      await shot(palette+'-swipe');
      await solo.tap();
      await page.getByRole('button',{name:'展开 Work4 的对话'}).tap();
      await page.locator('.mobile-contact.nested').first().waitFor();
      await check();
      await shot(palette+'-expanded');
      // Hide Solo chats. The project row now owns the pin boundary.
      await page.getByRole('button',{name:'隐藏独立对话',exact:true}).tap();
      await boundary.locator('.mobile-record:not([data-quick])').waitFor();
      await check();
      await shot(palette+'-boundary');
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }
});

test('iOS chat follows a full-screen right swipe and dismissals never flash back', {timeout: 90000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  await s.chat(project.sessionId, 'Hello');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [width, height] of [[375,667],[393,852]]) {
    const {page, errors, shot} = await phone(width,height,'inkrose',width===393);
    const root = page.locator('.workspace');
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    const home = page.locator('.home-layer');
    const chat = page.locator('main.stage');
    const log = chat.locator('.bubbles');
    const contact = home.locator('.mobile-record').filter({hasText:'Alice'});
    const settle = () => page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
    const enter = async () => {
      await contact.tap();
      await log.waitFor();
      await settle();
      assert.ok(await home.evaluate(el => el.hasAttribute('inert') && getComputedStyle(el).visibility === 'hidden'));
    };
    const interruptPush = async (trigger: Locator, selector: string) => {
      const at = await trigger.evaluate(async (node, selector) => {
        (node as HTMLButtonElement).click();
        await new Promise(requestAnimationFrame);
        const surface = document.querySelector(selector)!;
        for (const animation of surface.getAnimations()) {
          animation.pause();
          animation.currentTime = 90;
        }
        return surface.getBoundingClientRect().left;
      }, selector);
      assert.ok(at > 1 && at < width-156);
      return at;
    };
    await button('项目').tap();
    const card = page.locator('.project-card').filter({hasText:'Work4'});
    await card.tap();
    const panel = page.locator('#work-panel');
    const body = panel.locator('.panel-body:visible');
    const ready = () => panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a=>a.finished)); });
    await body.waitFor();
    await ready();
    await expectExit(panel, body, 'left');
    await interruptPush(card, '#work-panel');
    await expectExit(panel, body, 'left');
    await button('消息').tap();
    await enter();
    await page.locator('.phone-head .who').tap();
    await body.waitFor();
    await ready();
    await expectExit(panel, body, 'top');
    // The grab handle has its own pointer path. It should move the entire
    // half sheet, keeping its content height until the panel is gone.
    await page.locator('.phone-head .who').tap();
    await body.waitFor();
    await ready();
    const grip = (await panel.locator('.grip').boundingBox())!;
    const initial = (await panel.boundingBox())!;
    await page.mouse.move(width/2, grip.y+grip.height/2);
    await page.mouse.down();
    await page.mouse.move(width/2, grip.y+grip.height/2+90, {steps:4});
    const dragged = (await panel.boundingBox())!;
    assert.equal(dragged.height,initial.height);
    assert.ok(Math.abs(dragged.y-initial.y-90)<1);
    await page.mouse.up();
    await panel.waitFor({state:'hidden'});
    await button('更多会话操作').tap();
    await button('成员设置').tap();
    const profile = page.locator('.sheet-profile[open]');
    await profile.evaluate(async el => { await Promise.all(el.getAnimations().map(a=>a.finished)); });
    await expectExit(profile, profile.locator('header'), 'top');
    const input = chat.locator('#message');
    await input.fill('保留这份草稿');
    assert.equal(await swipe(input,150,12,100),false);
    await input.blur();
    assert.equal(await swipe(log,14,120,100),false);
    assert.equal(await swipe(log,-112,10,180),false);
    // Start in the middle, turn downwards after lock, then release slowly.
    const finger = await log.evaluateHandle(el => (type:string,x:number,y:number,time:number) => {
      const event = new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperty(event,'timeStamp',{value:time});
      Object.defineProperty(event,'touches',{value:type==='touchend' ? [] : [{clientX:120+x,clientY:200+y}]});
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
    const touch = (type:string,x=0,y=0,ms=0) => finger.evaluate((f,a) => f(a.type,a.x,a.y,a.ms),{type,x,y,ms});
    await touch('touchstart');
    assert.ok(await touch('touchmove',30,15,100));
    assert.ok(await touch('touchmove',90,156,400));
    assert.ok(Math.abs((await chat.boundingBox())!.x - 90) < 1);
    assert.ok(Math.abs((await home.boundingBox())!.x + (width-90)*.26) < 1);
    await shot('chat-pan');
    await touch('touchend',90,156,500);
    await settle();
    assert.equal((await chat.boundingBox())!.x,0);
    assert.equal(await input.inputValue(),'保留这份草稿');
    for (const event of ['touchcancel','pointercancel','pause']) {
      await touch('touchstart');
      await touch('touchmove',150,4,120);
      if (event === 'pause') await page.evaluate(() => document.dispatchEvent(new Event('pause')));
      else await touch(event);
      await touch('touchend');
      assert.equal((await chat.boundingBox())!.x,0);
    }
    await log.evaluate(el => {
      const pre = document.createElement('pre');
      pre.className = 'wide-sample';
      pre.style.cssText = 'width:120px;overflow-x:auto;white-space:pre';
      pre.textContent = 'X'.repeat(200);
      el.prepend(pre);
      pre.scrollLeft = 60;
    });
    const wide = log.locator('.wide-sample');
    assert.equal(await swipe(wide,150,8,110),false);
    await wide.evaluate(el => { el.scrollLeft = 0; });
    assert.ok(await swipe(wide,150,8,110));
    await page.locator('[data-phone-view=home]').waitFor();
    await enter();
    await touch('touchstart');
    await touch('touchmove',32,10,40);
    await touch('touchend',32,10,45);
    await page.locator('[data-phone-view=home]').waitFor();
    await enter();
    await button('返回').click();
    await page.locator('[data-phone-view=home]').waitFor();
    // Pause the actual push partway through, then drag back before it settles.
    const at = await interruptPush(contact, 'main.stage');
    await touch('touchstart');
    await touch('touchmove',80,6,100);
    assert.ok(Math.abs((await chat.boundingBox())!.x - at - 80)<1);
    await touch('touchmove',150,15,200);
    await touch('touchend',150,15,300);
    await page.locator('[data-phone-view=home]').waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await enter();
    assert.ok(await swipe(log,150,14,125));
    await page.locator('[data-phone-view=home]').waitFor();
    assert.equal(await root.getAttribute('data-chat-motion'),null);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS project swipes follow the six tabs and reserve the Overview column for Back', {timeout: 90000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  await s.chat(project.sessionId, 'Hello');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852]]) {
    const {page, errors, shot} = await phone(width,height,'inkrose',width===393);
    const panel = page.locator('#work-panel');
    const tabs = panel.locator('.panel-head .tabs');
    const body = panel.locator('.panel-content > :is(.board-panel,.panel-body):visible');
    const selected = tabs.locator('[aria-pressed=true]');
    const labels = ['总览','共享板','成员','工作','文件','记忆'];
    const ready = () => panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a=>a.finished)); });
    const check = async (tab:number) => {
      await tabs.locator('button').nth(tab).and(selected).waitFor();
      assert.equal(await selected.innerText(), labels[tab]);
      assert.equal(await body.count(),1);
    };
    await page.getByRole('button',{name:'项目',exact:true}).tap();
    await page.locator('.project-card').filter({hasText:'Work4'}).tap();
    await check(0);
    await ready();
    const edge = await selected.evaluate(el => el.getBoundingClientRect().right);
    assert.ok(edge > 32 && edge < width / 3);
    assert.equal(await swipe(body,12,114,width/2),false);
    const drag = await body.evaluate(el => {
      function touch(type:string, x:number, y:number) {
        const event = new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:[{clientX:x,clientY:y}]});
        el.dispatchEvent(event);
      }
      touch('touchstart',210,205);
      touch('touchmove',180,226);
      touch('touchmove',98,392);
      const left = el.getBoundingClientRect().left;
      const top = document.querySelector('.panel-top')!.getBoundingClientRect().left;
      touch('touchcancel',98,392);
      return {left,top};
    });
    assert.ok(drag.left < 0 && drag.top === 0);
    await check(0);
    assert.ok(await swipe(body,-22,4,width/2));
    await check(0);
    for (let i=1; i<labels.length; i++) {
      assert.ok(await swipe(body,-120,63,width*.65));
      await check(i);
    }
    await shot('project-memory');
    if (width===393) await page.emulateMedia({reducedMotion:'reduce'});
    // The final tab resists overscroll without wrapping or dismissing.
    assert.ok(await swipe(body,-125,4,width*.65));
    await check(5);
    for (let i=4; i>=0; i--) {
      assert.ok(await swipe(body,120,-63,edge+3));
      await check(i);
    }
    assert.ok(await swipe(body,146,30,width/2));
    await panel.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'消息',exact:true}).tap();
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const project = page.locator('.phone-head .project-route');
    await project.tap();
    await check(0);
    await ready();
    assert.ok(await swipe(body,-118,16,width/2));
    await check(1);
    assert.ok(await swipe(body,166,42,edge-3));
    await panel.waitFor({state:'hidden'});
    await project.waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS board mentions loop on one line above the keyboard without stealing the draft or panel swipe', {timeout: 70000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice',
    team:['Atlas','Sophia','Iris','Nova','Athena','Eric','One','Two','LongMemberName'].map(name=>({name,title:'测试'}))});
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852],[320,568]]) {
    const {page,errors,shot} = await phone(width,height,'inkrose',width===393);
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    await button('项目').tap();
    await page.locator('.project-card').tap();
    await page.locator('.panel-head .tabs').getByText('共享板',{exact:true}).tap();
    const input = page.locator('.board-footer textarea');
    const strip = page.locator('.mention-strip');
    const chips = strip.locator('button');
    const text = '共享板草稿\n'.repeat(12)+'光标行';
    await button('提及团队成员').tap();
    await input.fill(text);
    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length,el.value.length));
    await page.evaluate(() => {
      Object.defineProperties(visualViewport!,{
        height:{configurable:true,value:288},offsetTop:{configurable:true,value:23},
      });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--viewport-height') === '288px');
    await page.waitForFunction(() => {
      const f = document.querySelector<HTMLTextAreaElement>('.board-footer textarea')!;
      return f.scrollHeight - f.scrollTop - f.clientHeight < 2;
    });
    assert.equal(await chips.count(),10);
    assert.equal(await chips.first().innerText(),'Alice');
    assert.equal(await chips.first().getAttribute('aria-description'),'项目协调者');
    assert.equal(await strip.locator('svg').count(),1);
    assert.equal(await swipe(chips.first(),120,12,18),false);
    await chips.first().tap();
    await chips.nth(1).tap();
    assert.equal(await strip.locator('[aria-pressed=true]').count(),2);
    assert.ok(await input.evaluate(el => document.activeElement === el));
    const box = (await strip.boundingBox())!;
    assert.equal(new Set(await chips.evaluateAll(els=>els.map(el=>el.getBoundingClientRect().y))).size,1);
    assert.ok(box.height <= 40);
    const last = chips.last();
    const gesture = async (sign:number) => {
      const step = parseFloat(await strip.evaluate(el => (el as HTMLElement).style.getPropertyValue('--step')));
      const x = box.x+box.width/2 - sign*step/2, y = box.y+box.height/2;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+sign*step,y,{steps:5});
      await page.mouse.up();
    };
    await gesture(1);
    await page.waitForFunction(() => {
      const r = document.querySelector('.mention-strip')!;
      return Math.abs(r.lastElementChild!.getBoundingClientRect().x - r.getBoundingClientRect().x)<1;
    });
    assert.equal(await strip.locator('[aria-pressed=true]').count(),2);
    await last.tap();
    await gesture(-1);
    assert.equal(await strip.locator('[aria-pressed=true]').count(),3);
    await shot('board-keyboard');
    const field = (await input.boundingBox())!, send = (await page.locator('.board-footer .send').boundingBox())!;
    assert.ok(box.y >= 23 && box.y+box.height <= field.y && field.y + field.height <= send.y && send.y+send.height <= 311);
    await button('完成提及').tap();
    assert.equal(await chips.count(),3);
    assert.equal(await input.inputValue(), text);
    assert.ok(await input.evaluate(el => document.activeElement === el));
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height');
      Reflect.deleteProperty(visualViewport!, 'offsetTop');
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await page.locator('.board-switch').waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS tabbed sheets use the visible page for swipes, keeping Back available from the left', {timeout:45000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852]]) {
    const {page, errors} = await phone(width,height,'inkrose',width===393);
    const sheet = page.locator('dialog.app-sheet[open]');
    const body = sheet.locator('.sheet-body:visible');
    const selected = body.locator('[data-page-tabs]').first().locator('button[aria-pressed=true]');
    const exercise = async (left: boolean) => {
      await selected.waitFor();
      const first = await selected.innerText();
      assert.equal(await swipe(body,14,-115,width/2),false);
      assert.ok(await swipe(body,-112,39,width/2));
      const second = await selected.innerText();
      assert.notEqual(second,first);
      // A leftward swipe on the last tab, even from the right edge, stays put.
      assert.ok(await swipe(body,-125,4,width-9));
      assert.equal(await selected.innerText(),second);
      assert.ok(await swipe(body,118,48,width/2));
      assert.equal(await selected.innerText(),first);
      if (left) assert.ok(await swipe(body,-118,20,width/2));
      assert.ok(await swipe(body,142,20,left ? 43 : width/2));
      await sheet.waitFor({state:'hidden'});
    };
    await page.locator('.mobile-inbox').tap();
    await exercise(false);
    await page.getByRole('button',{name:'我的',exact:true}).tap();
    await page.getByRole('button',{name:'状态概览',exact:true}).tap();
    await exercise(true);
    await page.getByRole('button',{name:'缓存管理',exact:true}).tap();
    await exercise(true);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS project panels return by level and sheets stay selectable only where intended', {timeout: 230000}, async t => {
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
  const phone = await phoneFixture(t,s);
  for (const [width, height] of [[375,667], [393,852], [320,568], [430,932]]) {
    const at = Date.now()+150;
    const timers = ['核对表格', '整理报告', '核实时间', '检查合成帧边缘清晰度，记录异常帧编号。', '查看实验结果'].map((text,i) =>
      s.app.work.board.command({kind:'remind',id:'phoneTimer'+width+'t'+i,sessionId:project.sessionId,mode:'alert',text,at}));
    await until(() => Date.now() >= at);
    await s.app.sweep();
    const {page,shot,errors} = await phone(width,height,
      width === 430 ? 'berry' : width === 320 ? 'mist' : 'inkrose', height === 852);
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
      const tier = fraction === .382 ? 'sm' : fraction === .618 ? 'md' : 'lg';
      const expected = tier === 'sm' ? Math.max(272, height * fraction) : height * fraction;
      assert.equal(await sheet.getAttribute('data-tier'), tier);
      assert.ok(await sheet.evaluate(el => el.parentElement === document.body && !el.closest('[inert]')));
      assert.ok(Math.abs(size.height - expected) < 1, JSON.stringify({width,height,size,expected}));
      assert.ok(height - size.height >= 64);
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
    assert.ok(await swipe(panel.locator('.panel-body:visible'), 156, -70, width/2));
    await folder('notes').waitFor();
    await panelBack.tap();
    await folder('drafts').waitFor();
    assert.ok(await swipe(panel.locator('.panel-body:visible'), 156, 60, 12));
    await panel.waitFor({state:'hidden'});
    await button('消息').tap();
    await page.locator('.mobile-record').filter({hasText:'会议笔记'}).click({button:'right'});
    await expectSheet(.618);
    await fits();
    await sheet.getByText('重命名', {exact:true}).tap();
    await sheet.locator('input').waitFor();
    await fits('.sheet-body:not([hidden])');
    assert.equal(await sheet.getAttribute('data-tier'), 'md');
    assert.ok(await swipe(sheet.locator('header'), -92, 3, width-10));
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
    await page.locator('main .timer-alert').getByText('查看实验结果').waitFor();
    const pill = page.locator('.unread-timers');
    await pill.waitFor();
    await button('一键已读').waitFor();
    assert.equal(await page.locator('main .timer-alert').count(),2);
    await page.locator('.timer-fold[aria-expanded=false]').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('main .timer-alert')].some(el=>el.getAttribute('data-unread')==='false'));
    assert.ok(await pill.evaluate(el => el.scrollWidth <= el.clientWidth+1 &&
      el.querySelectorAll('button').length===2 && el.getBoundingClientRect().height < 50));
    await page.waitForFunction(() => {
      const log = document.querySelector('.bubbles')!;
      return log.getBoundingClientRect().top >= document.querySelector('.unread-timers')!.getBoundingClientRect().bottom;
    });
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.querySelectorAll('main .timer-alert')).flatMap(el =>
        el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{}))));
    });
    await shot('reminder');
    await pill.locator('button').first().tap();
    await page.locator('.timer-fold[aria-expanded=true]').waitFor();
    await page.locator('main .timer-alert').nth(4).waitFor();
    await shot('reminder-open');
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
    const selected = tabs.locator('button[aria-pressed=true]');
    assert.equal(await tabs.locator('button').count(),4);
    assert.ok(await swipe(work,-125,23,width/2));
    await tabs.locator('button').nth(1).and(selected).waitFor();
    assert.ok(await swipe(work,128,34,width/2));
    await tabs.locator('button').first().and(selected).waitFor();
    assert.ok(await swipe(work, 160, 50,width/2));
    await panel.waitFor({state:'hidden'});
    await who.waitFor();
    await page.locator('.phone-head .project-route').click({button:'right'});
    await expectSheet(.618);
    assert.equal(await sheet.locator('.item').count(), 6);
    await fits();
    await shot('members');
    await page.evaluate(() => document.dispatchEvent(new Event('pause')));
    await closed();
    for (const action of ['close', 'backdrop', 'pull', 'search', 'pause', 'left', 'right']) {
      await button('更多会话操作').tap();
      await expectSheet(.382);
      assert.equal(await sheet.getAttribute('data-tier'), 'sm');
      assert.equal(await sheet.getByText(/切换工作栏|打开导航/).count(), 0);
      await fits();
      if (action === 'close') await shot('menu');
      if (action === 'close') await sheet.getByRole('button', {name:'取消'}).tap();
      if (action === 'backdrop') await page.touchscreen.tap(8, 40);
      if (action === 'pause') await page.evaluate(() => document.dispatchEvent(new Event('pause')));
      if (action === 'left') assert.ok(await swipe(sheet.locator('.sheet-body'),90,5,12));
      if (action === 'right') assert.ok(await swipe(sheet.locator('.sheet-body'),-96,5,width-12));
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
        await expectSheet(.854);
        const field = sheet.getByRole('searchbox');
        const usable = await sheet.evaluate(el => {
          const root = document.documentElement;
          root.toggleAttribute('data-soft-keyboard',true);
          root.style.setProperty('--viewport-height','360px');
          root.style.setProperty('--viewport-bottom',innerHeight-360+'px');
          const r = el.getBoundingClientRect();
          root.removeAttribute('data-soft-keyboard');
          root.style.removeProperty('--viewport-height');
          root.style.removeProperty('--viewport-bottom');
          return [r.top,r.height];
        });
        assert.deepEqual(usable,[44,316]);
        await field.fill('Alice');
        assert.equal(await swipe(field, 120, 0, 10), false);
        await field.evaluate(el => {
          el.addEventListener('blur', () => {
            document.body.dataset.blurred = String(!!el.closest('dialog[open]'));
          }, {once:true});
        });
        await field.selectText();
        assert.equal(await field.evaluate(el => (el as HTMLInputElement).selectionEnd), 5);
        if (width === 375) await page.touchscreen.tap(8,40);
        else await button('关闭窗口').tap();
        await closed();
        assert.equal(await page.getAttribute('body','data-blurred'),'true');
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
    await page.locator('.phone-plus').tap();
    await expectSheet(.382);
    await shot('actions');
    await page.evaluate(() => document.dispatchEvent(new Event('pause')));
    await closed();
    await page.locator('main .message-more').first().tap();
    await expectSheet(.382);
    await fits();
    await shot('message-menu');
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
    assert.equal(await button('服务器与设备').evaluate(el => getComputedStyle(el).webkitUserSelect),'none');
    await button('服务器与设备').tap();
    await expectSheet(.854);
    await shot('devices');
    await sheet.evaluate(el => el.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:2,clientY:innerHeight-2})));
    assert.equal(await sheet.count(),1);
    const grab = (await sheet.locator('header').boundingBox())!;
    await page.mouse.move(width/2,grab.y+10);
    await page.mouse.down();
    await page.mouse.move(width/2,grab.y+41);
    assert.ok(await sheet.evaluate(el => el.classList.contains('pulling')));
    await page.evaluate(() => document.dispatchEvent(new Event('pause')));
    assert.ok(await sheet.evaluate(el => !el.classList.contains('pulling') && !(el as HTMLElement).style.translate));
    await page.mouse.up();
    const label = sheet.locator('.notice > div').first();
    assert.equal(await label.evaluate(el => getComputedStyle(el).webkitUserSelect), 'none');
    // Simulate an iOS selection arriving after the opening animation.
    await label.evaluate(el => {
      getSelection()?.selectAllChildren(el);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.waitForFunction(() => !getSelection()?.rangeCount);
    const ranges = await label.evaluate(el => {
      const plain = document.createElement('span');
      plain.className = 'plain';
      plain.textContent = 'Copy';
      el.append(plain);
      const sel = getSelection()!;
      const node = el.firstChild!;
      const check = () => {
        const before = sel.rangeCount;
        document.dispatchEvent(new Event('selectionchange'));
        return [before, sel.rangeCount];
      };
      sel.collapse(node,0);
      const collapsed = check();
      sel.setBaseAndExtent(plain.firstChild!,2,node,0);
      const cross = check();
      sel.selectAllChildren(plain);
      const copy = check();
      sel.removeAllRanges();
      plain.remove();
      return {collapsed,cross,copy};
    });
    assert.deepEqual(ranges,{collapsed:[1,0],cross:[1,0],copy:[1,1]});
    const body = sheet.locator('.sheet-body');
    await body.evaluate(el => {
      const pre = document.createElement('pre');
      pre.style.cssText = 'display:block;width:90px;white-space:pre;overflow-x:auto';
      pre.innerHTML = '<span style="display:inline-block;width:940px">Example</span>';
      pre.className = 'pan-code';
      el.prepend(pre);
      pre.scrollLeft = 35;
    });
    assert.ok(await body.locator('.pan-code').evaluate(el => el.scrollLeft > 0 && el.scrollWidth > el.clientWidth));
    assert.equal(await swipe(body.locator('.pan-code'),100,5,8),false);
    assert.equal(await swipe(body.locator('.pan-code'),-100,5,width-8),false);
    await body.locator('.pan-code').evaluate(el => el.remove());
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(await body.evaluate(el => el.scrollTop > 0));
    assert.equal(await swipe(body,0,110),false);
    await page.evaluate(() => {
      document.dispatchEvent(new Event('pause'));
      document.dispatchEvent(new Event('resume'));
    });
    await button('关闭窗口').tap();
    await closed();
    await button('服务器与设备').tap();
    await expectSheet(.854);
    assert.ok(await swipe(sheet.locator('.sheet-body'), 2, 105));
    await closed();
    await page.evaluate(() => localStorage.setItem('language', 'en'));
    await page.reload();
    await contact.tap();
    await checkActions('Camera');
    await page.locator('.phone-head .project-route').tap();
    await tabs.waitFor();
    await settle();
    assert.ok(await tabs.evaluate(el => el.scrollWidth > el.clientWidth && el.hasAttribute('data-after')));
    const edge = await tabs.locator('button').first().evaluate(el => el.getBoundingClientRect().right);
    const memory = tabs.getByRole('button', {name:'Memory', exact:true});
    await memory.tap();
    await page.waitForFunction(() => document.querySelector('.panel-head .tabs[data-before]:not([data-after])'));
    await shot('tabs-en');
    assert.ok(await swipe(panel.locator('.panel-body:visible'),150,16,edge-3));
    await panel.waitFor({state:'hidden'});
    assert.deepEqual(errors, []);
    await page.close();
    for (const [i,timer] of timers.entries()) s.app.work.board.command({kind:'cancelReminder',
      sessionId:project.sessionId,id:'clearTimer'+width+'t'+i,reminderId:timer.reminderId});
  }
});
