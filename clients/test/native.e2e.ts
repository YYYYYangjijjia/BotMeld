import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { Fault } from '../../server/src/common.ts';
import type { NativeMessage, NativeProvider, NativeThread } from '../../server/src/native/provider.ts';
import { desktop, pair } from './desktop.ts';

// All history is generated for the temporary project. This test uses the real
// Server, device grants, inbox and SQLite ledger without any user CLI profile.
function personal() {
  const now = Date.now();
  const transcript: NativeMessage[] = [
    { id: 'earliest', role: 'user', text: '上一次的校验记录', at: now - 360000 },
    { id: 'first', role: 'user', text: '请检查传感器读数', at: now - 320000 },
    { id: 'second', role: 'assistant', text: '4 份记录均已校准。', at: now - 300000 },
  ];
  const sent: { text: string; images: number }[] = [];
  const actions: string[] = [];
  const reads: (string | undefined)[] = [];
  let busy = false;
  let externalTurn: string | undefined;
  let profile = 'b'.repeat(64);
  let missing = false;
  let revision = 1;
  const thread = (cwd: string): NativeThread => ({
    cwd,
    engine: 'codex',
    id: 'isolated-sensor',
    title: '传感器校准',
    model: 'Lab model',
    account: 'a'.repeat(64),
    profile,
    externalTurn,
    updatedAt: now - 300000 + revision,
    version: 'turn-' + revision,
    state: busy ? 'busy' : 'idle',
    features: {
      read: true,
      observe: true,
      send: !busy,
      pause: !externalTurn,
      interrupt: true,
      images: true,
      takeover: !!externalTurn,
      convert: true,
    },
  });
  const provider: NativeProvider = {
    engine: 'codex',
    scan: async (cwd) => [thread(cwd)],
    inspectManaged: async (cwd, id) => {
      assert.equal(id, 'isolated-sensor');
      return thread(cwd);
    },
    read: async (key, before) => {
      reads.push(before);
      if (missing && !before) throw new Fault('native_not_found', 409);
      const end = before ? transcript.findIndex((m) => m.id === before) : transcript.length;
      return { thread: thread(key.cwd), messages: transcript.slice(before ? 0 : 1, end), more: !before };
    },
    async takeover(input) {
      assert.equal(input.thread.externalTurn, externalTurn);
      assert.equal(input.text, '');
      assert.ok(input.detach);
      const finish = Promise.withResolvers<void>();
      input.commit();
      input.detach.addEventListener(
        'abort',
        () => {
          actions.push('detached');
          finish.resolve();
        },
        { once: true },
      );
      input.started({
        id: input.thread.externalTurn!,
        interrupt: async () => {
          actions.push('stop-borrowed');
          externalTurn = undefined;
          busy = false;
          revision++;
          finish.resolve();
        },
      });
      input.output({ kind: 'delta', text: '外部正在核查数据…' });
      await finish.promise;
      return { status: input.detach.aborted ? 'completed' : 'interrupted' };
    },
    async run(input) {
      const { text } = input;
      input.commit();
      sent.push({ text, images: input.images?.length ?? 0 });
      const id = 'turn' + sent.length;
      const stop = Promise.withResolvers<void>();
      input.started({
        id,
        pause: async () => {
          actions.push('pause');
        },
        resume: async () => {
          actions.push('resume');
        },
        interrupt: async () => {
          actions.push('interrupt');
          stop.resolve();
        },
      });
      input.output({ kind: 'delta', text: '正在验证测量范围…' });
      input.output({ kind: 'tool', id: 'verify', name: '读取样本表', state: 'running' });
      if (text.startsWith('  first')) await stop.promise;
      if (text === 'needs approval') {
        const yes = await input.approval!('sample-authorization', '允许读取测试样本？');
        actions.push(yes ? 'approved' : 'refused');
      }
      input.output({ kind: 'tool', id: 'verify', name: '读取样本表', state: 'completed' });
      transcript.push({ id: id + '-u', role: 'user', text, at: Date.now() });
      revision++;
      if (text.startsWith('  first')) return { status: 'interrupted' };
      if (text === 'unverified') return { status: 'uncertain', reason: 'native_interrupted_unknown' };
      transcript.push({
        id: id + '-a',
        role: 'assistant',
        text: '已核对本轮样本 ' + sent.length,
        at: Date.now(),
      });
      return { status: 'completed' };
    },
  };
  return {
    provider,
    sent,
    actions,
    reads,
    external: () => {
      busy = true;
      externalTurn = 'active-measurement';
      revision++;
    },
    disappear: () => {
      missing = true;
    },
    rebind: () => {
      profile = 'c'.repeat(64);
      revision++;
    },
    busy: (value: boolean) => {
      busy = value;
      revision++;
    },
  };
}

