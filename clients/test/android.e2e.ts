// Chromium exercises the bundled Capacitor entry. Native HTTPS is covered by TransportTest.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { connected, request } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { inviteText, type Params } from '../src/platform.ts';

test('Android boots from Capacitor, pairs, resumes, and unwinds dialogs, rail and chat before background', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('alice','Alice');
  await s.chat('alice','Hello from a phone');
  await until(() => s.replies('alice').at(-1)?.status === 'complete');
  const browser = await chromium.launch({executablePath:process.env.BM_CHROMIUM});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:393,height:852},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(7000);
  const errors: string[] = [], calls: string[] = [];
  page.on('pageerror',e=>errors.push(e.message));
  const invitation = await s.invite();
  let paired = false;
  const device = await s.pair('android');
  let drafts = '';
  await page.exposeFunction('invoke', async (args:Params) => {
    const action = String(args.action);
    calls.push(action);
    if (action === 'pair') {
      assert.equal(args.inviteId, invitation.inviteId);
      assert.equal(args.origin, 'https://example.invalid/service');
      paired = true;
    }
    if (action === 'pair' || action === 'restore') return paired ? {
      origin:'https://example.invalid/service',instanceId:invitation.instanceId,deviceId:device.id,
      name:'Android',manage:false,persistent:true,
    } : null;
    if (action === 'api') return request(device.c,'/'+args.path,args.body ? JSON.parse(String(args.body)) : undefined);
    if (action === 'replay') return request(device.c,'/events?after='+args.after+'&limit=64');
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
        if (args.action === 'watch') setTimeout(()=>window.frame({
          kind:'socket',name:'events',key:args.key,state:'ready'
        }),0);
        return {data:await window.invoke(args)};
      }
    };
  `});
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://localhost') return route.abort();
    return route.fulfill({path:join('build/ui',url.pathname === '/' ? 'index.html' : url.pathname)});
  });
  await page.goto('https://localhost/');
  const back = () => page.evaluate(() => Reflect.get(window,'frame')({kind:'back'}));
  assert.equal(await page.getByLabel('设备名称').inputValue(),'Android');
  assert.equal(await page.locator('.connection-method').count(),0);
  await page.getByLabel('服务器地址').fill('https://example.invalid/service/');
  await page.getByLabel('一次性配对码').fill(inviteText(invitation));
  await page.getByRole('button',{name:'连接工作台',exact:true}).tap();
  const contact = page.locator('.mobile-record').filter({hasText:'Alice'});
  await contact.tap();
  const input = page.locator('main #message');
  await input.fill('保留草稿');
  const activity = (active:boolean) => page.evaluate(active =>
    Reflect.get(window,'frame')({kind:'lifecycle',active}), active);
  const watches = calls.filter(c => c === 'watch').length;
  await activity(false);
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
  await back();
  await menu.waitFor({state:'hidden'});
  await page.locator('main .mine .message-more').first().tap();
  await menu.getByText('选择文本').tap();
  const selection = page.locator('.message-selection');
  await selection.waitFor();
  await back();
  await selection.waitFor({state:'hidden'});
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
  assert.equal(calls.includes('iosCatalog'),false);
  assert.deepEqual(errors,[]);
});
