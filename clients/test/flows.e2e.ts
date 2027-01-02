import { clip as testClip } from './video-fixture.ts';
import { publishVisuals } from '../../server/src/visuals.ts';
import { builtinOverrides, sampleVisuals } from '../../server/test/visual-fixture.ts';
import {catalog} from '../../server/test/extension-fixture.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Target } from '../../server/src/monitors/probes.ts';
import { engineFixture } from '../../server/test/chat-fixture.ts';
import { Harness } from '../../server/src/harness.ts';
import { serverFolders } from '../../server/src/project-files.ts';
import { connected } from '../../server/test/connected.ts';
import { until } from '../../server/test/util.ts';
import { desktop, pair } from './desktop.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

async function open(t: TestContext, monitors: Target[] = [], engines = false, folder?: string, extensions?:import('../../server/src/connections.ts').Extensions, jobs?:import('../../server/src/work/jobs.ts').JobOptions) {
  let batchTime: number | undefined;
  const s = await connected(t, () => batchTime ?? Date.now(), monitors, undefined, engines ?
    { chatEngines: engineFixture(t), harness: {},extensions } : jobs?{jobs,harness:{network:true}}:extensions?{extensions}:undefined, folder ? serverFolders(folder, []) : undefined);
  t.after(() => s.server.close());
  const sid = s.cmd('home', 'project', {
    projectId: 'sample',
    name: '课题组',
    coordinatorName: 'Alice',
    team: [{ name: 'Bob', title: '数据分析' }],
  }).sessionId;
  s.w.register('papers', '论文助手');
  const d = await desktop();
  const p = d.page;
  t.after(d.close);
  const sheet = p.locator('dialog .sheet-body:not([hidden])');
  const button = (name: string) => p.getByRole('button', { name, exact: true });
  const composer = p.getByRole('textbox', { name: '消息', exact: true });
  const send = async (text: string) => {
    await composer.fill(text);
    await composer.press('Enter');
  };
  const tab = (name: string) => p.locator('.tabs').getByRole('button', { name, exact: true });
  const see = async (text: string) => p.locator('main .theirs').filter({ hasText: text }).last().waitFor();
  const contact = (name: string) => p.locator('nav .identity').filter({ hasText: name }).first();
  const close = () => button('关闭窗口').click();
  const closed = () => p.locator('dialog').waitFor({ state: 'hidden' });
  const mark = async (name: string) => {
    await p.locator('.who').filter({ hasText: name }).waitFor();
  };
  const read = (what: string) => p.locator('main .mine').filter({ hasText: what }).last();
  await d.size(1440, 900);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await mark('Alice');
  // Keep the deadline in the future for every insert, even if CI stalls
  // between synchronous SQLite writes. Use real time again for delivery.
  const remindTogether = async (alerts: {id:string; text:string}[]) => {
    batchTime = Date.now();
    const at = batchTime + 150;
    try {
      for (const {id,text} of alerts)
        s.app.work.board.command({kind:'remind', sessionId:sid, mode:'alert', id, text, at});
    } finally {
      batchTime = undefined;
    }
    await until(() => Date.now() >= at);
    await s.app.sweep();
  };
  return { ...s, ...d, sid, p, sheet, button, composer, send, tab, see, contact, close, closed, mark, read, remindTogether };
}

test('desktop form footers share dialog glass and shield scrolling fields only while pinned', async t => {
  const { p, button, sheet, size, shot, close, closed } = await open(t, [], true);
  await size(1080, 580);
  for (const dark of [true, false]) {
    await p.evaluate(dark => Object.assign(localStorage, { palette: 'inkrose', dark: String(dark) }), dark);
    await p.reload();
    await button('查看 Codex 模型与额度').click();
    await sheet.getByLabel('对话引擎').selectOption('antigravity');
    const actions = sheet.locator('form > footer.actions').last();
    await actions.waitFor();
    await sheet.getByText('Gemini Models').waitFor();
    await sheet.evaluate(el => { el.scrollTop = 0; });
    await p.waitForFunction(() => {
      const el = document.querySelector('.sheet-engine footer.actions');
      return el && getComputedStyle(el, '::before').content !== 'none';
    });
    await shot('engine-pinned-' + (dark ? 'dark' : 'light'));
    await sheet.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await p.waitForFunction(() => getComputedStyle(document.querySelector('.sheet-engine footer.actions')!, '::before').content === 'none');
    assert.equal(await actions.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await shot('engine-footer-' + (dark ? 'dark' : 'light'));
    await close();
    await closed();
    await button('成员设置').click();
    await sheet.locator('footer.actions').first().waitFor();
    assert.equal(await sheet.locator('footer.actions').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await close();
    await closed();
  }
});

test('member permissions lead to editable global grants and chat engines use separate model catalogs', {timeout: 40000}, async t => {
  const {app, sid, p, button, sheet, send, see, closed, close, l} = await open(t, [], true);
  await button('设置').click();
  await sheet.getByText('服务器与设备', {exact:true}).click();
  await sheet.locator('summary').filter({hasText:'切换连接'}).click();
  await sheet.getByLabel('SSH 主机').fill('-F');
  await button('切换到 SSH').click();
  await sheet.getByRole('alert').waitFor();
  await close();
  await closed();
  await button('成员设置').click();
  await sheet.getByLabel('派工偏好').fill('写代码优先使用 Codex');
  await button('保存').click();
  await closed();
  await until(() => l.actor(sid)?.delegation === '写代码优先使用 Codex');
  await button('成员设置').click();
  await sheet.getByText('工作能力与 Skills').click();
  await sheet.getByText('上下文压缩策略').click();
  const policyField = (label: string) => sheet.getByLabel(label, {exact:true});
  for (const engine of ['Antigravity', 'Codex'])
    assert.match(await policyField(engine).locator('option:checked').innerText(), /关闭闲置压缩/);
  assert.match(await policyField('Claude Code').locator('option:checked').innerText(), /60 分钟/);
  assert.match(await policyField('Codex Worker').locator('option:checked').innerText(), /仅频繁压缩且保留量大时/);
  await policyField('Codex').selectOption('120');
  await policyField('Codex Worker').selectOption('0');
  await sheet.getByLabel('Antigravity',{exact:true}).selectOption('30');
  await sheet.getByLabel('Antigravity 原生自动压缩线').selectOption('400000');
  await sheet.getByLabel('Claude 原生自动压缩窗口').selectOption('300000');
  await button('保存').click();
  await until(() => app.harness!.idlePolicy(l.actor(sid)!).antigravity === 30);
  assert.equal(app.harness!.idlePolicy(l.actor(sid)!).claudeWindow,300000);
  assert.equal(app.harness!.idlePolicy(l.actor(sid)!).codex,120);
  assert.equal(app.harness!.idlePolicy(l.actor(sid)!).codexRotation,0);
  await sheet.getByText('上下文压缩策略').click();
  assert.equal(await policyField('Codex').inputValue(),'120');
  assert.equal(await policyField('Codex Worker').inputValue(),'0');
  assert.equal(await sheet.getByLabel('Antigravity',{exact:true}).inputValue(),'30');
  assert.equal(await sheet.getByLabel('Antigravity 原生自动压缩线').inputValue(),'400000');
  await button('跟随上级').click();
  await button('保存').click();
  await until(() => app.harness!.idlePolicy(l.actor(sid)!).antigravity === 0);
  assert.equal(app.harness!.idlePolicy(l.actor(sid)!).codex,0);
  assert.equal(app.harness!.idlePolicy(l.actor(sid)!).codexRotation,1);
  const apps = sheet.getByRole('switch', {name:'Codex 应用'});
  assert.ok(await apps.isDisabled());
  await sheet.getByText('管理全局默认权限').click();
  const review = sheet.getByLabel('Codex 审批方式');
  // Wait for the global form, not the outgoing member's read-only switch.
  await review.waitFor();
  const network = sheet.getByRole('switch',{name:'命令联网'});
  assert.equal(await network.isChecked(),false);
  await network.check();
  assert.equal(await sheet.getByRole('switch',{name:'网上搜索'}).isChecked(),true);
  assert.equal(await review.inputValue(), 'auto');
  await review.selectOption('manual');
  await apps.check();
  await button('保存').click();
  await sheet.getByText('Alice',{exact:true}).first().waitFor();
  await sheet.locator('input[aria-label="Codex 应用"]:enabled:checked').waitFor();
  await sheet.locator('input[aria-label="命令联网"]:enabled:checked').waitFor();
  await network.uncheck();
  await apps.uncheck();
  await button('保存').click();
  await until(()=>app.harness!.read({memberId:l.actor(sid)!.id}).items[4]!.custom);
  assert.equal(app.harness!.read({}).review,'manual');
  assert.equal(app.harness!.read({}).network?.enabled,true);
  assert.equal(app.harness!.read({memberId:l.actor(sid)!.id}).network?.enabled,false);
  await close();
  await closed();
  await button('查看 Codex 模型与额度').click();
  await sheet.getByLabel('对话引擎').selectOption('claude');
  await sheet.getByLabel('模型',{exact:true}).selectOption('sonnet');
  await button('保存').click();
  await closed();
  await button('查看 Claude Code 模型与额度').waitFor();
  const attach = async (name: string) => {
    await p.getByLabel('选择文件').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('sample') });
    await button('移除 ' + name).waitFor();
    assert.equal(await p.getByText(/可读取 UTF-8 文本|图片合计最多 2 MiB/).count(), 0);
  };
  await attach('claude.txt');
  await send('say hello');
  await see('Claude');
  await button('查看 Claude Code 模型与额度').click();
  await sheet.getByText(/剩余 50%/).waitFor();
  await sheet.getByLabel('对话引擎').selectOption('antigravity');
  await sheet.getByText('Test plan').waitFor();
  await sheet.getByText('Gemini Models').waitFor();
  await sheet.getByText(/剩余 40%/).waitFor();
  await sheet.getByLabel('模型',{exact:true}).selectOption('gem');
  await button('保存').click();
  await closed();
  await button('查看 Antigravity 模型与额度').waitFor();
  await attach('gem.txt');
  await send('long-lived context');
  await see('Gem');
  assert.deepEqual(app.uploads.list('server').items.map(f => f.name).sort(), ['claude.txt', 'gem.txt']);
});

test('usage breakdown follows the chosen engine on desktop and phone', {timeout:40000}, async t => {
  const { p, size, sheet, button, send, see, close, closed } = await open(t, [], true);
  await send('meter-fixture');
  await see('meter-fixture');
  await button('查看 Codex 模型与额度').click();
  const expand = sheet.locator('.engine-usage > summary');
  await expand.click();
  const report = sheet.locator('.usage-report');
  await report.getByText('有用量记录 1/1 轮 · 工具启动 1 次').first().waitFor();
  assert.deepEqual(await report.locator('dl').first().locator('dd').allTextContents(), ['30','7','90','—']);
  await sheet.getByLabel('用量统计周期').selectOption('1');
  await report.locator('summary').filter({hasText:'Alice'}).click();
  await report.getByText('恢复 0 轮 · 后台唤醒 0 轮').waitFor();
  await sheet.getByLabel('对话引擎').selectOption('claude');
  await report.getByText('这段时间没有受管会话的执行记录。').waitFor();
  await close();
  await closed();
  await size(375,667);
  await p.locator('.phone-balance').click();
  await expand.click();
  await report.getByText('有用量记录 1/1 轮 · 工具启动 1 次').first().waitFor();
  assert.ok(await report.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
});

test('a quota-blocked message can switch models and receive one answer', {timeout:40000}, async t=>{
  const {p,size,sheet,button,closed,send,see} = await open(t,[],true);
  await size(375,667);
  const meter=p.locator('.phone-balance');
  await meter.click();
  await sheet.getByLabel('对话引擎').selectOption('antigravity');
  await sheet.getByLabel('模型',{exact:true}).selectOption('gem');
  await button('保存').click();
  await closed();
  await send('quota-test');
  await meter.filter({hasText:/^0%$/}).waitFor();
  await p.getByText('查看额度',{exact:true}).click();
  await sheet.getByText(/切换到其他模型后/).waitFor();
  await sheet.getByLabel('模型',{exact:true}).selectOption('gem-high');
  await button('保存').click();
  await closed();
  await see('Gem');
  // The mounted home lists can still show the previous message preview.
  assert.equal(await p.locator('main .mine').filter({hasText:'quota-test'}).count(),1);
  assert.equal(await p.locator('main .theirs').filter({hasText:'Gem'}).count(),1);
  assert.equal(await p.getByText(/Individual quota reached/).count(),0);
});

test('phone model meter follows the current engine, its default pool and live receipts', {timeout:40000}, async t => {
  const {p, size, sheet, button, closed, send, see, shot} = await open(t, [], true);
  await size(375,667);
  const meter = p.locator('.phone-balance');
  const expectIcon = async (glyph: string) => {
    assert.equal(await meter.locator('svg.lucide').count(), 1);
    assert.equal(await meter.locator('svg.lucide-' + glyph).count(), 1, glyph);
  };
  const pick = sheet.getByLabel('对话引擎');
  const model = sheet.getByLabel('模型',{exact:true});
  const save = async () => { await button('保存').click(); await closed(); };
  // Codex fixture has 83% left in its short window but no weekly allowance.
  await meter.filter({hasText:/^0%$/}).click();
  await expectIcon('code-xml');
  await pick.selectOption('claude');
  await model.selectOption('sonnet');
  await sheet.getByText(/剩余 93%/).waitFor();
  await save();
  await meter.filter({hasText:'93%'}).waitFor();
  assert.match(await meter.getAttribute('aria-description') ?? '', /Claude Code · Sonnet/);
  await expectIcon('asterisk');
  await send('test');
  await see('Claude');
  await meter.filter({hasText:'50%'}).click();
  await sheet.getByText(/剩余 89%/).waitFor();
  await pick.selectOption('antigravity');
  await sheet.getByText(/跟随引擎 · Gemini/).waitFor();
  await save();
  await meter.filter({hasText:'40%'}).click();
  await expectIcon('sparkles');
  await model.selectOption('claude-sonnet-5-5-high');
  await sheet.locator('section h3').first().filter({hasText:'Claude and GPT models · 所选模型'}).waitFor();
  await sheet.getByText(/剩余 81%/).scrollIntoViewIfNeeded();
  await shot('phone-039-model');
  await save();
  await meter.filter({hasText:'81%'}).waitFor();
  assert.match(await meter.getAttribute('aria-description') ?? '', /Antigravity · Claude Sonnet/);
  // A Claude model served through Antigravity still uses Antigravity's pool.
  await expectIcon('sparkles');
  await p.getByText('已保存，下轮执行生效').waitFor({state:'hidden'});
  await shot('phone-039-balance');
  await meter.click();
  await pick.selectOption('codex');
  await save();
  await meter.filter({hasText:/^0%$/}).waitFor();
  await expectIcon('code-xml');
});

test('about and update controls are independent of server pairing', async (t) => {
  const { page, close } = await desktop();
  t.after(close);
  await page.locator('summary').filter({ hasText: '关于与更新' }).click();
  await page.getByText('开发环境已关闭自动更新。').waitFor();
  assert.equal(await page.getByRole('button', { name: '检查更新' }).count(), 0);
  if (process.platform === 'win32' || process.platform === 'linux')
    assert.ok((await page.locator('.welcome').boundingBox())!.y > 0);
});

test(
  'native window controls follow all official palettes and leave the workbench and dialogs below the caption',
  { timeout: 25000, skip: process.platform !== 'win32' && process.platform !== 'linux' },
  async (t) => {
    const { p, instance, size, button } = await open(t);
    const height = await p.locator('.title-bar').evaluate(bar => {
      const drag = (el: Element) => getComputedStyle(el).getPropertyValue('-webkit-app-region');
      const controls = bar.querySelector('.window-pin')!;
      const strip = bar.querySelector('.bar-drag')!;
      return drag(bar)==='none' && drag(strip)==='drag' && drag(controls)==='no-drag' &&
        strip.getBoundingClientRect().right < controls.getBoundingClientRect().left &&
        controls.getBoundingClientRect().right < innerWidth-60
        ? bar.getBoundingClientRect().height : 0;
    });
    assert.equal(height, 34);
    assert.equal((await p.locator('nav.left').boundingBox())!.y, 0);
    assert.equal((await p.locator('.stage').boundingBox())!.y, height);
    const seen = new Set<string>();
    for (const theme of ['暖陶', '星砚雅青', '雾蓝', '绯樱砚', '墨韵白', '紫藤雾', '暮紫青柠', '石绿鎏金', '莓粉青柠', '烟粉墨银']) {
      await p.locator('.nav-bottom .palette-trigger').click();
      await button(theme).focus();
      await button(theme).click();
      for (let i = 0; i < 2; i++) {
        await button('切换明暗').click();
        const expected = await p.evaluate(() => getComputedStyle(document.body).getPropertyValue('--side').trim());
        const native = await instance.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.getBackgroundColor(),
        );
        assert.equal(native.toLowerCase(), expected.toLowerCase());
        seen.add(await p.evaluate(() => document.body.className));
      }
    }
    assert.equal(seen.size, 20);
    await button('设置').click();
    await size(800, 530);
    const dialog = p.locator('dialog[open]');
    await dialog.waitFor();
    assert.ok((await dialog.boundingBox())!.y >= height);
  },
);
test(
  'desktop notification settings require a display receipt and allow an explicit retest',
  { timeout: 26000, skip: process.platform !== 'linux' },
  async (t) => {
    const { p, instance, button } = await open(t);
    await instance.evaluate(({ Notification }) => {
      Object.defineProperty(Notification, 'isSupported', { value: () => true });
      Object.defineProperty(Notification.prototype, 'show', {
        value: function (this: Electron.Notification) {
          this.emit('failed', {}, 'simulated refusal');
        },
        configurable: true,
      });
    });
    await button('设置').click();
    await p.getByRole('button', { name: /关于与更新/ }).click();
    await p.getByText('开发环境已关闭自动更新。').waitFor();
    await button('关闭窗口').click();
    await button('设置').click();
    const toggle = p.getByRole('switch', { name: '桌面通知' });
    await toggle.click();
    await p.getByText(/没有收到系统显示通知/).waitFor();
    assert.equal(await toggle.isChecked(), false);
    await instance.evaluate(({ Notification }) => {
      Object.defineProperty(Notification.prototype, 'show', {
        value: function (this: Electron.Notification) {
          this.emit('show', {});
        },
      });
    });
    await toggle.click();
    await button('测试通知').waitFor();
    await button('测试通知').click();
    await p.getByText('系统已接受测试通知').last().waitFor();
    assert.equal(await toggle.isChecked(), true);
    await toggle.click();
    await button('测试通知').waitFor({ state: 'hidden' });
  },
);

test(
  'private uploads stay with the selected Bot, recover screenshots, save verified bytes and protect pinned files',
  { timeout: 52000 },
  async (t) => {
    const {
      p,
      instance,
      button,
      composer,
      contact,
      sheet,
      send,
      see,
      mark,
      close,
      closed,
      shot,
      root,
      app,
      size,
      tab,
    } = await open(t);
    const note = Buffer.from('# 内容核对\n\n样本数 42\n' + '列名\n'.repeat(48000));
    await p
      .getByLabel('选择文件')
      .setInputFiles({ name: '样本.md', mimeType: 'text/markdown', buffer: note });
    await button('移除 样本.md').waitFor();
    await p.locator('.scope').click();
    assert.equal(await p.locator('.staged').count(), 0);
    assert.equal(await button('添加附件').count(), 0);
    await contact('Bob').click();
    await mark('Bob');
    assert.equal(await p.locator('.staged').count(), 0);
    await contact('Alice').click();
    await mark('Alice');
    await button('移除 样本.md').waitFor();
    assert.equal(app.uploads.list('server').used, 0);
    await instance.evaluate(async ({ clipboard, nativeImage, ClipboardItem }) => {
      const png = nativeImage.createFromBitmap(Buffer.alloc(256, 180), { width: 8, height: 8 }).toPNG();
      await clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
      ]);
    });
    await composer.press('Control+v');
    await p.locator('.pick img').waitFor();
    await p.waitForFunction(() => !!document.querySelector<HTMLImageElement>('.pick img')?.naturalWidth);
    await shot('attachments');
    await send('check-upload');
    await see(note.length + ' file, ');
    await see(' image');
    await p.locator('main .mine .sent-image .chat-thumb img').waitFor();
    await tab('文件').click();
    await p.locator('aside .file-heading').waitFor({ state: 'hidden' });
    await p.locator('aside .item:visible').filter({ hasText: '样本.md' }).click();
    await p.locator('aside').getByText('预览附件').click();
    await p.locator('aside pre.file-view').filter({ hasText: '样本数 42' }).waitFor();
    await tab('总览').click();
    await p.locator('.file-link').filter({ hasText: '样本.md' }).click();
    await button('预览附件').click();
    await sheet
      .getByText(/样本数 42/)
      .first()
      .waitFor();
    const saved = join(root, 'received.md');
    await instance.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, saved);
    await button('保存副本').click();
    await p.getByText('已保存副本').last().waitFor();
    assert.deepEqual(readFileSync(saved), note);
    await button('本对话的附件').click();
    const entry = sheet.locator('.cache-entry').filter({ hasText: '样本.md' });
    await entry.getByLabel('保留附件').click();
    await entry.getByLabel('取消保留').waitFor();
    assert.equal(await entry.getByLabel('清理 样本.md').isDisabled(), true);
    await entry.getByLabel('取消保留').click();
    await entry.getByLabel('保留附件').waitFor();
    await size(390, 844);
    await shot('attachment-cache');
    await button('修改缓存上限').click();
    await sheet.getByRole('spinbutton').fill('768');
    await button('保存').click();
    await until(() => app.uploads.list('server').limit === 768 * 1048576);
    await entry.getByLabel('清理 样本.md').click();
    await button('确认清理').click();
    await entry.waitFor({ state: 'hidden' });
    await close();
    await closed();
    await p.locator('main .file-link').filter({ hasText: '已清理' }).waitFor();
    await p.locator('.file-link').filter({ hasText: '样本.md' }).click();
    await sheet.getByText(/原件已清理/).waitFor();
    await close();
    assert.deepEqual(readFileSync(saved), note);
  },
);

test('sent pictures show inline, retain file actions and open originals only on demand', { timeout: 35000 }, async t => {
  const { p, app, sid, state, send, button, contact, mark, sheet, close, closed, composer, shot, tab } = await open(t);
  const image = readFileSync(new URL('../../docs/images/gpu-zh-dark.png', import.meta.url));
  const first = 'monitor-2026-12-25-123456789abcdef.png';
  const second = '日间.png';
  const requests: string[] = [];
  const generated: string[] = [];
  const remote = app.uploads.thumbnail.bind(app.uploads);
  app.uploads.thumbnail = (ref) => {
    generated.push(ref.id);
    return remote(ref);
  };
  const command = app.uploads.command.bind(app.uploads);
  app.uploads.command = (device, data) => {
    if ((data as { kind: string }).kind === 'read') requests.push((data as { id: string }).id);
    return command(device, data);
  };
  const large = Buffer.concat([image, Buffer.alloc(3 * 1024 * 1024)]);
  await p.getByLabel('选择文件').setInputFiles({ name: first, mimeType: 'image/png', buffer: large });
  await send('帮我看一下显卡使用情况。');
  const thumbnails = p.locator('main .mine .sent-image .chat-thumb img');
  await thumbnails.first().waitFor();
  assert.ok(await thumbnails.first().evaluate(async el => {
    const img = el as HTMLImageElement;
    await img.decode();
    return img.src.startsWith('data:image/webp;') && img.naturalHeight === 449 && img.naturalWidth === 398;
  }));
  assert.ok(await thumbnails.first().evaluate(el =>
    Math.abs(el.getBoundingClientRect().width - el.closest('button')!.getBoundingClientRect().width) < 1));
  await contact('Bob').click();
  await mark('Bob');
  await contact('Alice').click();
  await mark('Alice');
  await thumbnails.first().waitFor();
  await p.getByLabel('选择文件').setInputFiles([
    { name: first, mimeType: 'image/png', buffer: image },
    { name: '说明.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    { name: second, mimeType: 'image/png', buffer: readFileSync(new URL('../../docs/images/gpu-zh.png', import.meta.url)) },
  ]);
  await send('比较两张图');
  const pair = p.locator('main .mine .chat-images.pair');
  await pair.locator('img').nth(1).waitFor();
  assert.equal(await p.locator('main .mine .file-link').filter({hasText:'说明.txt'}).count(), 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(generated, []);
  const uploaded = app.uploads.list('server', sid).items.find(i => i.bytes === large.length);
  assert.ok(uploaded && uploaded.name === first);
  assert.equal(uploaded.hash, createHash('sha256').update(large).digest('hex'));
  const shared = remote({sessionId: sid, messageId: uploaded.messageId!, id: uploaded.id});
  assert.ok(shared.thumbnail && Buffer.from(shared.thumbnail, 'base64').length <= 160 * 1024);
  await pair.locator('.chat-thumb').first().click();
  await p.locator('.photo-stage img').waitFor();
  assert.deepEqual(requests, []);
  const viewer = p.locator('.photo-layer .photo-view');
  const bounds = async () => (await viewer.boundingBox())!;
  const drag = async (selector: string, dx: number, dy: number) => {
    const h = (await viewer.locator(selector).boundingBox())!;
    const x = h.x + h.width / 2, y = h.y + h.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx, y + dy, { steps: 6 });
    await p.mouse.up();
  };
  const initial = await bounds();
  await drag('[data-edge=se]', -130, -90);
  assert.ok((await bounds()).height < initial.height - 70);
  await drag('[data-edge=w]', 55, 0);
  assert.ok((await bounds()).width < initial.width - 160);
  await drag('header strong', -220, -140);
  const small = await bounds();
  assert.ok(small.x < initial.x && small.y >= 34 && small.y < initial.y);
  await viewer.locator('header strong').dblclick();
  await button('还原图片窗口').waitFor();
  assert.ok((await bounds()).width > initial.width);
  await button('还原图片窗口').click();
  assert.deepEqual(await bounds(), small);
  await composer.click();
  await composer.fill('边看图边核对数据');
  await tab('文件').click();
  await viewer.waitFor();
  await shot('picture-floating');
  await composer.fill('');
  await p.locator('.photo-stage').hover();
  await p.mouse.wheel(0, -90);
  await viewer.getByText('120%', {exact:true}).waitFor();
  await p.locator('.photo-original').click();
  await p.locator('.photo-stage img[src^="blob:"][data-ready]').waitFor();
  await viewer.getByText('120%', {exact:true}).waitFor();
  await button('放大图片').click();
  await button('下一张图片').click();
  await p.locator('.photo-stage img[alt="日间.png"]').waitFor();
  assert.equal(new Set(requests).size, 1);
  await p.locator('.photo-original').click();
  await p.locator('.photo-stage img[src^="blob:"]').waitFor();
  assert.equal(new Set(requests).size, 2);
  const readCount = requests.length;
  await button('关闭图片').click();
  await contact('Bob').click();
  await mark('Bob');
  await contact('Alice').click();
  await mark('Alice');
  await pair.locator('.chat-thumb').first().click();
  await p.locator('.photo-stage img[src^="blob:"]').waitFor();
  assert.equal(await p.locator('.photo-original').count(), 0);
  assert.equal(requests.length, readCount);
  await button('关闭图片').click();
  await pair.locator('.file-link').last().click();
  await sheet.getByText('日间.png').waitFor();
  await close();
  await closed();
  const item = app.uploads.list('server', sid).items.find(f => f.name === second)!;
  await until(() => !state(sid)?.active);
  app.uploads.command('server', {kind:'remove', id:item.id, version:item.version});
  await p.locator('main .file-link').filter({hasText:'已清理'}).waitFor();
  // Earlier messages outside the viewport should still load on return.
  const remaining = p.locator('main .mine .sent-image .chat-thumb');
  // Removing the second tile changes the last row from a square grid to
  // intrinsic height. Let the pinned chat settle before simulating a scroll.
  await remaining.last().locator('img').evaluate(async el => {
    await (el as HTMLImageElement).decode();
    await new Promise(requestAnimationFrame);
  });
  await remaining.first().scrollIntoViewIfNeeded();
  await remaining.first().locator('img').waitFor();
  await remaining.last().scrollIntoViewIfNeeded();
  await thumbnails.nth(1).waitFor();
  assert.equal(await thumbnails.count(), 2);
  await p.getByLabel('选择文件').setInputFiles([
    ...Array.from({ length: 5 }, (_, n) => ({ name: n + '.png', mimeType: 'image/png', buffer: image })),
    { name: '坏图.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not an image') },
  ]);
  await send('批量上传');
  const strip = p.locator('main .mine .sent-strip');
  await until(() => !state(sid)?.active);
  await strip.scrollIntoViewIfNeeded();
  await strip.locator('img').nth(2).waitFor();
  assert.equal(await strip.locator('.sent-position button').count(), 0);
  await strip.locator('.chat-images').evaluate(el => {
    el.scrollIntoView({ block:'center', behavior:'instant' });
    el.scrollLeft = el.scrollWidth;
  });
  await strip.getByText('4–6 / 6').waitFor();
  const placeholder = strip.locator('.chat-thumb[data-placeholder=retry]');
  await placeholder.waitFor();
  const tile = (await placeholder.boundingBox())!;
  assert.ok(tile.width > 50 && Math.abs(tile.width - tile.height) < 1);
  await placeholder.click();
  await placeholder.waitFor();
  assert.equal(await p.locator('.photo-view').count(), 0);
  assert.match(await strip.locator('.file-link').last().innerText(), /坏图.jpg/);
  await strip.locator('img').nth(4).click();
  await p.locator('.photo-stage img[alt="4.png"]').waitFor();
  await button('关闭图片').click();
  const box = (await strip.locator('.chat-thumb').nth(3).boundingBox())!;
  await p.mouse.move(box.x + 12, box.y + 24);
  await p.mouse.down();
  await p.mouse.move(box.x + 12 + box.width, box.y + 24, { steps: 10 });
  await p.waitForTimeout(240); // Hold still before releasing: no fling.
  await p.mouse.up();
  await strip.getByText('3–5 / 6').waitFor();
  const track = strip.locator('.chat-images');
  await p.mouse.move(box.x + 12, box.y + 24);
  await p.mouse.down();
  // Cross the snap midpoint even on slow CI. The velocity-dependent
  // short flick is tested separately with a deterministic clock.
  await p.mouse.move(box.x + 12 + box.width * .64, box.y + 24, { steps: 2 });
  const released = await track.evaluate(el => el.scrollLeft);
  await p.mouse.up();
  await strip.locator('.chat-images:not([data-dragging])').waitFor();
  assert.ok(await track.evaluate(el => el.scrollLeft) < released);
  await track.evaluate(el => el.scrollLeft = 0);
  await p.mouse.move(box.x + 12, box.y + 24);
  await p.mouse.down();
  await p.mouse.move(box.x + 112, box.y + 24, { steps: 5 });
  const resistance = await track.evaluate(el => parseFloat((el as HTMLElement).style.translate));
  assert.ok(resistance > 0 && resistance <= 26);
  await p.mouse.up();
  assert.equal(await track.evaluate(el => (el as HTMLElement).style.translate), '');
  assert.equal(await p.locator('.photo-view').count(), 0);
});

test(
  'draft privacy, paste and copy, quote, revision, withdrawal, quick chat and global search',
  { timeout: 70000 },
  async (t) => {
    const { p, instance, button, composer, contact, sheet, send, see, sid, app, mark, read, closed } =
      await open(t);
    await send('日程里的第一条消息');
    await see('日程里的第一条消息');
    await p.locator('main .theirs').last().hover();
    await p.locator('main .theirs').last().getByLabel('复制消息').click();
    await p.locator('main .theirs').last().getByLabel('已复制').waitFor();
    assert.equal(await instance.evaluate(({ clipboard }) => clipboard.readText()), '日程里的第一条消息');
    const selectExcerpt = async () => {
      const point = await p.locator('main .theirs .bubble').last().evaluate(el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.textContent?.includes('第一条')) node = walker.nextNode();
        const start = node!.textContent!.indexOf('第一条');
        const range = document.createRange();
        range.setStart(node!, start);
        range.setEnd(node!, start + 3);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        const box = range.getBoundingClientRect();
        return {x:box.x+box.width/2,y:box.y+box.height/2};
      });
      await p.mouse.click(point.x,point.y,{button:'right'});
    };
    const excerptMenu = p.locator('.excerpt-menu');
    await selectExcerpt();
    await excerptMenu.getByText('复制',{exact:true}).click();
    await p.waitForSelector('.excerpt-menu',{state:'hidden'});
    assert.equal(await instance.evaluate(({ clipboard }) => clipboard.readText()), '第一条');
    await composer.fill('保留草稿');
    await selectExcerpt();
    await excerptMenu.getByText('引用',{exact:true}).click();
    await button('取消引用').waitFor();
    assert.equal(await composer.inputValue(),'保留草稿');
    assert.match(await p.locator('.draft-quotes .clip').innerText(), /引用\s*·\s*第一条$/);
    await button('取消引用').click();
    await composer.fill('');
    await selectExcerpt();
    await p.keyboard.press('Escape');
    await excerptMenu.waitFor({state:'hidden'});
    const clip = '仅私聊的片段'.repeat(250);
    await instance.evaluate(({ clipboard }, text) => clipboard.writeText(text), clip);
    await composer.press('Control+v');
    await button('移除粘贴文字').waitFor();
    await composer.fill('私下核对');
    await p.locator('.scope').click();
    assert.equal(await composer.inputValue(), '');
    assert.equal(await button('移除粘贴文字').count(), 0);
    await send('全队只看到这段');
    await p.locator('.board-post').filter({ hasText: '全队只看到这段' }).waitFor();
    const board = app.work.board.page(app.work.ledger.actor(sid)!.id, 'sample');
    assert.ok(board.items.some((v) => v.text === '全队只看到这段'));
    assert.ok(!board.items.some((v) => v.text.includes('私聊') || v.text.includes('私下')));
    await contact('Bob').click();
    await mark('Bob');
    assert.equal(await composer.inputValue(), '');
    assert.equal(await button('移除粘贴文字').count(), 0);
    await contact('Alice').click();
    await mark('Alice');
    assert.equal(await composer.inputValue(), '私下核对');
    await button('移除粘贴文字').click();
    await p.locator('.scope').click();
    await p.locator('main .theirs .message-meta').first().hover();
    await p.locator('main .theirs .reply').first().click();
    await button('取消引用').waitFor();
    assert.equal(await composer.inputValue(), '私下核对');
    await composer.press('Enter');
    await see('私下核对');
    await read('私下核对').locator('.citation').waitFor();
    await read('日程里的第一条消息').first().hover();
    const message = p.locator('main .mine').first();
    await message.hover();
    await message.getByLabel('修改消息').click();
    await sheet.getByLabel('修改内容').fill('更正后的日程');
    await button('提交更正').click();
    await closed();
    const revised = read('更正后的日程');
    await revised.getByText('已编辑').waitFor();
    await revised.hover();
    await revised.getByLabel('撤回消息').click();
    await button('确认撤回').click();
    await closed();
    await p.locator('main .mine.removed').waitFor();
    await p.keyboard.press('Control+n');
    await sheet.getByLabel('模型', { exact: true }).selectOption('large');
    await sheet.getByLabel('推理强度').selectOption('low');
    await sheet.getByLabel('快速对话').fill('check-config');
    await button('发送并开始').click();
    await closed();
    await see('large/low/large');
    assert.equal(await button('派工').count(), 0);
    await p.keyboard.press('Control+k');
    await sheet.getByLabel('关键词').fill('私下核对');
    await sheet.locator('.item').filter({ hasText: '私下核对' }).first().click();
    await mark('Alice');
    await read('私下核对').waitFor();
    await composer.fill('1');
    const h = (await composer.boundingBox())!.height;
    await composer.fill('1\n2\n3');
    assert.ok((await composer.boundingBox())!.height > h * 2);
    await composer.fill('草稿\n'.repeat(40));
    assert.ok((await composer.boundingBox())!.height < 250);
  },
);

