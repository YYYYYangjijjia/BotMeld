import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connected } from '../../server/test/connected.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';
import type { Locator } from 'playwright';

test('desktop manual unread survives an open chat and clears on an explicit visit', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna', 'Anna');
  s.w.register('bob', 'Bob');
  const { page, close, shot } = await desktop();
  t.after(close);
  await pair(page, s.server.port, await s.invite(s.admin, true));
  const contact = page.locator('nav .contact.global').filter({ hasText: 'Anna' });
  const button = contact.locator('.identity');
  const badge = contact.locator('.badge.blue');
  await button.click();
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(500);
  await page.mouse.up();
  const menu = page.locator('dialog.sheet-contact[open]');
  await menu.waitFor();
  await shot('desktop-unread-menu');
  await menu.getByRole('button', { name: '标记为未读' }).click();
  await menu.waitFor({ state: 'hidden' });
  await badge.waitFor();
  await until(() => s.l.member('anna').unreadMark);
  assert.equal(await button.getAttribute('aria-current'), 'page');
  await button.hover();
  assert.ok(await contact.evaluate(el => el.querySelector('.badge')!.getBoundingClientRect().right <=
    el.querySelector('.more')!.getBoundingClientRect().left));
  await shot('desktop-unread-marked');
  s.cmd('anna', 'markConversationUnread');
  await page.reload();
  await badge.waitFor();
  assert.equal(await badge.innerText(), '1');
  assert.equal(await page.locator('.toast').count(), 0);
  await button.click();
  await badge.waitFor({ state: 'hidden' });
  await until(() => !s.l.member('anna').unreadMark);

  // The visual flag must not add a phantom message to a real unread count.
  const bob = page.locator('nav .contact.global').filter({ hasText: 'Bob' });
  for (const n of [1, 2]) {
    await s.chat('bob', 'Update ' + n);
    await until(() => s.replies('bob').length === n && s.replies('bob').at(-1)?.status === 'complete');
  }
  await bob.locator('.badge.blue').filter({ hasText: '2' }).waitFor();
  await bob.locator('.identity').click({ button: 'right' });
  await page.locator('dialog[open]').getByRole('button', { name: '标记为未读' }).click();
  await until(() => s.l.member('bob').unreadMark);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  assert.equal(await bob.locator('.badge.blue').innerText(), '2');
  assert.equal(await button.getAttribute('aria-current'), 'page');
});

