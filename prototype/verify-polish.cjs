const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const p = await browser.newPage();
  const url = pathToFileURL(path.join(__dirname, 'BotMeld.html')).href + '#chat=a';
  const errors = [];
  p.setDefaultTimeout(4500);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  p.on('websocket', () => errors.push('Unexpected WebSocket'));
  await p.route(/^https?:/, (route) => {
    errors.push('Unexpected network request');
    return route.abort();
  });
  const fresh = async (width = 1366, height = 720, reducedMotion = 'reduce') => {
    await p.setViewportSize({ width, height });
    await p.emulateMedia({ reducedMotion });
    if (p.url()===url) await p.reload();
    else await p.goto(url);
  };
  const d = (action) => '[data-do="' + action + '"]';
  const click = async (action) => {
    const scope = (await p.isVisible('#box')) ? '#box ' : '';
    await p
      .locator(scope + d(action) + ':visible')
      .first()
      .click();
  };
  const pressed = (action) =>
    p
      .locator(d(action) + ':visible')
      .first()
      .getAttribute('aria-pressed');
  const close = async () => {
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !$('#box').open && !modalCurrent && !modalStack.length);
  };

  async function themes() {
    await fresh();
    const samples = async () => {
      await p.waitForFunction(
        () =>
          !document
            .getAnimations()
            .some(
              (a) =>
                a instanceof CSSTransition &&
                a.effect.target.matches('body, nav, aside, #send, .theme-strip button'),
            ),
      );
      return p.evaluate(() => {
        const style = getComputedStyle(document.body);
        const tokens = ['accent', 'paper'].map((k) => style.getPropertyValue('--bm-' + k).trim());
        const surfaces = [...document.querySelectorAll('body, nav, aside, #send, .theme-strip button')];
        return [
          tokens,
          ...surfaces.map((el) => {
            const s = getComputedStyle(el);
            return [s.color, s.backgroundColor, s.borderColor];
          }),
        ];
      });
    };
    for (const [pal, light, dark] of [
      ['mist', ['#1a62d6', '#ffffff'], ['#68a5ff', '#15181f']],
      ['warm', ['#9c5a21', '#fdfcfa'], ['#dda04b', '#191613']],
      ['astral', ['#4c57d4', '#ffffff'], ['#8c96ff', '#131726']],
    ]) {
      await click('switchPal ' + pal);
      for (const [mode, expected] of [
        ['light', light],
        ['dark', dark],
      ]) {
        assert.deepEqual(await p.evaluate(() => currentThemeState()), { pal, mode });
        assert.equal(await pressed('switchPal ' + pal), 'true');
        assert.equal(await pressed('switchMode'), String(mode === 'dark'));
        const before = await samples();
        assert.deepEqual(before[0], expected);
        await p.evaluate(() => document.documentElement.classList.add('dark'));
        assert.deepEqual(await samples(), before, pal + ' ' + mode + ' host dark');
        await p.evaluate(() => document.documentElement.classList.remove('dark'));
        await click('switchMode');
      }
    }
    await fresh(390, 844);
    await click('phoneBack');
    await click('phoneHome me');
    await p.locator('#phoneHome ' + d('switchMode')).click();
    assert.equal(await p.evaluate(() => currentThemeState().mode), 'dark');
  }

  async function projectHub() {
    await fresh();
    await p.locator(d('project dev')).hover();
    await click('projectHub dev');
    assert.equal(await p.locator('.project-icon-grid button').count(), 10);
    assert.equal(await p.locator('.project-tint-row button').count(), 7);
    await p.fill('#projectIdentity [name=projectName]', '开发二组');
    await p.click('#projectIdentity button[type=submit]');
    await click('projIcon dev flask');
    await click('projColor dev #6d5ce7');
    assert.equal(await pressed('projIcon dev flask'), 'true');
    assert.equal(await pressed('projColor dev #6d5ce7'), 'true');
    assert.match(await p.innerText(d('project dev')), /开发二组/);
    assert.deepEqual(await p.evaluate(() => [projects.dev.name, projects.dev.icon, projects.dev.iconColor]), [
      '开发二组',
      'flask',
      '#6d5ce7',
    ]);
    const note = '每周复查';
    await p.fill('#projectMemoAdd [name=memo]', note);
    await p.check('#projectMemoAdd [name=share]');
    await p.click('#projectMemoAdd button[type=submit]');
    const shared = () => p.evaluate(() => annotations.get(projects.dev.mem)?.get(projects.dev.mem[0])?.share);
    assert.deepEqual(await p.evaluate(() => projects.dev.mem), [note]);
    assert.equal(await shared(), true);
    await click('projShareMemo dev 0');
    assert.equal(await shared(), false);
    await click('projShareMemo dev 0');
    assert.equal(await shared(), true);
    await click('projForgetMemo dev 0');
    assert.deepEqual(await p.evaluate(() => [projects.dev.mem, active, modalStack.length]), [[], 'a', 0]);
    await close();
    await p.locator(d('project dev')).click({ button: 'right' });
    assert.match(await p.innerText('#box h2'), /开发二组/);
  }

  async function navigation() {
    await fresh(1280, 420);
    for (const [action, title, back, label] of [
      ['projRun dev bridgeConfig', '项目集成', 'modalBack', 'BotMeld 开发'],
      ['serviceManage -3', '计算节点 A', 'serviceBack -3', '服务与状态'],
    ]) {
      if (back === 'modalBack') await p.locator(d('project dev')).click({ button: 'right' });
      else await click('serviceOverview');
      const parent = await p.innerText('#box h2');
      const scroll = () => p.locator('#box section').evaluate((el) => el.scrollTop);
      await p.locator('#box ' + d(action)).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const y = await scroll();
      assert.ok(y > 0, action + ' should start below the fold');
      await click(action);
      assert.equal(await p.innerText('#box h2'), title);
      const buttons = p.locator(
        '#box :is(.modal-back,button[title^="返回"],button[aria-label^="返回"],button[data-do*="Back"]):visible',
      );
      assert.equal(await buttons.count(), 1);
      assert.equal(await p.innerText('#box > header .modal-back' + d(back)), label);
      assert.equal(await p.locator('#box section button:visible').filter({ hasText: /^返回/ }).count(), 0);
      await click(back);
      assert.equal(await p.innerText('#box h2'), parent);
      assert.ok(Math.abs((await scroll()) - y) <= 2, action + ' scroll restore');
      await click(action);
      await close();
    }
  }

  async function tabs() {
    await fresh();
    for (const [name, id] of [
      ['成员', 'b'],
      ['共享板', 'a'],
      ['文件', 'b'],
      ['记忆', 'a'],
    ]) {
      await click('tab ' + name);
      await p.locator('#tree ' + d('go ' + id)).click();
      assert.deepEqual(await p.evaluate(() => [active, tab, $('#pane').parentElement.dataset.tab]), [
        id,
        name,
        name,
      ]);
    }
    await click('tab 成员');
    await click('go papers');
    assert.equal(await p.evaluate(() => tab), '定时');
    await click('go a');
    assert.equal(await p.evaluate(() => tab), '总览');
  }

  async function organization() {
    await fresh();
    await click('tab 成员');
    assert.deepEqual(
      await p
        .locator('.seat.attention')
        .evaluateAll((seats) => seats.map((s) => s.querySelectorAll('.attn-fan .fan-w path').length)),
      [3, 3],
    );
    let pane = await p.locator('#pane').elementHandle();
    const offsets = () =>
      pane.evaluate((el) => {
        const box = el.querySelector('.org-scroll-box');
        return [el.scrollTop, box.scrollLeft, box.scrollTop];
      });
    await pane.evaluate((el) => {
      el.scrollTop = 540;
    });
    const initial = await offsets();
    assert.ok(initial[0] > 0);
    const stable = async (action) => {
      await click(action);
      if (action.startsWith('pin ')) pane = await p.locator('#pane').elementHandle();
      else assert.ok(await pane.evaluate((el) => el === $('#pane')), action + ' replaced pane');
      const after = await offsets();
      assert.ok(
        after.every((n, i) => Math.abs(n - initial[i]) <= 2),
        action + ' scroll ' + after,
      );
    };
    const nodes = p.locator('.org .tree-node');
    const actions = await nodes.evaluateAll((els) => els.map((el) => el.dataset.do));
    assert.equal(actions.length, 5);
    let pinned = 0;
    for (const action of actions) {
      await stable(action);
      assert.equal(await p.locator('.org .picked').getAttribute('data-do'), action);
      const name = await p.evaluate((id) => people[id].name, action.split(' ')[1]);
      assert.ok((await p.innerText('.org-inspector')).includes(name));
      assert.equal(await p.locator('.seat.current-seat').getAttribute('data-do'), 'go a');
      const pin = p.locator('.org-inspector .pin-toggle');
      if (await pin.count()) {
        pinned++;
        const before = await pin.getAttribute('aria-pressed');
        await stable(await pin.getAttribute('data-do'));
        assert.equal(await pin.getAttribute('aria-pressed'), String(before !== 'true'));
      }
    }
    assert.equal(pinned, 2);
    await click('orgZoom in');
    assert.ok(await p.evaluate(() => project()._orgZoom > 1));
    await click('orgZoom reset');
    assert.equal(await p.evaluate(() => project()._orgZoom), 1);
  }

  async function constellation() {
    await fresh(1366, 720, 'no-preference');
    await click('tab 成员');
    await click('orgZoom in');
    await p.waitForFunction(() => project()._orgZoom > 1 && project()._orgZoom < project()._orgZoomTarget);
    await p.waitForFunction(() => project()._orgZoom === project()._orgZoomTarget);
    await click('orgZoom reset');
    await p.waitForFunction(() => project()._orgZoom === 1);
    await click('maximize');
    await click('teamMode activity');
    const plot = p.locator('.network-plot');
    await plot.scrollIntoViewIfNeeded();
    const rect = await plot.boundingBox();
    const points = () =>
      plot.evaluate((el) =>
        el._cosmos.nodes.map((n) => {
          const box = n.el.getBoundingClientRect();
          return { id: n.id, x: n.x, y: n.y, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
        }),
      );
    await p.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await p.mouse.wheel(0, 175);
    await p.waitForFunction(() => {
      const sim = $('.network-plot')._cosmos;
      return sim.targetZoom < sim.zoom && sim.zoom < 1 && activeCosmosRaf;
    });
    for (let n = 0; n < 4; n++) await p.mouse.wheel(0, 175);
    await p.waitForFunction(() => $('.network-plot')._cosmos.zoom <= 0.23);
    const world = plot.locator('.cosmic-world');
    assert.equal(await world.getAttribute('data-lod-dot'), '1');
    assert.ok(await world.evaluate((el) => +el.style.getPropertyValue('--inv-hit') > 1));
    const before = await points();
    const bob = before.find((node) => node.id === 'b');
    await p.mouse.move(bob.cx, bob.cy);
    await p.mouse.down();
    await p.mouse.move(rect.x + rect.width - 60, rect.y + 62, { steps: 12 });
    await p.mouse.up();
    await p.waitForFunction(() => project()._orbPos?.b?.nx > 1);
    await p.waitForFunction(
      (original) =>
        $('.network-plot')._cosmos.nodes.every((n) => {
          const start = original.find((v) => v.id === n.id);
          return Math.hypot(start.x - n.x, start.y - n.y) > 5;
        }),
      before,
    );
    assert.ok((await points()).find((n) => n.id === 'b').x > (await plot.evaluate((el) => el._cosmos.W)));
    await p.mouse.dblclick(rect.x + 40, rect.y + 40);
    await p.waitForFunction(() => {
      const s = $('.network-plot')._cosmos;
      return Math.abs(s.zoom - 1) < 0.001 && Math.abs(s.panX) < 0.5 && Math.abs(s.panY) < 0.5;
    });
    assert.equal(await world.getAttribute('data-lod-dot'), null);
    assert.ok(await p.evaluate(() => project()._orbPos.b.nx > 1));
    assert.equal(await p.innerText(d('netZoom reset')), '100%');
    await click('resetConstellation');
    assert.ok(await p.evaluate(() => !project()._orbPos));
    await fresh();
    await click('tab 成员');
    await click('teamMode activity');
    await click('netZoom out');
    assert.ok(await p.evaluate(() => !activeCosmosRaf && project()._netZoom < 1));
    assert.match(await plot.locator('path[data-from]').first().getAttribute('d'), /^M.*Q/);
  }

  async function layout() {
    for (const width of [1440, 768, 390]) {
      await fresh(width, 850);
      const check = async (selector, name, expectText = true) => {
        const root = p.locator(selector);
        assert.ok(await root.isVisible(), width + ' ' + name);
        const result = await root.evaluate((el) => {
          const bad = [];
          for (const box of [el, ...el.querySelectorAll(':scope > section')]) {
            if (box.scrollWidth > box.clientWidth + 2) bad.push([box.className, box.scrollWidth, box.clientWidth]);
          }
          const subtitles = [...el.querySelectorAll('button .fill > small, .rich-row .fill > small')].filter(
            (s) => s.getClientRects().length,
          );
          for (const sub of subtitles) {
            const title = document.createRange();
            title.setStart(sub.parentNode, 0);
            title.setEndBefore(sub);
            if (
              getComputedStyle(sub).display !== 'block' ||
              title.getBoundingClientRect().bottom > sub.getBoundingClientRect().top + 1
            ) {
              bad.push(sub.parentNode.innerText);
            }
          }
          return { bad, count: subtitles.length };
        });
        assert.deepEqual(result.bad, [], width + ' ' + name);
        if (expectText) assert.ok(result.count > 0, name + ' missing subtitle');
      };
      if (width < 760) await click('chatMore');
      if (width < 1080) await click('panel');
      for (const [name, card] of [
        ['共享板', '.board-quick-links'],
        ['文件', '.file-row-card'],
        ['记忆', '.mem-card'],
      ]) {
        await click('tab ' + name);
        await check('#pane', name);
        assert.ok(
          await p
            .locator('#pane ' + card)
            .first()
            .isVisible(),
          name,
        );
      }
      await fresh(width, 850);
      for (const [action, card] of [
        ['search', '.rich-row'],
        ['inbox', '.rich-row'],
        ['settings', '.settings-card'],
        ['demo', '.demo-flow-grid'],
      ]) {
        if (width < 760 && !(await p.isVisible('nav ' + d(action)))) {
          await click('chatMore');
          await click('menu');
        }
        await check('nav .scroll', '导航', false);
        await p
          .locator('nav ' + d(action))
          .first()
          .click();
        await check('#box[open]', action, action !== 'demo');
        assert.ok(
          await p
            .locator('#box ' + card)
            .first()
            .isVisible(),
          action,
        );
        await close();
      }
    }
  }

  try {
    for (const check of [themes, projectHub, navigation, tabs, organization, constellation, layout]) {
      await check();
      assert.deepEqual(errors, []);
      console.log('V2', check.name, '通过');
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
