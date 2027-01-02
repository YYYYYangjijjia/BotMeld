import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { connected } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';
import type { Page } from 'playwright';

async function checkTitleAxis(page: Page) {
  const centers = await page.locator('.pet-head .identity').evaluate((el) =>
    ['.avatar', '.who .clip', '.project-route .clip'].map((selector) => {
      const rect = el.querySelector(selector)!.getBoundingClientRect();
      return rect.left + rect.width / 2;
    }),
  );
  assert.ok(Math.max(...centers) - Math.min(...centers) < 1, 'avatar, name, project centers: ' + centers);
}

async function study(t: TestContext) {
  const s = await connected(t);
  t.after(() => s.server.close());
  const sid = s.cmd('home', 'project', {
    projectId: 'study',
    name: '睡眠与记忆',
    coordinatorName: 'Alice',
    coordinator: { title: '项目协调', pet: { kind: 'bunny', color: '#EE89AB', item: 'bloom' } },
    team: [
      { name: 'Bob', title: '数据分析', pet: { kind: 'bear', color: '#54AD92', item: 'specs' } },
      { name: 'Clara', title: '文献综述', pet: { kind: 'cat', color: '#EF915E', item: 'leaf' } },
    ],
  }).sessionId!;
  s.cmd('papers', 'bot', { name: '论文助手', pet: { kind: 'fox', color: '#DE7751' } });
  s.cmd('finance', 'bot', { name: '财经助手', pet: { kind: 'pup', color: '#718DCF' } });
  return { ...s, sid };
}

test('project chat centers both labels with and without a status', { timeout: 25000 }, async (t) => {
  const s = await study(t);
  await s.chat(s.sid, '检查标题');
  await until(() => s.replies(s.sid).length && !s.state(s.sid)?.active);
  const { page: p, close, size } = await desktop();
  t.after(close);
  await size(1440, 900);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  const header = p.locator('.pet-head .identity');
  await header.locator('.project-route').waitFor();
  const capture = async (name: string) => {
    if (process.env.BM_SCREENSHOTS)
      await header.screenshot({ path: join(process.env.BM_SCREENSHOTS, name + '.png') });
    await checkTitleAxis(p);
  };
  await capture('header-idle');
  await s.app.command({ kind: 'pause', sessionId: s.sid, id: 'pause' });
  await header.locator('.state').waitFor();
  await capture('header-status');
  await size(390, 844);
  await p.locator('.phone-head .project-route').waitFor();
  await p.locator('#message').blur();
  await capture('header-phone');
});

test('fresh-session reminder clears the floating bot header and keeps all actions reachable', async t => {
  const s = await connected(t, Date.now, [], undefined, { chatEngines: engineFixture(t) });
  t.after(() => s.server.close());
  await s.app.inspect('antigravity');
  const sid = s.cmd('home', 'project', {
    projectId: 'study', name: 'Work4', coordinatorName: 'Nova',
    coordinator: { provider: 'antigravity', pet: { kind: 'bot', color: '#EB6299', item: 'band' } },
  }).sessionId!;
  const idleSince = Date.now() - 1948 * 60_000;
  s.app.threads.reminder = () => ({
    token: 'test', earliest: idleSince, idleSince, used: 220045, capacity: 1048576,
    estimate: 80000, recent: 0, frequent: false,
  });
  await s.chat(sid, '检查会话提醒');
  await until(() => s.state(sid)?.threads?.reminder);
  const { page: p, close, size } = await desktop();
  t.after(close);
  await size(1340, 820);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await p.evaluate(() => Object.assign(localStorage, { language: 'en', palette: 'inkrose', dark: 'false' }));
  await p.reload();
  const reminder = p.locator('.rotation-hint');
  const check = async (name: string) => {
    if (process.env.BM_SCREENSHOTS)
      await p.locator('.chat').screenshot({ path: join(process.env.BM_SCREENSHOTS, `reminder-${name}.png`), animations: 'disabled' });
    // Focus shrinks the header. Two Playwright round trips can compare the
    // expanded header to the next frame's reminder. Check both in each frame.
    const gaps = await reminder.evaluate(async (hint, focused) => {
      const head = hint.parentElement!.querySelector('.pet-head')!;
      const distance = () => hint.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
      const samples = [distance()];
      const start = performance.now();
      while (focused && performance.now() - start < 320) {
        await new Promise<number>(requestAnimationFrame);
        samples.push(distance());
      }
      return samples;
    }, name === 'phone-focused');
    assert.ok(Math.min(...gaps) >= 0, `reminder overlaps header at ${name}: ${gaps}`);
    const actions = reminder.getByRole('button');
    assert.equal(await actions.count(), 4);
    for (const action of await actions.all()) await action.click({ trial: true });
  };
  await reminder.waitFor();
  for (const width of [1340, 1080, 375]) {
    await size(width, 780);
    await p.locator(width === 375 ? '.phone-head .project-route' : '.pet-head .project-route').waitFor();
    await check(String(width));
  }
  await p.locator('#message').focus();
  await check('phone-focused');
});