test(
  'Worker control remains targeted, submission, acceptance, archive and wake',
  { timeout: 70000 },
  async (t) => {
    const { p, sid, task, l, worker, button, contact, mark, send, see, tab, closed, sheet, close, shot } =
      await open(t);
    const id = task(sid, '核查统计');
    await until(() => l.task(id).progress === 'examined 1');
    const w = worker(id);
    await tab('工作').click();
    await p.locator('.right .job:visible').filter({ hasText: '核查统计' }).click();
    await sheet.getByRole('button', { name: /打开执行会话/ }).click();
    await mark(w.name);
    await p.locator('.taskbar').getByLabel('暂停任务').click();
    await until(() => l.task(id).status === 'paused');
    await button('继续任务').waitFor();
    await contact('Alice').click();
    await send('继续和协调者聊天');
    await see('继续和协调者聊天');
    assert.equal(l.task(id).status, 'paused');
    await tab('成员').click();
    assert.equal(await p.locator('nav .identity').filter({hasText: '核查统计'}).count(), 0);
    await p.locator('.right summary').filter({hasText:'临时 Worker'}).click();
    await p.locator('.seat').filter({ hasText: w.name }).locator('button').first().click();
    await mark(w.name);
    assert.equal(await p.locator('.pet-head, .ambient-picker').count(), 0);
    // The header uses cached member data. Only the refreshed task carries
    // the version and allowed actions needed to send a Worker instruction.
    await p.locator('main .taskbar').getByLabel('继续任务').waitFor();
    await send('deliver');
    await until(() => l.task(id).version >= 3);
    await button('继续任务').click();
    await until(() => l.task(id).status === 'submitted', 6000);
    await p.locator('.taskbar').getByText('待负责人验收', { exact: true }).waitFor();
    await p.locator('main .milestone').filter({ hasText: '阅读报告' }).waitFor();
    await shot('worker');
    await p.locator('.taskbar button').first().click();
    await button('验收通过').click();
    await p.locator('.sheet-confirm[open]').getByRole('button', { name: '验收通过', exact: true }).click();
    await until(() => l.task(id).status === 'accepted');
    await close();
    // Accepted, unpinned Workers retire once the native turn has ended.
    await until(() => l.member(w.id).archived);
    await button('唤醒 Worker').click();
    await button('唤醒 Worker').waitFor({ state: 'hidden' });
    await p.locator('.who').click();
    await sheet.getByRole('checkbox', { name: /置顶在侧栏/ }).check();
    await button('保存').click();
    await closed();
    await until(() => l.member(w.id).pinned);
    await p.locator('.who').click();
    await button('归档').click();
    await closed();
    await button('唤醒 Worker').click();
    await button('唤醒 Worker').waitFor({ state: 'hidden' });
    assert.ok(!l.state(w.sessionId)?.archived);
  },
);

test(
  'a second device revokes project access while the global assistant has the report open',
  { timeout: 40000 },
  async (t) => {
    const { p, contact, cmd, l, task, tab, mark, instance, root, shot } = await open(t);
    const grant = (mode: string) => cmd('papers', 'access', { projectId: 'sample', mode });
    grant('delegate');
    const title = '跨项目核查·睡眠实验的所有样本一致性与完整度';
    const id = task('papers', title, 'deliver', { projectId: 'sample' });
    await until(() => l.task(id).status === 'submitted');
    await contact('论文助手').click();
    await mark('论文助手');
    await tab('文件').click();
    await p
      .locator('aside .item:visible')
      .filter({ hasText: title + '.md' })
      .click();
    await p.locator('aside .report').filter({ hasText: 'Report only' }).waitFor();
    const save = p.locator('aside .report').getByRole('button', { name: '另存为' });
    assert.equal(
      await save.evaluate((el) => el.clientHeight <= 32 && el.scrollWidth <= el.clientWidth),
      true,
    );
    const filename = title + '-v1.md';
    const saved = join(root, filename);
    await instance.evaluate(
      ({ dialog }, { filePath, filename }) => {
        dialog.showSaveDialog = async (_w: unknown, options?: Electron.SaveDialogOptions) => {
          if (!options?.defaultPath?.endsWith(filename)) throw Error('unexpected_file_name');
          return { canceled: false, filePath };
        };
      },
      { filePath: saved, filename },
    );
    await shot('report');
    await save.click();
    await p.getByText('已保存报告').last().waitFor();
    assert.match(readFileSync(saved, 'utf8'), /Report only/);
    await save.click();
    await p
      .getByText(/此处已有同名文件/)
      .last()
      .waitFor();
    grant('none');
    await p.locator('aside .report').waitFor({ state: 'detached' });
    await p.locator('aside .empty:visible').filter({ hasText: 'Worker 提交的报告' }).waitFor();
    assert.equal(
      await p
        .locator('aside')
        .getByText(title + '.md')
        .count(),
      0,
    );
    assert.equal(await p.locator('main .milestone').count(), 0);
    assert.equal(l.task(id).status, 'submitted');
    await contact('Alice').click();
    await mark('Alice');
    await p
      .locator('aside .item:visible')
      .filter({ hasText: title + '.md' })
      .waitFor();
  },
);

test(
  'subscriptions, reminders, cross-project grants, draggable rails, mobile navigation',
  { timeout: 70000 },
  async (t) => {
    const { p, app, sid, button, sheet, contact, tab, closed, mark, close, size, shot } = await open(t);
    await button('定时提醒').click();
    await sheet.getByLabel('任务名称').fill('实验指标复核');
    await sheet.getByLabel('内容').fill('明天核对指标');
    await button('添加提醒').click();
    await closed();
    await until(() => app.work.board.scheduled().length === 1);
    assert.equal(app.work.board.scheduled()[0]?.title,'实验指标复核');
    await button('定时提醒').click();
    await sheet.getByText('实验指标复核').waitFor();
    await sheet.getByText('明天核对指标').waitFor();
    await sheet.getByLabel('取消提醒').click();
    await p.locator('.sheet-confirm[open]').getByRole('button', { name: '取消提醒', exact: true }).click();
    await until(() => !app.work.board.scheduled().length);
    await close();
    await tab('共享板').click();
    await button('订阅与职责').click();
    await button('新建订阅').click();
    await sheet.getByLabel('订阅成员').selectOption({ label: 'Alice' });
    await sheet.getByLabel('接收频率').selectOption('once');
    await sheet.getByLabel(/有匹配消息时/).uncheck();
    await button('保存').click();
    await closed();
    const subscriber = app.work.ledger.actor(sid)!.id;
    const sub = app.work.board.page(subscriber, 'sample').rules?.find(rule => rule.memberId === subscriber);
    assert.equal(sub?.mode, 'once');
    assert.equal(sub?.wake, false);
    await contact('论文助手').click();
    await mark('论文助手');
    await p.locator('.who').click();
    await button('跨项目协作').click();
    const select = sheet.getByLabel('课题组 的访问范围');
    assert.equal(await select.inputValue(), 'inherit');
    assert.equal(await sheet.getByLabel('全局默认访问策略').inputValue(), 'collaborate');
    assert.equal(await sheet.getByLabel('本项目访问策略').inputValue(), 'inherit');
    await sheet.getByText('协作权限与访问记录').click();
    await sheet.getByLabel('允许向共享板发消息').click();
    await button('确认更改').click();
    await until(() => app.work.ledger.grant('papers','sample').contact===true);
    for (const m of ['view', 'join', 'none']) {
      await select.selectOption(m);
      await button('确认更改').click();
      await until(() => app.work.ledger.grant('papers', 'sample').mode === m);
      await select.waitFor();
      await select.locator('option:checked[value="' + m + '"]').waitFor({ state: 'attached' });
    }
    await close();
    await contact('Alice').click();
    await mark('Alice');
    const drag = async (bar: string, x: number) => {
      await p.waitForFunction(
        () =>
          document.querySelectorAll('.split').length &&
          Array.from(document.querySelectorAll('.workspace,.split')).every(
            (el) => !el.getAnimations().length,
          ),
      );
      const b = (await p.locator('.' + bar + '-split').boundingBox())!;
      await p.mouse.move(b.x + b.width / 2, 230);
      await p.mouse.down();
      await p.mouse.move(x, 230, { steps: 8 });
      await p.mouse.up();
      await p.waitForFunction(() => !document.querySelector('.workspace')?.getAnimations().length);
    };
    await drag('left', 325);
    const left = await p.locator('nav').boundingBox();
    assert.ok(Math.abs(left!.width - 325) < 2);
    await drag('right', 365);
    await button('还原右栏').waitFor();
    assert.equal((await p.locator('nav').boundingBox())?.width, left!.width);
    assert.ok((await p.locator('aside').boundingBox())!.x >= left!.width - 1);
    await button('还原右栏').click();
    await p.waitForFunction(() => document.querySelector('main')!.getBoundingClientRect().width > 350);
    await drag('right', 1400);
    await p.waitForFunction(() => document.querySelector('aside')!.getBoundingClientRect().width === 0);
    await button('切换工作栏').click();
    await drag('left', 80);
    await p.waitForFunction(() => document.querySelector('nav')!.getBoundingClientRect().width === 0);
    await button('切换导航').click();
    for (const width of [1440, 1080, 1024, 810, 768, 430, 390, 360, 320]) {
      await size(width, width < 500 ? 735 : 805);
      // A previous breakpoint can still be animating the sidebar columns at the next width.
      await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
      assert.ok(
        await p.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector('.chat-head')!.scrollWidth <=
              document.querySelector('.chat-head')!.clientWidth + 1,
        ),
        'header at ' + width,
      );
      if (width === 1024 || width === 768) await shot('width-' + width);
    }
    await p.locator('.phone-head .project-route').click({button:'right'});
    await p.locator('dialog.quick-members .item').filter({hasText:'Bob'}).click();
    await mark('Bob');
    await p.locator('.phone-head .project-route').click();
    await tab('成员').click();
    await button('工位').click();
    await p.locator('.right .seat').first().waitFor();
    await p.keyboard.press('Escape');
    await p.locator('.right').waitFor({ state: 'hidden' });
    await button('更多会话操作').click();
    await button('成员设置').click();
    await sheet.waitFor();
    assert.ok(await p.evaluate(() => !document.activeElement?.matches('textarea,input,select')));
    const handle = await p.locator('.sheet>header').boundingBox();
    await p.mouse.move(125, handle!.y + 14);
    await p.mouse.down();
    await p.mouse.move(125, handle!.y + 115, { steps: 6 });
    await p.mouse.up();
    await closed();
  },
);

test(
  'desk scope, coordinator shortcut, isolated notes, quick lookup, handoff and source invalidation',
  { timeout: 72000 },
  async (t) => {
    const { p, app, button, sheet, tab, contact, mark, composer, see, send, shot, closed } = await open(t);
    const route = p.locator('.project-route');
    await composer.fill('Alice 的草稿');
    await route.click({ button: 'right' });
    const entries = p.locator('dialog.quick-members .item');
    assert.match(await entries.first().innerText(), /Alice/);
    await entries.filter({ hasText: 'Bob' }).click();
    await mark('Bob');
    await route.click({ button: 'right' });
    await entries.first().click();
    await mark('Alice');
    assert.equal(await composer.inputValue(), 'Alice 的草稿');
    const dir = app.work.files.workspace({ kind: 'project', id: 'sample' });
    writeFileSync(join(dir, 'notes.md'), '# 实验记录\n\n项目原始资料', { mode: 0o600 });
    await route.click();
    await tab('文件').click();
    await p.locator('.right').getByText('notes.md', { exact: true }).click();
    await p.locator('.right .rich').getByText('项目原始资料').waitFor();
    await tab('记忆').click();
    await button('添加笔记').click();
    await p.getByLabel('新笔记').fill('只用于课题组的记忆');
    await button('保存笔记').click();
    await p.locator('.notes').getByText('只用于课题组的记忆').waitFor();
    await p.locator('.who').click();
    await tab('记忆').click();
    await button('添加笔记').waitFor();
    assert.equal(await p.locator('.notes:visible').getByText('只用于课题组的记忆').count(), 0);
    await route.click();
    await tab('记忆').click();
    await p.locator('.notes').getByText('只用于课题组的记忆').waitFor();
    assert.equal(await composer.inputValue(), 'Alice 的草稿');
    await button('新建独立对话').click();
    await sheet.getByLabel('快速对话').fill('睡眠分期 REM 数据');
    await button('发送并开始').click();
    await closed();
    await see('睡眠分期 REM 数据');
    assert.equal(await p.locator('.pet-head, .ambient-picker').count(), 0);
    await p.locator('.chat-head').getByRole('button', { name: '管理独立对话' }).click();
    await sheet.getByRole('button', { name: '归档', exact: true }).click();
    await closed();
    await button('恢复对话').waitFor();
    await contact('Alice').click();
    await mark('Alice');
    await send('找独立对话中睡眠分期的讨论');
    const source = p.locator('.message .provenance').filter({ hasText: '查阅' });
    await source.waitFor();
    await shot('lookup');
    await source.click();
    await button('恢复对话').waitFor();
    await p.locator('.chat-head').getByRole('button', { name: '管理独立对话' }).click();
    await sheet.getByRole('button', { name: '交给 Bot 跟进' }).click();
    await sheet.getByLabel('接手 Bot').selectOption('papers');
    await sheet.getByLabel('交接摘要').fill('仅移交睡眠分期摘要');
    await button('转交并打开对话').click();
    await mark('论文助手');
    const delivered = p.locator('.message .provenance').filter({ hasText: '来源' });
    await delivered.waitFor();
    await shot('handoff');
    assert.equal(app.messages.page('papers').messages.filter((m) => m.direction === 'in').length, 1);
    await delivered.click();
    await p.locator('.chat-head').getByRole('button', { name: '管理独立对话' }).click();
    await sheet.getByRole('button', { name: '删除独立对话' }).click();
    await button('确认删除').click();
    await closed();
    await contact('论文助手').click();
    await mark('论文助手');
    await p.locator('.message .provenance:disabled').filter({ hasText: '来源已删除' }).waitFor();
    assert.match(await p.locator('.mine').last().innerText(), /仅移交睡眠分期摘要/);
  },
);

test(
  'repository selection, explicit write scope, file access and reversible project integration',
  { timeout: 35000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'bm-desktop-project-'));
    const path = join(base, 'FieldNotes');
    mkdirSync(path);
    writeFileSync(join(path, 'README.md'), '# 观测记录\n\n已有项目资料');
    const prior = { roots: process.env.BOTMELD_PROJECT_ROOTS, write: process.env.BOTMELD_PROJECT_WRITE };
    process.env.BOTMELD_PROJECT_ROOTS = base;
    process.env.BOTMELD_PROJECT_WRITE = '1';
    t.after(() => {
      rmSync(base, { recursive: true, force: true });
      if (prior.roots === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
      else process.env.BOTMELD_PROJECT_ROOTS = prior.roots;
      if (prior.write === undefined) delete process.env.BOTMELD_PROJECT_WRITE;
      else process.env.BOTMELD_PROJECT_WRITE = prior.write;
    });
    const { p, sheet, button, tab, shot, closed, app, size } = await open(t);
    await button('接入已有项目').click();
    await sheet.getByText('FieldNotes', { exact: true }).click();
    await button('只读预览此目录').click();
    await sheet.getByText('README.md', { exact: true }).waitFor();
    await shot('project-preview');
    await button('选择团队与权限').click();
    assert.equal(await sheet.getByLabel('项目名称').inputValue(), 'FieldNotes');
    await button('确认只读接入').waitFor();
    const grant = sheet.getByRole('checkbox', { name: /允许本项目的 Bot/ });
    assert.equal(await grant.isChecked(), false);
    await grant.check();
    await button('确认读写接入').click();
    await closed();
    await p.locator('.project-route').filter({ hasText: 'FieldNotes' }).click();
    await tab('文件').click();
    await p.locator('.right').getByText('README.md', { exact: true }).click();
    await p.locator('.right .rich').getByText('已有项目资料').waitFor();
    assert.equal(existsSync(join(path, 'AGENTS.md')), false);
    await button('项目设置').click();
    await sheet.getByText('工作目录与 Git').click();
    await sheet.getByText('添加文件入口', { exact: true }).click();
    await button('添加文件入口').click();
    await sheet.getByText('已启用标准集成').waitFor();
    assert.match(readFileSync(join(path, 'AGENTS.md'), 'utf8'), /BotMeld:begin/);
    await size(390, 844);
    await shot('project-integration');
    assert.equal(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true);
    await sheet.getByText('移除文件入口', { exact: true }).click();
    await button('移除文件入口').click();
    await sheet.getByText('使用运行时指令').waitFor();
    assert.equal(existsSync(join(path, 'AGENTS.md')), false);
    assert.equal(app.work.ledger.db.prepare('SELECT count(*) AS n FROM project_repositories').get()?.n, 1);
  },
);

test(
  'pet studio previews, saves a copy, applies only on submit and restores Worker inheritance',
  { timeout: 40000 },
  async (t) => {
    const { p, sheet, button, mark, closed, sid, l, shot, size, store } = await open(t);
    const openStudio = async () => {
      await button('形象工坊').click();
      // The outgoing quick picker contains the same named presets.
      await sheet.locator('.pet-stage').waitFor();
    };
    const draft = () => sheet.locator('.pet-stage img').getAttribute('src');
    const original = l.appearance(l.actor(sid)!);
    await button('成员设置').click();
    await sheet.getByLabel('职责').fill('负责质量审查');
    await openStudio();
    await sheet.getByLabel('外形').selectOption('penguin');
    await sheet.getByLabel('配饰').selectOption('feather');
    const feather = await draft();
    await sheet.getByLabel('配饰').selectOption('cherry');
    assert.notEqual(await draft(), feather);
    assert.equal(await sheet.getByLabel('外形').inputValue(), 'penguin');
    await button('小波').click();
    await p.keyboard.press('Escape');
    assert.equal(await sheet.getByLabel('职责').inputValue(), '负责质量审查');
    await openStudio();
    await button('松果').click();
    await sheet.getByLabel('配饰').selectOption('bloom');
    await sheet.getByLabel('外形').selectOption('cat');
    assert.equal(await sheet.getByLabel('配饰').inputValue(), 'bloom');
    await sheet.getByLabel('外形').selectOption('bear');
    await button('毛色 #6EC8C5').click();
    const sources = new Set<string>();
    for (const state of ['休息', '工作', '待回复', '暂停', '完成']) {
      await sheet.locator('.pet-poses').getByRole('button', { name: state }).click();
      const image = await draft();
      assert.ok(image);
      sources.add(image);
    }
    assert.equal(sources.size, 5);
    await button('存为新形象').click();
    await sheet.getByRole('status').filter({ hasText: '名称已使用' }).waitFor();
    await sheet.getByLabel('形象名称').fill('苔藓熊');
    await button('存为新形象').click();
    await button('苔藓熊').waitFor();
    await shot('pet-studio');
    for (const width of [390, 320]) {
      await size(width, 830);
      assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 390) await shot('pet-studio-small');
    }
    await size(1440, 900);
    await button('使用此形象').click();
    assert.deepEqual(l.appearance(l.actor(sid)!), original);
    await button('保存').click();
    await closed();
    const moss = { kind: 'bear', color: '#6EC8C5', item: 'bloom' };
    assert.deepEqual(l.appearance(l.actor(sid)!), moss);
    assert.equal(l.actor(sid)!.title, '负责质量审查');
    await button('切换明暗').click();
    await button('成员设置').click();
    await button('新建 Worker').click();
    // Both forms have a name field while the previous view is captured.
    await p.locator('dialog.sheet-newWorker[open] .sheet-body:not([hidden])').getByLabel('名字').fill('检查员');
    await sheet.getByLabel('随身工具').selectOption('lens');
    await openStudio();
    await sheet.locator('.pet-poses').getByRole('button', { name: '工作' }).click();
    await shot('pet-studio-worker');
    const originalWorker = await draft();
    try {
      publishVisuals(store, builtinOverrides().filter(p=>p.target==='bear'||p.target==='bloom'));
      await sheet.getByRole('button',{name:'云bear'}).waitFor();
      const updated=decodeURIComponent((await draft())!);
      assert.match(updated, /M10 50Q50 0 90 50Q50 110 10 50Z/);
      assert.match(updated, /#8765CF/);
      assert.match(updated, /#6EC8C5/);
      assert.match(updated, /data-tool="lens"/);
    } finally {publishVisuals(store, []);}
    await sheet.getByRole('button',{name:'松果'}).waitFor();
    assert.equal(await draft(), originalWorker);
    await button('取消').click();
    assert.equal(await sheet.getByRole('checkbox', { name: /跟随 Alice/ }).isChecked(), true);
    await button('创建 Worker').click();
    await mark('检查员');
    const worker = () => l.roster(l.actor(sid)!).find((m) => m.name === '检查员')!;
    assert.deepEqual(worker().pet, moss);
    await button('管理 检查员').click();
    await openStudio();
    await button('阿栗').click();
    await sheet.getByLabel('配饰').selectOption('none');
    await button('使用此形象').click();
    await button('保存').click();
    await closed();
    assert.deepEqual(worker().pet, { kind: 'fox', color: '#DE7751', item: 'none' });
    assert.equal(worker().inherits, false);
    await button('管理 检查员').click();
    await sheet.getByRole('checkbox', { name: /恢复跟随 Alice/ }).check();
    await button('保存').click();
    await closed();
    assert.deepEqual(worker().pet, moss);
    assert.equal(worker().inherits, true);
    assert.equal(worker().displayTool, 'lens');
  },
);

test(
  'pet studio copies a named look into global and team drafts independently of the library',
  { timeout: 30000 },
  async (t) => {
    const { p, sheet, button, closed, l, shot } = await open(t);
    const team = sheet.getByRole('combobox', { name: '团队模板' });
    await button('新建全局助手').click();
    await sheet.getByLabel('名字').fill('林林');
    await shot('pet-new-bot');
    await button('形象工坊').click();
    await sheet.getByLabel('外形').selectOption('pup');
    await sheet.getByLabel('配饰').selectOption('star');
    await sheet.getByLabel('自选颜色').fill('#99ccb0');
    await sheet.getByLabel('形象名称').fill('薄荷星');
    await button('存为新形象').click();
    await button('薄荷星').waitFor();
    await button('使用此形象').click();
    await button('创建助手').click();
    await closed();
    await p.locator('main .who').filter({ hasText: '林林' }).waitFor();
    await button('新建项目').click();
    await sheet.getByLabel('项目名称').fill('山谷');
    await team.selectOption({ label: '科研探索' });
    await sheet.locator('.branch-row button').first().click();
    await button('形象工坊').click();
    await sheet.locator('.pet-stage').waitFor();
    await button('薄荷星').click();
    await button('使用此形象').click();
    await sheet.locator('summary').filter({ hasText: '团队模板' }).click();
    await sheet.getByLabel('团队模板名称').fill('星星组');
    await button('保存团队模板').click();
    await team.selectOption({ label: '轻量启动' });
    await team.selectOption({ label: '星星组' });
    await sheet.locator('.branch-row button').first().click();
    const name = await sheet.getByLabel('名字').inputValue();
    await button('形象工坊').click();
    await button('删除形象 薄荷星').click();
    await button('删除').click();
    await button('薄荷星').waitFor({ state: 'hidden' });
    await button('取消').click();
    await button('创建项目').click();
    await closed();
    for (const who of ['林林', name]) {
      const m = l.db.prepare("SELECT data FROM members WHERE json_extract(data,'$.name')=?").get(who);
      assert.deepEqual(JSON.parse(String(m?.data)).pet, { kind: 'pup', color: '#99ccb0', item: 'star' });
    }
  },
);

test(
  'bilingual starter roles are editable without changing personal presets, names or project drafts',
  { timeout: 35000 },
  async (t) => {
    const { button, sheet, p, size, shot } = await open(t);
    await button('新建全局助手').click();
    const title = sheet.getByLabel('职责', { exact: true });
    const prompt = sheet.getByRole('textbox', { name: '工作指令' });
    const name = sheet.getByLabel('名字', { exact: true });
    await name.fill('小苗');
    await title.fill('自由配置');
    await prompt.fill('追踪未解决的问题');
    await button('研究助理').click();
    assert.equal(await name.inputValue(), '小苗');
    assert.match(await prompt.inputValue(), /原始资料/);
    await button('还原职责与指令').click();
    assert.equal(await title.inputValue(), '自由配置');
    assert.equal(await prompt.inputValue(), '追踪未解决的问题');
    await button('独立审阅').click();
    await prompt.fill('侧重验证图与结论的一致性');
    await sheet.locator('summary').filter({ hasText: '角色预设' }).click();
    await sheet.getByLabel('角色预设名称').fill('论文复核');
    await button('保存角色预设').click();
    await button('论文复核').waitFor();
    await button('取消').click();
    await button('新建全局助手').click();
    assert.equal(await title.inputValue(), '');
    assert.equal(await prompt.inputValue(), '');
    await button('独立审阅').click();
    assert.match(await prompt.inputValue(), /独立核对目标/);
    await shot('starter-role');
    await sheet.locator('summary').filter({ hasText: '角色预设' }).click();
    await button('论文复核').click();
    assert.equal(await prompt.inputValue(), '侧重验证图与结论的一致性');
    await button('取消').click();
    await p.evaluate(() => {
      document.documentElement.lang = 'en';
    });
    await button('新建项目').click();
    const template = sheet.getByRole('combobox', { name: '团队模板' });
    await template.selectOption({ label: 'Software development' });
    await sheet.locator('.branch-row button').first().click();
    assert.equal(await title.inputValue(), 'Implementation');
    assert.match(await prompt.inputValue(), /repository conventions/);
    await button('Reviewer').click();
    assert.equal(await name.inputValue(), 'Kai');
    assert.match(await prompt.inputValue(), /original unchanged/);
    await template.selectOption({ label: 'Research' });
    await sheet.locator('.branch-row button').first().click();
    assert.match(await prompt.inputValue(), /primary sources/);
    await template.selectOption({ label: 'Build your own' });
    await sheet.getByRole('button', { name: '添加成员' }).click();
    assert.equal(await title.inputValue(), '');
    assert.equal(await prompt.inputValue(), '');
    await size(320, 735);
    assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  },
);

test(
  'personal account access requires confirmation and stopping an experiment is separate from pausing its Worker',
  { timeout: 45000 },
  async (t) => {
    const running = {
      status: 'running',
      pid: 123,
      startTicks: '420',
      bootId: 'a'.repeat(36),
      started: Date.now(),
    };
    const ops: string[] = [];
    const { p, sid, l, task, button, sheet, close, closed, tab, app, size } = await open(
      t,
      [],
      false,
      undefined,
      undefined,
      {
        profiles: [
          { id: 'compute', name: 'Lab', host: 'lab', projectId: 'sample', cwd: '/work', argv: ['/bin/true'] },
        ],
        runner: async (op) => {
          ops.push(op.action);
          return op.action === 'cancel'
            ? { ...running, status: 'cancelled', exitCode: -15, finished: Date.now() }
            : running;
        },
      },
    );
    const alice = l.actor(sid)!;
    await button('成员设置').click();
    await sheet.getByText('工作能力与 Skills').click();
    await button('开启全部权限').click();
    assert.ok(!app.harness!.effective(alice).account);
    await button('确认开启').click();
    await until(() => app.harness!.effective(alice).account);
    await button('撤销全部权限').click();
    await until(() => !app.harness!.effective(alice).account);
    await close();
    await closed();
    const id = task(sid, '独立计算', 'test-job');
    await until(() => l.task(id).status === 'waiting');
    await tab('工作').click();
    await p.locator('.right .job:visible').filter({ hasText: '独立计算' }).click();
    const job = sheet.getByTestId('background-job');
    await job.waitFor();
    await sheet.getByRole('button', { name: /暂停/ }).first().click();
    await until(() => l.task(id).status === 'paused');
    await size(380, 730);
    await job.getByText(/后台作业仍受监控/).waitFor();
    await job.getByRole('button', { name: '停止实验' }).click();
    assert.ok(!ops.includes('cancel'));
    await button('确认停止').click();
    await until(() => !!app.work.jobs!.summary(l.task(id))?.stopRequestedAt);
    await app.sweep();
    await until(() => app.work.jobs!.summary(l.task(id))?.status === 'cancelled');
    assert.equal(ops.filter((x) => x === 'start').length, 1);
    assert.equal(l.task(id).status, 'paused');
  },
);

test('project overview keeps shared rows and scroll while switching members', { timeout: 30000 }, async t => {
  const { p, task, sid, l, control, contact, mark, size, tab } = await open(t);
  await size(1380, 560);
  const id = task(sid, '项目报告', 'repeat');
  await until(() => !!l.task(id).reports.length);
  const panel = p.locator('aside .panel-body:visible');
  const report = panel.getByText('项目报告.md', {exact: true});
  await report.waitFor();
  const nodes = await Promise.all([
    panel.locator('.team-roster'), panel.locator('.team-roster img').first(),
    panel.locator('.job').first(), report, panel.locator('.activity-list button').first(),
  ].map(el => el.elementHandle()));
  const offset = await panel.evaluate(el => {
    el.scrollTop = 40;
    return el.scrollTop;
  });
  assert.ok(offset > 0);
  for (const name of ['Bob', 'Alice']) {
    await contact(name).click();
    await mark(name);
    await panel.locator('.team-roster button[aria-current="true"]').filter({hasText:name}).waitFor();
    await report.waitFor();
    for (const node of nodes)
      assert.ok(await node!.evaluate(el => el.isConnected), 'shared overview row was removed');
    assert.equal(await panel.evaluate(el => el.scrollTop), offset);
  }
  control(sid, id, 'accept');
  await panel.locator('.activity-list').getByText(/已验收/).waitFor();
  assert.equal(await panel.locator('.job').count(), 0);
  assert.ok(await nodes[3]!.evaluate(el => el.isConnected));
  await tab('工作').click();
  const accepted = panel.locator('.job').filter({hasText:'已验收'});
  const history = await accepted.elementHandle();
  await contact('Bob').click();
  await mark('Bob');
  await panel.getByRole('button', { name: '交给 Bob 派工' }).waitFor();
  assert.ok(await history!.evaluate(el => el.isConnected));
  await tab('总览').click();
  await report.waitFor();
  await contact('论文助手').click();
  await mark('论文助手');
  assert.equal(await panel.getByText('项目报告.md').count(), 0);
});

test('desktop panel restores the first frame for projects and global Bots, then reconciles changes',
  { timeout: 30000 }, async t => {
  const { p, sid, cmd, task, contact, mark, l, control, size, tab, app } = await open(t);
  await size(1394, 584);
  const other = cmd('home', 'project', {projectId:'other', name:'资料组', coordinatorName:'Carol'}).sessionId;
  const ids = [task(sid, '论文审查', 'repeat'), task(other, '数据统计', 'repeat'), task('papers', '全局汇总', 'repeat')];
  app.work.board.command({ kind: 'post', id: 'myPost', sessionId: sid, text: '项目甲的交接' });
  await until(() => ids.every(id => !!l.task(id).reports.length));
  const panel = p.locator('aside .panel-body:visible');
  await panel.getByText('论文审查.md').waitFor();
  const scroll = await panel.evaluate(el => el.scrollTop = Math.min(30, el.scrollHeight - el.clientHeight));
  assert.ok(scroll > 0);
  for (const [name, title] of [['Carol','数据统计'], ['论文助手','全局汇总']]) {
    await contact(name).click();
    await mark(name);
    await panel.locator('.job').filter({hasText: title}).waitFor();
  }
  // Record the first DOM commit, before any new desk request can complete.
  const first = await p.locator('aside').evaluateHandle(aside => {
    const rows: Record<string, string> = {};
    new MutationObserver(() => {
      const title = aside.querySelector('.panel-caption strong')?.textContent;
      if (title) rows[title] ??= aside.querySelector('.panel-body:not([hidden])')?.textContent ?? '';
    }).observe(aside, {subtree:true, childList:true});
    return rows;
  });
  for (const name of ['Bob', 'Carol', '论文助手']) {
    await contact(name).click();
    await mark(name);
    if (name === 'Bob') {
      assert.equal(await panel.evaluate(el => el.scrollTop), scroll);
      await tab('共享板').click();
      await p.locator('aside .board-post').filter({hasText:'项目甲的交接'}).waitFor();
    }
  }
  const rows = await first.jsonValue();
  for (const [scope, title] of [['课题组', '论文审查'], ['资料组', '数据统计'], ['论文助手 的工作', '全局汇总']]) {
    assert.ok(rows[scope]?.includes(title), JSON.stringify(Object.keys(rows)) + ' missing ' + title);
    assert.equal(new Set(rows[scope].match(/论文审查|数据统计|全局汇总/g)).size, 1);
  }
  await contact('Alice').click();
  await mark('Alice');
  control(sid, ids[0], 'accept');
  await panel.locator('.activity-list').getByText(/已验收/).waitFor();
  assert.equal(await panel.locator('.job').count(), 0);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await contact('Carol').click();
  await mark('Carol');
  assert.equal(await panel.evaluate(el => el.getAnimations().length), 0);
});

test('project team starts with Collaboration and keeps labels and gutters stable on desktop and phone',
  { timeout: 40000 }, async t => {
    const { p, size, shot, app, sid, l, task } = await open(t);
    const bob = l.roster(l.actor(sid)!).find(m => m.name === 'Bob')!;
    const work = task(bob.sessionId, '核对数据', 'repeat');
    await until(() => !!l.task(work).reports.length);
    app.work.board.command({ kind: 'post', id: 'mention', sessionId: sid, text: '项目进展', mentions: [bob.id] });
    await p.evaluate(() => Object.assign(localStorage, { language: 'en', dark: 'false', palette: 'inkrose' }));
    for (const width of [330, 320, 375]) {
      const phone = width === 375;
      await size(phone ? width : 1280, phone ? 667 : 620);
      await p.evaluate(w => localStorage.setItem('rightWidth', String(w)), width);
      await p.reload();
      if (phone) {
        await p.locator('.mobile-tabs button').filter({hasText:'Projects'}).click();
        await p.locator('.project-card').filter({hasText:'课题组'}).click();
      }
      const tabs = p.locator('.right .tabs button');
      const members = tabs.filter({hasText:'Members'});
      await members.click();
      const panel = p.locator('.right .panel-body:visible');
      const views = panel.locator('.team-views button');
      await panel.locator('.orbit canvas').waitFor();
      assert.deepEqual(await views.allTextContents(), ['Collaboration', 'Desks', 'Org chart']);
      assert.equal(await views.first().getAttribute('aria-pressed'), 'true');
      if (!phone) {
        assert.equal(await p.locator('.right').evaluate(el => el.getBoundingClientRect().width), width);
        assert.equal(await panel.evaluate(el => getComputedStyle(el).scrollbarGutter), 'stable');
      }
      const measure = () => views.evaluateAll(els => els.map(el => {
        const button = el as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(button);
        const label = range.getBoundingClientRect();
        const bounds = button.getBoundingClientRect();
        const row = button.parentElement!;
        return {
          x: button.offsetLeft, width: button.offsetWidth,
          fits: label.left >= bounds.left + 1 && label.right <= bounds.right - 1 &&
            row.scrollWidth <= row.clientWidth && button.scrollWidth <= button.clientWidth,
        };
      }));
      const initial = await measure();
      assert.ok(initial.every(b => b.fits), JSON.stringify(initial));
      if (!phone) assert.ok(await panel.evaluate(el => el.scrollHeight > el.clientHeight));
      await shot('collaboration-' + width);
      for (const [index, content] of [[1,'.seats'], [2,'.organization'], [0,'.orbit canvas']] as const) {
        await views.nth(index).click();
        await panel.locator(content).first().waitFor();
        assert.deepEqual(await measure(), initial);
        if (!phone && index === 1) assert.ok(await panel.evaluate(el => el.scrollHeight === el.clientHeight));
      }
      await views.nth(1).click();
      await tabs.filter({hasText:'Overview'}).click();
      await members.click();
      await panel.locator('.orbit canvas').waitFor();

      // A Bot's own Work panel has a different scope and tab strip.
      await views.nth(1).click();
      await panel.locator('.seat').filter({hasText:'Bob'}).locator('.seat-work').click();
      if (phone) await p.locator('.right .grip').click();
      const workers = tabs.filter({hasText:'Workers'});
      await workers.click();
      await panel.locator('.orbit canvas').waitFor();
      assert.deepEqual(await views.allTextContents(), ['Collaboration', 'Desks', 'Org chart']);
      assert.equal(await views.first().getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await measure(), initial);
      await views.nth(1).click();
      await panel.locator('.team-views + .seats').waitFor();
      if (!phone) {
        await p.getByRole('button', {name:'Go back in work panel'}).click();
        await panel.locator('.orbit canvas').waitFor();
        await p.getByRole('button', {name:'Go forward in work panel'}).click();
        await panel.locator('.team-views + .seats').waitFor();
      }
      await tabs.first().click();
      await workers.click();
      await panel.locator('.orbit canvas').waitFor();
    }
  });

test('organization wheel zoom is pointer anchored and does not scroll the inspector', async t => {
  const { p, tab, button, size } = await open(t);
  await size(1310, 574);
  await tab('成员').click();
  await button('组织结构').click();
  const chart = p.locator('.organization');
  const vertex = chart.locator('[data-vertex]').filter({hasText:'Bob'});
  const panel = p.locator('aside .panel-body:visible');
  const value = chart.locator('.zoom-label');
  await vertex.hover();
  const offset = await panel.evaluate(el => el.scrollTop);
  const pt = async () => vertex.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  const [x, y] = await pt();
  await p.mouse.move(x, y);
  await p.mouse.wheel(0, -100);
  await value.filter({hasText:'132%'}).waitFor();
  const [afterX, afterY] = await pt();
  assert.ok(Math.hypot(x-afterX, y-afterY) < 1);
  await p.mouse.wheel(0, 100);
  await value.filter({hasText:'100%'}).waitFor();
  assert.equal(await panel.evaluate(el => el.scrollTop), offset);
  await p.emulateMedia({ reducedMotion:'reduce' });
  await p.mouse.wheel(0, 100);
  await value.filter({hasText:'76%'}).waitFor();
  await value.click();
  await value.filter({hasText:'100%'}).waitFor();
});

test('work panel history revisits a report, folders and the prior scroll without navigating the chat or crossing projects',
  { timeout: 35000 }, async t => {
    const { p, cmd, sid, task, l, app, button, tab, mark, contact, size, shot, composer } = await open(t);
    await size(1380, 560);
    cmd('home', 'project', { projectId:'other', name:'项目二', coordinatorName:'Aria' });
    const id = task(sid, '实验小结', 'repeat');
    await until(() => !!l.task(id).reports.length);
    const dir = app.work.files.workspace({kind:'project', id:'sample'});
    mkdirSync(join(dir, 'notes'), {mode:0o700});
    writeFileSync(join(dir, 'notes', 'leaf.md'), '# 试验笔记', {mode:0o600});
    const back = button('工作栏后退'), forward = button('工作栏前进');
    const panel = p.locator('aside .panel-body:visible');
    const result = panel.getByText('实验小结.md', {exact:true});
    const report = panel.locator('article.report');
    await result.waitFor();
    await composer.fill('保留在主对话的草稿');
    assert.ok(await back.isDisabled() && await forward.isDisabled());
    assert.ok(await back.evaluate(el => el.nextElementSibling?.nextElementSibling?.getAttribute('aria-label') === '打开网页'));
    await panel.evaluate(el => el.scrollTop = 50);
    await result.click();
    await report.waitFor();
    assert.ok(await back.isEnabled() && await forward.isDisabled());
    await shot('work-panel-report');
    await back.click();
    await result.waitFor();
    assert.equal(await panel.evaluate(el => el.scrollTop), 50);
    assert.ok(await back.isDisabled() && await forward.isEnabled());
    await shot('work-panel-overview');
    await forward.click();
    await report.waitFor();
    await button('全部成果').click();
    await result.waitFor();
    await back.click();
    await report.waitFor();
    await back.click();
    await result.waitFor();
    await tab('成员').click();
    assert.ok(await forward.isDisabled());
    await tab('成员').click();
    await back.click();
    await result.waitFor();
    assert.equal(await composer.inputValue(), '保留在主对话的草稿');
    await tab('成员').click();
    await button('组织结构').click();
    await back.click();
    assert.equal(await button('协作').getAttribute('aria-pressed'), 'true');
    await forward.click();
    assert.equal(await button('组织结构').getAttribute('aria-pressed'), 'true');
    await tab('共享板').click();
    await button('订阅与职责').click();
    await back.click();
    assert.equal(await button('订阅与职责').getAttribute('aria-pressed'), 'false');
    await forward.click();
    assert.equal(await button('订阅与职责').getAttribute('aria-pressed'), 'true');
    await tab('文件').click();
    await panel.getByText('notes', {exact:true}).click();
    const leaf = panel.getByText('leaf.md', {exact:true});
    await leaf.click();
    await panel.locator('.project-file').waitFor();
    await back.click();
    await leaf.waitFor();
    await forward.click();
    await panel.locator('.project-file').waitFor();
    await contact('Bob').click();
    await mark('Bob');
    await back.click();
    await leaf.waitFor();
    await mark('Bob');
    await contact('Aria').click();
    await mark('Aria');
    assert.ok(await back.isDisabled() && await forward.isDisabled());
    await tab('工作').click();
    await back.click();
    assert.equal(await tab('总览').getAttribute('aria-pressed'), 'true');
    assert.ok(await back.isDisabled());
    await contact('论文助手').click();
    await mark('论文助手');
    assert.ok(await back.isDisabled() && await forward.isDisabled());
    await size(375,667);
    assert.equal(await p.locator('.panel-travel').count(), 0);
  });

test('project tabs retain board posts, filters, report and notes across Bot and Worker chats', { timeout: 35000 }, async t => {
  const { p, sid, cmd, app, task, l, contact, mark, tab, button } = await open(t);
  const reader = cmd(sid, 'worker', { name: 'Reader' });
  cmd(reader.sessionId, 'profile', {pinned: false});
  app.work.board.command({ kind: 'post', id: 'sharedPost', sessionId: sid, text: '交接清单' });
  const id = task(sid, '共同成果', 'repeat');
  await until(() => !!l.task(id).reports.length);
  await button('Alice 的 Worker').click();
  async function switchTo(name: string) {
    await contact(name).click();
    await mark(name);
  }
  await tab('共享板').click();
  const post = p.locator('aside .board-post').filter({ hasText: '交接清单' });
  const article = await post.elementHandle();
  await switchTo('Reader');
  await post.waitFor();
  assert.ok(await article!.evaluate(el => el.isConnected), 'switching to a Worker discarded the board');
  await button('订阅与职责').click();
  const filter = p.getByLabel('搜索标签或职责');
  await filter.fill('磁盘');
  await switchTo('Bob');
  await filter.waitFor();
  assert.equal(await filter.inputValue(), '磁盘');
  await tab('总览').click();
  await p.locator('aside').getByText('共同成果.md', {exact: true}).click();
  const report = p.locator('aside article.report');
  const content = await report.elementHandle();
  await switchTo('Alice');
  await report.waitFor();
  assert.ok(await content!.evaluate(el => el.isConnected), 'report reloaded from scratch');
  await tab('记忆').click();
  await button('添加笔记').click();
  const draft = p.locator('aside .notes textarea').first();
  await draft.fill('尚未保存的项目笔记');
  await switchTo('Reader');
  assert.equal(await draft.inputValue(), '尚未保存的项目笔记');
  await tab('成员').click();
  await button('协作').click();
  const canvas = await p.locator('aside .orbit canvas').elementHandle();
  await button('缩小关系图').click();
  const zoom = p.locator('aside .orbit .zoom-label');
  await zoom.filter({ hasText: '80%' }).waitFor();
  await switchTo('Bob');
  assert.ok(await canvas!.evaluate(el => el.isConnected));
  assert.equal(await zoom.innerText(), '80%');
  await switchTo('论文助手');
  assert.equal(await p.locator('aside .board-post, aside .notes textarea, aside article.report').count(), 0);
});

test('SSH workspace controls include projects without a root and save self-registration per project',
  {timeout: 35000}, async t => {
    const { p, app, cmd, sheet, size, shot, button } = await open(t, [
      {id: 'lab', kind: 'gpu', name: '实验节点', ssh: 'test-lab'},
    ], false, undefined, undefined, {nodes: [
      {projectId: 'sample', nodeId: 'lab', host: 'test-lab', root: 'Lab/Sample'},
    ]});
    app.monitors.close(); // Exercise management only. Do not collect over SSH.
    const second = cmd('home', 'project', {projectId: 'second', name: '数据组', coordinatorName: 'Aria', icon: 'code', color: '#358567'});
    await button('打开状态概览').click();
    await button('添加监控').click();
    await sheet.locator('select').first().selectOption('lab');
    const summary = sheet.getByRole('button', {name: /远程作业与文件访问/});
    const row = (name: string) => sheet.getByRole('group', {name, exact: true});
    const data = row('数据组').getByRole('combobox');
    const sample = row('课题组').getByRole('combobox');
    await summary.waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    assert.equal(await data.count(), 0);
    await summary.press('Enter');
    await row('课题组').getByText('~/Lab/Sample').waitFor();
    await row('数据组').getByText('未登记工作目录').waitFor();
    assert.equal(await sheet.getByRole('searchbox').count(), 0);
    assert.equal(await data.inputValue(), 'view');
    await data.selectOption('self');
    assert.equal(await sample.inputValue(), 'view');
    await sample.selectOption('access');
    await summary.click();
    assert.match(await summary.innerText(), /2\/2.*自助登记 1.*未保存/);
    await button('确认添加').click();
    await sheet.getByRole('button', {name: '查看监控详情 · 实验节点'}).click();
    await summary.waitFor();
    assert.equal(await summary.getAttribute('aria-expanded'), 'false');
    await size(375, 812);
    await shot('workspace-summary');
    await summary.click();
    assert.equal(await sample.inputValue(), 'access');
    assert.equal(await data.inputValue(), 'self');
    // Simulate registration by a Bot while the management view stays open.
    const entry = app.monitors.registrationNodes('second')[0]!;
    app.monitors.registerRoot('second', entry.nodeId, entry.revision, 'Lab/Data', second.sessionId!);
    await row('数据组').getByText('~/Lab/Data').waitFor();
    assert.equal(await data.inputValue(), 'self');
    assert.equal(await button('保存').isDisabled(), true);
    const projects = [
      ['模型评估', 'research'], ['General_Control', 'code'], ['产品设计', 'design'],
      ['文献研究', 'books'], ['移动端', 'layers'], ['视觉实验与多引擎协作项目长期归档', 'study'],
    ];
    for (const [i, [name, icon]] of projects.entries())
      cmd('home', 'project', {projectId: 'extra' + i, name, icon});
    const search = sheet.getByRole('searchbox', {name: '搜索项目或目录'});
    const filter = sheet.getByLabel('筛选项目权限');
    const list = sheet.locator('.grant-list');
    await summary.getByText(/2\/8/).waitFor();
    await search.waitFor();
    assert.ok(await list.evaluate(el => el.scrollHeight > el.clientHeight));
    await size(1280, 800);
    await sheet.locator('.compute-grants').evaluate(el => el.scrollIntoView({block:'center'}));
    await shot('workspace-desktop');
    await p.emulateMedia({colorScheme:'dark', reducedMotion:'reduce'});
    await size(375, 812);
    await sheet.locator('.compute-grants').evaluate(el => el.scrollIntoView({block:'center'}));
    await shot('workspace-phone');
    await filter.selectOption('access');
    assert.equal(await list.getByRole('group').count(), 2);
    await filter.selectOption('self');
    assert.equal(await list.getByRole('group').count(), 1);
    await filter.selectOption('all');
    await search.fill('lab/data');
    assert.equal(await list.getByRole('group').count(), 1);
    assert.equal(await data.inputValue(), 'self');
    await search.fill('no-match');
    await list.getByText('没有匹配的项目').waitFor();
    await search.fill('general');
    await row('General_Control').getByRole('combobox').selectOption('self');
    await search.fill('长期归档');
    await size(320, 700);
    assert.ok(await sheet.locator('.compute-grants, .grant-list, .compute-workspace')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth)));
    await search.fill('');
    await data.selectOption('view');
    await summary.click();
    await button('保存').click();
    await until(() => app.monitors.registrationNodes('second').length === 0);
    assert.equal(app.monitors.registrationNodes('extra1').length, 1);
    assert.equal(app.work.jobs!.fileNodes('sample').length, 1);
  });