async function launch(t: TestContext) {
  const fixture = personal();
  const s = await connected(t, Date.now, [], [fixture.provider]);
  t.after(() => s.server.close());
  const sid = s.cmd('home', 'project', {
    projectId: 'sample',
    name: '课题组',
    coordinatorName: 'Alice',
    team: [{ name: 'Bob', title: '数据分析' }],
  }).sessionId;
  const d = await desktop();
  const p = d.page;
  t.after(d.close);
  await d.size(1440, 900);
  await pair(p, s.server.port, await s.invite(s.admin, true));
  await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
  const sheet = p.locator('dialog .sheet-body:not([hidden])');
  const button = (name: string) => sheet.getByRole('button', { name, exact: true });
  const entry = (name = '传感器校准') => sheet.locator('.native-entry').filter({ hasText: name });
  const panel = async () => {
    await p.locator('.project-route').click();
    await p.locator('.right').getByText('外部会话', { exact: true }).click();
  };
  const close = async () => {
    await p.getByRole('button', { name: '关闭窗口', exact: true }).click();
    await p.locator('dialog').waitFor({ state: 'hidden' });
  };
  const link = async () => {
    await panel();
    await entry().waitFor();
    assert.deepEqual(fixture.reads, []);
    await d.shot('native-directory');
    await entry().click();
    await button('关联只读').waitFor();
    assert.deepEqual(fixture.reads, []);
    await button('关联只读').click();
    await sheet.getByText('4 份记录均已校准。').waitFor();
  };
  const editor = sheet.getByLabel('发往原生会话的正文');
  const send = button('发送至原生会话');
  const grant = sheet.getByRole('switch', { name: '允许按原生权限发送' });
  const alice = sheet.getByLabel('授权 Alice');
  const save = async () => {
    await button('保存权限').click();
    await button('确认授权').click();
    await button('返回会话').waitFor();
  };
  const authorize = async () => {
    await button('访问权限').click();
    await grant.check();
    await alice.check();
    await save();
    await button('返回会话').click();
  };
  return {
    ...s,
    ...d,
    p,
    sid,
    sheet,
    entry,
    panel,
    link,
    close,
    button,
    editor,
    send,
    grant,
    alice,
    save,
    authorize,
    fixture,
  };
}