test('desktop directory reorders each group locally and animates Overview only on drop', { timeout: 45000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const alice = s.cmd('home', 'project', {
    projectId: 'study', name: 'Work4', coordinatorName: 'Alice',
    coordinator: { title: '项目协调', pet: { kind: 'bunny', color: '#54AD92' } },
    team: [
      { name: 'Sophia', title: '科研合作者', pet: { kind: 'pup', color: '#E8AB34' } },
      { name: 'Nova', title: '独立评审', pet: { kind: 'bear', color: '#E35481' } },
      { name: 'Atlas', title: '主代码负责', pet: { kind: 'cat', color: '#558DEB', item: 'leaf' } },
    ],
  });
  const nova = s.l.roster(s.l.actor(alice.sessionId)!).find(m => m.name === 'Nova')!;
  s.cmd(nova.sessionId, 'worker', { name: 'Reader' });
  s.cmd('home', 'project', { projectId: 'control', name: 'Control', coordinatorName: 'Iric' });
  s.w.register('desk', 'Desk');
  s.w.register('paper', 'Paper');
  const { page: p, size, shot, close } = await desktop();
  t.after(close);
  await size(1440, 970);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  const area = p.locator('nav .directory');
  const team = area.locator('.team').filter({ has: p.locator('.project-title strong', { hasText: 'Work4' }) });
  const bots = team.locator('.project-bot .nav-title > span');
  const globals = area.locator('.global .nav-title > span');
  const projects = area.locator('.project-title strong');
  const roster = p.locator('aside .team-roster > button:not(.icon)');
  const overview = roster.locator('span.clip');
  const moving = () => roster.evaluateAll(els => els.map(el => el.getAnimations().some(a => a.id === 'directory-settle')));
  const bot = (name: string) => team.locator('.project-bot .identity').filter({ hasText: name });
  const start = async (el: Locator) => {
    await el.hover();
    await p.mouse.down();
  };
  const move = async (el: Locator, fraction = .2) => {
    const box = (await el.boundingBox())!;
    await p.mouse.move(box.x + box.width / 2, box.y + box.height * fraction, { steps: 8 });
  };
  const lifted = area.locator('[data-lifted]');
  const check = async (names: string[]) => {
    assert.deepEqual(await bots.allTextContents(), names);
    assert.deepEqual(await overview.allTextContents(), names);
    assert.equal(await lifted.count(), 0);
  };
  await bot('Alice').click();
  await roster.first().waitFor();
  await team.locator('.child').waitFor();
  const initial = await bots.allTextContents();
  assert.equal(initial[0], 'Alice');
  await check(initial);
  const last = initial.at(-1)!;
  const reordered = ['Alice', last, ...initial.slice(1, -1)];
  await start(bot(last));
  await lifted.waitFor();
  await p.waitForFunction(() => getComputedStyle(document.querySelector('.nav-lead svg')!).opacity === '1');
  await shot('sorting-held');
  await move(bot('Alice'));
  await p.waitForFunction(() => document.querySelector('.project-list [data-order-id]')!.getBoundingClientRect().top >
    document.querySelector('[data-lifted]')!.getBoundingClientRect().bottom);
  assert.deepEqual(await overview.allTextContents(), initial);
  assert.ok(!(await moving()).some(Boolean));
  await shot('sorting-drag');
  await p.mouse.up();
  await p.waitForFunction(() => document.querySelectorAll('.team-roster > button')[1].getAnimations()
    .some(a => a.id === 'directory-settle'));
  assert.deepEqual(await moving(), [false, true, true, true]);
  await check(reordered);
  await shot('sorting-dropped');
  assert.equal(await bot('Alice').getAttribute('aria-current'), 'page');
  assert.ok(await bot('Nova').locator('../..').locator('.child').filter({ hasText: 'Reader' }).isVisible());

  await start(bot('Alice'));
  await move(bot(last));
  assert.equal(await lifted.count(), 0);
  await p.mouse.up();
  await check(reordered);
  await start(bot(last));
  await move(bot(reordered.at(-1)!), .85);
  await p.keyboard.press('Escape');
  await p.mouse.up();
  await check(reordered);
  await start(bot(last));
  await move(projects.filter({ hasText: 'Control' }));
  await p.mouse.up();
  await check(reordered);

  const swappedGlobals = (await globals.allTextContents()).reverse();
  const swappedProjects = (await projects.allTextContents()).reverse();
  // Start with the first global Bot offscreen and scroll it into reach while dragging.
  await area.evaluate(el => el.scrollTop = 105);
  await start(globals.last());
  const bounds = (await area.boundingBox())!;
  await p.mouse.move(bounds.x + 90, bounds.y + 9, { steps: 4 });
  await p.waitForFunction(() => document.querySelector('nav .directory')!.scrollTop === 0);
  await p.mouse.up();
  assert.deepEqual(await globals.allTextContents(), swappedGlobals);
  await start(projects.last());
  await move(projects.first());
  await p.mouse.up();
  assert.deepEqual(await projects.allTextContents(), swappedProjects);
  await p.reload();
  await bot('Alice').click();
  await roster.first().waitFor();
  await check(reordered);
  assert.deepEqual(await globals.allTextContents(), swappedGlobals);
  assert.deepEqual(await projects.allTextContents(), swappedProjects);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await bot(reordered.at(-1)!).scrollIntoViewIfNeeded();
  await start(bot(last));
  await move(bot(reordered.at(-1)!), .85);
  await p.mouse.up();
  await check(initial);
  assert.ok(!(await moving()).some(Boolean));
  await bot(last).press('Alt+Shift+ArrowUp');
  const keyboard = [...initial];
  keyboard.splice(-2, 2, last, initial.at(-2)!);
  await check(keyboard);
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  await p.locator('aside .tabs button').filter({ hasText: '文件' }).click();
  await roster.first().waitFor({ state: 'hidden' });
  await roster.evaluateAll(els => {
    for (const el of els) {
      const measure = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => { el.setAttribute('data-measured', ''); return measure(); };
    }
  });
  const hiddenOrder = await overview.allTextContents();
  await start(bot(last));
  await move(bot('Alice'));
  await p.mouse.up();
  await p.waitForFunction(() => document.querySelectorAll('.project-bot .nav-title > span').length > 0);
  assert.deepEqual(await bots.allTextContents(), reordered);
  assert.deepEqual(await overview.allTextContents(), hiddenOrder);
  assert.equal(await roster.evaluateAll(els => els.some(el => el.hasAttribute('data-measured'))), false);
  await p.locator('aside .tabs button').filter({ hasText: '总览' }).click();
  await check(reordered);
  assert.ok(!(await moving()).some(Boolean));
});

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
    await p.locator('.bot-rail').waitFor();
    await shot('phone-work');
    await button('全部工作与文件').click();
    await shot('phone-work-full');
    await work.getByRole('button', { name: '缩小工作面板' }).waitFor();
    await work
      .locator('.panel-body:visible')
      .getByRole('button', { name: /课题组/ })
      .click();
    await roster.waitFor();
    assert.equal(await roster.locator('button').first().innerText(), 'Alice');
    await roster.locator('button').first().getByRole('img', {name:'项目协调者'}).waitFor();
    assert.match(await roster.locator('button').first().getAttribute('aria-description') ?? '', /协调者/);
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
  const modes = home.locator('.palette-mode');
  await modes.getByRole('button',{name:'跟随系统'}).click();
  assert.equal(await modes.locator('[aria-pressed=true]').getAttribute('aria-label'),'跟随系统');
  const wasDark = await p.locator('body.dark').count();
  await modes.getByRole('button',{name:wasDark?'浅色':'深色'}).click();
  assert.equal(await p.locator('body.dark').count(),wasDark ? 0 : 1);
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
  await p.locator('main .who').click({button:'right'});
  await p.getByRole('button',{name:'工作面板',exact:true}).click();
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

