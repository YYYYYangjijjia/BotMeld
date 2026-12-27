import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { team } from '../../server/test/team.ts';
import { until } from '../../server/test/util.ts';
import { listen } from '../../server/src/http.ts';
import { administrator } from '../../server/src/devices.ts';
import { desktop, pair } from './desktop.ts';

test(
  'phone voice waits for final, shares send with the composer and never submits interruptions',
  { timeout: 65000 },
  async (t) => {
    const s = team(t, { harness: {} });
    const { sessionId, memberId } = s.cmd('home', 'project', {
      projectId: 'paper',
      name: '设计评审',
      coordinatorName: 'Alice',
    });
    const bob = s.cmd(sessionId, 'bot', { projectId: 'paper', name: 'Bob' });
    const directory = join(s.root, 'speech');
    mkdirSync(directory, { mode: 0o700 });
    const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(upstream, 'listening');
    const addr = upstream.address();
    assert.ok(addr && typeof addr !== 'string');
    let final = '帮我分析这篇论文。';
    let pending: (() => void) | undefined;
    let delay = false;
    let fault = false;
    const partial = '重点关注实验设计是否合理';
    upstream.on('connection', (ws) => {
      let heard = false;
      ws.on('message', (buf) => {
        const event = JSON.parse(buf.toString());
        const reply = (type: string, part = {}) => ws.send(JSON.stringify({ type, item_id: 'u', ...part }));
        if (event.type === 'session.create') reply('session.created');
        if (event.type === 'input_audio_buffer.append' && !heard) {
          heard = true;
          reply('input_audio_buffer.speech_started');
          reply('conversation.item.input_audio_transcription.partial', { partial_transcript: partial });
        }
        if (event.type === 'session.close') {
          if (fault) return ws.terminate();
          const finish = () => {
            reply('conversation.item.input_audio_transcription.completed', { transcript: final });
            reply('session.closed');
          };
          if (delay) pending = finish;
          else finish();
        }
      });
    });
    const server = await listen(s.app, {
      token: randomBytes(32).toString('hex'),
      speech: { directory, connect: () => new WebSocket('ws://127.0.0.1:' + addr.port) },
    });
    t.after(async () => {
      await server.close();
      for (const ws of upstream.clients) ws.terminate();
      upstream.close();
    });
    const invite = s.app.devices.command(administrator, { kind: 'invite', manage: true });
    assert.ok('inviteId' in invite);
    const { page: p, close, shot, size } = await desktop(true);
    t.after(close);
    const button = (name: string) => p.getByRole('button', { name, exact: true });
    const field = p.locator('main #message');
    const pad = p.locator('main .voice-pad');
    const room = p.locator('.voice-room');
    const sent = () =>
      s.app.messages.page(sessionId).messages.filter((m) => m.direction === 'in' && m.source === 'user');
    const wait = (value: string) =>
      p.waitForFunction((v) => document.querySelector<HTMLTextAreaElement>('#message')?.value === v, value, {
        timeout: 6000,
      });
    const hold = async () => {
      await pad.hover();
      await p.mouse.down();
      await room.getByText(partial).waitFor();
    };
    const slide = async (zone: 'send' | 'cancel' | 'keep') => {
      const r = (await room.locator('.voice-arcs').boundingBox())!;
      const x = zone === 'send' ? 0.79 : zone === 'cancel' ? 0.21 : 0.5;
      await p.mouse.move(r.x + x * r.width, r.y + r.height * (zone === 'keep' ? 0.75 : 0.25), { steps: 6 });
      await p.locator('.voice-room[data-zone="' + zone + '"]').waitFor();
    };
    try {
      await pair(p, server.port, invite);
      const sheet = p.locator('dialog .sheet-body:not([hidden])');
      await p.locator('main').getByRole('button', { name: '语音输入' }).click();
      await sheet.getByRole('button', { name: /豆包流式/ }).click();
      await sheet.getByLabel(/^API Key/).fill(randomBytes(24).toString('hex'));
      await sheet.getByRole('switch', { name: '启用流式语音识别' }).check();
      await button('保存').click();
      // Direct connections go to the real provider. Exercise the relay against our local fixture.
      const route = sheet.getByLabel('语音转写方式');
      assert.equal(await route.inputValue(), 'synced');
      await route.selectOption('local');
      await sheet.getByLabel('本机语音 API Key').fill(randomBytes(24).toString('hex'));
      await route.selectOption('relay');
      assert.equal(await sheet.getByLabel('本机语音 API Key').count(), 0);
      await sheet.getByRole('switch', { name: '允许此设备听写' }).check();
      await button('保存').click();
      // Saving waits for the native key store. The modal owns keyboard
      // focus until the write finishes and the sheet restores focus.
      await p.locator('dialog[open]').waitFor({ state: 'detached' });
      const preferences = await p.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.startsWith('voice:'));
        const pref = key && JSON.parse(localStorage.getItem(key)!);
        return [pref?.consent, pref?.route];
      });
      assert.deepEqual(preferences, [true, 'relay']);
      await field.fill('请参考这篇论文。');
      await field.press('Enter');
      await p.locator('main .theirs').first().waitFor();
      assert.deepEqual(sent().map(m => m.text), ['请参考这篇论文。']);
      const desktop = p.locator('main .composer-buttons');
      await field.fill('私聊草稿');
      for (let n = 0; n < 12; n++) {
        const team = n % 2 === 0;
        await desktop.locator('.scope').click();
        assert.equal(await desktop.locator('.scope').getAttribute('aria-pressed'), String(team));
        assert.equal(await desktop.locator('input[type=file]').count(), team ? 0 : 1);
        assert.equal(await desktop.locator('.send').count(), 1);
        assert.equal(await desktop.getByRole('button', { name: '提及成员' }).count(), team ? 1 : 0);
        assert.equal(await field.inputValue(), team ? '' : '私聊草稿');
      }
      await size(375, 667);
      const scope = p.locator('main .phone-target .scope');
      const toolbar = p.locator('main .composer-buttons');
      await field.fill('仅 Alice 的草稿');
      // The actions and voice controls are keyed siblings. Neither may outlive a draft switch.
      const switchAudience = async (team: boolean, draft: string) => {
        await scope.click();
        assert.equal(await scope.getAttribute('aria-pressed'), String(team));
        assert.equal(await toolbar.locator('.phone-plus').count(), 1);
        assert.equal(await toolbar.locator('input[type=file]').count(), team ? 0 : 3);
        assert.equal(await pad.count(), 1);
        assert.equal(await toolbar.locator('.send').count(), 1);
        assert.equal(await field.inputValue(), draft);
      };
      await switchAudience(true, '');
      await field.fill('共享板的草稿');
      await button('消息操作').click();
      await p.locator('.phone-actions').getByRole('button', { name: '提及成员' }).waitFor();
      assert.equal(await p.locator('.phone-actions').getByText('拍照').count(), 0);
      await p.locator('.phone-actions').getByText('取消').click();
      for (let i = 0; i < 5; i++) {
        await switchAudience(false, '仅 Alice 的草稿');
        await switchAudience(true, '共享板的草稿');
      }
      await field.clear();
      await switchAudience(false, '仅 Alice 的草稿');
      await field.clear();
      await shot('phone-voice-scope');
      await button('消息操作').click();
      for (const title of ['拍照', '相册', '文件', '粘贴', '派工', '定时提醒'])
        await p.locator('.phone-actions').getByRole('button', { name: title }).waitFor();
      await shot('phone-actions-se');
      await p.locator('.phone-actions').getByText('取消').click();
      await p.locator('main .mine .message-more').first().click();
      await p.locator('.message-sheet[open]').getByRole('button', { name: '引用' }).click();
      await p.getByLabel('取消引用').waitFor();
      const paste = 'research '.repeat(145).trim();
      await field.evaluate((node, value) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      }, paste);
      await p.getByLabel('移除粘贴文字').waitFor();
      await hold();
      await shot('phone-voice-hold');
      await p.mouse.up();
      await wait(final);
      assert.ok(await field.evaluate((el) => el !== document.activeElement));
      const edit = final + '（已修改）';
      await field.fill(edit);
      await field.evaluate((el: HTMLTextAreaElement) => el.select());
      final = '重点关注实验设计。';
      await hold();
      await slide('send');
      await slide('keep');
      await p.mouse.up();
      const draft = edit + '\n' + final;
      await wait(draft);
      await button('消息操作').click();
      const [chooser] = await Promise.all([
        p.waitForEvent('filechooser', { timeout: 3000 }),
        button('文件').click(),
      ]);
      await chooser.setFiles({
        name: 'paper.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4\n%%EOF'),
      });
      await button('移除 paper.pdf').waitFor();
      await shot('phone-voice-draft');
      await p.evaluate(() => {
        Object.defineProperty(visualViewport!, 'height', { configurable: true, value: 320 });
        visualViewport!.dispatchEvent(new Event('resize'));
      });
      await p.waitForFunction(
        () => document.querySelector('main .send')!.getBoundingClientRect().bottom <= 320,
      );
      await hold();
      await p.evaluate(() => {
        Reflect.deleteProperty(visualViewport!, 'height');
        visualViewport!.dispatchEvent(new Event('resize'));
      });
      await p.waitForFunction(() => !document.documentElement.style.getPropertyValue('--viewport-height'));
      await slide('cancel');
      await shot('phone-voice-cancel');
      await p.mouse.up();
      await room.waitFor({ state: 'hidden' });
      assert.equal(await field.inputValue(), draft);
      assert.equal(sent().length, 1);
      final = '同时给出改进建议。';
      delay = true;
      await hold();
      await slide('send');
      await shot('phone-voice-send');
      await p.mouse.up();
      await room.getByText('正在完成转写').waitFor();
      await until(() => !!pending);
      assert.equal(sent().length, 1);
      pending!();
      delay = false;
      await wait('');
      await until(() => sent().length === 2);
      const [first, message] = sent();
      assert.equal(message.text, paste + '\n\n' + draft + '\n' + final);
      assert.equal(message.references[0].messageId, first.id);
      assert.deepEqual(
        message.attachments?.map((f) => f.name),
        ['paper.pdf'],
      );
      assert.ok(await field.evaluate((el) => el !== document.activeElement));
      await size(430, 900);
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd') => {
        const point =
          type === 'touchEnd'
            ? null
            : type === 'touchStart'
              ? (await pad.boundingBox())!
              : (await room.locator('.voice-arcs').boundingBox())!;
        const touchPoints = !point
          ? []
          : type === 'touchMove'
            ? [{ x: point.x + 0.8 * point.width, y: point.y + 0.25 * point.height }]
            : [{ x: point.x + point.width / 2, y: point.y + point.height / 2 }];
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      };
      await touch('touchStart');
      await touch('touchEnd');
      await room.getByText(partial).waitFor();
      await button('暂停听写').click();
      await button('继续听写').click();
      await shot('phone-voice-dictate');
      final = '继续编辑';
      await button('完成并追加').click();
      await wait(final);
      await touch('touchStart');
      await room.getByText(partial).waitFor();
      await touch('touchMove');
      await p.locator('.voice-room[data-zone="send"]').waitFor();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await wait(final + '\n' + partial);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await cdp.detach();
      fault = true;
      await hold();
      await slide('send');
      await p.mouse.up();
      await wait(final + '\n' + partial + '\n' + partial);
      assert.equal(sent().length, 2);
      fault = false;
      await p.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          configurable: true,
          value: async () => {
            throw new DOMException('denied', 'NotAllowedError');
          },
        });
      });
      await pad.click();
      await p.getByText('无法开启麦克风，请检查设备和系统麦克风权限。').first().waitFor();
      assert.equal(await field.inputValue(), final + '\n' + partial + '\n' + partial);
      await p.evaluate(() => {
        Reflect.deleteProperty(navigator.mediaDevices, 'getUserMedia');
      });
      delay = true;
      pending = undefined;
      await hold();
      await slide('send');
      await p.mouse.up();
      await until(() => !!pending);
      await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await room.waitFor({ state: 'hidden' });
      delay = false;
      assert.equal(sent().length, 2);
      await p.locator('main .scope').click();
      await p.locator('main .phone-target').getByLabel('提及成员').click();
      await p.locator('.mention-options').getByText('Bob').click();
      await button('完成选择').click();
      final = '请全队复核。';
      await hold();
      await slide('send');
      await p.mouse.up();
      const posts = () => s.w.board.page(memberId!, 'paper').items;
      await until(() => posts().some((post) => post.text === final));
      assert.deepEqual(posts().find((post) => post.text === final)!.mentions, [bob.memberId]);
      assert.equal(sent().length, 2);
    } catch (error) {
      await shot('mobile-voice-failure');
      console.log('mobile voice', await p.locator('.toast').allTextContents());
      throw error;
    }
  },
);