test(
  'native sessions keep the original history, draft and turn through controls, refresh and permission reduction',
  { timeout: 62000 },
  async (t) => {
    const {
      p,
      button,
      sheet,
      link,
      editor,
      send,
      fixture,
      authorize,
      shot,
      size,
      entry,
      grant,
      alice,
      save,
      close,
    } = await launch(t);
    const composer = p.getByRole('textbox', { name: '消息', exact: true });
    await composer.fill('留在 Alice 的草稿');
    await link();
    await button('更早的消息').click();
    await sheet.getByText('上一次的校验记录').waitFor();
    assert.equal(fixture.reads.at(-1), 'first');
    await editor.fill('  first\n  raw text  ');
    assert.ok(await send.isDisabled());
    await authorize();
    assert.equal(fixture.sent.length, 0);
    await button('跟进').click();
    await button('取消跟进').waitFor();
    await button('临时接管').click();
    await button('接管会话').click();
    await button('交还控制').click();
    await button('临时接管').waitFor();
    await send.evaluate((el) => {
      (el as HTMLButtonElement).click();
      (el as HTMLButtonElement).click();
    });
    await sheet.getByText('正在验证测量范围…').waitFor();
    assert.equal(await sheet.getByRole('alert').count(), 0);
    await sheet.getByText('读取样本表').waitFor();
    assert.deepEqual(fixture.sent, [{ text: '  first\n  raw text  ', images: 0 }]);
    await editor.fill('下轮草稿');
    await sheet.getByText('first raw text').waitFor();
    assert.ok(await send.isDisabled());
    await shot('native-live');
    for (const width of [390, 320]) {
      await size(width, 830);
      assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 390) await shot('native-live-small');
    }
    await size(1440, 900);
    await button('暂停执行').click();
    await button('继续执行').click();
    await button('暂停执行').waitFor();
    await button('中断本轮').click();
    await sheet.getByText('已有输出和文件改动仍保留。').waitFor();
    assert.deepEqual(fixture.actions, ['pause', 'resume', 'interrupt']);
    assert.equal(await editor.inputValue(), '下轮草稿');
    await button('原生端预览').click();
    assert.equal(await sheet.locator('.native-receipt').count(), 0);
    assert.equal(await editor.count(), 0);
    await button('返回 BotMeld').click();
    await editor.fill('needs approval');
    await send.click();
    await sheet.getByText('允许读取测试样本？').waitFor();
    await close();
    await p
      .locator('nav')
      .getByRole('button', { name: /收件箱/ })
      .click();
    await sheet.getByText('原生会话等待审批', { exact: true }).click();
    await button('批准本次').click();
    await sheet.getByText('已核对本轮样本 2').waitFor();
    assert.equal(fixture.actions.at(-1), 'approved');
    await editor.fill('unverified');
    await send.click();
    await button('我已核对').click();
    await button('已核对结果').click();
    await button('我已核对').waitFor({ state: 'hidden' });
    assert.equal(await editor.inputValue(), 'unverified');
    await editor.fill('保留，先关闭写入');
    fixture.busy(true);
    await button('刷新原生会话').click();
    await sheet.locator('.native-heading').filter({ hasText: '原生端忙碌' }).waitFor();
    await button('访问权限').click();
    await grant.uncheck();
    await alice.uncheck();
    await save();
    assert.equal(await alice.isChecked(), false);
    await button('返回会话').click();
    fixture.busy(false);
    await button('刷新原生会话').click();
    await sheet.locator('.native-heading').filter({ hasText: '空闲' }).waitFor();
    assert.equal(await editor.inputValue(), '保留，先关闭写入');
    assert.ok(await send.isDisabled());
    await button('访问权限').click();
    await button('解除关联').click();
    await button('确认解除关联').click();
    await entry().waitFor();
    assert.equal(await sheet.getByText('草稿', { exact: true }).count(), 0);
    await close();
    assert.equal(await composer.inputValue(), '留在 Alice 的草稿');
    assert.equal(fixture.sent.length, 3);
  },
);

test('quote and relay appear per message on hover or keyboard focus without moving receipts', {timeout: 25000}, async (t) => {
  const { p, shot } = await launch(t);
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  const composer = p.locator('#message');
  await composer.fill('检查消息操作');
  await composer.press('Enter');
  await p.locator('.theirs .message-meta .reply').last().waitFor();
  const mine = p.locator('article.mine').last();
  const buttons = mine.locator('.message-meta .reply');
  const expectActions = async (visible: boolean) => {
    await p.waitForFunction((opacity) => {
      const actions = document.querySelectorAll('article.mine .message-meta .reply');
      return actions.length === 2 && [...actions].every((el) => getComputedStyle(el).opacity === opacity);
    }, visible ? '1' : '0');
  };
  await p.mouse.move(5, 5);
  await expectActions(false);
  const meta = mine.locator('.message-meta');
  const stamp = meta.locator('time');
  const bounds = await stamp.boundingBox();
  assert.equal(await stamp.evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await meta.locator('span').first().evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await buttons.first().evaluate(el => getComputedStyle(el).transitionDuration), '0.14s');
  await shot('actions-idle');
  await mine.locator('.bubble').hover();
  await expectActions(true);
  assert.deepEqual(await stamp.boundingBox(), bounds);
  assert.equal(await p.locator('.theirs .reply').first().evaluate(el => getComputedStyle(el).opacity), '0');
  await shot('actions-hover');
  await mine.getByLabel('复制消息').click();
  await p.locator('.theirs .bubble').last().hover();
  await expectActions(false);
  await buttons.last().focus();
  await p.keyboard.press('Shift+Tab');
  await expectActions(true);
  await p.keyboard.press('Enter');
  await p.getByLabel('取消引用').waitFor();
  await p.mouse.move(5, 5);
  await expectActions(false);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await expectActions(true);
  await cdp.detach();
});