test('server concurrency editor preserves drafts on refresh and rejects a stale revision', async t => {
  const { app, sheet, button, close, closed } = await open(t);
  const peer = { id: 'server', manage: true };
  const status = () => app.monitors.page(peer).concurrency!;
  await button('打开状态概览').click();
  const input = sheet.getByLabel('会话并行上限');
  const save = sheet.getByRole('button', { name: '保存', exact: true });
  await button('调整').click();
  assert.equal(await input.inputValue(), '8');
  for (const value of ['', '0', '1.5', '1e3', '9007199254740992']) {
    await input.fill(value);
    assert.ok(await save.isDisabled());
  }
  await input.fill('7');
  await sheet.getByRole('button', { name: '同步最新状态', exact: true }).click();
  await sheet.getByText(/已同步/).first().waitFor();
  assert.equal(await input.inputValue(), '7');
  app.monitors.command(peer, { id: 'other', kind: 'concurrency', revision: status().revision, limit: 3 });
  await sheet.getByText('已占用 0/3 · 排队 0').waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await input.inputValue(), '7');
  await button('取消').click();
  await button('调整').click();
  assert.equal(await input.inputValue(), '3');
  await input.fill('7');
  await input.press('Enter');
  await sheet.getByText('已占用 0/7 · 排队 0').waitFor();
  assert.equal(status().limit, 7);
  await close();
  await closed();
  await button('打开状态概览').click();
  await sheet.getByText('已占用 0/7 · 排队 0').waitFor();
  assert.equal(await input.count(), 0);
});

test('server concurrency is view-only for regular devices and optional on older servers', async t => {
  const { app, button, sheet } = await open(t);
  const peer = { id: 'server', manage: true };
  const read = app.monitors.page.bind(app.monitors);
  let legacy = false;
  app.monitors.page = (...args) => {
    const page = read(...args);
    return { ...page, manage: legacy, concurrency: legacy ? undefined : page.concurrency };
  };
  const change = (limit: number) => app.monitors.command(peer, {
    id: 'resize' + limit, kind: 'concurrency', revision: read(peer).concurrency!.revision, limit,
  });
  await button('打开状态概览').click();
  change(5);
  await sheet.getByText('已占用 0/5 · 排队 0').waitFor();
  assert.equal(await button('调整').count(), 0);
  legacy = true;
  change(6);
  await sheet.getByText('会话并行上限').waitFor({ state: 'hidden' });
  await sheet.locator('.mon-grid .mon-card').first().waitFor();
  assert.equal(await button('调整').count(), 0);
});

test('custom monitor uses standard, compact and detail projections in the shared dock', async t => {
  const { app, sheet, button, close, closed, p } = await open(t);
  const query = { source:'host', field:'cpu' };
  const spec = { format:1, name:'Metrics', layouts:{
    compact:[{type:'metric',label:'CPU',query}],
    standard:[{type:'progress',label:'Server CPU',query}],
    detail:[{type:'text',label:'CPU demo'}, {type:'ring',query}],
  }};
  app.monitors.cards.importCard({enabled:true,version:1,spec},{id:'custom'});
  await button('打开状态概览').click();
  await sheet.getByText('Server CPU').waitFor();
  await sheet.getByRole('button',{name:'置顶到左栏 · Metrics'}).click();
  await sheet.getByRole('button',{name:'查看监控详情 · Metrics'}).click();
  await sheet.getByText('CPU demo').waitFor();
  await sheet.locator('[data-widget="ring"]').waitFor();
  await close();
  await closed();
  await p.locator('.mon-mini .mc-summary').getByText('CPU').waitFor();
  await button('查看监控详情 · Metrics').click();
  await sheet.getByText('CPU demo').waitFor();
  await button('取消置顶 · Metrics').click();
  await close();
  await closed();
  await p.locator('.mon-mini .mc-summary').waitFor({state:'hidden'});
  assert.equal(app.monitors.cards.exports()[0]!.enabled,true);
});

test('manual monitor sync shares reads, reports unchanged and failed reads, and unlocks retry',
  { timeout: 30000 }, async t => {
    const { app, sheet, button, close, closed, shot } = await open(t);
    await button('查看监控详情 · 服务器').click();
    await sheet.getByText('磁盘', { exact: true }).waitFor();
    const read = app.monitors.page.bind(app.monitors);
    let calls = 0;
    let scenario: 'same' | 'new' | 'checking' | 'error' = 'same';
    app.monitors.page = (...args) => {
      calls++;
      if (scenario === 'error') throw Error('simulated_read_failure');
      const page = read(...args);
      if (scenario === 'new') page.items[0]!.at = page.now;
      if (scenario === 'checking') page.items[0]!.checking = true;
      return page;
    };
    // Both stack entries have a sync button and show the disk metric.
    // Resolve the active pane again after each navigation.
    const refresh = sheet.getByRole('button', { name: '同步最新状态', exact: true });
    const detail = sheet.locator('.monitor-detail').getByRole('button', { name: '同步最新状态', exact: true });
    const clickBurst = () => refresh.evaluate(el => {
      for (let i=0; i<12; i++) (el as HTMLButtonElement).click();
    });
    const sawBusy = await refresh.evaluate(async el => {
      (el as HTMLButtonElement).click();
      await Promise.resolve();
      return el.getAttribute('aria-busy') === 'true' && el.matches(':disabled');
    });
    assert.ok(sawBusy);
    await clickBurst();
    await sheet.getByText('已同步，暂无新采样').waitFor();
    assert.equal(await refresh.isDisabled(), true);
    assert.equal(await refresh.getAttribute('aria-busy'), 'false');
    await shot('monitor-same');
    await clickBurst();
    await close();
    await closed();
    await button('打开状态概览').click();
    assert.equal(await refresh.isDisabled(), true);
    await clickBurst();
    assert.equal(calls, 1);
    await sheet.getByRole('button', {name:'查看监控详情 · 服务器'}).click();
    await detail.waitFor();
    scenario = 'new';
    await detail.click();
    await sheet.getByText('已同步',{exact:true}).waitFor();
    assert.equal(calls, 2);
    scenario = 'error';
    await detail.click();
    await sheet.getByText(/暂时无法读取监控/).waitFor();
    assert.equal(await sheet.locator('.mon-sync').count(), 0);
    scenario = 'same';
    await sheet.getByRole('button',{name:'重试'}).click();
    await sheet.getByText('磁盘',{exact:true}).waitFor();
    assert.equal(calls, 4);
    scenario = 'checking';
    await detail.click();
    await sheet.getByText('服务器正在采样').waitFor();
  },
);

test('desktop compute shortcuts fold independently and scroll on one line in a narrow inspector', async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-resource-row-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const targets: Target[] = Array.from({length: 7}, (_, index) => {
    const id = 'gpu-' + index;
    const snapshot = join(root, id + '.json');
    const card = { name:'GPU Test', usedMiB:1024, totalMiB:8192, utilization:55 };
    writeFileSync(snapshot, JSON.stringify({sampledAt:Date.now(), cards:[card]}), { mode:0o600 });
    return {id, name:'Compute node ' + index, kind:'gpu', snapshot};
  });
  const { p, button, app, shot, sheet } = await open(t, targets);
  const peer = {id:'server', manage:true};
  for (const item of app.monitors.page(peer).items.filter(m => m.kind === 'gpu')) {
    app.monitors.command(peer, {id:'enable' + item.id, kind:'save', target:item.id,
      revision:item.revision, interval:300, notify:false, paused:false});
  }
  await button('打开状态概览').click();
  await button('同步最新状态').click();
  await button('关闭窗口').click();
  await p.locator('.right-split').press('ArrowRight');
  await p.waitForFunction(() => document.querySelector('aside.right')?.clientWidth === 320);
  const group = p.locator('.right .compute-shortcuts');
  const header = group.locator('summary');
  const row = group.locator('.compute-links');
  const nodes = row.locator('button');
  await nodes.nth(6).waitFor();
  assert.ok(await row.evaluate(el => el.scrollWidth > el.clientWidth &&
    new Set(Array.from(el.children, child => child.getBoundingClientRect().y)).size === 1 &&
    el.parentElement!.scrollWidth <= el.parentElement!.clientWidth + 1));
  await shot('resource-row');
  await header.click();
  await row.waitFor({state:'hidden'});
  await shot('resource-folded');
  await header.click();
  await row.waitFor();
  await row.hover();
  await p.mouse.wheel(0, 1500);
  await p.waitForFunction(() => {
    const el = document.querySelector('.right .compute-links')!;
    return el.scrollLeft > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
  });
  assert.equal(await row.evaluate(el => el.dispatchEvent(new WheelEvent('wheel',{deltaY:80,cancelable:true}))), true);
  const name = await nodes.last().innerText();
  await nodes.last().click();
  await sheet.getByLabel('检查间隔 · ' + name, {exact:true}).waitFor();
});

test('GPU detail is shared across projects and Global, with process metrics only in the task',
  { timeout: 35000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-gpu-ui-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const snapshot = join(dir, 'sample.json');
    const { p, app, l, cmd, task, sid, sheet, size, shot, button, close, closed, contact, mark } = await open(t, [
      { id: 'lab', kind: 'gpu', name: '实验节点', snapshot },
    ]);
    const taskId = task(sid, 'GPU 实验');
    const second = cmd('home','project',{projectId:'second',name:'数据组',coordinatorName:'Aria'});
    const secondId = task(second.sessionId, '视频预处理');
    const bootId = 'a'.repeat(32);
    const process = { pid: 2918, startTicks: '4001', memoryMiB: 1024, elapsedSeconds: 3655, utilization: 76 };
    app.monitors.jobBindings = () => [{
      host: 'lab', taskId, run: l.task(taskId).run, bootId, pid: process.pid, startTicks: process.startTicks,
    }, {
      host: 'lab', taskId: secondId, run: l.task(secondId).run, bootId, pid: 2919, startTicks: '4001',
    }, {
      host: 'lab', memberId: l.actor('papers')!.id, bootId, pid: 2920, startTicks: '4001',
    }];
    writeFileSync(snapshot, JSON.stringify({
      sampledAt: Date.now(), bootId, cards: [
        { name: 'GPU Test', usedMiB: 4096, totalMiB: 8192, utilization: 90, temperatureC: 59, powerWatts: 52,
          accounts: [{name:'lab-user',login:true},{name:'user2'}],
          processes: [process, {...process,pid:2919,elapsedSeconds:7725,memoryMiB:1536},
            {...process,pid:2920,elapsedSeconds:48,memoryMiB:512}],
          unlinked: [{username:'user2',memoryMiB:768,elapsedSeconds:90500}] },
        { name: 'GPU Test', usedMiB: 1024, totalMiB: 8192, utilization: 20, processes: [],
          unlinked: [{username:'trainer2',memoryMiB:1024,elapsedSeconds:180}] },
        { name: 'GPU Test', usedMiB: 0, totalMiB: 8192, utilization: 0, processes: [] },
      ],
    }), { mode: 0o600 });
    await button('打开状态概览').click();
    await button('添加监控').click();
    await sheet.locator('select').first().selectOption('lab');
    assert.equal(await sheet.locator('select').last().inputValue(), '15');
    assert.equal(await sheet.getByText('授权项目查看计算资源').count(), 0);
    assert.equal(await sheet.getByRole('checkbox', {name:'课题组'}).count(), 0);
    await button('确认添加').click();
    await sheet.getByText('空闲 1/3 张').waitFor();
    await button('置顶到左栏 · 实验节点').click();
    await sheet.getByRole('button', { name: '查看监控详情 · 实验节点' }).click();
    await sheet.getByText('59 °C').waitFor();
    assert.equal(await sheet.locator('.compute-task').count(), 0);
    const toggle = (i: number) => sheet.locator('.compute-card').nth(i).locator('.compute-toggle');
    const expand = async () => {
      await toggle(0).waitFor();
      assert.equal(await toggle(0).getAttribute('aria-expanded'), 'false');
      await toggle(0).click();
      assert.equal(await toggle(0).getAttribute('aria-expanded'), 'true');
    };
    assert.equal(await sheet.locator('.compute-process').count(), 0);
    assert.match(await toggle(0).innerText(), /进程 · 4/);
    assert.match(await toggle(0).innerText(), /课题组.*数据组.*Global.*论文助手/);
    assert.equal(await toggle(1).getAttribute('aria-expanded'), 'false');
    assert.equal(await toggle(2).count(), 0);
    await shot('gpu-closed');
    await toggle(1).press('Enter');
    await sheet.locator('.compute-process').getByText('trainer2').waitFor();
    await expand();
    assert.equal(await toggle(1).getAttribute('aria-expanded'), 'true');
    await toggle(1).click();
    const secondCard = sheet.locator('.compute-card').nth(1);
    assert.equal(await secondCard.locator('.compute-process-body:not([inert])').count(), 0);
    await secondCard.locator('.compute-process-body').waitFor({state:'detached'});
    await sheet.getByText('采样时已运行',{exact:true}).waitFor();
    const first = sheet.locator('.compute-activity').filter({hasText:'GPU 实验'});
    await first.getByText('lab-user').waitFor();
    await first.getByText('1 GiB · 12.5%').waitFor();
    await first.getByText('1 小时 00 分').waitFor();
    await sheet.getByText('不足 1 分钟').waitFor();
    const outside = sheet.locator('.compute-process').filter({hasText:'user2'});
    await outside.getByText('768 MiB · 9.4%').waitFor();
    await outside.getByText('25 小时 08 分').waitFor();
    const global = sheet.locator('.compute-activity').filter({hasText:'Global · 论文助手'});
    await global.waitFor();
    await sheet.getByText(/数据组 · Aria · T-/).waitFor();
    assert.equal(await sheet.getByText(/其他任务|课题组 · 计算资源/).count(), 0);
    await shot('gpu-users');
    const bindings = app.monitors.jobBindings;
    app.monitors.jobBindings = () => bindings().filter(b => b.pid !== 2920);
    await sheet.getByRole('button', { name: '同步最新状态' }).click();
    await global.waitFor({state:'hidden'});
    await sheet.getByText('已同步，暂无新采样').waitFor();
    await shot('gpu-refresh');
    assert.equal(await toggle(0).getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle(1).getAttribute('aria-expanded'), 'false');
    app.monitors.jobBindings = bindings;
    await sheet.getByRole('button', { name: '同步最新状态' }).click();
    await global.waitFor();
    await close();
    await closed();
    const node = p.locator('.compute-links button:visible').filter({hasText:'实验节点'});
    await node.click();
    await expand();
    await global.waitFor();
    await close();
    await closed();
    await contact('论文助手').click();
    await mark('论文助手');
    await node.click();
    await expand();
    await sheet.getByRole('button', {name:/GPU 实验/}).click();
    await sheet.locator('summary').filter({hasText:'计算资源'}).click();
    await expand();
    await sheet.getByText('PID 2918 · 采样时已运行 1 小时 00 分').waitFor();
    await sheet.getByText('进程显存 1 GiB · 12.5%').waitFor();
    await sheet.getByText('SM 76%').waitFor();
    assert.equal(await p.locator('nav .mon-mini .mon-strips').count(), 1);
    await shot('task-gpu');
    await sheet.getByRole('button', { name: '监控详情 · 实验节点' }).click();
    await sheet.getByText('59 °C').waitFor();
    await size(380, 700);
    await sheet.locator('.compute-card').first().waitFor();
    assert.equal(await sheet.locator('.compute-card').count(), 3);
    await shot('gpu-phone-closed');
    await expand();
    await global.waitFor();
    assert.ok(await sheet.locator('.compute-grid').evaluate(el => el.scrollWidth <= el.clientWidth));
    await sheet.getByText('1.5 GiB · 18.8%').waitFor();
    await sheet.getByText('2 小时 08 分').waitFor();
    await shot('project-gpu');
    await sheet.getByRole('button', {name:/视频预处理/}).click();
    await sheet.locator('summary').filter({hasText:'计算资源'}).click();
    await expand();
    await sheet.getByText('PID 2919 · 采样时已运行 2 小时 08 分').waitFor();
    assert.equal(await sheet.getByText(/PID 2918/).count(),0);
  },
);

test('monitor dock fits even and odd pin counts at compact heights without clipping readings', {timeout:35000}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-pins-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const targets: Target[] = [{id:'social', name:'TikHub', kind:'service', provider:'tikhub'}];
  for (const [id, count, free] of [['gpu-east',4,18.8], ['gpu-us',2,3.4], ['gpu3',1,5], ['gpu4',8,125.5]] as const) {
    const snapshot = join(root, id + '.json');
    const card = {name:'GPU Test', usedMiB:1024, totalMiB:1024 + Math.round(free * 1024), utilization:55};
    writeFileSync(snapshot, JSON.stringify({sampledAt:Date.now(), cards:Array(count).fill(card)}), {mode:0o600});
    targets.push({id, name:id, kind:'gpu', snapshot});
  }
  const {p, app, button, close, closed, shot} = await open(t, targets, false, undefined, {root});
  app.work.connections!.probe = async provider => ({
    kind:'service', provider, state:'verified', account:{balance:1.234, freeCredit:0},
  });
  const peer = {id:'server', manage:true};
  for (const item of app.monitors.page(peer).items.filter(m => m.id !== 'host')) {
    app.monitors.command(peer, {
      id:'enable' + item.id, kind:'save', target:item.id, revision:item.revision,
      interval:300, notify:false, paused:false,
    });
  }
  await until(() => app.monitors.page(peer).items.every(m => m.reading));
  await p.locator('nav .mon-host').waitFor();
  await button('打开状态概览').click();
  const center = p.locator('.sheet-monitors[open]');
  const tabs = center.locator('.segments');
  await center.locator('.mon-grid .mon-card').nth(5).waitFor();
  await center.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const bounds = () => Promise.all([center.boundingBox(), tabs.boundingBox()]);
  const initial = await bounds();
  assert.equal(initial[0]?.width, 872);
  assert.equal(await center.locator('.monitor-overview').evaluate(el => el.scrollWidth > el.clientWidth), false);
  await shot('monitors-overview');
  await button('服务连接').click();
  await center.getByText('服务器连接', {exact:true}).waitFor();
  assert.equal(await center.getByRole('button', {name:'同步最新状态'}).count(), 0);
  assert.deepEqual(await bounds(), initial);
  await shot('monitors-services');
  await button('状态概览').click();
  await center.locator('.mon-grid').waitFor();
  assert.deepEqual(await bounds(), initial);
  await close();
  await closed();
  const dock = p.locator('nav .mon-dock');
  const grip = dock.getByRole('separator', {name:'调整状态概览高度'});
  const sidebar = p.getByRole('separator', {name:'调整会话栏'});
  const names = () => dock.locator('.mon-name b').allTextContents();
  const swap = async (from:number, to:number, cancel = false) => {
    const cards = dock.locator('.mon-card');
    await cards.nth(from).hover();
    await p.mouse.down();
    await dock.locator('[data-lifted]').waitFor();
    const dest = (await cards.nth(to).boundingBox())!;
    await p.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, {steps:4});
    await dock.locator('[data-drop]').waitFor();
    if (cancel) await p.keyboard.press('Escape');
    await p.mouse.up();
    await closed();
    assert.equal(await dock.locator('[data-lifted], [data-drop]').count(), 0);
  };
  const check = async (n:number, mode:string) => {
    await p.waitForFunction(() => document.querySelector('nav.left')?.clientWidth ===
      Number(document.querySelector('.left-split')?.getAttribute('aria-valuenow')));
    const out = process.env.BM_SCREENSHOTS;
    if (out) await dock.screenshot({path:join(out, 'pins-' + n + '-' + mode + '.png'), animations:'disabled'});
    const result = await dock.locator('.mon-mini').evaluate(grid => {
      const cards = [...grid.querySelectorAll('.mon-card')];
      const bad = [grid, ...grid.querySelectorAll('.mon-card, .mon-host, .mon-stats, .mon-free, .mon-name, b')]
        .filter(el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
        .map(el => [el.className, el.textContent, el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight]);
      const full = cards.filter(c => c.clientWidth > grid.clientWidth * 0.75).length;
      return {count:cards.length, full, bad};
    });
    assert.deepEqual(result, {count:n, full:n%2, bad:[]}, mode + ' ' + JSON.stringify(result));
  };
  await p.locator('.nav-bottom .palette-trigger').click();
  await button('暖陶').click();
  await button('切换明暗').click();
  await dock.locator('.mon-host').waitFor();
  await check(1, 'default');
  for (const [i, target] of targets.entries()) {
    await button('打开状态概览').click();
    await button('同步最新状态').click();
    await button('置顶到左栏 · ' + target.name).click();
    await close();
    await closed();
    await check(i+2, 'default');
    await grip.press('Home');
    await check(i+2, 'compact');
    assert.equal(await grip.getAttribute('aria-valuenow'), await grip.getAttribute('aria-valuemin'));
    if (i === 1) {
      const previous = await names();
      await swap(2, 0, true);
      assert.deepEqual(await names(), previous);
      await swap(2, 0);
      assert.deepEqual(await names(), ['gpu-east', 'TikHub', '服务器']);
      await check(3, 'swapped');
      await swap(0, 2);
      assert.deepEqual(await names(), previous);
    }
    if (i === 2) {
      await sidebar.press('ArrowLeft');
      await check(4, 'narrow');
      await grip.press('ArrowUp');
      await check(4, 'medium');
      await sidebar.press('Shift+ArrowRight');
      await check(4, 'wide');
      await sidebar.dblclick();
      await swap(3, 1);
      await button('收起监控').click();
      await button('展开监控').click();
      assert.deepEqual(await names(), ['服务器', 'gpu-us', 'gpu-east', 'TikHub']);
      const saved = await p.evaluate(() => JSON.parse(localStorage.getItem(
        Object.keys(localStorage).find(k => k.startsWith('monitors:'))!)!).pins);
      assert.deepEqual(saved, ['host','gpu-us','gpu-east','social']);
      await dock.getByRole('button', {name:'查看监控详情 · gpu-us'}).click();
      await close();
      await closed();
      await swap(1, 3);
    }
    await grip.press('Enter');
  }
});

test(
  'monitor dock shares real readings with settings, retains pins and handles unavailable collectors',
  { timeout: 35000 },
  async (t) => {
    const { p, button, sheet, close, contact, composer, shot, size, app } = await open(t, [
      { id: 'lab', kind: 'gpu', name: '计算节点', snapshot: '/missing-fixture/path' },
    ]);
    const dock = p.locator('nav .mon-dock');
    await dock.locator('.mon-host').waitFor();
    assert.equal(await dock.locator('.mon-host b').count(), 3);
    const grip=dock.getByRole('separator',{name:'调整状态概览高度'});
    const bounds=await grip.boundingBox();
    const height=()=>dock.locator('.mon-mini').evaluate(el=>el.clientHeight);
    const original=await height();
    assert.ok(bounds);
    await p.mouse.move(bounds.x+30,bounds.y+5);
    await p.mouse.down();
    await p.mouse.move(bounds.x+30,bounds.y-81,{steps:6});
    await p.mouse.up();
    assert.ok(await height()>original+70);
    await grip.press('ArrowDown');
    assert.ok(await height()>original+45);
    await shot('monitor-dock');
    await button('收起监控').click();
    await button('展开监控').click();
    assert.ok(await height()>original+45);
    await grip.dblclick();
    assert.equal(await height(),original);
    await button('收起监控').click();
    await button('展开监控').waitFor();
    await contact('论文助手').click();
    await composer.fill('保留我的编辑');
    await button('展开监控').click();
    await button('查看监控详情 · 服务器').click();
    await sheet.getByText('磁盘', { exact: true }).waitFor();
    await shot('monitor-detail');
    await button('取消置顶 · 服务器').click();
    await close();
    assert.equal(await dock.locator('.mon-card').count(), 0);
    await button('设置').click();
    await sheet.getByRole('button', { name: /服务与状态/ }).click();
    await button('服务连接').click();
    await sheet.getByText('服务器连接', { exact: true }).waitFor();
    await button('状态概览').click();
    await button('置顶到左栏 · 服务器').click();
    await button('添加监控').click();
    await sheet.locator('summary').click();
    const json = sheet.locator('textarea');
    await json.fill('{"version":1,"kind":"script"}');
    await button('预览配置').click();
    await sheet.getByText(/需要兼容的服务器采集适配器/).waitFor();
    await json.fill('{"version":1,"kind":"gpu","target":"lab","interval":60,"notify":true}');
    await button('预览配置').click();
    assert.equal(await sheet.locator('select').last().inputValue(), '60');
    await button('确认添加').click();
    await sheet.getByText('未采集到数据').waitFor();
    await button('置顶到左栏 · 计算节点').click();
    await shot('monitor-grid');
    await close();
    assert.equal(await composer.inputValue(), '保留我的编辑');
    await dock.getByText('1 项异常').waitFor();
    await dock.getByRole('button', { name: '查看监控详情 · 计算节点' }).click();
    await button('暂停监控').click();
    await button('恢复监控').waitFor();
    await close();
    await p.reload();
    await dock.getByText('已暂停').waitFor();
    await button('打开状态概览').click();
    await size(380, 700);
    await shot('monitor-narrow');
    assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.equal(app.monitors.page({ id: 'server', manage: true }).items[1]?.settings?.paused, true);
  },
);

