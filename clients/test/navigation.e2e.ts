import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';

test(
  'narrow navigation restores the project, Bot sheet, audience, draft and staged file',
  { timeout: 50000 },
  async (t) => {
    const server = await connected(t);
    t.after(() => server.server.close());
    server.cmd('home', 'project', {
      projectId: 'sample',
      name: '课题组',
      coordinatorName: 'Alice',
      team: [{ name: 'Bob', title: '数据分析' }],
    });
    const { page: p, size, close, shot } = await desktop();
    t.after(close);
    await pair(p, server.server.port, await server.invite(server.admin, true));
    const who = p.locator('main .who');
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const composer = p.locator('main #message');
    const grip = p.locator('aside .grip');
    const roster = p.locator('aside .team-roster');
    const work = p.locator('.show-right .right');
    const drag = async (dy: number) => {
      await p.waitForFunction(() => !document.querySelector('aside')!.getAnimations().length);
      const rect = (await grip.boundingBox())!;
      const x = rect.x + rect.width / 2,
        y = rect.y + rect.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x, y + dy, { steps: 5 });
      await p.mouse.up();
    };
    await who.filter({ hasText: 'Alice' }).waitFor();
    await composer.fill('你好');
    await composer.press('Enter');
    await p.locator('main .theirs').filter({ hasText: '你好' }).waitFor();
    await size(390, 805);
    await p.reload();
    const home = p.locator('.mobile-home');
    await home.locator('.mobile-record').filter({ hasText: 'Alice' }).waitFor();
    assert.equal(await home.locator('.mobile-record').filter({ hasText: 'Bob' }).count(), 0);
    await home.locator('.mobile-record').first().click();
    await composer.fill('私聊草稿');
    await p
      .getByLabel('选择文件')
      .setInputFiles({ name: '附录.md', mimeType: 'text/markdown', buffer: Buffer.from('notes') });
    await p.locator('main .scope').click();
    await composer.fill('共享板草稿');
    await who.click();
    await p.locator('.half-work .grip').waitFor();
    await shot('phone-work');
    await drag(-120);
    await shot('phone-work-full');
    await work.getByRole('button', { name: '缩小工作面板' }).waitFor();
    await work
      .locator('.panel-body:visible')
      .getByRole('button', { name: /课题组/ })
      .click();
    await roster.waitFor();
    assert.match(await roster.locator('button').first().innerText(), /Alice.*协调/s);
    assert.match(await roster.locator('button').first().getAttribute('title') ?? '', /协调者/);
    await roster.locator('button').filter({ hasText: 'Bob' }).click();
    await who.filter({ hasText: 'Bob' }).waitFor();
    assert.equal(await composer.inputValue(), '');
    await button('返回').click();
    await roster.waitFor();
    await work.getByRole('button', { name: '返回', exact: true }).click();
    await work.getByRole('button', { name: '缩小工作面板' }).waitFor();
    await drag(115);
    await p.locator('.half-work .grip').waitFor();
    await drag(115);
    await work.waitFor({ state: 'hidden' });
    assert.equal(await who.innerText(), 'Alice');
    assert.equal(await composer.inputValue(), '共享板草稿');
    await p.locator('main .scope').click();
    assert.equal(await composer.inputValue(), '私聊草稿');
    await button('移除 附录.md').waitFor();
    const link = p.locator('.project-route');
    await link.hover();
    await p.mouse.down();
    await p.locator('.quick-members[open]').waitFor();
    await p.mouse.up();
    await p.locator('.quick-members button').filter({ hasText: 'Bob' }).click();
    await who.filter({ hasText: 'Bob' }).waitFor();
    await button('返回').click();
    await who.filter({ hasText: 'Alice' }).waitFor();
    await button('返回').click();
    await home.getByRole('button', { name: '项目', exact: true }).click();
    await shot('phone-projects');
    await home.getByRole('button', { name: /课题组/ }).click();
    await roster.waitFor();
    await work.getByRole('button', { name: '返回', exact: true }).click();
    await home.getByRole('heading', { name: '项目' }).waitFor();
    await home.getByRole('button', { name: '消息', exact: true }).click();
    assert.equal(await home.locator('.mobile-record').filter({ hasText: 'Bob' }).count(), 0);
  },
);