test('phone Global Bot has durable direct links to only its own pinned Workers', {timeout:35000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.cmd('helper','bot',{name:'Helper'});
  const a = s.cmd('helper','worker',{name:'Desk A'});
  s.cmd('helper','worker',{name:'Desk B'});
  const c = s.cmd('helper','worker',{name:'Desk C'});
  const {page:p,size,close} = await desktop();
  t.after(close);
  await pair(p,s.server.port,await s.invite(s.admin,true));
  await size(375,667);
  await p.reload();
  const home = p.locator('.mobile-home[data-page="messages"]');
  const fold = home.locator('.project-fold');
  const nested = home.locator('.mobile-contact.nested');
  await fold.waitFor();
  assert.match(await fold.innerText(), /常驻 Worker · 3/);
  assert.equal(await nested.count(),0);
  await fold.click();
  await nested.nth(2).waitFor();
  await p.reload();
  await nested.nth(2).waitFor();
  await nested.filter({hasText:'Desk A'}).locator('button.mobile-record').click();
  await p.locator('header').filter({hasText:'Desk A'}).first().waitFor();
  await p.getByRole('button',{name:'返回',exact:true}).first().click();
  await nested.nth(2).waitFor();
  assert.notEqual(a.sessionId,c.sessionId);
  s.cmd(c.sessionId,'profile',{pinned:false});
  await p.reload();
  await home.locator('.mobile-inbox').waitFor();
  await nested.nth(1).waitFor();
  assert.equal(await nested.count(),2);
  assert.doesNotMatch(await home.innerText(),/Desk C/);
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
      const unread = await lead.locator('.badge.blue').evaluate(el => getComputedStyle(el).backgroundColor);
      assert.equal(await fold.locator('.unread').evaluate(el => getComputedStyle(el).color), unread);
      const marks = await fold.locator('.team-hint').evaluateAll(nodes =>
        nodes.map(el => getComputedStyle(el, '::before').backgroundColor));
      assert.deepEqual(marks, ['rgba(0, 0, 0, 0)', unread]);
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
        if (w === 320 || lang === 'zh-CN' && !dark) {
          const toggle = home.locator('.rail-toggle');
          await toggle.press('Enter');
          await p.waitForFunction(() => getComputedStyle(document.querySelector('.message-rail')!).getPropertyValue('--rail-progress') === '1');
          const fit = await fold.evaluate(bar => {
            // Stress the two capped labels without adding live requests.
            const copy = bar.cloneNode(true) as HTMLElement;
            for (const hint of copy.querySelectorAll('.team-hint')) hint.firstChild!.textContent = '9+';
            bar.after(copy);
            const result = [bar, copy].every(item => {
              const box = item.getBoundingClientRect();
              return [...item.querySelectorAll('.team-stack,.team-hint,svg')].every(node => {
                const r = node.getBoundingClientRect();
                return r.left >= box.left && r.right <= box.right;
              });
            });
            copy.remove();
            return result;
          });
          assert.ok(fit, 'member hints fit at ' + w);
          if (w === 320) await shot('team-rail-'+palette+'-'+(dark?'dark':'light'));
          await toggle.press('Enter');
          await p.waitForFunction(() => getComputedStyle(document.querySelector('.message-rail')!).getPropertyValue('--rail-progress') === '0');
        }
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
    const boundary = p.locator('.mobile-contact[data-after-pins] .mobile-record');
    assert.equal(await boundary.count(),1);
    assert.ok(await boundary.evaluate(el => el.textContent?.includes('Alice') &&
      getComputedStyle(el,'::before').backgroundImage.includes('linear-gradient')));
    assert.equal(await rows.first().locator('strong').innerText(), 'Anna');
    await p.reload();
    await first('Anna');
    await expand.click();
    await press('Bob', '取消项目内置顶');
    await p.getByRole('button',{name:'收起 Study 的对话'}).click();
    await press('Anna', '取消置顶');
    await first('Alice');
    assert.equal(await boundary.count(),0);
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

test('phone home pull refreshes only at the top on messages and projects, with no tap or swipe through', {timeout: 35000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const alice = s.cmd('home', 'project', {projectId: 'study', name: 'Study', coordinatorName: 'Alice'}).sessionId!;
  await s.chat(alice, 'First');
  await until(() => s.replies(alice).at(-1)?.status === 'complete');
  const {page:p, close, size, shot} = await desktop();
  t.after(close);
  await pair(p, s.server.port, await s.invite(s.admin,true));
  await size(375,812);
  await p.evaluate(() => Object.assign(localStorage,{palette:'rose', dark:'true'}));
  await p.reload();
  const page = p.locator('.mobile-page:not([inert])');
  const tabs = p.locator('.mobile-tabs');
  const list = page.locator('.scroll');
  await page.getByText('Study', {exact:true}).waitFor();
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Emulation.setTouchEmulationEnabled', {enabled:true});
  const touch = (type:'touchStart'|'touchEnd'|'touchMove'|'touchCancel', y?:number) =>
    cdp.send('Input.dispatchTouchEvent', {type, touchPoints: y ? [{x:150,y}] : []});
  const pull = async (distance:number, top=320) => {
    await touch('touchStart',top);
    for (let i=1;i<=6;i++) await touch('touchMove',top+distance*i/6);
  };
  const settled = () => p.waitForFunction(() => {
    const page = document.querySelector('.mobile-page:not([inert])')!;
    const header = page.querySelector('header')!.getBoundingClientRect();
    return !page.hasAttribute('data-pull') && Math.abs(header.left)<1 &&
      Math.abs(header.top - page.getBoundingClientRect().top)<1;
  });
  // Simulate a missed change without emitting a websocket event.
  const rename = (name:string) =>
    s.l.db.prepare("UPDATE projects SET data=json_set(data,'$.name',?) WHERE id='study'").run(name);
  await settled();
  await page.evaluate(el => {
    new MutationObserver(changes => {
      if (changes.some(change => change.oldValue === 'ready' && el.getAttribute('aria-busy')))
        el.setAttribute('data-started', 'true');
    }).observe(el, {attributes:true, attributeOldValue:true, attributeFilter:['data-pull']});
  });
  await pull(42);
  assert.equal(await page.getAttribute('data-pull'), 'drag');
  await touch('touchEnd');
  await settled();
  await pull(124);
  assert.equal(await page.getAttribute('data-pull'), 'ready');
  await touch('touchMove',337);
  await touch('touchEnd');
  await settled();
  await pull(124);
  await touch('touchCancel');
  await settled();
  assert.equal(await page.getAttribute('data-started'), null);
  rename('Reconnected');
  await pull(124);
  await shot('phone-pull-messages');
  await touch('touchEnd');
  await page.getByText('Reconnected', {exact:true}).waitFor({timeout:4000});
  assert.equal(await page.getAttribute('data-started'),'true');
  await settled();
  assert.equal(await list.evaluate(el=>el.scrollTop),0);
  await tabs.getByRole('button',{name:'项目'}).click();
  await settled();
  rename('Revised');
  await pull(126);
  await shot('phone-pull-projects');
  await touch('touchEnd');
  await page.getByText('Revised', {exact:true}).waitFor({timeout:4000});
  await settled();
  await pull(126);
  await p.evaluate(()=>document.dispatchEvent(new Event('pause')));
  await touch('touchEnd');
  await settled();
  // A list scrolled away from the top retains native vertical panning.
  await list.evaluate(el=>{(el.firstElementChild as HTMLElement).style.marginBottom='1200px';el.scrollTop=250;});
  await pull(100);
  assert.equal(await page.getAttribute('data-pull'), null);
  await touch('touchEnd');
  assert.ok(await list.evaluate(el=>el.scrollTop < 250 && el.scrollTop > 0));
  await tabs.getByRole('button',{name:'我的'}).click();
  await settled();
  await pull(120);
  assert.equal(await page.getAttribute('data-pull'), null);
  await touch('touchEnd');
  await cdp.detach();
});

test(
  'phone swipes across three tabs, right swipe reveals pinned status without activating a row',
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
    await p.evaluate(() => Object.assign(localStorage, { palette: 'rose', dark: 'true' }));
    await p.reload();
    await row.waitFor();
    await s.chat('a', 'Unread while on the home screen');
    const tabs = p.locator('.mobile-tabs');
    const badge = tabs.locator('.badge');
    await badge.waitFor({timeout: 5000});
    await row.locator('.badge.blue').waitFor();
    const unreadColors = await p.locator('.mobile-home .badge.blue').evaluateAll(nodes =>
      nodes.map(el => getComputedStyle(el).backgroundColor));
    assert.ok(unreadColors.length >= 3);
    assert.equal(new Set(unreadColors).size, 1);
    const mark = await badge.elementHandle();
    const checkBadge = async () => {
      assert.ok(await mark!.evaluate(el => {
        if (!el.isConnected) return false;
        const button = el.closest('button')!;
        const slider = document.querySelector('.mobile-tab-slider')!;
        const r = el.getBoundingClientRect();
        const b = button.getBoundingClientRect();
        const glyph = button.querySelector('svg')!.getBoundingClientRect();
        const bar = button.parentElement!.getBoundingClientRect();
        return r.top >= bar.top && r.right <= b.right && r.left >= glyph.right &&
          Number(getComputedStyle(button).zIndex) > Number(getComputedStyle(slider).zIndex) &&
          document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)?.closest('button') === button;
      }));
    };
    await checkBadge();
    await shot('phone-badge-messages');
    await tabs.getByRole('button', {name:'项目'}).click();
    await checkBadge();
    await tabs.getByRole('button', {name:'消息'}).click();
    await checkBadge();
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="messages"]')!.getBoundingClientRect().x) < 1);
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
    const rail = p.locator('.message-rail');
    const settled = (open: boolean) => p.waitForFunction(open => {
      const rail = document.querySelector<HTMLElement>('.message-rail')!;
      return rail.inert !== open && Math.abs(parseFloat(getComputedStyle(rail).getPropertyValue('--rail-progress')) - Number(open)) < .001;
    }, open, { timeout: 2500 });
    assert.equal(await p.locator('.mobile-tabs button').count(), 3);
    const rowColor = () => row.evaluate(el => getComputedStyle(el).backgroundColor);
    const idle = await rowColor();
    const released = async () => {
      assert.equal(await row.evaluate(el => el.parentElement!.getAttribute('data-pressing')), null);
      assert.equal(await rowColor(), idle);
    };
    await drag(120, 139, y + 100);
    await on('messages');
    await settled(false);
    await released();
    // A thumb can start nearly vertical and curve sideways. Once horizontal,
    // drifting down must not hand the drag back to native scrolling.
    await touch('touchStart', 105, y);
    for (const [dx, dy] of [[5,12], [24,22], [48,30], [96,38], [151,42]])
      await touch('touchMove', 105 + dx, y + dy);
    await touch('touchEnd');
    await settled(true);
    await released();
    await drag(278, 194, y - 94);
    await settled(false);
    await drag(130, 214, y + 94);
    await settled(true);
    await touch('touchStart', 260, y);
    await touch('touchMove', 238, y - 6);
    await touch('touchMove', 200, y + 115);
    await touch('touchEnd');
    await settled(false);
    // Slow, diagonal strokes in the old gap between the two axis thresholds.
    const diagonal = async (from: number, sign: number) => {
      const at = Date.now() / 1000;
      await touch('touchStart', from, y, at);
      for (let i = 1; i <= 4; ++i)
        await touch('touchMove', from + sign * i * 10, y - sign * i * 11, at + i * .065);
      await touch('touchEnd', 0, 0, at + .28);
    };
    await diagonal(242, -1);
    await on('projects');
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="projects"]')!.getBoundingClientRect().x) < 1);
    await diagonal(130, 1);
    await on('messages');
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="messages"]')!.getBoundingClientRect().x) < 1);
    await released();
    await drag(130, 260);
    await settled(true);
    assert.equal(await drawer.isVisible(), false);
    await rail.locator('.mon-card').first().click();
    await p.locator('dialog .mon-metric').first().waitFor();
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({state:'hidden'});
    await drag(282, 111);
    await settled(false);
    await on('messages');
    // The list follows a partial drag. The inbox, header, tab bar and dates stay put.
    const fixed = () => p.locator('.mobile-inbox,.mobile-page[data-view=messages] header,.mobile-tabs,.mobile-record time')
      .evaluateAll(nodes => nodes.map(n => {
        const {right,top} = n.getBoundingClientRect();
        return [right,top];
      }));
    const before = await fixed();
    await touch('touchStart', 50, y);
    await p.locator('.mobile-contact[data-pressing] > .mobile-record').waitFor({timeout: 400});
    assert.notEqual(await rowColor(), idle);
    assert.deepEqual(await fixed(), before);
    assert.deepEqual(await row.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el, '::after');
      return [rect.left + parseFloat(style.left), rect.right - parseFloat(style.right)];
    }), [0, 390]);
    await touch('touchMove', 98, y + 12);
    await touch('touchMove', 160, y + 30);
    await p.waitForFunction(() => {
      const left = document.querySelector('.message-rows')!.getBoundingClientRect().left;
      return Math.abs(left - 124) < 1;
    }, undefined, { timeout: 3000 });
    assert.deepEqual(await fixed(), before);
    await released();
    // Hold past the long-press deadline, then move vertically in place.
    await p.waitForTimeout(520);
    await touch('touchMove', 160, y + 165);
    assert.equal(await p.locator('dialog[open]').count(), 0);
    assert.ok(Math.abs((await p.locator('.message-rows').boundingBox())!.x - 124) < 1);
    // Lost contact settles from the last position, not cancel's (0, 0).
    await touch('touchCancel');
    await settled(true);
    await drag(270, 120);
    await settled(false);
    await released();
    await on('messages');
    // Crossing the origin changes the destination without unlocking the axis.
    await touch('touchStart', 150, y);
    await touch('touchMove', 230, y);
    await touch('touchMove', 90, y + 70);
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="messages"]')!.getBoundingClientRect().x + 60) < 1);
    await touch('touchMove', 155, y + 120);
    await touch('touchEnd');
    await settled(false);
    await on('messages');
    // A short deliberate flick also opens the rail. CDP timestamps are seconds.
    const now = Date.now() / 1000;
    await touch('touchStart', 45, y, now);
    await touch('touchMove', 63, y, now + 0.016);
    await touch('touchMove', 79, y, now + 0.032);
    await touch('touchEnd', 0, 0, now + 0.04);
    await settled(true);
    await released();
    await drag(190, 95);
    await settled(false);
    await on('messages');
    await drag(12, 172);
    await settled(true);
    assert.deepEqual(await fixed(), before);
    await drag(112, 12);
    await settled(false);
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
    await checkBadge();
    await shot('phone-between-pages');
    await touch('touchEnd');
    await on('projects');
    await p.waitForFunction(() => Math.abs(document.querySelector('[data-view="projects"]')!.getBoundingClientRect().x) < 1);
    await checkBadge();
    await shot('phone-badge-projects');
    await drag(263, 74);
    await on('me');
    await drag(76, 267);
    await on('projects');
    await drag(15, 210);
    await on('messages');
    await checkBadge();
    assert.equal(await drawer.isVisible(), false);
    assert.equal(await p.locator('dialog[open]').count(), 0);
    await touch('touchStart', 120, y);
    const pin = p.locator('dialog').getByRole('button', { name: '置顶', exact: true });
    await pin.waitFor();
    await touch('touchEnd');
    await released();
    await pin.click();
    await row.locator('.nav-title .accent').waitFor();
    await on('messages');
  },
);