test('project roster aligns add with six avatars, preserves titles and fades the activity edge', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const team = [
    {name:'Morgan',title:'首席科研作者',pet:{kind:'pup',color:'#F8C240',item:'band'}},
    {name:'Avery',title:'独立科研审查员',pet:{kind:'bot',color:'#EB6299',item:'band'}},
    {name:'Dana',title:'实验设计与科学复核',pet:{kind:'bear',color:'#91CB68',item:'specs'}},
    {name:'Blair',title:'主代码与实验负责人',pet:{kind:'cat',color:'#387AE3',item:'leaf'}},
    {name:'Taylor',title:'文献研究与分析',pet:{kind:'bear',color:'#6FC2C8',item:'specs'}},
  ];
  const sid = s.cmd('home','project',{projectId:'study',name:'研究组',coordinatorName:'Alice',
    coordinator:{pet:{kind:'bunny',color:'#69CB79'}},team}).sessionId!;
  for (const title of ['分析样本分布','整理对照实验','复核实验结果']) {
    const task = s.task(sid, title, 'repeat');
    await until(() => !!s.l.task(task).reports.length);
    s.control(sid, task, 'accept');
  }
  const {page:p, size, close} = await desktop();
  t.after(close);
  await size(1440, 760);
  await pair(p, s.server.port, await s.invite(s.admin,true));
  const roster = p.locator('aside .team-roster');
  const panel = p.locator('aside .panel-body:visible');
  await roster.locator('.avatar').nth(5).waitFor();
  for (const member of team) {
    const slot = roster.getByRole('button',{name:member.name,exact:true});
    assert.equal(await slot.innerText(), member.name);
    assert.ok((await slot.getAttribute('aria-description'))?.includes(member.title));
  }
  const checkRow = async () => {
    const positions = await roster.locator('.avatar, .icon').evaluateAll(els => els.map(el => {
      const box = el.getBoundingClientRect();
      return [box.top, box.width, box.height];
    }));
    assert.deepEqual(positions, Array(7).fill(positions[0]));
    const crown = roster.getByRole('img', { name: '项目协调者' });
    assert.equal(await crown.count(), 1);
    assert.ok(await crown.evaluate(el => {
      const marker = el.getBoundingClientRect();
      const slot = el.closest('button')!;
      const pet = slot.querySelector('.avatar')!.getBoundingClientRect();
      return marker.top >= slot.getBoundingClientRect().top && marker.bottom <= pet.top &&
        Math.abs(marker.left + marker.width / 2 - pet.left - pet.width / 2) <= 1 &&
        pet.bottom <= slot.querySelector('.clip')!.getBoundingClientRect().top;
    }));
    assert.ok(await roster.evaluate(el => el.scrollWidth <= el.clientWidth));
  };
  const capture = async (name:string) => {
    if (process.env.BM_SCREENSHOTS)
      await panel.screenshot({path:join(process.env.BM_SCREENSHOTS, 'overview-' + name + '.png'),animations:'disabled'});
  };
  await p.locator('.nav-bottom .palette-trigger').click();
  await p.getByRole('button',{name:'暖陶',exact:true}).click();
  await p.getByRole('button',{name:'切换明暗',exact:true}).click();
  await checkRow();
  await capture('compact');
  if (process.env.BM_SCREENSHOTS)
    await p.locator('nav.left .directory').screenshot({path:join(process.env.BM_SCREENSHOTS, 'member-list.png')});
  const divider = p.getByRole('separator',{name:'调整工作栏'});
  for (let i=0; i<5; i++) await divider.press('ArrowLeft');
  await p.waitForFunction(() => document.querySelector('aside.right')?.clientWidth === 450);
  await checkRow();
  const activity = panel.locator('.activity-list');
  assert.equal(await activity.evaluate(el => getComputedStyle(el, '::after').pointerEvents), 'none');
  await capture('wide');
  await panel.evaluate(el => {el.scrollTop = el.scrollHeight});
  await capture('end');
  const last = activity.locator('button').last();
  assert.ok((await last.boundingBox())!.y + (await last.boundingBox())!.height < (await panel.boundingBox())!.y + (await panel.boundingBox())!.height);
  await last.click();
  await p.locator('dialog[open]').waitFor();
});