test(
  'monitor dock exposes editable chat drafts and removes them on withdrawal',
  { timeout: 28000 },
  async (t) => {
    const { p, contact, mark, chat, app, shot } = await open(t, [
      { id: 'lab', kind: 'gpu', name: '计算节点', snapshot: '/missing-fixture/chat' },
    ]);
    await contact('论文助手').click();
    await mark('论文助手');
    const propose = async (messageId: string) => {
      const args = { target: 'lab', interval: 60, notify: true, messageId };
      await chat('papers', 'Test tool:' + JSON.stringify({ tool: 'monitor_propose', args }), messageId);
      await p.locator('.mon-proposal').waitFor();
    };
    const page = () => app.monitors.page({ id: 'server', manage: true }).items[1]!;
    await propose('first');
    assert.equal(page().settings, undefined);
    await app.command({
      id: 'withdraw',
      kind: 'withdraw',
      sessionId: 'papers',
      messageId: 'first',
      version: 1,
    });
    await p.locator('.mon-proposal').waitFor({ state: 'hidden' });
    await until(() => {
      const s = app.work.ledger.state('papers');
      return s && !s.active && !s.queue.length;
    });
    await propose('second');
    await p.locator('.mon-proposal select').selectOption('300');
    await shot('monitor-proposal');
    await p.locator('.mon-proposal').getByRole('button', { name: '确认添加' }).click();
    await p.locator('.mon-proposal').waitFor({ state: 'hidden' });
    assert.equal(page().settings?.interval, 300);
    await propose('change');
    assert.equal(page().settings?.interval, 300);
    await p.locator('.mon-proposal').getByRole('button', { name: '确认修改' }).click();
    await until(() => page().settings?.interval === 60);
  },
);

test(
  'Global Bot desk schedules, tests and edits a recurring check across authorized projects',
  { timeout: 40000 },
  async (t) => {
    const { p, sheet, button, contact, cmd, app, mark, size, shot, see } = await open(t);
    cmd('home', 'project', { projectId: 'review', name: '审阅组' });
    cmd('home', 'project', { projectId: 'hidden', name: '未授权组' });
    for (const projectId of ['sample', 'review']) cmd('papers', 'access', { projectId, mode: 'view' });
    await contact('论文助手').click();
    await mark('论文助手');
    await p.locator('.who').click();
    await p.locator('.right').getByText('定时任务', { exact: true }).click();
    await button('新建周期任务').click();
    await sheet.getByLabel('任务名称').fill('每周成果整理');
    await sheet.getByLabel('内容').fill('整理近期成果');
    await sheet.getByLabel('重复').selectOption('weekly');
    await button('周五').click();
    await sheet.getByLabel('执行时间').fill('08:37');
    await sheet.getByLabel('执行时区').selectOption('Asia/Shanghai');
    await sheet.getByRole('checkbox', { name: '课题组' }).check();
    await sheet.getByRole('checkbox', { name: '审阅组' }).check();
    assert.equal(await sheet.getByText('未授权组').count(), 0);
    await shot('routine-new');
    await button('保存周期任务').click();
    const card = sheet.locator('.routine-card');
    await card.getByText('整理近期成果').waitFor();
    const plan = () => app.work.desk('papers').routines[0]!;
    assert.equal(plan().title,'每周成果整理');
    const next = plan().nextAt;
    assert.ok(next);
    assert.deepEqual(plan().weekdays, [1, 5]);
    assert.deepEqual(plan().projectIds.sort(), ['review', 'sample']);
    await card.getByText('试运行', { exact: true }).click();
    await see('Scheduled check for this Bot.');
    assert.equal(plan().nextAt, next);
    await button('暂停计划').click();
    await button('恢复计划').waitFor();
    await card.getByText('编辑').click();
    await sheet.getByLabel('内容').fill('先核实会议日期');
    await button('保存周期任务').click();
    await card.getByText('先核实会议日期').waitFor();
    assert.equal(plan().status, 'paused');
    await button('恢复计划').click();
    await button('暂停计划').waitFor();
    await size(390, 844);
    await shot('routine-card');
    assert.equal(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true);
    await button('取消周期任务').click();
    await button('确认取消').click();
    await card.waitFor({ state: 'hidden' });
    assert.equal(app.work.desk('papers').routines.length, 0);
    await button('新建周期任务').click();
    await sheet.getByLabel('运行方式').selectOption('worker');
    await sheet.getByLabel('任务名称').fill('文献月报');
    await sheet.getByLabel('执行说明').fill('按 DOI 核对文献并交付结果');
    await button('保存周期任务').click();
    await card.getByText('文献月报').waitFor();
    await card.getByText('试运行', { exact: true }).click();
    await card.locator('summary').click();
    await card.getByRole('button', { name: '任务详情' }).waitFor();
    assert.ok(plan().runs[0]?.taskId);
    assert.equal(plan().mode, 'worker');
  },
);

// Two vector pages. Include a real cross-reference table so the renderer
// never has to guess or repair this test document.
function samplePdf() {
  const draw = (color: string) => {
    const data = color + ' rg 10 10 180 160 re f';
    return '<< /Length ' + data.length + ' >>\nstream\n' + data + '\nendstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /MediaBox [0 0 200 180] /Resources << >> /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>',
    draw('0.1 0.4 0.8'),
    draw('0.9 0.2 0.1'),
  ];
  let result = '%PDF-1.6\n';
  const offsets = objects.map((object, i) => {
    const offset = result.length;
    result += i + 1 + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = result.length;
  return Buffer.from(
    result +
      'xref\n0 7\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' +
      xref +
      '\n%%EOF\n',
  );
}

test(
  'project previews display PDF, quoted tables and safe HTML and can stage a verified file in the current draft',
  { timeout: 32000 },
  async (t) => {
    const temp = mkdtempSync(join(tmpdir(), 'bm-owner-'));
    t.after(() => rmSync(temp, {recursive:true, force:true}));
    const folder = join(temp, 'Workspace');
    mkdirSync(folder, {mode:0o700});
    writeFileSync(join(folder, 'draft.md'), '# 服务器草稿', {mode:0o600});
    const { p, app, root, instance, button, tab, shot, size, contact, mark } = await open(t, [], false, folder);
    const dir = app.work.files.workspace({ kind: 'project', id: 'sample' });
    const pdf = samplePdf();
    writeFileSync(join(dir, 'chart.pdf'), pdf, { mode: 0o600 });
    writeFileSync(
      join(dir, 'read.html'),
      '<h1>静态报告</h1><script>window.bad = true</script><img src="https://invalid.test/x" onerror="window.bad = true"><a href="javascript:window.bad=true">结果</a>',
      { mode: 0o600 },
    );
    const csv = '项目,状态,记录数,备注\n示例 A,完成,140,"保留, 已校对"\n示例 B,待核对,19,"待访谈"\n';
    writeFileSync(join(dir, 'sample.csv'), csv, { mode: 0o600 });
    const view = p.locator('.right .project-file');
    const files = p.locator('.right');
    const back = () => button('返回文件列表').click();
    await p.locator('.project-route').click();
    await tab('文件').click();
    await files.getByText('chart.pdf', { exact: true }).click();
    const canvas = view.locator('canvas:visible');
    await canvas.waitFor();
    const pixel = () =>
      canvas.evaluate((c) =>
        Array.from((c as HTMLCanvasElement).getContext('2d')!.getImageData(100, 100, 1, 1).data),
      );
    assert.ok((await pixel())[2] > 160);
    await view.getByLabel('下一页').click();
    await view.getByLabel('PDF 第 2 页').waitFor();
    assert.ok((await pixel())[0] > 180);
    const secondPage = await canvas.elementHandle();
    await contact('Bob').click();
    await mark('Bob');
    await view.getByLabel('PDF 第 2 页').waitFor();
    assert.ok(await secondPage!.evaluate(el => el.isConnected), 'changing chats reloaded the PDF');
    await shot('project-pdf');
    const saved = join(root, 'chart.pdf');
    await instance.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, saved);
    await view.getByText('保存副本').click();
    await p.getByText('已保存副本').last().waitFor();
    assert.deepEqual(readFileSync(saved), pdf);
    await back();
    await files.getByText('read.html', { exact: true }).click();
    const report=view.frameLocator("iframe");
    await report.getByRole("heading", { name: "静态报告" }).waitFor();
    assert.equal(await report.locator("body").evaluate(()=>Reflect.get(window,"bad")),true);
    await view.getByText("跳过",{exact:true}).click();
    assert.equal(await view.locator('img, a, script').count(), 0);
    assert.equal(await p.evaluate(() => 'bad' in window), false);
    await back();
    await files.getByText('sample.csv', { exact: true }).click();
    await view.getByRole('cell', { name: '保留, 已校对' }).waitFor();
    await shot('project-csv');
    await view.getByText('查看原文').click();
    await view.locator('pre').filter({ hasText: '示例 A,完成,140' }).waitFor();
    await view.getByText('添加到消息').click();
    await button('移除 sample.csv').waitFor();
    assert.equal(await view.getByText('已添加到草稿').isDisabled(), true);
    assert.equal(app.uploads.list('server').used, 0);
    await back();
    assert.equal(await files.locator('input[type=file]').count(), 0);
    await files.getByRole('button',{name:'服务器目录'}).click();
    await files.getByText('Workspace', {exact:true}).click();
    await files.getByText('draft.md', {exact:true}).click();
    await view.getByRole('heading', { name: '服务器草稿' }).waitFor();
    assert.equal(app.uploads.list('server').used, 0);
    await size(390, 830);
    assert.ok(await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  },
);

test(
  'private browser isolates guest pages, preserves forms across Bots and clears site data on close',
  { timeout: 34000 },
  async (t) => {
    const { createServer } = await import('node:http');
    const { setTimeout: pause } = await import('node:timers/promises');
    let otherOriginRequests = 0,
      pageTwoRequests = 0;
    const other = createServer((_req, res) => {
      otherOriginRequests++;
      res.end('blocked');
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      other.closeAllConnections();
      other.close();
    });
    const target = other.address();
    assert.ok(target && typeof target !== 'string');
    const endpoint = 'http://127.0.0.1:' + target.port;
    const site = createServer((req, res) => {
      if (req.url === '/two') pageTwoRequests++;
      if (req.url === '/cross') {
        res.writeHead(302, { location: endpoint });
        res.end();
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'botmeld://workspace/' });
        res.end();
        return;
      }
      if (req.url === '/download') {
        res.writeHead(200, { 'Content-Disposition': 'attachment; filename="download.txt"' });
        res.end('sample');
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><title>Reading list</title><style>body{background:#edfafc;color:#223651;font:15px sans-serif;margin:26px} input{padding:8px;border-radius:8px;border:1px solid #abc}a{display:inline-block;margin:16px 16px 0 0;color:#073b80}</style><h1>Reading list</h1><input placeholder="Title" id="field"><p><a href="/two" id="more">Next</a><a href="/download" id="file">Save</a></p>',
      );
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      site.closeAllConnections();
      site.close();
    });
    const info = site.address();
    assert.ok(info && typeof info !== 'string');
    const url = 'http://127.0.0.1:' + info.port;
    const { p, app, instance, shot, tab, button, contact, mark, close } = await open(t);
    writeFileSync(join(app.work.files.workspace({kind:'project',id:'sample'}), 'work.md'), '# Saved draft', {mode:0o600});
    const bar = p.getByLabel('网页地址');
    const navigate = async (target: string) => {
      await bar.fill(target);
      await bar.press('Enter');
    };
    const loaded = async (path: string) => {
      await p.waitForFunction(
        (addr) =>
          document.querySelector<HTMLInputElement>('.web-location input')?.value === addr &&
          document.querySelector('.web-surface')?.getAttribute('aria-busy') === 'false',
        url + path,
      ).catch(async e => {
        const state = await p.evaluate(() => ({
          url: document.querySelector<HTMLInputElement>('.web-location input')?.value,
          active: document.querySelector('.web-tab.active [role=tab]')?.getAttribute('aria-label'),
          loading: document.querySelector('.web-surface')?.getAttribute('aria-busy'),
          problem: document.querySelector('.web-problem')?.textContent,
        }));
        throw new Error('Navigation to ' + path + ' failed ' + JSON.stringify(state), { cause: e });
      });
    };
    const view = () =>
      instance.evaluate(({ BrowserWindow, WebContentsView }) => {
        const host = BrowserWindow.getAllWindows()[0];
        const child = host.contentView.children.find(
          (c): c is Electron.WebContentsView => c instanceof WebContentsView,
        );
        if (!child) return;
        return {
          visible: child.getVisible(),
          bounds: child.getBounds(),
          isolated: child.webContents.session !== host.webContents.session,
          count: BrowserWindow.getAllWindows().length,
        };
      });
    const expectView = async (expected: boolean | undefined) => {
      for (let i = 0; i < 75; i++) {
        if ((await view())?.visible === expected) return;
        await pause(30);
      }
      assert.equal((await view())?.visible, expected);
    };
    const guest = (script: string) =>
      instance.evaluate(({ BrowserWindow, WebContentsView }, js) => {
        const child = BrowserWindow.getAllWindows()[0].contentView.children.find(
          (c): c is Electron.WebContentsView => c instanceof WebContentsView,
        );
        return child!.webContents.executeJavaScript(js, true);
      }, script);

    await button('打开网页').click();
    await shot('browser-start');
    await navigate('file:///not-a-web-page');
    await p.getByText('请输入有效的网址。').waitFor();
    assert.equal(await view(), undefined);
    for (const address of [
      'javascript:alert(1)',
      'botmeld://workspace/',
      'file:///not-a-web-page',
      'http://example.org/',
    ]) {
      assert.equal(
        await p.evaluate(
          async (address) => (await window.botmeld!.browser!({ action: 'go', address })).ok,
          address,
        ),
        false,
      );
    }
    await navigate(url + '/one');
    await loaded('/one');
    await expectView(true);
    const first = await view();
    assert.ok(first?.isolated);
    assert.ok(first.bounds.y >= 80 && first.bounds.y < 150 && first.bounds.width > 220);
    assert.deepEqual(
      await guest(
        '[typeof window.botmeld,typeof require,typeof process,typeof window.ipcRenderer,typeof window.opener]',
      ),
      ['undefined', 'undefined', 'undefined', 'undefined', 'object'],
    );
    assert.equal(await guest('window.opener===null'), true);
    assert.equal(await guest('Notification.requestPermission()'), 'denied');
    assert.equal(await guest("fetch('" + endpoint + "',{mode:'no-cors'}).then(()=>true,()=>false)"), false);
    assert.equal(otherOriginRequests, 0);
    await guest("document.getElementById('more').click()");
    await loaded('/two');
    await button('网页后退').click();
    await loaded('/one');
    await button('网页前进').click();
    await loaded('/two');
    const seen = pageTwoRequests;
    await button('刷新网页').click();
    await until(() => pageTwoRequests > seen);
    await loaded('/two');
    await guest(
      "localStorage.setItem('test','temporary');document.cookie='demo=1';document.getElementById('field').value='remember me'",
    );
    await instance.evaluate(({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (c): c is Electron.WebContentsView => c instanceof WebContentsView,
      );
      child!.webContents.focus();
      child!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] });
    });
    await p.waitForFunction(() => document.activeElement === document.querySelector('.web-location input'));
    await bar.press('Escape');
    await button('返回工作面板').click();
    await tab('文件').click();
    await expectView(false);
    await p.locator('.right').getByText('work.md', { exact: true }).click();
    const draft = p.getByRole('heading', { name: 'Saved draft' });
    await draft.waitFor();
    await button('打开网页').click();
    await expectView(true);
    await loaded('/two');
    await button('返回工作面板').click();
    await expectView(false);
    await draft.waitFor();
    await button('打开网页').click();
    await expectView(true);
    await button('关闭右栏').click();
    await expectView(false);
    await button('切换工作栏').click();
    await expectView(true);
    await contact('论文助手').click();
    await mark('论文助手');
    await loaded('/two');
    await expectView(true);
    assert.equal(await guest("document.getElementById('field').value"), 'remember me');
    await button('成员设置').click();
    await expectView(false);
    await close();
    await expectView(true);
    await button('展开右栏').click();
    for (let i = 0; i < 50 && ((await view())?.bounds.width ?? 0) < 680; i++) await pause(30);
    assert.ok(((await view())?.bounds.width ?? 0) > 680);
    await button('还原右栏').click();
    await guest("window.open('/popup');true");
    await loaded('/popup');
    const tabs=p.locator('.web-strip [role=tab]');
    await tabs.nth(1).waitFor();
    assert.equal(await tabs.last().getAttribute('aria-selected'),'true');
    await shot('browser-tabs');
    await tabs.first().click();
    await loaded('/two');
    assert.equal(await guest("document.getElementById('field').value"), 'remember me');
    await tabs.last().click();
    await loaded('/popup');
    await p.locator('.web-tab.active .icon').click();
    await loaded('/two');
    await button('新建标签页').click();
    await p.waitForFunction(() => {
      const input = document.querySelector<HTMLInputElement>('.web-location input');
      return input && input === document.activeElement && input.value === '' &&
        document.querySelector('.web-tab.active [role=tab]')?.getAttribute('aria-label') === '新标签页';
    });
    await navigate(url+'/three');
    await loaded('/three');
    await p.locator('.web-tab.active .icon').click();
    await loaded('/two');
    await guest("window.open('"+endpoint+"/unsafe');true");
    await p.getByText('网站尝试打开新窗口，请在系统浏览器继续。').waitFor();
    assert.equal(otherOriginRequests,0);
    assert.equal(await tabs.count(),1);
    assert.equal((await view())?.count, 1);
    await guest("document.getElementById('file').click()");
    await p.getByText('下载已拦截。请在系统浏览器下载文件。').waitFor();
    await navigate(url + '/cross');
    await p.getByText(/已拦截此跳转|无法加载网页/).waitFor();
    assert.equal(otherOriginRequests, 0);
    await navigate(url + '/redirect');
    await p.locator('.web-problem').waitFor();
    assert.equal(p.url(), 'botmeld://workspace/');
    assert.ok(!(await bar.inputValue()).includes('botmeld:'));
    await button('关闭网页').click();
    await expectView(undefined);
    await button('打开网页').click();
    await navigate(url + '/one');
    await loaded('/one');
    assert.deepEqual(await guest("[localStorage.getItem('test'),document.cookie]"), [null, '']);
    await navigate(endpoint + '/explicit');
    await p.waitForFunction(
      (target) => document.querySelector<HTMLInputElement>('.web-location input')?.value === target,
      endpoint + '/explicit',
    );
    await button('网页后退').click();
    await loaded('/one');
    await expectView(true);
    await p.reload();
    await expectView(undefined);
  },
);

test(
  'scoped memory controls, organizer model, source validity and reversible automatic adoption',
  { timeout: 40000 },
  async (t) => {
    const { p, app, button, sid, tab, composer, shot, cmd, contact, mark } = await open(t);
    await composer.fill('保留草稿');
    await p.locator('.project-route').click();
    await tab('记忆').click();
    const notes = p.locator('.notes:visible');
    await button('批量管理记忆整理').click();
    const batch = p.locator('.dream-batch');
    const range = p.getByRole('combobox', {name:'整理范围'});
    assert.equal(await range.inputValue(), 'sample');
    await range.selectOption('');
    await range.selectOption('sample');
    await batch.getByRole('button', {name:'全选匹配项'}).click();
    const selected = await batch.locator('.row input:checked').count();
    assert.ok(selected >= 2);
    await batch.locator('select').selectOption('off');
    await button('应用到所选项 (' + selected + ')').click();
    await until(() => app.notes.list({details:'policy', projectId:'sample'}).dreamPolicy!.rows.every(r => r.mode==='off'));
    await batch.getByText(/ · 仅手动/).first().waitFor();
    await batch.getByRole('button', {name:'全选匹配项'}).click();
    await batch.locator('select').selectOption('inherit');
    await button('应用到所选项 (' + selected + ')').click();
    await until(() => app.notes.list({details:'policy', projectId:'sample'}).dreamPolicy!.rows.every(r => r.inherited));
    await p.keyboard.press('Escape');
    await notes.locator('.dreams > summary').click();
    assert.equal(await notes.getByLabel('自动整理').inputValue(), 'auto');
    await button('更改整理模型').click();
    const cross = notes.getByLabel('允许 Codex 整理其他引擎的合格消息片段');
    await cross.check();
    await notes.getByRole('button', { name: '取消', exact: true }).click();
    await button('更改整理模型').click();
    assert.equal(await cross.isChecked(), false);
    await notes.getByLabel('模型', { exact: true }).selectOption('small');
    await notes.getByLabel('推理强度').selectOption('low');
    await cross.check();
    await button('保存整理设置').click();
    await notes.getByText('整理模型 · Codex · small · low', { exact: true }).waitFor();
    assert.equal(app.notes.dreams.settings().crossEngine, true);
    await button('添加笔记').click();
    await p.getByLabel('新笔记').fill('本周核对抽样方案');
    assert.equal(await notes.getByLabel('检索范围').inputValue(), 'human');
    assert.equal(await notes.getByLabel('设为核心记忆').count(), 0);
    await notes.getByLabel('检索范围').selectOption('grant');
    const core = notes.getByLabel('设为核心记忆');
    assert.equal(await core.isChecked(), false);
    await core.check();
    await notes.getByLabel('检索范围').selectOption('human');
    await notes.getByLabel('检索范围').selectOption('grant');
    assert.equal(await core.isChecked(), false);
    await core.check();
    await button('保存笔记').click();
    await notes.getByText('核心记忆', { exact: false }).first().waitFor();
    await until(() => app.notes.list({ projectId: 'sample' }).items.some((n) => n.core));
    await notes.getByText('项目成员和获授权的全局助手可检索').waitFor();
    const record = app.work.board.command({
      kind: 'decision',
      id: 'policy1',
      sessionId: sid,
      confirmed: true,
      text: '表格中的日期统一用年月日。',
    }).post;
    await button('立即整理').click();
    await notes.getByText('表格中的日期统一用年月日。').waitFor();
    await notes.getByText('自动采纳', { exact: false }).first().waitFor();
    assert.equal(await notes.getByLabel('整理建议').count(), 0);
    await shot('memory-auto');
    app.work.board.command({
      kind: 'decision',
      id: 'policy2',
      sessionId: sid,
      confirmed: true,
      text: '采用英文日期。',
      replaces: record,
    });
    await notes.getByText('来源已变更，已停止检索').waitFor();
    await button('撤销采纳').click();
    await notes.getByText('表格中的日期统一用年月日。').waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), '保留草稿');
    await p.locator('.who').click();
    await tab('记忆').click();
    await notes.locator('.dreams > summary').click();
    assert.equal(await notes.getByLabel('自动整理').locator('option').count(), 2);
    assert.equal(await notes.getByText('本周核对抽样方案').count(), 0);
    cmd('papers', 'access', { projectId: 'sample', mode: 'view' });
    await contact('论文助手').click();
    await mark('论文助手');
    await composer.fill('另一份草稿');
    await p.locator('.who').click();
    await tab('记忆').click();
    const shared = notes.locator('summary').filter({ hasText: '引用项目记忆' });
    await shared.click();
    await notes.getByLabel('选择授权项目').selectOption('sample');
    await button('引用到草稿').click();
    await p.waitForFunction(() =>
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label=消息]')
        ?.value?.includes('本周核对抽样方案'),
    );
    assert.match(await composer.inputValue(), /另一份草稿[\s\S]*课题组[\s\S]*本周核对抽样方案/);
    cmd('papers', 'access', { projectId: 'sample', mode: 'none' });
    await shared.waitFor({ state: 'hidden' });
    assert.match(await composer.inputValue(), /本周核对抽样方案/);
    await button('设置').click();
    await p.locator('select[aria-label^=Language]').selectOption('en');
    await button('Close window').click();
    await notes.locator('summary').filter({ hasText: 'Memory review' }).click();
    assert.equal(await notes.getByLabel('Automatic review').inputValue(), 'auto');
    await button('Review now').waitFor();
    assert.doesNotMatch(await notes.innerText(), /\p{Script=Han}/u);
    await shot('memory-en');
  },
);

test('desktop Claude account block has one resume action and never replays the failed question', async t => {
  const { app, sid, cmd, state, chat, button, p } = await open(t, [], true);
  await app.inspect('claude');
  cmd(sid, 'model', {provider:'claude', model:'sonnet'});
  await chat(sid, 'verify-block');
  const notice = p.locator('.chat .recovery');
  await notice.getByText(/账号需要验证/).waitFor();
  assert.doesNotMatch(await notice.innerText(), /核对|PRIVATE|登录/);
  await button('前往验证').waitFor();
  await button('已验证，恢复').click();
  await notice.waitFor({state:'hidden'});
  assert.equal(state(sid)?.paused, false);
  assert.equal(app.messages.page(sid).messages.length,1);
});