test('phone message actions, WebKit viewport and background navigation', { timeout: 50000 }, async (t) => {
  const server = await connected(t);
  t.after(() => server.server.close());
  server.w.register('anna', 'Anna');
  const { page: p, size, close, shot } = await desktop();
  t.after(close);
  await pair(p, server.server.port, await server.invite(server.admin, true));
  const composer = p.locator('main #message');
  await composer.fill('我的第一条消息');
  await composer.press('Enter');
  await p.locator('main .theirs').filter({ hasText: '我的第一条消息' }).waitFor();
  await size(320, 568);
  await p.reload();
  const home = p.locator('.mobile-home');
  const contact = home.locator('.mobile-record').filter({ hasText: 'Anna' });
  await contact.waitFor();
  await home.getByRole('button', { name: '找人或新建全局助手' }).click();
  await home.getByRole('button', { name: /Anna/ }).waitFor();
  await home.getByRole('button', { name: '找人或新建全局助手' }).click();
  await shot('phone-small');
  await home.getByRole('button', { name: '我的', exact: true }).click();
  await home.getByRole('button', { name: '状态概览' }).waitFor();
  await home.getByRole('button', { name: '切换明暗' }).click();
  await shot('phone-me');
  await home.getByRole('button', { name: '消息', exact: true }).click();
  await contact.click();
  const bubble = p.locator('main .mine .bubble').first();
  await bubble.hover();
  await p.mouse.down();
  const menu = p.locator('.message-sheet[open]');
  await menu.waitFor({ timeout: 2500 });
  await p.mouse.up();
  for (const name of ['引用', '复制消息', '撤回消息', '修改消息']) {
    await menu.getByRole('button', { name }).waitFor();
  }
  await shot('phone-menu');
  await p.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await p.locator('main .mine .message-more').first().click();
  await menu.getByRole('button', { name: '引用' }).click();
  await p.getByLabel('取消引用').waitFor();
  assert.ok(
    await p.locator('main .composer-buttons').evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await composer.fill('保存我的草稿');
  const oneLine = (await composer.boundingBox())!.height;
  await composer.fill('保存我的草稿\n'.repeat(20));
  const tall = (await composer.boundingBox())!.height;
  assert.ok(tall > oneLine && tall <= 150);
  await shot('phone-typing');
  await composer.fill('保存我的草稿');
  await size(430, 900);

  // Simulate a panned visual viewport without resizing the layout viewport.
  await p.evaluate(() => {
    Object.defineProperties(visualViewport!, {
      height: { configurable: true, value: 454 },
      offsetTop: { configurable: true, value: 22 },
    });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => document.querySelector('.shell')!.getBoundingClientRect().bottom === 476);
  assert.ok(await p.locator('main .send').evaluate((el) => el.getBoundingClientRect().bottom <= 476));
  await shot('phone-keyboard');
  await p.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'height');
    Reflect.deleteProperty(visualViewport!, 'offsetTop');
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => !document.documentElement.style.getPropertyValue('--viewport-height'));
  await p.locator('main .who').click();
  await p.locator('.half-work .grip').waitFor();

  const resume = (minutes: number) =>
    p.evaluate((elapsed) => {
      const now = Date.now;
      try {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        Date.now = () => now() + elapsed * 60_000;
        Reflect.deleteProperty(document, 'hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        Date.now = now;
      }
    }, minutes);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await size(844, 390);
  await p.locator('.half-work .grip').waitFor({ timeout: 2000 });
  await shot('phone-landscape');
  await size(430, 900);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();
  await resume(1);
  await p.locator('.half-work .grip').waitFor();
  await resume(16);
  await contact.waitFor();
  await contact.click();
  await p.getByLabel('取消引用').waitFor();
  assert.equal(await composer.inputValue(), '保存我的草稿');
  await shot('phone-large');
});

test('phone project fold separates personal counts and aligns all contact edges', { timeout: 50000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.cmd('papers', 'bot', { name: '论文助手', pet: { kind: 'fox', color: '#DE7751' } });
  const solo = s.cmd('home', 'project', { projectId:'control', name:'General_Control', coordinatorName:'Iric' });
  const alice = s.cmd('home', 'project', {
    projectId:'study', name:'Work4', coordinatorName:'Alice',
    coordinator:{ title:'项目协调', pet:{ kind:'bunny', color:'#54AD92' } },
    team:[
      { name:'Atlas', title:'主代码负责', pet:{ kind:'cat', color:'#558DEB', item:'leaf' } },
      { name:'Iris', title:'实验与统计', pet:{ kind:'bear', color:'#78BC81', item:'specs' } },
      { name:'Sophia', title:'科研合作者', pet:{ kind:'pup', color:'#E8AB34' } },
    ],
  });
  const roster = s.l.roster(s.l.actor(alice.sessionId)!);
  const sid = (name:string) => roster.find(m => m.name === name)!.sessionId;
  const { page:p, size, close, shot } = await desktop();
  t.after(close);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await size(390, 844);
  const home = p.locator('.mobile-home[data-page="messages"]');
  const fold = home.locator('.project-fold');
  const lead = home.locator('.project-head .mobile-record');
  const nested = home.locator('.mobile-contact.nested');
  const setup = async (lang:string, palette:string, dark:boolean) => {
    await p.evaluate(values => Object.assign(localStorage, values), { language:lang, palette, dark:String(dark) });
    await p.reload();
    await home.locator('.mobile-inbox').waitFor();
  };
  await setup('zh-CN','mist',true);
  for (const [id,text] of [
    [solo.sessionId,'已更新昨日的检查结果'], [sid('Atlas'),'已经重新上卡，正在复核实验结果。'],
    [alice.sessionId,'收到，Alice 在线，消息正常。'], ['papers','今天的文献已整理。'],
  ]) {
    await s.chat(id,text);
    await until(() => s.replies(id).at(-1)?.status === 'complete');
  }
  await fold.locator('.unread').waitFor();
  await lead.locator('.badge.blue').waitFor();
  assert.equal(await fold.count(), 1);
  assert.equal(await fold.locator('.avatar').count(), 3);
  assert.match(await fold.innerText(), /3 位项目成员/);
  assert.equal(await lead.locator('.badge.blue').textContent(), '1');
  assert.equal(await fold.locator('.unread').textContent(), '1 条新消息');
  await shot('phone-team-folded');
  await fold.click();
  await nested.nth(2).waitFor();
  assert.equal(await nested.locator('.scope-tag').count(), 0);
  await nested.getByText('主代码负责').waitFor();
  await shot('phone-team-open');
  await fold.click();
  await s.chat(sid('Sophia'), 'ask');
  await fold.locator('.pending').waitFor();
  const check = async () => {
    const geometry = await home.evaluate(root => {
      const bar = root.querySelector('.project-fold')!;
      const lead = root.querySelector('.project-head .mobile-record')!;
      const right = lead.getBoundingClientRect().right;
      const edges = Array.from(root.querySelectorAll('.mobile-record time, .mobile-record .badge:last-child, .project-fold'));
      return {
        shift:Math.max(...edges.map(e => Math.abs(e.getBoundingClientRect().right - right))),
        left:bar.getBoundingClientRect().left - lead.querySelector('.nav-info')!.getBoundingClientRect().left,
        clipped:Array.from(root.querySelectorAll('.quick-visibility span, .project-fold, .project-fold .clip, .nav-title, .preview'))
          .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent),
        height:bar.getBoundingClientRect().height,
        position:bar.getBoundingClientRect().top,
      };
    });
    assert.ok(geometry.shift < 0.1 && Math.abs(geometry.left) < 0.1 && geometry.height >= 36, JSON.stringify(geometry));
    assert.deepEqual(geometry.clipped, []);
    return geometry.position;
  };
  for (const [lang, palette] of [['zh-CN','warm'],['en','jade']]) {
    for (const dark of [true, false]) {
      await p.emulateMedia({ reducedMotion:dark ? 'reduce' : 'no-preference' });
      await setup(lang, palette, dark);
      await fold.locator('.pending').waitFor();
      await fold.locator('.unread').waitFor();
      if (lang === 'en') assert.equal(await home.locator('.quick-visibility').innerText(), 'Solo');
      for (const w of [320, 375, 390]) {
        await size(w, 844);
        assert.equal(await fold.getAttribute('aria-expanded'), 'false');
        const pos = await check();
        await shot('team-' + palette + '-' + w + (dark ? '-dark' : '-light'));
        await fold.click();
        await nested.locator('.badge:not(.blue)').waitFor();
        await nested.locator('.badge.blue').waitFor();
        assert.equal(await fold.getAttribute('aria-expanded'), 'true');
        assert.equal(await fold.locator('.team-hint').count(), 0);
        assert.equal(await lead.locator('.badge.blue').textContent(), '1');
        assert.equal(await check(), pos);
        await fold.click();
        await nested.first().waitFor({state:'hidden'});
      }
    }
  }
});