test('pink palettes keep the desktop role, lead and unread distinct and tint phone lists and chats', {timeout: 60000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const alice = s.cmd('home', 'project', {
    projectId:'study', name:'Work4', coordinatorName:'Alice',
    coordinator:{ title:'项目协调', pet:{kind:'bunny', color:'#69CB79', item:'bloom'} },
    team:[
      {name:'Nova',title:'独立科研审查员',pet:{kind:'bot',color:'#EB6299',item:'band'}},
      {name:'Atlas',title:'主代码与实验负责人',pet:{kind:'cat',color:'#387AE3',item:'leaf'}},
      {name:'Sophia',title:'首席科研合作者',pet:{kind:'pup',color:'#F8C240',item:'band'}},
    ],
  }).sessionId!;
  const roster = s.l.roster(s.l.actor(alice)!);
  const reader = s.cmd(alice, 'worker', {name:'Reader'});
  s.cmd(reader.sessionId, 'profile', {pinned:false});
  const output = s.app.messages.output.bind(s.app.messages);
  s.app.messages.output = (state, turn, e) => output(state, turn, e.type === 'message.completed'
    ? {...e, text:'收到，已核对 `sample.csv` 中的记录。'} : e);
  const send = async (name:string) => {
    const id = roster.find(m => m.name === name)!.sessionId;
    await s.chat(id,'请核对最新的实验结果。');
    await until(() => s.replies(id).at(-1)?.status === 'complete');
  };
  await send('Nova');
  const {page:p, size, close, shot} = await desktop();
  t.after(close);
  await size(1280, 800);
  await pair(p, s.server.port, await s.invite(s.admin,true));
  const apply = async (palette:string,dark:boolean) => {
    await p.evaluate(opts => Object.assign(localStorage,opts),{leftWidth:'240',palette,dark:String(dark)});
    await p.reload();
  };
  const bots = p.locator('nav .project-bot');
  const lead = bots.filter({hasText:'Alice'});
  const nova = bots.filter({hasText:'Nova'});
  await nova.locator('.identity').click();
  await send('Alice');
  await send('Atlas');
  const variants = [
    ['berry', false, '#f5dceb','#f7e0ed','#fcebf4','#5c9400','#fef4f9','#f5c4df'],
    ['berry', true, '#140a11','#180c14','#281622','#c6f24e','#2d1927','#581e43'],
    ['inkrose', false, '#f4dde6','#f6dfe8','rgba(186, 66, 112, 0.12)','#181115','#fdf3f7','#f3c6d6'],
    ['inkrose', true, '#0b0a0b','#0f0d0f','#1a1719','#d9789e','#1e1b1d','#3c1b2a'],
  ] as const;
  const rgb = (hex:string) => 'rgb(' + hex.slice(1).match(/../g)!.map(x=>parseInt(x,16)).join(', ') + ')';
  for (const [palette,dark] of variants) {
    await apply(palette,dark);
    await nova.locator('.identity').click();
    await lead.locator('.badge.blue').waitFor();
    assert.equal(await p.locator('nav .shortcuts .badge.blue').count(), 1);
    assert.deepEqual(await bots.locator('.nav-lead').allTextContents(), ['协调']);
    assert.equal(await lead.locator('.fold').count(),1);
    assert.ok(await bots.evaluateAll(rows => rows.every(el => {
      const rect = (s:string) => {
        const part = el.querySelector(s);
        if (!part) throw Error('Missing desktop team element ' + s + ' in ' + el.className);
        return part.getBoundingClientRect();
      };
      const name = rect('.nav-title > span'), role = rect('.nav-title > small');
      return name.bottom <= role.top && name.left === role.left && el.scrollWidth <= el.clientWidth &&
        (!el.querySelector('.nav-lead') || (rect('.badge').bottom + 4 <= rect('.nav-lead').top &&
          rect('.badge').height === 16 && getComputedStyle(el.querySelector('.nav-lead')!).fontSize === '10px' &&
          rect('.nav-lead').right <= rect('.fold').left));
    })));
    assert.ok(await nova.evaluate(el => {
      const role = el.querySelector('.nav-title > small')!;
      const stripe = getComputedStyle(el, '::before');
      return role.clientWidth >= role.scrollWidth && stripe.boxShadow.includes('inset') &&
        parseFloat(stripe.height) === el.clientHeight && stripe.borderRadius === getComputedStyle(el).borderRadius;
    }));
    await p.locator('main .theirs .bubble').last().waitFor();
    await p.mouse.move(400,500);
    await bots.last().scrollIntoViewIfNeeded();
    await shot('desktop-team-' + palette + (dark?'-dark':'-light'));
  }
  s.cmd('papers','bot',{name:'论文助手',pet:{kind:'fox',color:'#DE7751'}});
  const solo = s.cmd('home','project',{projectId:'control',name:'General_Control',coordinatorName:'Iric'}).sessionId!;
  await s.chat(solo,'数据清单有变化吗？');
  await until(() => s.replies(solo).at(-1)?.status === 'complete');
  await s.chat('papers','检查一下论文中的实验设计。');
  await until(() => s.replies('papers').at(-1)?.status === 'complete');
  const home = p.locator('.mobile-home');
  for (const width of [320, 360, 375, 390]) {
    await size(width, width === 320 ? 568 : 844);
    for (const [palette,dark,list,tabs,inbox,action,bot,user] of variants) {
      await apply(palette,dark);
      const contact = home.locator('.project-head .mobile-record');
      await contact.locator('.badge.blue').waitFor();
      await home.locator('.project-fold .team-hint.unread').waitFor();
      const name = width + '-' + palette + (dark?'-dark':'-light');
      const colors = await home.evaluate(el => ['.project-head .mobile-record',
        '.mobile-tabs','.mobile-inbox','.mobile-new','.project-head .badge.blue','.mobile-tabs .badge.blue']
        .map(s => getComputedStyle(el.querySelector(s)!).backgroundColor));
      assert.deepEqual(colors, [list,tabs,inbox,action,action,action].map(c => c.startsWith('#') ? rgb(c) : c),name);
      const surfaces = await home.evaluate(el => [el.closest('.shell')!, el.parentElement!, el,
        ...el.querySelectorAll('.mobile-page, .mobile-page > header')].map(n => getComputedStyle(n).backgroundColor));
      assert.deepEqual([...new Set(surfaces)], [rgb(list)], name);
      const tagInk = await contact.locator('.project-tag .clip').evaluate(el=>getComputedStyle(el).color);
      assert.equal(tagInk, rgb(palette==='berry' ? dark?'#f9b8dc':'#8f255f' : dark?'#f4aec9':'#8a2a50'));
      if (palette==='inkrose' && dark) {
        assert.deepEqual(await home.locator('.mobile-new, .badge.blue').evaluateAll(els =>
          [...new Set(els.map(el=>getComputedStyle(el).color))]),[rgb('#1a0810')]);
      }
      await shot('messages-' + name);
      const fold = home.locator('.project-fold');
      const fill = () => fold.evaluate(async el => {
        await Promise.all(el.getAnimations().map(animation => animation.finished));
        return getComputedStyle(el).backgroundColor;
      });
      if (palette === 'inkrose' && !dark) assert.equal(await fill(), inbox);
      await fold.click();
      if (palette === 'inkrose' && !dark) {
        await p.mouse.move(0, 0); // Measure the resting fill, not desktop hover.
        assert.equal(await fill(), inbox);
      }
      await home.locator('.nested .mobile-record').filter({hasText:'Nova'}).click();
      await p.locator('main .theirs .bubble').last().waitFor();
      assert.deepEqual(await p.locator('main').evaluate(main => ['.theirs .bubble','.mine .bubble']
        .map(s => getComputedStyle(main.querySelector(s)!).backgroundColor)),[bot,user].map(rgb));
      await p.locator('main #message').fill('好，谢谢。');
      if (palette==='inkrose' && dark) {
        const send = p.locator('main button.send:enabled');
        await send.waitFor();
        await send.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
        assert.equal(await send.evaluate(el=>getComputedStyle(el).backgroundColor),rgb('#e284a8'));
      }
      await shot('chat-' + name);
      await p.locator('main #message').fill('');
      await p.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).click();
    }
  }
});