test('review jumps to the failed request without resending or confirming a queued message', async t => {
  const { p, app, sid, state, chat, send, read, button, sheet, size, shot } = await open(t);
  await chat(sid, 'tool-overflow');
  await until(() => state(sid)?.review?.reason === 'tool_description_too_long');
  const id = state(sid)!.review!.id;
  const notice = p.locator('.chat .recovery');
  await notice.getByText(/工具说明过长/).waitFor();
  await send('hold this for later');
  await notice.getByText('已保存 1 条，等待投递').waitFor();
  assert.match(await notice.innerText(), /Alice[\s\S]*tool-overflow/);
  assert.doesNotMatch(await notice.innerText(), /hold this|PRIVATE/);
  const tool = p.locator('.tool-bar').filter({hasText:'压缩上下文'});
  assert.match(await tool.innerText(), /本轮失败/);
  await tool.click();
  await p.locator('.tool').getByText(/未收到完成回执/).waitFor();
  await p.locator('.tool-collapse').click();
  await p.locator('.tool').waitFor({state:'hidden'});
  assert.equal(await tool.getAttribute('aria-expanded'),'false');
  await size(375, 667);
  await button('前去核对').click();
  await notice.getByText(/只看到压缩上下文/).waitFor();
  await notice.locator('.recovery-tools').getByText('执行结果未确认').waitFor();
  assert.ok(await read('tool-overflow').evaluate(el =>
    !!el.closest('[data-message]')?.getAnimations().length));
  assert.equal(state(sid)?.review?.id, id);
  assert.equal(state(sid)?.queue.length, 1);
  assert.equal(app.messages.page(sid).messages.filter(m => m.text === 'tool-overflow').length, 1);
  assert.ok(await notice.evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot('recovery-direct');
  await button('标为已核对').click();
  await sheet.getByText(/确认仅清除待核对标记/).waitFor();
  await button('已核对').click();
  await until(() => !state(sid)?.review);
  assert.ok(state(sid)?.paused);
  assert.equal(state(sid)?.queue.length, 1);
  // The Server commits confirmation before the renderer receives its event.
  await tool.filter({ hasText: /结果未确认/ }).waitFor();
  assert.match(await tool.innerText(), /结果未确认/);
});

test('session recovery keeps chat available and separates retry, recheck and confirmation', { timeout: 35000 }, async (t) => {
  const { p, app, sid, state, chat, replies, store, l, send, button, read, sheet, close, size, shot, contact, mark } = await open(t);
  // The local NDJSON peer never uses an account. Keep its queue paused while
  // simulating the precise engine snapshots a device receives over HTTP.
  await chat(sid, 'ready');
  await until(() => replies(sid).length && !state(sid)?.active);
  await read('ready').getByText('已送达引擎').waitFor();
  await app.command({ id: 'pause-local', kind: 'pause', sessionId: sid });
  const snapshot = app.snapshot.bind(app);
  type Frame = ReturnType<typeof snapshot>['sessions'][number];
  const busy = {
    id: 'recovery-one',
    stage: 'resume',
    status: 'waiting',
    reason: 'thread_busy',
    category: 'busy',
    method: '/private/method',
    retries: 2,
    rpcCode: -32001,
  } as const;
  let patch: Partial<Frame> = {};
  t.mock.method(app, 'snapshot', () => {
    const data = snapshot();
    Object.assign(data.sessions.find((s) => s.id === sid)!, {
      paused: false, shared: true, sharedReadOnly: true, sharedLimited: true, ...patch,
    });
    return data;
  });
  const update = (fields: Partial<Frame>) => {
    patch = fields;
    store.record(l.state(sid)!, { type: 'session.recovery' }, 'server', false);
  };
  const calls: Record<string, string>[] = [];
  const original = app.command.bind(app);
  t.mock.method(app, 'command', async (body: Record<string, string>) => {
    if (body.sessionId === sid && (body.kind === 'pause' || body.kind === 'resume')) {
      update({ ...patch, paused: body.kind === 'pause' });
      return { id: body.id, sessionId: body.sessionId };
    }
    if (!['retry', 'recheck', 'confirm'].includes(body.kind)) return original(body);
    calls.push(body);
    return { id: body.id, sessionId: body.sessionId };
  });
  update({ recovery: busy });
  const notice = p.locator('.chat .recovery');
  const summary = notice.getByRole('status');
  await summary.getByText(/其他客户端/).waitFor();
  await send('ping');
  await read('ping').getByText('服务器已接收').waitFor();
  await notice.getByText('已保存 1 条，等待投递').waitFor();
  assert.doesNotMatch(await p.locator('.chat').innerText(), /需核对|条待投递|RPC|thread_busy/);
  await p.locator('.queue-preview').filter({hasText:'ping'}).waitFor();
  assert.equal(await button('核对结果').count(), 0);
  await shot('recovery-wait');
  const toggle = button('恢复详情');
  const details = notice.locator('.recovery-details');
  const freeze = () => toggle.evaluate(async el => {
    (el as HTMLElement).click();
    await Promise.resolve();
    const box = document.getElementById(el.getAttribute('aria-controls')!)!;
    const animation = box.getAnimations()[0]!;
    animation.pause();
    animation.currentTime = 90;
    return { inert: box.inert, hidden: box.getAttribute('aria-hidden'), height: box.offsetHeight };
  });
  const finish = () => details.evaluate(el => el.parentElement!.getAnimations()[0]!.finish());
  const closedDetails = async () => {
    await details.waitFor({state:'detached'});
    assert.deepEqual(await toggle.evaluate(el => {
      const box = document.getElementById(el.getAttribute('aria-controls')!)!;
      return [box.hidden, box.getAnimations().length];
    }), [true, 0]);
  };
  await toggle.click();
  await details.evaluate(el => Promise.all(el.parentElement!.getAnimations().map(a => a.finished)));
  assert.match(await notice.innerText(), /已重试 2 次[\s\S]*RPC 代码 · -32001/);
  assert.doesNotMatch(await notice.innerText(), /private|thread_busy/);
  assert.equal(await notice.getByText(/其他客户端/).count(), 1);
  const exit = await freeze();
  assert.equal(exit.inert, true);
  assert.equal(exit.hidden, 'true');
  assert.equal(await summary.count(), 1);
  assert.doesNotMatch(await notice.ariaSnapshot(), /RPC 代码|已重试/);
  await button('暂停后续投递').click();
  await notice.getByText(/已暂停新的执行/).waitFor();
  await notice.getByRole('button', { name: '恢复', exact: true }).click();
  await summary.getByText(/其他客户端/).waitFor();
  assert.equal(await summary.count(), 1);
  assert.doesNotMatch(await notice.ariaSnapshot(), /RPC 代码|已重试/);
  await finish();
  await closedDetails();
  assert.ok((await freeze()).height > 0);
  await finish();
  await toggle.click();
  await closedDetails();
  await p.emulateMedia({reducedMotion:'reduce'});
  await toggle.click();
  assert.ok(await details.evaluate(el => el.parentElement!.offsetHeight > 0 &&
    getComputedStyle(el.parentElement!).opacity === '1' && el.parentElement!.getAnimations().length === 0));
  await p.emulateMedia({reducedMotion:'no-preference'});
  await freeze();
  const leaving = await details.evaluateHandle(el => el.parentElement!.getAnimations()[0]!);
  await contact('Bob').click();
  await mark('Bob');
  assert.equal(await notice.count(), 0);
  await contact('Alice').click();
  await mark('Alice');
  assert.equal(await leaving.evaluate(a => a.playState), 'idle');
  await leaving.dispose();
  await closedDetails();
  await notice.getByRole('button', { name: '重试', exact: true }).click();
  await until(() => calls.length === 1);
  assert.equal(calls[0].sessionId, sid);
  assert.equal(calls[0].kind, 'retry');
  assert.equal(calls[0].recoveryId, busy.id);
  update({ recovery: { ...busy, category: 'transient', status: 'retrying', reason: 'engine_disconnected' } });
  await notice.getByText(/正在自动重试/).waitFor();
  update({ recovery: { ...busy, status: 'checking' } });
  await notice.getByText(/正在核对/).waitFor();
  assert.equal(await notice.getByRole('button', { name: /重试|核对结果/ }).count(), 0);
  update({ recovery: { ...busy, status: 'running' } });
  await notice.getByText(/仍在执行/).waitFor();
  assert.equal(await notice.getByRole('button', { name: /重试|核对结果/ }).count(), 0);
  update({ recovery: { ...busy, status: 'failed', category: 'login', reason: 'login_required' } });
  await button('查看登录状态').click();
  await sheet.getByText(/文件只读。.*部分 BotMeld 工具/).waitFor();
  await close();
  update({ recovery: { ...busy, status: 'failed', category: 'quota', reason: 'quota_exhausted' } });
  await notice.getByRole('button', { name: '查看额度' }).waitFor();
  update({ recovery: { ...busy, status: 'failed', category: 'configuration', reason: 'invalid_config' } });
  await notice.getByRole('button', { name: '查看引擎' }).waitFor();
  update({ recovery: { ...busy, status: 'failed', category: 'permission', reason: 'permission_denied' } });
  await notice.getByText(/当前权限不足/).waitFor();
  assert.equal(await button('检查权限').count(), 0);
  // A server that does not expose its member settings has no permissions link.
  Object.assign(app, { harness: new Harness(app.work, {}, () => false) });
  update(patch);
  await button('检查权限').click();
  await sheet.getByRole('switch', { name: '工作区写入' }).waitFor();
  await close();
  update({
    review: {
      id: 'review-one',
      reason: 'engine_rpc_error',
      canRecheck: true,
      diagnostic: { ...busy, stage: 'dispatch', category: 'unknown', reason: 'engine_rpc_error' },
    },
  });
  await button('重新检查').click();
  await until(() => calls.length === 2);
  assert.equal(calls[1].kind, 'recheck');
  assert.equal(calls[1].reviewId, 'review-one');
  await send('follow-up');
  await notice.getByText('已保存 2 条，等待投递').waitFor();
  await button('标为已核对').click();
  assert.equal(calls.length, 2);
  await button('已核对').click();
  await until(() => calls.length === 3);
  assert.equal(calls[2].kind, 'confirm');
  assert.equal(calls[2].reviewId, 'review-one');
  assert.equal(new Set(calls.map((c) => c.id)).size, 3);
  assert.equal(state(sid)?.queue.length, 2);
  await button('设置').click();
  await p.locator('select[aria-label^=Language]').selectOption('en');
  await button('Close window').click();
  await size(390, 800);
  await button('Recovery details').click();
  assert.doesNotMatch(await notice.innerText(), /\p{Script=Han}|engine_rpc_error|thread_busy|private/u);
  assert.ok(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await shot('recovery-mobile-en');
});

test('vertical wheel over a Markdown table scrolls chat, horizontal wheel scrolls the table', async t => {
  const {p,send} = await open(t);
  const row = '| ' + Array.from({length:20},(_,i)=>'Column'+i).join(' | ') + ' |';
  const text = [row,'|'+'---|'.repeat(20),...Array(22).fill(row)].join('\n');
  await send(text);
  const table = p.locator('.theirs .table-scroll').last();
  await table.waitFor();
  const log = p.locator('.bubbles');
  await p.waitForFunction(()=>!!document.querySelector('.theirs table tbody tr:nth-child(22)'));
  await table.evaluate(el=>el.scrollIntoView({block:'center'}));
  const rect = await table.boundingBox();
  assert.ok(rect);
  await p.mouse.move(rect.x+100,rect.y+rect.height/2);
  const start = await log.evaluate(el=>el.scrollTop);
  await p.mouse.wheel(0,-160);
  await p.waitForFunction(y=>document.querySelector('.bubbles')!.scrollTop < y-20,start);
  await p.mouse.wheel(150,0);
  await p.waitForFunction(()=>document.querySelector('.theirs .table-scroll')!.scrollLeft>0);
});

test('directory access settings, one-time and persistent read approval work at desktop and phone widths', {timeout:35000},async t=>{
  const temp=mkdtempSync(join(tmpdir(),'bm-dirs-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const root=join(temp,'Data');
  mkdirSync(join(root,'Study'),{recursive:true});
  writeFileSync(join(root,'Study','note.md'),'hello-folder');
  const {button,sheet,app,sid,l,closed,close,send,see,size}=await open(t,[],true,root);
  await button('设置').click();
  await sheet.getByText('全局默认权限与 Skills').click();
  await sheet.getByText('服务器目录权限').click();
  await sheet.getByText('Data',{exact:true}).click();
  await sheet.getByLabel('目录访问范围').selectOption('read');
  await button('保存目录权限').click();
  await until(()=>app.directories!.read().items[0]?.mode==='read');
  await close();
  await closed();
  await button('成员设置').click();
  await sheet.getByText('工作能力与 Skills').click();
  await sheet.getByText('服务器目录权限').click();
  await sheet.getByText('Data',{exact:true}).click();
  await sheet.getByText('Study',{exact:true}).click();
  await sheet.getByLabel('目录访问范围').selectOption('ask');
  await button('保存目录权限').click();
  await until(()=>app.directories!.read(l.actor(sid)!.id).items.some(i=>i.custom==='ask'));
  await close();
  await closed();
  await send('Test folder request');
  await button('查看审批').first().click();
  await sheet.getByText('目录访问授权').waitFor();
  await button('批准本次').click();
  await see('hello-folder');
  await until(()=>!l.state(sid)?.active);
  await send('Test folder request');
  await button('查看审批').first().click();
  await size(390,844);
  await sheet.getByText('目录访问授权').waitFor();
  assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button('始终允许 Alice 只读').click();
  await until(()=>app.directories!.read(l.actor(sid)!.id).items.some(i=>i.path==='Data/Study'&&i.custom==='read'));
  await closed();
});


test('desktop composer folds whole labels during divider drags and shares themed hints', {timeout:35000}, async t=>{
  const {p, button, shot, closed, sheet} = await open(t, [], true);
  const row = p.locator('main .composer-buttons');
  const engine = row.locator('.engine');
  const tip=p.getByRole('tooltip');
  await engine.hover();
  await tip.filter({hasText:'切换模型与推理强度'}).waitFor();
  assert.match(await tip.innerText(), /^Codex[^\n]*\n切换模型与推理强度$/);
  await shot('composer-model-hint-zh');
  await engine.filter({hasText:'0%'}).click();
  await sheet.getByLabel('对话引擎').selectOption('antigravity');
  await sheet.getByLabel('模型',{exact:true}).selectOption('claude-sonnet-5-5-high');
  await button('保存').click();
  await closed();
  await p.evaluate(()=>Object.assign(localStorage,{language:'en',palette:'jade',dark:'true'}));
  await p.reload();
  await engine.click();
  await sheet.getByText(/81%/).first().waitFor();
  await p.keyboard.press('Escape');
  await closed();
  await engine.filter({hasText:'81%'}).waitFor();
  const input=p.locator('#message');
  await input.fill('Keep this draft');
  const scope=row.locator('.scope');
  assert.equal(await scope.textContent(),'Current Only');
  const delegate=row.getByRole('button',{name:'Delegate',exact:true});
  assert.equal(await delegate.innerText(),'');
  const stage = p.locator('main.stage');
  const grip = (await p.locator('.right-split').boundingBox())!;
  const left = (await stage.boundingBox())!.x;
  await p.mouse.move(grip.x+5,210);
  await p.mouse.down();
  const drag=async (width:number)=>{
    await p.mouse.move(left+width,210);
    await p.waitForFunction(w=>document.querySelector('main')?.clientWidth===w,width);
    // Cross the ResizeObserver delivery for this width before measuring.
    // Do not wait on overflow itself, which is the invariant under test.
    await row.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    return row.evaluate(el=>{
      const labels=['recipient','provider','context','model'].map(key=>el.querySelector<HTMLElement>('[data-detail="'+key+'"]')!);
      return {
        overflow:el.scrollWidth-el.clientWidth,
        order:labels.map(part=>Number(part.hasAttribute('data-shown'))).join(''),
        clipped:labels.some(part=>part.hasAttribute('data-clipped') && getComputedStyle(part).visibility!=='hidden'),
      };
    });
  };
  let previous='1111';
  for(const width of [800,720,640,580,540,505,483,450,410,398,375,352]) {
    const state=await drag(width);
    assert.match(state.order,/^1*0*$/);
    assert.ok(state.order<=previous && state.overflow<=1 && !state.clipped,JSON.stringify({width,...state}));
    previous=state.order;
  }
  assert.equal(previous,'0000');
  await p.mouse.up();
  await p.waitForFunction(()=>document.querySelector('[data-detail="recipient"]')!.getBoundingClientRect().width===0);
  assert.ok(await scope.locator('img').isVisible());
  assert.equal(await scope.locator('[data-detail]').isVisible(),false);
  await shot('composer-min');
  for (const [element,text] of [[delegate,'Delegate'],[scope,'Alice'],[engine,'claude-sonnet-5-5-high']] as const) {
    await element.hover();
    await tip.filter({hasText:text}).waitFor();
    assert.equal(await element.getAttribute('title'),null);
    assert.ok(await tip.evaluate(el=>{
      const box=el.getBoundingClientRect(), row=document.querySelector('.composer-buttons')!.getBoundingClientRect();
      return box.left>=row.left-1 && box.right<=row.right+1 && box.bottom<=row.top && getComputedStyle(el).pointerEvents==='none';
    }));
  }
  assert.match(await tip.innerText(), /^Antigravity[^\n]*81%\nChange model and reasoning effort$/);
  assert.equal(await tip.evaluate(el => {
    const css = getComputedStyle(el);
    return (el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight);
  }), 2);
  await shot('composer-model-hint');
  await p.keyboard.press('Escape');
  await tip.waitFor({state:'detached'});
  await scope.click();
  assert.equal(await scope.getAttribute('aria-pressed'),'true');
  await scope.click();
  assert.equal(await input.inputValue(),'Keep this draft');
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.mouse.move(left+352,210);
  await p.mouse.down();
  assert.match((await drag(800)).order,/^111/);
  await p.mouse.up();
  assert.equal(await scope.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).length),0);
  await p.locator('.window-pin').hover();
  await tip.waitFor();
  assert.match(await tip.innerText(), /Keep BotMeld on top/);
  assert.ok(await tip.evaluate(el=>el.getBoundingClientRect().top>=0 && el.getAnimations().length===0));
});

test('native context controls show only the selected binding, retain drafts and open management', {timeout:50000}, async t => {
  const { p, size, button, sheet, composer, send, see, shot, app, sid, closed, close } = await open(t,[],true);
  const trigger = p.locator('.context-trigger');
  const view = () => app.snapshot().sessions.find(s=>s.id===sid)!.threads;
  await trigger.filter({hasText:'— / —'}).waitFor();
  await send('idle-budget');
  await see('idle-budget');
  await until(()=>!!view()?.compactToken);
  await composer.fill('保留这条草稿');
  await trigger.filter({hasText:'211K / 258K'}).waitFor();
  await trigger.focus();
  await p.getByRole('tooltip').filter({hasText:'211,111 / 258,400'}).waitFor();
  const top = await p.locator('.bubbles').evaluate(el=>el.scrollTop);
  await trigger.press('Enter');
  const panel = p.locator('.context-panel');
  await panel.getByText('211,111 / 258,400 tokens',{exact:true}).waitFor();
  const box = await p.locator('.sheet-nativeContext').boundingBox();
  assert.ok(box && box.y+box.height <= (await trigger.boundingBox())!.y);
  await shot('context-desktop');
  await button('压缩与轮换策略').click();
  await sheet.getByLabel('Claude Code',{exact:true}).waitFor();
  await button('返回上一页').click();
  await button('压缩上下文').click();
  await p.locator('.sheet-confirm[open]').getByRole('button', { name: '压缩上下文', exact: true }).click();
  await panel.getByText('减少 91%').waitFor();
  await shot('context-after');
  await close();await closed();
  assert.equal(await composer.inputValue(),'保留这条草稿');
  assert.equal(await p.locator('.bubbles').evaluate(el=>el.scrollTop),top);
  await p.locator('.who').first().click({button:'right'});
  await sheet.getByText('近期原生会话').waitFor();
  await close();await closed();
  for (const width of [695,571,493,399,398,355,335]) {
    await p.locator('.stage').evaluate(async (el,w)=>{
      el.style.width=w+'px';el.style.maxWidth=w+'px';
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },width);
    const row=p.locator('.composer-buttons');
    assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'no overflow at '+width);
    if(width===355) await shot('context-narrow');
  }
  await p.locator('.stage').evaluate(el=>{el.style.width='';el.style.maxWidth=''});
  await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  for (const [width,height] of [[375,667],[430,932]]) {
    await size(width,height);
    await composer.focus();
    const balance = p.locator('.phone-balance');
    const rect = await balance.boundingBox();
    assert.ok(rect && rect.width>=44 && rect.height>=44);
    await balance.click();
    await sheet.locator('.context-current').filter({hasText:'19K / 258K'}).waitFor();
    assert.ok(await sheet.locator('.context-overview').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot('context-phone-'+width);
    await button('上下文详情与管理').click();
    await panel.getByText('减少 91%').waitFor();
    await shot('context-phone-detail-'+width);
    await button('返回上一页').click();
    await sheet.getByLabel('对话引擎').selectOption('claude');
    assert.equal(await sheet.locator('.context-overview').count(),0);
    await close();await closed();
    assert.equal(await composer.inputValue(),'保留这条草稿');
  }
});

test('native compaction and switching are distinct in chat and member settings', {timeout:40000}, async t=>{
  const {button, p, composer, send, see, app, sid, close, closed}=await open(t);
  await send('compact-meter-fixture');
  const progress=p.locator('.thinking').filter({hasText:'正在压缩上下文'});
  await progress.waitFor();
  await composer.fill('draft');
  await see('compact-meter-fixture');
  await progress.waitFor({state:'hidden'});
  assert.equal(await composer.inputValue(), 'draft');
  const view=()=>app.snapshot().sessions.find(s=>s.id===sid)!.threads!;
  const prior=view().revision;
  await button('成员设置').click();
  await p.getByText('近期原生会话', {exact:true}).click();
  await p.getByText(/已压缩 1 次.*24 \/ 258,400 tokens/).waitFor();
  await button('换新原生会话').click();
  await p.locator('.sheet-confirm[open]').getByRole('button', { name: '换新原生会话', exact: true }).click();
  await button('取消切换').waitFor();
  await close();
  await closed();
  await send('second');
  await until(()=>view().revision!==prior && view().recent.some(v=>v.archived&&v.reason==='manual'));
  await see('second');
  await until(()=>!!view().compactToken);
  const after=view().revision;
  await button('成员设置').click();
  await button('压缩上下文').click();
  await p.locator('.sheet-confirm[open]').getByRole('button', { name: '压缩上下文', exact: true }).click();
  await until(()=>view().recent.some(v=>v.current && v.manual===1));
  assert.equal(view().revision,after);
  await p.getByText('近期原生会话',{exact:true}).click();
  await p.getByText(/手动 1.*19,265/).waitFor();
});

test('global memory distribution receipts open and undo only the named Worker notebook', {timeout:30000}, async t => {
  const { app, cmd, contact, mark, send, p, sheet, close, closed } = await open(t);
  const worker = cmd('papers','worker',{name:'Records'});
  await contact('论文助手').click();
  await mark('论文助手');
  await send('Test tool:' + JSON.stringify({ tool:'memory_write', args:{
    scope:'worker', workerId:worker.workerId, text:'每周三整理', review:true,
  } }));
  const card = p.locator('main .change-proposal');
  await card.getByText('Records · 此助手和直属 Worker 可检索').waitFor();
  await card.getByRole('button',{name:'确认保存'}).click();
  const receipt = p.locator('main .agreement').filter({hasText:'Records · 已写入成员记忆'});
  await receipt.getByRole('button',{name:'查看成员记忆'}).click();
  await sheet.locator('.member-note summary').click();
  await sheet.getByText('每周三整理',{exact:true}).last().waitFor();
  await sheet.getByText('此助手和直属 Worker 可检索',{exact:true}).waitFor();
  await close();
  await closed();
  assert.equal(app.notes.list({botId:'papers'}).items.length,0);
  assert.equal(app.notes.list({botId:worker.workerId}).items.length,1);
  await receipt.getByRole('button',{name:'撤销更改'}).click();
  await p.locator('main .agreement').filter({hasText:'Records · 成员记忆 · 已撤销更改'}).waitFor();
  assert.equal(app.notes.list({botId:worker.workerId}).items.length,0);
});

test('chat text proposals distinguish project edits and personal instructions', {timeout:30000},async t=>{
  const { p, app, sid, send, l, button, shot } = await open(t);
  const target = { projectId:'sample' };
  app.notes.save({ ...target, visibility:'scope', text:'由一位成员复核样本。' });
  const card = p.locator('main .change-proposal');
  await send('请把项目记忆里的样本复核要求改为两个人独立复核');
  await card.getByText('修改项目记忆').waitFor();
  await card.getByText('由一位成员复核样本。').waitFor();
  await card.getByText('由两位成员独立复核样本。').waitFor();
  await shot('project-edit');
  await card.getByRole('button',{name:'确认修改'}).click();
  await button('查看项目记忆').waitFor();
  assert.equal(app.notes.list(target).items[0]!.text, '由两位成员独立复核样本。');
  await send('先提议更新长期工作指令');
  await card.getByText('Alice · 仅适用于此助手').waitFor();
  await card.getByText('优先使用简短直接的表述。').waitFor();
  assert.ok(!l.actor(sid)?.instructions);
  await card.getByRole('button',{name:'应用更改'}).click();
  const instruction = p.locator('main .agreement').filter({hasText:'已更新工作指令'});
  const undo = instruction.getByRole('button',{name:'撤销更改',exact:true});
  await undo.waitFor();
  assert.equal(l.actor(sid)?.instructions,'优先使用简短直接的表述。');
  await undo.click();
  await p.locator('main .agreement summary').filter({hasText:'已撤销更改'}).waitFor();
  assert.ok(!l.actor(sid)?.instructions);
  assert.equal(app.notes.list(target).items[0]!.text, '由两位成员独立复核样本。');
  await button('查看项目记忆').click();
  await p.getByRole('button',{name:'记忆',exact:true}).waitFor();
});

test('chat profile change shows a diff, syncs with settings and can be undone', {timeout:30000},async t=>{
  const {p,send,sid,l,button,sheet,close,closed}=await open(t);
  const rule='以后正式审阅文章时，都让三个引擎分别审阅一下。';
  await send(rule);
  const change=p.locator('main .agreement');
  await change.getByText('已更新派工偏好',{exact:false}).click();
  await change.getByText('+ '+rule,{exact:true}).waitFor();
  await button('成员设置').click();
  assert.equal(await sheet.getByLabel('派工偏好').inputValue(),rule);
  await close();await closed();
  await change.getByRole('button',{name:'撤销更改'}).click();
  await change.getByText('已撤销更改',{exact:false}).waitFor();
  assert.equal(l.actor(sid)?.delegation,undefined);
});

test('Doubao Search requires credentials, a confirmed check and independent enablement', { timeout: 48000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-search-ui-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let requests = 0;
  const { button, sheet, p, w, close, closed } = await open(t, [], false, undefined, {
    root, searchRequest: async () => {
      ++requests;
      return Response.json({ Result: { WebResults: [] } });
    },
  });
  const settings = async () => {
    await button('设置').click();
    await sheet.getByRole('button', { name: /服务与状态/ }).click();
    await button('服务连接').click();
    await sheet.getByText('豆包搜索', { exact: true }).click();
  };
  await settings();
  const source = sheet.getByLabel('凭据来源');
  assert.equal(await source.inputValue(), '');
  assert.ok(await button('保存连接').isDisabled());
  await source.selectOption('dedicated');
  const sample = 'test-only-fixture-0000000000000000';
  await sheet.getByLabel('Access Key', { exact: true }).fill('test-only-access-00000000000');
  await sheet.getByLabel('Secret Key', { exact: true }).fill(sample);
  assert.equal(await sheet.getByLabel('缓存时长（秒）').inputValue(), '300');
  await button('保存连接').click();
  await button('确认保存').click();
  await button('测试连接').waitFor();
  const service = () => w.connections!.page().services.find(s => s.search)!;
  assert.equal(service().enabled, false);
  assert.ok(!JSON.stringify(service()).includes(sample));
  assert.ok(await button('启用服务').isDisabled());
  await button('测试连接').click();
  await button('确认测试').waitFor();
  assert.equal(requests, 0);
  await button('确认测试').click();
  await until(() => service().allowed.includes('web_search_cn'));
  assert.equal(service().enabled, false);
  assert.equal(requests, 1);
  await button('启用服务').click();
  await p.locator('.sheet-confirm[open]').getByRole('button', { name: '启用服务', exact: true }).click();
  await until(() => service().enabled);
  await close();
  await closed();
  await settings();
  await button('调用记录').click();
  await sheet.locator('.mcp-call').filter({ hasText: '测试连接' }).waitFor();
  await button('工具与权限').click();
  assert.ok(await sheet.getByLabel('web_search_cn').isChecked());
  await sheet.getByLabel('web_search_cn').uncheck();
  await button('保存权限').click();
  await button('确认授权').click();
  await until(() => !service().enabled && !service().allowed.length);
  await button('编辑连接').click();
  assert.equal(await sheet.locator('input[type=password]').count(), 0);
  assert.equal(requests, 1);
});

test('extension management uses the real Skill library, verified MCP grants and conversation receipts', {timeout:60000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),'bm-desktop-extension-'));
  const fixture=await catalog();
  const {button,sheet,p,send,w,closed,close}=await open(t,[],false,undefined,{root,mcp:fixture.mcp});
  t.after(()=>{fixture.close();rmSync(root,{recursive:true,force:true})});
  await button('设置').click();
  await sheet.getByText('Skill 库',{exact:true}).click();
  await button('新建技能').click();
  await sheet.locator('input[name="name"]').fill('study-review');
  await sheet.locator('input[name="description"]').fill('方法复核');
  await sheet.locator('textarea[name="body"]').fill('Check methods and references.');
  await button('保存').click();
  await sheet.getByText('study-review',{exact:true}).first().waitFor();
  const list=w.library!.request({action:'list'});
  assert.ok(list.kind==='list'&&list.items.some(v=>v.name==='study-review'));
  await sheet.getByLabel('全部来源').selectOption('builtin');
  await sheet.getByText('bm-team',{exact:true}).first().click();
  await button('定制副本').click();
  await sheet.locator('textarea[name="body"]').fill('Custom team method.');
  await button('保存副本').click();
  await sheet.getByLabel('全部来源').selectOption('managed');
  await sheet.getByText('bm-team-custom',{exact:true}).first().waitFor();
  const builtin=w.library!.request({action:'read',skillId:'bm-team'});
  assert.ok(builtin.kind==='detail' && builtin.body!=='Custom team method.');
  await close();
  await closed();
  await button('设置').click();
  await sheet.getByText('自定义资源',{exact:true}).click();
  await sheet.getByText(/study-review/).first().waitFor();
  await button('清空选择').click();
  assert.ok(await sheet.getByRole('button',{name:/导出所选/}).isDisabled());
  await close();
  await closed();
  await button('设置').click();
  await sheet.getByRole('button',{name:/服务与状态/}).click();
  await button('服务连接').click();
  await sheet.getByText('MCP 服务',{exact:true}).click();
  const packages=sheet.locator('.extension-packages');
  await packages.locator(':scope > summary').click();
  await button('导出全部扩展').waitFor();
  const bundle=w.connections!.registry({action:'export'}).bundle!;
  assert.ok(bundle.skills.some(s=>s.data.name==='bm-study-review'));
  await packages.locator('input[type=file]').setInputFiles({name:'demo.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))});
  await packages.getByText('Skill · bm-study-review').waitFor();
  await packages.locator(':scope > summary').click();
  await button('添加服务').click();
  await sheet.getByLabel('服务名称').fill('Research');
  await sheet.getByLabel('服务地址').fill('https://mcp.test/auth');
  await sheet.getByLabel('访问令牌',{exact:true}).fill(fixture.secret);
  await button('保存连接').click();
  await button('确认保存').click();
  await button('测试连接').click();
  await until(()=>w.connections!.page().services[0]?.count===1);
  await button('工具与权限').click();
  await sheet.getByLabel('research_lookup').check();
  await button('保存权限').click();
  await button('确认授权').click();
  await button('启用服务').click();
  await p.locator('.sheet-confirm[open]').getByRole('button', { name: '启用服务', exact: true }).click();
  await until(()=>w.connections!.page().services[0]?.enabled);
  assert.ok(!(await p.locator('body').innerText()).includes(fixture.secret));
  await button('停用服务').click();
  await until(()=>!w.connections!.page().services[0]?.enabled);
  await close();
  await closed();
  await send('以后保留这个方法');
  await p.locator('.agreement').filter({hasText:'sample-audit'}).waitFor();
  await button('撤销更改').click();
  await p.locator('.agreement').filter({hasText:'已有新版本'}).waitFor();
  await send('以后添加服务 '+fixture.url);
  await button('管理连接').click();
  await sheet.getByLabel('服务地址').waitFor();
});

test('phone and desktop views only mark visible replies read and share local Bot settings', { timeout: 38000 }, async t => {
  const {p,button,app,sid,sheet,close,closed,send,see,chat,size}=await open(t);
  const device=app.devices.list()[0]!;
  await button('设置').click();
  await sheet.getByText('服务器与设备',{exact:true}).click();
  await sheet.getByText('按 Bot 设置本机通知').click();
  await sheet.locator('.alert-preference').filter({hasText:'Alice'}).locator('select').selectOption('false');
  await until(()=>app.devices.notifications(device.id)?.bots[app.work.ledger.actor(sid)!.id]===false);
  await sheet.getByRole('button',{name:'修改设备名称'}).click();
  await sheet.getByLabel('设备名称',{exact:true}).fill('My PC');
  await sheet.locator('.rename-device button').first().click();
  await until(()=>app.devices.device(device.id).name==='My PC');
  await close();await closed();
  await button('成员设置').click();
  assert.equal(await sheet.locator('.alert-preference select').inputValue(),'false');
  await close();await closed();
  const card=()=>app.inbox.page(device.id,0,true).items.find(i=>i.sessionId===sid&&i.kind==='message');
  const log=p.getByRole('log',{name:'消息记录'});
  await p.bringToFront();
  await send('start\n'+'sample line\n'.repeat(64)+'end');
  await see('sample line');
  await until(()=>!!card()?.readAt);
  // Complete the first turn before scrolling. A late frame can otherwise
  // follow its last update between a scripted scrollTop and the scroll event.
  await until(() => !app.work.ledger.state(sid)?.active);
  // A late preview changes the inner column height without resizing the viewport.
  const atBottom = () => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 2);
  await log.locator('.column').evaluate(el => { el.style.paddingBottom = '133px'; });
  await p.waitForFunction(() => {
    const el = document.querySelector('.bubbles[role="log"]')!;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  await log.evaluate(el => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await button('回到最新消息').waitFor();
  await log.locator('.column').evaluate(el => { el.style.paddingBottom = '0'; });
  await chat(sid,'Second reply');
  await see('Second reply');
  await until(()=>card()?.unreadCount===1);
  await p.waitForTimeout(300);
  assert.equal(await atBottom(),false);
  assert.equal(card()?.unreadCount,1);
  await log.evaluate(el=>{el.scrollTop=el.scrollHeight});
  await until(()=>!!card()?.readAt);
  await size(375,667);
  await p.reload();
  await p.locator('.mobile-record').filter({hasText:'Alice'}).waitFor();
  await chat(sid,'New on mobile');
  await until(()=>card()?.unreadCount===1);
  await p.locator('.mobile-record').filter({hasText:'Alice'}).click();
  await see('New on mobile');
  await until(()=>!!card()?.readAt);
});

test(
  'service monitoring shows verified balance separately from prepaid speech allowance',
  { timeout: 35000 },
  async (t) => {
    const { app, button, p, sheet, close } = await open(t, [
      { id: 'voice', kind: 'service', name: '豆包语音', provider: 'doubao' },
    ]);
    app.monitors.speechProbe = async () => ({
      kind: 'service',
      provider: 'doubao',
      state: 'verified',
      speechModel: 'seed-asr-realtime-2.0',
      speechPack: { state: 'verified', totalHours: 20, usedHours: 1.73, free:{totalHours:20, usedHours:1.73} },
      speechPlan: { month:'2026-12', checkedAt:Date.now(), concurrency:50, payable:0, hourlyPrice:1 },
      billing: { state: 'verified', available: 23.4 },
    });
    const peer = { id: 'server', manage: true };
    const item = app.monitors.page(peer).items.find((x) => x.id === 'voice')!;
    app.monitors.command(peer, {
      id: 'enableVoiceMonitor',
      kind: 'save',
      target: item.id,
      revision: item.revision,
      interval: 300,
      notify: false,
      paused: false,
    });
    await button('设置').click();
    await sheet.getByRole('button', { name: /服务与状态/ }).click();
    await sheet.getByText('余 18小时16分', { exact: true }).waitFor();
    await button('置顶到左栏 · 豆包语音').click();
    await close();
    await p.locator('nav .mon-dock').getByText('余 18小时16分').waitFor();
    await button('查看监控详情 · 豆包语音').click();
    await sheet.getByText('火山引擎账户可用余额 CNY ¥23.40').waitFor();
    await sheet.getByText('免费时长剩余').waitFor();
    await sheet.getByText('已用 1小时44分 / 共 20 小时').waitFor();
    assert.equal(await sheet.locator('.mon-speech-pack .mon-track i').evaluate(el => (el as HTMLElement).style.width), '91%');
    assert.equal(await sheet.getByText(/最近听写/).count(), 0);
    await sheet.getByText('识别模型 · seed-asr-realtime-2.0').waitFor();
    assert.deepEqual(await sheet.locator('.mon-billing strong').allTextContents(), ['CNY ¥0.00','CNY ¥1.00/小时']);
    assert.equal(await sheet.locator('option[value="86400"]').textContent(), '24 小时');
    assert.equal(await sheet.getByText(/HTTP 200/).count(), 0);
    await sheet.getByText('本设备语音输入').waitFor();
    await sheet.getByRole('button',{name:/同步 Server 密钥.*听写未开启/}).click();
    const method = sheet.getByLabel('语音转写方式');
    assert.equal(await method.inputValue(), 'synced');
    await method.selectOption('relay');
    await button('保存').click();
    await sheet.getByRole('button',{name:/使用 Server 密钥（转发）.*Server 未配置密钥.*听写未开启/}).waitFor();
    await sheet.getByText('服务器配置').waitFor();
    await button('配置语音与火山引擎凭据').click();
    await sheet.getByText('火山引擎 · 语音包与余额').waitFor();
  },
);

test('service monitor drops resolved failures from connections with identical tool names', { timeout: 35000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-monitor-tools-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const { app, button, sheet, size } = await open(t, [
    { id: 'social', kind: 'service', name: 'TikHub', provider: 'tikhub' },
  ], false, undefined, { root });
  const service = app.work.connections!;
  const at = Date.now();
  let tools = ['lookup', 'lookup'];
  service.probe = async provider => ({kind: 'service', provider, state: 'verified',
    account:{balance:1.081,freeCredit:.006}, platforms:['xiaohongshu','weibo','twitter']});
  service.observations = r => ({
    ...r, state: 'partial', failures: tools.map(tool => ({tool, problem: 'denied', at, httpStatus: 403})),
  });
  const peer = { id: 'server', manage: true };
  const item = app.monitors.page(peer).items.find(x => x.id === 'social')!;
  app.monitors.command(peer, {
    id: 'enableSocial', kind: 'save', target: item.id, revision: item.revision,
    interval: 300, notify: false, paused: false,
  });
  await button('设置').click();
  await sheet.getByRole('button', {name: /服务与状态/}).click();
  await button('查看监控详情 · TikHub').click();
  await sheet.getByText('已验证平台 · 小红书 · 微博 · X / Twitter').waitFor();
  assert.deepEqual(await sheet.locator('.mon-billing strong').allTextContents(), ['USD $1.081','USD $0.006']);
  const failures = sheet.locator('small.caution').filter({hasText: '403'});
  await failures.nth(1).waitFor();
  assert.equal(await failures.count(), 2);
  for (const width of [1440, 375]) {
    await size(width, 800);
    tools = ['search'];
    await button('同步最新状态').click();
    await failures.filter({hasText: 'search'}).waitFor();
    assert.equal(await failures.count(), 1);
    tools = ['lookup', 'lookup'];
    await button('同步最新状态').click();
    await failures.filter({hasText: 'lookup'}).nth(1).waitFor();
    assert.equal(await failures.count(), 2);
  }
});

test(
  'Windows owner changes device permissions without losing the other client draft',
  { timeout: 45000 },
  async (t) => {
    const { app, button, sheet, server, invite, admin, pair: pairPhone } = await open(t);
    const other = await desktop();
    t.after(other.close);
    await other.size(1220, 840);
    await pair(other.page, server.port, await invite(admin));
    const device = app.devices.list().find((d) => !d.manage)!;
    const draft = other.page.getByRole('textbox', { name: '消息', exact: true });
    const connect = other.page.getByRole('button', { name: '接入已有项目' });
    await draft.fill('未发送草稿');
    assert.equal(await connect.count(), 0);
    await pairPhone('ios');
    await button('设置').click();
    await sheet.getByText('服务器与设备', { exact: true }).click();
    const selectors = sheet.locator('.device-role select');
    await selectors.nth(1).waitFor();
    assert.equal(await selectors.nth(1).locator('option[value="owner"]').count(), 0);
    const role = selectors.first();
    await role.selectOption('manager');
    await sheet.getByRole('button', { name: '返回', exact: true }).click();
    assert.equal(await role.inputValue(), 'standard');
    for (const level of ['manager', 'standard']) {
      await role.selectOption(level);
      await sheet.getByRole('button', { name: '确认更改权限' }).click();
      await until(() => app.devices.device(device.id).manage === (level === 'manager'));
      await connect.waitFor({ state: level === 'manager' ? 'visible' : 'hidden', timeout: 10000 });
      assert.equal(await role.inputValue(), level);
      assert.equal(await draft.inputValue(), '未发送草稿');
    }
    assert.equal(app.devices.list().length, 3);
  },
);

test(
  'server folder picker shares a root, remembers favorites and connects a nested project on a phone',
  { timeout: 40000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'bm-tree-'));
    const data = join(base, '实验资料');
    mkdirSync(join(data, 'Project A'), { recursive: true });
    const prior = process.env.BOTMELD_PROJECT_ROOTS;
    delete process.env.BOTMELD_PROJECT_ROOTS;
    t.after(() => {
      rmSync(base, { recursive: true, force: true });
      if (prior !== undefined) process.env.BOTMELD_PROJECT_ROOTS = prior;
    });
    const { p, sheet, button, server, pair: device, invite, l } = await open(t);
    await button('接入已有项目').click();
    const address = sheet.getByLabel('服务器绝对路径');
    await address.fill(data);
    await address.press('Enter');
    await button('收藏此目录').click();
    await button('取消收藏').waitFor();
    await button('上一级目录').click();
    await sheet.getByText('实验资料', { exact: true }).waitFor();
    await sheet.getByLabel('切换位置').selectOption(data);
    await sheet.getByText('Project A', { exact: true }).waitFor();
    await button('开放给管理设备').click();
    await sheet.locator('button.destructive').click();
    await button('取消开放').waitFor();
    assert.equal(await p.locator('dialog[open]').count(), 1);
    const phone = await desktop();
    t.after(phone.close);
    // A manager invite issued by a phone does not grant the test desktop owner access.
    const issuer = await device('ios', true);
    await pair(phone.page, server.port, await invite(issuer.c, true));
    await phone.size(375, 812);
    await phone.page.reload();
    const mobile = phone.page;
    await mobile.locator('.mobile-tabs').getByRole('button', { name: '项目' }).click();
    await mobile.getByRole('button', { name: '接入已有项目' }).click();
    const pane = mobile.locator('dialog .sheet-body:not([hidden])');
    await pane.getByText('Project A', { exact: true }).click();
    await pane.getByRole('button', { name: '只读预览此目录' }).waitFor();
    assert.equal(await pane.getByRole('button', { name: '开放给管理设备' }).count(), 0);
    assert.ok(await pane.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    await pane.getByRole('button', { name: '只读预览此目录' }).click();
    await pane.getByRole('button', { name: '选择团队与权限' }).click();
    await pane.getByRole('button', { name: '确认只读接入' }).click();
    await mobile.locator('dialog').waitFor({ state: 'hidden' });
    assert.equal(
      l.db.prepare('SELECT writable FROM project_repositories WHERE path=?').get(join(data, 'Project A'))
        ?.writable,
      0,
    );
  },
);

test('member workspace write respects server policy and refreshes after confirmed project permission',
  {timeout: 45000}, async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'bm-write-'));
    mkdirSync(join(base, '只读主目录'));
    const previous = {
      BOTMELD_PROJECT_ROOTS: process.env.BOTMELD_PROJECT_ROOTS,
      BOTMELD_PROJECT_WRITE: process.env.BOTMELD_PROJECT_WRITE,
    };
    process.env.BOTMELD_PROJECT_ROOTS = base;
    process.env.BOTMELD_PROJECT_WRITE = '1';
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(base, { recursive: true, force: true });
    });
    const {p, sheet, button, app, closed, size} = await open(t, [], true);
    const writable = () => app.work.files.writable({kind:'project', id:'sample'});
    await p.locator('.project-route').click();
    await button('项目设置').click();
    await sheet.getByText('工作目录与 Git').click();
    await button('绑定服务器目录').click();
    await sheet.getByText('只读主目录', {exact:true}).click();
    await button('只读预览此目录').click();
    await button('确认为主工作目录').click();
    await sheet.getByText('改为读写').waitFor();
    await button('关闭窗口').click();
    await closed();
    assert.equal(writable(), false);
    process.env.BOTMELD_PROJECT_WRITE = '0';
    await button('成员设置').click();
    await sheet.getByText('工作能力与 Skills').click();
    const toggle = sheet.getByRole('switch', {name:'工作区写入'});
    assert.ok(await toggle.isDisabled());
    const edit = button('将「课题组」主目录改为读写');
    await sheet.getByText('服务器未开放项目目录写入，请联系管理员。').waitFor();
    assert.equal(await edit.count(), 0);
    await button('返回上一页').click();
    process.env.BOTMELD_PROJECT_WRITE = '1';
    await sheet.getByText('工作能力与 Skills').click();
    await edit.click();
    await sheet.getByText(/影响整个项目的 Bot 和 Worker/).waitFor();
    await button('返回').click();
    assert.equal(writable(), false);
    await size(375,812);
    await edit.click();
    await button('确认更改权限').click();
    await sheet.locator('input[aria-label="工作区写入"]:enabled:checked').waitFor();
    assert.equal(writable(), true);
    assert.equal(await edit.count(), 0);
    assert.equal(await sheet.getByText('撤销全部权限').count(), 0);
    await toggle.click();
    await button('保存').click();
    await sheet.getByText('工作能力与 Skills').click();
    assert.equal(await toggle.isChecked(), false);
    assert.equal(writable(), true);
  });