test('phone restores a visible home after backgrounding during a pin menu', { timeout: 30000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('team', 'Alice');
  await s.chat('team', 'Check the draft');
  await until(() => s.replies('team').at(-1)?.status === 'complete');
  const {page:p, size, close, shot} = await desktop();
  t.after(close);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await size(375, 667);
  await p.reload();
  const row = p.locator('.mobile-record').filter({hasText:'Alice'});
  await row.hover();
  const normal = await p.locator('.shell').evaluate(el => el.getBoundingClientRect().height);
  assert.ok(normal > 500);
  await p.mouse.down();
  await p.evaluate(() => {
    document.dispatchEvent(new Event('pause'));
    document.dispatchEvent(new Event('resume'));
  });
  await p.waitForTimeout(500);
  await p.mouse.up();
  assert.equal(await p.locator('dialog[open]').count(), 0);
  await row.click({button:'right'});
  const menu = p.locator('dialog.sheet-contact');
  await menu.waitFor();
  // Simulate a stale native selection, a zero-height frame, then a return
  // with no final resize. Do not rely on the app being reloaded.
  await menu.locator('h3').evaluate(el => {
    getSelection()?.selectAllChildren(el);
    Object.defineProperty(window, 'sameDocument', {value:true});
    Object.defineProperty(visualViewport!, 'height', {configurable:true, value:0});
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable:true, value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(visualViewport!, 'height');
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await menu.waitFor({state:'hidden'});
  await shot('phone-return');
  const state = await p.evaluate(() => ({
    shell:document.querySelector('.shell')!.getBoundingClientRect().height,
    menu:!!document.querySelector('dialog[open]'),
    selected:getSelection()?.toString(),
    live:'sameDocument' in window,
  }));
  assert.deepEqual(state, {shell:normal, menu:false, selected:'', live:true});
  await row.click();
  await p.locator('main #message').fill('Keep my draft');
  await p.evaluate(() => {
    document.dispatchEvent(new Event('pause'));
    document.dispatchEvent(new Event('resume'));
  });
  assert.equal(await p.locator('main #message').inputValue(), 'Keep my draft');
});

test(
  'phone long press pins and unpins project and global conversations without opening them',
  { timeout: 42000 },
  async (t) => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.w.register('anna', 'Anna');
    const alice = s.cmd('home', 'project', { projectId: 'group', name: 'Study', coordinatorName: 'Alice' });
    await s.chat('anna', 'First');
    await until(() => s.replies('anna').at(-1)?.status === 'complete');
    await s.chat(alice.sessionId, 'Second');
    await until(() => s.replies(alice.sessionId).at(-1)?.status === 'complete');
    const { page: p, size, close, shot } = await desktop();
    t.after(close);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    await size(390, 844);
    await p.reload();
    const rows = p.locator('.mobile-home .mobile-record');
    const first = (name: string) => rows.first().filter({ hasText: name }).waitFor();
    const press = async (name: string, action: string) => {
      const row = rows.filter({ hasText: name });
      await row.hover();
      await p.mouse.down();
      const item = p
        .locator('dialog .sheet-body:not([hidden])')
        .getByRole('button', { name: action, exact: true });
      await item.waitFor();
      await p.mouse.up();
      await item.click();
      await p.locator('dialog').waitFor({ state: 'hidden' });
    };
    await first('Alice');
    const bob = s.cmd(alice.sessionId, 'bot', {name:'Bob',projectId:'group'});
    await s.chat(bob.sessionId,'Third');
    await until(() => s.replies(bob.sessionId).at(-1)?.status === 'complete');
    const expand = p.getByRole('button',{name:'展开 Study 的对话'});
    await expand.waitFor();
    assert.equal(await rows.count(),2);
    for (let i=0;i<3;i++) {
      await expand.click();
      await rows.nth(1).filter({hasText:'Bob'}).waitFor();
      assert.equal(await rows.count(),3);
      await p.getByRole('button',{name:'收起 Study 的对话'}).click();
      await expand.waitFor();
      assert.equal(await rows.count(),2);
    }
    await press('Anna', '置顶');
    await first('Anna');
    await p.reload();
    await first('Anna');
    await expand.click();
    await press('Bob', '在项目内置顶');
    await rows.filter({hasText:'Bob'}).locator('.nav-title .accent').waitFor();
    assert.equal(await rows.first().locator('strong').innerText(), 'Anna');
    await p.reload();
    await first('Anna');
    await expand.click();
    await press('Bob', '取消项目内置顶');
    await p.getByRole('button',{name:'收起 Study 的对话'}).click();
    await press('Anna', '取消置顶');
    await first('Alice');
    // Keep a simulated touch down over each text target until the sheet has finished moving.
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:1 });
    for (const target of ['.preview small', 'time', '.nav-title strong']) {
      const label = rows.first().locator(target);
      assert.equal(await label.evaluate(e => getComputedStyle(e).userSelect), 'none');
      const box = (await label.boundingBox())!;
      await cdp.send('Input.dispatchTouchEvent', {
        type:'touchStart', touchPoints:[{ x:box.x + Math.min(12, box.width / 2), y:box.y + box.height / 2 }],
      });
      const title = p.locator('dialog.sheet-contact h3').filter({hasText:'Alice'});
      await title.waitFor();
      await title.evaluate(async el => { await Promise.all(el.closest('dialog')!.getAnimations().map(a => a.finished)); });
      assert.equal(await title.evaluate(e => getComputedStyle(e).userSelect), 'none');
      await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
      assert.equal(await p.evaluate(() => getSelection()?.toString()), '');
      if (target !== '.nav-title strong') {
        await p.keyboard.press('Escape');
        await title.waitFor({state:'hidden'});
      }
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await cdp.detach();
    assert.equal(await p.evaluate(() => getSelection()?.toString()), '');
    await shot('phone-pin-contact');
    await p.locator('dialog').getByRole('button', {name:'置顶',exact:true}).click();
    await p.locator('dialog').waitFor({state:'hidden'});
    await rows.first().locator('.nav-title .accent').waitFor();
    await press('Alice', '取消置顶');
    await rows.first().locator('.nav-title .accent').waitFor({ state: 'hidden' });
    assert.equal(s.l.actor(alice.sessionId)?.pinned, false);
  },
);