test('palette retains focus across initial observer delivery and a 5 to 3 slot resize', async t => {
  const s = await study(t);
  const { page:p, size, close } = await desktop();
  t.after(close);
  await size(1280, 800);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  const footer = p.locator('.nav-bottom');
  await footer.locator('.palette-trigger').evaluate(async trigger => {
    (trigger as HTMLElement).click();
    await Promise.resolve();
    trigger.parentElement!.querySelector<HTMLButtonElement>('.swatches button[aria-label="绯樱砚"]')!.focus();
  });
  const rose = footer.getByRole('button', { name:'绯樱砚', exact:true });
  const centered = () => rose.evaluate(async el => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const box = el.getBoundingClientRect();
    const rail = el.parentElement!.getBoundingClientRect();
    return document.activeElement === el && Math.abs(box.left + box.width / 2 - rail.left - rail.width / 2) < 1;
  });
  await footer.locator('.palette-panel').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  assert.ok(await centered());
  const row = footer.locator('.swatches');
  await row.evaluate(el => { el.style.flex = '0 0 138px'; });
  assert.ok(await row.evaluate(el => el.clientWidth < 150));
  assert.ok(await centered());
  await rose.click();
  assert.equal(await rose.getAttribute('aria-pressed'), 'true');
});

test('ten device palettes fit the narrow sidebar and phone, persist and reset invalid choices', { timeout: 65000 }, async t => {
  const s = await study(t);
  const { page:p, size, close, shot } = await desktop();
  t.after(close);
  await size(1280, 800);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await p.evaluate(() => {
    localStorage.setItem('leftWidth', '240');
    localStorage.setItem('palette', 'constructor');
  });
  await p.reload();
  const footer = p.locator('.nav-bottom');
  await footer.waitFor();
  assert.equal(await p.evaluate(() => localStorage.getItem('palette')), 'mist');
  const art = await readFile(new URL('../public/mark.svg', import.meta.url), 'utf8');
  const paths = Array.from(art.matchAll(/<path d="([^"]+)"/g), m => m[1]);
  const palettes = [['mist','雾蓝'], ['warm','暖陶'], ['astral','星砚雅青'], ['graphite','墨韵白'],
    ['rose','绯樱砚'], ['wisteria','紫藤雾'], ['yuzu','暮紫青柠'], ['jade','石绿鎏金'],
    ['berry','莓粉青柠'], ['inkrose','烟粉墨银']];
  const last = palettes.at(-1)![1]!, previous = palettes.at(-2)![1]!;
  for (const phone of [false, true]) {
    const area = phone ? p.locator('.mobile-home') : footer;
    const button = (name:string) => area.getByRole('button', { name, exact:true });
    if (phone) {
      await size(320, 568);
      await p.reload();
      await button('我的').click();
    }
    const trigger = area.locator('.palette-trigger');
    const row = area.locator('.swatches');
    const picker = area.locator('.palette-picker');
    await picker.scrollIntoViewIfNeeded();
    const position = await picker.boundingBox();
    if (!phone) await trigger.click();
    await row.hover();
    await picker.locator('.palette-panel').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    assert.equal(await row.evaluate(el => {
      const rail = el.getBoundingClientRect();
      return Array.from(el.querySelectorAll('.sample')).filter(dot=>{
        const box=dot.getBoundingClientRect();
        return box.left >= rail.left && box.right <= rail.right;
      }).length;
    }),5);
    assert.match(await row.evaluate(el => getComputedStyle(el).maskImage), /linear-gradient/);
    assert.equal(await row.locator('button').count(), palettes.length);
    if (phone) assert.equal(await button(last).getAttribute('aria-pressed'), 'true');
    const prefix = phone ? 'phone' : 'desktop';
    await shot(prefix + '-picker');
    const activeName = phone ? last : '雾蓝';
    const origin = (await button(activeName).boundingBox())!;
    const rail = (await row.boundingBox())!;
    const moves = (name: string) => p.waitForFunction(({name, x}) => {
      const el = document.querySelector<HTMLElement>('.palette-picker[data-open=true] .swatches button[aria-label="' + name + '"]');
      return !!el && Math.abs(el.getBoundingClientRect().x - x) < 0.35;
    }, {name, x:origin.x});
    await row.hover();
    await p.mouse.wheel(0, phone ? 100 : -100);
    await moves(phone ? '雾蓝' : last);
    await p.mouse.wheel(0, phone ? -100 : 100);
    await moves(activeName);
    await row.evaluate((el, step) => {
      for (let i=0; i<10; i++) el.dispatchEvent(new WheelEvent('wheel', {deltaX: -step/10, cancelable:true, bubbles:true}));
    }, origin.width);
    await moves(phone ? previous : last);
    await p.mouse.wheel(0, 100);
    await moves(activeName);
    await p.mouse.move(origin.x + origin.width / 2, rail.y + rail.height / 2);
    await p.mouse.down();
    await p.mouse.move(origin.x - origin.width / 2, rail.y + rail.height / 2, { steps: 6 });
    await p.mouse.up();
    await moves(phone ? '雾蓝' : '暖陶');
    assert.equal(await button(activeName).getAttribute('aria-pressed'), 'true');
    if (phone) {
      // Swipe far enough to trigger navigation from "Me" to "Projects" if the deck steals the gesture.
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled:true });
      const x = rail.x + origin.width / 2, y = rail.y + rail.height / 2;
      for (let i=0; i<=8; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{x:x + i * origin.width / 4, y}],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
      await moves(previous);
      assert.equal(await area.getAttribute('data-page'), 'me');
      assert.equal(await trigger.count(), 0);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled:false });
      await cdp.detach();
    }
    await button('下一套配色').click();
    await moves(phone ? activeName : '星砚雅青');
    await button('上一套配色').click();
    await moves(phone ? previous : '暖陶');
    if (!phone) {
      await button('星砚雅青').hover();
      assert.equal(await picker.locator('.palette-caption strong').innerText(), '星砚雅青');
      await trigger.hover();
      assert.equal(await picker.locator('.palette-caption strong').innerText(), activeName);
      await p.keyboard.press('ArrowLeft');
      await moves(activeName);
      await p.keyboard.press('ArrowRight');
      await moves('暖陶');
      await p.keyboard.press('Escape');
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.deepEqual(await picker.boundingBox(), position);
      await trigger.click();
      await button('暖陶').click();
      await moves('暖陶');
      await button('星砚雅青').click();
      await moves('星砚雅青');
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    }
    const mark = p.locator(phone ? '.mobile-account .brand-mark' : '.nav-head .brand-mark');
    assert.deepEqual(await mark.locator('path').evaluateAll(nodes => nodes.map(el => el.getAttribute('d'))), paths);
    const colors = new Set<string>();
    for (const [key,label] of palettes) {
      if (!phone) await trigger.click();
      await button(label).focus();
      await button(label).click();
      await moves(label);
      if (!phone) assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      else assert.match(await picker.locator('.palette-caption').innerText(), new RegExp(label));
      for (let i=0; i<2; i++) {
        if (phone) {
          const dark = await p.locator('body.dark').count();
          await picker.getByRole('button',{name:dark?'浅色':'深色',exact:true}).click();
          assert.equal(await p.locator('body.dark').count(),dark ? 0 : 1);
        }
        else await button('切换明暗').click();
        if (!phone) assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        if (phone) await p.locator('.mobile-tabs [aria-current]').evaluate(el =>
          Promise.all(el.getAnimations().map(a => a.finished)));
        const reading = await picker.evaluate(el => {
          const css = getComputedStyle(document.body);
          const color = (name:string) => css.getPropertyValue('--bm-' + name).trim();
          // The original themes derive some tokens with color-mix().
          const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true})!;
          function luminance(name:string) {
            const token = color(name);
            if (!CSS.supports('color', token)) throw Error(name + ': ' + token);
            ctx.fillStyle = token;
            ctx.fillRect(0,0,1,1);
            const rgb = Array.from(ctx.getImageData(0,0,1,1).data.slice(0,3), v => v / 255)
              .map(v => v <= .04045 ? v / 12.92 : ((v+.055)/1.055)**2.4);
            return .2126*rgb[0] + .7152*rgb[1] + .0722*rgb[2];
          }
          function contrast(fg:string,bg:string) {
            const x=luminance(fg), y=luminance(bg);
            return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
          }
          const row = el.parentElement!;
          const connection = row.querySelector('.connection');
          return {
            id:localStorage.getItem('palette'), mode:document.body.classList.contains('dark')?'dark':'light',
            overflow:row.scrollWidth-row.clientWidth,
            clipped:connection && connection.scrollWidth>connection.clientWidth+1,
            ratios:[contrast('ink','bot-bubble'),contrast('user-ink','user-bubble'),
              contrast('accent-ink',color('text-button')?'text-button':'accent'),contrast('ink2','sidebar'),contrast('inline-ink','bot-bubble')],
          };
        });
        assert.equal(reading.id,key);
        const logo = await mark.evaluate(svg => {
          const [front, back] = Array.from(svg.querySelectorAll('path'), path => path.getAttribute('fill'));
          const gradients = [...svg.querySelectorAll('defs > *')].map(g => 'url(#'+g.id+')');
          const word = svg.parentElement!.querySelector('.brand-word-meld')!;
          const mid = getComputedStyle(svg.querySelectorAll('stop')[1]).stopColor;
          const active = document.querySelector('.mobile-tabs [aria-current] .tab-mark svg');
          const accent = getComputedStyle(svg).getPropertyValue('--accent').trim();
          const rgb = accent.slice(1).match(/../g)!.map(pair => parseInt(pair, 16));
          return {front, back, gradients, mid, meld:getComputedStyle(word).fill, opacity:getComputedStyle(word).opacity,
            accent: 'rgb(' + rgb.join(', ') + ')', active: active && getComputedStyle(active).color};
        });
        assert.deepEqual([logo.front, logo.back], logo.gradients);
        const pinkInk = key==='inkrose' && reading.mode==='light';
        assert.equal(logo.mid, key==='berry' ? 'rgb(224, 93, 155)' : pinkInk ? 'rgb(217, 91, 139)' : logo.accent);
        assert.equal(logo.meld, pinkInk ? 'rgb(194, 63, 115)' : logo.accent);
        assert.equal(logo.opacity, key==='graphite' ? '0.64' : '1');
        if (phone) assert.equal(logo.active, logo.accent);
        colors.add(logo.mid + logo.meld);
        assert.ok(!reading.clipped && reading.overflow<=1, JSON.stringify(reading));
        assert.ok(Math.min(...reading.ratios) >= 4.5, JSON.stringify(reading));
        await shot((phone?'phone-':'desktop-') + key + '-' + reading.mode);
      }
    }
    assert.equal(colors.size, palettes.length * 2);
    if (phone) {
      await size(390, 844);
      await mark.scrollIntoViewIfNeeded();
      await shot('phone-brand');
    }
  }
});