test(
  'existing team changes its main folder, manages additional folders and restores the removed project',
  { timeout: 50000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'bm-folders-'));
    for (const name of ['原目录', '新目录', '参考文献', '实验记录']) mkdirSync(join(base, name));
    writeFileSync(join(base, '参考文献', 'literature.md'), '# Literature');
    const original = join(base, '原目录', 'README.md');
    const records = join(base, '实验记录', 'data.txt');
    writeFileSync(original, 'Keep this file');
    writeFileSync(records, 'This remains too');
    const roots = process.env.BOTMELD_PROJECT_ROOTS;
    const write = process.env.BOTMELD_PROJECT_WRITE;
    process.env.BOTMELD_PROJECT_ROOTS = base;
    process.env.BOTMELD_PROJECT_WRITE = '1';
    t.after(() => {
      rmSync(base, { recursive: true, force: true });
      if (roots === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
      else process.env.BOTMELD_PROJECT_ROOTS = roots;
      if (write === undefined) delete process.env.BOTMELD_PROJECT_WRITE;
      else process.env.BOTMELD_PROJECT_WRITE = write;
    });
    const { p, sheet, size, button, app, sid, composer, shot, closed, tab } = await open(t);
    const team = p.locator('nav.left .team').filter({ hasText: '课题组' });
    const folder = (name: string) => sheet.locator('.repo-info').filter({ hasText: join(base, name) });
    const pick = async (action: string, name: string, main: boolean) => {
      await button(action).click();
      await sheet.getByText(name, { exact: true }).click();
      await button('只读预览此目录').click();
      assert.equal(await sheet.getByRole('checkbox', { name: /允许本项目的 Bot/ }).isChecked(), false);
      await button(main ? '确认为主工作目录' : '确认添加附加目录').click();
      await folder(name).waitFor();
    };
    await composer.fill('保留草稿');
    await p.locator('.project-route').click();
    await button('项目设置').click();
    await sheet.getByText('工作目录与 Git').click();
    await pick('绑定服务器目录', '原目录', true);
    assert.equal(app.work.files.workspace({ kind: 'project', id: 'sample' }), join(base, '原目录'));
    await folder('原目录').getByText('改为读写').click();
    await button('确认更改权限').click();
    await folder('原目录').getByText('可读写').waitFor();
    await pick('添加附加目录', '参考文献', false);
    await shot('project-folders-desktop');
    await size(375, 812);
    await pick('添加附加目录', '实验记录', false);
    await folder('实验记录').getByText('改为读写').click();
    await button('确认更改权限').click();
    await folder('实验记录').getByText('可读写').waitFor();
    await folder('参考文献').getByText('只读').waitFor();
    assert.ok(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    await shot('project-folders-phone');
    await folder('实验记录').getByText('移除附加目录').click();
    await button('确认移除').click();
    await folder('实验记录').waitFor({ state: 'hidden' });
    await pick('更换主目录', '新目录', true);
    await folder('参考文献').getByText('只读').waitFor();
    await size(1440, 900);
    await button('返回上一页').click();
    await button('关闭窗口').click();
    await closed();
    assert.equal(await composer.inputValue(), '保留草稿');
    assert.equal(app.work.files.workspace({ kind: 'project', id: 'sample' }), join(base, '新目录'));
    await tab('文件').click();
    await p.locator('.right').getByLabel('工作目录', { exact: true }).selectOption({ label: '参考文献' });
    await p.locator('.right').getByText('literature.md', { exact: true }).waitFor();
    await button('项目设置').click();
    await button('移除项目').click();
    await button('确认移除').click();
    await closed();
    await team.waitFor({ state: 'hidden' });
    await button('接入已有项目').click();
    await sheet.locator('summary').filter({ hasText: '已移除项目' }).click();
    await sheet.getByText('课题组', { exact: true }).click();
    await button('恢复项目').click();
    await sheet.locator('summary').filter({ hasText: '已移除项目' }).waitFor({ state: 'hidden' });
    await button('关闭窗口').click();
    await team.waitFor();
    assert.equal(app.work.ledger.actor(sid)?.name, 'Alice');
    assert.equal(app.work.files.workspace({ kind: 'project', id: 'sample' }), join(base, '新目录'));
    assert.equal(readFileSync(original, 'utf8'), 'Keep this file');
    assert.equal(readFileSync(records, 'utf8'), 'This remains too');
  },
);

test('server folder manager chooses, edits, replaces and removes a pinned folder on wide and phone layouts',{timeout:45000},async t=>{
  const temp=mkdtempSync(join(tmpdir(),'bm-folder-picker-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const one=join(temp,'One');
  const two=join(temp,'Two');
  for (const path of [one,two]) mkdirSync(path);
  writeFileSync(join(one,'file.txt'),'retained');
  const {sheet,app,button,size} = await open(t,[],true,one);
  await button('设置').click();
  await sheet.getByText('全局默认权限与 Skills').click();
  await sheet.getByText('服务器目录权限').click();
  await sheet.getByLabel('设置 One 的权限').selectOption('write');
  const save = button('保存目录权限');
  assert.ok(await save.isDisabled());
  await sheet.getByLabel('确认允许修改此目录中的文件').check();
  await save.click();
  await sheet.getByLabel('设置 One 的权限').waitFor();
  await until(()=>app.directories!.read().items[0]?.mode==='write');
  const choose=async(path:string)=>{
    const address = sheet.getByLabel('服务器绝对路径');
    await sheet.getByLabel('筛选服务器目录').waitFor();
    await address.fill(path);
    await address.press('Enter');
    await button('选择此目录').click();
    await sheet.getByText(path, { exact:true }).waitFor();
  };
  await sheet.getByText('One',{exact:true}).click();
  await button('更换目录').click();
  await choose(two);
  await save.click();
  await sheet.getByLabel('设置 Two 的权限').waitFor();
  assert.equal(app.directories!.read().items[0]?.mode,'read');
  await size(390,820);
  await button('添加目录').click();
  await choose(one);
  await save.click();
  await sheet.getByLabel('设置 One 的权限').waitFor();
  assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await sheet.getByText('Two',{exact:true}).click();
  await button('移除目录').click();
  await button('确认移除目录').click();
  await button('添加目录').waitFor();
  assert.deepEqual(app.directories!.read().items.map(i=>i.path),['One']);
  assert.equal(readFileSync(join(one,'file.txt'),'utf8'),'retained');
});

test('project command approval from a paired management device is reused in that project', {timeout:40000}, async t=>{
  const {sid,button,app,task,l,closed,size,sheet,p} = await open(t,[],true);
  const first = task(sid,'run tests','two-identical');
  await button('查看审批').nth(1).waitFor();
  await button('查看审批').first().click();
  await size(390,844);
  await sheet.getByText(/本项目所有 Bot/).waitFor();
  await button('始终允许此项目运行命令').click();
  await closed();
  await until(()=>l.task(first).status==='submitted');
  await button('查看审批').first().waitFor({state:'hidden'});
  await size(1280,800);
  await p.locator('nav').getByRole('button',{name:/收件箱/}).click();
  await p.locator('dialog').getByRole('button',{name:'刷新',exact:true}).click();
  await sheet.getByText('待办与提醒').waitFor();
  assert.equal(await sheet.getByText('node --test',{exact:true}).count(),0);
  assert.equal(app.harness!.read({projectId:'sample'}).commandTrust?.enabled,true);
  const second = task(sid,'next','approval:npm test');
  await until(()=>l.task(second).status==='submitted');
});

test('a grant on another device dismisses an open approval and clears the conversation', {timeout:40000}, async t=>{
  const {sid,button,app,task,l,closed,sheet} = await open(t,[],true);
  const id = task(sid,'parallel','two-identical');
  await button('查看审批').nth(1).waitFor();
  await button('查看审批').first().click();
  await sheet.getByText(/本项目所有 Bot/).waitFor();
  const other = app.decisions.list(sid).items[1]!;
  await app.store.fromDevice('server', () => app.command({
    kind:'answer', id:'another-device', sessionId:sid, requestId:other.requestId,
    revision:other.revision, answer:{decision:'accept',rememberProject:other.commandGrant},
  }));
  await closed();
  await button('查看审批').first().waitFor({state:'hidden'});
  await until(()=>l.task(id).status==='submitted');
});

test('phone Me fits three soft cards, routes both identity rows and shares live GPU readings',
  {timeout: 35000}, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'bm-me-'));
    t.after(() => rmSync(dir, {recursive:true, force:true}));
    const snapshot = join(dir, 'sample.json');
    const { p, app, button, size, sheet, close, shot } = await open(t, [
      { id: 'lab', kind: 'gpu', name: '实验节点', snapshot },
    ]);
    const card = {name:'GPU Test', usedMiB:0, totalMiB:8192, utilization:0, processes:[]};
    writeFileSync(snapshot, JSON.stringify({
      sampledAt: Date.now(), bootId:'a'.repeat(32), cards:[card, card],
    }), {mode:0o600});
    await button('打开状态概览').click();
    await button('添加监控').click();
    await sheet.locator('select').first().selectOption('lab');
    await button('确认添加').click();
    await sheet.getByText('空闲 2/2 张').waitFor();
    await close();
    await p.emulateMedia({ reducedMotion:'reduce' });
    await size(375,667);
    await p.reload();
    const me = p.locator('[data-view="me"]');
    await button('我的').click();
    await me.locator('.account-status').filter({hasText:'1 节点 · 2 GPU'}).waitFor();
    assert.equal(await me.locator('.mobile-options .item').count(),3);
    for (const [w,h] of [[375,667],[393,852]] as const) {
      await size(w,h);
      for (const [key,name] of [['mist','雾蓝'], ['berry','莓粉青柠']] as const) {
        const theme = me.getByRole('button',{name,exact:true});
        await theme.focus();
        await theme.click();
        for (const dark of [false,true]) {
          const mode = me.getByRole('button',{name:dark?'深色':'浅色',exact:true});
          await mode.click();
          assert.equal(await mode.getAttribute('aria-pressed'),'true');
          assert.equal(await theme.getAttribute('aria-pressed'),'true');
          assert.ok(await me.evaluate(el => {
            const list = el.querySelector('.scroll')!;
            const cards = Array.from(list.children);
            return list.scrollWidth <= list.clientWidth && list.scrollHeight <= list.clientHeight &&
              cards.length === 3 && new Set(cards.map(c => getComputedStyle(c).backgroundColor)).size === 1 &&
              cards.every(c => c.scrollWidth <= c.clientWidth && getComputedStyle(c).borderRadius === '16px') &&
              Array.from(el.querySelectorAll('.mobile-options .item')).every(r => r.clientHeight === 50) &&
              el.querySelector('.palette-mode')!.getBoundingClientRect().height === 28;
          }), key + ' ' + w);
          await shot('me-' + w + '-' + key + (dark ? '-dark' : '-light'));
        }
      }
    }
    await me.getByRole('button',{name:'状态概览'}).click();
    await sheet.getByText('空闲 2/2 张').waitFor();
    await close();
    await me.getByRole('button',{name:'服务器与设备'}).click();
    await sheet.getByText('· 当前设备',{exact:true}).waitFor();
    const read = app.monitors.page.bind(app.monitors);
    for (const empty of [false, true]) {
      app.monitors.page = (...args) => {
        const page = read(...args);
        if (empty) page.items = [];
        else page.items[0]!.issue = 'unavailable';
        return page;
      };
      await p.reload();
      await button('我的').click();
      await me.locator('.account-status').filter({hasText:empty ? '状态概览' : '监控异常'}).waitFor();
      await me.getByRole('button',{name:'状态概览'}).click();
      await button('添加监控').waitFor();
    }
  });

test('phone inbox keeps its frame across tabs and fits the keyboard viewport', {timeout: 30000}, async t => {
  const {app, sid, p, sheet, size, shot} = await open(t);
  app.store.transaction(() => {
    for (let i = 0; i < 18; i++) app.store.append(sid, {
      type:'inbox.native', key:'notice-' + i, projectId:'sample', reason:'updated',
    });
  });
  await size(375, 667);
  await p.reload();
  await p.locator('.mobile-home').getByText('收件箱', {exact:true}).click();
  const dialog = p.locator('dialog.sheet[open]');
  const height = () => dialog.evaluate(el => el.getBoundingClientRect().height);
  const history = sheet.getByRole('button', {name:'处理记录'});
  await history.waitFor();
  const full = await dialog.evaluate(el => parseFloat(getComputedStyle(el).maxHeight));
  assert.equal(await height(), full);
  const list = sheet.locator('.sheet-section');
  await sheet.locator('.mail').nth(17).waitFor();
  await dialog.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
  const tabTop = () => history.evaluate(el => el.getBoundingClientRect().top);
  await shot('phone-inbox-incoming');
  const y = await tabTop();
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await list.evaluate(el => el.scrollTop > 0));
  assert.equal(await tabTop(), y);
  await history.click();
  await sheet.getByLabel('处理日期').waitFor();
  assert.equal(await height(), full);
  assert.equal(await tabTop(), y);
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
  await shot('phone-inbox-history');
  await p.evaluate(() => {
    Object.defineProperty(visualViewport!, 'height', {configurable:true, value:320});
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => document.querySelector('dialog[open]')!.getBoundingClientRect().bottom <= 320);
  await sheet.getByRole('button', {name:'待办与提醒'}).click();
  assert.equal(await height(), full - (667 - 320));
  await p.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'height');
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await p.waitForFunction(() => !document.documentElement.style.getPropertyValue('--viewport-height'));
  assert.equal(await height(), full);
});

test('device preview limit can be changed on desktop and phone and survives reload', {timeout: 35000}, async t => {
  const {app, p, button, sheet, size, shot} = await open(t);
  const panel = sheet.locator('.local-previews [data-budget="preview"]');
  const field = panel.getByLabel('本机预览缓存上限（MiB）');
  const save = panel.getByRole('button', {name: '保存', exact: true});
  await button('附件缓存').click();
  await sheet.getByText('本机缓存', {exact:true}).click();
  await panel.getByText(/\/ 1 GiB/).waitFor();
  await panel.getByText('修改缓存上限').click();
  assert.equal(await field.inputValue(), '1024');
  await field.fill('511');
  assert.ok(await save.isDisabled());
  await field.fill('512');
  await save.click();
  await panel.getByText(/\/ 512 MiB/).waitFor();
  await size(375,812);
  await p.reload();
  const home = p.locator('.mobile-home');
  await home.getByRole('button', {name:'我的',exact:true}).click();
  assert.equal(await home.getByText(/^(本机缓存|附件缓存)$/).count(), 0);
  const list = app.uploads.list.bind(app.uploads);
  let requests = 0;
  app.uploads.list = (...args) => {
    requests++;
    return list(...args);
  };
  await home.getByRole('button', {name:'缓存管理', exact:true}).click();
  await panel.getByText(/\/ 512 MiB/).waitFor();
  const dialog = p.locator('dialog.sheet[open]');
  const height = () => dialog.evaluate(el => el.getBoundingClientRect().height);
  const full = await dialog.evaluate(el => parseFloat(getComputedStyle(el).maxHeight));
  assert.equal(await height(), full);
  assert.equal(requests, 0);
  const locations = sheet.getByRole('group', {name:'缓存位置'});
  await locations.getByRole('button', {name:'服务器附件'}).click();
  await sheet.getByText('服务器附件缓存', {exact:true}).waitFor();
  assert.equal(await height(), full);
  assert.ok(requests > 0);
  assert.equal(await sheet.getByText('本机缓存', {exact:true}).count(), 1);
  assert.equal(await panel.count(), 0);
  await shot('phone-cache-server');
  await locations.getByRole('button', {name:'本机缓存'}).click();
  await panel.getByText(/\/ 512 MiB/).waitFor();
  assert.equal(await sheet.getByText('服务器附件缓存', {exact:true}).count(), 0);
  await panel.getByText('修改缓存上限').click();
  assert.equal(await field.inputValue(), '512');
  assert.equal(await height(), full);
  await field.fill('8193');
  assert.ok(await save.isDisabled());
  await panel.getByText('恢复默认').click();
  assert.equal(await field.inputValue(), '1024');
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot('phone-preview-limit');
  await save.click();
  await panel.getByText(/\/ 1 GiB/).waitFor();
});

test('phone can export a Worker reply without a native session or relay permission', {timeout:25000}, async t=>{
  const {p,sid,cmd,button,contact,mark,send,see,size,shot}=await open(t);
  cmd(sid,'worker',{name:'Reader'});
  await contact('Reader').click();
  await mark('Reader');
  await send('**复核**结果已整理');
  await see('结果已整理');
  await size(390,830);
  const message = p.locator('main .theirs').filter({hasText:'结果已整理'}).last();
  await message.locator('.bubble').dispatchEvent('pointerdown',{pointerType:'touch',isPrimary:true,button:0});
  await button('导出为长图').waitFor();
  assert.equal(await button('转达给原生会话').count(),0);
  await button('导出为长图').click();
  const preview=p.locator('.message-export img');
  await preview.waitFor();
  assert.ok(await preview.evaluate(async el=>{
    const img=el as HTMLImageElement;
    await img.decode();
    return img.clientWidth <= img.naturalWidth/3;
  }));
  await shot('export-worker');
  await button('取消').click();
});