test('phone native relay is secondary and external session bodies can be exported without sending', async t => {
  const { p, size, entry, fixture, shot } = await launch(t);
  const composer = p.locator('main #message');
  await composer.fill('给外部会话的资料');
  await composer.press('Enter');
  const row = p.locator('main .theirs').last();
  await row.locator('button[aria-description="转达给原生会话"]').waitFor();
  await size(375,812);
  assert.equal(await row.locator('button[aria-description="转达给原生会话"]').count(),0);
  const menu = p.locator('dialog.message-sheet[open]');
  await row.locator('.message-more').click();
  await menu.getByText('转达给原生会话').click();
  await entry().click();
  await p.getByRole('button',{name:'关联只读',exact:true}).click();
  const text = p.locator('.native-body').filter({hasText:'4 份记录均已校准。'});
  await text.hover();
  await p.mouse.down();
  await menu.waitFor();
  await p.mouse.up();
  await menu.getByText('导出为长图').click();
  await menu.locator('.export-preview img').waitFor();
  await shot('export-native');
  await menu.getByText('取消').click();
  await text.waitFor();
  assert.deepEqual(fixture.sent,[]);
});

test(
  'native relay requires a single current message, includes only selected images and keeps direct drafts separate',
  { timeout: 45000 },
  async (t) => {
    const {
      p,
      button,
      sheet,
      link,
      editor,
      send,
      fixture,
      authorize,
      entry,
      close,
      l,
      sid,
      app,
      shot,
      instance,
    } = await launch(t);
    await link();
    await authorize();
    await editor.fill('独立的原生草稿');
    await close();
    const composer = p.getByRole('textbox', { name: '消息', exact: true });
    const bytes = await instance.evaluate(({ nativeImage }) =>
      Array.from(nativeImage.createFromBitmap(Buffer.alloc(256, 180), { width: 8, height: 8 }).toPNG()),
    );
    await p.getByLabel('选择文件').setInputFiles([
      { name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(bytes) },
      { name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('local file') },
    ]);
    await p.locator('.pick img').waitFor();
    await composer.fill('check-upload');
    await composer.press('Enter');
    await p.locator('main .theirs').filter({ hasText: ' image' }).waitFor();
    const user = p.locator('article.mine').filter({ hasText: 'check-upload' }).last();
    await user.hover();
    await user.getByRole('button', { name: '转达' }).click();
    await entry().click();
    const selector = sheet.getByLabel('发送方式');
    assert.equal(await selector.inputValue(), l.actor(sid)!.id);
    assert.equal(await editor.inputValue(), 'check-upload');
    assert.equal(await sheet.getByText('private.txt').count(), 0);
    const img = sheet.getByLabel('sample.png');
    assert.equal(await img.isChecked(), false);
    await img.check();
    const edited = '  请复核这份记录。\n保留空白 ';
    await editor.fill(edited);
    await selector.selectOption('');
    assert.equal(await editor.inputValue(), '独立的原生草稿');
    await selector.selectOption(l.actor(sid)!.id);
    assert.equal(await editor.inputValue(), edited);
    assert.equal(await img.isChecked(), true);
    await shot('native-relay');
    await send.click();
    await sheet.getByText('已核对本轮样本 1').waitFor();
    assert.deepEqual(fixture.sent, [{ text: edited, images: 1 }]);
    await sheet.getByText('Alice · 代发').waitFor();
    await button('原生端预览').click();
    assert.equal(await sheet.getByText('Alice · 代发').count(), 0);
    await button('返回 BotMeld').click();
    await button('我直接发').click();
    assert.equal(await editor.inputValue(), '独立的原生草稿');
    await close();

    await user.hover();
    await user.getByRole('button', { name: '转达' }).click();
    await entry().click();
    await editor.fill('准备撤回的委托');
    const messageId = (await user.getAttribute('data-message'))!;
    await app.command({ id: 'discard', kind: 'withdraw', sessionId: sid, messageId, version: 1 });
    await sheet.getByText('来源已撤回或修改，请重新选择。').waitFor();
    assert.ok(await send.isDisabled());
    assert.equal(fixture.sent.length, 1);
  },
);