test('chat palettes keep wrapped code separate from code blocks and fit four-column replies', async t => {
  const s = await study(t);
  const text = [
    '| 层级 | 预期 | 建议 | 影响 |',
    '| --- | --- | --- | --- |',
    '| 第 2 层（干预窗口） | 无改动不会进入第 2 层 | 立即跑第 2 层 GPU | 改动后可从头核查两类样本的差异 |',
    '',
    '先检查 `readout.py`，再核对指令 `"The blue ball starts moving to the right first. About one second later, the red ball starts moving to the right."` 的时间顺序。',
    '',
    '~~~text', 'start = 0', '~~~',
  ].join('\n');
  const output = s.app.messages.output.bind(s.app.messages);
  s.app.messages.output = (state, turn, e) =>
    output(state, turn, e.type === 'message.completed' ? {...e, text} : e);
  await s.chat(s.sid, 'test');
  await until(() => !s.state(s.sid)?.active && s.replies(s.sid).length);
  const {page:p, close, size} = await desktop();
  t.after(close);
  await size(1440, 900);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  const inline = p.locator('.theirs .bubble p code').last();
  await inline.waitFor();
  const button = (name:string) => p.getByRole('button', {name,exact:true});
  for (const theme of ['暖陶','星砚雅青','雾蓝','墨韵白','绯樱砚','紫藤雾','暮紫青柠','石绿鎏金','莓粉青柠','烟粉墨银']) {
    await p.locator('.nav-bottom .palette-trigger').click();
    await button(theme).focus();
    await button(theme).click();
    for (let i=0; i<2; i++) {
      await button('切换明暗').click();
      const view = await inline.evaluate(code => {
        const css = getComputedStyle(code);
        const bubble = code.closest('.bubble')!;
        const table = bubble.querySelector('.table-scroll')!;
        return {
          scheme:document.body.className.replace(' ', '-'),
          color:css.color, border:css.borderTopWidth, fragments:code.getClientRects().length,
          ratio:parseFloat(css.fontSize) / parseFloat(getComputedStyle(code.parentElement!).fontSize),
          blockBorder:getComputedStyle(bubble.querySelector('pre code')!).borderTopWidth,
          shadow:getComputedStyle(bubble).boxShadow,
          highlight:getComputedStyle(document.querySelector('.mine .bubble')!).boxShadow,
          tableOverflow:table.scrollWidth - table.clientWidth,
        };
      });
      assert.ok(view.fragments > 1 && Math.abs(view.ratio - .9) < .01);
      assert.equal(view.border, '1px');
      assert.equal(view.blockBorder, '0px');
      assert.notEqual(view.shadow, 'none');
      assert.ok(view.highlight.includes(view.shadow));
      assert.equal(view.tableOverflow, 0);
      const units = p.locator('.theirs td .cell-unit');
      assert.deepEqual(await units.allTextContents(), ['第 2 层','（干预窗口）','第 2 层','第 2 层']);
      assert.ok(await units.evaluateAll(els => els.every(el =>
        el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)))));
      if (view.scheme === 'pal-warm-dark') {
        assert.equal(view.color, 'rgb(239, 230, 213)');
        assert.match(view.highlight, /inset/);
      }
      if (process.env.BM_SCREENSHOTS) await p.locator('.bubbles').screenshot({
        path:join(process.env.BM_SCREENSHOTS, view.scheme + '.png'), animations:'disabled',
      });
    }
  }
});