test('message rail keeps the inbox in flow, conversation scroll, indents and per-engine usage', {timeout:40000}, async t => {
  const root = mkdtempSync(join(tmpdir(),'bm-rail-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const nodes = ['gpu-east','gpu-west'].map((id,i) => {
    const snapshot = join(root,id+'.json');
    const card = {name:'GPU Test',usedMiB:1024,totalMiB:20480,utilization:55};
    writeFileSync(snapshot,JSON.stringify({sampledAt:Date.now(),cards:Array(i ? 2 : 4).fill(card)}),{mode:0o600});
    return {id,kind:'gpu' as const,name:id,snapshot};
  });
  const s = await connected(t, Date.now, [{id:'social',name:'TikHub',kind:'service',provider:'tikhub'},...nodes],
    undefined, {chatEngines:engineFixture(t), harness:{},extensions:{root}});
  t.after(() => s.server.close());
  const peer = {id:'server',manage:true};
  s.app.work.connections!.probe = async provider => ({
    kind:'service',provider,state:'verified',account:{balance:1.234,freeCredit:0},
  });
  for (const m of s.app.monitors.page(peer).items.filter(m=>m.id!=='host')) {
    s.app.monitors.command(peer, {id:'enable'+m.id,kind:'save',target:m.id,revision:m.revision,
      interval:300,notify:false,paused:false});
  }
  await until(() => s.app.monitors.page(peer).items.every(m=>m.reading));
  const project = s.cmd('home','project',{
    projectId:'study', name:'Work4', coordinatorName:'Alice',
    team:['Atlas','Sophia','Iris','Nova','Athena'].map(name => ({name,title:'项目成员的完整分工'})),
  });
  const team = s.l.roster(s.l.actor(project.sessionId)!);
  const solo = s.cmd('other','project',{projectId:'control',name:'General_Control',coordinatorName:'Iric'});
  const message = '长消息的末尾需要给角标留出空间，即使没有未读数也应该从相同的位置开始渐隐。';
  for (const sid of [solo.sessionId, ...['Sophia','Atlas'].map(name => team.find(m => m.name === name)!.sessionId)]) {
    await s.chat(sid, message);
    await until(() => s.replies(sid).at(-1)?.status === 'complete');
  }
  const {page:p, size, close, shot} = await desktop();
  t.after(close);
  await pair(p, s.server.port, await s.invite(s.admin,true));
  for (const name of ['TikHub','gpu-west','gpu-east']) {
    await p.getByRole('button',{name:'打开状态概览'}).click();
    await p.getByRole('button',{name:'置顶到左栏 · '+name}).click();
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({state:'hidden'});
  }
  await p.evaluate(() => Object.assign(localStorage,{palette:'yuzu',dark:'true'}));
  await size(375, 600);
  await p.reload();
  const view = p.locator('.mobile-page[data-view=messages]');
  const list = view.locator(':scope > .scroll');
  const rail = view.locator('.message-rail');
  // The list is already visible during the pop but cannot receive scrolls yet.
  const interactive = p.locator('.home-layer:not([inert])');
  const contact = (name:string) => view.locator('.mobile-record').filter({hasText:name});
  await view.locator('.project-fold').click();
  await contact('Sophia').click();
  await p.locator('main .theirs').filter({hasText:message}).waitFor();
  await p.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).click();
  await interactive.waitFor();
  await contact('Sophia').locator('.badge').waitFor({state:'detached'});
  await contact('Atlas').locator('.badge').waitFor();
  const swipe = async (open:boolean) => {
    const x = open ? 92 : 245;
    await p.mouse.move(x,237);
    await p.mouse.down();
    await p.mouse.move(open ? 245 : 92,237,{steps:8});
    await p.mouse.up();
    await p.waitForFunction(open => {
      const el = document.querySelector<HTMLElement>('.message-rail')!;
      const page = el.closest('.mobile-page')!;
      return el.inert !== open && parseFloat(getComputedStyle(page).getPropertyValue('--rail-progress')) === Number(open);
    },open);
  };
  const check = async (open:boolean) => {
    const stats = await view.evaluate(el => {
      const rail = el.querySelector('.message-rail')!;
      const inbox = el.querySelector('.mobile-inbox')!.getBoundingClientRect();
      const rows = [...el.querySelectorAll('.mobile-record')];
      const lines = rows.slice(1).map(row => {
        const line = getComputedStyle(row,'::before');
        return line.borderTopWidth === '1px' &&
          Math.abs(parseFloat(line.left) + row.getBoundingClientRect().left -
            row.querySelector('.nav-info')!.getBoundingClientRect().left) < .5;
      });
      const ends = rows.slice(1,3).map(r=>r.querySelector('.preview small')!.getBoundingClientRect().right);
      return {width: rail.clientWidth, available: inbox.width - 11,
        top:rail.getBoundingClientRect().top, inbox:inbox.bottom, lines, ends,
        overflow:rows.slice(1,3).every(r=>getComputedStyle(r.querySelector('.preview small')!).maskImage!=='none'),
        clipped:[...el.querySelectorAll('.nav-title,.project-fold,.preview,.message-rail,.mon-card,.mon-stats,.mon-name,.rail-balances time')]
          .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className),
        shift:rows[0].getBoundingClientRect().left-inbox.left};
    });
    assert.ok(Math.abs(stats.width-stats.available*.381966)<1, JSON.stringify(stats));
    assert.ok(Math.abs(stats.shift-(open ? stats.width+11 : 0)) < 1, JSON.stringify(stats));
    assert.ok(stats.lines.length === 6 && stats.lines.every(Boolean));
    assert.ok(stats.overflow && Math.abs(stats.ends[0] - stats.ends[1]) < .1, JSON.stringify(stats));
    assert.deepEqual(stats.clipped, []);
    return stats;
  };
  const checkEnd = async () => {
    const edges = await view.locator('.message-rows').evaluate(el => {
      const line = getComputedStyle(el, '::after');
      const left = parseFloat(line.marginInlineStart);
      return {width:line.borderTopWidth, left, right:left+parseFloat(line.width)-el.getBoundingClientRect().width};
    });
    assert.ok(edges.width==='1px' && Math.abs(edges.left)<.5 && Math.abs(edges.right)<.5, JSON.stringify(edges));
  };
  await check(false);
  await p.mouse.move(259,294);
  await p.mouse.wheel(0,108);
  await p.waitForFunction(() => document.querySelector('.mobile-page[data-view=messages] > .scroll')!.scrollTop >= 100);
  const top = await list.evaluate(el=>el.scrollTop);
  assert.ok(top >= 100);
  await swipe(true);
  await rail.locator('.rail-balance').filter({hasText:'40%'}).waitFor();
  await shot('message-rail-scrolled');
  const scrolled = await check(true);
  assert.equal(await list.evaluate(el=>el.scrollTop),top);
  assert.ok(scrolled.top>scrolled.inbox+20);
  assert.deepEqual(await rail.locator('.mon-name b').allTextContents(),['服务器','TikHub','gpu-west','gpu-east']);
  assert.deepEqual(await rail.locator('.rail-balance').allTextContents(),['0%','93%','40%']);
  // Observe the first interactive layout, before ResizeObserver can correct it.
  const dimensions = await rail.evaluateHandle(el => {
    const home = el.closest<HTMLElement>('.home-layer')!;
    const read = () => [el.clientWidth, ...Array.from(el.querySelectorAll('.mon-card'), card => card.clientHeight)];
    const before = read();
    let first: number[] | undefined;
    const observer = new MutationObserver(() => {
      if (home.inert) return;
      first = read();
      observer.disconnect();
    });
    observer.observe(home, {attributes:true, attributeFilter:['inert']});
    return () => ({before, first, settled:read()});
  });
  await contact('Sophia').click();
  await p.locator('main .theirs').filter({hasText:message}).waitFor();
  await p.locator('.workspace[data-phone-view=chat]:not([data-chat-motion])').waitFor();
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Emulation.setTouchEmulationEnabled', {enabled:true});
  try {
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:125,y:280}]});
    for (let i=1; i<=6; i++)
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:125+i*25,y:280+i*6}]});
    assert.ok((await p.locator('main.stage').boundingBox())!.x > 120);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await interactive.waitFor();
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await cdp.detach();
  }
  await rail.locator('.mon-card').first().waitFor();
  const sizes = await dimensions.evaluate(read => read());
  assert.deepEqual(sizes.first, sizes.before);
  assert.deepEqual(sizes.settled, sizes.before);
  assert.equal(await list.evaluate(el=>el.scrollTop),top);
  await dimensions.dispose();
  for (const [i, provider] of ['codex','claude','antigravity'].entries()) {
    await rail.locator('.rail-balance').nth(i).click();
    assert.equal(await p.locator('dialog').getByLabel('对话引擎').inputValue(), provider);
    assert.equal(await p.locator('dialog').getByLabel('模型',{exact:true}).count(),0);
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({state:'hidden'});
    assert.equal(await list.evaluate(el=>el.scrollTop),top);
  }
  await list.evaluate(el=>{el.scrollTop=0});
  for (const width of [320,375,390]) {
    await size(width,800);
    const first=await check(true);
    await checkEnd();
    assert.ok(Math.abs(first.top-first.inbox-6)<1);
    await shot('message-rail-'+width);
  }
  await swipe(false);
  await check(false);
  await shot('message-rail-closed');
  await size(390, 870);
  await checkEnd();
  await shot('end-contact-closed');
  await swipe(true);
  await checkEnd();
  await shot('end-contact-open');
  // Move the single-member project above the team, then check both possible endings.
  await s.chat(solo.sessionId, '检查结果已同步。');
  await until(() => s.replies(solo.sessionId).at(-1)?.status === 'complete');
  await view.locator('.mobile-contact.nested:last-child').waitFor();
  for (const state of ['expanded', 'folded']) {
    await checkEnd();
    await shot('end-' + state + '-open');
    await swipe(false);
    await checkEnd();
    await shot('end-' + state + '-closed');
    if (state === 'expanded') {
      await view.locator('.project-fold').click();
      await view.locator('.project-head:last-child').waitFor();
      await swipe(true);
    }
  }
});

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

