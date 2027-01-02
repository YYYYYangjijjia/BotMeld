// Run from clients with node test/cosmos.e2e.mjs. Set BM_SCREENSHOTS to keep the 2x matrix.
// Build the production React view in memory. A synthetic project avoids pairing or modifying live data.
import { chromium } from 'playwright';
import { build } from 'vite';
import assert from 'node:assert/strict';
import { join } from 'node:path';
const tmp = process.env.BM_SCREENSHOTS;
const entry = join(process.cwd(), 'src', 'v7-fixture.tsx');
const res = await build({
  configFile: false,
  logLevel: 'error',
  root: process.cwd(),
  build: { write: false, target: 'es2022', rolldownOptions: { input: entry } },
  plugins: [
    {
      name: 'cosmos-fixture',
      resolveId(id) {
        if (id === entry) return entry;
      },
      load(id) {
        if (id === entry)
          return `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Context, themes, activityLookup} from './context.ts';
import {setLocale} from './locale.ts';
import {Relationships} from './Relationships.tsx';
import {imageFor} from './portraits.ts';
import './palette.css';
import './app.css';
import './navigation.css';
import './forms.css';
import './chat.css';
import './attachments.css';
import './panels.css';
import './responsive.css';
import './workbench.css';
import './ambient.css';
import './phoneHeader.css';
import './native-context.css';
const root=createRoot(document.querySelector('#root'))
const labels=['Atlas','Athena','Sophia','Alice','Iris','Nova'];
const jobs=['原型验证','复核测试报告','绘制轨迹图','提取视频帧','运动模式统计','实验方案评审','导出评审记录'];
const now=Date.now()
const looks=window.projectPets??{
  "Alice": {
    "kind": "bunny",
    "color": "#4ade80",
    "item": "bloom"
  },
  "Atlas": {
    "kind": "cat",
    "color": "#3b82f6",
    "item": "leaf"
  },
  "Athena": {
    "kind": "bear",
    "color": "#5eead4",
    "item": "specs"
  },
  "Sophia": {
    "kind": "bot",
    "color": "#facc15",
    "item": "band"
  },
  "Iris": {
    "kind": "bear",
    "color": "#84cc16",
    "item": "specs"
  },
  "Nova": {
    "kind": "pup",
    "color": "#f43f5e",
    "item": "band"
  }
};
const member=(name,parent,archived=false)=>({name,id:name,sessionId:name,pet:looks[parent??name],role:parent?'worker':'bot',creatorId:parent,scope:{kind:'project',id:'demo'},archived,displayTool:'lens',title:parent?'测试记录':'项目成员'})
const bots=labels.map(name=>member(name));
const active=[member('读取实验结果','Atlas'),member('独立审阅','Athena'),member('实验分析','Sophia')];
const archives=Array.from({length:28},(_,i)=>member('归档实验 '+(i+1),'Atlas',true))
window.expectedPets=bots.map(b=>[b.name,b.pet.color,imageFor(b.pet,128,'idle')]);
const workers=[...active,...archives,...Array.from({length:8},(_,i)=>member('补查 '+(i+1),'Athena',true))];
const members=[...bots,...workers]
const tasks=workers.map((m,i)=>({taskId:'t'+i,number:101+i,originalRequester:i===0?'Nova':i%2?'Iris':'Alice',ownerId:i===1?'Sophia':m.creatorId,executor:{id:m.id},updatedAt:now-60000*i,title:jobs[i%jobs.length]+' · '+(i+1)}))
const items=Array.from({length:13},(_,i)=>({messageId:'p'+i,at:now-30000-120000*i,senderId:'user',mentions:[labels[i%6]],text:'请核对近期实验结果并整理报告 '+i}))
const base={memberActivity:activityLookup(members,[],tasks),phone:innerWidth<810,members,home:{members,sessions:[]},tasks,data:{board:{items}},go:()=>{},open:()=>{},show:()=>{}}
window.render=(theme='mist',dark=false,stars=true,locale='zh-CN')=>{
 setLocale(locale);document.body.className='pal-'+theme+' '+(dark?'dark':'light');
 document.body.toggleAttribute('data-duotone',themes.some(([id,,kind])=>id===theme && kind==='撞色'));
 root.render(<Context.Provider value={{...base,theme,dark}}><div id="stage" style={{margin:'0 auto',width:'100%',background:'var(--paper)',padding:'1px 14px 12px',container:'panel / inline-size',height:'100%',overflow:'auto'}}>
 <Relationships key={String(stars)} stars={stars} leader={bots[3]} group={members}/>
 </div></Context.Provider>)
}
window.large=()=>{
 base.tasks=Array.from({length:148},(_,i)=>({...tasks[i%tasks.length],taskId:'big-'+i,number:i+1,updatedAt:now-60000*i}))
 base.data={board:{items:Array.from({length:263},(_,i)=>({...items[i%items.length],messageId:'m'+i,at:now-30000-120000*i,text:'mention '+i}))}}
 window.render()
}
window.render()
`;
      },
    },
  ],
});
const files = new Map(res.output.map((f) => ['/' + f.fileName, f.code ?? f.source]));
const main = res.output.find((f) => f.isEntry).fileName;
files.set(
  '/',
  '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    [...files.keys()]
      .filter((s) => s.endsWith('.css'))
      .map((s) => '<link rel="stylesheet" href="' + s + '">')
      .join('') +
    '</head><body><div id="root"></div><script type="module" src="/' +
    main +
    '"></script></body></html>',
);
const browser = await chromium.launch({
  executablePath: process.env.BM_CHROMIUM,
  headless: true,
  args: ['--disable-gpu'],
});
let errors = [],
  urls = [];
