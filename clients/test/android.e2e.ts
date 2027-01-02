import { publishVisuals, visualManifest } from '../../server/src/visuals.ts';
import { builtinOverrides, sampleVisuals } from '../../server/test/visual-fixture.ts';
import { checkReturn } from './mobile-return.ts';
import { checkCapture } from './mobile-capture.ts';
// Chromium exercises the bundled Capacitor entry. Native HTTPS is covered by TransportTest.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { chromium } from 'playwright';
import { Client } from '../../server/scripts/client.ts';
import { connected, request } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { inviteText, type Params } from '../src/platform.ts';

test('Android boots from Capacitor, pairs, resumes, and unwinds dialogs, rail and chat before background', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('alice','Alice');
  for (let i = 0; i < 14; i++) {
    s.w.register('other'+i,'Bot '+i);
    await request(s.admin,'/work',{kind:'markConversationUnread',sessionId:'other'+i,id:'mark'+i});
  }
  const study = s.cmd('home','project',{projectId:'study',name:'Work4',coordinatorName:'Atlas',
    team:[{name:'Nova',title:'Reviewer'}]});
  await s.chat(study.sessionId,'Project with a folding label');
  await until(() => s.replies(study.sessionId).at(-1)?.status === 'complete');
  await s.chat('alice','Hello from a phone');
  await until(() => s.replies('alice').at(-1)?.status === 'complete');
  const topic=s.app.matters.request({sessionId:'alice',action:'create',title:'Rail spacing'}).matter!;
  const browser = await chromium.launch({executablePath:process.env.BM_CHROMIUM});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:393,height:852},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(7000);
  const errors: string[] = [], calls: string[] = [];
  page.on('pageerror',e=>errors.push(e.message));
  const windows = await s.pair('windows',true);
  const invitation = await s.invite(windows.c);
  let device: {id:string; c:Client} | undefined;
  let drafts = '';
  await page.exposeFunction('invoke', async (args:Params) => {
    const action = String(args.action);
    calls.push(action);
    if (action === 'androidVersion') return '0.6.37';
    if (action === 'androidCheck') return '0.6.38';
    if (action === 'androidDownload') return true;
    if (action === 'androidInstall') return false;
    if (action === 'pair') {
      assert.equal(args.inviteId, invitation.inviteId);
      assert.equal(args.origin, 'https://example.invalid/service');
      const {instanceId,inviteId,code,protocol,name} = args;
      const response = await request<{device:{id:string;platform:string};token:string}>(s.admin,'/pair',
        {instanceId,inviteId,code,protocol,name,platform:'android'},true);
      assert.equal(response.device.platform,'android');
      device = {id:response.device.id, c:new Client(s.server.port,response.token)};
    }
    if (action === 'pair' || action === 'restore') return device ? {
      origin:'https://example.invalid/service',instanceId:invitation.instanceId,deviceId:device.id,
      name:'Android',manage:false,persistent:true,
    } : null;
    if (action === 'api') return request(device!.c,'/'+args.path,args.body ? JSON.parse(String(args.body)) : undefined);
    if (action === 'replay') return request(device!.c,'/events?after='+args.after+'&limit=64');
    if (action === 'permission') return 'ask';
    if (action === 'drafts') {
      if (args.contents === undefined) return drafts;
      drafts = String(args.contents);
    }
    if (action.endsWith('Cache') && args.kind === 'list') return {directory:'test',items:[]};
    return null;
  });
  await page.addInitScript({content:`
    window.androidBridge = {};
    window.Capacitor = {
      getPlatform: () => 'android',
      PluginHeaders: [{name:'BotMeld',methods:[{name:'invoke',rtype:'promise'},{name:'addListener'}]}],
      nativeCallback: (plugin,method,args,listener) => {
        if (plugin === 'BotMeld' && args.eventName === 'frame') window.frame = listener;
      },
      nativePromise: async (plugin,method,args) => {
        if (args.action === 'watch') window.lastKey = args.key;
        if (args.action === 'watch') setTimeout(()=>window.frame({
          kind:'socket',name:'events',key:args.key,state:'ready'
        }),0);
        return {data:await window.invoke(args)};
      }
    };
  `});
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'data:') return route.continue();
    if (url.origin !== 'https://localhost') return route.abort();
    return route.fulfill({path:join('build/ui',url.pathname === '/' ? 'index.html' : url.pathname)});
  });
  await page.goto('https://localhost/');
  const back = () => page.evaluate(() => Reflect.get(window,'frame')({kind:'back'}));
  assert.equal(await page.getByLabel('设备名称').inputValue(),'Android');
  assert.equal(await page.locator('.connection-method').count(),0);
  const language = page.locator('.welcome select');
  const picker = page.locator('dialog.android-choice[open]');
  await language.tap();
  await picker.getByRole('option',{name:'简体中文',selected:true}).waitFor();
  assert.equal(await picker.getAttribute('data-direction'),'down');
  await back();
  await picker.waitFor({state:'detached'});
  assert.equal(await language.inputValue(),'zh-CN');
  await language.tap();
  await picker.getByText('English').tap();
  await page.waitForFunction(()=>document.documentElement.lang.startsWith('en'));
  await language.tap();
  await picker.getByText('简体中文').tap();
  await picker.waitFor({state:'detached'});
  const previous = await page.evaluate(() => {
    const menu = document.createElement('select');
    menu.id = 'shape';
    menu.style.cssText = 'position:fixed;bottom:34px;right:20px;width:165px;z-index:500';
    menu.innerHTML = '<optgroup label="外形"><option disabled>小犬</option><option selected>小熊</option>' +
      '<option>考拉</option>'.repeat(13) + '</optgroup>';
    document.body.append(menu);
    return document.body.className;
  });
  await page.locator('#shape').tap();
  assert.equal(await picker.getAttribute('data-direction'),'up');
  assert.ok(await picker.getByText('小犬').isDisabled());
  assert.ok(await picker.evaluate(el=>el.scrollHeight>el.clientHeight &&
    Math.abs(el.getBoundingClientRect().bottom-document.getElementById('shape')!.getBoundingClientRect().top+5)<1));
  const palette = (mode:string) => picker.evaluate(async (el,mode)=>{
    document.body.className='pal-rose '+mode;
    await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished));
    return [getComputedStyle(el).backgroundColor, getComputedStyle(el.querySelector('[aria-selected=true]')!).color];
  },mode);
  const light = await palette('light'), dark = await palette('dark');
  assert.notEqual(light[0], dark[0]);
  assert.notEqual(light[1], dark[1]);
  await back();
  await picker.waitFor({state:'detached'});
  await page.evaluate(prev=>{document.body.className=prev;document.getElementById('shape')!.remove();},previous);
  const updates = page.locator('.connect-help').filter({hasText:'关于与更新'});
  await updates.locator('summary').tap();
  await updates.getByText('发现新版本 v0.6.38').last().waitFor();
  assert.equal(calls.filter(c=>c==='androidCheck').length,1);
  assert.ok(!calls.includes('androidDownload'));
  await updates.getByRole('button',{name:'检查更新'}).tap();
  await updates.getByRole('button',{name:'下载更新'}).tap();
  assert.ok(!calls.includes('androidInstall'));
  await updates.getByRole('button',{name:'安装更新'}).tap();
  await updates.getByText(/请允许来自 BotMeld/).waitFor();
  assert.ok(calls.includes('androidInstall') && !calls.includes('external'));
  await updates.locator('summary').tap();
  const address = page.getByLabel('服务器地址');
  const code = page.getByLabel('一次性配对码');
  const scan = page.getByRole('button',{name:'扫描配对二维码'});
  const preview = page.locator('.pair-camera video');
  const qr = await QRCode.toBuffer(JSON.stringify({
    origin:'https://example.invalid/service/', invitation:inviteText(invitation),
  }), {width:440,margin:4});
  const image = page.locator('.welcome input[type=file]');
  const ime = (height:number, done=false) => page.evaluate(({height,done})=>{
    dispatchEvent(new CustomEvent('botmeldAndroidIme',{detail:{height,done}}));
  },{height,done});
  async function checkField(field:ReturnType<typeof page.locator>,height:number) {
    await field.focus();
    const opening = height < page.viewportSize()!.height;
    if (opening) await ime(height,true);
    const moving = opening && await field.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const sheet=el.closest('dialog');
      const frame=el.closest('dialog,.welcome')!.getBoundingClientRect();
      const root=document.getElementById('root')!;
      return {sheet:!!sheet, height:frame.height, bottom:frame.bottom, field:el.getBoundingClientRect().bottom,
        still:root.clientHeight===innerHeight};
    });
    if (moving) {
      assert.ok(Math.abs(moving.bottom-height)<2 && moving.field<=height+1,JSON.stringify(moving));
      if (moving.sheet) assert.ok(moving.still,'keyboard moved the background behind a sheet');
    }
    await page.setViewportSize({width:393,height});
    await page.waitForFunction(()=> {
      const field=document.activeElement;
      if (!field?.matches('textarea,input')) return false;
      const rect=field.getBoundingClientRect();
      const scroll=field.closest('.sheet-body, .welcome')?.getBoundingClientRect();
      return rect.top>=Math.max(0,scroll?.top??0)-1 && rect.bottom<=Math.min(innerHeight,scroll?.bottom??innerHeight)+1;
    });
    if (moving && moving.sheet) {
      const end = await field.evaluate(el=>el.closest('dialog')!.getBoundingClientRect().height);
      assert.ok(Math.abs(end-moving.height)<2,JSON.stringify({end,moving}));
    }
  }
  await checkField(code,510);
  await checkField(address,510);
  await address.blur();
  await page.setViewportSize({width:393,height:852});
  await address.fill('https://example.invalid/service/');
  await code.fill(inviteText(invitation));
  assert.ok(await page.getByRole('button',{name:'连接工作台',exact:true}).isEnabled());
  await address.fill('');
  await code.fill('');
  await image.setInputFiles({name:'unknown.png',mimeType:'image/png',buffer:await QRCode.toBuffer('not an invitation')});
  await page.getByRole('alert').waitFor();
  assert.equal(await code.inputValue(), '');
  await image.setInputFiles({name:'windows.png',mimeType:'image/png',buffer:qr});
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[type=password]')?.value);
  assert.equal(await address.inputValue(),'https://example.invalid/service');
  assert.equal(await code.inputValue(),inviteText(invitation));
  await address.fill('');
  await code.fill('');
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied','NotAllowedError'); };
  });
  await scan.tap();
  await page.getByText(/无法打开相机/).waitFor();
  await page.evaluate(async src => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 440;
    const img = new Image();
    img.src = src;
    await img.decode();
    navigator.mediaDevices.getUserMedia = async options => {
      Object.assign(window,{options});
      const stream = canvas.captureStream(8);
      const track = stream.getVideoTracks()[0];
      let show = false;
      Object.assign(window,{track, showQR:()=>{ show = true; }});
      const paint = () => {
        if (track.readyState === 'ended') return;
        const ctx = canvas.getContext('2d')!;
        if (show) ctx.drawImage(img,0,0);
        else ctx.fillRect(0,0,440,440);
        setTimeout(paint,100);
      };
      paint();
      return stream;
    };
  }, 'data:image/png;base64,'+qr.toString('base64'));
  await scan.tap();
  await preview.waitFor();
  await back();
  await preview.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>Reflect.get(window,'track').readyState),'ended');
  await scan.tap();
  await preview.waitFor();
  await page.waitForFunction(()=>document.querySelector<HTMLVideoElement>('.pair-camera video')!.readyState >= 2);
  await page.evaluate(()=>Reflect.get(window,'showQR')());
  await preview.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>[Reflect.get(window,'track').readyState,Reflect.get(window,'options').video.facingMode.ideal]), ['ended','environment']);
  assert.equal(await address.inputValue(),'https://example.invalid/service');
  assert.equal(await code.inputValue(),inviteText(invitation));
  assert.equal(calls.includes('pair'),false);
  assert.equal(await page.locator('.welcome').evaluate(el=>el.clientWidth === innerWidth && el.scrollWidth === el.clientWidth),true);
  // Submit exactly the scanner output, with no manual edits after decoding.
  await page.getByRole('button',{name:'连接工作台',exact:true}).tap();
  const contact = page.locator('.mobile-record').filter({hasText:'Alice'});
  await contact.waitFor();
  assert.equal(await page.locator('[data-view=messages] > .scroll').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
  const touch = await page.context().newCDPSession(page);
  // Exercise a real touch stream, including movement far outside the 42px button.
  const pet = page.locator('.pocket-touch');
  const grip = (await pet.boundingBox())!;
  const cx = grip.x + grip.width/2, cy = grip.y + grip.height/2;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:cx,y:cy}]});
  for(let i=1;i<=24;i++) await touch.send('Input.dispatchTouchEvent',{
    type:'touchMove',touchPoints:[{x:cx+(15-cx)*i/24,y:cy+8*i}],
  });
  const pulled = await pet.locator('.pet-body').evaluate(async el=>{
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const r=el.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  });
  assert.ok(pulled.y>cy+45 && pulled.x<cx-40,JSON.stringify({pulled,cx,cy}));
  assert.equal(await pet.locator('.pet-tether').isVisible(),true);
  await touch.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  await page.locator('.pocket-touch:not([data-held]):not([data-pulled])').waitFor();
  assert.equal(await page.locator('.mobile-home[data-overview]').count(),0);
  assert.equal(await pet.locator('.pocket-heart').evaluate(el=>el.getAnimations().length),0);
  await contact.waitFor();
  async function swipe(from:number, to:number) {
    for (let i = 0; i <= 6; i++) {
      await touch.send('Input.dispatchTouchEvent',{type:i ? 'touchMove' : 'touchStart',
        touchPoints:[{x:from+(to-from)*i/6,y:365}]});
    }
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  // Pressing a regular row must still paint into the gutters. Dragging
  // or cancelling releases the highlight and returns it to containment.
  const box = (await contact.boundingBox())!;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+42,y:box.y+24}]});
  const press = () => contact.evaluate(el => {
    const row = el.parentElement!;
    const style = getComputedStyle(row);
    return [row.getAttribute('data-pressing'), style.overflow, style.contentVisibility];
  });
  assert.deepEqual(await press(), ['row', 'visible', 'visible']);
  await touch.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  await page.waitForFunction(()=>!document.querySelector('.mobile-contact[data-pressing]'));
  assert.deepEqual(await press(), [null, 'hidden', 'auto']);
  // Check intermediate positions, not just the settled layout. Right-aligned
  // times stay fixed while the project label folds and its icon fades in.
  await page.mouse.move(92,365);
  await page.mouse.down();
  const rowShape = () => page.locator('.mobile-record').filter({hasText:'Alice'}).first().evaluate(row => ({
    width:row.getBoundingClientRect().width,
    preview:row.querySelector('.preview small')!.getBoundingClientRect().width,
    right:row.querySelector('time')!.getBoundingClientRect().right,
  }));
  const wide = await rowShape();
  await page.mouse.move(145,365,{steps:4});
  const mid = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    const rect = (s:string) => document.querySelector(s)!.getBoundingClientRect();
    const opacity = (s:string) => Number(getComputedStyle(document.querySelector(s)!).opacity);
    return {shift:rect('.message-rows').left-rect('.mobile-inbox').left,
      right:rect('.message-rows').right-rect('.mobile-inbox').right,
      text:opacity('.project-tag .clip'), icon:opacity('.project-tag svg'),
      team:opacity('.project-fold > .clip')};
  });
  const partial = await rowShape();
  assert.ok(Math.abs(wide.width-partial.width-53)<2 && Math.abs(wide.preview-partial.preview-53)<2 &&
    Math.abs(wide.right-partial.right)<1, JSON.stringify({wide,partial}));
  assert.ok(Math.abs(mid.shift-53)<2 && Math.abs(mid.right)<1, JSON.stringify(mid));
  assert.ok([mid.text, mid.icon, mid.team].every(v=>v>0 && v<1), JSON.stringify(mid));
  await page.mouse.up();
  await page.locator('.mobile-home[data-overview]').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.message-rail')!)
    .getPropertyValue('--rail-progress')==='1');
  await swipe(310,152);
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.message-rail')!)
    .getPropertyValue('--rail-progress')==='0');
  // Release from a partial drag, then grab the moving rail in the other
  // direction. Pause the real CSS transitions at a reproducible point.
  await page.mouse.move(110,365);
  await page.mouse.down();
  await page.mouse.move(160,365,{steps:3});
  await page.evaluate(() => {
    const read = () => {
      const panel = document.querySelector('.message-rail')!;
      const box = (s:string) => document.querySelector(s)!.getBoundingClientRect();
      return {
        travel:box('.message-rows').left-box('.mobile-inbox').left,
        gap:box('.message-rows').left-panel.getBoundingClientRect().right,
        edge:box('.message-rows').right-box('.mobile-inbox').right,
      };
    };
    Reflect.set(window,'railBounds',read);
    read();
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.mobile-home[data-overview]')) return;
      observer.disconnect();
      for (const a of document.getAnimations()) {
        if (a instanceof CSSTransition && ['--rail-progress','--row-progress'].includes(a.transitionProperty)) {
          a.pause();
          a.currentTime = 42;
        }
      }
    });
    observer.observe(document.querySelector('.mobile-home')!, {attributes:true, attributeFilter:['data-overview']});
  });
  await page.mouse.up();
  const bounds = () => page.evaluate(() => Reflect.get(window,'railBounds')());
  const released = await bounds();
  assert.ok(released.travel>51 && released.travel<139, JSON.stringify(released));
  assert.ok(Math.abs(released.gap-11)<1 && Math.abs(released.edge)<1, JSON.stringify(released));
  await page.mouse.move(265,365);
  await page.mouse.down();
  await page.mouse.move(239,365);
  const grabbed = await bounds();
  assert.ok(Math.abs(grabbed.travel-released.travel+26)<2, JSON.stringify({grabbed,released}));
  assert.ok(Math.abs(grabbed.gap-11)<1 && Math.abs(grabbed.edge)<1);
  await page.mouse.move(185,365);
  await page.mouse.up();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.message-rail')!)
    .getPropertyValue('--rail-progress')==='0');
  await swipe(106,255);
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.message-rail')!)
    .getPropertyValue('--rail-progress')==='1');
  const list = page.locator('[data-view=messages] > .scroll');
  await list.evaluate(el=>{el.scrollTop=35;});
  await page.waitForFunction(()=>Math.abs(document.querySelector('.message-rail')!.getBoundingClientRect().top -
    document.querySelector('.message-rows')!.getBoundingClientRect().top)<2);
  assert.equal(await list.evaluate(el=>el.scrollTop),35);
  const restores = calls.filter(c=>c==='restore').length;
  await list.evaluate(el=>{
    const inbox = el.querySelector('.mobile-inbox')!;
    const text = inbox.textContent, top = inbox.getBoundingClientRect().top;
    const sample = () => {
      if (document.querySelector('.network') || inbox.textContent !== text ||
          Math.abs(inbox.getBoundingClientRect().top-top)>1 || el.scrollTop!==35)
        el.setAttribute('data-jitter','true');
      if (!el.hasAttribute('data-stop')) requestAnimationFrame(sample);
    };
    sample();
    Reflect.get(window,'frame')({kind:'socket',name:'events',key:Reflect.get(window,'lastKey'),state:'closed'});
  });
  await until(()=>calls.filter(c=>c==='restore').length>restores);
  await page.waitForTimeout(350);
  await list.evaluate(el=>el.setAttribute('data-stop',''));
  assert.equal(await list.getAttribute('data-jitter'),null);
  await list.evaluate(el=>{el.scrollTop=0;});
  await page.waitForFunction(()=>Math.abs(document.querySelector('.message-rail')!.getBoundingClientRect().top -
    document.querySelector('.message-rows')!.getBoundingClientRect().top)<2);
  // Sample drag, cancellation below threshold, refresh and release. The rail must
  // stay attached to the row boundary even when refresh completes mid-spring.
  for (const dy of [55,170]) {
    const trace = await list.evaluate(async (el,dy) => {
      const rail = document.querySelector('.message-rail')!, rows = el.querySelector('.message-rows')!;
      const top = () => rows.getBoundingClientRect().top;
      const rest = top();
      const touch = (type:string, y:number) => {
        const event = new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[{clientX:300,clientY:245+y}]});
        el.dispatchEvent(event);
      };
      touch('touchstart',0);
      touch('touchmove',dy);
      const ready = el.parentElement!.dataset.pull;
      await new Promise(requestAnimationFrame);
      const travel = top()-rest;
      let drift = Math.abs(rail.getBoundingClientRect().top-top());
      touch('touchend',dy);
      let frames = 0, between = 0;
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        const offset = top()-rest;
        if (offset>1 && offset<travel-1) between++;
        drift = Math.max(drift,Math.abs(rail.getBoundingClientRect().top-top()));
        frames++;
      } while (performance.now()-start<410 || (performance.now()-start<2500 && Math.abs(top()-rest)>1));
      return {ready,travel,frames,between,drift,end:top()-rest};
    },dy);
    console.log('Rail refresh frames',JSON.stringify(trace));
    assert.equal(trace.ready,dy===55?'drag':'ready');
    assert.ok(trace.drift<1.5 && trace.between>0 && Math.abs(trace.end)<1,JSON.stringify(trace));
  }
  await swipe(310,152);
  await page.locator('.mobile-home:not([data-overview])').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.message-rail')!)
    .getPropertyValue('--rail-progress')==='0');
  await page.locator('.mobile-record').filter({hasText:'Atlas'}).first().tap();
  await page.locator('.phone-head .project-route').waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  assert.ok(await pet.isHidden() && await pet.isDisabled());
  for(const x of [32,96,228,300])await touch.send('Input.dispatchTouchEvent',{
    type:x===32?'touchStart':'touchMove',touchPoints:[{x,y:365}]});
  await page.waitForFunction(()=>document.querySelector('main.stage')!.getBoundingClientRect().left>240);
  assert.ok(await pet.isVisible() && await pet.isDisabled());
  await touch.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  assert.ok(await pet.isHidden());
  const frames = await page.evaluate(async ()=>{
    const avatar=document.querySelector<HTMLElement>('.phone-head .who .avatar')!;
    const name=document.querySelector<HTMLElement>('.phone-name')!;
    const input=document.querySelector<HTMLElement>('main #message')!;
    const sample=()=>{
      const a=avatar.getBoundingClientRect(), n=name.getBoundingClientRect();
      return {x:a.x,w:a.width,gap:n.x-a.right,vertical:n.y-a.bottom};
    };
    const positions=[sample()];
    input.focus();
    const start=performance.now();
    do {
      await new Promise(requestAnimationFrame);
      positions.push(sample());
    } while(performance.now()-start<360);
    input.blur();
    return positions;
  });
  const compact=frames.at(-1)!;
  assert.ok(Math.abs(compact.w-30)<1 && compact.gap>=0 && compact.gap<24,JSON.stringify(frames));
  assert.ok(frames.every((f,i)=>!i || (f.w<=frames[i-1].w+1 && f.x>=compact.x-1 &&
    f.x<=frames[i-1].x+1 && (f.gap>=-1 || f.vertical>=-1))),JSON.stringify(frames));
  await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-chat-input'));
  await back();
  await page.locator('[data-phone-view=home]').waitFor();
  await contact.tap();
  await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  await page.locator('main .message.mine').first().waitFor();
  {
    const tapButton = (name:string) => page.getByRole('button',{name,exact:true}).tap();
    await tapButton('更多会话操作');
    await tapButton('成员设置');
    const picker=page.locator('dialog.coat-picker[open]');
    const preview=picker.locator('img');
    const color=picker.locator('code');
    const quick=page.locator('.appearance .tint span');
    const initial=await quick.getAttribute('style');
    await tapButton('头像颜色');
    await picker.getByRole('button',{name:'毛色 #333042'}).tap();
    assert.equal(await color.innerText(),'#333042');
    await back();
    await picker.waitFor({state:'detached'});
    assert.equal(await quick.getAttribute('style'),initial);
    await tapButton('形象工坊');
    const studio=page.locator('.sheet-petStudio[open]');
    assert.equal(await studio.locator('input[type=color]').count(),0);
    const draft=studio.locator('.pet-tones code');
    const saved=await draft.textContent();
    await tapButton('自选颜色');
    await picker.waitFor();
    const dial=(await picker.locator('.coat-ring').boundingBox())!;
    const square=(await picker.locator('.coat-square').boundingBox())!;
    await page.touchscreen.tap(dial.x+dial.width*.94,dial.y+dial.height*.5);
    await page.touchscreen.tap(square.x+square.width*.65,square.y+square.height*.15);
    assert.notEqual(await color.innerText(),saved);
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:square.x+10,y:square.y+10}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:square.x-8,y:square.y+square.height+10}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.equal(await color.innerText(),'#000000');
    await page.touchscreen.tap(dial.x+dial.width*.5,dial.y+dial.height*.94);
    assert.notEqual(await color.innerText(),'#000000');
    await tapButton('还原颜色');
    assert.equal(await color.innerText(),saved);
    await tapButton('毛色 #84D5B9');
    await preview.evaluate((i:HTMLImageElement)=>i.decode());
    assert.match(decodeURIComponent((await preview.getAttribute('src'))!),/#84D5B9/i);
    if (process.env.BM_SCREENSHOTS) await page.screenshot({path:join(process.env.BM_SCREENSHOTS,'android-color.png')});
    const bodyClass = await page.evaluate(() => {
      const prev=document.body.className;
      document.body.className='pal-rose dark';
      return prev;
    });
    await picker.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      await Promise.all(el.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).map(a=>a.finished));
    });
    assert.notEqual(await picker.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
    if (process.env.BM_SCREENSHOTS) await page.screenshot({path:join(process.env.BM_SCREENSHOTS,'android-color-dark.png')});
    await page.evaluate(prev=>{document.body.className=prev;},bodyClass);
    await picker.getByRole('button',{name:'取消',exact:true}).tap();
    await picker.waitFor({state:'detached'});
    assert.equal(await draft.textContent(),saved);
    await tapButton('自选颜色');
    await tapButton('毛色 #B197F4');
    await picker.getByRole('button',{name:'完成',exact:true}).tap();
    await picker.waitFor({state:'detached'});
    assert.equal(await draft.textContent(),'#B197F4');
    await tapButton('配饰色');
    await tapButton('自选配饰色');
    await picker.getByRole('button',{name:'配饰色 #84D5B9'}).tap();
    assert.equal(await color.innerText(),'#84D5B9');
    await preview.evaluate((i:HTMLImageElement)=>i.decode());
    await picker.getByRole('button',{name:'完成',exact:true}).tap();
    await picker.waitFor({state:'detached'});
    assert.equal(await draft.textContent(),'#84D5B9');
    await tapButton('毛色');
    assert.equal(await draft.textContent(),'#B197F4');
    await back();
    await studio.waitFor({state:'detached'});
    await back();
    await page.locator('dialog[open]').waitFor({state:'detached'});
  }
  await checkReturn(page,contact);
  await page.locator('.phone-head .who').tap();
  await page.getByRole('button',{name:'查看全部 · 跟进事项',exact:true}).tap();
  const topics = page.getByRole('dialog',{name:'跟进事项',exact:true});
  await topics.getByLabel('搜索事项').fill('spacing');
  await topics.locator('.matter-row .item').filter({hasText:'Rail spacing'}).tap();
  await topics.waitFor({state:'hidden'});
  const bar = page.locator('main .matter-bar');
  await bar.waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-bot-rail]'));
  await page.waitForFunction(()=>Math.abs(document.querySelector('.phone-head .who .avatar')!.getBoundingClientRect().width-30)<1);
  assert.equal(await page.locator('main #message').getAttribute('placeholder'),'在「Rail spacing」中续聊…');
  await page.locator('.topic-target').getByText('跟进 · Rail spacing').waitFor();
  const gap=await bar.evaluate(el=>el.getBoundingClientRect().top-document.querySelector('.phone-head')!.getBoundingClientRect().bottom);
  assert.ok(gap>=0 && gap<=8, String(gap));
  await bar.getByRole('button',{name:'返回完整对话'}).tap();
  await bar.waitFor({state:'detached'});
  await page.waitForFunction(()=>Math.abs(document.querySelector('.phone-head .who .avatar')!.getBoundingClientRect().width-44)<1);
  await page.locator('main .message.mine').first().waitFor();
  const input = page.locator('main #message');
  const composer = page.locator('.phone-composer');
  const controlHeight = await composer.evaluate(el=>el.clientHeight);
  await input.tap();
  await page.locator('html[data-chat-input]').waitFor();
  // Android supplies intermediate IME positions without changing innerHeight.
  // Include reversals, a busy renderer, and an endpoint resize that arrives
  // after the last native frame. The chat alone moves, never the home screen.
  const column = page.locator('main .bubbles > .column');
  await column.evaluate(el=>{(el as HTMLElement).style.paddingTop='1600px';});
  const atHeight = async (height:number, reading?:number) => {
    const pos = await page.evaluate(async () => {
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const log=document.querySelector<HTMLElement>('main .bubbles')!;
      return {viewport:innerHeight,root:document.getElementById('root')!.clientHeight,
        bottom:document.querySelector('main .phone-composer')!.getBoundingClientRect().bottom,
        top:log.scrollTop,gap:log.scrollHeight-log.clientHeight-log.scrollTop};
    });
    assert.equal(pos.root,pos.viewport);
    assert.ok(pos.bottom<=height+1 && pos.bottom>height-35,JSON.stringify({height,pos}));
    assert.ok(reading===undefined ? Math.abs(pos.gap)<2 : Math.abs(pos.top-reading)<2,JSON.stringify(pos));
  };
  await atHeight(852);
  for (const height of [774,650,704,790,639]) {
    await ime(height);
    await atHeight(height);
  }
  await ime(520,true);
  await atHeight(520);
  await page.setViewportSize({width:393,height:520});
  await atHeight(520);
  assert.equal(await page.locator('main .chat').evaluate(el=>(el as HTMLElement).style.maxHeight),'');
  await ime(520);
  await page.setViewportSize({width:393,height:852});
  await atHeight(520);
  await ime(690);
  await atHeight(690);
  await ime(852,true);
  await atHeight(852);
  await page.locator('main .bubbles').evaluate(el=>{el.scrollTop=320;});
  await page.locator('main .chat.reading').waitFor();
  await page.evaluate(()=>{
    for (const height of [775,720,590,540,615]) dispatchEvent(new CustomEvent('botmeldAndroidIme',{detail:{height}}));
  });
  await atHeight(615,320);
  await ime(852,true);
  await atHeight(852,320);
  await column.evaluate(el=>{(el as HTMLElement).style.removeProperty('padding-top');});
  const visual = await page.evaluateHandle(()=>{
    const view=visualViewport!;
    let stale=innerHeight;
    Object.defineProperty(view,'height',{configurable:true,get:()=>stale});
    return {lag:(height:number)=>{stale=height;view.dispatchEvent(new Event('resize'));},
      restore:()=>{Reflect.deleteProperty(view,'height');view.dispatchEvent(new Event('resize'));}};
  });
  let lastHeight = 852;
  for (const height of [740,620,520,620,740,852,740,520,740,852]) {
    await visual.evaluate((v,h)=>v.lag(h),lastHeight);
    await page.setViewportSize({width:393,height});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const box = await composer.boundingBox();
    assert.ok(box && box.y+box.height<=height+1 && Math.abs(box.height-controlHeight)<2);
    assert.ok(box.y+box.height>height-35,'stale visual viewport moved the composer twice');
    lastHeight=height;
  }
  await visual.evaluate(v=>v.restore());
  await visual.dispose();
  for (let i=0;i<3;i++) {
    await input.blur();
    await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-chat-input'));
    await input.focus();
    await page.locator('html[data-chat-input]').waitFor();
  }
  await input.fill('保留草稿');
  const activity = (active:boolean) => page.evaluate(active =>
    Reflect.get(window,'frame')({kind:'lifecycle',active}), active);
  const watches = calls.filter(c => c === 'watch').length;
  const draftHeight = await composer.evaluate(el=>el.clientHeight);
  await activity(false);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.phone-target [data-hint="离线暂存"], .network').count(),0);
  assert.equal(await composer.evaluate(el=>el.clientHeight),draftHeight);
  s.app.matters.request({sessionId:'alice',action:'update',id:topic.id,version:1,status:'archived'});
  await s.app.command({kind:'pause',id:'pause_a',sessionId:'alice'});
  await s.chat('alice','withdraw this','remove_me');
  await s.chat('alice','offline message','keep_me');
  await s.app.command({kind:'withdraw',id:'remove',sessionId:'alice',messageId:'remove_me',version:1});
  await activity(true);
  await page.locator('main [data-message="keep_me"]').waitFor();
  assert.equal(await page.getByText('withdraw this').count(),0);
  assert.equal(await page.locator('main [data-message="keep_me"]').count(),1);
  assert.equal(calls.filter(c => c === 'watch').length,watches);
  await until(() => calls.includes('replay') && drafts.includes('保留草稿'));
  await page.locator('main .mine .message-more').first().tap();
  const menu = page.locator('dialog.message-sheet[open]');
  await menu.waitFor();
  assert.equal(await menu.evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-tap-highlight-color')),'rgba(0, 0, 0, 0)');
  await back();
  await menu.waitFor({state:'hidden'});
  await page.locator('main .mine .message-more').first().tap();
  await menu.getByText('选择文本').tap();
  const selection = page.locator('.message-selection');
  await selection.waitFor();
  await back();
  await selection.waitFor({state:'hidden'});
  await page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  // A fast release may carry a newer coordinate than the last drag frame.
  // The direction follows the finger but settling starts at the drawn frame.
  await page.locator('.bot-rail > :first-child').first().waitFor({state:'attached'});
  const releaseJump = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.workspace > .stage')!;
    const send = (type:string, x:number) => {
      const event = new Event(type,{bubbles:true,cancelable:true});
      Object.assign(event,{touches:type==='touchend'?[]:[{clientX:x,clientY:320}],changedTouches:[{clientX:x,clientY:320}]});
      stage.dispatchEvent(event);
    };
    send('touchstart',270);
    send('touchmove',228);
    const last = stage.getBoundingClientRect().left;
    send('touchend',112);
    const animation = stage.getAnimations().find(a=>a.effect instanceof KeyframeEffect &&
      a.effect.getKeyframes().some(k=>k.transform))!;
    animation.currentTime = 0;
    return Math.abs(stage.getBoundingClientRect().left-last);
  });
  assert.ok(releaseJump<1,String(releaseJump));
  await page.locator('[data-bot-rail=open]').waitFor();
  await back();
  await page.waitForFunction(()=>!document.querySelector('[data-bot-rail],[data-rail-drag]'));
  const turns = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.workspace > .stage')!;
    const root = stage.parentElement!;
    const left = () => stage.getBoundingClientRect().left;
    function drag(target:Element, dx:number) {
      const send = (type:string,x:number) => {
        const event = new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[{clientX:x,clientY:320}]});
        target.dispatchEvent(event);
      };
      const before = left();
      send('touchstart',190);
      send('touchmove',190+dx);
      const distance = left()-before;
      send('touchend',190+dx);
      for (const a of stage.getAnimations()) a.currentTime = 12;
      return distance;
    }
    const result = [drag(stage,-110),drag(root,65),drag(root,-65)];
    drag(root,350);
    return result;
  });
  assert.ok(turns.every((dx,i)=>Math.abs(dx-[-110,65,-65][i])<2),JSON.stringify(turns));
  await page.waitForFunction(() => !document.querySelector('[data-bot-rail]'));
  await swipe(307,132);
  await page.locator('[data-bot-rail=open]').waitFor();
  assert.deepEqual(await page.locator('.rail-scroll section header > span').allInnerTexts(),
    ['Worker · 0','委派协作 · 0','定时任务 · 0']);
  assert.deepEqual(await page.locator('.rail-all').allTextContents(),['查看全部','查看全部','查看全部']);
  assert.equal(await page.locator('.rail-toggle-group').count(),0);
  assert.ok(await page.locator('.rail-scroll').evaluate(el=>el instanceof HTMLElement && getComputedStyle(el).scrollbarWidth==='none'
    && el.clientWidth===el.offsetWidth && el.scrollWidth===el.clientWidth));
  await back();
  await page.waitForFunction(() => !document.querySelector('[data-bot-rail]'));
  await page.locator('.phone-head .who').tap();
  await page.locator('[data-bot-rail=open]').waitFor();
  assert.deepEqual(await page.locator('.rail-scroll section header > span').allInnerTexts(),
    ['Worker · 0','委派协作 · 0','定时任务 · 0']);
  await page.getByRole('button',{name:'查看全部 · 定时任务'}).tap();
  const dialog=page.locator('dialog[open]');
  await checkField(dialog.getByRole('searchbox'),490);
  await dialog.getByRole('searchbox').fill('进度');
  await dialog.getByRole('button',{name:'添加提醒',exact:true}).tap();
  await checkField(dialog.locator('textarea:visible'),450);
  await dialog.locator('textarea:visible').fill('第一行\n第二行');
  await checkField(dialog.locator('input[maxlength="80"]:visible'),450);
  await page.setViewportSize({width:393,height:852});
  await dialog.getByRole('button',{name:'关闭窗口'}).tap();
  await dialog.waitFor({state:'hidden'});
  await page.locator('.phone-head .who').tap();
  await page.locator('[data-bot-rail=open]').waitFor();
  // A new finger resting on the moving surface must not pause dismissal.
  const settle = await page.evaluate(async ()=>{
    const root=document.querySelector<HTMLElement>('.workspace')!;
    const stage=root.querySelector<HTMLElement>('.stage')!;
    const rail=root.querySelector<HTMLElement>('.bot-rail')!;
    function send(el:HTMLElement,type:string,x:number) {
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperty(event,'touches',{value:type==='touchend'?[]:[{clientX:x,clientY:300}]});
      el.dispatchEvent(event);
    }
    send(rail,'touchstart',180);
    send(rail,'touchmove',278);
    const release=rail.getBoundingClientRect().left;
    send(rail,'touchend',278);
    send(root,'touchstart',190);
    const inert=stage.inert;
    const running=stage.getAnimations().every(a=>a.playState!=='paused');
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const next=rail.getBoundingClientRect().left;
    send(root,'touchend',190);
    return {release,next,inert,running};
  });
  assert.ok(settle.inert && settle.running && settle.next>settle.release,JSON.stringify(settle));
  await page.waitForFunction(() => !document.querySelector('[data-bot-rail]'));
  await page.locator('.phone-head .who').tap();
  await page.locator('[data-bot-rail=open]').waitFor();
  await back();
  await page.waitForFunction(() => !document.querySelector('[data-bot-rail]'));
  assert.equal(await input.inputValue(),'保留草稿');
  await back();
  await page.locator('[data-phone-view=home]').waitFor();
  assert.equal(calls.includes('background'),false);
  await back();
  await until(() => calls.includes('background'));
  await page.reload();
  await contact.tap();
  assert.equal(await input.inputValue(),'保留草稿');
  assert.equal(calls.filter(c=>c==='pair').length,1);
  await activity(false);
  s.app.matters.request({sessionId:'alice',action:'update',id:topic.id,version:2,status:'active'});
  for (let i=0;i<12;i++) await s.chat('alice','历史消息 '+i+'。'.repeat(120),'history_'+i);
  await activity(true);
  const anchor = page.locator('main [data-message="history_6"]');
  await page.locator('main [data-message="history_11"]').waitFor();
  await page.waitForFunction(()=>!document.querySelector("[data-chat-motion]"));
  await anchor.evaluate(el=>el.scrollIntoView({block:'center'}));
  await page.waitForFunction(()=>document.querySelector('main .chat.reading'));
  // Place both tool surfaces between older and newer messages. Native
  // touch scrolls each surface first, then the log at its two boundaries.
  const block = await anchor.evaluateHandle(el=>{
    const box = document.createElement('div');
    box.className='activity';
    box.innerHTML='<div class="tool"><div class="source"><pre></pre></div><pre class="scroll"></pre></div>';
    for (const pre of box.querySelectorAll('pre')) pre.textContent='test output\n'.repeat(50);
    el.before(box);
    return box;
  });
  for (const index of [0,1]) {
    const pre = page.locator('.activity .tool pre').nth(index);
    await pre.evaluate(el=>el.scrollIntoView({block:'center'}));
    const rect = (await pre.boundingBox())!;
    const y = Math.round(rect.y + rect.height/2);
    const top = () => page.locator('main .bubbles').evaluate(el=>el.scrollTop);
    for (const direction of [1,-1]) {
      await pre.evaluate((el,d)=>{el.scrollTop=d===1 ? el.scrollHeight-el.clientHeight-40 : 40;},direction);
      const before = await top();
      for(let i=0;i<=10;i++) {
        await touch.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',
          touchPoints:[{x:150,y:y-direction*12*i}]});
      }
      await page.waitForFunction(({before,direction})=>
        (document.querySelector('main .bubbles')!.scrollTop-before)*direction>10,{before,direction});
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.ok(await pre.evaluate((el,d)=>d===1 ? el.scrollTop+el.clientHeight>=el.scrollHeight-1 : el.scrollTop<=1,direction));
    }
  }
  await block.evaluate(el=>el.remove());
  await anchor.evaluate(el=>el.scrollIntoView({block:'center'}));
  const start = (await anchor.boundingBox())!.y;
  await activity(false);
  await s.app.command({kind:'withdraw',id:'withdraw_history',sessionId:'alice',messageId:'history_1',version:1});
  await s.chat('alice','新消息','append_end');
  await activity(true);
  await page.locator('main [data-message="append_end"]').waitFor();
  assert.ok(Math.abs((await anchor.boundingBox())!.y-start)<2,'history moved while replaying');
  const latest = page.getByRole('button',{name:'回到最新消息',exact:true});
  await latest.tap();
  await latest.waitFor({state:'hidden'});
  await page.waitForFunction(()=>{
    const log = document.querySelector('main .bubbles')!;
    return log.scrollHeight - log.clientHeight - log.scrollTop <= 2;
  });
  assert.equal(await input.inputValue(),'保留草稿');
  await page.locator('.phone-head .who').tap();
  await page.locator('.rail-topic').getByText('Rail spacing').tap();
  await bar.waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-bot-rail]'));
  const noticeGap=await bar.evaluate(el=>el.getBoundingClientRect().top-document.querySelector('main .chat > .notice')!.getBoundingClientRect().bottom);
  assert.ok(noticeGap>=0 && noticeGap<=8,String(noticeGap));
  await bar.getByRole('button',{name:'返回完整对话'}).tap();
  await bar.waitFor({state:'detached'});
  await back();
  await page.locator('[data-phone-view=home]').waitFor();
  await page.locator('.mobile-tabs .update-dot').waitFor();
  await page.getByRole('button',{name:'我的',exact:true}).tap();
  await activity(false);
  publishVisuals(s.store, [...builtinOverrides().filter(p => p.type === 'theme'), ...sampleVisuals]);
  await activity(true);
  await until(() => visualManifest(s.store, device!.id).received, 6000);
  assert.equal(visualManifest(s.store, windows.id).received, false);
  const sea = page.getByRole('button',{name:'浅海',exact:true});
  await sea.waitFor();
  await page.waitForFunction(() => !!document.body.style.getPropertyValue('--bm-paper'));
  await sea.tap();
  await page.waitForFunction(() => ['#065E70','#75D9EF'].includes(document.body.style.getPropertyValue('--bm-accent')));
  await activity(false);
  publishVisuals(s.store, []);
  await activity(true);
  await sea.waitFor({state:'detached'});
  await page.waitForFunction(() => !document.body.style.getPropertyValue('--bm-accent'));
  await page.locator('.mobile-options').getByText('关于与更新').tap();
  await page.getByRole('switch',{name:'发现新版本时自动下载'}).check();
  await page.getByRole('button',{name:'安装更新'}).waitFor();
  assert.equal(calls.filter(c=>c==='androidDownload').length,2);
  assert.equal(calls.filter(c=>c==='androidInstall').length,1);
  assert.equal(calls.includes('iosCatalog'),false);
  assert.deepEqual(errors,[]);
});

test('android captures the first frames before status and never sends a cancelled press', async t => {
  const browser = await chromium.launch({executablePath:process.env.BM_CHROMIUM});
  t.after(() => browser.close());
  await checkCapture(browser,'android');
});