test(
  'native conversion locks managed chat while an external app owns the session and claims the same binding back',
  { timeout: 39000 },
  async (t) => {
    const { p, button, sheet, link, panel, entry, close, app, l, fixture, shot } = await launch(t);
    await link();
    await button('访问权限').click();
    await sheet.getByText('转为受管会话', { exact: true }).click();
    await sheet.getByLabel('项目成员名称').fill('校验员');
    await button('转为受管').click();
    await button('确认转为受管').click();
    await p.locator('.who').filter({ hasText: '校验员' }).waitFor();
    const converted = l.roster(l.bot(l.project('sample').coordinatorId)).find((m) => m.name === '校验员')!;
    assert.equal(l.state(converted.sessionId)?.binding?.nativeId, 'isolated-sensor');
    await panel();
    await entry('校验员').click();
    assert.equal(await entry().count(), 0);
    await button('交给原生端').click();
    await button('确认交出').click();
    await sheet.getByText('codex resume isolated-sensor').waitFor();
    await shot('native-return');
    await close();
    await p.getByRole('button', { name: '查看交接' }).waitFor();
    assert.equal(await p.getByRole('textbox', { name: '消息', exact: true }).count(), 0);
    await p.getByRole('button', { name: '查看交接' }).click();
    await button('取回会话').click();
    await button('已退出，取回会话').click();
    await p.getByRole('textbox', { name: '消息', exact: true }).waitFor();
    assert.equal(app.native?.away(converted.sessionId), false);
    assert.equal(l.state(converted.sessionId)?.binding?.nativeId, 'isolated-sensor');
    assert.equal(fixture.sent.length, 0);
  },
);

test(
  'borrowing an external turn distinguishes detaching from interrupting',
  { timeout: 45000 },
  async (t) => {
    const { button, sheet, fixture, link, authorize, shot } = await launch(t);
    fixture.external();
    await link();
    assert.equal(await button('临时接管').count(), 0);
    await authorize();
    const borrow = async () => {
      await button('临时接管').click();
      await sheet.getByText(/交还只退出控制/).waitFor();
      await button('接管会话').click();
      await sheet.getByText('外部正在核查数据…').waitFor();
      await button('中断本轮').waitFor();
      assert.equal(await button('暂停执行').count(), 0);
    };
    await borrow();
    await shot('native-borrow');
    await button('交还控制').click();
    await sheet.getByText('已交还', { exact: true }).waitFor();
    assert.equal(await button('中断本轮').count(), 0);
    assert.deepEqual(fixture.actions, ['detached']);
    await borrow();
    await button('中断本轮').click();
    await sheet.getByText('已有输出和文件改动仍保留。').waitFor();
    await sheet.locator('.native-heading').filter({ hasText: '空闲' }).waitFor();
    assert.deepEqual(fixture.actions, ['detached', 'stop-borrowed']);
    assert.equal(fixture.sent.length, 0);
  },
);