test(
  'phone swipes across three tabs, left edge opens the existing drawer without activating a row',
  { timeout: 40000 },
  async (t) => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.w.register('a', 'Anna');
    await s.chat('a', 'First');
    const { page: p, size, close, shot } = await desktop();
    t.after(close);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    await size(390, 844);
    await p.reload();
    const row = p.locator('.mobile-record').filter({ hasText: 'Anna' });
    await row.waitFor();
    const y = (await row.boundingBox())!.y + 24;
    // Mouse drags miss touch-action cancellation and clicks synthesized on release.
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', x = 0, y = 0, timestamp?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type, timestamp, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }],
      });
    const drag = async (from: number, to: number, end = y) => {
      await touch('touchStart', from, y);
      for (let i = 1; i <= 8; i++)
        await touch('touchMove', from + ((to - from) * i) / 8, y + ((end - y) * i) / 8);
      await touch('touchEnd');
    };
    const on = (id: string) => p.locator('.mobile-home[data-page="' + id + '"]:visible').waitFor();
    const drawer = p.locator('nav.left');
    assert.equal(await p.locator('.mobile-tabs button').count(), 3);
    await drag(120, 139, y + 100);
    await on('messages');
    await drag(130, 260);
    assert.equal(await drawer.isVisible(), false);
    // In the wider edge strip, the drawer should follow the finger 1:1 before release.
    await touch('touchStart', 50, y);
    await touch('touchMove', 98, y + 12);
    await touch('touchMove', 160, y + 30);
    await p.waitForFunction(() => {
      const right = document.querySelector('nav.left')!.getBoundingClientRect().right;
      return right > 105 && right < 115;
    }, undefined, { timeout: 3000 });
    await touch('touchCancel');
    await drawer.waitFor({ state: 'hidden' });
    await on('messages');
    // A short deliberate flick also opens the drawer. CDP timestamps are seconds.
    const now = Date.now() / 1000;
    await touch('touchStart', 45, y, now);
    await touch('touchMove', 63, y, now + 0.016);
    await touch('touchMove', 79, y, now + 0.032);
    await touch('touchEnd', 0, 0, now + 0.04);
    await p.locator('.show-left > nav.left').waitFor();
    await drag(190, 95);
    await drawer.waitFor({ state: 'hidden' });
    await on('messages');
    await drag(12, 172);
    await drawer.waitFor();
    await p.getByRole('button', { name: '关闭导航' }).click();
    await on('messages');
    await touch('touchStart', 242, y);
    await touch('touchMove', 192, y);
    await touch('touchMove', 47, y);
    await p.waitForFunction(() => {
      const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const left = bounds('[data-view="messages"] > header');
      const right = bounds('[data-view="projects"][inert] > header');
      const action = bounds('.mobile-home .mobile-new');
      const slider = bounds('.mobile-tab-slider');
      return Math.abs(left.x + 195) < 1 && Math.abs(right.x - left.right) < 1 &&
        Math.abs(action.right - (left.right - 20)) < 1 &&
        Math.abs(slider.left - (14 + slider.width / 2)) < 1;
    }, undefined, {timeout: 3000});
    await shot('phone-between-pages');
    await touch('touchEnd');
    await on('projects');
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="projects"]')!.getBoundingClientRect().x) < 1);
    await drag(263, 74);
    await on('me');
    await drag(76, 267);
    await on('projects');
    await drag(15, 210);
    await on('messages');
    assert.equal(await drawer.isVisible(), false);
    assert.equal(await p.locator('dialog[open]').count(), 0);
    await touch('touchStart', 120, y);
    const pin = p.locator('dialog').getByRole('button', { name: '置顶', exact: true });
    await pin.waitFor();
    await touch('touchEnd');
    await pin.click();
    await row.locator('.nav-title .accent').waitFor();
    await on('messages');
  },
);