test('phone exports one full message, keeps Markdown and prepares a private Bot draft without sending',
  { timeout: 45000 }, async t => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.w.register('anna', 'Anna');
    const bob = s.cmd('home', 'project', { projectId: 'group', name:'Study', coordinatorName: 'Bob' });
    const text = [
      '## 实验摘要', '', '保留 **对照组**，比较 `score` 和不同条件。', '',
      '| 条件 | 第一轮 | 第二轮 |', '| --- | --- | --- |', '| 对照 | 89% | 90% |', '| 改进 | 94% | 96% |',
      '', '1. 保留原始记录', '2. 复核结果', '', '```ts',
      ...Array.from({length:32}, (_, i) => 'const sample' + i + ' = ' + i + ';'),
      '```', '', '**末行 · 全部完成**',
    ].join('\n');
    await s.chat('anna',text);
    await until(() => s.replies('anna').at(-1)?.status === 'complete');
    const cells = (cell:string) => '| ' + Array(8).fill(cell).join(' | ') + ' |';
    await s.chat(bob.sessionId!,[cells('条件'),cells('---'),cells('已完成')].join('\n'));
    await until(() => s.replies(bob.sessionId!).at(-1)?.status === 'complete');
    const { page:p, instance, size, close, shot } = await desktop();
    t.after(close);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    await p.evaluate(() => Object.assign(localStorage,{palette:'warm',dark:'true'}));
    await size(320,660);
    await p.reload();
    const sheet = p.locator('.message-sheet[open]');
    const own = p.locator('main .mine').last();
    const reply = p.locator('main .theirs').last();
    const menu = (name:string) => sheet.getByRole('button',{name,exact:true});
    const preview = sheet.locator('.export-preview img');
    const composer = p.locator('main #message');
    await p.locator('.mobile-record').filter({hasText:'Bob'}).click();
    const table = reply.locator('table');
    await table.waitFor();
    const tableWidth = await table.evaluate(el => el.getBoundingClientRect().width);
    assert.ok(tableWidth > 320);
    await reply.locator('.message-more').click();
    await menu('导出为长图').click();
    await preview.waitFor();
    assert.ok(await preview.evaluate(async (el,width) => {
      const img = el as HTMLImageElement;
      await img.decode();
      return img.naturalWidth > width * 3;
    },tableWidth));
    await shot('export-wide-table');
    await menu('取消').click();
    await sheet.waitFor({state:'hidden'});
    await composer.fill('已有草稿');
    await p.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).click();
    await size(375,812);
    await p.locator('.mobile-record').filter({hasText:'Anna'}).click();
    await reply.locator('table').waitFor();
    // The sent text is collapsed to a short prefix in the conversation.
    await own.getByText('展开全文').waitFor();
    await own.locator('.bubble').hover();
    await p.mouse.down();
    await sheet.waitFor();
    await p.mouse.up();
    await menu('导出为长图').click();
    await preview.waitFor();
    assert.ok(await preview.evaluate(async el => {
      const img = el as HTMLImageElement;
      await img.decode();
      return img.naturalHeight > 3500;
    }));
    await menu('取消').click();
    await sheet.waitFor({state:'hidden'});
    await own.getByText('展开全文').waitFor();
    await reply.locator('.message-more').click();
    await shot('export-actions');
    await menu('导出为长图').click();
    await preview.waitFor({timeout:10000});
    const dimensions = await preview.evaluate(async el => {
      const image = el as HTMLImageElement;
      await image.decode();
      return [image.naturalWidth,image.naturalHeight];
    });
    assert.ok(dimensions[0] >= 800 && dimensions[1] > 3000, JSON.stringify(dimensions));
    await shot('export-preview');
    await sheet.locator('.export-preview').evaluate(el => el.scrollTop = el.scrollHeight);
    await shot('export-bottom');
    const dest = join(s.root, 'export-image.png');
    await instance.evaluate(({dialog},filePath) => {
      dialog.showSaveDialog = async () => ({canceled:false, filePath});
    },dest);
    await menu('另存为').click();
    await sheet.waitFor({state:'hidden'});
    const png = readFileSync(dest);
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],dimensions);
    if (process.env.BM_SCREENSHOTS) copyFileSync(dest, join(process.env.BM_SCREENSHOTS, 'export-image.png'));
    assert.equal(await p.locator('.message-print,iframe').count(),0);
    await reply.locator('.message-more').click();
    await menu('转发给其他 Bot').click();
    await sheet.locator('select').selectOption(bob.sessionId);
    await menu('打开草稿').click();
    await p.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#message')?.value.includes('末行'));
    assert.match(await composer.inputValue(), /^已有草稿\n\n转发自 Anna\n> /);
    assert.equal(s.replies(bob.sessionId!).length,1);
  });