for (const change of ['rebind', 'disappear'] as const)
  test(
    'an expired native identity permits an explicit unlink while keeping the uncertain receipt after ' +
      change,
    { timeout: 42000 },
    async (t) => {
      const { button, sheet, fixture, link, authorize, entry, editor, send, store } = await launch(t);
      await link();
      await authorize();
      await editor.fill('unverified');
      await send.click();
      await button('我已核对').waitFor();
      await button('访问权限').click();
      assert.ok(await button('解除关联').isDisabled());
      fixture[change]();
      await button('返回会话').click();
      await button('刷新原生会话').click();
      await sheet.getByText('会话无法核实，本轮可能仍在运行。').waitFor();
      assert.equal(await sheet.locator('.native-message').count(), 0);
      await button('解除关联').click();
      await sheet.getByText(/原生端的工作仍可能继续/).waitFor();
      await button('确认放弃核对并解除关联').click();
      await entry().waitFor();
      assert.equal(store.db.prepare('SELECT count(*) n FROM native_links').get()?.n, 0);
      assert.equal(
        store.db
          .prepare("SELECT count(*) n FROM native_receipts WHERE json_extract(data,'$.phase')='uncertain'")
          .get()?.n,
        1,
      );
      assert.equal(fixture.sent.length, 1);
    },
  );