try {
  console.log(browser.version());
  for (const width of [1280, 300, 390, 1440]) {
    const mobile = width === 390,
      narrow = width < 520;
    const page = await browser.newPage({
      viewport: {
        width: width === 300 ? 1280 : width,
        height: mobile ? 844 : width === 1440 ? 900 : 800,
      },
      deviceScaleFactor: 2,
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(8000);
    await page.addInitScript(
      (pets) => {
        window.projectPets = pets;
        window.rasters = new Set();
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
          if (image instanceof HTMLImageElement && this.canvas.width === 128 && this.canvas.height === 128)
            window.rasters.add(image.src);
          return draw.call(this, image, ...args);
        };
      },
      process.env.BM_COSMOS_PETS ? JSON.parse(process.env.BM_COSMOS_PETS) : null,
    );
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url()),
        p = u.pathname;
      if (u.hostname !== '127.0.0.1') urls.push(u.origin);
      if (!files.has(p)) return route.abort();
      return route.fulfill({
        contentType: p === '/' ? 'text/html' : p.endsWith('.js') ? 'text/javascript' : 'text/css',
        body: files.get(p),
      });
    });
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.log(e.message.slice(0, 140));
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        errors.push(m.text());
        console.log(m.text().slice(0, 120));
      }
    });
    await page.goto('http://127.0.0.1/');
    const orbit = page.locator('.relation-map'),
      canvas = page.locator('.orbit canvas'),
      first = page.locator('.space [data-vault=Atlas]').first();
    if (width === 300) await page.addStyleTag({ content: '#stage{width:330px!important}' });
    const click = async (l) => (mobile ? l.tap() : l.click());
    const shot = async (name, el = orbit) => {
      if (tmp) await el.screenshot({ path: join(tmp, width + '-' + name + '.png') });
    };
    const checkAnchors = async (samples = 1) => {
      const failures = await orbit.evaluate(async (root, samples) => {
        const space = root.querySelector('.space').getBoundingClientRect();
        const nodes = [...root.querySelectorAll('[data-vertex]')];
        const failures = new Set();
        for (let i = 0; i < samples; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          for (const button of nodes) {
            const name = button.querySelector('.vertex-name');
            const box = button.getBoundingClientRect();
            const label = name.getBoundingClientRect();
            if (name.hidden) {
              const x = box.left + box.width / 2,
                y = box.top + box.height / 2;
              if (
                getComputedStyle(name).opacity !== '0' ||
                (x >= space.left && x <= space.right && y >= space.top && y <= space.bottom)
              )
                failures.add(button.dataset.vertex);
              continue;
            }
            const gap = button.dataset.role === 'human' ? 9.5 : 5.5;
            // The 30px minimum hit area can extend beyond a small planet's visible radius.
            const offset = label.top - box.bottom;
            if (
              offset > gap + 0.1 ||
              offset < gap - (parseFloat(button.style.height) > 30 ? 0.1 : 6.1) ||
              label.left < space.left ||
              label.right > space.right ||
              Number(name.style.opacity) <= 0
            )
              failures.add(button.dataset.vertex);
          }
        }
        return [...failures];
      }, samples);
      assert.deepEqual(failures, []);
    };
    const frames = async () =>
      page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
          ),
      );
    await page.locator('canvas[data-detail=portraits]').waitFor();
    await frames();
    await page.waitForFunction(() => window.expectedPets.every(([, , src]) => window.rasters.has(src)));
    const size = await canvas.evaluate((el) => el.clientWidth);
    console.log('canvas', size);
    if (width === 300) assert.equal(size, 300);
    const clipped = await orbit.evaluate((root) => {
      const frame = root.querySelector('.space').getBoundingClientRect();
      return [...root.querySelectorAll('[data-vertex][data-role=bot]')]
        .filter((el) => {
          const b = el.getBoundingClientRect();
          return b.left < frame.left || b.right > frame.right || b.top < frame.top || b.bottom > frame.bottom;
        })
        .map((el) => el.dataset.vertex);
    });
    assert.deepEqual(clipped, [], 'all Bot portraits should fit at the initial zoom');
    const rect = await page.locator('[data-vertex=Alice]').boundingBox();
    assert.ok(rect.width >= 28);
    assert.equal(await page.locator('.orbit-hud [aria-label=展开全部休眠环]').count(), narrow ? 0 : 1);
    assert.equal(await page.locator('.orbit-guide').isVisible(), !narrow);

    for (const theme of ['mist', 'warm', 'astral', 'graphite', 'rose', 'wisteria', 'yuzu', 'jade', 'berry', 'inkrose'])
      for (const dark of [false, true]) {
        await page.evaluate(([t, d]) => window.render(t, d), [theme, dark]);
        await frames();
        assert.equal(await orbit.getAttribute('data-mode'), dark ? 'dark' : 'light-day');
        const mismatches = await page.evaluate(
          (dark) =>
            window.expectedPets
              .filter(([name, color]) => {
                const label = document.querySelector('[data-vertex="' + name + '"] .vertex-name');
                const rgb = color
                  .slice(1)
                  .match(/../g)
                  .map((x) => parseInt(x, 16))
                  .join(', ');
                return (
                  getComputedStyle(label).borderTopColor !== 'rgba(' + rgb + ', ' + (dark ? 0.28 : 0.45) + ')'
                );
              })
              .map(([name]) => name),
          dark,
        );
        assert.deepEqual(mismatches, []);
        await shot(theme + '-' + (dark ? 'dark' : 'light'), page.locator('#stage'));
        if (theme === 'warm') {
          await click(first);
          await frames();
          const toggles = page.locator(narrow ? '.orbit-strip' : '.orbit-dock[data-primary=true]');
          await toggles.waitFor();
          await shot('unfold-' + (dark ? 'dark' : 'light'));
          await click(toggles.locator('[aria-label="收回 Atlas 的休眠环"]'));
          await frames();
        }
        if (!dark) {
          await click(page.locator('.orbit-hud [aria-label=切换为深色星空]'));
          await frames();
          assert.equal(await orbit.getAttribute('data-mode'), 'dark');
          assert.ok(await page.locator('body.light .orbit-override').count());
        } else assert.equal(await page.locator('.orbit-override').count(), 0);
        assert.ok(
          await page.evaluate(() => {
            const s = document.querySelector('#stage');
            return s.scrollWidth <= s.clientWidth;
          }),
        );
        console.log(width, theme, dark ? 'dark' : 'day', 'ok');
      }
    if (width === 1440) {
      await page.close();
      continue;
    }
    await shot('records', page.locator('.cosmos-records'));
    await click(first);
    await frames();
    const dock = page.locator(narrow ? '.orbit-strip' : '.orbit-dock[data-primary=true]');
    if (narrow) {
      const box = await dock.boundingBox(),
        hud = await page.locator('.orbit-hud').boundingBox();
      assert.ok(box.y + box.height < hud.y);
      assert.ok(await dock.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }

    const key = (aria) => dock.locator('[aria-label="' + aria + '"]');

    assert.ok((await dock.innerText()).includes('1/5'));
    await click(key('下一页归档'));
    await frames();
    assert.ok((await dock.innerText()).includes('2/5'));
    await shot('ring');
    const framed = await page.evaluate(() => {
      const rect = document.querySelector('.orbit canvas').getBoundingClientRect();
      const stars = Array.from(document.querySelectorAll('.space [data-vertex]'));
      return {
        total: stars.length,
        outside: stars.filter((el) => {
          const b = el.getBoundingClientRect();
          return b.left < rect.left || b.right > rect.right || b.top < rect.top || b.bottom > rect.bottom;
        }).length,
      };
    });
    assert.deepEqual(framed, { total: 16, outside: 0 });
    await checkAnchors();
    await click(key('归档目录'));
    const footer = page.locator('.orbit-drawer footer');
    assert.equal(await footer.locator('span').innerText(), '2/5');
    await page.locator('.orbit-drawer input').fill('归档实验 28');
    await frames();
    assert.equal(await footer.locator('button').count(), 1);
    assert.doesNotMatch(await footer.innerText(), /1\/1/);
    await shot('search');
    await click(page.locator('.orbit-drawer div button').first());
    await frames();
    assert.ok((await dock.innerText()).includes('5/5'));
    await shot('selected');
    assert.equal(await page.locator('.orbit [data-vertex]').count(), 14);
    await click(key('收回 Atlas 的休眠环'));
    await frames();
    assert.equal(await dock.count(), 0);
    await click(page.locator('.orbit-hud button').last());
    await frames();
    const rows = page.locator('.record-task');
    const records = page.locator('.cosmos-records');
    const filter = records.locator('header button[aria-pressed]');
    const toggle = records.locator('.record-toggle');
    assert.deepEqual(await filter.locator('small').allTextContents(), ['52', '39', '13']);
    assert.deepEqual(
      await records
        .locator('.record-rows > *')
        .evaluateAll((els) => els.slice(0, 3).map((el) => el.className)),
      mobile ? ['record-task', 'record-note', 'record-task'] : ['record-task'],
    );
    if (mobile) {
      assert.equal(await toggle.count(), 0);
    } else {
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      for (const i of [0, 1, 2]) {
        await click(filter.nth(i));
        assert.equal(await records.locator('.record-rows > *').count(), 1);
        assert.equal(await rows.count(), i === 2 ? 0 : 1);
        const latest = await records.locator('.record-rows > *').innerText();
        await click(toggle);
        assert.equal(await records.locator('.record-rows > *').first().innerText(), latest);
        await click(toggle);
      }
      await click(filter.first());
      await click(toggle);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await click(toggle);
      assert.equal(await records.locator('.record-rows > *').count(), 1);
      await click(toggle);
    }
    assert.equal(await rows.count(), 39);
    assert.ok(await records.locator('.record-rows').evaluate((el) => el.scrollHeight > el.clientHeight));
    await click(filter.last());
    await frames();
    assert.equal(await page.locator('.record-note').count(), 13);
    await shot('mentions', records);
    await click(filter.nth(1));
    assert.equal(await rows.count(), 39);
    assert.equal(await page.locator('.record-note').count(), 0);
    await click(filter.first());
    const archive = records.getByRole('button', {
      name: '归档实验 10',
      exact: true,
    });
    const target = await archive.innerText();
    await click(archive);
    await frames();
    assert.ok((await dock.innerText()).includes('2/5'), target);
    assert.equal(await page.locator('.orbit [data-vertex][aria-pressed=true]').textContent(), target);
    assert.ok(
      await orbit.evaluate((root) => {
        const selected = root.querySelector('[data-vertex][aria-pressed=true]');
        return [...root.querySelectorAll('[data-vertex]')].every(
          (el) => Number(el.style.zIndex) <= Number(selected.style.zIndex),
        );
      }),
    );
    assert.equal(await page.locator('.orbit-selection small').innerText(), '归属 Atlas');
    assert.equal(
      await page.locator('[data-vault=Athena]').getAttribute('data-hint'),
      '展开 Athena 的 8 个归档 Worker',
    );
    await page.evaluate(() => window.render('warm', false));
    await frames();
    await shot('color-ring');
    assert.deepEqual(await filter.locator('small').allTextContents(), ['1', '1', '0']);
    assert.equal(await toggle.count(), 0);
    const vault = page.locator('[data-vault=Athena]');
    if (narrow) {
      // Transparent touch areas overlap in this view. Exercise Stage's projected hit test
      // with a real screen tap at the vault centre, even if a nearer button receives it.
      await vault.scrollIntoViewIfNeeded();
      const b = await vault.boundingBox();
      if (mobile) await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      else await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    } else await click(vault);
    await frames();
    assert.ok((await dock.innerText()).includes('1/2'));
    if (narrow) {
      assert.equal(await page.locator('[data-vault=Atlas]').count(), 1);
      assert.equal(await page.locator('.orbit-dock').count(), 0);
      await click(page.locator('.orbit-hud [aria-label=收回当前环]'));
    } else {
      assert.equal(await page.locator('.orbit-dock').count(), 2);
      const occupied = await page
        .locator('.orbit-hud,.orbit-dock')
        .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().toJSON()));
      for (const [idx, box] of occupied.entries())
        for (const other of occupied.slice(idx + 1)) {
          assert.ok(
            box.right <= other.left ||
              box.left >= other.right ||
              box.bottom <= other.top ||
              box.top >= other.bottom,
          );
        }
      const compact = page.locator('.orbit-dock[data-primary=false] button');
      assert.equal(await compact.innerText(), '◎ 28');
      await click(compact);
      await frames();
      assert.ok((await dock.innerText()).includes('2/5'));
      await shot('multi');
      await page.addStyleTag({ content: '#stage{width:550px!important}' });
      await frames();
      assert.equal(await canvas.evaluate((el) => el.clientWidth), 520);
      assert.equal(await page.locator('.orbit-dock').count(), 2);
      const strip = page.locator('.orbit-strip');
      for (const width of [519, 300]) {
        await page.addStyleTag({ content: '#stage{width:' + (width + 30) + 'px!important}' });
        await strip.waitFor();
        await frames();
        assert.equal(await page.locator('[data-vault=Athena]').count(), 1);
        assert.equal(await strip.evaluate((el) => el.style.transform || el.style.visibility), '');
        const box = await strip.boundingBox();
        const map = await canvas.boundingBox();
        assert.equal(map.width, width);
        assert.ok(box.x >= map.x && box.x + box.width <= map.x + map.width);
        assert.ok(box.y >= map.y && box.y + box.height <= map.y + map.height);
        assert.match(await strip.innerText(), /2\/5/);
        await click(strip.locator('[aria-label=下一页归档]'));
        assert.match(await strip.innerText(), /3\/5/);
        await page.addStyleTag({ content: '#stage{width:550px!important}' });
        await dock.waitFor();
        await frames();
        assert.match(await dock.innerText(), /3\/5/);
        await click(key('上一页归档'));
      }
      await page.addStyleTag({ content: '#stage{width:100%!important}' });
    }
    await page.evaluate(() => window.render('mist', false, false));
    await frames();
    await page.locator('.organization [data-vertex]').first().click();
    await shot('organization');
    assert.ok(await page.locator('.selected-peer').count());
    await click(page.locator('.organization .zoom-controls button').first());
    await frames();
    assert.equal(await page.locator('.organization .zoom-label').innerText(), '80%');
    await page.evaluate(() => window.render('mist', true, true, 'en'));
    await frames();

    await shot('en');
    assert.ok(await records.locator('header').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await page.locator('.orbit-legend button').count(), 3);
    await page.evaluate(() => window.render('warm', true, true));
    await frames();
    await canvas.focus();
    await page.keyboard.press('Equal');
    await frames();
    assert.equal(await page.locator('.orbit .zoom-label').innerText(), '125%');
    await page.keyboard.press('0');
    await frames();
    assert.equal(await page.locator('.orbit .zoom-label').innerText(), '100%');
    const before = await canvas.evaluate((el) => el.toDataURL().slice(-1200));
    await page.waitForTimeout(100);
    assert.equal(before, await canvas.evaluate((el) => el.toDataURL().slice(-1200)));
    await click(page.locator('.orbit-options .icon').last());
    await click(page.getByText('高空俯瞰', { exact: true }));
    await frames();
    assert.equal(await page.locator('.orbit .zoom-label').innerText(), '96%');
    await click(page.locator('.orbit-hud button').last());
    await frames();
    if (mobile) {
      const session = await page.context().newCDPSession(page);
      const rect = await canvas.boundingBox();
      const center = {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      };
      const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
      const pinch = (gap) =>
        [-1, 1].map((sign, id) => ({
          x: center.x + gap * sign,
          y: center.y,
          id,
        }));
      await touch('touchStart', pinch(28));
      await touch('touchMove', pinch(50));
      await touch('touchEnd', []);
      await frames();
      assert.ok(parseInt(await page.locator('.orbit .zoom-label').innerText()) > 150);
      await click(page.locator('.orbit-hud button').last());
      await frames();
      const v = page.locator('[data-vertex="Nova"]');
      const box = await v.boundingBox(),
        x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      await touch('touchStart', [{ id: 1, x, y }]);
      await touch('touchMove', [{ id: 1, x: x + 32, y: y + 38 }]);
      // Measure while held. After touchEnd the star can already be returning.
      await frames();
      const held = await v.boundingBox();
      const dx = held.x + held.width / 2 - x,
        dy = held.y + held.height / 2 - y;
      assert.ok(Math.hypot(dx - 32, dy - 38) < 3, `touch drag moved ${dx}, ${dy}`);
      await touch('touchEnd', []);
      await frames();
      console.log('touch drag + pinch ok', width, dx, dy);
    }
    await page.evaluate(() => window.render('mist', true, false));
    await frames();
    await page.evaluate(() => window.render('mist', true, true));
    await frames();
    await canvas.focus();
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    await frames();
    const label = page.locator('[data-vertex="独立审阅"] .vertex-name');
    const style = await label.evaluate((el) => {
      const css = getComputedStyle(el);
      return { stroke: css.webkitTextStrokeWidth, shadow: css.textShadow };
    });
    assert.equal(style.stroke, '0px');
    assert.notEqual(style.shadow, 'none');
    await shot('close');
    await page.evaluate(() => window.render('astral', false, true));
    await frames();
    await shot('diamond');
    await page.keyboard.press('0');
    await frames();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const signature = () => canvas.evaluate((el) => el.toDataURL().slice(-1800));
    const frozen = await signature();
    await page.waitForTimeout(330);
    assert.notEqual(await signature(), frozen);
    await checkAnchors(12);
    await page.keyboard.press('Space');
    await frames();
    assert.equal(await page.locator('.orbit-options .icon').first().getAttribute('aria-pressed'), 'true');
    if (width === 1280)
      for (const reducedMotion of ['no-preference', 'reduce']) {
        await page.emulateMedia({ reducedMotion });
        await frames();
        const star = page.locator('[data-vertex=Alice]');
        const box = await canvas.boundingBox();
        const start = await star.boundingBox();
        const y = start.y + start.height / 2;
        const x = box.x + box.width + 80;
        await page.mouse.move(start.x + start.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(x, y, { steps: 12 });
        await page.waitForFunction((x) => {
          const star = document.querySelector('[data-vertex=Alice]');
          const b = star.getBoundingClientRect();
          return (
            Math.abs(b.x + b.width / 2 - x) < 5 &&
            getComputedStyle(star.querySelector('.vertex-name')).opacity === '0'
          );
        }, x);
        await page.mouse.up();
        await page.waitForFunction(() => {
          const star = document.querySelector('[data-vertex=Alice]');
          const b = star.getBoundingClientRect();
          const box = document.querySelector('.orbit canvas').getBoundingClientRect();
          return (
            b.right < box.right &&
            b.left > box.left &&
            Number(getComputedStyle(star.querySelector('.vertex-name')).opacity) > 0
          );
        });
        console.log('off-canvas drag and return ok', reducedMotion);
      }
    await page.keyboard.press('Space');
    await frames();
    if (mobile) {
      await page.evaluate(() => window.large());
      await frames();
      assert.deepEqual(await filter.locator('small').allTextContents(), ['411', '148', '263']);
      const list = records.locator('.record-rows');
      const mounted = await list.locator('.record-task, .record-note').count();
      assert.ok(mounted > 0 && mounted <= 18);
      await list.evaluate(el => el.scrollTop = el.scrollHeight);
      await list.getByText('mention 262', {exact:true}).waitFor();
      await click(filter.nth(1));
      await frames();
      assert.equal(await list.evaluate(el => el.scrollTop), 0);
      assert.equal(await list.locator('.record-note').count(), 0);
      await list.evaluate(el => el.scrollTop = el.scrollHeight);
      await list.getByText('T-148', {exact:true}).waitFor();
    }
    await page.close();
    console.log(width, 'ring bounds, search, record tabs, archive jump, org, motion, keyboard ok');
  }
  console.log(JSON.stringify({ errors, externalUrl: urls }));
  assert.equal(errors.length + urls.length, 0);
} finally {
  await browser.close();
}