test('desktop Worker workspace stays scoped to its owner across switches and archive', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const helper = s.cmd('helper','bot',{name:'Helper'});
  const first = s.cmd('helper','worker',{name:'Desk A'});
  const second = s.cmd('helper','worker',{name:'Desk B'});
  s.app.notes.save({botId:first.memberId,text:'First ledger',visibility:'scope'});
  s.app.notes.save({botId:second.memberId,text:'Second ledger',visibility:'scope'});
  const project = s.cmd('home','project',{projectId:'study',name:'Study',coordinatorName:'Alice'});
  s.cmd(project.sessionId,'worker',{name:'Reader'});
  const {page:p,size,close} = await desktop();
  t.after(close);
  await size(1380,860);
  await pair(p,s.server.port,await s.invite(s.admin,true));
  const select = (name:string) => p.locator('nav .identity').filter({hasText:name}).click();
  const panel = p.locator('#work-panel');
  const tab = (name:string) => panel.locator('.tabs').getByRole('button',{name,exact:true});
  const title = (name:string) => panel.locator('.panel-caption strong').filter({hasText:name});
  await select('Helper');
  await tab('工作区').click();
  await title('Helper').waitFor();
  await panel.locator('.worker-workspace').waitFor();
  const index = panel.locator('.worker-workspace');
  const original = join(s.w.files.workspace(s.l.bot('helper').scope),'estimate.txt');
  writeFileSync(original,'original estimate');
  await index.getByLabel('资料来源').selectOption(first.memberId!);
  await index.getByRole('button',{name:'关联文件'}).click();
  await index.getByText('estimate.txt',{exact:true}).click();
  await index.getByLabel('资料备注').fill('Estimate');
  await index.getByRole('button',{name:'关联文件'}).click();
  await index.getByText('estimate.txt',{exact:true}).waitFor();
  const entry = s.app.workspaceFiles.list({memberId:first.memberId}).items[0];
  assert.equal(entry.kind,'reference');
  assert.equal(entry.note,'Estimate');
  await index.getByLabel('资料来源').selectOption(second.memberId!);
  await index.getByText('已送达的附件和关联的文件会显示在这里。').waitFor();
  await index.getByLabel('资料来源').selectOption('');
  writeFileSync(original,'revised estimate');
  await index.getByText('estimate.txt',{exact:true}).click();
  await index.getByText('原文件已变更，索引未保存旧副本。').waitFor();
  await index.getByRole('button',{name:'查看当前版本'}).click();
  await index.getByText('revised estimate',{exact:true}).waitFor();
  await index.getByRole('button',{name:'移除关联'}).click();
  await index.getByText('已送达的附件和关联的文件会显示在这里。').waitFor();
  assert.equal(readFileSync(original,'utf8'),'revised estimate');
  for (const [name, note, other] of [['Desk A','First ledger','Second ledger'],['Desk B','Second ledger','First ledger']]) {
    await select(name);
    await title(name).waitFor();
    await panel.locator('.worker-workspace').waitFor();
    assert.equal(await tab('工作区').getAttribute('aria-pressed'),'true');
    assert.equal(await tab('Worker').count(),0);
    await tab('记忆').click();
    const notes = panel.locator('.notes');
    await notes.locator('.member-note summary').getByText(note,{exact:true}).waitFor();
    assert.ok(!(await notes.innerText()).includes(other));
  }
  await s.app.command({id:'archive',sessionId:second.sessionId,kind:'archive'});
  await p.locator('main .notice').filter({hasText:'已归档'}).waitFor();
  await tab('工作区').click();
  await panel.locator('.worker-workspace').waitFor();
  assert.ok(s.state(second.sessionId)?.archived);
  await select('Helper');
  await tab('工作').waitFor();
  assert.ok(!s.state(helper.sessionId)?.archived);
  await select('Alice');
  await tab('总览').waitFor();
  assert.equal(await tab('工作区').count(),0);
  await select('Reader');
  await tab('工作区').click();
  await title('Reader').waitFor();
  await panel.locator('.worker-workspace').waitFor();
  await select('Alice');
  await panel.locator('.tabs [aria-pressed=true]').filter({hasText:'总览'}).waitFor();
  assert.equal(await tab('工作区').count(),0);
  assert.equal(await panel.locator('.worker-workspace').count(),0);
});

