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
  'voice streams into a selection, restores on Esc and sends a final transcript only on opt-in',
  { timeout: 55000 },
  async (t) => {
    const s = team(t, { harness: {} });
    s.cmd('a', 'bot', { name: 'Alice' });
    const key = randomBytes(24).toString('hex');
    const dir = join(s.root, 'speech');
    mkdirSync(dir, { mode: 0o700 });
    const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(upstream, 'listening');
    const addr = upstream.address();
    assert.ok(addr && typeof addr !== 'string');
    const seen: string[][] = [];
    const frames: number[] = [];
    let fault = false;
    upstream.on('connection', (ws) => {
      let heard = false;
      ws.on('message', (buf) => {
        const event = JSON.parse(buf.toString());
        const reply = (type: string, part = {}) => ws.send(JSON.stringify({ type, item_id: 'u', ...part }));
        if (event.type === 'session.create') {
          seen.push(event.session.audio.input.transcription.keywords);
          reply('session.created');
        }
        if (event.type === 'input_audio_buffer.append') {
          frames.push(Buffer.from(event.audio, 'base64').length);
          if (!heard) {
            reply('input_audio_buffer.speech_started');
            reply('conversation.item.input_audio_transcription.partial', { partial_transcript: '初' });
            reply('conversation.item.input_audio_transcription.partial', { partial_transcript: '初稿' });
            heard = true;
          }
        }
        if (event.type === 'session.close') {
          if (fault) {
            ws.terminate();
            return;
          }
          reply('conversation.item.input_audio_transcription.completed', { transcript: '最终稿。' });
          reply('session.closed');
        }
      });
    });
    const server = await listen(s.app, {
      token: randomBytes(32).toString('hex'),
      speech: {
        directory: dir,
        connect(apiKey) {
          assert.ok(key === apiKey);
          return new WebSocket('ws://127.0.0.1:' + addr.port);
        },
      },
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
    const field = p.getByRole('textbox', { name: '消息', exact: true });
    const sheet = p.locator('dialog .sheet-body:not([hidden])');
    const wait = async (text: string) =>
      p.waitForFunction(
        (t) => (document.querySelector('#message') as HTMLTextAreaElement)?.value === t,
        text,
        { timeout: 6500 },
      );
    try {
      await pair(p, server.port, invite);
      await size(1440, 900);
      await button('语音输入').click();
      await sheet.getByRole('button', { name: /豆包流式/ }).click();
      await sheet.getByLabel(/^API Key/).fill(key);
      await sheet.getByRole('switch', { name: '启用流式语音识别' }).check();
      await sheet.getByLabel('全局热词').fill('BotMeld');
      const source = sheet.getByLabel(/^凭据来源/);
      assert.equal(await source.inputValue(), 'off');
      await source.selectOption('dedicated');
      await sheet.getByLabel(/^火山项目名/).fill('voice_lab');
      await sheet.getByLabel(/^Access Key ID/).fill(randomBytes(16).toString('hex'));
      await sheet.getByLabel(/^Secret Access Key/).fill(randomBytes(16).toString('hex'));
      const local = globalThis.fetch;
      const monitor = t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
        const host = new URL(input).hostname;
        if (host === '127.0.0.1') return local(input, init);
        if (host === 'billing.volcengineapi.com') return Response.json({ Result: { AvailableBalance: '1' } });
        if (host === 'open.volcengineapi.com') return new Response(null, { status: 403 });
        throw Error('unexpected request');
      });
      await button('测试用量查询').click();
      await sheet.getByText('缺少语音包查询权限 · 余额查询成功').waitFor();
      monitor.mock.restore();
      await button('保存').click();
      await sheet.getByRole('button', { name: /豆包流式/ }).click();
      assert.equal(await source.inputValue(), 'dedicated');
      assert.equal(await sheet.getByLabel(/^火山项目名/).inputValue(), 'voice_lab');
      assert.equal(await sheet.getByLabel(/^Access Key ID/).inputValue(), '');
      assert.equal(await sheet.getByLabel(/^Secret Access Key/).inputValue(), '');
      await source.selectOption('off');
      await sheet.getByText('保存后将移除语音监控专用凭据。').waitFor();
      await button('测试已保存的密钥').click();
      await sheet.getByText('已通过豆包认证').waitFor();
      assert.equal(seen.shift(), undefined);
      assert.equal(frames.length, 0);
      await button('保存').click();
      // Direct connections go to the real provider. Exercise the relay against our local fixture.
      const route = sheet.getByLabel('语音转写方式');
      assert.equal(await route.inputValue(), 'synced');
      await route.selectOption('local');
      await sheet.getByLabel('本机语音 API Key').fill(randomBytes(24).toString('hex'));
      await route.selectOption('relay');
      assert.equal(await sheet.getByLabel('本机语音 API Key').count(), 0);
      await sheet.getByRole('switch', { name: '允许此设备听写' }).check();
      await button('修改语音快捷键').click();
      await p.keyboard.press('F8');
      await button('保存').click();
      await p.locator('dialog[open]').waitFor({state:'detached'});
      await field.fill('左旧右');
      await field.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(1, 2));
      await p.keyboard.down('F8');
      await wait('左初稿右');
      await shot('voice-stream');
      await p.keyboard.up('F8');
      await wait('左最终稿。右');
      assert.deepEqual(seen[0], ['BotMeld', 'Alice']);
      assert.ok(frames.some((x) => x === 3200));
      assert.equal(s.app.messages.page('a').messages.length, 0);
      await field.fill('旧文本');
      await field.press('End');
      await p.keyboard.down('F8');
      await wait('旧文本初稿');
      // Select all as soon as Esc makes the draft editable, before the next
      // animation frame. A late caret restore must not undo this new selection.
      await field.evaluate((el: HTMLTextAreaElement) => {
        const ready = new MutationObserver(() => {
          if (el.readOnly) return;
          ready.disconnect();
          el.select();
        });
        ready.observe(el, { attributes: true, attributeFilter: ['readonly'] });
      });
      await p.keyboard.press('Escape');
      await p.keyboard.up('F8');
      await wait('旧文本');
      await field.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
      await field.press('Delete');
      assert.equal(await field.inputValue(), '');
      await button('语音输入').click({ button: 'right' });
      await sheet.getByRole('switch', { name: '定稿后自动发送' }).check();
      await shot('voice-options');
      await button('保存').click();
      await p.locator('dialog[open]').waitFor({state:'detached'});
      await field.focus();
      await p.keyboard.down('F8');
      await wait('初稿');
      assert.equal(s.app.messages.page('a').messages.length, 0);
      await p.keyboard.up('F8');
      await until(() => s.app.messages.page('a').messages.some((m) => m.text === '最终稿。'));
      await wait('');
      await button('语音输入').click({ button: 'right' });
      await sheet.getByLabel('触发方式').selectOption('toggle');
      await button('保存').click();
      await p.locator('dialog[open]').waitFor({state:'detached'});
      await field.focus();
      await p.keyboard.press('F8');
      await wait('初稿');
      await button('暂停听写').click();
      await button('继续听写').click();
      await field.press('Enter');
      await wait('最终稿。');
      await field.clear();
      assert.equal(s.app.messages.page('a').messages.filter((m) => m.direction === 'in').length, 1);
      await field.focus();
      fault = true;
      await p.keyboard.press('F8');
      await wait('初稿');
      await p.keyboard.press('F8');
      await p.getByText('听写中断，已保留未确认的文字').first().waitFor();
      assert.equal(await field.inputValue(), '初稿');
      assert.equal(s.app.messages.page('a').messages.filter((m) => m.direction === 'in').length, 1);
      await field.clear();
      fault = false;
      await p.keyboard.press('F8');
      await wait('初稿');
      await p.evaluate(()=>window.dispatchEvent(new Event('blur')));
      await p.waitForFunction(()=>!(document.querySelector('#message') as HTMLTextAreaElement).readOnly);
      assert.equal(await field.inputValue(),'初稿');
      assert.equal(s.app.messages.page('a').messages.filter((m) => m.direction === 'in').length, 1);
      assert.ok(!JSON.stringify(s.store.after(0, 200)).includes(key));
      assert.ok(!JSON.stringify(await p.evaluate(() => ({ ...localStorage }))).includes(key));
    } catch (e) {
      await shot('voice-failure');
      const notice = await p.locator('.toast').allTextContents();
      console.log('Voice diagnostic', seen.length, frames.length, notice);
      throw e;
    }
  },
);