test('workspace media opens grouped pictures and Office files from the original chat on wide and phone layouts', {timeout: 55000}, async t=>{
  const {app,p,send,button,composer,shot,size,instance,close,sheet}=await open(t);
  const downloads:string[]=[];
  const browse=app.work.files.browse.bind(app.work.files);
  app.work.files.browse=(...args)=>{
    if(args[2]) downloads.push(args[1]);
    return browse(...args);
  };
  const {zipSync,strToU8}=await import('fflate');
  const {createRequire}=await import('node:module');
  const sharp=createRequire(new URL('../../server/package.json',import.meta.url))('sharp');
  const root=app.work.files.workspace({kind:'project',id:'sample'});
  const dir=join(root,'样例');
  mkdirSync(dir);
  const image=await sharp({create:{width:780,height:440,channels:3,background:'#128078'}}).png().toBuffer();
  writeFileSync(join(dir,'原 图.png'),image);
  writeFileSync(join(dir,'second.png'),image);
  function pack(name:string,files:Record<string,string|Buffer>){
    writeFileSync(join(dir,name),zipSync(Object.fromEntries(Object.entries(files).map(([key,v])=>
      [key,typeof v==='string'?strToU8(v):v]))));
  }
  pack('table.xlsx',{
    'xl/workbook.xml':'<workbook xmlns:r="urn:rel"><sheets><sheet name="总览" r:id="a"/><sheet name="详情" r:id="b"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="b" Target="worksheets/sheet1.xml"/><Relationship Id="a" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><t>记录数</t></si></sst>',
    'xl/worksheets/sheet2.xml':'<sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1"><v>53</v></c></row></sheetData>',
    'xl/worksheets/sheet1.xml':'<sheetData><row><c r="A1" t="inlineStr"><is><t>第二张表</t></is></c></row></sheetData>',
  });
  pack('slides.pptx',{
    'ppt/presentation.xml':'<presentation xmlns:r="urn:rel"><sldId id="123" r:id="a"/><sldId id="456" r:id="b"/></presentation>',
    'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml':'<slide xmlns:r="urn:rel"><p><t>实验目标</t></p><blip r:embed="pic"/></slide>',
    'ppt/slides/_rels/slide1.xml.rels':'<Relationships><Relationship Id="pic" Target="../media/image1.png"/></Relationships>',
    'ppt/media/image1.png':image,
    'ppt/slides/slide2.xml':'<slide><p><t>实验结论</t></p></slide>',
  });
  pack('note.docx',{'word/document.xml':'<document><p><t>文件摘要</t></p></document>'});
  pack('bundle.zip',{'目录/内部.txt':'not rendered'});
  const wav=Buffer.alloc(8044,128);
  wav.write('RIFF');wav.writeUInt32LE(8036,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(8000,28);
  wav.writeUInt16LE(1,32);wav.writeUInt16LE(8,34);wav.write('data',36);wav.writeUInt32LE(8000,40);
  writeFileSync(join(dir,'tone.wav'),wav);
  writeFileSync(join(dir,'clip.webm'),testClip);
  await send('[母图](样例/原%20图.png) · ![第二张](样例/second.png)\n\n[表格](样例/table.xlsx) [幻灯](样例/slides.pptx) [文档](样例/note.docx) [目录](样例/bundle.zip) [声音](样例/tone.wav) [视频](样例/clip.webm)');
  const thumbs=p.locator('main .chat-thumb');
  const link=(name:string)=>p.locator('main .chat-file').filter({hasText:name}).click();
  try{
    await thumbs.nth(1).locator('img').waitFor();
    assert.equal(await thumbs.count(),2);
    // Both visible Bot pictures are cached before the first click. The two
    // thumbnail requests can finish in either order.
    await until(() => downloads.length === 2);
    assert.deepEqual([...downloads].sort(), ['样例/second.png','样例/原 图.png']);
    await composer.fill('草稿保留');
    await p.evaluate(()=>document.body.style.setProperty('--caption-height','32px'));
    await thumbs.first().click();
    await p.locator('.photo-stage img[alt="原 图.png"][data-ready]').waitFor();
    assert.ok(await button('上一张图片').isDisabled());
    await p.keyboard.press('ArrowLeft');
    await p.locator('.photo-view header').getByText('1 / 2').waitFor();
    assert.equal(await p.locator('.photo-original').count(),0);
    assert.ok((await button('关闭图片').boundingBox())!.y>=32);
    assert.ok((await p.locator('.photo-view').boundingBox())!.height<=868);
    await shot('preview-caption');
    await button('放大图片').click();
    await button('下一张图片').click();
    await p.locator('.photo-stage img[alt="second.png"]').waitFor();
    assert.ok(await button('下一张图片').isDisabled());
    await p.keyboard.press('ArrowRight');
    await p.locator('.photo-view header').getByText('2 / 2').waitFor();
    await p.keyboard.press('ArrowLeft');
    await p.locator('.photo-stage img[alt="原 图.png"]').waitFor();
    await p.keyboard.press('ArrowRight');
    await p.locator('.photo-stage img[alt="second.png"]').waitFor();
    await button('上一张图片').click();
    await p.locator('.photo-stage img[alt="原 图.png"]').waitFor();
    assert.equal(downloads.length,2);
    await p.locator('.photo-stage').click({button:'right'});
    await button('另存为').waitFor();
    await p.keyboard.press('Escape');
    await button('关闭图片').click();
    const saved=join(dir,'saved.png');
    await instance.evaluate(({dialog,BrowserWindow},path)=>{
      BrowserWindow.getAllWindows()[0].focus();
      dialog.showSaveDialog=async()=>({canceled:false,filePath:path});
    },saved);
    await thumbs.first().click({button:'right'});
    await button('另存为').click();
    await until(()=>existsSync(saved)&&readFileSync(saved).length===image.length);
    assert.deepEqual(readFileSync(saved),image);
    assert.equal(downloads.length,2);
    await button('附件缓存').click();
    await sheet.getByText('本机缓存', {exact:true}).click();
    await sheet.getByText('按文件', {exact:true}).click();
    await sheet.getByText('原 图.png').waitFor();
    await shot('preview-cache');
    await sheet.getByText('按 Bot', {exact:true}).click();
    await sheet.locator('.cache-entry').filter({hasText:'Alice · 课题组'}).getByRole('checkbox').check();
    await sheet.getByText(/清理所选 · 1 ·/).waitFor();
    await sheet.getByText('按项目', {exact:true}).click();
    const group = sheet.locator('.cache-entry').filter({hasText:'课题组'});
    assert.equal(await group.getByRole('checkbox').isChecked(), false);
    await group.getByRole('checkbox').check();
    await shot('preview-project');
    await sheet.getByText(/清理所选 · 1 ·/).click();
    await sheet.getByText(/2 份预览文件/).waitFor();
    await sheet.getByRole('button', {name:'返回',exact:true}).click();
    await sheet.getByText('按文件', {exact:true}).click();
    await sheet.getByRole('checkbox').first().check();
    await sheet.getByText(/清理所选/).click();
    await button('确认清理缓存').click();
    await sheet.getByText('清空预览缓存').waitFor();
    await sheet.getByRole('checkbox').nth(1).waitFor({state:'detached'});
    assert.equal(await sheet.getByRole('checkbox').count(),1);
    await sheet.getByText('清空预览缓存').click();
    await button('确认清理缓存').click();
    await sheet.getByText('暂无本机预览缓存').waitFor();
    await close();
    await p.evaluate(()=>document.body.style.removeProperty('--caption-height'));
    await link('表格');
    await p.locator('.preview-table').getByText('记录数').waitFor();
    assert.equal(await p.locator('.preview-table td').count(),3);
    await p.getByLabel('工作表选择').selectOption('1');
    await p.locator('.preview-table').getByText('第二张表').waitFor();
    await link('幻灯');
    await p.locator('.office-preview article img').waitFor();
    await shot('workspace-media');
    await button('下一页').click();
    await p.locator('.office-preview').getByText('实验结论').waitFor();
    await link('文档');
    await p.locator('.office-preview').getByText('文件摘要').waitFor();
    await link('目录');
    await p.locator('.preview-table').getByText('目录/内部.txt').waitFor();
    await link('视频');
    await p.waitForFunction(()=>document.querySelector<HTMLVideoElement>('video.media-player')?.videoWidth===16);
    assert.equal(await p.locator('video.media-player').evaluate(n=>(n as HTMLVideoElement).paused),true);
    await link('声音');
    await p.waitForFunction(()=>document.querySelector('audio.media-player')?.getAttribute('src')?.startsWith('blob:'));
    await p.waitForFunction(()=>document.querySelector<HTMLAudioElement>('audio.media-player')?.duration===1);
    assert.equal(await composer.inputValue(),'草稿保留');
    await size(390,830);
    await thumbs.nth(1).locator('img').waitFor();
    const beforeExport=downloads.length;
    await p.locator('main .theirs').filter({has: p.locator('.chat-thumb')}).locator('.message-more').click();
    await button('导出为长图').click();
    const preview=p.locator('.message-export img');
    await preview.waitFor();
    assert.ok(await preview.evaluate(async el=>{
      const img=el as HTMLImageElement;
      await img.decode();
      const sample=document.createElement('canvas').getContext('2d')!;
      sample.drawImage(img,0,0,100,100);
      const pixels=sample.getImageData(0,0,100,100).data;
      // The loaded WebP thumbnails have the same teal field as the fixture.
      return pixels.some((v,i)=>i%4===0 && v<30 && Math.abs(pixels[i+1]-128)<8 && Math.abs(pixels[i+2]-120)<8);
    }));
    await shot('export-media');
    await button('取消').click();
    assert.equal(downloads.length,beforeExport);
    await thumbs.first().dispatchEvent('pointerdown',{pointerType:'touch',isPrimary:true,button:0});
    await button('另存为').waitFor();
    await p.keyboard.press('Escape');
    await link('表格');
    await p.locator('.preview-table').getByText('记录数').waitFor();
    assert.equal(downloads.filter(path=>path.endsWith('table.xlsx')).length,1);
    await shot('phone-media');
  }catch(e){await shot('failed-media');throw e;}
});

test('background waits show a durable checkpoint and maintenance leaves the composer available', {timeout:45000}, async t=>{
  const {p,app,l,sid,task,tab,sheet,close,send,see}=await open(t);
  const id=task(sid,'等待数据','test-wait');
  await until(()=>l.task(id).status==='waiting',7000);
  await tab('工作').click();
  await p.locator('.right .job:visible').filter({hasText:'等待数据'}).click();
  await sheet.getByTestId('checkpoint').getByText(/read outputs/).waitFor();
  await sheet.getByTestId('background-job').getByText('定时等待',{exact:true}).waitFor();
  await close();
  app.maintenance(true);
  await p.getByText(/服务器正在准备升级/).waitFor();
  await send('维护期间的消息');
  await until(()=>app.maintenance().queued>0);
  app.maintenance(false);
  await see('维护期间的消息');
});

test('native generated images appear without Markdown on desktop and phone', {timeout: 40000}, async t => {
  const {imageReceipts} = await import('../../server/test/generated-fixture.ts');
  const {app,p,sid,size,button,composer,contact,mark,shot} = await open(t);
  await imageReceipts(t,app,sid,5);
  const images=p.locator('main .generated-images .chat-thumb');
  await images.nth(2).locator('img').waitFor();
  await images.first().locator('img').waitFor();
  await p.locator('main .generated-images .sent-strip').getByText('1–3 / 5').waitFor();
  assert.equal(await images.count(),5);
  await shot('bot-generated-strip');
  await images.first().click();
  await p.locator('.photo-stage img:not([aria-hidden])[src^="blob:"]').waitFor();
  assert.equal(await p.locator('.photo-original').count(),0);
  await button('下一张图片').click();
  await p.locator('.photo-stage img:not([aria-hidden])[src^="blob:"]').waitFor();
  await button('关闭图片').click();
  await contact('Bob').click();
  await mark('Bob');
  assert.equal(await images.count(),0);
  await contact('Alice').click();
  await mark('Alice');
  await size(390,844);
  await images.nth(4).scrollIntoViewIfNeeded();
  await images.nth(4).locator('img').waitFor();
  assert.equal(await images.count(),5);
  await images.last().click();
  await p.locator('.photo-stage img:not([aria-hidden])[src^="blob:"]').waitFor();
  await button('关闭图片').click();
  await composer.waitFor();
});

test('remote cleanup shows the exact manifest in shared desktop and phone approvals', {timeout:40000},async t=>{
  const temp=mkdtempSync(join(tmpdir(),'bm-remote-card-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const root=join(temp,'TestData');
  mkdirSync(root);
  const node={projectId:'sample',nodeId:'lab',host:'compute',root:'TestData'};
  const {app,button,sheet,send,size,closed,close}=await open(t,[],false,root,undefined,{nodes:[node]});
  const { DirectoryAccess } = await import('../../server/src/directory-access.ts');
  const { runPython } = await import('../../server/src/work/job-runner.ts');
  const source=readFileSync(new URL('../../server/src/work/file-host.py',import.meta.url),'utf8');
  app.work.jobs!.nodeAccess=()=>({name:'Test GPU',revision:'1'});
  app.directories=new DirectoryAccess(app,serverFolders(root,[]),(_host,args,signal)=>
    runPython(['/usr/bin/python3','-I','-B','-'],source+'\nPath.home=staticmethod(lambda: Path('+JSON.stringify(temp)+'))\n',args,10000,65536,signal));
  const name='example-'.repeat(8)+'01.bin';
  writeFileSync(join(root,name),'synthetic');
  await send('Test remote:'+JSON.stringify({nodeId:'lab',mode:'delete',files:[{name}]}));
  await button('查看审批').first().click();
  await sheet.getByText('查看 1 个文件',{exact:false}).click();
  await sheet.getByText(name,{exact:true}).waitFor();
  await sheet.getByText('@compute',{exact:false}).waitFor();
  assert.equal(await button('批准本次').count(),0);
  await size(390,844);
  assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button('允许删除这 1 个文件').click();
  await closed();
  await until(()=>app.directories!.remote.history()[0]?.status==='closed');
  assert.equal(existsSync(join(root,name)),false);
  await size(1440,900);
  await button('设置').click();
  await sheet.getByText('全局默认权限与 Skills').click();
  await sheet.getByText('服务器目录权限').click();
  await sheet.locator('summary').filter({hasText:'compute'}).click();
  await sheet.getByText('磁盘可用空间',{exact:false}).waitFor();
  await close();
  await closed();
  const extra=join(temp,'volume','Project');
  mkdirSync(extra,{recursive:true});
  await send('Test remote:'+JSON.stringify({nodeId:'lab',mode:'read',scope:'bot',attach:true,path:extra}));
  await button('查看审批').first().click();
  await sheet.getByText('关联远程目录',{exact:false}).first().waitFor();
  await sheet.getByText(extra,{exact:true}).first().waitFor();
  await button('按上述范围授权').click();
  await closed();
  await until(()=>app.directories!.remote.history().some(g=>g.linked&&g.status==='authorized'));
});

test('fired reminders stay in their Bot timeline and inbox clicks locate them without sending a turn',
  {timeout: 30000}, async t => {
    const { app, sid, p, contact, mark, sheet, closed, shot } = await open(t);
    const alert = (id: string, text: string, title?: string) => app.work.board.command({
      kind:'remind', sessionId:sid, mode:'alert', id, text, title, at:Date.now()+100,
    });
    const due = async () => {
      await until(() => app.work.board.scheduled().every(i => i.at <= Date.now()));
      await app.sweep();
      await app.sweep();
    };
    const first = alert('timerA', '核对今日进度');
    await due();
    const cards = p.locator('main .timer-alert');
    await cards.getByText('核对今日进度').waitFor();
    assert.equal(await cards.count(),1);
    await p.locator('main .timer-alert[data-unread=false]').first().waitFor();
    await shot('conversation-reminder');
    await contact('Bob').click();
    await mark('Bob');
    assert.equal(await cards.count(),0);
    alert('timerB', '另一个提醒', '实验计划复核');
    await due();
    await p.locator('nav').getByRole('button',{name:/收件箱/}).click();
    await sheet.getByText('实验计划复核',{exact:true}).click();
    await closed();
    await mark('Alice');
    await p.locator('main .timer-alert[data-unread=false]').nth(1).waitFor();
    await cards.nth(1).getByText('定时提醒 · 实验计划复核',{exact:true}).waitFor();
    assert.deepEqual(await cards.locator('.plain').allTextContents(), ['核对今日进度','另一个提醒']);
    assert.equal(app.store.after(0).filter(e => e.sessionId === sid && e.event.type === 'turn.started').length,0);
    app.work.board.command({kind:'cancelReminder',id:'cancelTimer',sessionId:sid,reminderId:first.reminderId});
    await cards.getByText('核对今日进度').waitFor({state:'hidden'});
    assert.equal(await cards.count(),1);
  });

test('folded reminders retain unread items until opened and quote into the existing draft',
  {timeout:40000}, async t => {
    const {remindTogether,app,sid,p,contact,mark,button,shot,composer} = await open(t);
    await contact('Bob').click();
    await mark('Bob');
    const texts = ['检查实验结果\n核对表格', '整理数据', '核对报告', '检查合成帧的边缘清晰度，记录异常帧编号。', '核对显存占用和今晚实验队列，确认空闲卡位。'];
    await remindTogether(texts.map((text,i) => ({id:'fold'+i,text})));
    await contact('Alice').locator('..').getByText('5',{exact:true}).waitFor();
    await p.locator('nav').getByText('[5 条提醒]',{exact:true}).waitFor();
    await contact('Alice').click();
    await mark('Alice');
    const cards = p.locator('main .timer-alert');
    const unread = () => app.inbox.page('windows').items.filter(i =>
      i.sessionId === sid && i.reminderId && !i.closed && !i.readAt);
    await button('3 条未读提醒').waitFor();
    assert.deepEqual(await cards.locator('.plain').allTextContents(),texts.slice(3));
    assert.equal(unread().length,3);
    await shot('five-reminders');
    await button('3 条未读提醒').click();
    await p.locator('.timer-fold[aria-expanded=true]').waitFor();
    await cards.nth(4).waitFor();
    const oldest = await cards.first().getAttribute('data-timer');
    await until(() => unread().every(i => i.reminderId !== oldest));
    await shot('five-expanded');
    await composer.fill('已有草稿');
    await cards.first().getByRole('button',{name:'引用交给 Bot'}).click();
    await p.waitForFunction(() => document.activeElement?.id === 'message');
    assert.equal(await composer.inputValue(),'已有草稿\n\n> 检查实验结果\n> 核对表格');
    assert.equal(app.store.after(0).filter(e => e.sessionId === sid && e.event.type === 'turn.started').length,0);
  });

test('batch read reminders excludes both kinds of routine warning and retains the latest position',
  {timeout:40000}, async t => {
    const {remindTogether,app,sid,p,chat,replies,contact,mark,button,shot} = await open(t);
    await p.evaluate(() => {localStorage.palette='inkrose'; localStorage.dark='true';});
    await p.reload();
    await contact('Bob').click();
    await mark('Bob');
    await remindTogether(Array.from({length:5},(_,i) => ({id:'old'+i,text:'核对实验安排 '+i})));
    app.store.transaction(() => {
      app.store.append(sid,{type:'board.routine',id:'blocked',revision:1,status:'active',blocked:true});
      app.store.append(sid,{type:'board.routine',id:'invalid',revision:1,status:'invalid'});
    });
    await chat(sid,'最新进度\n'+'实验结果已记录\n'.repeat(70));
    await until(() => replies(sid).some(m => m.status==='complete'));
    await contact('Alice').click();
    await mark('Alice');
    const unread = () => app.inbox.page('windows').items.filter(i =>
      i.sessionId === sid && i.kind==='reminder' && !i.closed && !i.readAt);
    await button('5 条未读提醒').waitFor();
    const log = p.getByRole('log',{name:'消息记录'});
    await button('一键已读').click();
    await until(() => unread().length === 2);
    assert.ok(await log.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop < 2));
    assert.ok(unread().every(i=>i.reason?.startsWith('routine_')));
    const warnings = log.locator('.timer-alert.caution');
    assert.equal(await warnings.count(),2);
    await warnings.first().evaluate(el=>el.scrollIntoView({block:'center'}));
    await shot('timer-warning');
    await warnings.first().getByText('知道了').click();
    await until(()=>unread().length === 1);
    await warnings.last().getByText('检查定时任务').click();
    await p.locator('dialog[open]').waitFor();
    await until(()=>!unread().length);
  });

test('scheduled reminder followup labels the ordinary reply without a centered card',
  {timeout:30000}, async t => {
    const {app,sid,p,replies,shot} = await open(t);
    const at = Date.now()+150;
    app.work.board.command({kind:'remind',sessionId:sid,id:'wake',text:'核对今日实验',mode:'followup',at});
    await until(()=>Date.now() >= at);
    await app.sweep();
    await until(()=>replies(sid).some(m=>m.status==='complete'));
    await p.locator('main .theirs').getByText('定时跟进').waitFor();
    assert.equal(await p.locator('main .timer-alert').count(),0);
    await shot('scheduled-reply');
  });

test('same-time Bot alerts keep distinct unread receipts, including identical text and offscreen alerts',
  {timeout: 40000}, async t => {
    const { remindTogether, app, sid, p, contact, mark, shot } = await open(t);
    const cards = p.locator('main .timer-alert');
    const fire = async (prefix:string, text:string) => {
      await contact('Bob').click();
      await mark('Bob');
      await remindTogether([prefix+'A',prefix+'B'].map(id => ({id,text})));
      await contact('Alice').locator('..').getByText('2',{exact:true}).waitFor();
      await contact('Alice').click();
      await mark('Alice');
    };
    const unread = () => app.inbox.page('windows').items.filter(i =>
      i.sessionId === sid && i.kind==='reminder' && !i.closed && !i.readAt);
    await fire('short', '相同的提醒');
    await until(() => !unread().length);
    assert.equal(await cards.getByText('相同的提醒').count(),2);
    await fire('long', '检查清单\n' + '逐项核实\n'.repeat(60));
    await p.getByRole('button',{name:'1 条未读提醒'}).waitFor();
    assert.equal(await cards.count(),2);
    assert.equal(unread().length,1);
    assert.equal(unread()[0]!.reminderId, await cards.first().getAttribute('data-timer'));
    await shot('multiple-reminders');
    await p.getByRole('button',{name:'1 条未读提醒'}).click();
    await until(() => !unread().length);
    await p.locator('.timer-fold').click();
    await cards.nth(3).waitFor();
    assert.equal(await cards.count(),4);
    assert.equal(app.store.after(0).filter(e => e.sessionId === sid && e.event.type === 'turn.started').length,0);
  });

test('all unread reminders remain reachable beneath later Bot replies, even while a sheet covers the chat',
  {timeout: 40000}, async t => {
    const { remindTogether, app, sid, p, chat, replies, button, close, closed, shot, contact, mark } = await open(t);
    const cards = p.locator('main .timer-alert');
    await button('成员设置').click();
    await p.locator('dialog[open]').waitFor();
    await remindTogether(['early','late'].map(id => ({id,text:'meeting '+id})));
    await chat(sid,'最新进度\n' + '实验结果已记录\n'.repeat(70));
    await until(() => replies(sid).some(m => m.status==='complete'));
    await p.locator('main .theirs').filter({hasText:'最新进度'}).waitFor();
    await cards.nth(1).waitFor();
    const unread = () => app.inbox.page('windows').items.filter(i =>
      i.sessionId === sid && i.kind==='reminder' && !i.closed && !i.readAt);
    assert.equal(unread().length,2);
    await close();
    await closed();
    await button('2 条未读提醒').waitFor();
    await p.waitForFunction(() => {
      const log = document.querySelector('.bubbles[role=log]')!;
      return [...log.querySelectorAll('.timer-alert')].every(c => c.getBoundingClientRect().bottom < log.getBoundingClientRect().top);
    });
    assert.equal(unread().length,2);
    await shot('offscreen-reminders');
    await button('2 条未读提醒').click();
    await until(() => !unread().length);
    await button('回到最新消息').click();
    await button('回到最新消息').waitFor({state:'hidden'});
    await contact('Bob').click();
    await mark('Bob');
    await remindTogether(['againA','againB'].map(id => ({id,text:'check '+id})));
    await chat(sid,'后续回复\n' + '工具已处理\n'.repeat(70));
    await until(() => replies(sid).filter(m => m.status==='complete').length===2);
    await contact('Alice').locator('..').getByText('3',{exact:true}).waitFor();
    await contact('Alice').click();
    await mark('Alice');
    await button('2 条未读提醒').waitFor();
    const log = p.getByRole('log',{name:'消息记录'});
    const distance = () => log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert.ok(await distance() < 2);
    assert.equal(unread().length, 2);
    await button('一键已读').click();
    await until(() => !unread().length);
    await button('一键已读').waitFor({state:'hidden'});
    assert.ok(await distance() < 2);
  });

test('inbox reads in place, batches once and filters scoped history by local day', { timeout: 40000 }, async t => {
  const { sid, p, app, l, task, sheet, button, size } = await open(t, [], true);
  const id = task(sid, 'two test commands', 'two-identical');
  await button('查看审批').nth(1).waitFor();
  app.store.transaction(() => {
    app.store.append(sid, { type:'inbox.native', key:'passive', projectId:'sample', reason:'native_changed' });
    app.store.append(sid, { type:'inbox.native', key:'other', projectId:'sample', reason:'updated' });
  });
  await p.locator('nav').getByRole('button',{name:/收件箱/}).click();
  await sheet.getByText('原生会话绑定已变化').waitFor();
  const row = sheet.locator('.mail').filter({hasText:'原生会话绑定已变化'});
  await row.getByRole('button',{name:'标记已读'}).click();
  await row.waitFor({state:'hidden'});
  await button('一键已读并批准').click();
  await button('批准本次').click();
  await until(()=>l.task(id).status==='submitted');
  assert.notEqual(app.harness!.read({projectId:'sample'}).commandTrust?.enabled, true);
  await button('处理记录').click();
  await sheet.getByText('原生会话绑定已变化').waitFor();
  await sheet.locator('.item-copy').filter({hasText:'node --test'}).filter({hasText:'课题组'}).first().waitFor();
  await size(390,844);
  await button('前一天').click();
  await sheet.getByText('暂无处理记录').waitFor();
  await button('今天').click();
  await button('清除所有已处理').click();
  await button('清除所有已处理').click();
  await sheet.getByText('原生会话绑定已变化').waitFor({state:'hidden'});
  await sheet.locator('.item-copy').filter({hasText:'node --test'}).filter({hasText:'课题组'}).first().waitFor();
});
test('desktop disclosures ease in both directions, reverse on a second click and respect reduced motion', async t => {
  const { p, button, sheet } = await open(t);
  const team = p.locator('.project-title [aria-expanded]').first();
  const direction = (trigger: typeof team) => trigger.locator('svg').evaluate(async icon => {
    await Promise.all(icon.getAnimations().map(animation => animation.finished));
    const matrix = getComputedStyle(icon).transform;
    const rotation = matrix === 'none' ? 0 : Math.atan2(new DOMMatrix(matrix).b, new DOMMatrix(matrix).a);
    const start = icon.classList.contains('lucide-chevron-up') ? -90 : 0;
    return Math.round(rotation * 180 / Math.PI + start);
  });
  const heights = async (trigger: typeof team, container: string) =>
    trigger.evaluate(async (el, selector) => {
      const parent = el.closest(selector)!;
      const read = () => parent.getBoundingClientRect().height;
      const samples = [read()];
      (el as HTMLElement).click();
      for (let i = 0; i < 6; i++) {
        await new Promise(resolve => setTimeout(resolve, 42));
        samples.push(read());
      }
      return samples;
    }, container);
  const check = async (trigger: typeof team, container: string) => {
    for (let i = 0; i < 2; i++) {
      const samples = await heights(trigger, container);
      const a = samples[0], b = samples.at(-1)!;
      assert.ok(Math.abs(a - b) > 18 && samples.some(n => (n - a) * (n - b) < 0), JSON.stringify(samples));
    }
  };
  assert.equal(await p.locator('.mon-entry[aria-haspopup="dialog"] svg').count(), 1); // activity icon only
  assert.equal(await p.locator('.mon-entry .lucide-activity').count(), 1);
  assert.equal(await p.locator('.panel-body:visible .link .lucide-corner-down-right').count(), 0);
  assert.equal(await direction(team), 90);
  await team.click();
  assert.equal(await direction(team), 0);
  await team.click();
  assert.equal(await direction(team), 90);
  const swatches = p.locator('.nav-bottom .palette-trigger');
  const sample = swatches.locator('.sample');
  const box = await sample.boundingBox();
  assert.ok(box && box.width === 15 && box.height === 15);
  assert.equal(await direction(swatches), 0);
  await swatches.click();
  assert.equal(await direction(swatches), -90);
  assert.deepEqual(await sample.boundingBox(), box);
  await swatches.click();
  await check(team, '.team');
  await check(p.locator('.mon-dock [aria-expanded]'), '.mon-dock');
  const reversal = await team.evaluate(async el => {
    const box = document.querySelector('.project-list')!;
    (el as HTMLElement).click();
    await Promise.resolve();
    const closing = box.getAnimations()[0]!;
    closing.pause();
    closing.currentTime = 90;
    const from = box.getBoundingClientRect().height;
    (el as HTMLElement).click();
    await Promise.resolve();
    const opening = box.getAnimations()[0]!;
    opening.pause();
    opening.currentTime = 0;
    const to = box.getBoundingClientRect().height;
    opening.play();
    return { from, to, cancelled: closing.playState === 'idle' };
  });
  assert.ok(reversal.cancelled && reversal.from > 0 && Math.abs(reversal.from - reversal.to) < 1);
  await p.waitForFunction(() => !document.querySelector('.project-list')?.getAnimations().length);
  assert.equal(await team.getAttribute('aria-expanded'), 'true');
  await p.locator('.project-list:not([inert])').getByText('Alice', {exact:true}).waitFor();
  await button('设置').click();
  await sheet.getByText('服务器与设备', {exact:true}).click();
  const summary = sheet.locator('summary').filter({hasText:'切换连接'});
  await check(summary, 'details');
  await p.keyboard.press('Escape');
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await team.evaluate(el => (el as HTMLElement).click());
  assert.equal(await p.locator('.project-list').count(), 0);
  await team.evaluate(el => (el as HTMLElement).click());
  assert.equal(await p.locator('.project-list').evaluate(el => el.getAnimations().length), 0);
});

test('desktop directory keeps columns fixed when a disclosure adds or removes the scrollbar', async t => {
  const {p, size, chat, shot} = await open(t);
  const directory = p.locator('nav.left .directory');
  const toggle = directory.locator('.project-title [aria-expanded]').first();
  await chat('papers', '请核对数据');
  await directory.locator('.global time').first().waitFor();
  await toggle.click();
  await directory.locator('.project-list').waitFor({state:'hidden'});
  // Leave room for the project heading, but not for its members.
  const height = await directory.evaluate(el => Math.round(innerHeight - el.getBoundingClientRect().bottom
    + el.querySelector('.project-title')!.getBoundingClientRect().bottom + 64));
  await size(1280, height);
  await shot('directory-closed');
  for (const opening of [true, false]) {
    const frames = await directory.evaluate(async el => {
      const read = () => ({
        overflow: el.scrollHeight > el.clientHeight,
        columns: ['.global .avatar', '.global time', '.project-title', '.project-title [aria-expanded]',
          '.project-title button:last-child'].map(selector => {
            const {x, width} = el.querySelector(selector)!.getBoundingClientRect();
            return [x, width];
          }),
      });
      const samples = [read()];
      el.querySelector<HTMLButtonElement>('.project-title [aria-expanded]')!.click();
      do {
        await new Promise(requestAnimationFrame);
        samples.push(read());
      } while (el.querySelector('.project-list')?.getAnimations().length);
      return samples;
    });
    assert.equal(frames[0].overflow, !opening);
    assert.equal(frames.at(-1)!.overflow, opening);
    for (const frame of frames) assert.deepEqual(frame.columns, frames[0].columns);
    if (opening) await shot('directory-open');
  }
});

test('desktop global disclosure only appears for foldable Workers and leaves the unread badge visible', async t => {
  const {p, cmd, contact, chat, mark, shot} = await open(t);
  const global = p.locator('.contact.global').filter({hasText: '论文助手'});
  const toggle = global.locator('.fold');
  await global.waitFor();
  assert.equal(await toggle.count(), 0);
  const worker = cmd('papers', 'worker', {name: 'Reviewer'});
  await contact('Reviewer').waitFor();
  assert.equal(await toggle.count(), 0);
  cmd(worker.sessionId, 'profile', {pinned: false});
  await toggle.waitFor();
  assert.equal(await toggle.evaluate(el => getComputedStyle(el).opacity), '1');
  await chat('papers','请核对数据');
  const badge = global.locator('.count .badge');
  await badge.waitFor();
  const count = (await badge.boundingBox())!;
  assert.ok(count.x + count.width <= (await toggle.boundingBox())!.x);
  await shot('worker-disclosure');
  await toggle.hover();
  assert.ok(await badge.isVisible());
  await toggle.click();
  await contact('Reviewer').click();
  await mark('Reviewer');
  assert.equal(await toggle.count(), 0);
  await contact('Alice').click();
  await toggle.click();
  await contact('Reviewer').waitFor({state:'hidden'});
});

test('desktop row marks respond to hover and keyboard without moving the labels', async t => {
  const {p, shot} = await open(t);
  const panel = p.locator('.panel-body:visible');
  const dialog = panel.locator('button.item[aria-haspopup=dialog]').filter({hasText:'派发工作'});
  const jump = panel.locator('button.item').filter({hasText:'查看 Alice 的工作'});
  await dialog.waitFor();
  await jump.waitFor();
  await panel.getByText('委派协作 · 0', {exact:true}).waitFor();
  await panel.getByText('暂无委派协作', {exact:true}).waitFor();
  assert.ok(await p.evaluate(() => matchMedia('(hover:hover) and (pointer:fine)').matches));
  assert.equal(await p.locator('.pet-name-line svg, .bar-main .entry-mark').count(), 0);
  for (const label of ['全部', '任务看板']) {
    const links = panel.getByRole('button', {name: label, exact: true});
    assert.ok(await links.count());
    assert.equal(await links.locator('svg').count(), 0);
  }
  assert.equal(await p.locator('.project-route svg:visible').count(), 0);
  const fold = p.locator('.project-title [aria-expanded] svg').first();
  const color = () => fold.evaluate(async el => {
    await Promise.all(el.getAnimations().map(a => a.finished));
    if (Number(getComputedStyle(el).opacity) === 0) throw Error('hidden disclosure');
    return getComputedStyle(el).color;
  });
  const muted = await color();
  await fold.hover();
  assert.notEqual(await color(), muted);
  await p.mouse.move(500, 450);
  await shot('entry-rest');
  for (const [row, icon, name] of [
    [dialog, '.lucide-app-window', 'popup'], [jump, '.lucide-corner-down-right', 'jump'],
  ] as const) {
    const mark = row.locator('.entry-mark' + icon);
    const copy = row.locator('.item-copy');
    const style = () => mark.evaluate(async el => {
      await Promise.all(el.getAnimations().map(a => a.finished));
      const css = getComputedStyle(el);
      return {opacity: css.opacity, offset: css.translate, duration: css.transitionDuration};
    });
    // Compare the row at rest. A parent reveal can still move the entire
    // panel by a fraction of a pixel after the icon has become visible.
    await copy.evaluate(async el => {
      const animations: Animation[] = [];
      for (let node: Element | null = el; node; node = node.parentElement)
        animations.push(...node.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations !== Infinity));
      await Promise.allSettled(animations.map(a=>a.finished));
    });
    const bounds = await copy.boundingBox();
    const before = await style();
    assert.equal(before.opacity, '0');
    assert.match(before.duration, /0\.12s/);
    await copy.hover();
    const hover = await style();
    assert.equal(hover.opacity, '1');
    assert.notEqual(hover.offset, before.offset);
    assert.deepEqual(await copy.boundingBox(), bounds);
    await shot('entry-' + name);
    await p.mouse.move(500, 450);
    assert.equal((await style()).opacity, '0');
    await row.focus();
    await p.keyboard.press('Shift+Tab');
    await p.keyboard.press('Tab');
    assert.ok(await row.evaluate(el => el.matches(':focus-visible')));
    assert.equal((await style()).opacity, '1');
    assert.deepEqual(await copy.boundingBox(), bounds);
    await row.evaluate(el => (el as HTMLElement).blur());
  }
  await p.emulateMedia({reducedMotion:'reduce'});
  await jump.hover();
  assert.equal(await jump.locator('.entry-mark').evaluate(el => getComputedStyle(el).translate), 'none');
});

test('drag snapping covers the stationary left rail and slides the right one, even on reversal', async t => {
  const {p, button, shot} = await open(t);
  const settle = () => p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
  const toggle = await p.locator('.bar-corner .fold-nav').elementHandle();
  for (const left of [true, false]) {
    await settle();
    const rail = left ? 'nav.left' : 'aside.right';
    const handle = left ? '.left-split' : '.right-split';
    const content = left ? '.nav-content' : '.panel-content';
    const minimum = left ? 240 : 320;
    const saved = (await p.locator(rail).boundingBox())!.width;
    const move = (width: number) => p.mouse.move(left ? width : 1440 - width, 250);
    const sample = () => p.evaluate(async ({rail, handle, content, left}) => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const samples = [];
      do {
        await new Promise(requestAnimationFrame);
        const pane = rect(rail), inner = rect(content), grip = rect(handle);
        const edge = left ? 'right' : 'left';
        const middle = (s:string) => rect(s).left + rect(s).width / 2;
        const corner = rect('.bar-corner .fold-nav');
        const style = (s: string) => getComputedStyle(document.querySelector(s)!);
        const filter = getComputedStyle(document.querySelector(rail)!, '::after');
        const header = style('.corner-open');
        samples.push({ visible: pane.width, width: inner.width,
          feedback: left ? 1 - Number(style(content).opacity) : Number(filter.opacity),
          blur: left ? style(content).filter : filter.backdropFilter, headerBlur: header.filter,
          logo: rect('.corner-open .brand').left, search: rect('.corner-open .icon').left,
          clearance: rect('.corner-compact .brand').left - corner.right,
          radius: parseFloat(style('main.stage').borderTopLeftRadius),
          seam: Math.abs(rect('main.stage').left - rect('nav.left').right),
          corner: corner.left, button: corner.width,
          fill: Number(style('.fold-fill').opacity),
          large: Number(header.opacity),
          small: Number(getComputedStyle(document.querySelector('.corner-compact')!).opacity),
          axis: Math.abs(middle('.bar-island') - middle('.pet-head .who .avatar')),
          offset: Math.abs(pane.left - inner.left),
          grip: Math.abs(grip.left + grip.width / 2 - pane[edge]) });
      } while (document.querySelector('.workspace')!.getAnimations().length);
      return samples;
    }, {rail, handle, content, left});
    await move(saved);
    await p.mouse.down();
    const held = async (width: number) => {
      await move(width);
      await p.waitForFunction(({rail, width}) => document.querySelector(rail)!.clientWidth === width, {rail, width});
      const frames = await sample();
      assert.equal(frames.length, 1);
      assert.ok(frames.every(f => f.width === minimum && f.offset <= 1 && f.grip <= 1 && f.axis <= 1), JSON.stringify(frames));
      const frame = frames[0];
      const covered = 1 - width / minimum;
      assert.ok(frame.blur.includes('blur') && Math.abs(frame.feedback - covered * (left ? .7 : 1)) < .01, JSON.stringify(frame));
      if (left) {
        assert.ok(Math.abs(frame.fill - covered) < .01, JSON.stringify(frame));
        assert.equal(frame.headerBlur, frame.blur);
        assert.ok(Math.abs(parseFloat(frame.blur.slice(5)) - 5 * covered) < .01, JSON.stringify(frame));
        assert.equal(frame.logo, 16);
        assert.equal(frame.search, minimum - 43 - 30);
        assert.equal(frame.radius, Math.min(14, width));
        assert.ok(frame.seam <= 1 && !(frame.large && frame.small), JSON.stringify(frame));
        assert.equal(frame.button, 30);
        if (width >= 228) assert.equal(frame.corner, 198);
        if (width === 213) assert.ok(Math.abs(frame.corner - 194.25) < .1);
        if (width >= 20 && width <= 198) assert.ok(Math.abs(frame.corner + 15 - width) < .1);
        assert.ok(frame.corner >= 3 && (!frame.small || frame.clearance >= 2), JSON.stringify(frame));
        if (width === 156) assert.ok(frame.large > 0 && frame.large < 1);
        if (width === 85) assert.ok(frame.small > 0 && frame.small < 1);
      }
    };
    for (const width of [minimum - 10, 213, 198, minimum / 2, 85, 30, 9, 156, minimum - 32]) {
      await held(width);
      if (width === minimum / 2) await shot(left ? 'slide-left' : 'slide-right');
    }
    // Release early in the closing direction, then reverse the gesture from
    // the collapsed grip. Neither action requires crossing a halfway switch.
    await held(minimum - 50);
    await p.mouse.up();
    const frames = await sample();
    assert.ok(frames.some(f => f.visible > 0 && f.visible < minimum - 50), JSON.stringify(frames));
    assert.ok(frames.every(f => f.width === minimum && f.offset <= 1 && f.grip <= 1 && f.axis <= 1 && f.button === 30), JSON.stringify(frames));
    assert.equal(frames.at(-1)!.visible, 0);
    if (left) {
      assert.ok(frames.every(f => f.seam <= 1 && Math.abs(f.radius - Math.min(14, f.visible)) <= 1 &&
        !(f.large && f.small) && f.headerBlur === f.blur), JSON.stringify(frames));
      assert.ok(frames.at(-1)!.small === 1 && frames.at(-1)!.large === 0);
      assert.equal(frames.at(-1)!.fill, 1);
    }
    await button(left ? '切换导航' : '切换工作栏').click();
    await settle();
    assert.equal((await p.locator(rail).boundingBox())!.width, saved);
    await move(saved);
    await p.mouse.down();
    await held(78);
    await p.keyboard.press('Escape');
    await p.mouse.up();
    await settle();
    assert.equal((await p.locator(rail).boundingBox())!.width, saved);
    await button(left ? '切换导航' : '关闭右栏').click();
    if (left) {
      const click = await sample();
      assert.ok(click.every(f => f.width === saved && f.offset <= 1 && f.logo === 16 &&
        f.search === saved - 73 && f.button === 30 && f.seam <= 1 &&
        Math.abs(f.fill - (1 - f.visible / saved)) < .01 &&
        (!f.small || f.clearance >= 2) && !(f.large && f.small)), JSON.stringify(click));
    }
    await settle();
    await move(2);
    await p.mouse.down();
    await held(67);
    await p.mouse.up();
    await settle();
    assert.equal((await p.locator(rail).boundingBox())!.width, minimum);
    assert.ok(await toggle.evaluate(el => el.isConnected));
  }
});

test('desktop sheets from the left rail, composer and inspector frost only their own surface',
  { timeout: 30000 }, async t => {
  const { p, button, contact, shot, closed } = await open(t);
  const check = async (kind: string) => {
    const dialog = p.locator('dialog.sheet-' + kind + '[open]');
    const surface = await dialog.evaluate(el => ({
      outside: getComputedStyle(el, '::backdrop').backdropFilter,
      shade: getComputedStyle(el, '::backdrop').backgroundColor,
      inside: getComputedStyle(el).backdropFilter,
      glass: matchMedia('(prefers-reduced-transparency: no-preference) and (forced-colors: none)').matches,
    }));
    assert.equal(surface.outside, 'none');
    assert.equal(surface.shade, 'rgba(0, 0, 0, 0)');
    if (surface.glass) assert.match(surface.inside, /blur/);
    if (kind === 'inbox' || kind === 'project') await shot('desktop-' + kind);
    await p.keyboard.press('Escape');
    await closed();
  };
  for (const [name, kind] of [
    ['搜索对话', 'search'], ['新建独立对话', 'create'], ['独立对话与归档', 'history'],
    ['收件箱', 'inbox'], ['附件缓存', 'cache'], ['新建全局助手', 'newBot'],
    ['新建项目', 'newProject'], ['接入已有项目', 'repositories'], ['打开状态概览', 'monitors'],
    ['已连接', 'devices'], ['设置', 'settings'], ['项目设置', 'project'],
  ]) {
    await button(name).click();
    await check(kind);
  }
  await contact('Alice').click({button: 'right'});
  await check('profile');
  await p.locator('.nav-bottom .palette-trigger').click();
  assert.match(await p.locator('.palette-picker.desktop .palette-panel').evaluate(el => getComputedStyle(el).backdropFilter), /blur/);
  await p.keyboard.press('Escape');
  await p.locator('.composer-buttons .context-trigger').click();
  await check('nativeContext');
});

test('desktop sheet navigation paints the new page before releasing the previous surface', async t => {
  const { p, button, sheet, closed } = await open(t);
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  await button('设置').click();
  const dialog = p.locator('dialog.app-sheet[open]');
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const swap = async (entry: ReturnType<typeof button>, kind: string) => {
    const result = await entry.evaluate(async target => {
      const frame = target.closest('dialog')!;
      const before = frame.style.viewTransitionName;
      (target as HTMLElement).click();
      const transition = document.activeViewTransition!;
      await transition.ready;
      const animations = document.getAnimations().map(a => a.effect as KeyframeEffect);
      const leaving = animations.find(a => a.pseudoElement === '::view-transition-old(' + before + ')')!;
      const entering = animations.find(a => a.pseudoElement === '::view-transition-new(' + frame.style.viewTransitionName + ')')!;
      const covered = Number(leaving.getComputedTiming().delay) >= Number(entering.getComputedTiming().endTime);
      const solid = getComputedStyle(frame).backgroundColor === getComputedStyle(document.body).backgroundColor;
      await transition.finished;
      return { covered, solid, modal: frame.matches(':modal'), focused: frame.contains(document.activeElement) };
    });
    assert.deepEqual(result, { covered: true, solid: true, modal: true, focused: true });
    assert.equal(await dialog.count(), 1);
    assert.equal(await p.locator('.sheet-' + kind + ' > .sheet-body:not([hidden])').count(), 1);
  };
  await swap(sheet.getByText('服务器与设备', { exact: true }), 'devices');
  await swap(button('清除本机连接'), 'confirm');
  await swap(button('返回上一页'), 'devices');
  // Interrupt the capture before ready. The new page must still commit once.
  await button('清除本机连接').evaluate(async target => {
    (target as HTMLElement).click();
    const transition = document.activeViewTransition!;
    window.dispatchEvent(new Event('resize'));
    await transition.finished;
  });
  await p.locator('dialog.sheet-confirm[open]').waitFor();
  await swap(button('返回上一页'), 'devices');
  await p.keyboard.press('Escape');
  await p.locator('.sheet-settings[open]').waitFor();
  await p.evaluate(() => document.activeViewTransition?.finished);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await sheet.getByText('服务与状态', { exact: true }).click();
  await p.locator('.sheet-monitors[open]').waitFor();
  assert.equal(await p.evaluate(() => !!document.activeViewTransition), false);
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  await sheet.getByRole('button', { name: '查看监控详情 · 服务器' }).evaluate(async target => {
    const frame = target.closest('dialog')!;
    (target as HTMLElement).click();
    const transition = document.activeViewTransition!;
    frame.querySelector<HTMLButtonElement>('header > button:last-child')!.click();
    await transition.finished;
  });
  await closed();
  assert.equal(await dialog.count(), 0);
});

test('desktop search keeps the dialog and input fixed while only results scroll', async t => {
  const { p, button, size, cmd, shot } = await open(t);
  for (let i = 0; i < 14; i++)
    cmd('home', 'project', { projectId: 'lookup' + i, name: '资料组 ' + i, coordinatorName: 'Reader ' + i });
  await size(1250, 630);
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await button('搜索对话').click();
  const dialog = p.locator('.sheet-search[open]');
  const input = dialog.getByRole('searchbox');
  await input.waitFor();
  const bounds = () => Promise.all([dialog.boundingBox(), input.boundingBox()]);
  const initial = await bounds();
  const results = dialog.locator('.search-results');
  await input.fill('资料组');
  await results.locator('.item').nth(13).waitFor();
  await shot('search-many');
  assert.deepEqual(await bounds(), initial);
  assert.ok(await results.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop > 0;
  }));
  assert.deepEqual(await bounds(), initial);
  await input.fill('no-matching-results');
  await results.getByText('没有匹配的对话消息').waitFor();
  assert.deepEqual(await bounds(), initial);
  await shot('search-none');
  await input.clear();
  assert.deepEqual(await bounds(), initial);
});

test('desktop caption keeps both navigation and search clickable under the pet lane', async t => {
  const { p, button, size, shot, closed } = await open(t);
  const search = p.locator('.sheet-search[open]');
  const checkSearch = async () => {
    await button('搜索对话').click();
    await search.locator('input:focus').waitFor();
  };
  await checkSearch();
  await shot('desktop-search');
  await p.keyboard.press('Escape');
  await closed();
  for (const width of [1394, 979]) {
    await size(width, 790);
    await button('切换导航').click();
    await p.locator('.bar-relay').waitFor();
    // Playwright clicks bypass Electron's native drag hit test. Check the
    // full-width overlay separately, even when the pet itself is hidden.
    const regions = await p.locator('.title-bar').evaluate(bar => {
      const region = (el: Element) => getComputedStyle(el).getPropertyValue('-webkit-app-region');
      return [region(bar.querySelector('.bar-drag')!), region(bar.querySelector('.pet-lane')!), ...Array.from(bar.querySelectorAll('button:not([inert] *)'), region)];
    });
    assert.equal(regions[0], 'drag');
    assert.equal(regions[1], 'none');
    assert.ok(regions.slice(2).every(value => value === 'no-drag'));
    await checkSearch();
    await search.getByRole('searchbox').fill('Bob');
    await search.locator('.item').filter({ hasText: 'Bob' }).first().waitFor();
    await p.mouse.click(60, 120);
    await closed();
    await button('切换导航').click();
    await p.locator('.bar-corner .fold-nav[aria-expanded=true]').waitFor();
  }
});

test('desktop caption highlights its whole border on hover and restores it on exit', async t => {
  const {p, shot} = await open(t);
  const pet = p.locator('.title-pet');
  await pet.hover();
  await p.waitForTimeout(350);
  assert.equal(await p.locator('.app-hint').count(), 0);
  assert.ok(await pet.getAttribute('aria-description'));
  const main = p.locator('.bar-island .bar-main');
  const border = () => main.evaluate(async el => {
    await Promise.all(el.getAnimations().map(a => a.finished));
    return getComputedStyle(el).borderColor;
  });
  for (const [palette, dark] of [['mist', false], ['yuzu', true]] as const) {
    await p.evaluate(opts => Object.assign(localStorage, opts), {palette, dark: String(dark)});
    await p.reload();
    await main.filter({hasText:'课题组'}).waitFor();
    await p.mouse.move(400, 200);
    const rest = await border();
    const bounds = await main.boundingBox();
    await shot('island-' + palette + '-rest');
    await main.hover({position:{x:5, y:11}});
    const hover = await border();
    assert.notEqual(hover, rest);
    assert.deepEqual(await main.boundingBox(), bounds);
    await shot('island-' + palette + '-hover');
    await main.locator('span').hover();
    assert.equal(await border(), hover);
    await p.mouse.move(400, 200);
    assert.equal(await border(), rest);
  }
});

test('desktop caption remembers the clock without work and switches Workers independently of navigation',
  { timeout: 25000 }, async t => {
  const { p, sid, cmd, task, worker, mark, contact, shot } = await open(t);
  const island = p.locator('.bar-island');
  const main = island.getByRole('button', {name:'切换顶栏信息'});
  await main.filter({hasText: '课题组 · 2 位助手'}).waitFor();
  assert.equal(await island.getByRole('button').count(), 1);
  assert.deepEqual(await main.boundingBox(), await island.boundingBox());
  await shot('caption-single');
  await contact('论文助手').click();
  await main.filter({hasText: '全局助手 · 1 位助手'}).waitFor();
  await contact('Alice').click();
  await mark('Alice');
  const box = (await main.boundingBox())!;
  await main.click({position:{x:box.width - 4, y:box.height / 2}});
  await p.reload();
  await mark('Alice');
  await main.filter({hasText: /\d{4}\.\d\d\.\d\d \d\d:\d\d [A-Z][a-z]{2}/}).waitFor();
  const sid2 = cmd('home', 'project', {projectId:'other', name:'数据组', coordinatorName:'Atlas'}).sessionId;
  const jobs = new Map([
    ['Alice', task(sid,'复查当前长时间运行的实验进程和提交记录')],
    ['Atlas', task(sid2,'复查另一项目里仍然运行的实验记录')],
  ]);
  await island.locator('[aria-description*="Worker · 2"]').waitFor();
  assert.equal(await island.getAttribute('data-kind'), 'clock');
  for (const count of [2, 1]) {
    if (count === 2) await main.press('Enter');
    else await main.locator('.avatar').click();
    const owner = main.locator('strong');
    const name = await owner.innerText();
    const id = jobs.get(name);
    assert.ok(id);
    assert.ok(await owner.evaluate(el => el.scrollWidth <= el.clientWidth));
    jobs.delete(name);
    await p.mouse.move(400, 200);
    await main.hover();
    const hint = p.locator('.app-hint').filter({hasText: worker(id).name});
    await hint.waitFor();
    const text = await hint.innerText();
    assert.ok(text.includes(name) && text.includes('切换顶栏信息') && text.includes('Ctrl + 单击 · 打开工作会话'));
    assert.equal(text.split(worker(id).name).length, 2);
    await mark('Alice');
    if (count === 1) {
      await shot('caption-multiple');
      await main.click({modifiers:['Control']});
      await mark(worker(id).name);
      await main.click({modifiers:['Control']});
      await p.locator('dialog.sheet-task[open]').waitFor();
    }
  }
});

test(
  'desktop work panel slides without rewrapping and keeps the caption on the chat axis',
  { timeout: 30000 },
  async (t) => {
    const { p, button, size, shot, instance, send, see } = await open(t);
    await send('核对新一轮的实验结果');
    await see('核对新一轮的实验结果');
    const settle = () =>
      p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
    await settle();
    const measure = () =>
      p.evaluate(() => {
        const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const center = (selector: string) => {
          const r = bounds(selector);
          return r.x + r.width / 2;
        };
        const x = center('.pet-head .who .avatar');
        return {
          error: Math.max(Math.abs(center('.bar-island') - x), Math.abs(center('.bar-fiber') - x)),
          content: bounds('.panel-content').width,
          panel: bounds('aside.right').width,
        };
      });
    const start = await measure();
    assert.ok(start.error <= 1, JSON.stringify(start));
    assert.equal(start.content, start.panel);
    await shot('caption-open');
    for (const action of ['关闭右栏', '切换工作栏']) {
      await button(action).click();
      const frames = await p.evaluate(async () => {
        const get = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
        const center = (sel: string) => get(sel).x + get(sel).width / 2;
        const samples = [];
        do {
          await new Promise(requestAnimationFrame);
          samples.push({
            panel: get('aside.right').width,
            content: get('.panel-content').width,
            handle: Math.abs(center('.right-split') - get('aside.right').left),
            error: Math.abs(center('.bar-island') - center('.pet-head .who .avatar')),
          });
        } while (document.querySelector('.workspace')!.getAnimations().length);
        return samples;
      });
      assert.ok(
        frames.every((r) => r.error <= 1 && r.handle <= 1 && r.content === start.content),
        JSON.stringify(frames),
      );
      assert.ok(
        frames.some((r) => r.panel > 0 && r.panel < start.panel),
        JSON.stringify(frames),
      );
      t.diagnostic(
        action +
          ' max axis offset ' +
          Math.max(...frames.map((r) => r.error)) +
          ' px, ' +
          frames.length +
          ' samples',
      );
      if (action === '关闭右栏') {
        assert.equal((await measure()).panel, 0);
        await shot('caption-closed');
      } else assert.equal((await measure()).panel, start.panel);
    }
    // Reverse mid-transition without replacing the inspector or its selected tab.
    const tab = await p.locator('.right .panel-head button[aria-pressed=true]').elementHandle();
    await button('关闭右栏').evaluate((el) => (el as HTMLButtonElement).click());
    await p.waitForFunction(() => {
      const grid = document.querySelector('.workspace')!;
      if (!grid.getAnimations().length) return false;
      for (const el of [grid, grid.querySelector('.bar-center')!, grid.querySelector('.open-panel')!]) {
        for (const transition of el.getAnimations()) {
          transition.pause();
          transition.currentTime = 45;
        }
      }
      return true;
    });
    const mid = await measure();
    assert.ok(mid.panel < start.panel && mid.panel > 0 && mid.error <= 1);
    if (process.env.BM_SCREENSHOTS)
      await p.screenshot({ path: join(process.env.BM_SCREENSHOTS, 'caption-reveal.png') });
    await p.locator('.open-panel[aria-expanded=false]').evaluate((el) => (el as HTMLButtonElement).click());
    await settle();
    assert.equal((await measure()).panel, start.panel);
    assert.ok(await tab.evaluate(el => el.isConnected && el.getAttribute('aria-pressed') === 'true'));
    await button('切换导航').click();
    await settle();
    assert.ok((await measure()).error <= 1);
    await p.locator('.bar-relay .brand-mark').waitFor();
    await shot('caption-relay');
    await button('切换导航').click();
    await settle();
    const pin = p.locator('.window-pin');
    const pinned = () =>
      instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isAlwaysOnTop());
    assert.equal(await pinned(), false);
    assert.equal(await pin.getAttribute('aria-label'), '将 BotMeld 窗口置顶');
    await pin.click();
    const actual = await pinned();
    t.diagnostic('Electron reports pinned after click: ' + actual);
    assert.equal(actual, true);
    await p.locator('.window-pin[aria-pressed=true]').waitFor();
    assert.equal(await pin.getAttribute('aria-label'), '取消 BotMeld 窗口置顶');
    assert.ok(await pin.locator('svg').evaluate(el => getComputedStyle(el).fill === getComputedStyle(el).color));
    assert.equal(await p.locator('.pin-feedback').textContent(), '窗口已置顶');
    await shot('caption-pin');
    await pin.click();
    await p.locator('.window-pin[aria-pressed=false]').waitFor();
    assert.equal(await p.locator('.pin-feedback').textContent(), '已取消窗口置顶');
    assert.equal(await pin.getAttribute('aria-label'), '将 BotMeld 窗口置顶');
    assert.equal(await pinned(), false);
    await size(979, 700);
    await settle();
    assert.equal(await p.locator('.title-pet').isVisible(), false);
    await button('切换工作栏').click();
    await button('关闭右栏').click();
    await p.locator('aside.right').waitFor({ state: 'hidden' });
    await size(1100, 750);
    await settle();
    assert.ok((await measure()).error <= 1);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await button('关闭右栏').click();
    assert.equal((await measure()).panel, 0);
  },
);