test('team proposals follow the matching reply on phone and desktop and retain individual decisions', { timeout: 45000 }, async t => {
  const { p, size, shot, app, sid } = await launch(t);
  const composer = p.getByRole('textbox', { name: '消息', exact: true });
  await composer.fill('请提议组建研究团队');
  await composer.press('Enter');
  const reply = p.locator('main .theirs').filter({ hasText: '等待你确认创建后' });
  await reply.waitFor();
  const group = p.locator('main .bot-proposals');
  await group.getByText('5 项待确认').waitFor();
  assert.equal(await group.count(), 1);
  assert.equal(await p.locator('.mine .bot-proposal').count(), 0);
  const rows = group.locator('.bot-proposal');
  assert.deepEqual(await rows.locator('summary b').allTextContents(), ['Sophia', 'Nova', 'Iris', 'Atlas', 'Athena']);
  const looks = rows.locator('summary .avatar img');
  assert.equal(await looks.count(), 5);
  assert.match(decodeURIComponent((await looks.first().getAttribute('src'))!), /#6475c8/);
  assert.match(decodeURIComponent((await looks.last().getAttribute('src'))!), /#79a6a0/);
  for (const width of [1440, 375]) {
    await size(width, 800);
    // Resizing follows the newest reply. Read both rectangles in the same
    // frame so an intervening scroll cannot appear to move the cards.
    const layout = await group.evaluate((el, message) => {
      const box = el.getBoundingClientRect();
      const answer = message.getBoundingClientRect();
      return { gap: box.top - answer.bottom, indent: box.left - answer.left, overflow: el.scrollWidth - el.clientWidth };
    }, await reply.elementHandle());
    assert.ok(layout.gap >= 0 && layout.gap < 25, JSON.stringify(layout));
    assert.equal(layout.indent, 0);
    assert.ok(layout.overflow <= 0);
    await shot('team-proposals-' + width);
  }
  await rows.nth(2).locator('summary').click();
  await rows.nth(2).getByRole('button', { name: '放弃提案' }).click();
  await group.getByText('4 项待确认').waitFor();
  await rows.nth(2).getByText('已放弃提案').waitFor();
  await size(1440, 900);
  const proposalId = app.work.proposals.page(sid,app.messages.page(sid).messages).find(p=>p.profile?.name==='Nova')!.id;
  await composer.fill('Test tool:' + JSON.stringify({tool:'bot_proposals',args:{action:'withdraw',proposalId}}));
  await composer.press('Enter');
  await rows.nth(1).getByText('提议者已撤回').waitFor();
  await group.getByText('3 项待确认').waitFor();
  await composer.fill('下一条消息');
  await composer.press('Enter');
  await p.locator('main .theirs').nth(2).waitFor();
  assert.equal(await rows.count(), 5);
  assert.ok((await group.boundingBox())!.y < (await p.locator('main .mine').last().boundingBox())!.y);
  const source = app.messages.page(sid).messages[0]!;
  await app.command({ kind: 'withdraw', id: 'withdrawTeam', sessionId: sid, messageId: source.id, version: source.version });
  await group.waitFor({ state: 'detached' });
});

test(
  'resident Bot creation and linking to a personal native session have separate human confirmations',
  { timeout: 45000 },
  async (t) => {
    const { p, sheet, button, entry, fixture, app, sid, l } = await launch(t);
    const composer = p.getByRole('textbox', { name: '消息', exact: true });
    const args = { name: 'Vera', title: '文献审阅', instructions: '独立复核文献表。' };
    await composer.fill('Test tool:' + JSON.stringify({ tool: 'bot_propose', args }));
    await composer.press('Enter');
    const card = p.locator('.bot-proposal');
    await card.locator('summary').click();
    await card.getByText(args.instructions, { exact: true }).waitFor();
    assert.equal(app.store.db.prepare('SELECT count(*) n FROM members').get()!.n, 2);
    await card.getByRole('button', { name: '确认创建' }).click();
    await card.getByRole('button', { name: '绑定原生会话' }).click();
    const bot = l.actor(sid)!;
    assert.equal(app.native!.forBot('sample', bot.id).length, 0);
    assert.deepEqual(fixture.reads, []);
    await entry().click();
    assert.deepEqual(fixture.reads, []);
    await button('确认只读绑定').click();
    await sheet.getByText('绑定已完成，可关闭此窗口。').waitFor();
    const linked = app.native!.journal.list('sample')[0]!;
    assert.equal(linked.writable, false);
    assert.equal(l.bot(linked.allowedBots[0]!).name, 'Vera');
    assert.deepEqual(fixture.sent, []);
  },
);

test(
  'multi-select links readable busy sessions independently and leaves failed candidates selected',
  { timeout: 35000 },
  async (t) => {
    const { panel, fixture, button, entry, app, sheet, p, size, close } = await launch(t);
    const original = fixture.provider.scan;
    fixture.provider.scan = async (cwd) => {
      const first = (await original(cwd))[0]!;
      return [first, { ...first, id: 'parallel', title: '校验副本', state: 'busy', reason: 'native_busy' }];
    };
    let transient = true;
    fixture.provider.inspectReadOnly = async (key) => {
      if (key.id === 'parallel' && transient) throw new Fault('native_unavailable', 409);
      return { ...key, version: 'latest' };
    };
    await panel();
    await button('批量只读关联').click();
    await button('全选').click();
    await button('只读关联 (2)').click();
    await button('确认关联 2 条').click();
    await button('只读关联 (1)').waitFor();
    await sheet.getByText('已关联', { exact: true }).waitFor();
    assert.equal(await entry('校验副本').getAttribute('aria-pressed'), 'true');
    assert.equal(app.native!.journal.list('sample').length, 1);
    transient = false;
    await button('只读关联 (1)').click();
    await button('确认关联 1 条').click();
    await button('只读关联 (1)').waitFor({ state: 'hidden' });
    const results = app.native!.journal.list('sample');
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => !r.writable && !r.controller && !r.allowedBots.length));
    assert.deepEqual([fixture.sent, fixture.reads], [[], []]);
    const manage = async (action:string) => {
      await button('批量管理已关联').click();
      await sheet.getByLabel('批量操作').selectOption(action);
      await button('全选').click();
      await button('处理所选 (2)').click();
      await button('确认处理 2 条').click();
      await button('批量管理已关联').or(button('批量只读关联')).first().waitFor();
    };
    await manage('private');
    assert.ok(app.native!.journal.list('sample').every(r=>!app.native!.access.readers(r).length));
    await sheet.locator('.native-label select').selectOption({index:1});
    await manage('add');
    assert.ok(app.native!.journal.list('sample').every(r=>app.native!.access.readers(r).length===1));
    await manage('remove');
    assert.ok(app.native!.journal.list('sample').every(r=>!app.native!.access.readers(r).length));
    await sheet.locator('.native-label select').selectOption({index:0});
    await size(390,844);
    await manage('project');
    assert.ok(app.native!.journal.list('sample').every(r=>app.native!.access.readers(r).length===2));
    assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await manage('unlink');
    assert.equal(app.native!.journal.list('sample').length,0);
    assert.deepEqual([fixture.sent, fixture.reads], [[], []]);
    await close();
    await size(1440,900);
    await p.locator('.who').filter({hasText:'Alice'}).waitFor();
  },
);

