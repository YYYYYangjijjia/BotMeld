// node test/protection.e2e.mjs. Production React sheets, entirely synthetic services, no Server.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const fixture = `
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Context} from './context.ts';
import {setLocale} from './locale.ts';
import {Sheets} from './Sheets.tsx';
import {ProtectionLink} from './ProtectedServices.tsx';
import './palette.css';
import './app.css';
import './forms.css';
import './responsive.css';
const server = window.server = {
  version: 7,
  services: [
    {id:'one', name:'Demo', enabled:true, description:'Testing', listeners:[{protocol:'tcp',port:12345}]},
    {id:'two', name:'Demo 2', enabled:false, units:['demo-two.service']},
  ],
  pending: [],
};
window.writes = [];
const api = {async call(route, params) {
  if (route === 'protectedServices') return structuredClone(server);
  if (route !== 'saveProtectedServices') throw Error('unexpected call');
  window.writes.push(params);
  if (window.fail) throw Error(window.fail);
  if (params.version !== server.version) throw Error('stale_settings');
  if (params.toggles) {
    for (const toggle of params.toggles) Object.assign(server.services.find(s=>s.id===toggle.id),toggle);
    server.version++;
  } else {
    const entry = server.pending.find(p=>p.id===params.proposalId);
    if (entry.command && params.approve) entry.approved = true;
    else server.pending = server.pending.filter(p=>p!==entry);
  }
  return structuredClone(server);
}};
function App() {
  const [stack, pages] = useState([]);
  const [version, sync] = useState(0);
  const [manager, manage] = useState(true);
  const [notice, say] = useState('');
  window.manage = manage;
  window.sync = () => sync(v=>v+1);
  const close = () => {
    const guard = stack.at(-1)?.controls?.current;
    if (guard) guard.leave(()=>pages([]));
    else pages([]);
  };
  const home = {protectedServices: window.legacy ? undefined : {version:server.version,revision:version,pending:server.pending.length}};
  window.historySteps = steps => pages([{kind:'issue',issue:{
      phase:'submitted',path:[],request:{kind:'approval',operation:'command',detail:'Demo'},
      timeline:steps.map(([phase,reason],seq)=>({phase,reason,seq,at:Date.now()})),
  }}]);
  const value = {api,home,pending:[],online:true,phone:innerWidth<520,data:{account:{manage:manager}},
    client:{schedule:window.sync},open:p=>pages([p]),close,back:close,say};
  return <Context value={value}>
    <ProtectionLink/>
    {stack.length>0 && <Sheets stack={stack} snack={notice && <div className="toast">{notice}</div>}/>}
  </Context>;
}
setLocale(window.lang);
createRoot(document.querySelector('#root')).render(<App/>);
`;
const { outputFiles } = await build({
  stdin: { contents: fixture, loader: 'tsx', resolveDir: join(process.cwd(), 'src') },
  bundle: true,
  jsx: 'automatic',
  outdir: 'fixture',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'no-pdf',
      setup(b) {
        b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }));
      },
    },
  ],
});
const browser = await chromium.launch({ executablePath: process.env.BM_CHROMIUM });
try {
  for (const phone of [false, true]) {
    const page = await browser.newPage({
      viewport: phone ? { width: 375, height: 667 } : { width: 1280, height: 800 },
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
    );
    await page.evaluate((p) => {
      document.body.className = p ? 'pal-mist light' : 'pal-astral dark';
      window.lang = p ? 'en' : 'zh-CN';
    }, phone);
    await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text });
    await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text });
    const button = (zh, en) => page.getByRole('button', { name: phone ? en : zh, exact: true });
    const click = (locator) => (phone ? locator.tap() : locator.click());
    const open = () => click(page.locator('#root > .item'));
    const save = button('保存', 'Save');
    const toggle = page.getByRole('switch', { name: 'Demo', exact: true });
    const noOverflow = async () =>
      assert.equal(await page.locator('.sheet-body').evaluate((e) => e.scrollWidth <= e.clientWidth), true);
    await open();
    await page.getByText('Testing · TCP 12345').waitFor();
    await noOverflow();
    assert.equal(await save.isDisabled(), true);
    await click(toggle);
    await click(page.getByRole('switch', { name: 'Demo 2' }));
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    for (const exit of [button('关闭窗口', 'Close window'), button('刷新', 'Refresh')]) {
      await click(exit);
      await click(button('继续编辑', 'Keep editing'));
      assert.equal(await toggle.isChecked(), false);
    }
    await page.evaluate(() => {
      window.fail = 'protection_invalid';
    });
    await click(save);
    await page
      .getByRole('alert')
      .filter({ hasText: /无效|Invalid/ })
      .waitFor();
    assert.equal(await toggle.isChecked(), false);
    await page.evaluate(() => {
      window.fail = '';
    });
    await click(save);
    await page
      .locator('.toast')
      .filter({ hasText: /已保存|saved/ })
      .waitFor();
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), {
      version: 7,
      toggles: [
        { id: 'one', enabled: false },
        { id: 'two', enabled: true },
      ],
    });
    await click(toggle);
    await page.evaluate(() => {
      window.server.version++;
      window.server.services[0].name = 'Device B';
      window.sync();
    });
    await page
      .getByRole('alert')
      .filter({ hasText: /其他设备|another device/ })
      .waitFor();
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await save.isDisabled(), true);
    await click(button('刷新', 'Refresh'));
    await click(button('放弃更改', 'Discard change'));
    await page.getByRole('switch', { name: 'Device B' }).waitFor();
    await page.evaluate(() => {
      const actor = 'Demo Bot',
        at = Date.now(),
        baseVersion = window.server.version;
      window.server.pending = [
        {
          id: 'new',
          summary: 'Proposal',
          actor,
          at,
          baseVersion,
          changes: [{ before: { name: 'Device B' }, after: { name: 'Changed' } }],
        },
        {
          id: 'once',
          summary: 'Test',
          actor,
          at,
          baseVersion,
          changes: [],
          command: 'echo mocked',
          cwd: '/example',
        },
      ];
      window.sync();
    });
    const review = page.locator('.protection-review');
    await click(review.first().locator('summary'));
    await review
      .first()
      .getByText(/"Changed"/)
      .waitFor();
    await click(button('批准变更', 'Approve changes'));
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), {
      version: 9,
      proposalId: 'new',
      approve: true,
    });
    await click(review.last().locator('summary'));
    await page.getByText('echo mocked').waitFor();
    await noOverflow();
    await click(button('批准本次', 'Approve once'));
    await click(button('撤销本次授权', 'Revoke approval'));
    assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), {
      version: 9,
      proposalId: 'once',
      approve: false,
    });
    await click(page.getByRole('switch', { name: 'Device B' }));
    await page.evaluate(() => {
      window.server.version++;
    });
    await click(save);
    await page
      .getByRole('alert')
      .filter({ hasText: /其他设备|another device/ })
      .waitFor();
    assert.equal(await page.getByRole('switch', { name: 'Device B' }).isChecked(), true);
    assert.equal(await save.isDisabled(), true);
    await page.keyboard.press('Escape');
    await click(button('放弃更改', 'Discard change'));
    await open();
    await page.evaluate(() => window.manage(false));
    await page.getByText(phone ? 'Read only' : '只读', { exact: true }).waitFor();
    assert.equal(await page.getByRole('switch').first().isDisabled(), true);
    assert.equal(await save.count(), 0);
    await click(button('关闭窗口', 'Close window'));
    await page.evaluate(() => {
      window.legacy = true;
      window.sync();
    });
    await page.locator('#root > .item').waitFor({ state: 'hidden' });
    await page.evaluate(() =>
      window.historySteps([
        ['open', 'engine_approval'],
        ['open', 'owner_review'],
        ['open', 'owner_started'],
        ['open', 'owner_decided'],
        ['received', 'owner_decided'],
        ['submitted', 'unknown_future_code'],
        ['observed'],
      ]),
    );
    const steps = page.locator('.milestones > div > span');
    await steps.first().waitFor();
    assert.deepEqual(
      await steps.allTextContents(),
      phone
        ? [
            'Engine requested approval',
            'Sent to the responsible Bot',
            'Responsible Bot started reviewing',
            'Responsible Bot made a decision',
            'Received',
            'Sent to engine',
            'Engine responded',
          ]
        : [
            '引擎申请授权',
            '已转交负责人',
            '负责人开始处理',
            '负责人已作决定',
            '已接收',
            '已提交引擎',
            '引擎已响应',
          ],
    );
    await noOverflow();
    assert.deepEqual(errors, []);
    console.log(phone ? 'Phone EN light' : 'Desktop ZH dark', 'passed');
    await page.close();
  }
} finally {
  await browser.close();
}