test('caption moves its sleeping pet clear of the island, relay and pin through narrow and full-width layouts',
  { timeout: 35000 }, async t => {
    const {p, button, shot, task, sid, l} = await open(t);
    const id = task(sid, '检查实验数据和样本是否符合入组条件');
    await until(() => l.task(id).progress === 'examined 1');
    await p.locator('.bar-island[data-kind=worker]').waitFor();
    const pet = p.locator('.title-pet');
    const settle = () => p.waitForFunction(() =>
      !document.querySelector('.workspace')!.getAnimations().length &&
      !document.querySelector('.bar-center')!.getAnimations().length &&
      !document.querySelector('.title-pet[data-avoiding]'));
    const read = () => p.evaluate(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const island = rect('.bar-island'), pet = rect('.title-pet'), pin = rect('.window-pin');
      const relay = document.querySelector('.bar-relay')?.getBoundingClientRect().right ?? rect('.title-bar').left;
      const hero = rect('.pet-head .who .avatar');
      const axis = document.querySelector('.workspace.expanded') ? rect('.title-bar') : hero;
      return { width: island.width, gap: island.left - relay, right: pin.left - island.right,
        error: Math.abs(island.left + island.width / 2 - axis.left - axis.width / 2),
        parked: pet.width === 20 && pet.left > relay && pet.right < pin.left &&
          (pet.right < island.left || pet.left > island.right),
        x: pet.left, chat: rect('main.stage').width };
    });
    const verify = async (aligned = true) => {
      await settle();
      const s = await read();
      assert.ok(s.width > 90 && s.gap >= 9 && s.right > 0 && s.parked &&
        (!aligned || s.error <= 1), JSON.stringify(s));
    };
    const parkAt = async (x: number) => {
      const a = (await pet.boundingBox())!;
      await p.mouse.move(a.x + 10, a.y + 10);
      await p.mouse.down();
      await p.mouse.move(x, 20, {steps: 5});
      await p.waitForTimeout(100);
      await p.mouse.up();
      await p.waitForTimeout(750);
    };
    await verify();
    const bar = (await p.locator('.title-bar').boundingBox())!;
    await parkAt(bar.x + bar.width / 2);
    const before = await read();
    await button('关闭右栏').click();
    const steps = await p.evaluate(async () => {
      const el = document.querySelector('.title-pet')!;
      const frames = [];
      do {
        await new Promise(requestAnimationFrame);
        frames.push({x:el.getBoundingClientRect().x, hop:el.hasAttribute('data-avoiding'),
          fling:el.hasAttribute('data-squeeze') || el.hasAttribute('data-crossing')});
      } while (el.hasAttribute('data-avoiding') || document.querySelector('.workspace')!.getAnimations().length);
      return frames;
    });
    await verify();
    const after = await read();
    assert.ok(steps.every(f => !f.fling) &&
      steps.some(f => f.hop && f.x > before.x && f.x < after.x), JSON.stringify(steps));
    await button('切换工作栏').click();
    await verify();
    assert.ok(Math.abs((await read()).x - after.x) <= 1);
    await button('切换导航').click();
    await verify();
    await parkAt(242);
    const grip = (await p.locator('.right-split').boundingBox())!;
    await p.mouse.move(grip.x + 5, 210);
    await p.mouse.down();
    for (const x of [830, 560, 559, 500, 352]) {
      await p.mouse.move(x, 210);
      await p.waitForFunction(w => document.querySelector('main')!.clientWidth === w, x);
      assert.equal(await p.locator('.bar-center').evaluate(el => el.getAnimations().length),0);
      const s = await read();
      assert.equal(await p.locator('.bar-relay .brand-wordmark').isVisible(), x >= 560);
      if (x >= 500) assert.ok(s.error <= 1, JSON.stringify(s));
    }
    await p.mouse.up();
    await verify(false);
    assert.equal((await read()).chat, 352);
    assert.equal(await p.locator('.bar-island small').first().isVisible(), false);
    assert.ok((await read()).x > 300);
    await shot('caption-narrow');
    // Revealing a slice of the left dock must not immediately reserve its
    // entire readable width when the opposite dock has already hit its limit.
    await p.mouse.move(2, 240);
    await p.mouse.down();
    for (const width of [12, 48, 108, 200]) {
      await p.mouse.move(width, 240);
      await p.waitForFunction(w => document.querySelector('nav.left')!.clientWidth === w, width);
      const s = await read();
      assert.equal(s.chat, 352, JSON.stringify(s));
      assert.ok(await p.evaluate(() => {
        const relay = document.querySelector('.corner-compact')!;
        return !Number(getComputedStyle(relay).opacity) ||
          document.querySelector('.bar-island')!.getBoundingClientRect().left >=
          relay.getBoundingClientRect().right + 9;
      }));
    }
    await p.keyboard.press('Escape');
    await p.mouse.up();
    await verify(false);
    for (const name of ['展开右栏', '还原右栏']) {
      await button(name).click();
      const frames = await p.evaluate(async () => {
        const frames = [];
        do {
          await new Promise(requestAnimationFrame);
          const island = document.querySelector('.bar-island')!.getBoundingClientRect();
          const relay = document.querySelector('.bar-relay')!.getBoundingClientRect();
          const pet = document.querySelector('.title-pet')!;
          frames.push({width:island.width, gap:island.left-relay.right,
            fling:pet.hasAttribute('data-squeeze'), chat:document.querySelector('.stage-content')!.clientWidth});
        } while (document.querySelector('.workspace')!.getAnimations().length);
        return frames;
      });
      assert.ok(frames.length > 1 && frames.every(f => f.gap > 0 && f.width > 90 && !f.fling && f.chat >= 352),
        JSON.stringify(frames));
      await verify(name === '展开右栏');
      if (name === '展开右栏') await shot('caption-full');
    }
    await button('切换导航').click();
    await verify();
  });

test('caption pulls paint over both corners and stop before native controls', async t => {
  const { p, size, button } = await open(t);
  const pet = p.locator('.title-pet');
  for (const width of [1440, 1020]) {
    await size(width, 800);
    await p.waitForFunction(() => !document.querySelector('.title-pet[data-avoiding]'));
    await pet.hover();
    await p.mouse.down();
    for (const side of ['left', 'right']) {
      await p.mouse.move(side === 'left' ? 36 : width - 40, 20);
      await p.waitForFunction(side => {
        const el = document.querySelector('.title-pet')!;
        const face = el.querySelector('.pet-body')!.getBoundingClientRect();
        const hit = el.getBoundingClientRect();
        const offset = face.left + face.width / 2 - (hit.left + hit.width / 2);
        return el.hasAttribute('data-pulled') && (side === 'left' ? -offset : offset) > 34;
      }, side);
      const layout = await pet.evaluate(el => {
        const pin = document.querySelector('.window-pin')!;
        const corner = document.querySelector('.bar-corner')!;
        const z = (node: Element) => Number(getComputedStyle(node).zIndex);
        const r = pin.getBoundingClientRect();
        return {
          above: z(el.parentElement!) > Math.max(z(pin), z(corner)),
          clear: el.querySelector('.pet-body')!.getBoundingClientRect().right <= r.right,
          clickable: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === pin,
        };
      });
      assert.deepEqual(layout, { above: true, clear: true, clickable: true });
    }
    await p.mouse.up();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.locator('.title-pet:not([data-held]):not([data-pulled])').waitFor();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await button('切换导航').click();
    await p.waitForFunction(() => !document.querySelector('.workspace')!.getAnimations().length);
  }
});

test('caption pet stretches past the rail without moving the hit target or firing a tap', async t => {
  const { p } = await open(t);
  const pet = p.locator('.title-pet');
  const base = (await pet.boundingBox())!;
  const middle = base.x + base.width / 2;
  await p.mouse.move(middle, base.y + 10);
  await p.mouse.down();
  await p.mouse.move(middle, 180);
  await p.locator('.title-pet[data-held][data-pulled][data-squeeze]').waitFor();
  const hit = (await pet.boundingBox())!;
  const body = pet.locator('.pet-body');
  assert.ok(hit.y + hit.height <= 34 && (await body.boundingBox())!.y > 34);
  assert.equal(await pet.locator('.pet-tether').isVisible(),true);
  assert.equal(await p.locator('.pet-impact.star').count(),5);
  assert.equal(await p.locator('.pet-impact.ring').count(),1);
  assert.equal(await p.locator('.pet-impact.edge').count(),1);
  assert.ok(await p.locator('.pet-impact').evaluateAll(nodes => nodes.every(n => getComputedStyle(n).pointerEvents === 'none')));
  await p.mouse.move(middle, 1);
  assert.ok((await body.boundingBox())!.y < base.y);
  await p.mouse.up();
  await p.locator('.title-pet:not([data-held]):not([data-pulled])').waitFor();
  await p.locator('.pet-impact').first().waitFor({state:'detached'});
  assert.equal(await pet.locator('.pet-pop').getAttribute('data-kind'),null);
  assert.equal((await pet.boundingBox())!.x,base.x);
  await p.mouse.move(middle,base.y + 10);
  await p.mouse.down();
  const pin = (await p.locator('.window-pin').boundingBox())!;
  await p.mouse.move(pin.x + 32,base.y + 10);
  const wall = (await pet.boundingBox())!;
  const drawn = (await body.boundingBox())!;
  assert.ok(wall.x + wall.width < pin.x && drawn.x + drawn.width / 2 > wall.x + wall.width / 2 + 18);
  // A held stretch retains energy even once pointer velocity has decayed.
  await p.waitForTimeout(140);
  await p.mouse.up();
  await p.waitForFunction(x=>document.querySelector('.title-pet')!.getBoundingClientRect().x < x-30,wall.x);
  await p.waitForFunction(() => !document.querySelector('.title-pet[data-pulled],.title-pet[data-crossing]'));
  await p.waitForTimeout(1000);
  await pet.hover();
  await p.mouse.down();
  // A burst in a single frame must leave the transform alone until the next paint.
  assert.ok(await pet.evaluate(el => {
    const original = el.getAttribute('style');
    for (let i = 0; i < 60; i++)
      window.dispatchEvent(new PointerEvent('pointermove', {pointerId: 1, clientX: 800 + i, clientY: 140}));
    return original === el.getAttribute('style');
  }));
  await p.mouse.move(middle, 140);
  await p.locator('.title-pet[data-held][data-pulled]').waitFor();
  await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  await p.waitForFunction(() => !document.querySelector('.title-pet[data-held], .title-pet[data-pulled]'));
  await p.mouse.up();
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.waitForFunction(() => !document.querySelector('.pet-impact, .title-pet[data-pulled]'));
});

test(
  'caption pet wakes, follows, springs across real work and releases its listeners at rest',
  { timeout: 35000 },
  async (t) => {
    const { p, button, task, sid, worker, l, mark, chat, contact, shot, sheet } = await open(t);
    const pet = p.locator('.title-pet');
    const island = p.locator('.bar-island');
    const snap = async (name: string, clip: { x: number; y: number; width: number; height: number }) => {
      if (process.env.BM_SCREENSHOTS)
        await p.screenshot({ path: join(process.env.BM_SCREENSHOTS, name + '.png'), clip });
    };
    await p.locator('.title-pet .pet-zzz').waitFor();
    const id = task(sid, '核查统计');
    await until(() => l.task(id).progress === 'examined 1');
    const w = worker(id);
    const active = p.locator('.bar-island[data-kind=worker] .bar-main');
    await active.waitFor();
    assert.ok((await active.getAttribute('aria-description'))!.includes(w.name));
    await active.locator('.avatar.working img').waitFor();
    await shot('caption-worker');
    const clip = { x: 420, y: 0, width: 730, height: 48 };
    await snap('pet-sleep', clip);
    const listeners = await p.evaluateHandle(() => {
      const tracked = new Set<EventListenerOrEventListenerObject>();
      const add = window.addEventListener.bind(window),
        remove = window.removeEventListener.bind(window);
      window.addEventListener = (
        type: string,
        fn: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        if (type === 'pointermove') tracked.add(fn);
        add(type, fn, options);
      };
      window.removeEventListener = (
        type: string,
        fn: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        if (type === 'pointermove') tracked.delete(fn);
        remove(type, fn, options);
      };
      return () => tracked.size;
    });
    const count = () => listeners.evaluate((fn) => fn());
    const asleep = async () => {
      await p.locator('.title-pet:not([data-awake]) .pet-zzz').waitFor({ timeout: 10000 });
      assert.equal(await count(), 0);
    };
    await pet.click();
    await p.mouse.move(120, 150);
    await p.waitForTimeout(200);
    await snap('pet-heart', clip);
    assert.equal(await count(), 1);
    assert.equal(
      await pet.locator('.eyes-open').evaluate((el) => getComputedStyle(el).animationDuration),
      '2.6s',
    );
    const heart = await pet.locator('.pet-pop[data-kind=heart]').boundingBox();
    assert.ok(heart && heart.y >= 0 && heart.y + heart.height <= 34);
    await p.waitForTimeout(720);
    const look = () => pet.locator('.pet-pupils').evaluate((el) => (el as SVGElement).style.transform);
    const left = await look();
    await p.mouse.move(1320, 150);
    await p.waitForFunction(
      (prev) => document.querySelector<SVGElement>('.pet-pupils')!.style.transform !== prev,
      left,
    );
    const a = (await pet.boundingBox())!,
      b = (await island.boundingBox())!;
    await p.mouse.move(a.x + 10, a.y + 10);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width + 52, 20, { steps: 6 });
    await p.mouse.move(b.x + b.width + 5, 20);
    await p.mouse.up();
    await p.locator('.title-pet[data-crossing][data-squeeze]').waitFor({ state: 'attached' });
    assert.equal(await pet.evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
    // A change in chat height alone must not interrupt an island crossing.
    const uninterrupted = await p.evaluate(async () => {
      const stage = document.querySelector<HTMLElement>('main.stage')!;
      const pet = document.querySelector('.title-pet')!;
      const previous = stage.style.marginBottom;
      stage.style.marginBottom = '12px';
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      stage.style.marginBottom = previous;
      return !pet.hasAttribute('data-avoiding');
    });
    assert.ok(uninterrupted);
    await snap('pet-kick', clip);
    await asleep();
    const end = (await pet.boundingBox())!;
    assert.ok(end.x + end.width <= b.x || end.x >= b.x + b.width);
    await active.click({modifiers:['Control']});
    await mark(w.name);
    await contact('Alice').click();
    await mark('Alice');
    await chat(sid, 'ask');
    const pending = p.locator('.bar-island[data-kind=pending] .bar-main');
    await pending.locator('span').click();
    await active.waitFor();
    assert.equal(await sheet.isVisible(), false);
    assert.equal(await active.getAttribute('data-alert'), 'true');
    await active.locator('strong').click();
    await island.locator('.bar-main').press('Space');
    await island.locator('.bar-main').click();
    await pending.click({modifiers:['Control']});
    await sheet.waitFor();
    await shot('caption-pending');
    await button('关闭窗口').click();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.title-pet')!).cursor === 'default',
    );
    const still = await pet.boundingBox();
    await pet.click();
    assert.deepEqual(await pet.boundingBox(), still);
    assert.equal(await count(), 0);
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.waitForFunction(() => getComputedStyle(document.querySelector('.title-pet')!).cursor === 'grab');
    await pet.click();
    assert.equal(await count(), 1);
    await button('设置').click();
    await sheet.getByRole('switch', { name: '顶栏陪伴小宠' }).uncheck();
    await pet.waitFor({ state: 'detached' });
    assert.equal(await count(), 0);
    await p.reload();
    await island.waitFor();
    assert.equal(await pet.count(), 0);
    await button('设置').click();
    await sheet.getByRole('switch', { name: '顶栏陪伴小宠' }).check();
    await p.locator('.title-pet:not([data-awake]) .pet-zzz').waitFor();
  },
);

test('desktop schedule entry is scoped to Bot work and never shown on project tabs', async t => {
  const { app, sid, p, sheet, button, tab, contact, mark, shot } = await open(t);
  const bob = app.work.ledger.roster(app.work.ledger.actor(sid)!).find(m=>m.name==='Bob')!;
  for (const [id,sessionId,text,hours] of [
    ['later',sid,'明天汇总',20], ['soon',sid,'复核实验',1], ['other',bob.sessionId,'其他成员提醒',2]
  ] as const) app.work.board.command({kind:'remind',id,sessionId,text,mode:'alert',at:Date.now()+hours*3600000});
  const entry = p.locator('.right .schedule-entry:visible');
  await tab('总览').click();
  assert.equal(await entry.count(),0);
  await tab('工作').click();
  assert.equal(await entry.count(),0);
  await p.locator('main .who').click();
  await entry.filter({hasText:'复核实验'}).waitFor();
  assert.match(await entry.innerText(),/Alice · 2 项计划/);
  await shot('desktop-schedule');
  await entry.click();
  await sheet.getByText('明天汇总').waitFor();
  assert.equal(await sheet.getByText('其他成员提醒').count(),0);
  await button('查看全部').click();
  await sheet.locator('.schedule-row').nth(1).waitFor();
  assert.equal(await sheet.locator('.schedule-row').count(),2);
  await sheet.getByRole('searchbox').fill('复核');
  assert.equal(await sheet.locator('.schedule-row').count(),1);
  await button('关闭窗口').click();
  await entry.filter({hasText:'复核实验'}).waitFor();
  await contact('Bob').click();
  await mark('Bob');
  await p.locator('main .who').click();
  await entry.filter({hasText:'其他成员提醒'}).waitFor();
  assert.equal(await entry.count(),1);
});

test('member memory shelf and paired owner file actions stay scoped', {timeout:45000}, async t => {
  const base = mkdtempSync(join(tmpdir(),'bm-owner-files-'));
  const folder = join(base,'Lab');
  mkdirSync(folder);
  writeFileSync(join(folder,'.gitignore'),'temp');
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const {p,app,button,sid,tab,shot} = await open(t,[],false,folder);
  const botId = app.work.ledger.actor(sid)!.id;
  for(let i=0;i<11;i++) {
    const {memoryId}=app.notes.save({botId, title:'周报规则 '+i, tags:'报告,格式', text:'项目资料正文 '+i,
      visibility:i===0?'human':'scope'});
    if(i>=8) app.store.db.prepare('INSERT INTO note_reads VALUES(?,?,?,?,?)').run('bot:'+botId,memoryId!,i,Date.now(),'fixture');
  }
  await p.locator('.who').click();
  await tab('记忆').click();
  const notes=p.locator('.notes:visible');
  await notes.locator('.note-launch').waitFor();
  assert.equal(await notes.locator('.member-note').count(),8);
  assert.equal(await notes.locator('.member-note[open]').count(),0);
  await notes.locator('.member-note summary').first().click();
  await notes.getByText('主动读取 10 次',{exact:false}).waitFor();
  await shot('memory-shelf');
  await notes.locator('.note-launch').click();
  await notes.getByLabel('检索记忆',{exact:true}).fill('资料正文 0');
  assert.equal(await notes.locator('.member-note').count(),1);
  await notes.locator('.member-note summary').click();
  await notes.getByText('仅自己可见',{exact:true}).waitFor();
  await notes.getByLabel('检索记忆',{exact:true}).fill('报告');
  await button('筛选记忆').click();
  await notes.getByLabel('记忆排序').selectOption('reads');
  assert.equal(await notes.locator('.member-note summary span').first().innerText(),'周报规则 10');
  await notes.getByLabel('只搜标题').check();
  await notes.getByText('尚无匹配项').waitFor();
  await button('清除筛选').click();
  await shot('memory-find');
  await tab('文件').click();
  await button('服务器目录').click();
  await p.locator('.right').getByText('Lab',{exact:true}).click();
  await button('文件浏览选项').click();
  await p.getByLabel('显示普通隐藏项').check();
  await p.locator('.right').getByText('.gitignore',{exact:true}).waitFor();
  await p.getByLabel('管理服务器文件').check();
  await button('新建文本文件').click();
  await p.getByLabel('文件名',{exact:true}).fill('demo.txt');
  await p.getByLabel('文件内容',{exact:true}).fill('hello');
  await p.locator('form.file-options button.primary').click();
  await until(()=>existsSync(join(folder,'demo.txt')));
  await p.getByLabel('选择要管理的文件').selectOption('demo.txt');
  await button('编辑文件').click();
  await p.getByLabel('文件内容',{exact:true}).fill('updated');
  await p.locator('form.file-options button.primary').click();
  await until(()=>readFileSync(join(folder,'demo.txt'),'utf8')==='updated');
});

test('owner can open a host path outside the catalog without granting it to a Bot', {timeout:45000}, async t=>{
  const base = mkdtempSync(join(tmpdir(),'bm-device-host-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const shared=join(base,'Shared'), other=join(base,'Nonshared');
  for(const path of [shared,other]) mkdirSync(path);
  writeFileSync(join(other,'.device-test.txt'),'host preview');
  const {p,button,tab,shot}=await open(t,[],false,shared);
  await p.locator('.who').click();
  await tab('文件').click();
  await button('服务器目录').click();
  await button('服务器主目录').waitFor();
  await button('文件系统 /').waitFor();
  await p.getByLabel('服务器绝对路径').fill(other);
  await button('前往目录').click();
  const panel=p.locator('.right');
  await panel.getByRole("heading",{name:"Nonshared",exact:true}).waitFor();
  await button('文件浏览选项').click();
  await p.getByLabel('显示隐藏项').check();
  await panel.getByText('.device-test.txt',{exact:true}).click();
  await panel.getByText('host preview',{exact:true}).waitFor();
  assert.equal(await button('添加到消息').count(),0);
  await button('返回文件列表').click();
  await p.getByLabel('管理服务器文件').check();
  await button('新建文本文件').click();
  await p.getByLabel('文件名',{exact:true}).fill('saved.txt');
  await p.getByLabel('文件内容',{exact:true}).fill('new');
  await p.locator('form.file-options button.primary').click();
  await until(()=>existsSync(join(other,'saved.txt')));
  await p.getByLabel('选择要管理的文件').selectOption('saved.txt');
  await button('编辑文件').click();
  await p.getByLabel('文件内容',{exact:true}).fill('changed');
  await p.locator('form.file-options button.primary').click();
  await until(()=>readFileSync(join(other,'saved.txt'),'utf8')==='changed');
  await button('上一级目录').click();
  await panel.getByText('Nonshared',{exact:true}).waitFor();
  await shot('host-folder');
  await button('已开放目录').click();
  await panel.getByText('Shared',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Nonshared',{exact:true}).count(),0);
});

test('pet studio selects downloaded shapes, tints accessories and saves independently of coat color', async t => {
  const { sheet, button, store, sid, l, closed } = await open(t);
  await button('成员设置').click();
  await button('形象工坊').click();
  const stage = sheet.locator('.pet-stage img');
  await stage.waitFor();
  const kind = sheet.getByLabel('外形');
  const item = sheet.locator('.fields').getByLabel('配饰');
  const image = async () => decodeURIComponent((await stage.getAttribute('src'))!);
  try {
    publishVisuals(store, JSON.parse(readFileSync(new URL('../../shared/visual-packs.json', import.meta.url), 'utf8')));
    await kind.selectOption('pack-ribboncat');
    for (const id of ['pack-bigbow','pack-garland','pack-tie','pack-duck','pack-nightcap','pack-crown']) {
      await item.selectOption(id);
      await stage.evaluate((i: HTMLImageElement) => i.decode());
      assert.equal(await item.inputValue(), id);
    }
    const original = await image();
    await button('配饰色').click();
    await button('配饰色 #6EC8C5').click();
    assert.notEqual(await image(), original);
    await button('跟随毛色').click();
    assert.equal(await button('跟随毛色').getAttribute('aria-pressed'), 'true');
    await button('原色').click();
    assert.equal(await image(), original);
    await sheet.getByLabel('自选配饰色').fill('#9b48e7');
    await item.selectOption('pack-duck');
    assert.equal(await button('原色').getAttribute('aria-pressed'), 'true');
    await button('配饰色 #6EC8C5').click();
    await button('毛色').click();
    await button('毛色 #F2C35A').click();
    await button('使用此形象').click();
    await button('保存').click();
    await closed();
    assert.deepEqual(l.appearance(l.actor(sid)!), {
      kind: 'pack-ribboncat', item: 'pack-duck', color: '#F2C35A', itemColor: '#6EC8C5',
    });
  } finally { publishVisuals(store, []); }
});

test('desktop keeps its palette until selected and retints real code on shared updates', {timeout:45000}, async t=>{
  const {p,button,store,send,w} = await open(t);
  const {visualWorkshop} = await import('../../server/src/visual-workshop.ts');
  const phone = (args:Record<string,unknown>)=>visualWorkshop(w,args,'mobile');
  const result = phone({action:'read',id:'pack-base-inkrose'});
  assert.ok('pack' in result && result.pack?.type==='theme');
  const pack = {...result.pack,label:'薄荷粉黑',
    light:{...result.pack.light,syntax:{string:'#087960'}},
    dark:{...result.pack.dark,syntax:{string:'#93ECD2'}}};
  await p.evaluate(()=>Object.assign(localStorage,{palette:'warm',dark:'false'}));
  await p.reload();
  await p.locator('.who').waitFor();
  await send(['Example','```js','const n = "Hi"','```','```python',"print('Hi')",'```',
    '```sql',"SELECT 'Hi';",'```','```other','plain text','```'].join('\n'));
  const snippets = p.locator('main .theirs .rich pre');
  await snippets.nth(3).waitFor();
  const first = phone({action:'apply',pack});
  assert.ok('pack' in first && first.pack);
  await p.locator('.nav-bottom .palette-trigger').click();
  await button('薄荷粉黑').waitFor();
  assert.equal(await p.evaluate(()=>document.body.className),'pal-warm light');
  await button('薄荷粉黑').click();
  const colors = async (color:string)=>p.waitForFunction(expected=>{
    const matches = [...document.querySelectorAll('main .theirs .rich pre .syntax-string')];
    return matches.length===3 && matches.every(el=>getComputedStyle(el).color===expected);
  },color);
  await colors('rgb(8, 121, 96)');
  assert.equal(await snippets.nth(3).textContent(),'plain text\n');
  assert.equal(await snippets.nth(3).locator('span').count(),0);
  await button('切换明暗').click();
  await colors('rgb(147, 236, 210)');
  const changed = {...pack,id:first.pack.id,version:2,dark:{...pack.dark,syntax:{string:'#44DD99'}}};
  delete changed.target;
  phone({action:'save',pack:changed});
  await colors('rgb(68, 221, 153)');
  await p.emulateMedia({contrast:'more'});
  await p.waitForFunction(()=>!document.body.hasAttribute('data-custom-theme'));
  await p.emulateMedia({contrast:'no-preference'});
  await colors('rgb(68, 221, 153)');
  publishVisuals(store,[]);
});

test('desktop receives visual revisions in an open studio without reconnecting', async t => {
  const { p, sheet, button, store } = await open(t);
  await button('成员设置').click();
  await button('形象工坊').click();
  await sheet.locator('.pet-stage').waitFor();
  const cloud = button('晴空');
  assert.equal(await cloud.count(), 0);
  try {
    publishVisuals(store, [...builtinOverrides(), ...sampleVisuals]);
    await cloud.waitFor();
    const cat = button('云cat');
    await cat.click();
    await p.waitForFunction(() => decodeURIComponent(document.querySelector<HTMLImageElement>(
      'dialog .pet-stage img')?.src ?? '').includes('#E56F77'));
    assert.equal(await sheet.getByLabel('外形').inputValue(), 'cat');
    assert.equal(await sheet.getByLabel('配饰').inputValue(), 'leaf');
    assert.equal(await sheet.getByLabel('外形').locator('option').count(), 25);
    assert.equal(await sheet.getByLabel('配饰').locator('option').count(), 14);
    assert.equal(await sheet.locator('.pet-shelf img').evaluateAll(nodes =>
      nodes.filter(node=>decodeURIComponent((node as HTMLImageElement).src).includes('ghostFloat 3280ms')).length),25);
    await cloud.click();
    const image = sheet.locator('.pet-stage img');
    const svg = async () => decodeURIComponent((await image.getAttribute('src'))!);
    assert.match(await svg(), /ghostFloat 3280ms/);
    assert.match(await svg(), /#E56F77/);
    await image.evaluate((i: HTMLImageElement) => i.decode());
    publishVisuals(store, sampleVisuals.map(pack => pack.type === 'motion'
      ? { ...pack, version: 2, motion: { ...pack.motion, ms: 4400 } } : pack));
    await p.waitForFunction(() => decodeURIComponent(document.querySelector<HTMLImageElement>(
      'dialog .pet-stage img')?.src ?? '').includes('ghostFloat 4400ms'));
    await until(() => store.db.prepare("SELECT 1 FROM meta WHERE key LIKE 'visual_receipt:%' AND value=(SELECT value FROM meta WHERE key='visual_revision')").get());
  } finally { publishVisuals(store, []); }
  await cloud.waitFor({ state: 'detached' });
  assert.doesNotMatch(decodeURIComponent((await sheet.locator('.pet-stage img').getAttribute('src'))!), /#E56F77/);
});

test('desktop exports a complete message to a PNG file or image clipboard', {timeout:30000}, async t=>{
  const {p,instance,root,send,see,read,button,composer,closed}=await open(t);
  const text=Array.from({length:72},(_,n)=>'long image line '+n).join('\n');
  await send(text);
  await see('long image line 0');
  const message=read('long image line 0');
  await message.getByRole('button',{name:'展开全文'}).waitFor();
  await composer.fill('保留草稿');
  const preview=p.locator('.message-export img');
  const render=async()=>{
    const icon=message.getByRole('button',{name:'导出为长图'});
    await message.hover();
    await icon.click();
    await preview.waitFor();
    return preview.evaluate(async el=>{
      const img=el as HTMLImageElement;
      await img.decode();
      return {width:img.naturalWidth,height:img.naturalHeight};
    });
  };
  const size=await render();
  assert.ok(size.height>3000,'the image includes the lines beyond the collapsed preview');
  await button('复制图片').click();
  await closed();
  assert.deepEqual(await instance.evaluate(async ({clipboard,nativeImage})=>{
    const entry=(await clipboard.read()).find(item=>item.types.includes('image/png'));
    if (!entry) return;
    const png=await entry.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize();
  }),size);
  const file=join(root,'one-message.png');
  await instance.evaluate(({dialog},filePath)=>{
    let cancel=true;
    dialog.showSaveDialog=async()=>{
      if (cancel) { cancel=false; return {canceled:true,filePath:''}; }
      return {canceled:false,filePath};
    };
  },file);
  assert.deepEqual(await render(),size);
  await button('另存为').click();
  await preview.waitFor();
  assert.ok(!existsSync(file));
  await button('另存为').click();
  await closed();
  const bytes=readFileSync(file);
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual({width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)},size);
  assert.equal(await composer.inputValue(),'保留草稿');
  await message.getByRole('button',{name:'展开全文'}).waitFor();
});

test('pending deliveries open next to composer, edit removes the original and preserves the unrelated draft', {timeout:30000},async t=>{
  const {p,app,sid,send,state,composer,sheet,closed,close,size}=await open(t);
  await app.command({kind:'message',sessionId:sid,id:'warmup',text:'hello'}); await until(()=>!!state(sid) && !state(sid)?.active && !state(sid)?.queue.length);
  await app.command({kind:'pause',sessionId:sid,id:'hold'});
  await send('first in line');
  await until(()=>state(sid)?.queue.length===1);
  await send('second in line');
  await until(()=>state(sid)?.queue.length===2);
  await composer.fill('unrelated draft');
  const dock=p.locator('.queue-preview');
  await dock.filter({hasText:'second in line'}).click();
  await sheet.locator('.queue-source').nth(1).waitFor();
  assert.deepEqual(await sheet.locator('.queue-source').allTextContents(),['我','我']);
  await sheet.locator('summary').filter({hasText:'second in line'}).click();
  await sheet.locator('.queue-item').filter({hasText:'second in line'}).getByRole('button',{name:'编辑',exact:true}).click();
  await closed();
  assert.equal(await composer.inputValue(),'second in line');
  assert.equal(state(sid)?.queue.length,1);
  await send('second revised');
  await until(()=>state(sid)?.queue.length===2);
  assert.equal(await composer.inputValue(),'unrelated draft');
  await size(375,667);
  await dock.filter({hasText:'second revised'}).click();
  await sheet.getByRole('button',{name:'取消发送'}).click();
  await until(()=>state(sid)?.queue.length===1);
  await close();await closed();
  assert.match(await dock.innerText(),/second revised/);
  assert.ok(await dock.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
  await dock.click();
  await sheet.getByRole('button',{name:'取消发送'}).click();
  await sheet.getByText('暂无待投递消息').waitFor();
  await close();await closed();
  await dock.waitFor({state:'hidden'});
  assert.equal(await composer.inputValue(),'unrelated draft');
  assert.equal(state(sid)?.queue.length,0);
});

test('queue sources distinguish a Bot signal from my message without exposing control text', {timeout:30000}, async t => {
  const {p,app,sid,send,state,sheet,cmd} = await open(t);
  const sophia = cmd(sid,'bot',{projectId:'sample',name:'Sophia'});
  await app.command({kind:'message',sessionId:sid,id:'warmup',text:'hello'});
  await until(()=>!!state(sid) && !state(sid)?.active && !state(sid)?.queue.length);
  await app.command({kind:'pause',sessionId:sid,id:'hold'});
  const q = {kind:'message' as const,id:'transfer',sessionId:sid,text:'private envelope'};
  app.store.reserve(q.id,sid,q.id);
  app.messages.accept(app.work.ledger.state(sid)!,q,{id:q.id,sessionId:sid},
    {...q,senderId:sophia.memberId!,managed:{kind:'board',source:'bot',version:1}});
  await send('my follow-up');
  const dock = p.locator('.queue-preview').filter({hasText:'my follow-up'});
  await dock.waitFor();
  assert.match(await dock.innerText(),/我/);
  await dock.click();
  await sheet.locator('.queue-source').nth(1).waitFor();
  assert.deepEqual(await sheet.locator('.queue-source').allTextContents(),['Sophia','我']);
  assert.doesNotMatch(await sheet.innerText(),/private envelope/);
});