test(
  'pasting an external link previews just its origin and confirms a read-only grant to the selected Bot',
  { timeout: 35000 },
  async (t) => {
    const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { randomUUID } = await import('node:crypto');
    const id = randomUUID();
    const root = mkdtempSync(join(tmpdir(), 'bm-lookup-'));
    const dir = join(root, 'history');
    mkdirSync(dir);
    const old = process.env.BOTMELD_PROJECT_ROOTS;
    process.env.BOTMELD_PROJECT_ROOTS = root;
    t.after(() => {
      if (old === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
      else process.env.BOTMELD_PROJECT_ROOTS = old;
      rmSync(root, { recursive: true, force: true });
    });
    const { panel, fixture, button, entry, app, sheet } = await launch(t);
    let probes = 0;
    fixture.provider.locate = async (_cwd, key, allow) => {
      probes++;
      assert.equal(key, id);
      allow(dir);
      return { ...(await fixture.provider.scan(dir))[0]!, id, title: '另一份资料' };
    };
    fixture.provider.inspectReadOnly = async (key) => key;
    await panel();
    await entry().waitFor();
    await sheet.locator('.native-label select').selectOption({ index: 1 });
    await sheet.getByLabel('粘贴会话链接或 ID').fill('[Notes](codex://threads/' + id + '?hostId=example)');
    const locate = button('在服务器其他目录查找此会话');
    await locate.waitFor();
    assert.equal(probes, 0);
    await locate.click();
    await entry('另一份资料').click();
    await sheet
      .getByText(/只读来源 · history/)
      .first()
      .waitFor();
    assert.deepEqual(app.native!.journal.list('sample'), []);
    await button('确认只读绑定').click();
    await button('确认只读绑定').waitFor({ state: 'hidden' });
    const link = app.native!.journal.list('sample')[0]!;
    assert.equal(link.origin?.name, 'history');
    assert.equal(link.allowedBots.length, 1);
    assert.equal(link.thread.features.send, false);
    assert.deepEqual([fixture.sent, fixture.reads], [[], []]);
  },
);

test(
  'leaving the confirmation before a late conversion cannot switch the current chat',
  { timeout: 30000 },
  async (t) => {
    const { p, button, sheet, link, close, fixture, app } = await launch(t);
    await link();
    const original = fixture.provider.read;
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    fixture.provider.read = async (...args) => {
      started.resolve();
      await pending.promise;
      return original(...args);
    };
    await button('访问权限').click();
    await sheet.getByText('转为受管会话', { exact: true }).click();
    await sheet.getByLabel('项目成员名称').fill('测试接续');
    await button('转为受管').click();
    await button('确认转为受管').click();
    try {
      await started.promise;
      await p.keyboard.press('Escape');
      await button('返回会话').waitFor();
    } finally {
      pending.resolve();
    }
    await sheet.locator('.native-directory').waitFor();
    await close();
    assert.equal(app.native!.journal.list('sample').length, 0);
    await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
  },
);

test(
  'a new native revision keeps unsaved permission edits and closing leaves the same project open',
  { timeout: 25000 },
  async (t) => {
    const { p, button, sheet, link, close, fixture, alice } = await launch(t);
    await link();
    fixture.busy(true);
    await button('刷新原生会话').click();
    await sheet.locator('.native-heading').filter({ hasText: '原生端已打开' }).waitFor();
    await button('访问权限').click();
    assert.ok(await alice.isChecked());
    await alice.uncheck();
    fixture.busy(true);
    await button('刷新原生会话').click();
    await p.waitForTimeout(1800);
    assert.equal(await alice.isChecked(), false);
    await close();
    await p.locator('.right').getByText('外部会话', { exact: true }).waitFor();
    await p.locator('.who').filter({ hasText: 'Alice' }).waitFor();
  },
);