test('recent conversations reopen without a spinner in the desktop sidebar and phone messages', { timeout: 35000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  for (const name of ['Alpha', 'Bravo']) {
    const id = name.toLowerCase();
    s.w.register(id, name);
    await s.chat(id, 'Private ' + name);
    await until(() => s.replies(id).at(-1)?.status === 'complete');
  }
  const { page: p, size, close } = await desktop();
  t.after(close);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  const visible = (name: string) => p.locator('main .mine').filter({hasText:'Private ' + name}).waitFor();
  const contact = (name: string) => p.locator('nav .identity').filter({hasText:name}).first().click();
  const observe = () => p.evaluate(() => {
    delete document.body.dataset.spun;
    new MutationObserver(() => {
      if (document.querySelector('main .bubbles .spin')) document.body.dataset.spun = 'yes';
    }).observe(document.body, {subtree:true,childList:true});
  });
  await contact('Alpha');
  await visible('Alpha');
  await contact('Bravo');
  await visible('Bravo');
  await observe();
  await contact('Alpha');
  await visible('Alpha');
  assert.equal(await p.locator('body').getAttribute('data-spun'), null);
  await size(390,844);
  await p.reload();
  const phone = (name: string) => p.locator('.mobile-home .mobile-record').filter({ hasText:name }).click();
  const back = () => p.getByRole('button',{name:'返回',exact:true}).click();
  await phone('Alpha');
  await visible('Alpha');
  await back();
  await phone('Bravo');
  await visible('Bravo');
  await back();
  await observe();
  await phone('Alpha');
  await visible('Alpha');
  assert.equal(await p.locator('body').getAttribute('data-spun'), null);
});