test('matter filters use the original chat for tagging, sending and restoring', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.cmd('helper','bot',{name:'Helper'});
  await s.chat('helper','Keep this invoice');
  await s.chat('helper','Weather elsewhere');
  const {page:p,size,close} = await desktop();
  t.after(close);
  await size(1380,860);
  await pair(p,s.server.port,await s.invite(s.admin,true));
  await p.locator('nav .identity').filter({hasText:'Helper'}).click();
  const panel = p.locator('#work-panel');
  const msg = (text:string)=>p.locator('main .message.mine').filter({hasText:text});
  const bar = p.locator('main .matter-bar');
  const button = (root:Locator,name:string)=>root.getByRole('button',{name,exact:true});
  const invoice = msg('Keep this invoice');
  await invoice.hover();
  await button(invoice,'关联到事项').click();
  await button(panel,'新建事项').click();
  await panel.getByLabel('事项名称').fill('Invoices');
  await button(panel,'创建并关联').click();
  await panel.locator('.matter-row .item').filter({hasText:'Invoices'}).click();
  await bar.getByText('Invoices').waitFor();
  await invoice.waitFor();
  assert.equal(await msg('Weather elsewhere').count(),0);
  await p.locator('main #message').fill('Another invoice');
  await p.locator('main .send').click();
  await msg('Another invoice').locator('.bubble').waitFor();
  await button(bar,'返回完整对话').click();
  await msg('Weather elsewhere').waitFor();
  await msg('Another invoice').locator('.matter-chip').click();
  await bar.getByText('Invoices').waitFor();
  await button(panel,'管理事项 · Invoices').click();
  await panel.getByLabel('事项状态').selectOption('archived');
  await button(panel,'保存').click();
  await button(bar,'恢复跟进').click();
  await p.locator('main #message').waitFor();
  await button(invoice,'定位到原消息').click();
  await msg('Weather elsewhere').waitFor();
  assert.equal(await msg('Another invoice').count(),1);
  assert.equal(await bar.count(),0);
});