test(
  'companion light, floating header and scroll anchors survive background, history and streaming',
  { timeout: 55000 },
  async (t) => {
    const s = await study(t);
    const { sid, app } = s;
    // Use the loopback engine fixture with short, realistic Markdown replies.
    const exchanges = [
      ['今天先核对哪些数据？', '先核对睡眠时长和次日回忆得分，再检查缺失记录。'],
      [
        '昨晚的数据跑完了吗？先告诉我异常样本对结论的影响。',
        '初步分析完成了。**45 份完整记录**里，睡眠时长和次日回忆得分呈弱正相关。\n\n另外 3 份缺少睡眠时长，我会单独核对原始记录。',
      ],
      [
        '这三份记录怎么处理比较好？',
        '建议先保留原始数据，把主分析和复核分开。\n\n| 样本 | 数量 | 处理方式 |\n| --- | ---: | --- |\n| 记录完整 | 45 | 纳入主分析 |\n| 时长缺失 | 3 | 核对设备日志 |\n\n如果能找回时间戳，就补做一次敏感性分析，比较两次结果。',
      ],
      ['好，报告里也写清楚缺失原因。', '好的。我会在结果表旁注明样本数量和排除原因，方便复查。'],
    ];
    const output = app.messages.output.bind(app.messages);
    let reply = '';
    app.messages.output = (state, turn, e) =>
      output(state, turn, e.type === 'message.completed' ? { ...e, text: reply } : e);
    for (const [question, answer] of exchanges) {
      reply = answer;
      await s.chat(sid, question);
      await until(
        () => !s.state(sid)?.active && app.messages.page(sid, 0, 1, true).messages.at(-1)?.text === answer,
      );
      if (question === exchanges[0][0]) {
        for (let i = 1; i <= 65; ++i) {
          const turnId = 'history' + i;
          output(s.l.state(sid)!, turnId, {
            type: 'message.completed',
            turnId,
            itemId: 'answer',
            text: '核对记录 ' + i + '。',
          });
        }
      }
    }

    const d = await desktop();
    t.after(d.close);
    const { page: p, instance } = d;
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await d.size(1440, 900);
    await pair(p, s.server.port, await s.invite(s.admin, true));
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const log = p.locator('.bubbles');
    const top = () => log.evaluate((el) => el.scrollTop);
    const header = p.locator('.pet-head .who');
    const choose = async (mode: string) => {
      await button('聊天背景').click();
      await p.locator('#ambient-options [data-mode=' + mode + ']').click();
      await p.locator('.workspace[data-ambient=' + mode + ']').waitFor();
      await p.mouse.move(5, 5);
    };
    const light = () =>
      p.locator('main .chat').evaluate((el) => {
        const style = getComputedStyle(el, '::before');
        return {
          name: style.animationName,
          state: style.animationPlayState,
          opacity: +style.opacity,
          tint: style.getPropertyValue('--companion-tint'),
          transform: style.transform,
        };
      });
    await p.getByText('好的。我会在结果表旁', { exact: false }).last().waitFor();
    await p.locator('.workspace[data-ambient=still]').waitFor();
    await p.waitForFunction(() => document.querySelector('.bubbles')!.scrollTop > 0);
    const who = await header.boundingBox();
    const avatar = await header.locator('.avatar').boundingBox();
    assert.equal(avatar?.width, 50);
    assert.ok(
      Math.abs(
        avatar!.x +
          25 -
          (await p.locator('main').evaluate((el) => el.getBoundingClientRect().x + el.clientWidth / 2)),
      ) < 2,
    );
    const mask = await log.evaluate((el) => {
      const style = getComputedStyle(el);
      return { image: style.maskImage, width: style.scrollbarWidth, color: style.scrollbarColor,
        thumb: getComputedStyle(el, '::-webkit-scrollbar').width };
    });
    assert.equal(mask.width, 'auto');
    assert.equal(mask.color, 'auto');
    assert.equal(mask.thumb, '9px');
    assert.match(mask.image, /radial-gradient/);
    assert.match(mask.image, /18px/);
    await p.waitForTimeout(500);
    const still = await light();
    assert.equal(still.name, 'none');
    assert.ok(still.opacity > 0);
    await d.shot('still');
    await choose('plain');
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.chat')!, '::before').opacity === '0',
    );
    await d.shot('plain');
    // Playwright emulates persistent focus. Let the real BrowserWindow blur for this test.
    const devtools = await p.context().newCDPSession(p);
    await devtools.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await devtools.send('Performance.enable');
    const sample = async (mode: 'plain' | 'motion' | 'hidden') => {
      const read = async () =>
        Object.fromEntries(
          (await devtools.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
        );
      const start = await read();
      // Install the probe before hiding. A hidden renderer may suspend both
      // requestAnimationFrame and Playwright's normal locator polling.
      const frames = await p.evaluateHandle((hidden) => {
        const workspace = document.querySelector('.workspace')!;
        const sample = { count: 0, id: 0, paused: [] as string[] };
        const observer = new MutationObserver(() => {
          if (!workspace.hasAttribute('data-paused')) return;
          sample.paused = document
            .querySelector('main .chat')!
            .getAnimations({ subtree: true })
            .filter((a) => a instanceof CSSAnimation && a.animationName === 'ambient-drift')
            .map((a) => a.playState);
        });
        if (hidden) observer.observe(workspace, { attributes: true, attributeFilter: ['data-paused'] });
        const tick = () => {
          if (!hidden || document.hidden || !document.hasFocus()) sample.count++;
          sample.id = requestAnimationFrame(tick);
        };
        sample.id = requestAnimationFrame(tick);
        return { sample, observer };
      }, mode === 'hidden');
      if (mode === 'hidden')
        await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      await delay(1000);
      if (mode === 'hidden')
        await instance.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          win.show();
          win.focus();
        });
      const end = await read();
      const { callbacks, paused } = await frames.evaluate(({ sample: { id, count, paused }, observer }) => {
        observer.disconnect();
        cancelAnimationFrame(id);
        return { callbacks: count, paused };
      });
      await frames.dispose();
      if (mode === 'hidden') assert.deepEqual(paused, ['paused', 'paused']);
      t.diagnostic(
        mode +
          ' ' +
          JSON.stringify({
            callbacks,
            layouts: end.LayoutCount - start.LayoutCount,
            taskMs: Math.round(1000 * (end.TaskDuration - start.TaskDuration)),
          }),
      );
    };
    await sample('plain');
    await choose('motion');
    await p.waitForTimeout(550);
    const first = await light();
    assert.equal(first.name, 'ambient-drift');
    assert.equal(first.state, 'running');
    if (process.env.BM_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.BM_SCREENSHOTS, 'motion.png') });
    await sample('motion');
    assert.notEqual((await light()).transform, first.transform);
    await button('展开右栏').click();
    await button('还原右栏').waitFor();
    assert.equal((await light()).state, 'paused');
    await button('还原右栏').click();
    await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
    await sample('hidden');
    await p.waitForFunction(() => !document.querySelector('.workspace')!.hasAttribute('data-paused'));
    assert.equal((await light()).state, 'running');
    await devtools.detach();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await light()).name, 'none');
    await p.emulateMedia({ reducedMotion: 'no-preference' });

    const input = p.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('下一轮再验证一下');
    await p
      .getByLabel('选择文件')
      .setInputFiles({ name: '附录.md', mimeType: 'text/markdown', buffer: Buffer.from('sample') });
    const remove = button('移除 附录.md');
    await remove.waitFor();
    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - 234;
    });
    await button('回到最新消息').waitFor();
    const read = await top();
    await choose('plain');
    await choose('still');
    assert.equal(await top(), read);
    assert.equal(await input.inputValue(), '下一轮再验证一下');
    await remove.click();
    await input.fill('');
    await p.waitForTimeout(550);
    assert.deepEqual(await header.boundingBox(), who);
    await log.evaluate((el) => {
      el.scrollTop += 29;
    });
    await d.shot('history');
    await button('切换明暗').click();
    await p.waitForTimeout(450);
    await d.shot('dark');
    await button('聊天背景').click();
    await d.shot('options');
    await p.keyboard.press('Escape');
    assert.equal(await button('聊天背景').getAttribute('aria-expanded'), 'false');
    await p.locator('#ambient-options[inert]').waitFor({state:'attached'});
    await p.locator('#ambient-options').waitFor({state:'hidden'});
    await button('切换明暗').click();
    await log.evaluate((el) => {
      el.scrollTop = 0;
    });
    await button('查看更早的消息').click();
    await p.getByText(exchanges[0][0], { exact: true }).first().waitFor({ state: 'attached' });
    await p.waitForFunction(() => document.querySelector('.bubbles')!.scrollTop > 0);
    const reading = await top();
    const stream = (text: string) =>
      output(s.l.state(sid)!, 'live', { type: 'message.delta', turnId: 'live', itemId: 'partial', text });
    stream('实时分析');
    await p.locator('main .theirs').filter({ hasText: '实时分析' }).last().waitFor();
    assert.equal(await top(), reading);
    await button('回到最新消息').click();
    const atEnd = () =>
      p.waitForFunction(() => {
        const el = document.querySelector('.bubbles')!;
        return el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
      });
    await atEnd();
    stream('\n\n' + '新增一行结果。\n\n'.repeat(25) + '追加完成');
    await p.locator('main .theirs').filter({ hasText: '追加完成' }).last().waitFor();
    await atEnd();
    await p.locator('nav .identity').filter({ hasText: 'Bob' }).first().click();
    await header.filter({ hasText: 'Bob' }).waitFor();
    await p.waitForTimeout(550);
    assert.notEqual((await light()).tint, still.tint);
    await button('关闭右栏').click();
    await button('切换导航').click();
    await p.locator('.bar-relay .brand-mark').waitFor();
    await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
    await d.shot('bob');
    await button('切换导航').click();
    await button('切换工作栏').click();
    await button('关闭右栏').waitFor();
    await d.size(390, 760);
    // The native window can resize before React commits the phone layout.
    await p.locator('.workspace > .home-layer').waitFor({ state: 'attached' });
    assert.equal(await button('聊天背景').count(), 0);
  },
);

