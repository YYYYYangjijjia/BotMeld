import { clip as testClip } from './video-fixture.ts';
import { publishVisuals } from '../../server/src/visuals.ts';
import { builtinOverrides, sampleVisuals } from '../../server/test/visual-fixture.ts';
import { checkReturn } from './mobile-return.ts';
import { checkCapture } from './mobile-capture.ts';
// Run after build:ui with Playwright WebKit installed. Exercise the iOS adapter
// against a loopback fixture without loading a Keychain or contacting a device.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { until } from '../../server/test/util.ts';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium, webkit, type Locator, type Page } from 'playwright';
import { connected, request } from '../../server/test/connected.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { accessoryIds, companions } from '../../server/src/work/companions.ts';
import { upload } from '../../server/test/material-fixture.ts';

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

async function phoneFixture(t: TestContext, s: Awaited<ReturnType<typeof connected>>, platform: 'ios'|'android' = 'ios') {
  const device = await s.pair(platform, true);
  const browser = platform === 'ios' ? await webkit.launch({executablePath: webkit.executablePath()})
    : await chromium.launch({executablePath:process.env.BM_CHROMIUM});
  t.after(() => browser.close());
  const adapter = await build({
    write:false, bundle:true, format:'iife', platform:'browser', entryPoints:['./src/mobile.ts'], globalName:'fixture',
  });
  return async (width:number, height:number, palette:string, dark:boolean | null, language='zh-CN', motion=false) => {
    const page = await browser.newPage({viewport:{width,height}, isMobile:true, hasTouch:true, deviceScaleFactor:2});
    page.setDefaultTimeout(6500);
    const errors: Error[] = [];
    const backgrounds: {color:string; appearance:string}[] = [];
    const copied: string[] = [];
    page.on('pageerror', e => errors.push(e));
    await page.exposeFunction('respond', async ({action, path, body, kind, color, appearance, text, after}: {
      action:string; path?:string; body?:string; kind?:string; color?:string; appearance?:string; text?:string; after?:string;
    }) => {
      if (action === 'replay') return request(device.c, '/events?after='+after+'&limit=64');
      if (action === 'copy') copied.push(text!);
      if (action === 'pageBackground') backgrounds.push({color:color!,appearance:appearance!});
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
      if (window===window.top) {
      let frame, eventKey;
      window.addEventListener('test-gravity', e => frame({kind:'petGravity',...e.detail}));
      window.addEventListener('test-activity', e => frame({kind:'lifecycle',active:e.detail}));
      window.addEventListener('test-disconnect', () =>
        frame({kind:'socket',name:'events',state:'closed',key:eventKey,error:'stream_lost'}));
      window.botmeld = fixture.mobilePlatform({
        addListener: async (_, handler) => { frame = handler },
        invoke: async args => {
          if (args.action === 'petGravity' && ${motion}) {
            document.documentElement.dataset.motion = String(args.enabled);
            return {data:true};
          }
          if (args.action === 'replay' && window.testReplayDelay)
            await new Promise(resolve => setTimeout(resolve, window.testReplayDelay));
          if (args.action === 'watch') {
            eventKey = args.key;
            setTimeout(() => {
              frame({kind:'socket',name:'events',state:'ready',key:args.key});
              window.testReady = (window.testReady || 0) + 1;
            }, window.testDelay || 0);
          }
          if (args.action === 'external') {
            window.lastExternal = args.url;
            return {data:null};
          }
          return {data: await window.respond(args)};
        }
      }, '${platform}');
      if (${dark} !== null) localStorage.setItem('dark', '${dark}');
      localStorage.setItem('palette', '${palette}');
      if (!localStorage.getItem('language')) localStorage.setItem('language', '${language}'); }
    `});
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'blob:') return route.continue();
      if (url.origin !== 'http://127.0.0.1') return route.abort();
      return route.fulfill({path: join('build/ui', url.pathname === '/' ? 'index.html' : url.pathname)});
    });
    await page.goto('http://127.0.0.1/');
    const shot = async (name:string) => {
      if (process.env.BM_SCREENSHOTS) await page.screenshot({path:join(process.env.BM_SCREENSHOTS, width+'-'+name+'.png')});
    };
    return {page,shot,errors,backgrounds,copied,device};
  };
}

test('iOS delegation shows the receiving Bot until assignment and the ghost preset stays separate from system marks', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const alice = s.cmd('home','project',{projectId:'chain',name:'Review',coordinatorName:'Alice'});
  const bob = s.cmd(alice.sessionId,'bot',{projectId:'chain',name:'Bob',pet:{kind:'ghost',color:'#C6C4F3'}});
  await s.chat(alice.sessionId,'hello');
  await until(() => s.replies(alice.sessionId).at(-1)?.status === 'complete');
  const id = s.task(alice.sessionId,'direct answer','short',{ownerId:bob.memberId});
  await until(() => s.l.task(id).status === 'accepted');
  assert.equal(s.l.task(id).executorId,undefined);
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(393,852,'inkrose',false);
  const button = (name: string) => page.getByRole('button',{name,exact:true});
  await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
  const row = page.locator('.milestone-info').filter({hasText:'direct answer'});
  await row.getByText(/T-.*Bob/).waitFor();
  assert.match(decodeURIComponent((await row.locator('img').getAttribute('src'))!), /云朵/);
  await button('更多会话操作').tap();
  await button('成员设置').tap();
  await button('形象工坊').tap();
  const sheet = page.locator('.sheet-petStudio[open]');
  await sheet.getByRole('button',{name:'云朵',exact:true}).tap();
  assert.equal(await sheet.getByLabel('外形').inputValue(),'ghost');
  assert.equal(await sheet.getByLabel('配饰').inputValue(),'moon');
  await sheet.getByRole('button',{name:'月白',exact:true}).tap();
  assert.equal(await sheet.getByLabel('配饰').inputValue(),'browmoon');
  await sheet.getByLabel('配饰').selectOption('none');
  assert.equal(await sheet.getByLabel('外形').inputValue(),'mooncat');
  await sheet.getByRole('button',{name:'棉花',exact:true}).tap();
  assert.equal(await sheet.getByLabel('配饰').inputValue(),'bow');
  await sheet.getByLabel('配饰').selectOption('browmoon');
  assert.equal(await sheet.getByLabel('外形').inputValue(),'sheep');
  assert.equal(await sheet.locator('option[value="question"],option[value="helmet"]').count(),0);
  await sheet.locator('.pet-stage img').evaluate(el => (el as HTMLImageElement).decode());
  assert.deepEqual(errors,[]);
});

test('iOS Bot appearance decodes every shape and accessory combination for Bots and Workers', async t => {
  const browser = await webkit.launch({executablePath: webkit.executablePath()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1050,height:1000}});
  const renderer = await build({
    write:false, bundle:true, format:'iife', platform:'browser',
    stdin:{resolveDir:process.cwd(),contents:"export * from './src/portraits.ts'; export { activateVisuals } from './src/visualStore.ts';"},
    globalName:'portraits', loader:{'.css':'text'},
  });
  await page.addScriptTag({content:renderer.outputFiles[0].text});
  await page.evaluate(async () => {
    const art = (window as unknown as {portraits:typeof import('../src/portraits.ts')}).portraits;
    const poses = ['idle', 'working', 'asking', 'paused', 'done'] as const;
    for (const kind of ['ghost', 'mushroom', 'sheep', 'mochi', 'hatchling', 'puff', 'tassel', 'wingbear', 'wingcat', 'mooncat', 'whale', 'axolotl']) {
      const pet = art.pets.find(p => p.kind === kind);
      if (!pet) throw Error(kind);
      for (const size of [29,164]) {
        const mouths = new Set<string>();
        for (const pose of poses) {
          for (const worker of [false,true]) {
            const img = new Image();
            img.src = art.imageFor(pet,size,pose,worker?'none':undefined);
            await img.decode();
            const svg = new DOMParser().parseFromString(decodeURIComponent(img.src.split(',')[1]), 'image/svg+xml');
            const mouth = svg.querySelector('.pet-mouth');
            if (worker ? !!mouth : !mouth) throw Error(kind + ' ' + pose);
            if (mouth) mouths.add(mouth.innerHTML);
          }
        }
        if (mouths.size !== poses.length) throw Error('missing pose for ' + kind);
      }
    }
    const system = [art.missingImage('bot',27), art.missingImage('worker',27)];
    if (new Set(system).size !== 2) throw Error('missing role distinction');
    for (const src of system) {
      const img = new Image();
      img.src = src;
      await img.decode();
    }
    for (const pet of art.pets) {
      if (system.includes(art.imageFor(pet,27,'idle'))) throw Error('selectable system mark');
    }
  });
  for (const worker of [false,true]) {
    const count = await page.evaluate(async ({items, worker}) => {
      const art = (window as unknown as {portraits:typeof import('../src/portraits.ts')}).portraits;
      const nodes: HTMLImageElement[] = [];
      document.body.replaceChildren();
      document.body.style.cssText = 'display:grid;grid-template-columns:repeat('+items.length+',1fr);justify-items:center;gap:6px';
      for (const p of art.pets) for (const item of items) {
        const img = new Image();
        img.src = art.imageFor({...p,item},72,'idle',worker?'none':undefined);
        document.body.appendChild(img);
        nodes.push(img);
      }
      await Promise.all(nodes.map(img => img.decode()));
      return new Set(nodes.map(img => img.src)).size;
    },{items:accessoryIds, worker});
    assert.equal(count,companions.length * accessoryIds.length);
    if (process.env.BM_SCREENSHOTS) await page.screenshot({
      path:join(process.env.BM_SCREENSHOTS,worker?'worker-looks.png':'bot-looks.png'),fullPage:true,
    });
  }
  const decoded = await page.evaluate(async ({items,packs}) => {
    type Renderer = typeof import('../src/portraits.ts') & typeof import('../src/visualStore.ts');
    const art = (window as unknown as {portraits: Renderer}).portraits;
    const system = () => [art.missingImage('bot',27),art.missingImage('worker',27)].join();
    const originals = () => art.pets.map(p=>art.imageFor(p,42,'idle')).join();
    const marks = system(), before = originals();
    art.activateVisuals(packs);
    if (marks !== system()) throw Error('system mark changed');
    let count = 0;
    for (const pet of art.pets) for (const worker of [false,true]) {
      await Promise.all(items.map(async item=>{
        const img = new Image();
        img.src = art.imageFor({...pet,item},42,'idle',worker?'none':undefined);
        const svg=decodeURIComponent(img.src);
        if (!svg.includes(worker?'M10 50Q50 0 90 50':'M20 80Q2 72 12 48') ||
            !svg.includes('ghostFloat 3280ms') ||
            svg.includes(worker?'#8765CF':'#E56F77') !== (item !== 'none')) {
          throw Error([pet.kind,item,worker].join('/'));
        }
        await img.decode();
        count++;
      }));
    }
    art.activateVisuals([]);
    if (marks !== system() || before !== originals()) throw Error('withdrawal did not restore artwork');
    return count;
  },{items:accessoryIds,packs:builtinOverrides()});
  assert.equal(decoded, companions.length * accessoryIds.length * 2);
});

test('iOS member memory titles, hidden notes and search controls fit a narrow panel', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t,s);
  const {memberId:botId,sessionId} = s.cmd('alice','bot',{name:'Alice'});
  await request(s.admin,'/messages',{sessionId,id:'intro',text:'Hello'});
  await until(() => s.replies(sessionId).length > 0 && !s.state(sessionId)?.active);
  const titles = ['周报撰写习惯','论文检索范围','图表排版','服务维护窗口','项目目录约定','终端日志格式','出差行程','个人笔记','每周工作回顾','实验报告交付方式'];
  for (const [i,title] of titles.entries()) {
    const {memoryId} = s.app.notes.save({botId,title,text:'每周五按约定格式汇总工作，附上原始记录。',tags:'工作,格式',visibility:i?'scope':'human'});
    if (i>6) s.app.store.db.prepare('INSERT INTO note_reads VALUES(?,?,?,?,?)').run('bot:'+botId,memoryId!,i,Date.now(),'fixture');
  }
  for (const w of [375,393]) {
    const {page,errors}=await phone(w,w===375?667:852,'inkrose',w===393);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    await page.locator('.phone-head .who').tap();
    await page.getByRole('button',{name:'全部工作与文件',exact:true}).tap();
    await page.locator('.panel-head .tabs').getByText('记忆',{exact:true}).tap();
    const notes=page.locator('.notes:visible');
    await notes.locator('.note-launch').waitFor();
    assert.equal(await notes.locator('.member-note').count(),8);
    if(process.env.BM_CHECKS) await page.screenshot({path:join(process.env.BM_CHECKS,'member-'+w+'.png')});
    await notes.locator('.note-launch').tap();
    await notes.getByLabel('筛选记忆').tap();
    await notes.getByLabel('检索记忆',{exact:true}).fill('周报');
    await notes.locator('.member-note summary').tap();
    await notes.getByText('仅自己可见',{exact:true}).waitFor();
    assert.ok(await notes.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.BM_CHECKS) await page.screenshot({path:join(process.env.BM_CHECKS,'search-'+w+'.png')});
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS member memory uses the personal scope and supports confirmation and undo', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t,s);
  const alice = s.cmd('alice','bot',{name:'Alice'});
  const lead = s.cmd('home','project',{projectId:'lab',name:'Lab',coordinatorName:'Piper'});
  for (const m of [alice,lead]) {
    const global = m === alice;
    const {sessionId,memberId} = m;
    await request(s.admin,'/messages',{sessionId,id:'remember'+memberId,
      text:'Test tool:'+ JSON.stringify({tool:'memory_write',args:{scope:'self',text:'排版只用两列',review:true}})});
    await until(() => s.replies(sessionId).length > 0 && !s.state(sessionId)?.active);
    const {page,errors} = await phone(global?375:393,global?667:852,'inkrose',!global);
    await page.locator('.mobile-record').filter({hasText:global?'Alice':'Piper'}).tap();
    const card = page.locator('main .change-proposal');
    await card.getByText(global?'Alice · 此助手和直属 Worker 可检索':'Piper · 仅此成员可检索').waitFor();
    await card.getByRole('button',{name:'确认保存'}).tap();
    const receipt = page.locator('main .agreement').filter({hasText:'已写入成员记忆'});
    await receipt.getByRole('button',{name:'查看成员记忆'}).waitFor();
    await until(() => s.app.notes.list({botId:memberId}).items.length === 1);
    assert.equal(s.app.notes.list({projectId:'lab'}).items.length,0);
    await receipt.getByRole('button',{name:'撤销更改'}).tap();
    await page.locator('main .agreement').filter({hasText:'成员记忆 · 已撤销更改'}).waitFor();
    assert.equal(s.app.notes.list({botId:memberId}).items.length,0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS resident Worker receipt opens its own searchable notes independently of the manager', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t, s);
  const alice = s.cmd('alice', 'bot', { name: 'Alice' });
  await s.chat(alice.sessionId, '状态');
  await until(() => s.replies(alice.sessionId).at(-1)?.status === 'complete');
  const first = s.cmd(alice.sessionId, 'worker', { name: 'Desk A' });
  const second = s.cmd(alice.sessionId, 'worker', { name: 'Desk B' });
  s.app.notes.save({ botId: alice.memberId, text: 'Manager only', visibility: 'scope' });
  s.app.notes.save({ botId: second.memberId, text: 'Sibling only', visibility: 'scope' });
  await request(s.admin, '/messages', { sessionId: first.sessionId, id: 'remember',
    text: 'Test tool:' + JSON.stringify({tool:'memory_write',args:{scope:'self',text:'每周五复核'}}) });
  await until(() => s.replies(first.sessionId).length > 0 && !s.state(first.sessionId)?.active);
  const { page, errors } = await phone(375,667,'inkrose',true);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await page.locator('.phone-head .who').tap();
  await page.locator('.rail-card').filter({hasText:'Desk A'}).tap();
  await page.getByRole('button', {name:'查看成员记忆'}).tap();
  const notes = page.locator('.notes:visible');
  await notes.locator('.member-note summary').tap();
  await notes.getByText('此助手和直属 Worker 可检索', {exact:true}).waitFor();
  assert.equal(await notes.locator('.member-note').count(), 1);
  assert.match(await notes.innerText(), /每周五复核/);
  assert.doesNotMatch(await notes.innerText(), /Manager only|Sibling only/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('iOS chat proposals show the exact project draft and resolve with one tap', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const {sessionId} = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  const phone = await phoneFixture(t,s);
  for (const [w,h] of [[375,667],[393,852]]) {
    const count = s.replies(sessionId).length;
    await request(s.admin,'/messages',{sessionId, id:'draft'+w, text:'先把刚才讨论的结论整理成项目记忆给我确认'});
    await until(() => s.replies(sessionId).length > count && !s.state(sessionId)?.active);
    const { page, shot, errors } = await phone(w,h,'inkrose',w === 393);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const card = page.locator('main .change-proposal');
    await card.getByText('Alice · Work4 · 项目成员可检索').waitFor();
    await card.getByText('每周三复核样本，结论由两位成员独立确认。').waitFor();
    await card.scrollIntoViewIfNeeded();
    assert.equal(await card.evaluate(el => el.scrollWidth <= el.clientWidth),true);
    await shot('memory-proposal');
    await card.getByRole('button',{name:w===375?'放弃提案':'确认写入'}).tap();
    await card.waitFor({state:'detached'});
    if (w === 393) await page.getByRole('button',{name:'查看项目记忆'}).waitFor();
    assert.equal(s.app.notes.list({projectId:'work'}).items.length, w===375?0:1);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS Bot appearance previews fit project proposals with and without custom avatars', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const {sessionId} = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  await request(s.admin,'/messages',{sessionId, id:'team', text:'请提议组建研究团队'});
  await until(() => s.replies(sessionId).length && !s.state(sessionId)?.active);
  const phone = await phoneFixture(t,s);
  for (const [w,h] of [[375,667],[393,852]]) {
    const {page,shot,errors} = await phone(w,h,'inkrose',w === 393);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const group = page.locator('main .bot-proposals');
    await group.getByText('5 项待确认').waitFor();
    const images = group.locator('summary .avatar img');
    assert.equal(await images.count(),5);
    await images.evaluateAll(imgs => Promise.all(imgs.map(img => (img as HTMLImageElement).decode())));
    assert.equal(await group.locator('summary').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth)),true);
    await page.waitForFunction(() => {
      const row = document.querySelector('main .bot-proposals summary');
      if (!row) return false;
      const rect = row.getBoundingClientRect();
      return rect.x > 0 && rect.right <= innerWidth && row.contains(document.elementFromPoint(rect.x + 20,rect.y + 20));
    });
    await shot('bot-proposals');
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS project folder filter reserves the search icon and accepts taps on it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-filter-'));
  const prior = process.env.BOTMELD_PROJECT_ROOTS;
  process.env.BOTMELD_PROJECT_ROOTS = root;
  t.after(() => {
    if (prior === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
    else process.env.BOTMELD_PROJECT_ROOTS = prior;
    rmSync(root, {recursive:true,force:true});
  });
  for (const name of ['server','shared']) mkdirSync(join(root,name));
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  const phone = await phoneFixture(t,s);
  for (const width of [360,375,393]) {
    const {page,errors} = await phone(width, width === 393 ? 852 : 667, 'inkrose', width === 393);
    await page.locator('.mobile-tabs').getByRole('button',{name:'项目'}).tap();
    await page.getByRole('button',{name:'接入已有项目',exact:true}).first().tap();
    const filter = page.getByRole('searchbox',{name:'筛选服务器目录'});
    await filter.waitFor();
    const gap = await filter.evaluate(el => {
      const icon = el.previousElementSibling!.getBoundingClientRect();
      return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft) - icon.right;
    });
    assert.ok(gap >= 6, 'icon gap: ' + gap);
    await filter.tap({position:{x:20,y:21}});
    assert.ok(await filter.evaluate(el => el === document.activeElement));
    await filter.fill('serv');
    await page.locator('.repo-entries').getByText('server',{exact:true}).waitFor();
    assert.equal(await page.locator('.repo-entries .item').count(), 1);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

async function stallAttentionSync(page: Page) {
  await page.evaluate(() => {
    const respond = Reflect.get(window,'respond');
    Reflect.set(window,'respond', (args:{path?:string}) =>
      args.path?.includes('inbox') || args.path?.includes('requests') ? new Promise(() => {}) : respond(args));
  });
}

test('iOS shows the delegation chain and opens its pending decision from the rail', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const {sessionId:a} = s.cmd('home','project',{projectId:'chain',name:'Review',coordinatorName:'Alice'});
  const bob = s.cmd(a,'bot',{projectId:'chain',name:'Bob'});
  await s.chat(a,'hello');
  await until(() => s.replies(a).at(-1)?.status === 'complete');
  const task = s.task(a,'review','decision',{ownerId:bob.memberId});
  await until(() => s.app.decisions.list(a).items.some(i => i.taskId === task));
  const c = s.worker(task);
  const chain = 'Alice → Bob → '+c.name;
  assert.deepEqual(s.app.decisions.list(a).items[0].path,[c.sessionId,bob.sessionId,a]);
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
  const origin = page.locator('.request-origin');
  await origin.getByText(chain,{exact:true}).waitFor();
  await origin.getByText('查看侧栏').tap();
  await page.locator('[data-bot-rail=open]').waitFor();
  await page.locator('.rail-card[data-order="0"]').filter({hasText:chain}).tap();
  await page.locator('dialog[open]').getByRole('button',{name:'批准本次',exact:true}).tap();
  await page.locator('.phone-attention').waitFor({state:'hidden'});
  assert.ok(!s.app.decisions.list(a).items.some(i => i.taskId === task));
  assert.deepEqual(errors,[]);
});

test('iOS delegated question receipt clears the Bot badge and card while inbox sync stalls', async t => {
  const s=await connected(t);
  t.after(()=>s.server.close());
  const {sessionId:a}=s.cmd('home','project',{projectId:'chain',name:'Review',coordinatorName:'Alice'});
  const bob=s.cmd(a,'bot',{projectId:'chain',name:'Bob'});
  await s.chat(a,'hello');
  await until(()=>s.replies(a).at(-1)?.status==='complete');
  const task=s.task(a,'review','personal',{ownerId:bob.memberId});
  await until(()=>s.app.decisions.list(a).items.some(i=>i.taskId===task));
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(375,667,'inkrose',false);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
  const badge=page.locator('.phone-attention');
  await badge.tap();
  const sheet=page.locator('dialog[open]');
  await sheet.locator('.question .choice').filter({hasText:'include'}).tap();
  await stallAttentionSync(page);
  await sheet.getByRole('button',{name:'提交回答'}).tap();
  await sheet.waitFor({state:'hidden'});
  await badge.waitFor({state:'hidden'});
  assert.equal(await page.locator('main .request-item').count(),0);
  assert.ok(!s.app.decisions.list(a).items.some(i=>i.taskId===task));
  await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).tap();
  await page.locator('[data-phone-view=home]').waitFor();
  assert.equal(await page.locator('.mobile-inbox.pending').count(),0);
  assert.deepEqual(errors,[]);
});

test('iOS approval receipt dismisses the sheet and badge without waiting for inbox sync', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  await s.chat('anna','hello');
  await until(() => s.replies('anna').at(-1)?.status === 'complete');
  const task = s.task('anna','review','decision');
  await until(() => s.app.decisions.list('anna').items.some(i => i.taskId === task));
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  await page.locator('.mobile-record').filter({hasText:'Anna'}).first().tap();
  const badge = page.locator('.phone-attention');
  await badge.tap();
  await stallAttentionSync(page);
  await page.getByRole('button',{name:'批准本次',exact:true}).tap();
  await page.locator('dialog[open]').waitFor({state:'hidden'});
  await badge.waitFor({state:'hidden'});
  assert.ok(!s.app.decisions.list('anna').items.some(i => i.taskId === task));
  assert.deepEqual(errors,[]);
});

test('iOS approval receipts dismiss batch confirmation while the inbox refresh stalls', async t => {
  const s = await connected(t, Date.now, [], undefined, {harness:{}});
  t.after(() => s.server.close());
  const {sessionId} = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  const id = s.task(sessionId,'review','two-identical');
  const pending = () => s.app.decisions.list(sessionId).items.filter(i => i.taskId === id);
  await until(() => pending().length === 2);
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  await page.locator('.mobile-inbox').tap();
  await page.getByRole('button',{name:'一键已读并批准'}).tap();
  await page.getByText('确认批准 2 项',{exact:true}).waitFor();
  await stallAttentionSync(page);
  await page.getByRole('button',{name:'批准本次',exact:true}).tap();
  await page.getByRole('button',{name:'处理记录',exact:true}).waitFor();
  assert.equal(pending().length,0);
  assert.equal(await page.getByRole('button',{name:'一键已读并批准'}).count(),0);
  assert.deepEqual(errors,[]);
});

test('iOS foreground stays silent on a healthy stream and transient reconnect, reports sustained loss', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  const phone = await phoneFixture(t,s);
  const {page, errors} = await phone(375,667,'mist',false);
  await page.locator('.mobile-home').waitFor();
  await page.waitForFunction(() => Reflect.get(window,'testReady') === 1);
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('.network')) document.body.dataset.warning = 'shown';
    }).observe(document.body,{childList:true,subtree:true});
    for (const detail of [false,true,false,true])
      window.dispatchEvent(new CustomEvent('test-activity',{detail}));
  });
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>Reflect.get(window,'testReady')),1);
  await page.evaluate(() => window.dispatchEvent(new Event('test-disconnect')));
  await page.waitForFunction(() => Reflect.get(window,'testReady') === 2);
  assert.equal(await page.locator('body').getAttribute('data-warning'),null);
  await page.evaluate(() => {
    Object.assign(window,{testReplayDelay:2400});
    for (const detail of [false,true])
      window.dispatchEvent(new CustomEvent('test-activity',{detail}));
  });
  const syncing = page.locator('.network').filter({hasText:'正在同步'});
  await syncing.waitFor();
  await syncing.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>Reflect.get(window,'testReady')),2);
  await page.evaluate(() => {
    Object.assign(window, {testDelay:2400});
    window.dispatchEvent(new Event('test-disconnect'));
  });
  const banner = page.locator('.network').filter({hasText:'连接异常'});
  await banner.waitFor();
  await banner.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  await page.close();
});

test('iOS reconnect keeps the reading position on every frame, including expanded history', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const { sessionId } = s.cmd('home','project',{projectId:'work',name:'Work',coordinatorName:'Alice'});
  async function add(i: number) {
    await request(s.admin,'/messages',{kind:'message',sessionId,text:'消息 '+i+'，重连定位。',id:'probe'+i});
    await until(() => s.app.messages.page(sessionId,0,100).messages.filter(m => m.direction === 'out').length === i+1 &&
      !s.state(sessionId)?.active);
  }
  for (let i=0; i<34; i++) await add(i);
  // Simulate more tool events than the activity window, independently of chat pagination.
  s.app.store.transaction(() => {
    for (let i=0; i<270; i++) s.app.store.append(sessionId,
      {type:'tool.delta',turnId:'history',itemId:'output',text:'a'},'codex');
  });
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852]]) {
    const { page, errors } = await phone(width,height,'inkrose',width === 393);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const chat = page.locator('main .bubbles');
    await chat.locator('.earlier:enabled').waitFor();
    assert.equal(await chat.locator('.history-start').count(),0);
    assert.ok(await chat.locator('.earlier').evaluate(el => {
      const box = el.getBoundingClientRect(), col = el.parentElement!.getBoundingClientRect();
      return Math.abs(box.left + box.right - col.left - col.right) < 2 && el.scrollWidth <= el.clientWidth;
    }));
    await page.waitForTimeout(450);
    async function reconnect(top: number, delay: number, incoming = false) {
      await chat.evaluate((el,top) => el.scrollTop = top < 0 ? el.scrollHeight : top, top);
      await page.waitForTimeout(200);
      const probe = await chat.evaluateHandle((el,delay) => {
        const edge = el.getBoundingClientRect().top + 70;
        const row = [...el.querySelectorAll('[data-message]')].find(n => n.getBoundingClientRect().top > edge)!;
        const y = row.getBoundingClientRect().top;
        const geometry = () => [el.scrollTop,el.scrollHeight,el.clientHeight,!!el.closest('.reading'),row.getBoundingClientRect().top];
        const initial = geometry();
        let shifted: ReturnType<typeof geometry> | undefined;
        let drift = 0, banner = false, frame = 0, missing = false;
        const sample = () => {
          missing ||= !row.isConnected;
          drift = Math.max(drift, Math.abs(row.getBoundingClientRect().top - y));
          if (drift > 1) shifted ??= geometry();
          banner ||= !!document.querySelector('.thread > .network');
          frame = requestAnimationFrame(sample);
        };
        sample();
        Object.assign(window, {testDelay:delay});
        window.dispatchEvent(new CustomEvent('test-activity',{detail:false}));
        window.dispatchEvent(new Event('test-disconnect'));
        return () => {
          cancelAnimationFrame(frame);
          return {missing,drift,banner,initial,shifted,final:geometry()};
        };
      },delay);
      if (incoming) await add(34);
      const ready = await page.evaluate(() => {
        const count = Reflect.get(window,'testReady');
        window.dispatchEvent(new CustomEvent('test-activity',{detail:true}));
        return count;
      });
      await page.waitForFunction(n => Reflect.get(window,'testReady') > n, ready);
      if (incoming) await chat.locator('[data-message="probe34"]').waitFor();
      await chat.locator('.reply:enabled').first().waitFor();
      await page.waitForTimeout(150);
      const sample = await probe.evaluate(read => read());
      await probe.dispose();
      assert.ok(!sample.missing && sample.drift <= 1, JSON.stringify({width,top,delay,...sample}));
      assert.equal(sample.banner,delay > 2000);
    }
    await reconnect(1200,140);
    await reconnect(-1,2450);
    // The reader scrolls while reconnecting. The previous pinned state
    // must never win over that choice, even before the next scroll event.
    const reader=await chat.evaluateHandle(el=>{
      const count=Reflect.get(window,'testReady');
      Object.assign(window,{testDelay:350});
      window.dispatchEvent(new CustomEvent('test-activity',{detail:false}));
      window.dispatchEvent(new Event('test-disconnect'));
      window.dispatchEvent(new CustomEvent('test-activity',{detail:true}));
      el.scrollTop-=32;
      const y=el.scrollTop;
      return {count,delta:()=>Math.abs(el.scrollTop-y)};
    });
    await page.waitForFunction(state=>Reflect.get(window,'testReady')>state.count,reader);
    await chat.locator('.reply:enabled').first().waitFor();
    assert.ok(await reader.evaluate(state=>state.delta()<2),'reconnect overrode manual scroll');
    await reader.dispose();
    if (width === 375) {
      // Hold the real older-page reply while the reader moves. The live row
      // at commit time takes precedence over the position at request time.
      await page.evaluate(()=>{
        const respond=Reflect.get(window,'respond');
        Reflect.set(window,'respond',async (args:{path?:string})=>{
          const result=await respond(args);
          if (args.path?.startsWith('timeline?') && args.path.includes('before=')) {
            await new Promise(resolve=>Reflect.set(window,'deliverHistory',resolve));
            Reflect.set(window,'respond',respond);
          }
          return result;
        });
      });
      await chat.locator('.earlier').evaluate(el => (el as HTMLButtonElement).click());
      await page.waitForFunction(()=>typeof Reflect.get(window,'deliverHistory')==='function');
      const read=await chat.evaluateHandle(async el=>{
        el.scrollTop-=360;
        await new Promise(requestAnimationFrame);
        const row=[...el.querySelectorAll('[data-message]')].find(r=>
          r.getBoundingClientRect().top>el.getBoundingClientRect().top+80)!;
        const y=row.getBoundingClientRect().top;
        Reflect.get(window,'deliverHistory')();
        return ()=>row.isConnected && Math.abs(row.getBoundingClientRect().top-y)<2;
      });
      await chat.locator('[data-message="probe0"]').waitFor();
      assert.ok(await read.evaluate(check=>check()),'late history moved the reader');
      await read.dispose();
      assert.equal(await chat.locator('.earlier').count(),0);
      const start = chat.locator('.history-start');
      assert.equal(await start.innerText(),'已到最早消息 · 操作记录仅显示近期');
      assert.ok(await start.evaluate(el => getComputedStyle(el).textAlign === 'center' &&
        getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollWidth <= el.clientWidth));
      await reconnect(200,140);
      assert.equal(await chat.locator('[data-message]').count(),68);
    } else {
      // Two new messages shift the server's page boundary while reading history.
      await reconnect(1200,140,true);
      assert.equal(await chat.locator('[data-message]').count(),52);
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

for (const platform of ['ios', 'android'] as const) {
  test(platform + ' server concurrency changes from the narrow status overview', async t => {
    const s = await connected(t);
    t.after(() => s.server.close());
    s.w.register('anna', 'Anna');
    const phone = await phoneFixture(t, s, platform);
    const en = platform === 'ios';
    const { page, errors } = await phone(360, 680, 'inkrose', false, en ? 'en' : 'zh-CN');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button(en ? 'Me' : '我的').tap();
    await button(en ? 'Status overview' : '状态概览').tap();
    await button(en ? 'Adjust' : '调整').tap();
    const input = page.getByLabel(en ? 'Concurrent sessions' : '会话并行上限');
    await input.fill('7');
    assert.ok(await page.locator('.monitor-overview').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button(en ? 'Save' : '保存').tap();
    await page.getByText(en ? '0/7 occupied · 0 waiting' : '已占用 0/7 · 排队 0').waitFor();
    assert.equal(s.app.monitors.page({ id: 'server', manage: true }).concurrency?.limit, 7);
    assert.deepEqual(errors, []);
  });
}

test('iOS Doubao Search opens an opt-in editor without running a query', async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-phone-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let queries = 0;
  const s = await connected(t, Date.now, [], undefined, {
    extensions: { root, searchRequest: async () => { ++queries; throw Error('unexpected_search'); } },
  });
  t.after(() => s.server.close());
  s.w.register('anna', 'Anna');
  const phone = await phoneFixture(t, s);
  for (const [width, height, en] of [[375, 667, false], [393, 852, true]] as const) {
    const { page, errors, shot } = await phone(width, height, 'inkrose', en, en ? 'en' : 'zh-CN');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button(en ? 'Me' : '我的').tap();
    await button(en ? 'Status overview' : '状态概览').tap();
    await button(en ? 'Connected services' : '服务连接').tap();
    await page.locator('.monitor-overlay').getByText(en ? 'Doubao Search' : '豆包搜索', { exact: true }).tap();
    const form = page.locator('.sheet-connections form.mcp, .sheet-connections .mcp form');
    const source = form.locator('select').first();
    assert.equal(await source.inputValue(), '');
    await source.selectOption('dedicated');
    assert.equal(await form.locator('input[type=password]').count(), 2);
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('doubao-search');
    assert.deepEqual(errors, []);
    await page.close();
  }
  assert.equal(queries, 0);
});

test('iOS sent pictures scroll inside the message and open in the original gallery', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  const image = readFileSync(new URL('../../docs/images/gpu-zh.png', import.meta.url));
  const large = Buffer.concat([image, Buffer.alloc(1024 * 1024)]);
  const attachments = Array.from({length: 5}, (_, i) =>
    upload(s.app, 'anna', '监控截图-' + i + '.png', i === 3 || i === 0 ? large : image));
  await request(s.admin, '/attachments', {kind:'putThumbnail', id:attachments[0], content:image.toString('base64')});
  const requested: string[] = [];
  const command = s.app.uploads.command.bind(s.app.uploads);
  s.app.uploads.command = (device, data) => {
    if ((data as { kind: string }).kind === 'read') requested.push((data as { id: string }).id);
    return command(device, data);
  };
  await request(s.admin, '/messages', {kind:'message', sessionId:'anna', id:'pictures', text:'check-upload', attachments});
  const phone = await phoneFixture(t,s);
  for (const [w,h] of [[375,667],[393,852]]) {
    const {page,errors,shot} = await phone(w,h,'inkrose',w === 393);
    const reads = await page.evaluateHandle(first => {
      const host = window.botmeld!, call = host.call.bind(host);
      const files = new Map<string, Uint8Array<ArrayBuffer>>();
      const offsets: number[] = [];
      let pause = true;
      host.previewCache = async cmd => {
        if (cmd.kind === 'list') return {ok:true, data:{directory:'mock',items:[]}};
        if (cmd.kind === 'write') files.set(cmd.key, cmd.bytes.slice());
        return {ok:true, data:cmd.kind === 'read' ? files.get(cmd.key) ?? null : null};
      };
      host.call = async (route, params) => {
        if (route === 'upload' && params?.id === first && params.kind === 'read') {
          offsets.push(Number(params.offset));
          if (pause && params.offset) {
            pause = false;
            await new Promise<void>(resolve => window.addEventListener('release-chunk', () => resolve(), { once:true }));
            return {ok:false, error:'connection_lost'};
          }
        }
        return call(route, params);
      };
      return offsets;
    }, attachments[0]);
    await page.locator('.mobile-record').filter({hasText:'Anna'}).tap();
    const strip = page.locator('main .mine .sent-strip');
    await strip.locator('img').nth(2).waitFor();
    const first = strip.locator('.chat-thumb').first();
    await first.tap();
    await page.locator('.photo-original').waitFor();
    assert.equal(await page.getByRole('button',{name:'放大图片'}).count(), 0);
    const stage = page.locator('.photo-stage');
    assert.equal(await page.locator('.photo-prev,.photo-next').count(), 0);
    const scale = (n: number) => page.waitForFunction(z =>
      document.querySelector<HTMLImageElement>('.photo-stage img')?.style.transform.includes('scale(' + z + ')'), n);
    const doubleTap = async () => {
      await page.touchscreen.tap(Math.round(w / 2), 300);
      await page.touchscreen.tap(Math.round(w / 2), 300);
    };
    const drag = (from:number, to:number) => stage.evaluate(async (el, [from, to]) => {
      el.setPointerCapture = () => {};
      for (const type of ['pointerdown','pointermove','pointerup']) {
        el.dispatchEvent(new PointerEvent(type,{bubbles:true, pointerType:'touch', pointerId:5, button:0,
          clientX:type === 'pointerdown' ? from : to, clientY:300}));
        await new Promise(requestAnimationFrame);
      }
    }, [from,to]);
    // Synthetic WebKit pointers have no OS capture. Exercise the same
    // coordinates and handlers without asking the test browser for capture.
    await stage.evaluate(el => {
      el.setPointerCapture = () => {};
      const send = (type: string, pointerId:number, clientX:number) =>
        el.dispatchEvent(new PointerEvent(type,{ bubbles:true, button:0, pointerType:'touch', pointerId, clientX, clientY:220 }));
      send('pointerdown',1,80);
      send('pointerdown',2,280);
      send('pointermove',2,140);
    });
    await scale(.7);
    await stage.evaluate(el => {
      for (const pointerId of [1,2]) el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId}));
    });
    await scale(1);
    await stage.evaluate(el => Promise.all(el.getAnimations({subtree:true}).map(a => a.finished)));
    await shot('sent-preview');
    const press = (type: string, x = 135) => stage.evaluate((el, {type,x}) => {
      el.dispatchEvent(new PointerEvent(type, {bubbles:true,pointerType:'touch',isPrimary:true,
        clientX:x,clientY:300,pointerId:7,button:0}));
    }, {type,x});
    const actions = page.locator('.media-menu');
    // A hesitation, a trip outside the tap radius and back, or a cancelled
    // touch must never arm tap-to-exit or a delayed save menu.
    await press('pointerdown');
    await page.waitForTimeout(300);
    await press('pointerup');
    await page.waitForTimeout(300);
    assert.ok(await stage.isVisible());
    await press('pointerdown');
    await press('pointermove',142);
    await press('pointermove');
    await press('pointerup');
    await page.waitForTimeout(300);
    assert.ok(await stage.isVisible());
    await press('pointerdown');
    await press('pointercancel');
    await page.waitForTimeout(530);
    assert.equal(await actions.count(), 0);
    await press('pointerdown');
    await actions.getByText('分享预览图').waitFor();
    await press('pointerup');
    await actions.getByText('保存预览图到相册').waitFor();
    await shot('sent-preview-actions');
    await actions.getByText('取消').tap();
    assert.ok(!requested.includes(attachments[0]));
    await page.locator('.photo-original').tap();
    await page.locator('.photo-original[aria-busy=true]').filter({hasText:/[1-9]\d%/}).waitFor();
    await shot('sent-progress');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity',{detail:false})));
    await page.locator('.photo-notice').filter({hasText:'下载中断'}).waitFor();
    await page.locator('.photo-stage img[src^="data:"]').waitFor();
    assert.ok(await page.locator('.photo-original').isDisabled());
    await shot('sent-interrupted');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('release-chunk'));
      window.dispatchEvent(new CustomEvent('test-activity',{detail:true}));
    });
    await page.locator('.photo-original').filter({hasText:'重试'}).tap();
    await page.locator('.photo-stage img[src^="blob:"][data-ready]').waitFor();
    assert.deepEqual(await reads.evaluate(items => items.slice(0,3)), [0,262144,0]);
    assert.ok(requested.includes(attachments[0]));
    await doubleTap();
    await scale(2.5);
    await press('pointerdown');
    await actions.getByText('分享图片').waitFor();
    await press('pointerup');
    await actions.getByText('保存到相册').waitFor();
    await shot('sent-original-actions');
    await actions.getByText('取消').tap();
    await scale(2.5);
    // A zoomed picture pans first. Hitting the edge with only a little
    // travel left must snap back; a deliberate continuation turns the page.
    await drag(310,120);
    await drag(230,110);
    await page.locator('.photo-view header').getByText('1 / 5').waitFor();
    await drag(280,110);
    await page.locator('.photo-view header').getByText('2 / 5').waitFor();
    await scale(1);
    await stage.evaluate(el => {
      el.setPointerCapture = () => {};
      for (const [type,id,x] of [['pointerdown',1,150],['pointerdown',2,170],['pointermove',2,330]] as const)
        el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:id,pointerType:'touch',clientX:x,clientY:300}));
    });
    await scale(6);
    await stage.evaluate(el => {
      for (const pointerId of [1,2]) el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId}));
    });
    await scale(5);
    await doubleTap();
    await scale(1);
    await drag(60,230);
    await page.locator('.photo-view header').getByText('1 / 5').waitFor();
    await page.locator('.photo-stage img[src^="blob:"]').waitFor();
    // Extra taps with a little finger jitter must neither dismiss the
    // photo nor undo the zoom. A pause starts a new double tap.
    for (const [count, zoom] of [[3,2.5], [4,1], [5,2.5], [6,1], [12,2.5], [2,1]]) {
      await doubleTap();
      await scale(zoom);
      for (let i = 2; i < count; i++) {
        // Span several double-tap windows while keeping adjacent taps close.
        if (count === 12) await page.waitForTimeout(80);
        await page.touchscreen.tap(Math.round(w / 2) + (i % 3) * 4, 302);
      }
      await page.waitForTimeout(320);
      assert.equal(await page.locator('.media-modal[data-leaving]').count(),0);
      await scale(zoom);
    }
    await page.touchscreen.tap(70,320);
    await page.locator('.media-modal[data-returning]').waitFor({state:'attached'});
    await stage.waitFor({state:'hidden'});
    requested.length = 0;
    await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
    assert.ok(await strip.evaluate(el => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth));
    assert.equal(await swipe(strip.locator('.chat-images'), 160, 8), false);
    assert.equal(await swipe(strip.locator(".chat-images"), -160, 8, 230), false);
    await strip.locator('.chat-images').evaluate(el => el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2);
    await strip.getByText('2–4 / 5').waitFor();
    const fourth = strip.locator('.chat-thumb').nth(3);
    await fourth.locator('.load-picture').waitFor();
    assert.ok(!requested.includes(attachments[3]));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity',{detail:false})));
    await strip.locator('[data-placeholder="offline"]').first().waitFor();
    const offline = (await fourth.boundingBox())!;
    assert.ok(offline.width > 48 && Math.abs(offline.width - offline.height) < 1);
    await shot('sent-placeholder');
    await strip.locator('.chat-images').evaluate(el => el.scrollLeft = 0);
    await first.tap();
    await page.locator('.photo-stage img[src^="blob:"]').waitFor();
    assert.equal(await page.locator('.photo-original').count(), 0);
    const pull = async (type:string, y:number) => stage.evaluate((el, [type, y]) => {
      el.setPointerCapture = () => {};
      el.dispatchEvent(new PointerEvent(String(type), {bubbles:true, pointerType:'touch',
        clientX:150, clientY:Number(y), pointerId:1, button:0}));
    }, [type,y]);
    await pull('pointerdown',200);
    await pull('pointermove',225);
    await pull('pointerup',225);
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.photo-view')?.style.getPropertyValue('--photo-drag') === '0px');
    await pull('pointerdown',200);
    await pull('pointermove',365);
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.photo-view')?.style.getPropertyValue('--photo-drag') === '165px');
    const shade = await stage.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      const viewer = el.closest('.photo-view')!;
      return {
        opacity: Number(getComputedStyle(viewer.querySelector('header')!).opacity),
        backdrop: getComputedStyle(viewer).backgroundColor,
        clear: Array.from(el.querySelectorAll('img')).every(img =>
          getComputedStyle(img).backgroundColor === 'rgba(0, 0, 0, 0)'),
      };
    });
    const alpha = Number(shade.backdrop.match(/, ([\d.]+)\)$/)?.[1]);
    assert.ok(shade.clear && shade.opacity < .03 && alpha < .03, JSON.stringify(shade));
    await shot('sent-pull');
    await pull('pointerup',365);
    await page.locator('.media-modal[data-returning]').waitFor({state:'attached'});
    await stage.waitFor({state:'hidden'});
    assert.equal(requested.length, 0);
    await strip.locator('.chat-images').evaluate(el => el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity',{detail:true})));
    await strip.locator('[data-placeholder="download"]').first().waitFor();
    assert.ok(!requested.includes(attachments[3]));
    await fourth.tap();
    await fourth.locator('img').waitFor();
    assert.ok(requested.includes(attachments[3]));
    requested.length = 0;
    await fourth.tap();
    await page.locator('.photo-stage img[alt="监控截图-3.png"]').evaluate(el => (el as HTMLImageElement).decode());
    await page.getByRole('button',{name:'关闭图片'}).tap();
    await strip.getByText('2–4 / 5').waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('chat gallery explains missing and ambiguous links and retries the selected picture in place', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const {sessionId} = s.cmd('home','project',{projectId:'papers',name:'Papers',coordinatorName:'Alice'});
  const dir = s.app.work.files.workspace({kind:'project',id:'papers'});
  const image = readFileSync(new URL('../../docs/images/gpu-zh.png', import.meta.url));
  for (const parent of ['one','two']) {
    mkdirSync(join(dir,parent,'shared'),{recursive:true});
    writeFileSync(join(dir,parent,'shared','c.png'),image);
  }
  writeFileSync(join(dir,'b.png'),image);
  await s.chat(sessionId,'[图一](相册/a.png) · [图二](b.png) · [图三](shared/c.png)');
  await until(() => s.replies(sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  const reads = await page.evaluateHandle(() => {
    const host = window.botmeld!, call = host.call.bind(host);
    const paths: string[] = [];
    host.call = async (route, params) => {
      if (route === 'fileLink') {
        const path = String(params?.path);
        paths.push(path);
        if (path === 'b.png' && paths.filter(p => p === path).length === 1)
          return {ok:false,error:'timeout'};
      }
      return call(route, params);
    };
    return paths;
  });
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  const tiles = page.locator('main .theirs .chat-thumb');
  for (const [i,cause] of ['文件不可用','连接超时','路径不明确'].entries()) {
    const tile = tiles.nth(i);
    await tile.getByText(cause,{exact:true}).waitFor();
    assert.ok((await tile.getAttribute('aria-label'))?.includes('重试 · ' + cause));
    assert.ok(await tile.locator('span').first().evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
  }
  mkdirSync(join(dir,'notes','相册'),{recursive:true});
  writeFileSync(join(dir,'notes','相册','a.png'),image);
  for (const i of [0,1]) {
    await tiles.nth(i).tap();
    await tiles.nth(i).locator('img').evaluate(el => (el as HTMLImageElement).decode());
  }
  assert.deepEqual((await reads.jsonValue()).sort(),['b.png','b.png','shared/c.png','相册/a.png','相册/a.png']);
  await tiles.last().getByText('路径不明确').waitFor();
  await tiles.first().tap();
  await page.locator('.photo-stage img[data-ready]').waitFor();
  assert.deepEqual(errors,[]);
});

test('chat warms recent pictures and earlier history once before scrolling into view', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const {sessionId} = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  const dir = s.app.work.files.workspace({kind:'project',id:'work'});
  const image = readFileSync(new URL('../../docs/images/gpu-zh.png', import.meta.url));
  for (const file of ['old.png', 'recent.png']) writeFileSync(join(dir,file),image);
  const id = upload(s.app, sessionId, 'sent.png', Buffer.concat([image,Buffer.alloc(1024 * 1024)]));
  await request(s.admin, '/attachments', {kind:'putThumbnail', id, content:image.toString('base64')});
  for (let i = 0; i < 6; i++) {
    const text = i === 0 ? '![旧图](old.png)' : i === 1 ? '![近图](recent.png)' : '其他内容。'.repeat(95);
    await request(s.admin,'/messages',{kind:'message', sessionId, text, id:'warm' + i, attachments:i === 1 ? [id] : undefined});
    await until(() => s.replies(sessionId).length === i + 1 && !s.state(sessionId)?.active);
  }
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  const reads = await page.evaluateHandle(() => {
    const host = window.botmeld!, call = host.call.bind(host);
    const log: string[] = [];
    host.call = async (route, params) => {
      if (route === 'fileLink') log.push(String(params?.path));
      if (route === 'upload') log.push(String(params?.kind));
      return call(route, params);
    };
    return log;
  });
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  const chat = page.locator('main .bubbles');
  const old = chat.locator('.theirs .chat-thumb').first();
  const recent = chat.locator('.theirs .chat-thumb').last();
  await recent.waitFor();
  const distance = (tile:Locator) => tile.evaluate(el => {
    const log = el.closest('.bubbles')!;
    return (log.getBoundingClientRect().top - el.getBoundingClientRect().bottom) / log.clientHeight;
  });
  assert.ok(await distance(recent) > 2);
  await recent.locator('img').waitFor();
  await chat.locator('.mine .chat-thumb img').waitFor();
  assert.deepEqual((await reads.jsonValue()).sort(), ['recent.png','thumbnail']);
  const anchor = await old.evaluate(el => {
    const log = el.closest('.bubbles')!;
    log.scrollTop += el.getBoundingClientRect().bottom - log.getBoundingClientRect().top + log.clientHeight * 1.4;
    return log.scrollHeight - log.scrollTop;
  });
  await old.locator('img').evaluate(el => (el as HTMLImageElement).decode());
  assert.ok(await distance(old) > 1);
  const shift = await chat.evaluate(el => el.scrollHeight - el.scrollTop) - anchor;
  assert.ok(Math.abs(shift) <= 1, 'history moved by ' + shift + 'px during prefetch');
  const loaded = await chat.locator('.chat-thumb img').elementHandles();
  assert.equal(loaded.length,3);
  for (const end of [false,true,false,true]) {
    await chat.evaluate(async (el, end) => {
      el.scrollTop = end ? el.scrollHeight : 0;
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    },end);
    for (const img of loaded) assert.ok(await img.evaluate(el => el.isConnected));
  }
  assert.deepEqual((await reads.jsonValue()).sort(), ['old.png','recent.png','thumbnail']);
  assert.deepEqual(errors, []);
});

test('iOS Bot pictures across paragraphs share one gallery, prefetch once and reopen offline', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  const dir = s.app.work.files.workspace({kind:'project',id:'work'});
  for (const file of ['gpu-zh.png','gpu-zh-dark.png']) {
    writeFileSync(join(dir,file), readFileSync(new URL('../../docs/images/' + file, import.meta.url)));
  }
  await s.chat(project.sessionId, '![白天](gpu-zh.png)\n\n这是夜间效果。\n\n![夜间](gpu-zh-dark.png)');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [w,h] of [[375,667],[393,852]]) {
    const {page,errors,shot} = await phone(w,h,'inkrose',w === 393);
    const log = await page.evaluateHandle(() => {
      const host = window.botmeld!, call = host.call.bind(host);
      const files = new Map<string, Uint8Array<ArrayBuffer>>();
      const stats = { downloads:0, writes:0, links:0, compressed:0 };
      host.previewCache = async cmd => {
        if (cmd.kind === 'list') return {ok:true, data:{directory:'mock',items:[]}};
        if (cmd.kind === 'write') { files.set(cmd.key, cmd.bytes.slice()); stats.writes++; }
        return {ok:true, data:cmd.kind === 'read' ? files.get(cmd.key) ?? null : null};
      };
      host.call = async (route, params) => {
        if (route === 'projectFiles' && params?.offset === 0) stats.downloads++;
        if (route === 'fileLink') stats.links++;
        if (route === 'fileLink' && params?.preview) stats.compressed++;
        return call(route, params);
      };
      return stats;
    });
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const tiles = page.locator('main .theirs .chat-thumb');
    await tiles.nth(1).locator('img').waitFor();
    await tiles.first().scrollIntoViewIfNeeded();
    await page.waitForFunction(stats => stats.writes >= 2, log);
    assert.equal(await log.evaluate(stats => stats.downloads), 2);
    const frames = await page.evaluateHandle(() => {
      const issues = new Set<string>();
      function sample() {
        const track = document.querySelector('.photo-track');
        if (track) {
          if (track.querySelector('progress')) issues.add('loading over a cached image');
          if (track.querySelectorAll(':scope > img').length > 1) issues.add('same original layered twice');
          if (!track.querySelector<HTMLImageElement>(':scope > img')?.naturalWidth) issues.add('empty frame');
        }
        requestAnimationFrame(sample);
      }
      sample();
      return issues;
    });
    await tiles.first().tap();
    const stage = page.locator('.photo-stage');
    await stage.locator('img[alt="gpu-zh.png"][data-ready]').waitFor();
    await page.locator('.photo-view header').getByText('1 / 2').waitFor();
    assert.equal(await page.locator('.photo-original,.photo-next,.photo-prev').count(),0);
    const drag = (type:string, x:number) => stage.evaluate((el, {type,x}) => {
      el.setPointerCapture = () => {};
      el.dispatchEvent(new PointerEvent(type, {bubbles:true, pointerId:1, pointerType:'touch',
        clientX:x, clientY:280, button:0, isPrimary:true}));
    }, {type,x});
    const checkEdge = async (from:number, to:number, index:number) => {
      await drag('pointerdown',from);
      await drag('pointermove',to);
      const track = stage.locator('.photo-track');
      const x = await track.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41);
      assert.ok(x * (to - from) > 0 && Math.abs(x) <= 32);
      assert.equal(await stage.locator('.photo-adjacent').count(),0);
      await drag('pointerup',to);
      await page.waitForFunction(() => {
        const track = document.querySelector('.photo-stage[data-rebound] .photo-track');
        return track && new DOMMatrix(getComputedStyle(track).transform).m41 === 0;
      });
      await page.locator('.photo-view header').getByText(index + ' / 2').waitFor();
    };
    await checkEdge(70,280,1);
    // A short swipe must keep the neighboring pixels visible on the way back.
    await drag('pointerdown',300);
    await drag('pointermove',275);
    await stage.locator('.photo-adjacent img').waitFor();
    await drag('pointerup',275);
    await stage.locator('.photo-adjacent').waitFor({state:'detached'});
    await page.locator('.photo-view header').getByText('1 / 2').waitFor();
    await drag('pointerdown',300);
    await drag('pointermove',120);
    await stage.locator('.photo-adjacent img').waitFor();
    await shot('bot-picture-slide');
    await drag('pointerup',120);
    await page.locator('.photo-view header').getByText('2 / 2').waitFor();
    await stage.locator('img[alt="gpu-zh-dark.png"][data-ready]').waitFor();
    await checkEdge(300,60,2);
    await shot('bot-picture');
    assert.deepEqual(await frames.evaluate(issues => [...issues]), []);
    await page.getByRole('button',{name:'关闭图片'}).tap();
    await stage.waitFor({state:'hidden'});
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity',{detail:false})));
    const links = await log.evaluate(stats => stats.links);
    await tiles.last().tap();
    await stage.locator('img[alt="gpu-zh-dark.png"][data-ready]').waitFor();
    assert.deepEqual(await log.jsonValue(), {downloads:2,writes:2,links,compressed:0});
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('iOS Bot gallery hints fit three portraits and ten widescreen pictures in one row per group', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  const dir = s.app.work.files.workspace({kind:'project',id:'work'});
  const pictures = (n: number, ratio: string) => Array.from({length:n}, (_,i) => {
    const name = 'shot-' + n + '-' + i + '.png';
    const file = i % 2 ? 'gpu-zh-dark.png' : 'gpu-zh.png';
    writeFileSync(join(dir,name), readFileSync(new URL('../../docs/images/' + file,import.meta.url)));
    const title = n === 3 ? ['节点概览','夜间模式','显存用量'][i] : '节点 ' + (i+1);
    return '![' + title + '](<' + name + '>' + (i ? '' : ' "gallery:' + ratio + '"') + ')';
  }).join('\n\n');
  writeFileSync(join(dir,'detail.png'), readFileSync(new URL('../../docs/images/gpu-zh.png',import.meta.url)));
  const detail = '先看单卡的显存占用，再对照各节点。\n\n![单卡详情](detail.png "inline")\n\n';
  await s.chat(project.sessionId, detail + '监控面板对照\n\n' + pictures(3,'3:4 compact') + '\n\n数据细节\n\n' + pictures(10,'16:9 pair'));
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [w,h] of [[375,667],[393,852]]) {
    const {page,errors,shot} = await phone(w,h,'inkrose',w === 393);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
    const groups = page.locator('main .theirs .chat-images:not(.solo)');
    const single = page.locator('main .theirs .chat-images.solo');
    await single.scrollIntoViewIfNeeded();
    await single.locator('img').waitFor();
    await page.waitForFunction(() => !!document.querySelector<HTMLImageElement>('.chat-images.solo img')?.naturalWidth);
    const full = await single.locator('img').evaluate((img: HTMLImageElement) => {
      const box = img.getBoundingClientRect();
      const frame = img.parentElement!.getBoundingClientRect();
      return Math.abs(box.width/box.height - img.naturalWidth/img.naturalHeight) < .01 &&
        box.width <= frame.width + 1 && box.height <= frame.height + 1;
    });
    assert.ok(full);
    assert.equal(await single.locator('.strip-hint').count(),0);
    await single.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await shot('bot-inline');
    await groups.last().scrollIntoViewIfNeeded();
    await groups.nth(1).locator('img').nth(1).waitFor();
    assert.equal(await groups.count(),2);
    for (const [i,n,ratio] of [[0,3,3/4],[1,10,16/9]]) {
      const tiles = groups.nth(i).locator('.chat-thumb > span:first-child');
      assert.equal(await tiles.count(),n);
      const boxes = await tiles.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect()));
      assert.ok(boxes.every(b => b.y === boxes[0].y && Math.abs(b.width / b.height - ratio) < .02),JSON.stringify(boxes));
    }
    const strip = page.locator('main .theirs .sent-strip');
    await strip.getByText('1–2 / 10').waitFor();
    const hints = () => strip.locator('.strip-hint').evaluateAll(elements => elements.map(el =>
      [Number(getComputedStyle(el).opacity), getComputedStyle(el).pointerEvents]));
    assert.deepEqual(await hints(),[[0,'none'],[.46,'none']]);
    assert.equal(await swipe(strip, 140, 6), false);
    await groups.first().scrollIntoViewIfNeeded();
    await groups.first().locator('img').nth(2).waitFor();
    await groups.first().getByText('显存用量').waitFor();
    await shot('bot-gallery');
    await groups.last().evaluate(el => el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2);
    await strip.getByText('5–6 / 10').waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.strip-hint.prev')!).opacity === '0.46');
    assert.deepEqual(await hints(),[[.46,'none'],[.46,'none']]);
    await strip.locator('.chat-thumb').nth(5).locator('img').waitFor();
    await shot('bot-gallery-middle');
    await groups.last().evaluate(el => el.scrollLeft = el.scrollWidth);
    await strip.getByText('9–10 / 10').waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.strip-hint.next')!).opacity === '0');
    assert.deepEqual(await hints(),[[.46,'none'],[0,'none']]);
    const last = strip.locator('.chat-thumb').last();
    await last.locator('img').waitFor();
    await last.tap();
    await page.locator('.photo-view header').getByText('14 / 14').waitFor();
    await page.locator('.photo-stage img[alt="shot-10-9.png"]').waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('iOS shows a localized Worker archive in the Bot activity log', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('atlas', 'Atlas');
  const {workerId} = s.cmd('atlas', 'worker', {name:'Comparison'});
  const receipt = await s.script('atlas', 'work_archive_worker', {key:'archive', workerId});
  assert.equal(JSON.parse(receipt).archived, true);
  const phone = await phoneFixture(t,s);
  for (const [width, height, lang, label] of [[375,667,'zh-CN','归档 Worker'],[393,852,'en','Archive Worker']] as const) {
    const {page,errors} = await phone(width,height,'inkrose',lang === 'en',lang);
    await page.locator('.mobile-record').filter({hasText:'Atlas'}).tap();
    const bar = page.locator('.tool-bar').filter({hasText:label});
    await bar.waitFor();
    await bar.tap();
    const close = page.locator('.tool-collapse');
    await close.tap();
    assert.equal(await bar.getAttribute('aria-expanded'),'false');
    await close.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

for (const platform of ['ios','android'] as const) test(platform+' Claude verification opens only the official portal and resumes without replay', async t => {
  const s = await connected(t, Date.now, [], undefined, {chatEngines:engineFixture(t), harness:{}});
  t.after(() => s.server.close());
  await s.app.inspect('claude');
  s.cmd('anna','bot',{name:'Anna',provider:'claude'});
  await s.chat('anna','verify-block');
  await until(() => !!s.state('anna')?.review);
  const id = s.state('anna')!.review!.id;
  const ordinary = await s.pair(platform);
  await assert.rejects(request(ordinary.c, '/engine/verification?sessionId=anna&reviewId='+id), /device_admin_required/);
  const phone = await phoneFixture(t, s, platform);
  const {page,errors} = await phone(375,667,'inkrose',false);
  await page.locator('.mobile-record').filter({hasText:'Anna'}).tap();
  const notice = page.locator('.chat .recovery');
  await notice.getByText(/账号需要验证/).waitFor();
  assert.doesNotMatch(await notice.innerText(), /核对|PRIVATE|登录/);
  assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth));
  await notice.getByRole('button',{name:'前往验证'}).tap();
  await page.waitForFunction(() => !!Reflect.get(window,'lastExternal'),undefined,{timeout:5000});
  const url = new URL(await page.evaluate(() => Reflect.get(window,'lastExternal')));
  assert.equal(url.origin + url.pathname,'https://portal.anthropic.com/verify');
  assert.equal(url.searchParams.get('org')?.length,36);
  assert.ok(s.state('anna')?.paused);
  await notice.getByRole('button',{name:'已验证，恢复'}).tap();
  await until(() => !s.state('anna')?.paused);
  await notice.waitFor({state:'hidden'});
  assert.equal(s.app.messages.page('anna').messages.length,1);
  assert.deepEqual(errors,[]);
});

test('iOS review jumps to the matching request and leaves confirmation to the reader', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  await s.chat('anna','tool-overflow');
  await until(() => !!s.state('anna')?.review);
  const phone = await phoneFixture(t,s);
  for (const [width, height, lang] of [[375,667,'zh-CN'],[393,852,'en']] as const) {
    const {page,shot,errors} = await phone(width,height,'inkrose',lang === 'en',lang);
    await page.locator('.mobile-record').filter({hasText:'Anna'}).tap();
    const notice = page.locator('.chat .recovery');
    await notice.getByRole('button',{name:lang === 'en' ? 'Go to turn' : '前去核对'}).tap();
    await notice.locator('.recovery-details').waitFor();
    assert.match(await notice.innerText(), /Anna[\s\S]*tool-overflow/);
    assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await page.locator('main .mine').first().evaluate(el => {
      const r = el.getBoundingClientRect(), log = el.closest('.bubbles')!.getBoundingClientRect();
      return r.bottom > log.top && r.top < log.bottom;
    }));
    assert.ok(s.state('anna')?.review);
    assert.deepEqual(errors,[]);
    await shot('review-' + lang);
    await page.close();
  }
});

test('iOS Global and Project message sheets anchor common actions in the same cells', async t => {
  const s = await connected(t,Date.now,[],[{
    engine:'codex', scan:async () => [], read:async () => {throw Error('no native thread')},
  }]);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  for (const sid of ['anna',project.sessionId]) {
    await s.chat(sid,'Hello');
    await until(() => s.replies(sid).at(-1)?.status === 'complete');
  }
  const phone = await phoneFixture(t,s);
  for (const [width,height,language] of [[375,667,'zh-CN'],[375,667,'en'],[393,852,'en'],[320,568,'en']] as const) {
    const {page,shot,errors} = await phone(width,height,'inkrose',false,language);
    const menu = page.locator('dialog.message-sheet[open] .sheet-body');
    const inspect = async (name:string) => {
      await page.locator('.mobile-record').filter({hasText:name}).tap();
      const cells = [];
      for (const who of ['theirs','mine']) {
        await page.locator('main .'+who+' .message-more').first().tap();
        await menu.waitFor();
        const layout = await menu.evaluate(async el => {
          await Promise.all(el.closest('dialog')!.getAnimations().map(a => a.finished));
          return {
            overflow:Math.max(el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight),
            buttons:[...el.querySelectorAll(':scope > button')].map(button => {
              const {x,y,width,height} = button.getBoundingClientRect();
              const label = button.querySelector('.item-copy > span')!;
              const text = document.createRange();
              text.selectNodeContents(label);
              const fits = text.getClientRects().length === 1 && label.scrollWidth <= label.clientWidth+1;
              return {label:button.textContent,x,y,width,height,fits};
            }),
          };
        });
        assert.ok(layout.overflow<=1);
        await shot('menu-'+language+'-'+name+'-'+who);
        assert.deepEqual(layout.buttons.filter(b=>!b.fits),[]);
        if (language === 'en') {
          assert.ok(layout.buttons.some(b => b.label === 'To another Bot'));
          assert.equal(layout.buttons.some(b => b.label === 'To native session'),name === 'Alice');
        }
        const relay = (b:{label:string|null}) => /原生会话|native session/.test(b.label ?? '');
        assert.equal(layout.buttons.some(relay),name === 'Alice');
        assert.ok(layout.buttons.every(b=>b.height>=44));
        assert.equal(layout.buttons[0].y,layout.buttons[1].y);
        const topic = (b:{label:string|null}) => /关联到事项|Link to topic/.test(b.label ?? '');
        assert.equal(layout.buttons.some(topic),name === 'Anna');
        const optional = layout.buttons.filter(b=>relay(b)||topic(b));
        assert.equal(optional.length,1);
        cells.push(layout.buttons.map(b=>relay(b)||topic(b)?{...b,label:'contextual'}:b));
        await menu.locator(':scope > button').last().tap();
        await menu.waitFor({state:'hidden'});
      }
      await page.locator('.phone-head button').first().tap();
      await page.locator('[data-phone-view=home]').waitFor();
      return cells;
    };
    assert.deepEqual(await inspect('Anna'),await inspect('Alice'));
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS message selection copies only the highlighted range and never opens a system selection', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work', name:'Work4', coordinatorName:'Alice'});
  const text = 'Alpha beta gamma\nDelta 最后一句';
  await s.chat(project.sessionId,text);
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  const {page,shot,errors,copied} = await phone(375,667,'inkrose',false,'en');
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  const bubble = page.locator('main .mine .bubble > .plain').last();
  await bubble.waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
  assert.equal(await bubble.evaluate(el => getComputedStyle(el).webkitUserSelect),'none');
  const reply = page.locator('main .theirs .rich p').first();
  assert.equal(await reply.evaluate(el => el.dispatchEvent(new Event('selectstart',{bubbles:true,cancelable:true}))),false);
  assert.equal(await reply.evaluate(el => {
    const selection = window.getSelection()!;
    selection.selectAllChildren(el);
    document.dispatchEvent(new Event('selectionchange'));
    return selection.rangeCount;
  }),0);
  const point = (index:number, node=bubble) => node.evaluate((el, i) => {
    const r = document.createRange();
    r.setStart(el.firstChild!,i);
    r.collapse(true);
    const b = r.getBoundingClientRect();
    return {x:b.x,y:b.y+b.height/2};
  },index);
  const menu = page.locator('dialog.message-sheet[open]');
  const layer = page.locator('.message-selection');
  const press = async (index:number, node=bubble) => {
    const p = await point(index, node);
    await page.mouse.move(p.x,p.y);
    await page.mouse.down();
    await menu.waitFor();
    await page.mouse.up();
    await layer.waitFor({state:'hidden'});
  };
  const select = async () => {
    await menu.getByText('Select text',{exact:true}).tap();
    await layer.waitFor();
    assert.equal(await menu.count(),0);
    assert.ok(await page.evaluate(()=>window.getSelection()?.isCollapsed));
  };
  await press(8);
  assert.deepEqual(await menu.locator('.item-copy > span').evaluateAll(labels => labels
    .filter(el => el.scrollWidth > el.clientWidth+1 || el.scrollHeight > el.clientHeight+1)
    .map(el => el.textContent)),[]);
  await shot('menu-en');
  await select();
  await shot('selected');
  await layer.getByText('Done').tap();
  await layer.waitFor({state:'hidden'});
  assert.deepEqual(copied,[]);
  await press(2);
  await select();
  await press(8);
  await select();
  const end = (await layer.locator('.text-grip[data-start=false]').boundingBox())!;
  const from = await point(10), to = await point(text.indexOf(' 最'));
  assert.ok(Math.abs(end.x+end.width/2-from.x)<2, JSON.stringify({end,from}));
  const x=end.x+end.width/2, y=end.y+end.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+to.x-from.x,y+to.y-from.y,{steps:6});
  await page.mouse.up();
  await shot('extended');
  const highlight = await layer.locator('svg').evaluate(el => getComputedStyle(el).fill);
  await layer.getByText('Copy selection').tap();
  await layer.waitFor({state:'hidden'});
  assert.deepEqual(copied,['beta gamma\nDelta']);
  await press(8);
  await menu.getByText('Copy',{exact:true}).tap();
  await menu.waitFor({state:'hidden'});
  assert.deepEqual(copied,['beta gamma\nDelta',text]);
  const field = page.locator('#message');
  await field.tap();
  await page.locator('main .mine .message-more').first().tap();
  await menu.getByText('Cancel',{exact:true}).tap();
  await menu.waitFor({state:'hidden'});
  assert.equal(await field.evaluate(el => el === document.activeElement),false);
  const quotes = page.locator('main .draft-quotes .preface');
  const checkQuotes = async (parts:string[]) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await field.evaluate(el => el === document.activeElement),false);
    assert.deepEqual(await quotes.locator('.clip').allTextContents(), parts.map(p=>'Quote · '+p));
  };
  await page.locator('main .mine .reply').first().tap();
  await checkQuotes([text]);
  await press(8);
  await select();
  await layer.getByText('Quote selection').tap();
  await checkQuotes(['beta']);
  await press(8);
  await select();
  await press(2,reply);
  await select();
  await layer.getByText('Quote selection').tap();
  await checkQuotes(['beta','Alpha']);
  await quotes.last().getByRole('button').tap();
  await checkQuotes(['beta']);
  await press(13,reply);
  await select();
  await layer.getByText('Quote selection').tap();
  await checkQuotes(['beta','gamma']);
  await shot('quotes');
  assert.deepEqual(copied,['beta gamma\nDelta',text]);
  await field.tap();
  assert.ok(await field.evaluate(el => el === document.activeElement));
  const question = 'How do they differ?';
  await s.app.command({id:'pause',kind:'pause',sessionId:project.sessionId});
  await field.fill(question);
  await page.locator('main .composer .send').tap();
  await until(() => s.app.messages.page(project.sessionId).messages.some(m => m.text===question));
  const messages = s.app.messages.page(project.sessionId).messages;
  assert.deepEqual(messages.find(m=>m.text===question)?.references, ['beta','gamma'].map((excerpt,i) =>
    ({ messageId:messages[i].id, version:1, excerpt, valid:true })));
  const citation = page.locator('main .mine').filter({hasText:question}).locator('.citation > span');
  await citation.last().waitFor();
  assert.deepEqual(await citation.allTextContents(),['beta','gamma']);
  assert.deepEqual(errors,[]);
  await page.close();
  // A fresh page loads the delivered timeline, not the local outbox.
  const next = await phone(393,852,'berry',true);
  await next.page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  const received = next.page.locator('main .mine').filter({hasText:question});
  await received.locator('.citation').last().waitFor();
  assert.deepEqual(await received.locator('.citation > span').allTextContents(),['beta','gamma']);
  assert.equal(await received.locator('.plain').innerText(),question);
  await received.locator('.message-more').tap();
  await next.page.getByText('选择文本',{exact:true}).tap();
  await next.page.locator('.message-selection').waitFor();
  assert.notEqual(await next.page.locator('.message-selection svg').evaluate(el => getComputedStyle(el).fill),highlight);
  assert.equal(await next.page.locator('main .message-more:focus-visible').count(),0);
  await next.shot('selected-dark');
  await next.page.evaluate(() => document.dispatchEvent(new Event('pause')));
  await next.page.locator('.message-selection').waitFor({state:'hidden'});
  assert.deepEqual(next.errors,[]);
});

test('iOS manual unread shows one badge even when sync fails, and retries on restart', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const { sessionId } = s.cmd('home','project',{projectId:'work', name:'Work4', coordinatorName:'Alice'});
  await s.chat(sessionId, '项目进展');
  await until(() => s.replies(sessionId).at(-1)?.status === 'complete');
  s.app.inbox.command('server', { kind:'readSession', sessionId, through:s.store.latest() });
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[393,852]]) {
    const { page, shot, errors } = await phone(width,height,'inkrose',false);
    const row = page.locator('.mobile-record').filter({hasText:'Alice'});
    const badge = row.locator('.badge.blue');
    await row.waitFor();
    assert.equal(await badge.count(), 0);
    await page.evaluate(() => {
      const api = window.botmeld!;
      const call = api.call.bind(api);
      api.call = (route, params) => route === 'work' && params?.kind === 'markConversationUnread'
        ? Promise.resolve({ok:false,error:'connection_lost'}) : call(route,params);
    });
    for (let i=0; i<2; i++) {
      await row.hover();
      await page.mouse.down();
      const menu = page.locator('dialog.sheet-contact[open]');
      await menu.waitFor();
      await page.mouse.up();
      const action = menu.getByRole('button',{name:'标记为未读'});
      await action.waitFor();
      if (!i) await shot('unread-menu');
      assert.ok(await menu.locator('.sheet-body').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
      await action.tap();
      await menu.waitFor({state:'hidden'});
      await badge.waitFor();
      assert.equal(await badge.innerText(), '1');
      assert.equal(await page.locator('.toast, .mobile-inbox .badge').count(), 0);
      assert.equal(s.l.actor(sessionId)?.unreadMark, undefined);
    }
    await page.reload();
    await badge.waitFor();
    await until(() => s.l.actor(sessionId)?.unreadMark);
    await shot('unread-marked');
    await row.tap();
    await until(() => !s.l.actor(sessionId)?.unreadMark);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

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

async function keyboard(page: Page, height?: number, offsetTop = 0) {
  await page.evaluate(async ({height,offsetTop}) => {
    const view = visualViewport!;
    if (height) Object.defineProperties(view, {
      height:{configurable:true,value:height},offsetTop:{configurable:true,value:offsetTop},
    });
    else {
      Reflect.deleteProperty(view,'height');
      Reflect.deleteProperty(view,'offsetTop');
    }
    view.dispatchEvent(new Event('resize'));
    await new Promise(requestAnimationFrame);
  },{height,offsetTop});
}

test('iOS keyboard appearance follows the system until a light or dark choice is saved', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','我的小助手');
  await s.chat('anna','Hello');
  const phone = await phoneFixture(t,s);
  const {page,backgrounds,errors} = await phone(375,667,'inkrose',null);
  await page.emulateMedia({colorScheme:'light'});
  await page.locator('.mobile-record').filter({hasText:'我的小助手'}).tap();
  await until(() => backgrounds.at(-1)?.color === '#fbeef4');
  assert.equal(backgrounds.at(-1)?.appearance,'system');
  const field = page.locator('#message');
  await field.fill('正在输入');
  await field.evaluate((el:HTMLTextAreaElement) => el.setSelectionRange(2,2));
  await keyboard(page,340);
  await page.emulateMedia({colorScheme:'dark'});
  await until(() => backgrounds.at(-1)?.color === '#151315');
  assert.equal(backgrounds.at(-1)?.appearance,'system');
  assert.deepEqual(await field.evaluate((el:HTMLTextAreaElement) =>
    [getComputedStyle(el).colorScheme, el === document.activeElement, el.value, el.selectionStart, el.selectionEnd]),
    ['dark',true,'正在输入',2,2]);
  await field.blur();
  await keyboard(page);
  await page.locator('.phone-head button[aria-label="返回"]').tap();
  await page.locator('.mobile-tabs button').last().tap();
  const mode = page.locator('.palette-mode:visible');
  await mode.getByRole('button',{name:'深色'}).tap();
  await until(() => backgrounds.at(-1)?.appearance === 'dark');
  await page.emulateMedia({colorScheme:'light'});
  await page.waitForFunction(() => !matchMedia('(prefers-color-scheme: dark)').matches);
  assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme),'dark');
  await mode.getByRole('button',{name:'浅色'}).tap();
  await until(() => backgrounds.at(-1)?.appearance === 'light');
  await page.emulateMedia({colorScheme:'dark'});
  backgrounds.length = 0;
  await page.reload();
  await until(() => backgrounds.length > 0);
  assert.deepEqual(backgrounds.at(-1),{color:'#fbeef4',appearance:'light'});
  await page.locator('.mobile-tabs button').last().tap();
  await mode.getByRole('button',{name:'跟随系统'}).tap();
  await until(() => backgrounds.at(-1)?.appearance === 'system');
  assert.equal(await mode.locator('[aria-pressed=true]').getAttribute('aria-label'),'跟随系统');
  assert.equal(await page.evaluate(() => localStorage.getItem('dark')),null);
  assert.equal(backgrounds.at(-1)?.color,'#151315');
  await page.emulateMedia({colorScheme:'light'});
  await until(() => backgrounds.at(-1)?.color === '#fbeef4');
  assert.equal(backgrounds.at(-1)?.appearance,'system');
  assert.deepEqual(errors,[]);
});

test('iOS conversation search separates chat history from global results and keeps the keyboard transition continuous', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  for (const sid of ['anna', 'bruno']) {
    s.w.register(sid, 'Cedar ' + sid);
    await s.chat(sid, 'Cedar only ' + sid);
    await until(() => s.replies(sid).at(-1)?.status === 'complete');
  }
  const phone = await phoneFixture(t,s);
  const {page, errors} = await phone(375,667,'berry',false);
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  const sheet = page.locator('dialog.sheet-search[open]');
  const field = sheet.getByRole('searchbox');
  await button('搜索').tap();
  await sheet.getByText('全局搜索',{exact:true}).waitFor();
  await field.fill('Cedar');
  await sheet.locator('.search-results .item').filter({hasText:'Cedar only bruno'}).first().waitFor();
  await button('关闭窗口').tap();
  await sheet.waitFor({state:'hidden'});
  await page.locator('.mobile-record').filter({hasText:'Cedar anna'}).tap();
  await button('更多会话操作').tap();
  await page.locator('.phone-options').getByText('搜索',{exact:true}).tap();
  await sheet.getByText('搜索本会话',{exact:true}).waitFor();
  await sheet.evaluate(async el=>{await Promise.all(el.getAnimations().map(a=>a.finished));});
  const top = () => sheet.evaluate(el=>el.getBoundingClientRect().top);
  const y = await top();
  await field.tap();
  assert.equal(await top(),y);
  let last = y;
  for (const h of [630,580,572,530,490,420,360,420,490,530,572,580,630,667]) {
    await keyboard(page,h);
    const current = await top();
    assert.ok(Math.abs(current-last)<24,JSON.stringify({h,current,last}));
    last=current;
  }
  assert.equal(last,y);
  await keyboard(page);
  await field.fill('Cedar');
  const hits = sheet.locator('.search-results .item');
  await hits.filter({hasText:'Cedar only anna'}).first().waitFor();
  assert.ok((await hits.allTextContents()).every(t=>t.includes('Cedar only anna')&&!t.includes('bruno')));
  await hits.first().tap();
  await sheet.waitFor({state:'hidden'});
  await page.locator('.phone-head').getByText('Cedar anna',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('iOS sheet keyboard leaves the underlying chat still and scrolls only the focused form', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  await s.chat(project.sessionId,'Hello');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'berry',false);
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await page.waitForFunction(() => !!document.querySelector('.phone-head') && !document.querySelector('[data-chat-motion]'));
  const layout = () => page.evaluate(() => ['.shell','.phone-head','.phone-head .avatar','#message'].map(q => {
    const box = document.querySelector(q)!.getBoundingClientRect();
    return [box.top,box.height];
  }));
  const original = await layout();
  for (const search of [true,false]) {
    await button('更多会话操作').tap();
    await button(search ? '搜索' : '成员设置').tap();
    const sheet = page.locator('dialog.app-sheet[open]');
    await sheet.evaluate(async el => { await Promise.all(el.getAnimations().map(a=>a.finished)); });
    const field = sheet.locator(search ? 'input[type=search]' : 'textarea').first();
    await field.tap();
    for (const [h,top] of [[490,22],[350,42],[320,0]]) {
      await keyboard(page,h,top);
      assert.deepEqual(await layout(),original);
      assert.ok(await field.evaluate((el,[h,top]) => {
        const r = el.getBoundingClientRect();
        return document.activeElement === el && parseFloat(getComputedStyle(el).fontSize)>=16 &&
          r.top >= el.closest('dialog')!.querySelector('header')!.getBoundingClientRect().bottom && r.bottom <= h+top;
      },[h,top]));
    }
    await button('关闭窗口').tap();
    await sheet.waitFor({state:'hidden'});
    await keyboard(page,500,15);
    assert.deepEqual(await layout(),original);
    await keyboard(page);
    assert.deepEqual(await layout(),original);
    assert.equal(await page.locator('html[data-sheet-keyboard]').count(),0);
  }
  assert.deepEqual(errors,[]);
});

test('iOS chat keyboard keeps the themed viewport and moves the same avatar and labels both ways', {timeout:45000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','我的小助手');
  const project = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
  await s.chat('anna','Hello');
  await s.chat(project.sessionId,'Hello');
  await until(() => s.replies(project.sessionId).at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  for (const [width,height,name] of [[375,667,'Alice'],[393,852,'我的小助手']] as const) {
    const {page,shot,errors,backgrounds} = await phone(width,height,'inkrose',width===375);
    await page.locator('.mobile-record').filter({hasText:name}).tap();
    const head = page.locator('.phone-head');
    const headHeight = () => head.evaluate(el => el.getBoundingClientRect().height);
    await head.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
    const input = page.locator('#message');
    const sample = (open:boolean) => head.evaluate((el,open) => {
      const box = (q:string) => el.querySelector(q)!.getBoundingClientRect();
      const message = document.querySelector<HTMLTextAreaElement>('#message')!;
      const frame = () => {
        const pet = box('.avatar'), label = box('.phone-name');
        return {x:pet.x, size:Math.round(pet.width), y:label.y,
          project:el.querySelector('.project-route')?.getBoundingClientRect().y,
          overlap:Math.min(pet.right-label.left,pet.bottom-label.top)};
      };
      const start = frame();
      if (open) message.focus(); else message.blur();
      const moves = [...el.getAnimations({subtree:true}), ...document.querySelector('.thread')!.getAnimations()]
        .filter(a => a instanceof CSSTransition);
      const duration = Math.max(...moves.map(a => Number(a.effect!.getTiming().duration)));
      moves.forEach(a => a.pause());
      const frames = [0,.1,.2,.3,.4,.5,.6,.7,.8,.9,1].map(f => {
        moves.forEach(a => { a.currentTime = duration*f; });
        return frame();
      });
      moves.forEach(a => a.finish());
      return {start,frames};
    },open);
    for (const open of [true,false]) {
      const {start,frames} = await sample(open);
      const first = frames[0], mid = frames[3], end = frames.at(-1)!;
      assert.equal(first.size,open ? 44 : 30);
      assert.equal(end.size,open ? 30 : 44);
      assert.ok(Math.abs(first.x-start.x)<1 && Math.abs(first.y-start.y)<1);
      assert.ok((mid.x-first.x)*(mid.x-end.x)<0 && (mid.y-first.y)*(mid.y-end.y)<0);
      if (name==='Alice') assert.ok((mid.project!-first.project!)*(mid.project!-end.project!)<0);
      assert.ok(frames.every(f => f.overlap<1), JSON.stringify(frames));
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await input.fill('保留草稿');
    await keyboard(page,340,26);
    assert.equal(await headHeight(),52);
    assert.ok(await input.evaluate(el => el.getBoundingClientRect().bottom <= 366));
    assert.ok(await page.evaluate(() => {
      const root = document.documentElement;
      return getComputedStyle(root).backgroundColor === getComputedStyle(document.body).backgroundColor &&
        document.body.scrollHeight === innerHeight && document.querySelector('#root')!.getBoundingClientRect().bottom === 366;
    }));
    await shot('keyboard-compact');
    // SE portrait with status bar and Chinese input candidates. Some WebViews
    // change the layout viewport too, activating the short-window media query.
    const draft = '一行草稿\n'.repeat(15) + '末行';
    await input.fill(draft);
    const nativeFrame = (available: number) => page.evaluate(async dims => {
      window.dispatchEvent(Object.assign(new Event('botmeldKeyboardFrame'), dims));
      await new Promise(requestAnimationFrame);
    }, {width, height, available});
    const resume = () => page.evaluate(() => {
      document.dispatchEvent(new Event('pause'));
      document.dispatchEvent(new Event('resume'));
    });
    await page.locator('.shell').evaluate(el => el.style.paddingTop = '20px');
    for (const h of [339, 301]) {
      await page.setViewportSize({width,height:h});
      await keyboard(page);
      const box = await input.evaluate(el => {
        const rect = (s: string) => el.closest(s)!.getBoundingClientRect();
        const outer = rect('.composer-area'), form = rect('.phone-composer');
        return {top:form.top - outer.top, bottom:outer.bottom - form.bottom,
          height:el.clientHeight, scrollable:el.scrollHeight > el.clientHeight, max:getComputedStyle(el).maxHeight};
      });
      await shot('keyboard-tall-' + h);
      assert.ok(box.top >= 5 && box.bottom >= 8 && box.height >= 34 && box.scrollable, JSON.stringify(box));
    }
    // The keyboard disappeared behind a system overlay, but even the layout
    // viewport is still short. The native frame restores the full shell.
    await resume();
    await nativeFrame(height);
    assert.equal(await page.locator('.shell').evaluate(el => el.clientHeight), height);
    await page.setViewportSize({width,height});
    const changing = () => page.evaluate(() => window.dispatchEvent(new Event('botmeldKeyboardChanging')));
    await changing();
    await keyboard(page,407);
    await resume();
    // A docked accessory row covers the first 58px above the keyboard.
    await nativeFrame(349);
    const form = page.locator('.phone-composer');
    assert.ok(await form.evaluate(el => el.getBoundingClientRect().bottom <= 349));
    assert.equal(await page.locator('#root').evaluate(el => el.clientHeight), 349);
    await shot('keyboard-accessory');
    await keyboard(page,340,26);
    assert.equal(await page.locator('#root').evaluate(el => el.clientHeight),340);
    await changing();
    await keyboard(page,475);
    assert.equal(await page.locator('#root').evaluate(el => el.clientHeight),475);
    await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
    await resume();
    await nativeFrame(height);
    await keyboard(page,340,26);
    assert.equal(await page.locator('#root').evaluate(el => el.getBoundingClientRect().bottom), height);
    assert.equal(await input.inputValue(),draft);
    assert.equal(await input.evaluate(el => (el as HTMLTextAreaElement).selectionStart),5);
    assert.equal(await input.evaluate(el => getComputedStyle(el).touchAction), 'manipulation');
    await changing();
    await keyboard(page,340,26);
    await page.locator('.shell').evaluate(el => el.style.removeProperty('padding-top'));
    const thread = page.locator('.chat .bubbles');
    await swipe(thread, 1, -60);
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await input.tap();
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await thread.tap({position:{x:6,y:64}});
    assert.ok(await input.evaluate(el => el !== document.activeElement));
    assert.equal(await input.inputValue(),draft);
    await input.fill('保留草稿');
    await input.blur();
    assert.equal(await headHeight(),52);
    await keyboard(page);
    assert.equal(await headHeight(),name==='Alice' ? 96 : 74);
    assert.equal(await input.inputValue(),'保留草稿');
    assert.deepEqual(backgrounds,[width===375 ? {color:'#151315',appearance:'dark'} : {color:'#fbeef4',appearance:'light'}]);
    assert.deepEqual(errors,[]);
    await page.close();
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
    await page.locator('.phone-head .who').click({button:'right'});
    await button('工作面板').tap();
    await body.waitFor();
    await ready();
    await expectExit(panel, body, 'top');
    // The grab handle has its own pointer path. It should move the entire
    // half sheet, keeping its content height until the panel is gone.
    await page.locator('.phone-head .who').click({button:'right'});
    await button('工作面板').tap();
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
    assert.ok(await swipe(log,-112,10,180));
    await page.locator('.bot-dim').tap({position:{x:15,y:160}});
    await page.locator('.bot-rail').waitFor({state:'hidden'});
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

test('iOS custom monitor adapts one layout to the overview and detail, retaining device pins', {timeout:30000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const row = (label:string) => ({type:'metric', label, query:{ source:'host', field:'cpu' }});
  const spec = { format:1, name:'Metrics', layouts:{ standard:[
    { type:'grid', children:['A', 'B', 'C', 'D'].map(row) },
    { type:'text', label:'Sampled on the server.' },
  ]}};
  s.app.monitors.cards.importCard({enabled:true,version:1,spec},{id:'custom'});
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false,'zh-CN');
  await page.locator('.mobile-tabs button').last().tap();
  await page.locator('.account-status').tap();
  const card = page.locator('dialog[open] .mon-grid .mon-cell[data-kind=custom]');
  await card.getByText('Sampled on the server.').waitFor();
  assert.ok(await card.locator('.mon-card').evaluate(el => el.scrollWidth <= el.clientWidth+1 && el.scrollHeight <= el.clientHeight+1));
  await card.locator('.mon-pin').tap();
  await card.locator('.mon-pin[aria-pressed=true]').waitFor();
  await card.locator('.mon-name b').tap();
  const detail = page.locator('dialog.sheet-monitorDetail[open] .monitor-detail');
  await detail.getByText('Sampled on the server.').waitFor();
  assert.equal(await detail.locator('.mc-widget').count(),5);
  await detail.locator('.mon-pin[aria-pressed=true]').waitFor();
  assert.deepEqual(errors,[]);
});

test('iOS monitor overview pairs cards below 760px and separates pins from detail taps', {timeout:60000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const sample = s.app.monitors.page({ id:'server', manage:true });
  const item = (name:string, reading:NonNullable<(typeof sample.items)[number]['reading']>) => ({
    ...sample.items[0], id:reading.kind === 'host' ? 'host' : name, name, kind:reading.kind, reading, at:sample.now,
    provider: reading.kind === 'service' ? reading.provider : undefined,
  });
  const gpu = item('gpu-west-02', {kind:'gpu', sampledAt:sample.now, cards:[0,1,2,3].map(index => ({
    index, name:'GPU', totalMiB:131072, usedMiB:2560 + index * 30000, utilization:50,
    load:index ? 'busy' : 'idle', allocations:[],
  }))});
  const items = [
    item('Server', {kind:'host', cpu:100, memory:{total:100,available:53}, disk:{total:100,available:28}}),
    gpu,
    item('OneDrive', {kind:'service', provider:'onedrive', state:'verified', availableBytes:1014.2 * 2**30}),
    item('豆包搜索', {kind:'service', provider:'doubao-search', state:'verified', sharedIam:true,
      search:{month:'2026-12', requests:13, succeeded:12, averageMs:1700, cached:3, merged:1}}),
    item('GitHub', {kind:'service', provider:'github', state:'verified', githubLogin:'Demo-User'}),
    item('TikHub', {kind:'service', provider:'tikhub', state:'verified', account:{balance:1.081,freeCredit:0}}),
    item('豆包语音', {kind:'service', provider:'doubao', state:'verified', speechModel:'seed-asr-realtime-2.0',
      speechPack:{state:'verified',totalHours:20,usedHours:1.73,free:{totalHours:20,usedHours:1.73}},
      speechPlan:{month:'2026-12',checkedAt:sample.now,concurrency:50,payable:0,hourlyPrice:1},
      sharedIam:true, billing:{state:'verified',available:23.4}}),
  ];
  const phone = await phoneFixture(t,s);
  for (const [count, en] of [[1,false],[4,false],[5,false],[7,false],[7,true]] as const) {
    const search = items[3]?.reading;
    if (search?.kind === 'service') search.sharedIam = !en;
    s.app.monitors.page = () => ({ ...sample, items:items.slice(0,count) });
    const {page,shot,errors} = await phone(375,667,'inkrose',en,en ? 'en' : 'zh-CN');
    await page.locator('.mobile-tabs button').last().tap();
    await page.locator('.account-status').tap();
    const grid = page.locator('dialog[open] .mon-grid');
    await grid.locator('.mon-cell').nth(count-1).waitFor();
    const cards = await grid.evaluate(async el => {
      await Promise.all(el.closest('dialog')!.getAnimations().map(a => a.finished));
      const bounds = el.getBoundingClientRect();
      return Array.from(el.children, cell => {
        const box = cell.getBoundingClientRect();
        const pin = cell.querySelector('.mon-pin')!.getBoundingClientRect();
        return {
          width:box.width / bounds.width, ratio:box.width / box.height, top:box.top,
          pin:[pin.width,pin.height], gap:pin.left - cell.querySelector('.mon-name b')!.getBoundingClientRect().right,
          overflow:Array.from(cell.querySelectorAll('.mon-card, .mon-host > span, .mon-stats, .mon-stats b, .mon-free, .mon-time, .mon-time small, .mon-name b'))
            .filter(n => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1)
            .map(n => [n.textContent,n.clientWidth,n.scrollWidth,n.clientHeight,n.scrollHeight]),
        };
      });
    });
    assert.equal(cards.length, count);
    if (count >= 5) await grid.getByText('@Demo-User', {exact:true}).waitFor();
    if (count === 7) await grid.getByText(en ? '18h 16m left' : '余 18小时16分').waitFor();
    assert.ok(cards[0].ratio >= 3.5 && cards[0].ratio <= 4, JSON.stringify(cards));
    const metrics = await grid.locator('.mon-host > span').evaluateAll(nodes => nodes.map(n => {
      const [label,value,bar] = Array.from(n.children, child => child.getBoundingClientRect());
      return {width:n.clientWidth, top:value.top, inline:label.right <= value.left && label.bottom <= bar.top && value.bottom <= bar.top};
    }));
    assert.equal(metrics.length,3);
    assert.ok(metrics.every(m => m.inline && m.top === metrics[0].top && Math.abs(m.width - metrics[0].width) <= 1));
    for (const [i,c] of cards.entries()) {
      const wide = !i || (i === count-1 && count % 2 === 0);
      assert.equal(c.width > .99, wide);
      if (!wide) assert.ok(c.ratio >= 1.3 && c.ratio <= 1.5, JSON.stringify(c));
      if (i && i % 2 === 0) assert.equal(c.top,cards[i-1].top);
      assert.deepEqual(c.pin,[42,42]);
      assert.ok(!c.overflow.length && c.gap >= 4, JSON.stringify(c));
    }
    await shot('monitor-grid-' + count + (en ? '-en' : ''));
    if (count > 1) {
      if (process.env.BM_SCREENSHOTS) {
        await grid.evaluate(el => { el.parentElement!.scrollTop = el.parentElement!.scrollHeight; });
        await shot('monitor-grid-' + count + (en ? '-en' : '') + '-end');
        await grid.evaluate(el => { el.parentElement!.scrollTop = 0; });
      }
      const node = grid.locator('[data-kind=gpu]').first();
      assert.equal(await node.locator('.mon-free').innerText(), (en ? 'Free' : '空余') + ' 125.5 GiB');
      const pin = node.locator('.mon-pin');
      assert.match(await pin.getAttribute('aria-label') ?? '', en ? /Messages overview/ : /消息页速览/);
      await pin.tap({position:{x:3,y:39}});
      await node.locator('.mon-pin[aria-pressed=true]').waitFor();
      await page.locator('.toast').filter({hasText:en ? 'Messages overview' : '消息页速览'}).waitFor();
      await pin.tap({position:{x:39,y:3}});
      await node.locator('.mon-pin[aria-pressed=false]').waitFor();
      assert.ok(await grid.isVisible());
      const detail = count >= 5 ? grid.locator('.mon-card').filter({hasText: count === 7 ? (en ? 'Doubao Speech' : '豆包语音') : 'GitHub'}) : node;
      await detail.locator('.mon-name b').tap();
      await page.locator('dialog.sheet-monitorDetail[open]').waitFor();
      if (count === 5) await page.locator('.mon-service').getByText('@Demo-User').waitFor();
      if (count === 7) {
        const pack = page.locator('.mon-speech-pack');
        await pack.getByText(en ? '1h 44m used of 20 h' : '已用 1小时44分 / 共 20 小时').waitFor();
        assert.equal(await pack.locator('.mon-track i').evaluate(el => (el as HTMLElement).style.width), '91%');
        assert.ok(await pack.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.equal(await page.locator('.mon-service').getByText(/最近听写|Last dictation/).count(), 0);
        const billing = page.locator('.mon-billing');
        await billing.getByText('CNY ¥0.00').waitFor();
        const sheet = page.locator('dialog.sheet-monitorDetail[open] .monitor-detail');
        const balance = sheet.locator('.mon-account');
        assert.equal(await balance.count(), 1);
        assert.equal(await balance.textContent(), en ? 'Volcengine account balance CNY ¥23.40' : '共享火山账户余额 CNY ¥23.40');
        assert.ok(await billing.evaluate(el => el.scrollWidth <= el.clientWidth));
        const device = sheet.locator('section').filter({hasText: en ? 'Voice input on this device' : '本设备语音输入'});
        await device.getByText(en ? 'Sync Server key (direct)' : '配置 / 同步 Server 密钥（直连）').waitFor();
        assert.ok(await device.locator('.item-copy > *').evaluateAll(nodes =>
          nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
        await shot('monitor-billing-' + (en ? 'en' : 'zh'));
        await sheet.locator('.segments button').last().tap();
        await sheet.locator('.mon-billing').getByText('1.7 s').waitFor();
        assert.equal(await balance.count(), en ? 0 : 1);
        assert.equal(await pack.count(), 0);
        assert.equal(await device.count(), 0);
        await shot('monitor-search-' + (en ? 'en' : 'zh'));
        await sheet.locator('.segments button').first().tap();
        await pack.waitFor();
        await page.getByRole('button',{name:en ? 'Speech and Volcengine credentials' : '配置语音与火山引擎凭据'}).tap();
        const settings = page.locator('dialog[open] section').filter({hasText:en ? 'Volcengine · Speech pack' : '火山引擎 · 语音包与余额'});
        await settings.locator('select').selectOption('dedicated');
        await settings.getByText('Access Key ID',{exact:true}).scrollIntoViewIfNeeded();
        assert.equal(await settings.locator('input[type=password]').count(), 2);
        assert.ok(await settings.evaluate(el => el.scrollWidth <= el.clientWidth));
        await shot('monitor-iam-' + (en ? 'en' : 'zh'));
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // 760–809px still uses phone navigation, but the overview already uses desktop columns.
  for (const count of [3,4]) {
    s.app.monitors.page = () => ({ ...sample, items:items.slice(0,count) });
    const {page} = await phone(760,900,'inkrose',false);
    await page.locator('.mobile-tabs button').last().tap();
    await page.locator('.account-status').tap();
    const grid = page.locator('dialog[open] .mon-grid');
    await grid.locator('.mon-cell').nth(count-1).waitFor();
    assert.equal(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length),count);
    assert.equal(await grid.locator('.mon-pin').first().evaluate(el => getComputedStyle(el).width),'29px');
    await grid.getByRole('button',{name:'置顶到左栏 · gpu-west-02'}).waitFor();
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
    // All five reminders must still be in the future at insertion, even on
    // a busy runner. Wait for the real due time before sweeping as usual.
    const at = Date.now()+1500;
    const timers = ['核对表格', '整理报告', '核实时间', '检查合成帧边缘清晰度，记录异常帧编号。', '查看实验结果'].map((text,i) =>
      s.app.work.board.command({kind:'remind',id:'phoneTimer'+width+'t'+i,sessionId:project.sessionId,mode:'alert',text,at,
        ...(i===3 && {title:'合成帧边缘清晰度复核'})}));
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
    const header = page.locator('main .timer-alert-head').filter({hasText:'合成帧边缘清晰度复核'});
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('reminder');
    await pill.locator('button').first().tap();
    await page.locator('.timer-fold[aria-expanded=true]').waitFor();
    await page.locator('main .timer-alert').nth(4).waitFor();
    await shot('reminder-open');
    const who = page.locator('.phone-head .who');
    await who.click({button:'right'});
    await button('工作面板').tap();
    await panel.getByLabel('关闭右栏').waitFor();
    await settle();
    assert.ok(Math.abs((await panel.boundingBox())!.height - height * .618) < 1);
    await shot('bot');
    const work = panel.locator('.panel-body:visible');
    assert.ok(await swipe(work, 15, 120));
    await panel.waitFor({state:'hidden'});
    await who.tap();
    await button('全部工作与文件').tap();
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

test('iOS Bot rail uses one push for avatar and swipe, with isolated scrolling and a stable keyboard frame',
  {timeout:150000}, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const sid = s.cmd('home','project',{projectId:'study',name:'Work4',coordinatorName:'Alice',
    team:[{name:'Atlas',title:'研究助理'}]}).sessionId!;
  s.w.register('anna','Anna');
  s.w.register('iris','Iris');
  const workers = ['LitWatch','DataSync','FrameCheck','Runner','Temp','Archive', ...Array.from({length:10},(_,i)=>'Reader '+i)];
  for (const name of workers) s.cmd(sid,'worker',{name,title:'检查实验数据和显存使用情况'});
  s.cmd('anna','worker',{name:'Writer',title:'整理学习笔记'});
  const profile = s.l.profile.bind(s.l);
  s.l.profile = (...args) => {
    const m = profile(...args);
    if (m.name === 'Temp') return {...m,temporary:true,pinned:false};
    if (m.name === 'Archive') return {...m,archived:true};
    if (m.name === 'FrameCheck') return {...m,needsHuman:true,temporary:true};
    if (m.name === 'Runner') return {...m,busy:true};
    if (m.name === 'DataSync') return {...m,waitingForJob:true};
    return m;
  };
  for (let i=0;i<11;i++) s.w.board.command({kind:'remind',id:'rail'+i,sessionId:sid,mode:'alert',
    text:i===0?'汇报拼接实验阶段结果':i===1?'核对显存与任务队列':'阅读第 '+i+' 篇论文',at:Date.now()+3600000*(i+1)});
  s.w.board.command({kind:'routine',action:'create',id:'daily',sessionId:'anna',text:'汇总每日日志',mode:'alert',
    time:'09:00',timeZone:'Asia/Shanghai',weekdays:[1,2,3,4,5,6,7]});
  for (const id of [sid,'anna','iris']) {
    await s.chat(id,'今天的实验进度怎么样？');
    await until(() => s.replies(id).at(-1)?.status === 'complete');
  }
  const phone = await phoneFixture(t,s);
  for (const [width,height] of [[375,667],[430,932]]) for (const palette of ['berry','inkrose','mist']) {
    const dark = palette !== 'berry';
    const {page,shot,errors} = await phone(width,height,palette,dark);
    const rail = page.locator('.bot-rail'), log = page.locator('main .bubbles');
    const dim = page.locator('.bot-dim'), who = page.locator('.phone-head .who');
    const closed = async () => {
      await page.waitForFunction(() => !document.querySelector('[data-bot-rail]'));
      assert.ok(await rail.evaluate(el => el instanceof HTMLElement && el.inert && el.getAttribute('aria-hidden')==='true' &&
        getComputedStyle(el).visibility==='hidden' && el.getBoundingClientRect().left>=innerWidth-1));
    };
    const opened = () => page.waitForFunction(() => document.querySelector('[data-bot-rail=open]') &&
      !document.querySelector('.bot-rail')!.getAnimations().length);
    for (const name of ['Alice','Anna','Iris']) {
      await page.locator('.mobile-record').filter({hasText:name}).tap();
      await log.waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
      await closed();
      const input = page.locator('main #message');
      const detailed = name==='Alice' && palette==='berry';
      if (detailed) {
        await log.evaluate(el => {
          const pre = document.createElement('pre');
          pre.style.cssText='width:160px;overflow-x:auto;white-space:pre';
          pre.textContent='long line'.repeat(100);
          pre.className='rail-test';
          el.append(pre);
        });
        const pre = log.locator('.rail-test');
        assert.equal(await swipe(pre,-100,10,125),false);
        await pre.evaluate(el => { el.scrollLeft=50; });
        assert.equal(await swipe(pre,100,10),false);
        await pre.evaluate(el=>el.remove());
        await log.locator('.reply').last().tap();
        await input.fill('保留这份草稿');
        await keyboard(page,350);
        assert.equal(await swipe(input,-100,4,180),false);
        assert.equal(await swipe(log,12,105),false);
        assert.ok(await input.evaluate(el => document.activeElement===el));
      }
      if (name==='Alice') assert.ok(await swipe(log,-136,32,232));
      else await who.tap();
      await opened();
      const box = (await rail.boundingBox())!;
      assert.ok(Math.abs(box.width - width*.618034)<1 && Math.abs(box.height-height)<1, JSON.stringify(box));
      assert.ok(Math.abs((await page.locator('main').boundingBox())!.x+box.width)<1);
      const sections = rail.locator('section');
      assert.equal(await sections.count(),3);
      const [workers,timers] = [sections.first(),sections.last()];
      assert.equal(await sections.nth(1).locator('header > span').innerText(), '委派协作 · 0');
      await sections.nth(1).getByText('暂无委派协作').waitFor();
      if (detailed) {
        assert.ok(await input.evaluate(el=>document.activeElement!==el));
        const foot = rail.locator('.rail-foot');
        const before = await foot.boundingBox();
        await keyboard(page);
        assert.deepEqual(await foot.boundingBox(),before);
      }
      assert.equal(await workers.locator('.rail-card').count(),name==='Alice'?3:name==='Anna'?1:0);
      if (name==='Anna') await timers.getByText('汇总每日日志').waitFor();
      assert.equal(await timers.locator('.rail-card').count(),name==='Alice'?3:name==='Anna'?1:0);
      assert.equal(await rail.locator('.rail-more').count(),name==='Alice'?2:0);
      const scroll = rail.locator('.rail-scroll');
      assert.ok(await scroll.evaluate(el=>el instanceof HTMLElement && getComputedStyle(el).scrollbarWidth==='none' && el.clientWidth===el.offsetWidth));
      assert.ok(await page.locator('.stage,.bot-rail').evaluateAll(els=>els.every(el=>getComputedStyle(el).boxShadow==='none')));
      assert.equal(await dim.evaluate(el=>getComputedStyle(el).backdropFilter),'none');
      assert.equal(await dim.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, '+(dark?'0.5':'0.18')+')');
      assert.equal(await rail.locator('canvas').count(),0);
      await shot(palette+'-rail-'+name);
      if (name==='Alice') {
        assert.deepEqual(await workers.locator('.rail-card strong').allTextContents(),['FrameCheck','DataSync','Runner']);
        const toggle = workers.locator('.rail-toggle-group');
        await toggle.locator('svg').waitFor({state:'hidden'});
        const before = (await workers.locator('.rail-all').boundingBox())!;
        await workers.locator('.rail-more').tap();
        await toggle.locator('svg').waitFor();
        const arrow = (await toggle.locator('svg').boundingBox())!;
        assert.ok(Math.abs(arrow.x+arrow.width/2-box.x-box.width/2)<2);
        const caption = (await toggle.locator('span').boundingBox())!;
        assert.ok(caption.x+caption.width < arrow.x);
        const link = (await workers.locator('.rail-all').boundingBox())!;
        assert.ok(link.x > arrow.x+arrow.width && link.x+link.width <= box.x+box.width);
        assert.equal(await rail.locator('.rail-all').count(),3);
        assert.equal(link.x,before.x);
        assert.equal(await workers.locator('.rail-card').count(),10);
        await scroll.evaluate(el=>{el.scrollTop=360;});
        assert.ok(Math.abs((await scroll.boundingBox())!.y-(await workers.locator('header').boundingBox())!.y)<1);
        await shot(palette+'-rail-scroll');
        await toggle.tap();
        await page.waitForFunction(()=>document.querySelector('.rail-scroll')!.scrollTop<1);
        await timers.locator('.rail-more').tap();
        assert.equal(await timers.locator('.rail-card').count(),10);
        assert.equal(await timers.locator('.rail-more').innerText(),'');
        await timers.locator('.rail-more').tap();
        assert.equal(await timers.locator('.rail-card').count(),3);
        if (detailed) {
          const dialog = page.locator('dialog[open]');
          for (const [group,selector,count] of [[workers,'.item',14],[timers,'.schedule-row',11]] as const) {
            await group.locator('.rail-all').tap();
            await dialog.locator(selector).nth(count-1).waitFor();
            assert.equal(await dialog.locator(selector).count(),count);
            await dialog.getByRole('button',{name:'关闭窗口'}).tap();
            await dialog.waitFor({state:'hidden'});
            if (!(await page.locator('[data-bot-rail=open]').count())) await who.tap();
            await opened();
          }
        }
        assert.ok(await swipe(scroll,140,18,width-180));
      } else if (name==='Anna') {
        // The full-screen dimmer is a button, but must never shrink like a pressed control.
        await page.mouse.move(25,130);
        await page.mouse.down();
        const covered = await dim.evaluate(async el => {
          const start = performance.now();
          do {
            await new Promise(requestAnimationFrame);
            const box = el.getBoundingClientRect();
            if (box.top > 0 || box.bottom < innerHeight || box.left > 0 ||
                document.elementFromPoint(25,1) !== el || document.elementFromPoint(25,innerHeight-2) !== el)
              return false;
          } while (performance.now()-start < 180);
          return true;
        });
        await page.mouse.up();
        assert.ok(covered, 'pressed dimmer must cover both viewport edges');
      } else await dim.tap({position:{x:25,y:130}});
      await closed();
      if (detailed) {
        assert.equal(await input.inputValue(),'保留这份草稿');
        assert.ok(await input.evaluate(el=>document.activeElement!==el));
        await page.locator('main .draft-quotes .preface').waitFor();
        await input.focus();
        await keyboard(page,350);
        await who.tap();
        await opened();
        assert.ok(await input.evaluate(el=>document.activeElement!==el));
        await keyboard(page);
        await rail.locator('.rail-stars').tap();
        await page.locator('#work-panel .team-views').waitFor();
        assert.equal(await page.locator('#work-panel .tabs button').count(),6);
        await page.locator('#work-panel').getByRole('button',{name:'返回',exact:true}).tap();
        await page.locator('#work-panel').waitFor({state:'hidden'});
      }
      await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).tap();
      await page.locator('.mobile-home').waitFor();
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS manager chooses one Skill from the combined extension bundle', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-package-'));
  const s = await connected(t, Date.now, [], undefined, { extensions: { root, env: { HOME: root } } });
  t.after(async () => {
    await s.server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const phone = await phoneFixture(t, s);
  const { packed } = await import('../../server/src/extension-packages.ts');
  for (const [width, height] of [
    [375, 667],
    [393, 852],
  ] as const) {
    const { page, errors } = await phone(width, height, 'inkrose', width === 393);
    await page.locator('.mobile-tabs button').last().tap();
    await page.locator('.account-status').tap();
    await page.getByRole('button', { name: '服务连接', exact: true }).tap();
    await page.getByText('MCP 服务', { exact: true }).tap();
    const packages = page.locator('dialog[open] .extension-packages');
    await packages.locator(':scope > summary').tap();
    const name = 'bm-sample-' + width;
    const entry = packed({
      name,
      description: 'Demo',
      body: 'Sample.',
      keywords: [],
      requires: [],
      references: [],
      files: [],
      engines: ['codex'],
    });
    const bundle = { format: 'botmeld.extensions', version: 1, services: [], skills: [entry] };
    await packages
      .locator('input[type=file]')
      .setInputFiles({
        name: 'demo.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(bundle)),
      });
    await packages.getByText('Skill · ' + name).waitFor();
    assert.ok(await packages.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await packages.getByRole('button', { name: '导入并停用' }).tap();
    await until(() =>
      s.w.connections!.registry({ action: 'export' }).bundle!.skills.some((i) => i.data.name === name),
    );
    await page.close();
    const second = await phone(width, height, 'inkrose', width === 393);
    const settings = second.page;
    await settings.locator('.mobile-tabs button').last().tap();
    await settings.locator('.mobile-options').getByRole('button',{name:'设置',exact:true}).tap();
    await settings.getByText('自定义资源',{exact:true}).tap();
    const resources = settings.locator('dialog[open] .form').filter({hasText:'只迁移自定义内容'});
    await resources.getByText(new RegExp(name)).first().waitFor();
    await resources.locator('input[type=file]').setInputFiles({
      name:'demo.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(bundle)),
    });
    await resources.getByRole('button',{name:/导入所选/}).waitFor();
    assert.ok(await resources.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    assert.deepEqual(second.errors, []);
    await settings.close();
    assert.deepEqual(errors, []);

  }
});

test('ios captures the first frames before status and never sends a cancelled press', async t => {
  const browser = await webkit.launch();
  t.after(() => browser.close());
  await checkCapture(browser,'ios');
});

test('iOS schedule list separates cards, fills preview with history and batches only selected live plans', {timeout:65000}, async t => {
  const s = await connected(t);
  t.after(()=>s.server.close());
  const m = s.w.register('calendar','Calendar');
  const sessionId = m.sessionId;
  const board = s.w.board;
  const fire = Date.now()+300;
  const remind = (id:string,text:string,at:number) => board.command({kind:'remind',id,sessionId,text,mode:'alert',at});
  remind('pastA','已送达提醒',fire);
  remind('pastB','另一条已送达提醒',fire+1);
  await until(()=>Date.now()>fire+2);
  await s.app.sweep();
  const upcoming = remind('tuition','记得缴学费',Date.now()+3600000);
  const make = (id:string,text:string) => board.command({kind:'routine',action:'create',id,sessionId,
    mode:'alert',time:'20:00',timeZone:'Asia/Shanghai',weekdays:[3],text});
  make('weekly','每周检查本会话产物');
  await s.chat(sessionId,'日程');
  await until(()=>s.replies(sessionId).at(-1)?.status==='complete');
  const phone = await phoneFixture(t,s);
  const {page,shot,errors} = await phone(375,720,'berry',false);
  await page.locator('.mobile-record').filter({hasText:'Calendar'}).tap();
  const who = page.locator('.phone-head .who');
  const rail = page.locator('.bot-rail');
  const dialog = page.locator('dialog[open]');
  const show = async () => {
    if (!(await page.locator('[data-bot-rail=open]').count())) await who.tap();
    await page.locator('[data-bot-rail=open]').waitFor();
  };
  const button = (name:string)=>dialog.getByRole('button',{name,exact:true});
  const dismiss = async () => {await button('关闭窗口').tap();await dialog.waitFor({state:'hidden'});};
  await show();
  await rail.getByText('已完成',{exact:true}).waitFor();
  assert.equal(await rail.locator('.rail-timer').count(),3);
  assert.equal(await rail.locator('.rail-toggle-group').count(),0);
  await rail.getByText('记得缴学费').tap();
  await dialog.getByText('记得缴学费',{exact:true}).first().waitFor();
  assert.equal(await dialog.locator('.routine-card').filter({hasText:'每周检查'}).count(),0);
  await dismiss();
  await show();
  await rail.getByText('每周检查本会话产物').tap();
  await dialog.getByText('每周检查本会话产物',{exact:true}).first().waitFor();
  await button('编辑').waitFor();
  await dismiss();
  await show();
  await rail.getByRole('button',{name:'查看全部 · 定时任务'}).tap();
  const rows = dialog.locator('.schedule-row');
  await rows.nth(3).waitFor();
  assert.equal(await rows.count(),4);
  await page.waitForFunction(()=>!document.querySelector('dialog[open]')!.getAnimations({subtree:true})
    .some(a=>a.playState==='running' && a.effect?.getTiming().iterations!==Infinity));
  await shot('schedule-all');
  const filter = dialog.locator('select[aria-label="任务状态"]');
  await filter.selectOption('live');
  assert.equal(await rows.count(),2);
  await filter.selectOption('completed');
  assert.equal(await rows.count(),2);
  await filter.selectOption('all');
  const query = dialog.getByRole('searchbox');
  await query.fill('缴学费');
  assert.equal(await rows.count(),1);
  await query.fill('');
  await button('批量操作').tap();
  await button('全选匹配项').tap();
  await button('取消 2 项').waitFor();
  await button('暂停 1 项').tap();
  await rows.filter({hasText:'已暂停'}).waitFor();
  assert.equal(board.scheduled().find(r=>r.id===upcoming.reminderId)?.text,'记得缴学费');
  await filter.selectOption('paused');
  await button('全选匹配项').tap();
  await button('恢复 1 项').tap();
  await until(()=>s.w.desk(m.id).routines[0]?.status==='active');
  await page.waitForFunction(()=>!document.querySelector('.schedule-row'));
  await filter.selectOption('all');
  await button('全选匹配项').tap();
  await button('取消 2 项').tap();
  await button('返回').tap();
  assert.equal(s.w.desk(m.id).routines.length,1);
  await button('取消 2 项').tap();
  await button('取消 2 项').tap();
  await until(()=>!s.w.desk(m.id).routines.length && !board.scheduled().some(r=>r.id===upcoming.reminderId));
  await page.waitForFunction(()=>document.querySelectorAll('.schedule-row').length===2);
  assert.equal(await rows.locator('small').filter({hasText:'已完成'}).count(),2);
  assert.deepEqual(errors,[]);
  await page.close();
});

test('iOS fits all three rail groups without scrolling over the footer', {timeout:60000}, async t => {
  const s = await connected(t);
  t.after(()=>s.server.close());
  const bot = s.w.register('dense','Atlas');
  for (let i=0;i<5;i++) {
    s.cmd(bot.sessionId,'worker',{name:'Worker '+i,title:'核对实验的各项指标'});
    s.w.board.command({kind:'remind',id:'dense'+i,sessionId:bot.sessionId,at:Date.now()+3600000*(i+1),text:'核对显存与任务队列 '+i,mode:'alert'});
  }
  const desk = s.w.desk.bind(s.w);
  const other = s.w.register('other','Sophia');
  s.task(other.sessionId,'研究');
  const example = desk(other.id).current[0]!;
  s.w.desk = (...args) => {
    const view = desk(...args);
    if (view.botId===bot.id) view.current=Array.from({length:5},(_,i)=>({
      ...example,taskId:'delegate'+i,ownerId:other.id,related:true,status:i%2?'submitted':'waiting',updatedAt:i,
      backgroundJob:i%2?undefined:{status:'running',stopRequestedAt:1},
      executor:{id:'remote'+i,name:'Long worker name '+i},title:'跨项目任务进度 '+i,
    } as typeof view.current[number]));
    return view;
  };
  await s.chat(bot.sessionId,'状态');
  await until(()=>s.replies(bot.sessionId).at(-1)?.status==='complete');
  const phone = await phoneFixture(t,s);
  for (const withTopics of [false,true]) {
    if (withTopics) for (const title of [...Array.from({length:8},(_,i)=>'物料 '+i),'Q1 资料整理','年度复核','票据与回执']) {
      s.app.matters.request({sessionId:bot.sessionId,action:'create',title});
    }
    for (const [width,height] of [[375,667],[393,852]]) {
      const {page,shot,errors}=await phone(width,height,'inkrose',true);
      await page.locator('.mobile-record').filter({hasText:'Atlas'}).tap();
      await page.locator('.phone-head .who').tap();
      await page.locator('[data-bot-rail=open]').waitFor();
      const rail=page.locator('.rail-scroll');
      await rail.getByText('委派协作 · 5').waitFor();
      await page.waitForFunction(()=>!document.querySelector('.bot-rail')!.getAnimations().length);
      const sizes=await rail.evaluate(el=>({
        count:Array.from(el.querySelectorAll('section:not(.rail-topics)'),s=>s.querySelectorAll('.rail-card').length),
        available:el.clientHeight,total:el.scrollHeight, width:el.clientWidth,content:el.scrollWidth,
        overlap:Array.from(el.querySelectorAll('header')).some(h=>{
          const [caption,arrow,all]=['span','.rail-toggle-group > svg','.rail-all'].map(q=>h.querySelector(q)!.getBoundingClientRect());
          return caption.right>=arrow.left || arrow.right>=all.left;
        }),
      }));
      if (withTopics) {
        const topics=rail.locator('.rail-topic');
        assert.equal(await topics.count(),3);
        assert.ok((await topics.last().boundingBox())!.y<(await rail.locator('section:not(.rail-topics)').first().boundingBox())!.y);
      }
      await shot(withTopics?'topics-rail':'full-rail');
      assert.ok(sizes.total<=sizes.available && sizes.content===sizes.width && !sizes.overlap,JSON.stringify(sizes));
      assert.ok(sizes.count.every(n=>n>=2 && n<=3),JSON.stringify(sizes));
      if (height===852 && !withTopics) assert.deepEqual(sizes.count,[3,3,3]);
      if (withTopics) {
        const topics=rail.locator('.rail-topics');
        await topics.getByText('跟进事项 · 11',{exact:true}).waitFor();
        assert.equal(await topics.locator('header span svg').count(),0);
        assert.equal(await topics.locator('.rail-topic > svg:first-child circle').count(),3);
        await topics.locator('.rail-more').tap();
        assert.equal(await topics.locator('.rail-topic').count(),10);
        await topics.locator('.rail-toggle-group').tap();
        assert.equal(await topics.locator('.rail-topic').count(),3);
      }
      const delegation=rail.locator('section:not(.rail-topics)').nth(1);
      await delegation.locator('.rail-more').tap();
      assert.equal(await delegation.locator('.rail-card').count(),5);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }
  for (const platform of ['ios','android'] as const) {
    const launch = platform==='ios' ? phone : await phoneFixture(t,s,platform);
    const {page,shot,errors}=await launch(375,812,'inkrose',false,'en');
    await page.locator('.mobile-record').filter({hasText:'Atlas'}).tap();
    await page.locator('.phone-head .who').tap();
    await page.locator('[data-bot-rail=open]').waitFor();
    const group=page.locator('.rail-scroll section:not(.rail-topics)').nth(1);
    await group.getByText('Delegations · 5').waitFor();
    await page.waitForFunction(()=>!document.querySelector('.bot-rail')!.getAnimations().length);
    const badges=group.locator('.rail-state');
    const labels=await badges.allInnerTexts();
    assert.ok(labels.includes('Awaiting result') && labels.includes('Owner review'),JSON.stringify(labels));
    assert.ok(await badges.evaluateAll(els=>els.every(el=>{
      const row=el.parentElement!, title=row.querySelector('strong')!, text=el.querySelector('span')!;
      return title.clientWidth>=row.clientWidth*.40 && text.scrollWidth<=text.clientWidth+1 &&
        row.scrollWidth<=row.clientWidth+1;
    })));
    await shot('delegations-en-'+platform);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('iOS Worker workspace shares the Bot rail gesture and keeps archived notes readable', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t,s);
  const alice = s.cmd('alice','bot',{name:'Alice'});
  await s.chat(alice.sessionId,'Hello');
  await until(() => s.replies(alice.sessionId).at(-1)?.status === 'complete');
  const worker = s.cmd(alice.sessionId,'worker',{name:'Desk A'});
  s.app.notes.save({botId:worker.memberId,text:'First ledger',visibility:'scope'});
  const {page,errors} = await phone(375,667,'inkrose',true);
  const rail = page.locator('.bot-rail');
  const head = page.locator('.phone-head .who');
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await head.tap();
  await rail.getByText('全部工作与文件').tap();
  const full = page.locator('#work-panel');
  await full.getByRole('button',{name:'工作区',exact:true}).tap();
  await full.locator('.worker-workspace').waitFor();
  await full.getByRole('button',{name:'返回',exact:true}).tap();
  await full.waitFor({state:'hidden'});
  if (!(await page.locator('[data-bot-rail=open]').count())) await head.tap();
  await rail.locator('.rail-card').filter({hasText:'Desk A'}).tap();
  await head.filter({hasText:'Desk A'}).waitFor();
  await rail.waitFor({state:'hidden'});
  await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
  assert.ok(await swipe(page.locator('main.stage .bubbles'),-136,14,232));
  await page.locator('[data-bot-rail=open]').waitFor();
  const width = (await rail.boundingBox())!.width;
  assert.ok(Math.abs(width-375*0.618)<2);
  assert.doesNotMatch(await rail.innerText(),/委派协作|定时任务/);
  await rail.getByRole('button',{name:'查看全部 · 跟进事项',exact:true}).tap();
  const topics = page.getByRole('dialog',{name:'跟进事项',exact:true});
  await topics.getByRole('button',{name:'新建事项'}).tap();
  await topics.getByLabel('事项名称').fill('Worker ledger');
  await topics.getByRole('button',{name:'保存',exact:true}).tap();
  await topics.waitFor({state:'hidden'});
  const bar = page.locator('main .matter-bar');
  await bar.getByText('Worker ledger').waitFor();
  await bar.getByRole('button',{name:'返回完整对话'}).tap();
  await bar.waitFor({state:'detached'});
  await head.tap();
  await rail.locator('.rail-topic').getByText('Worker ledger').waitFor();
  await rail.getByText('工作资料').tap();
  const panel = page.locator('#work-panel');
  await panel.locator('.worker-workspace').waitFor();
  await panel.getByRole('button',{name:'返回',exact:true}).tap();
  await panel.waitFor({state:'hidden'});
  await s.app.command({id:'archive',sessionId:worker.sessionId,kind:'archive'});
  await page.reload();
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await head.tap();
  await rail.getByText('全部工作与文件').tap();
  await panel.getByRole('button',{name:'Worker',exact:true}).tap();
  await panel.locator('.member-drawer summary').filter({hasText:'已归档'}).tap();
  await panel.locator('.seat').filter({hasText:'Desk A'}).locator('button').first().tap();
  await head.filter({hasText:'Desk A'}).waitFor();
  await head.tap();
  await rail.getByText('成员记忆').tap();
  const notes = page.locator('.notes:visible');
  await notes.locator('.member-note summary').tap();
  await notes.getByText('此助手和直属 Worker 可检索',{exact:true}).waitFor();
  assert.match(await notes.innerText(),/First ledger/);
  assert.ok(s.state(worker.sessionId)?.archived);
  await page.locator('dialog[open]').getByRole('button',{name:'关闭窗口'}).tap();
  await head.tap();
  await rail.getByRole('button',{name:'唤醒 Worker'}).tap();
  await until(() => !s.state(worker.sessionId)?.archived);
  await rail.locator('.rail-stars').tap();
  await head.filter({hasText:'Alice'}).waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
});

// Static friction depends on acceleration. Driving a fixed distance per
// *real* paint turns a missed CI frame into a sudden flick. Step just the
// controlled drag at 16 ms; keep the rapid gestures on the live clock.
async function gripFrames<T>(page:Page,frames:number,exercise:()=>Promise<T>){
  const start=Date.now();
  await page.clock.install({time:start});
  await page.clock.pauseAt(start+1500);
  try {
    const result=exercise();
    await page.locator('.workspace[data-drag="page"]').waitFor({state:'attached'});
    await page.clock.runFor(frames*16);
    return result;
  } finally {
    await page.clock.resume();
  }
}

test('phone pet tracks a slow swipe within one pixel', {timeout:45000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(375,667,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  await pet.waitFor();
  // Sample both the rendered position and the deck. A second CSS transition
  // on a button must not leave the sprite behind its collision effects.
  const offsets=await gripFrames(page,78,()=>pet.evaluate(async el=>{
    const home=el.closest<HTMLElement>('.mobile-home')!;
    const deck=home.querySelector<HTMLElement>('.mobile-deck')!;
    const shell=home.closest<HTMLElement>('.workspace')!;
    const frame=()=>new Promise(requestAnimationFrame);
    shell.dataset.drag='page';
    const result:number[]=[];
    for(let i=0;i<=64;i++){
      deck.style.setProperty('--swipe',String(-.11*(1-Math.cos(i*Math.PI/32))));
      await frame();
      result.push(el.getBoundingClientRect().left-deck.getBoundingClientRect().left);
    }
    deck.style.removeProperty('--swipe');
    delete shell.dataset.drag;
    return result;
  }));
  assert.ok(Math.max(...offsets)-Math.min(...offsets)<1,JSON.stringify(offsets));
  assert.deepEqual(errors,[]);
  await page.close();
});

test('phone pet releases interrupted touches while home refresh is pending', {timeout:45000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(402,874,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  await page.locator('.pocket-touch[style]').waitFor();
  // Hold a real pull-to-refresh request open throughout the drag.
  await page.evaluate(()=>{
    const w=window as any;
    const respond=w.respond;
    const gate=new Promise<void>(resolve=>{w.finishPull=resolve});
    w.respond=async (args:any)=>{
      if(args.path==='workspace') await gate;
      return respond(args);
    };
  });
  await swipe(page.locator('.mobile-page[data-view="messages"] > .scroll'),0,170);
  const busy=page.locator('.mobile-page[data-pull="busy"]');
  await busy.waitFor();
  const pull=()=>pet.evaluate(el=>{
    const r=el.getBoundingClientRect();
    // Synthetic touches have no native capture. Replay the missing terminal
    // pointer event without changing how a normal captured drag is handled.
    const pointer=(type:string,y:number)=>el.dispatchEvent(new PointerEvent(type,{
      bubbles:true, pointerId:17,pointerType:'touch',isPrimary:true,button:0,buttons:1,
      clientX:r.x+21,clientY:r.y+y,
    }));
    el.setPointerCapture=()=>{};
    try{pointer('pointerdown',21);pointer('pointermove',185)}
    finally{Reflect.deleteProperty(el,'setPointerCapture')}
  });
  const released=async()=>{
    await page.locator('.pocket-touch:not([data-held])').waitFor({timeout:1800});
    // The spring crosses zero before it comes to rest at 400 ms.
    await page.waitForTimeout(420);
    await page.locator('.pocket-touch:not([data-pulled]):not([data-squeeze])').waitFor({timeout:1800});
    assert.equal(await pet.locator('.pet-tether').isVisible(),false);
    assert.equal(await pet.locator('.pocket-heart').evaluate(el=>el.getAnimations().length),0);
  };
  await pull();
  await page.locator('.pocket-touch[data-held][data-pulled]').waitFor();
  await page.evaluate(()=>document.body.dispatchEvent(new PointerEvent('pointercancel',{pointerId:18,bubbles:true})));
  await page.evaluate(async()=>{
    const e=new Event('touchend',{bubbles:true});
    Object.defineProperty(e,'touches',{value:[{}]});
    window.dispatchEvent(e);
    await new Promise(requestAnimationFrame);
  });
  assert.ok(await pet.evaluate(el=>el.hasAttribute('data-held')));
  await page.evaluate(()=>document.body.dispatchEvent(new PointerEvent('pointercancel',{pointerId:17,bubbles:true})));
  await released();
  for(const type of ['touchend','touchcancel','blur']){
    await pull();
    await page.locator('.pocket-touch[data-held][data-pulled]').waitFor();
    await page.evaluate(type=>{
      const e=new Event(type,{bubbles:true});
      Object.defineProperty(e,'touches',{value:[]});
      window.dispatchEvent(e);
    },type);
    await released();
  }
  assert.equal(await busy.count(),1);
  await page.evaluate(()=>(window as any).finishPull());
  await busy.waitFor({state:'detached'});
  await pull();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('test-activity',{detail:false})));
  await released();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('test-activity',{detail:true})));
  await page.locator('.pocket-touch:enabled').waitFor();
  assert.deepEqual(errors,[]);
});

test('phone pet stretches from the original grab, reverses and springs away after a hold', {timeout:45000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(375,667,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  const body=pet.locator('.pet-body');
  await pet.waitFor();
  const start=(await pet.boundingBox())!;
  const x=start.x+21,y=start.y+21;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(10,y+165,{steps:40});
  await page.waitForFunction(y=>document.querySelector('.pocket-touch .pet-body')!.getBoundingClientRect().top>y+25,y);
  const left=(await pet.boundingBox())!;
  assert.ok((await body.boundingBox())!.x < left.x-20);
  await page.mouse.move(x,y,{steps:8});
  await page.locator('.pocket-touch[data-held]:not([data-pulled])').waitFor();
  assert.ok(Math.abs((await pet.boundingBox())!.x-start.x)<1);
  await page.mouse.move(370,y,{steps:12});
  await page.waitForTimeout(150);
  const right=(await pet.boundingBox())!;
  assert.ok((await body.boundingBox())!.x>right.x+20);
  await page.mouse.up();
  await page.waitForFunction(x=>document.querySelector('.pocket-touch')!.getBoundingClientRect().x<x-10,right.x);
  await page.locator('.pocket-touch:not([data-pulled]):not([data-held])').waitFor();
  assert.equal(await pet.locator('.pocket-heart').evaluate(el=>el.getAnimations().length),0);
  assert.deepEqual(errors,[]);
  await page.close();
});

test('phone pet follows home tabs, respects settings and stays behind sheets and out of chats', {timeout:45000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const a=s.cmd('alice','bot',{name:'Alice'});
  await s.chat(a.sessionId,'Hello');
  await until(()=>s.replies(a.sessionId).at(-1)?.status==='complete');
  const {page,shot,errors}=await phone(375,667,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  const tabs=page.locator('.mobile-tabs button');
  await pet.waitFor();
  const size=()=>pet.locator('.pet-body').evaluate(el=>Math.round(parseFloat(el.style.width)*82/108));
  assert.equal(await size(),22);
  await shot('pet-home');
  await pet.tap();
  const heart=pet.locator('.pocket-heart');
  // Headless WebKit can skip animation frames throughout the 820 ms flash.
  // Sample computed opacity independently of requestAnimationFrame.
  await page.waitForFunction(
    () => Number(getComputedStyle(document.querySelector('.pocket-heart')!).opacity) > .7,
    undefined,
    { polling: 16 },
  );
  await shot('pet-heart');
  await page.waitForFunction(()=>!document.querySelector('.pocket-heart')!.getAnimations().length);
  assert.equal(await heart.evaluate(el=>getComputedStyle(el).opacity),'0');
  await tabs.nth(1).tap();
  await page.waitForFunction(()=>document.querySelector('.mobile-home')?.getAttribute('data-page')==='projects');
  await tabs.last().tap();
  await page.locator('.mobile-options').getByRole('button',{name:'设置',exact:true}).tap();
  assert.ok(await pet.isDisabled());
  const sheet=page.locator('dialog[open]').last();
  await sheet.getByRole('button',{name:'大号',exact:true}).tap();
  await sheet.getByRole('switch',{name:'重力感应'}).uncheck();
  await sheet.getByRole('button',{name:'关闭窗口'}).tap();
  assert.equal(await size(),30);
  await page.reload();
  await pet.waitFor();
  assert.equal(await size(),30);
  await tabs.first().tap();
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await pet.waitFor({state:'hidden'});
  assert.ok(await pet.isDisabled());
  assert.equal(await page.getByRole('button',{name:'顶栏陪伴小宠'}).count(),0);
  assert.equal(await pet.locator('.pet-body').isVisible(),false);
  assert.deepEqual(errors,[]);
  await page.close();
});

test('iOS reopens the same chat at the bottom or the saved reading position', async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const alice=s.cmd('alice','bot',{name:'Alice'});
  await s.chat(alice.sessionId,'Hello');
  await until(()=>s.replies(alice.sessionId).at(-1)?.status==='complete');
  const {page,errors}=await phone(375,667,'inkrose',true);
  const contact=page.locator('.mobile-record').filter({hasText:'Alice'});
  await contact.tap();
  await page.locator('main .message.mine').first().waitFor();
  await checkReturn(page,contact);
  assert.deepEqual(errors,[]);
});

test('phone pet starts native gravity on cold launch and travels with home on back and cancellation', async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const alice=s.cmd('alice','bot',{name:'Alice'});
  await s.chat(alice.sessionId,'Hello');
  await until(()=>s.replies(alice.sessionId).at(-1)?.status==='complete');
  const {page,errors}=await phone(375,667,'inkrose',false,'zh-CN',true);
  const pet=page.locator('.pocket-touch');
  const motion=(on:boolean)=>page.waitForFunction(active=>document.documentElement.dataset.motion===String(active),on);
  const settle=()=>page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  await pet.waitFor();
  await motion(true);
  const x=(await pet.boundingBox())!.x;
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('test-gravity',{detail:{x:-.65,y:.7}})));
  await page.waitForFunction(x=>document.querySelector('.pocket-touch')!.getBoundingClientRect().x<x-6,x);
  await page.evaluate(()=>document.dispatchEvent(new Event('pause')));
  await motion(false);
  await page.evaluate(()=>document.dispatchEvent(new Event('resume')));
  await motion(true);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await page.locator('.phone-head').waitFor();
  await motion(false);
  await settle();
  assert.ok(await pet.isHidden());
  const log=page.locator('main .bubbles');
  const touch=(type:string,x:number)=>log.evaluate((el,{type,x})=>{
    const event=new Event(type,{bubbles:true,cancelable:true});
    Object.defineProperty(event,'touches',{value:[{clientX:x,clientY:235}]});
    el.dispatchEvent(event);
  },{type,x});
  await touch('touchstart',15);
  await touch('touchmove',285);
  const offset=async()=>pet.evaluate(el=>{
    const home=el.closest('.home-layer')!.getBoundingClientRect(), r=el.getBoundingClientRect();
    const chat=document.querySelector('main.stage')!.getBoundingClientRect();
    return {x:r.left-home.left,visible:r.left>=0 && r.right<chat.left && getComputedStyle(el).visibility==='visible'};
  });
  const drag=await offset();
  assert.ok(drag.visible && await pet.isDisabled(),JSON.stringify(drag));
  await touch('touchcancel',285);
  await settle();
  assert.ok(await pet.isHidden());
  await motion(false);
  await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).evaluate(el=>{
    (el as HTMLButtonElement).click();
    for(const el of document.querySelectorAll('main.stage,.home-layer,.chat-shade'))
      for(const a of el.getAnimations()){a.pause();a.currentTime=140;}
  });
  const returning=await offset();
  assert.ok(returning.visible && Math.abs(returning.x-drag.x)<1,JSON.stringify(returning));
  await page.evaluate(()=>{
    for(const el of document.querySelectorAll('main.stage,.home-layer,.chat-shade'))
      for(const a of el.getAnimations())a.play();
  });
  await motion(true);
  await settle();
  assert.ok(await pet.isEnabled());
  assert.ok(Math.abs((await offset()).x-drag.x)<1);
  assert.deepEqual(errors,[]);
});

test('iOS topic selection from the Bot rail filters the live thread and restores the draft', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const phone = await phoneFixture(t,s);
  const alice = s.cmd('alice','bot',{name:'Alice'});
  await s.chat(alice.sessionId,'First report');
  await until(() => s.replies(alice.sessionId).at(-1)?.status === 'complete');
  s.app.matters.request({sessionId:alice.sessionId,action:'create',title:'Second report'});
  const {page,errors} = await phone(375,667,'inkrose',true);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  const input = page.locator('main #message');
  assert.equal(await input.getAttribute('placeholder'),'发消息…');
  await input.fill('Keep this draft');
  await page.locator('.phone-head .who').tap();
  const rail = page.locator('.bot-rail');
  const topics = rail.getByRole('button',{name:'查看全部 · 跟进事项',exact:true});
  await rail.locator('.rail-topic').getByText('Second report').waitFor();
  await topics.tap();
  const panel = page.getByRole('dialog',{name:'跟进事项',exact:true});
  await panel.locator('.matter-list').waitFor();
  assert.equal(await panel.getAttribute('data-tier'),'lg');
  assert.ok(await page.locator('#work-panel').isHidden());
  await panel.getByRole('button',{name:'已归档',exact:true}).tap();
  await panel.getByText('没有匹配的事项').waitFor();
  await panel.getByRole('button',{name:'跟进中',exact:true}).tap();
  await panel.locator('.matter-row .item').filter({hasText:'Second report'}).tap();
  await panel.waitFor({state:'hidden'});
  await rail.waitFor({state:'hidden'});
  const bar = page.locator('main .matter-bar');
  await bar.getByText('Second report').waitFor();
  assert.equal(await input.getAttribute('placeholder'),'在「Second report」中续聊…');
  await page.locator('main').getByText('暂无关联消息').waitFor();
  assert.equal(await input.inputValue(),'Keep this draft');
  assert.equal(await page.locator('main .bubble').count(),0);
  async function checkBar() {
    await page.waitForFunction(()=>Math.abs(document.querySelector('.phone-head .who .avatar')!.getBoundingClientRect().width-30)<1);
    const metrics=await bar.evaluate(async el=>{
      const head=document.querySelector('.phone-head')!;
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(head.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).map(a=>a.finished));
      const top=el.getBoundingClientRect().top;
      return {gap:top-head.getBoundingClientRect().bottom,clear:top>=head.querySelector('.who')!.getBoundingClientRect().bottom-1,
        fits:el.scrollWidth<=el.clientWidth+1};
    });
    assert.ok(metrics.clear && metrics.fits && metrics.gap>=0 && metrics.gap<=8,JSON.stringify(metrics));
  }
  await checkBar();
  await input.focus();
  await checkBar();
  await input.blur();
  await checkBar();
  await bar.getByRole('button',{name:'返回完整对话'}).tap();
  await page.waitForFunction(()=>Math.abs(document.querySelector('.phone-head .who .avatar')!.getBoundingClientRect().width-44)<1);
  assert.equal(await input.getAttribute('placeholder'),'发消息…');
  await page.locator('main .message.mine .bubble').filter({hasText:'First report'}).waitFor();
  await page.locator('main .message.theirs .bubble').filter({hasText:'First report'}).waitFor();
  await page.locator('.phone-head .who').tap();
  const mid=await rail.locator('.rail-topic').filter({hasText:'Second report'}).evaluate(async el=>{
    const stage=document.querySelector('main.stage')!;
    await Promise.allSettled(stage.getAnimations().map(a=>a.finished));
    const left=stage.getBoundingClientRect().left;
    (el as HTMLButtonElement).click();
    const slide=stage.getAnimations()[0];
    slide.pause();
    slide.currentTime=55;
    await new Promise(requestAnimationFrame);
    const x=stage.getBoundingClientRect().left;
    const filtered=!!stage.querySelector('.matter-bar');
    slide.play();
    return {left,x,filtered};
  });
  assert.ok(mid.left<mid.x && mid.x<0 && !mid.filtered,JSON.stringify(mid));
  await bar.getByText('Second report').waitFor();
  await rail.waitFor({state:'hidden'});
  await panel.waitFor({state:'hidden'});
  const target=page.locator('.topic-target');
  await target.getByText('跟进 · Second report').waitFor();
  await target.getByRole('button',{name:'回主会话'}).tap();
  await target.waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'Keep this draft');
  await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).tap();
  await page.locator('[data-phone-view=home]').waitFor();
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await input.waitFor();
  assert.equal(await input.getAttribute('placeholder'),'发消息…');
  assert.equal(await bar.count(),0);
  assert.deepEqual(errors,[]);
});

test('phone pet survives a held edge, reversal, rapid page changes and gravity', {timeout:60000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(375,667,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  await pet.waitFor();
  const contact=await gripFrames(page,330,()=>pet.evaluate(async el=>{
    const home=el.closest<HTMLElement>('.mobile-home')!;
    const deck=home.querySelector<HTMLElement>('.mobile-deck')!;
    const shell=home.closest<HTMLElement>('.workspace')!;
    const frame=()=>new Promise(requestAnimationFrame);
    const center=()=>el.getBoundingClientRect().left+21;
    const slot=()=>home.querySelector('.mobile-page:not([inert]) > header > .fill')!.getBoundingClientRect();
    const drag=async (px:number)=>{
      deck.style.setProperty('--swipe',String(px/home.clientWidth));
      await frame(); await frame(); await frame();
      return center();
    };
    shell.dataset.drag='page';
    await frame(); await frame();
    const edge=11;
    const limit=slot().right-21;
    // Approach gently. A one-frame jump into a four-pixel gap should
    // rebound and need not be on the glass at the third frame.
    const distance=center()-edge;
    for(let i=1;i<=96;i++){
      const px=-distance*.5*(1-Math.cos(i*Math.PI/96));
      deck.style.setProperty('--swipe',String(px/home.clientWidth));
      await frame();
    }
    for(let px=distance;px<limit-edge-4;px+=.5){
      deck.style.setProperty('--swipe',String(-px/home.clientWidth));
      await frame();
    }
    const pinned=await drag(-(limit-edge-4));
    const held=await drag(-(limit-edge));
    const pinched=await drag(-(limit-edge+6));
    // Ease off the pressure, then reverse within the static traction limit.
    await drag(-(limit-edge));
    for(let i=1;i<=80;i++){
      const px=-(limit-edge)*.5*(1+Math.cos(i*Math.PI/80));
      deck.style.setProperty('--swipe',String(px/home.clientWidth));
      await frame();
    }
    const released=await drag(0);
    deck.style.removeProperty('--swipe');
    delete shell.dataset.drag;
    return {pinned,held,pinched,released,limit};
  }));
  const exercise=await pet.evaluate(async el=>{
    const home=el.closest<HTMLElement>('.mobile-home')!;
    const tabs=home.querySelectorAll<HTMLButtonElement>('.mobile-tabs button');
    const frame=()=>new Promise(requestAnimationFrame);
    const center=()=>el.getBoundingClientRect().left+21;
    const slot=()=>home.querySelector('.mobile-page:not([inert]) > header > .fill')!.getBoundingClientRect();
    const tilt=(beta:number,gamma:number)=>window.dispatchEvent(Object.assign(new Event('deviceorientation'),{beta,gamma}));
    let escaped=0;
    for(let i=0;i<72;i++){
      tilt((i*17)%180-90,i%2?75:-68);
      tabs[[1,0,2,1,2,0][i%6]!]!.click();
      const list=home.querySelector<HTMLElement>('.mobile-page:not([inert]) > .scroll')!;
      list.scrollTop=i%2?list.scrollHeight:0;
      for(let j=0;j<1+i%7;j++){
        await frame();
        const x=center();
        if(!Number.isFinite(x)||x<7||x>innerWidth-7||el.hasAttribute('hidden'))escaped++;
      }
    }
    tilt(0,0);
    await new Promise(resolve=>setTimeout(resolve,1200));
    const final=center(),bounds=slot();
    return {escaped,final,left:bounds.left,right:bounds.right};
  });
  assert.ok(Math.abs(contact.pinned-11)<1 && Math.abs(contact.held-11)<1, JSON.stringify(contact));
  assert.ok(contact.pinched<contact.held && contact.pinched>7,JSON.stringify(contact));
  assert.ok(Math.abs(contact.released-contact.limit)<1,JSON.stringify(contact));
  assert.equal(exercise.escaped,0);
  assert.ok(exercise.final>=exercise.left && exercise.final<=exercise.right,JSON.stringify(exercise));
  assert.equal(await pet.evaluate(el=>getComputedStyle(el).pointerEvents),'auto');
  await pet.tap();
  await page.waitForFunction(()=>!!document.querySelector('.pocket-heart')!.getAnimations().length);
  assert.deepEqual(errors,[]);
  await page.close();
});

test('phone pet reattaches to each landing page without waiting for pointerup', {timeout:45000}, async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const {page,errors}=await phone(375,667,'inkrose',false);
  const pet=page.locator('.pocket-touch');
  await pet.waitFor();
  const trace=await pet.evaluate(async el=>{
    const home=el.closest<HTMLElement>('.mobile-home')!;
    const deck=home.querySelector<HTMLElement>('.mobile-deck')!;
    const shell=home.closest<HTMLElement>('.workspace')!;
    const frame=()=>new Promise(requestAnimationFrame);
    const move=async(dx:number)=>{
      deck.style.setProperty('--swipe',String(dx/home.clientWidth));
      await frame(); await frame(); await frame();
      return el.getBoundingClientRect().left+21;
    };
    const settle=async()=>{
      let last=NaN,still=0;
      const deadline=performance.now()+5500;
      while(performance.now()<deadline){
        await frame();
        const x=el.getBoundingClientRect().left;
        still=last===x ? still+1 : 0;
        if(still>=10)return;
        last=x;
      }
      throw Error('pet never settled in the new slot');
    };
    const glide=async(from:number,to:number)=>{
      for(let i=1;i<=36;i++){
        const dx=from+(to-from)*.5*(1-Math.cos(i*Math.PI/36));
        deck.style.setProperty('--swipe',String(dx/home.clientWidth));
        await frame();
      }
      return move(to);
    };
    await frame(); await frame();
    shell.dataset.drag='projects';
    const result=[];
    for(let i=0;i<2;i++){
      await move(-362);
      await settle();
      const first=await move(-362);
      const next=await glide(-362,-310);
      result.push([first,next]);
      for(let j=0;j<3;j++) {await move(-180);await move(-325);}
      await move(-12);
      await settle();
      const back=await move(-12);
      const again=await glide(-12,-62);
      result.push([back,again]);
    }
    await move(0);
    deck.style.removeProperty('--swipe');
    delete shell.dataset.drag;
    return result;
  });
  for (const [i,row] of trace.entries()){
    const delta=row[1]!-row[0]!;
    assert.ok(Math.abs(delta-(i%2===0?52:-50))<8,JSON.stringify(trace));
  }
  assert.deepEqual(errors,[]);
  await page.close();
});

test('iOS project topics start off, open inside Work and keep replies out of the shared board',async t=>{
  const s=await connected(t);
  t.after(()=>s.server.close());
  const phone=await phoneFixture(t,s);
  const sid=s.cmd('home','project',{projectId:'study',name:'Team',coordinatorName:'Alice'}).sessionId!;
  await s.chat(sid,'Initial question');
  await until(()=>s.replies(sid).at(-1)?.status==='complete');
  const {page,errors}=await phone(375,667,'inkrose',true);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).tap();
  await page.locator('main .scope').tap();
  await page.locator('main .scope[aria-pressed=true]').waitFor();
  await page.locator('.phone-head .who').tap();
  const rail=page.locator('.bot-rail');
  await rail.getByText('未开启跟进').waitFor();
  await rail.getByText('全部工作与文件').tap();
  const panel=page.locator('#work-panel');
  const block=panel.locator('.work-matters');
  await block.getByRole('button',{name:'查看全部'}).tap();
  assert.equal(await panel.locator('.tabs [aria-pressed=true]').innerText(),'工作');
  assert.equal(await panel.locator('.tabs').getByText('事项').count(),0);
  const tracking=block.getByRole('switch',{name:'自动跟进事项'});
  assert.ok(!await tracking.isChecked());
  await tracking.tap();
  await block.getByRole('button',{name:'新建事项'}).tap();
  await block.getByLabel('事项名称').fill('Private follow-up');
  await block.getByRole('button',{name:'保存'}).tap();
  await page.locator('main .matter-bar').getByText('Private follow-up').waitFor();
  assert.equal(await page.locator('main #message').getAttribute('placeholder'),'在「Private follow-up」中续聊…');
  assert.equal(await page.locator('main .scope').count(),0);
  await page.locator('main #message').fill('Follow-up question');
  await page.locator('main .send').tap();
  await until(()=>s.app.matters.request({action:'list',sessionId:sid}).items[0]?.count===2);
  await page.getByRole('button',{name:'返回完整对话'}).tap();
  await page.locator('main .scope[aria-pressed=true]').waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
});

test('mobile visual packs catch up after sleep, acknowledge and preserve local palette choice', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('anna','Anna');
  await s.chat('anna','hello');
  await until(() => s.replies('anna').at(-1)?.status === 'complete');
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(375,667,'inkrose',false);
  const button = (name: string) => page.getByRole('button',{name,exact:true});
  await button('我的').tap();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity', {detail:false})));
  try {
    publishVisuals(s.store, [...builtinOverrides().filter(p => p.type === 'theme'), ...sampleVisuals]);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-activity', {detail:true})));
    await button('浅海').waitFor();
    assert.equal(await page.evaluate(() => document.body.className), 'pal-inkrose light');
    assert.equal(await button('海inkrose').getAttribute('aria-pressed'),'true');
    assert.equal(await page.evaluate(()=>document.body.style.getPropertyValue('--bm-paper')),'#F9FFFF');
    await button('浅海').tap();
    await page.waitForFunction(() => document.body.style.getPropertyValue('--bm-paper') === '#F9FFFF');
    await page.locator('.palette-mode:visible').getByRole('button',{name:'深色'}).tap();
    await page.waitForFunction(() => document.body.style.getPropertyValue('--bm-paper') === '#122527');
    await until(() => s.store.db.prepare("SELECT 1 FROM meta WHERE key LIKE 'visual_receipt:%' AND value=(SELECT value FROM meta WHERE key='visual_revision')").get());
    await page.reload();
    await page.waitForFunction(() => document.body.style.getPropertyValue('--bm-paper') === '#F9FFFF');
    await page.locator('.mobile-record').filter({hasText:'Anna'}).first().tap();
    await button('更多会话操作').tap();
    await button('成员设置').tap();
    await button('形象工坊').tap();
    const sheet = page.locator('.sheet-petStudio[open]');
    await sheet.getByRole('button',{name:'晴空',exact:true}).tap();
    assert.equal(await sheet.getByLabel('外形').inputValue(),'pack-cloud');
    assert.equal(await sheet.getByLabel('配饰').inputValue(),'pack-gem');
    const img=sheet.locator('.pet-stage img');
    await img.evaluate((i:HTMLImageElement)=>i.decode());
    assert.match(decodeURIComponent((await img.getAttribute('src'))!), /ghostFloat 3280ms/);
    await sheet.getByRole('button',{name:'待回复',exact:true}).tap();
    const asking = decodeURIComponent((await img.getAttribute('src'))!);
    assert.match(asking,/pet-asking/);
    assert.match(asking,/url\(#mouth\)/);
    assert.deepEqual(errors,[]);
  } finally { publishVisuals(s.store, []); }
});

for (const platform of ['ios','android'] as const) {
  test(platform+' board incident notes stay within the panel on narrow screens', {timeout:60000}, async t => {
    const s = await connected(t);
    t.after(() => s.server.close());
    const { sessionId } = s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
    const board = s.app.work.board;
    const incident = board.incidents.open('work','example','检查任务输出目录 '+ 'a'.repeat(64),s.l.actor(sessionId)!.id,[]);
    const note = '核对运行记录和结果目录。'.repeat(8) + 'results/' + 'x'.repeat(96) + '.sh';
    board.command({sessionId, id:'take', kind:'incident',action:'claim',eventId:incident.id, version:incident.version,note});
    const phone = await phoneFixture(t,s,platform);
    for (const width of [360,320,393]) {
      const {page,errors} = await phone(width,750,'inkrose',false);
      await page.getByRole('button',{name:'项目',exact:true}).tap();
      await page.locator('.project-card').tap();
      await page.locator('.panel-head .tabs').getByText('共享板',{exact:true}).tap();
      await page.getByRole('button',{name:'事件处理',exact:true}).tap();
      const panel = page.locator('.board-manage');
      const summary = panel.locator('summary');
      await summary.getByText(note,{exact:true}).waitFor();
      for (const open of [false,true]) {
        if (open) {
          await summary.tap();
          await panel.locator('.board-log').getByText(note,{exact:true}).waitFor();
        }
        const overflow = await panel.evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(overflow<=1,platform+' '+width+' open='+open+' overflow='+overflow);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  });
}

for (const platform of ['ios','android'] as const) {
  test(platform+' interactive HTML keeps frame position and loads sibling assets', {timeout:45000}, async t=>{
    const s=await connected(t);
    t.after(()=>s.server.close());
    s.cmd('home','project',{projectId:'work',name:'Work4',coordinatorName:'Alice'});
    const root=s.app.work.files.workspace({kind:'project',id:'work'});
    const folder=join(root,'report');
    mkdirSync(folder);
    mkdirSync(join(root,'图片'));
    writeFileSync(join(root,'图片','a.png'),readFileSync(new URL('../../docs/images/gpu-zh.png',import.meta.url)));
    writeFileSync(join(folder,'style.css'),'output {color:rgb(40, 50, 60)}');
    writeFileSync(join(folder,'data.json'),'{"frame":95}');
    writeFileSync(join(folder,'movie.webm'),testClip);
    writeFileSync(join(folder,'captions.srt'),'1\n00:00:00,100 --> 00:00:01,000\nFirst frame\n');
    writeFileSync(join(folder,'show.js'),'fetch("data.json").then(r=>r.json()).then(d=>show(d.frame))');
    writeFileSync(join(folder,'demo.html'), '<link rel="stylesheet" href="style.css"><output></output><button onclick="show(96)">Next</button>'+
      '<a href="movie.webm">Movie</a><video muted playsinline><track default kind="captions" src="captions.srt"></video><input type=file hidden><button id=choose>Choose</button><span id=state>Checking</span>'+
      '<script>const video=document.querySelector("video"),file=document.querySelector("input"),label=document.querySelector("#state");'+
      'file.onchange=()=>{const url=URL.createObjectURL(file.files[0]);label.textContent="Selected";'+
      'if(video.canPlayType(file.files[0].type)){video.src=url;video.load()}};'+
      'document.querySelector("#choose").onclick=()=>file.click();video.onerror=()=>{if(video.error) label.textContent="Missing"};'+
      'video.ontimeupdate=()=>{if(video.currentTime>0) label.textContent="Playing"};'+
      'video.onloadedmetadata=()=>video.play();video.src="missing.mp4";video.load()</script>'+
      '<figure><div></div></figure><script>function show(n){document.querySelector("output").textContent=n;'+
      'document.querySelector("figure div").style.backgroundImage="url(../图片/a.png)"}</script><script src="show.js"></script>');
    const phone=await phoneFixture(t,s,platform);
    const {page,errors}=await phone(375,667,'inkrose',false);
    let requests=0;
    await page.route('https://example.org/chart.png',route=>{
      requests++;
      assert.equal(route.request().headers().cookie,undefined);
      assert.equal(route.request().headers().referer,undefined);
      return route.fulfill({contentType:'image/png',headers:{'Access-Control-Allow-Origin':'*'},
        body:readFileSync(join(root,'图片','a.png'))});
    });
    await page.getByRole('button',{name:'项目',exact:true}).tap();
    await page.locator('.project-card').tap();
    await page.locator('.panel-head .tabs').getByText('文件',{exact:true}).tap();
    await page.getByText('report',{exact:true}).tap();
    await page.getByText('demo.html',{exact:true}).tap();
    const report=page.frameLocator('.html-report iframe');
    await report.getByText('95',{exact:true}).waitFor();
    await report.locator('track[src^="blob:"]').waitFor({state:'attached'});
    await report.getByText('Missing',{exact:true}).waitFor();
    await page.getByText('找不到或无法读取 missing.mp4').waitFor();
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),report.getByText('Choose').tap()]);
    await chooser.setFiles({name:'local.webm',mimeType:'video/webm',buffer:testClip});
    const playable=await report.locator('video').evaluate(el=>(el as HTMLVideoElement).canPlayType('video/webm'));
    if (playable) {
      await report.getByText('Playing',{exact:true}).waitFor();
      await page.getByText('找不到或无法读取 missing.mp4').waitFor({state:'hidden'});
    } else {
      t.diagnostic('WebM decoding unavailable in this browser, checking selected file only');
      await report.getByText('Selected',{exact:true}).waitFor();
    }
    await report.locator('figure div[style*="blob:"]').waitFor({state:'attached'});
    assert.equal(await report.locator('output').evaluate(el=>getComputedStyle(el).color),'rgb(40, 50, 60)');
    assert.equal(await report.locator('body').evaluate(()=>{
      try { return !!parent.document; } catch { return false; }
    }),false);
    await report.locator('body').evaluate(el=>{
      const image=new Image();image.src='https://example.org/chart.png';el.append(image);
    });
    await page.getByText('允许一次').waitFor();
    assert.equal(requests,0);
    await page.getByText('允许一次').tap();
    await report.locator('img[src^="blob:"]').waitFor();
    await report.locator('img').evaluate(el=>(el as HTMLImageElement).decode());
    assert.equal(requests,1);
    await report.getByText('Next').tap();
    await report.getByText('Movie').tap();
    const linked=report.locator('dialog video[controls][src^="blob:"]');
    await linked.waitFor({state:'attached'});
    if (playable) await linked.evaluate(async (el:HTMLVideoElement)=>{
      el.muted=true;
      await el.play();
    });
    await report.locator('dialog button').tap();
    await linked.waitFor({state:'detached'});
    await report.getByText('96',{exact:true}).waitFor();
    await page.getByText('全屏预览').tap();
    await page.setViewportSize({width:667,height:375});
    await report.getByText('96',{exact:true}).waitFor();
    await page.getByText('退出全屏').tap();
    await report.getByText('96',{exact:true}).waitFor();
    await page.getByText('查看原文').tap();
    await page.locator('.file-preview pre').waitFor();
    assert.deepEqual(errors,[]);
  });
}

for (const platform of ['ios','android'] as const) {
  test(platform+' managed visual workshop previews two drafts and applies a shared palette locally on reconnect', {timeout:45000}, async t=>{
    const {bear,dusk}=await import('../../server/src/visual-spec.ts');
    const s=await connected(t);
    t.after(()=>s.server.close());
    publishVisuals(s.store,[]);
    s.w.register('anna','Anna');
    await s.chat('anna','hello');
    await until(()=>s.replies('anna').at(-1)?.status==='complete');
    const phone=await phoneFixture(t,s,platform);
    const {page,errors,device}=await phone(360,720,'inkrose',false);
    const active=(detail:boolean)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('test-activity',{detail})),detail);
    await page.locator('.mobile-record').filter({hasText:'Anna'}).first().tap();
    await page.locator('.phone-head .avatar').first().waitFor();
    await active(false);
    const render=(args:Record<string,unknown>)=>s.store.fromDevice(device.id,()=>s.script('anna','visual_pack',args));
    await render({action:'preview',pack:bear});
    await render({action:'preview',pack:{...bear,label:'焦糖',id:'pack-toffee'}});
    await active(true);
    const panel=page.locator('.visual-workshop');
    const drafts=panel.locator('.pack-draft');
    await drafts.nth(1).waitFor();
    assert.equal(await drafts.count(),2);
    assert.equal(await drafts.locator('img').count(),16);
    for (const name of ['工作','待回复','暂停','完成','休息']) {
      await panel.getByRole('button',{name,exact:true}).tap();
      await drafts.locator('img').evaluateAll(images=>Promise.all(images.map(i=>(i as HTMLImageElement).decode())));
      assert.ok(await panel.evaluate(el=>el.scrollWidth-el.clientWidth<=1));
    }
    assert.notEqual(s.l.appearance(s.l.bot('anna')).kind,bear.id);
    await drafts.nth(1).tap();
    await panel.getByRole('button',{name:'应用',exact:true}).tap();
    await until(()=>s.l.appearance(s.l.bot('anna')).kind==='pack-toffee');
    await panel.locator('textarea').fill(JSON.stringify(dusk));
    await panel.getByRole('button',{name:'预览',exact:true}).tap();
    await panel.getByText('保存后自动加入共享库').waitFor();
    const string = panel.locator('.pack-panels code .syntax-string');
    await string.first().waitFor();
    assert.deepEqual(await string.evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).color)),
      ['rgb(8, 121, 96)', 'rgb(147, 236, 210)']);
    await panel.getByRole('button',{name:'应用',exact:true}).tap();
    await page.waitForFunction(()=>document.body.style.getPropertyValue('--bm-custom-code')==='#6C3151');
    assert.equal(await page.evaluate(()=>document.body.style.getPropertyValue('--bm-custom-glow')),'#E7B4CE');
    await page.reload();
    await page.waitForFunction(()=>document.body.style.getPropertyValue('--bm-paper')==='#FFF9FB');
    await active(false);
    await render({action:'undo',theme:true});
    await active(true);
    await page.waitForFunction(()=>document.body.classList.contains('pal-inkrose'));
    assert.equal(await page.evaluate(()=>document.body.style.getPropertyValue('--bm-syntax-string')),'');
    assert.deepEqual(errors,[]);
    await page.close();
  });
}
// Measure the first paint opportunity containing the actual local bubble. The
// synthetic bridge below delays delivery, not React, and uses no real account.
if (process.env.BM_FEEDBACK_PROBE) test('visible feedback on send', async t => {
  const s = await connected(t);
  t.after(()=>s.server.close());
  s.cmd('alice','bot',{name:'Alice'}); await s.chat('alice','warmup'); await until(()=>s.replies('alice').at(-1)?.status==='complete');
  const phone = await phoneFixture(t,s);
  const {page,errors} = await phone(393,852,'inkrose',false);
  await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
  await page.locator('main #message').waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  for (const rtt of [0,400]) {
    const samples: number[] = [];
    await page.evaluate(ms => {
      const w = window as unknown as { delay?: number; botmeld: import('../src/platform.ts').Platform };
      if (w.delay === undefined) {
        const call = w.botmeld.call.bind(w.botmeld);
        w.botmeld.call = async (...args) => {
          if (w.delay) await new Promise(resolve=>setTimeout(resolve,w.delay!/2));
          const result = await call(...args);
          if (w.delay) await new Promise(resolve=>setTimeout(resolve,w.delay!/2));
          return result;
        };
      }
      w.delay = ms;
    },rtt);
    for (let n=0;n<20;n++) {
      const text = 'local-'+rtt+'-'+n;
      await page.locator('main #message').fill(text);
      const ms = await page.locator('main .send').evaluate((el,text) => new Promise<number>((resolve,reject)=>{
        const start = performance.now();
        (el as HTMLButtonElement).click();
        function check() {
          const row = [...document.querySelectorAll('main .mine .plain')].at(-1);
          if (row?.textContent===text && row.getBoundingClientRect().height && row.getBoundingClientRect().top<innerHeight) {
            resolve(performance.now()-start);
          } else if (performance.now()-start>3000) reject(Error('local bubble missing'));
          else requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      }),text);
      samples.push(Math.round(ms));
      assert.equal(await page.locator('main #message').inputValue(),'');
    }
    console.log('feedback-probe',JSON.stringify({rtt,samples}));
    await until(()=>s.app.messages.page('alice',0,50,true).messages.some(m=>m.text==='local-'+rtt+'-19'),25000);
  }
  assert.deepEqual(errors,[]);
});

for (const platform of ['ios','android'] as const) {
  test(platform+' pending queue returns the selected text to the private composer', {timeout:40000},async t=>{
    const s=await connected(t);
    t.after(()=>s.server.close());
    s.cmd('alice','bot',{name:'Alice'});
    await s.chat('alice','hello');
    await until(()=>s.replies('alice').at(-1)?.status==='complete');
    await s.app.command({kind:'pause',sessionId:'alice',id:'hold'});
    await s.chat('alice','准备补充几句','queued_a');
    const phone=await phoneFixture(t,s,platform);
    const {page,errors}=await phone(375,667,'inkrose',false);
    await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
    const dock=page.locator('.queue-preview');
    await dock.filter({hasText:'准备补充几句'}).waitFor();
    assert.equal(await dock.locator('.queue-source').innerText(),'我');
    await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
    assert.ok(await dock.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await dock.tap();
    assert.equal(await page.locator('.queue-item .queue-source').innerText(),'我');
    await page.locator('.queue-item').getByRole('button',{name:'编辑',exact:true}).tap();
    await dock.waitFor({state:'hidden'});
    assert.equal(await page.locator('main #message').inputValue(),'准备补充几句');
    assert.deepEqual(s.app.snapshot().sessions.find(x=>x.id==='alice')?.queue,[]);
    assert.deepEqual(errors,[]);
  });
}

for (const platform of ['ios','android'] as const) {
  test(platform+' page motion follows the visible strip during a reversal and exposes the latest chat', {timeout:40000}, async t=>{
    const s=await connected(t);
    t.after(()=>s.server.close());
    s.cmd('alice','bot',{name:'Alice'});
    await s.chat('alice','first');
    await until(()=>s.replies('alice').at(-1)?.status==='complete');
    const phone=await phoneFixture(t,s,platform);
    const {page,errors}=await phone(375,667,'inkrose',false);
    const contact=page.locator('.mobile-record').filter({hasText:'Alice'});
    await contact.tap();
    const back=page.locator('.phone-head button').first();
    await back.waitFor();
    const settle=()=>page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
    await settle();
    await back.tap();
    await contact.waitFor();
    await settle();
    const trace=await page.locator('.mobile-home').evaluate(async home=>{
      const deck=home.querySelector<HTMLElement>('.mobile-deck')!;
      const marker=home.querySelector<HTMLElement>('.mobile-tab-slider')!;
      const root=home.closest<HTMLElement>('.workspace')!;
      const frame=()=>new Promise(requestAnimationFrame);
      const left=()=>deck.getBoundingClientRect().left;
      const slider=()=>marker.getBoundingClientRect().left;
      const width=marker.getBoundingClientRect().width;
      const origin=slider();
      home.querySelectorAll<HTMLButtonElement>('.mobile-tabs button')[1].click();
      await frame();
      for(const el of [deck,marker]) for(const a of el.getAnimations()) {
        a.pause();
        a.currentTime=55;
      }
      await frame();
      const start=left();
      const scroll=deck.querySelector('.mobile-page:not([inert]) > .scroll')!;
      const send=(type:string,x:number)=>scroll.dispatchEvent(new PointerEvent(type,{
        bubbles:true,pointerType:'touch',pointerId:21,isPrimary:true,button:0,buttons:1,clientX:x,clientY:205,
      }));
      // Synthetic pointer events do not have a native capture handle.
      root.setPointerCapture=()=>{};
      try {
        send('pointerdown',100);
        send('pointermove',125);
        await frame();
        const dragged=left();
        const alignment=(slider()-origin)/width+dragged/deck.clientWidth;
        const inherited=getComputedStyle(scroll).getPropertyValue('--swipe');
        send('pointermove',190);
        send('pointerup',190);
        return {start,dragged,alignment,inherited};
      } finally {
        Reflect.deleteProperty(root,'setPointerCapture');
      }
    });
    assert.ok(trace.start < -50 && trace.start > -350, JSON.stringify(trace));
    assert.ok(Math.abs(trace.dragged-trace.start-25)<1, JSON.stringify(trace));
    assert.ok(Math.abs(trace.alignment)<.01, JSON.stringify(trace));
    assert.equal(Number(trace.inherited),0);
    await page.waitForFunction(()=>Math.abs(document.querySelector('.mobile-deck')!.getBoundingClientRect().left)<1);
    // The fixture has no live push. Deliver a real server replay while
    // Home covers the conversation, then also exercise a list-only refresh.
    const ready=await page.evaluate(()=>{
      window.dispatchEvent(new CustomEvent('test-activity',{detail:false}));
      window.dispatchEvent(new Event('test-disconnect'));
      return Reflect.get(window,'testReady');
    });
    await s.chat('alice','message while away','updated');
    await until(()=>s.replies('alice').length===2 && s.replies('alice').at(-1)?.status==='complete');
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('test-activity',{detail:true})));
    await page.waitForFunction(n=>Reflect.get(window,'testReady')>n,ready);
    await swipe(page.locator('.mobile-page[data-view=messages] > .scroll'),0,180);
    await page.waitForFunction(()=>!document.querySelector('[data-pull]'));
    await contact.tap();
    await page.locator('main .message.mine').filter({hasText:'message while away'}).waitFor();
    await settle();
    await page.locator('.phone-head .who').tap();
    await page.locator('[data-bot-rail=open]').waitFor();
    await page.locator('.bot-dim').tap({position:{x:24,y:90}});
    await page.waitForFunction(()=>!document.querySelector('[data-bot-rail]'));
    await back.tap();
    await contact.waitFor();
    await settle();
    assert.deepEqual(errors,[]);
  });
}

for (const platform of ['ios','android'] as const) {
  test(platform+' chat typesets LaTeX offline without widening narrow bubbles', {timeout:45000}, async t => {
    const { formulaReply, objective } = await import('./formula-fixture.ts');
    const s = await connected(t);
    t.after(() => s.server.close());
    const { sessionId } = s.cmd('home','project',{projectId:'paper',name:'Study',coordinatorName:'Alice'});
    await formulaReply(s, sessionId);
    await until(() => s.replies(sessionId).at(-1)?.status === 'complete');
    const phone = await phoneFixture(t,s,platform);
    const { page, errors, shot } = await phone(375,667,'inkrose',platform === 'ios');
    await page.locator('.mobile-record').filter({hasText:'Alice'}).first().tap();
    const bubble = page.locator('main .theirs .bubble').last();
    await bubble.locator('.katex-html').nth(3).waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-chat-motion]'));
    await page.evaluate(() => document.fonts.ready);
    const display = bubble.locator('.display-formula').last();
    assert.equal(await bubble.locator('.display-formula').first().getAttribute('data-tex'),objective);
    assert.equal(await bubble.locator('code').innerText(),'$a$');
    assert.match(await bubble.innerText(),/\$5 至 \$10。\\\(\\badCommand/);
    assert.ok(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await display.evaluate(el => {
      if (el.scrollWidth <= el.clientWidth) return false;
      el.scrollLeft = 100;
      return el.scrollLeft > 0 && document.fonts.check('16px KaTeX_Main');
    }));
    await display.evaluate(el => { el.scrollLeft = 0; });
    await shot('math-'+platform);
    assert.deepEqual(errors,[]);
  });
}

for (const platform of ['ios','android'] as const) {
  test(platform+' delegated follow-up stays discoverable after reading chat and opens the exact task', {timeout:40000}, async t => {
    const s = await connected(t);
    t.after(()=>s.server.close());
    const {sessionId} = s.cmd('home','project',{projectId:'work',name:'Work',coordinatorName:'Sophia'});
    const nova = s.cmd(sessionId,'bot',{projectId:'work',name:'Nova'});
    await s.chat(sessionId,'hello');
    await until(()=>s.replies(sessionId).at(-1)?.status==='complete');
    const taskId = s.task(sessionId,'验证遮挡','research',{ownerId:nova.memberId});
    await until(()=>s.l.task(taskId).status==='running');
    const task = s.l.task(taskId);
    s.store.transaction(()=>s.store.append(nova.sessionId,{type:'task.exception',taskId,version:task.version}));
    const phone = await phoneFixture(t,s,platform);
    const {page,errors} = await phone(375,667,'inkrose',false);
    const row = page.locator('.mobile-record').filter({hasText:'Sophia'}).first();
    await row.tap();
    const badge = page.locator('.phone-attention').filter({hasText:'提醒 1'});
    await badge.waitFor();
    await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).tap();
    await page.locator('[data-phone-view=home]').waitFor();
    await row.tap();
    await badge.waitFor();
    await page.locator('.phone-head .who').tap();
    const alert = page.locator('.rail-topic-heading').filter({hasText:'工作需要跟进'});
    await alert.tap();
    const sheet = page.locator('dialog[open]');
    const mail = sheet.locator('.mail');
    assert.match(await mail.innerText(),new RegExp('T-'+task.number+'.*Nova'));
    assert.equal(await sheet.locator('.inbox-tools').count(),0);
    await mail.locator('button').first().tap();
    await sheet.getByText('验证遮挡',{exact:false}).first().waitFor();
    await badge.waitFor({state:'hidden'});
    await alert.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
  });
}