test(
  'desktop background is per device, persists on relaunch and fits all palettes and scales',
  { timeout: 45000 },
  async (t) => {
    const s = await study(t);
    const profile = await mkdtemp(join(tmpdir(), 'bm-appearance-'));
    try {
      let previous = 'still';
      for (const scale of [1, 1.25, 1.5, 2]) {
        const d = await desktop(false, { scale, profile });
        const p = d.page;
        const button = (name: string) => p.getByRole('button', { name, exact: true });
        try {
          await d.size(scale === 2 ? 820 : 1060, scale === 2 ? 540 : 700);
          // Linux CI has no credential store. Only the appearance should persist there.
          await button('本机').or(p.locator('.workspace')).first().waitFor();
          if (await button('本机').isVisible()) await pair(p, s.server.port, await s.invite(s.admin, true));
          await p.locator('.workspace[data-ambient=' + previous + '] .pet-head').waitFor();
          assert.ok(Math.abs((await p.evaluate(() => devicePixelRatio)) - scale) < 0.02);
          const avatar = p.locator('.who .avatar');
          const w = (await avatar.boundingBox())!.width;
          assert.ok(Math.abs(w - 50) < 1);
          await checkTitleAxis(p);
          await button('聊天背景').click();
          const menu = p.locator('#ambient-options');
          const box = (await menu.boundingBox())!;
          const stage = (await p.locator('main').boundingBox())!;
          assert.ok(box.x >= stage.x && box.x + box.width <= stage.x + stage.width + 1);
          assert.equal(await menu.locator('[aria-pressed=true]').getAttribute('data-mode'), previous);
          previous = scale === 1 ? 'motion' : scale === 1.25 ? 'plain' : 'still';
          await menu.locator('[data-mode=' + previous + ']').click();
          if (scale === 1) {
            await d.size(1400, 850);
            for (const theme of ['暖陶', '星砚雅青', '雾蓝']) {
              await p.locator('.nav-bottom .palette-trigger').click();
              await button(theme).focus();
              await button(theme).click();
              for (let i = 0; i < 2; ++i) {
                await button('切换明暗').click();
                await p.waitForFunction(() => {
                  const el = document.querySelector('.chat')!;
                  return (
                    Number(getComputedStyle(el, '::before').opacity) ===
                    (document.body.classList.contains('dark') ? 0.066 : 0.094)
                  );
                });
              }
            }
            await button('设置').click();
            const modes = p.locator('.palette-mode:visible');
            await modes.getByRole('button',{name:'深色'}).click();
            await p.emulateMedia({colorScheme:'light'});
            assert.equal(await p.locator('body.dark').count(),1);
            await modes.getByRole('button',{name:'跟随系统'}).click();
            await p.locator('body.light').waitFor();
            assert.equal(await modes.locator('[aria-pressed=true]').getAttribute('aria-label'),'跟随系统');
            await p.emulateMedia({colorScheme:'dark'});
            await p.locator('body.dark').waitFor();
            await p.emulateMedia({colorScheme:null});
            await p.locator('.ambient-choices [data-mode=motion][aria-pressed=true]').waitFor();
            await p.locator('.ambient-choices [data-mode=plain]').click();
            await p.locator('.workspace[data-ambient=plain]').waitFor();
            await p.locator('.ambient-choices [data-mode=motion]').click();
            await button('关闭窗口').click();
          }
        } finally {
          await d.close();
        }
      }
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
