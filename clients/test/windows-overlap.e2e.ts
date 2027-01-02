// Windows only. Exercise the bundled main process and preload without pairing
// or touching a personal profile. The two peers run their own UI message loops.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { desktop } from './desktop.ts';

test('Windows caption, client and pin with two overlapping applications', {
  skip: process.platform !== 'win32' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted',
  timeout: 95000,
}, async t => {
  const app = await desktop();
  t.after(() => app.close());
  function shell(...args: (string | number)[]) {
    const child = spawn('pwsh.exe', ['-NoProfile', '-STA', '-File',
      join(import.meta.dirname, 'windows-overlap.ps1'), ...args.map(String)],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => { child.kill(); });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    return {
      pid: child.pid!,
      async next(command?: string) {
        if (command) child.stdin.write(command + '\n');
        const { done, value } = await lines.next();
        assert.ok(!done, 'window fixture stopped before ' + (command ?? 'startup'));
        return JSON.parse(value);
      },
    };
  }
  const { instance, page } = app;
  await page.waitForFunction(() => !!window.botmeld?.windowPin);
  const main = await instance.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setBounds({ x: 20, y: 20, width: 900, height: 610 });
    win.show();
    const trace: string[] = [];
    (globalThis as any).trace = trace;
    for (const id of [0x84, 0x210, 0x24, 0x215, 0x1f, 0xa3, 0xa0, 0x2a2, 0x2a3, 0x86, 0x20, 0x201, 0x202, 0xa2, 0x46, 0x47, 0x231, 0x232, 0x112, 0x6]) {
      win.hookWindowMessage(id,(a,b) => {
        trace.push(id.toString(16)+'/'+a.readUInt16LE(0)+'/'+b.readUInt16LE(2));
      });
    }
    win.unhookWindowMessage(0xa1);
    win.hookWindowMessage(0xa1, (hit) => {
      trace.push('ncl/'+hit.readUInt16LE(0)+'/'+win.isEnabled());
      if (hit.readUInt16LE(0)===2) win.moveTop();
    });
    const move = win.moveTop.bind(win);
    win.moveTop = () => { trace.push('moveTop'); move(); };
    win.webContents.on('before-mouse-event', (_,mouse) => {if(mouse.type==='mouseDown') trace.push('webDown');});
    return { handle: Number(win.getNativeWindowHandle().readBigUInt64LE()), pid: process.pid };
  });
  const a = shell('-Peer', 1), b = shell('-Peer', 2);
  const driver = shell('-Target', main.handle, '-Owner', main.pid, '-Left', await a.next(),
    '-Right', await b.next(), '-PeerOne', a.pid, '-PeerTwo', b.pid);
  async function check(command: string, covered: number, pinned: boolean) {
    const state = await driver.next(command);
    console.log(command, state);
    const trace = await instance.evaluate(() => (globalThis as any).trace.splice(0));
    if (command.startsWith('click')) console.log('TRACE',command,trace.join(','));
    if (state.covered !== covered && command.startsWith('click')) {
      await instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].moveTop());
      console.log('after explicit moveTop',await driver.next('read'));
      await instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].focus());
      console.log('after explicit focus',await driver.next('read'));
      await pin(true);await pin(false);
      return;
    }
    assert.equal(state.covered, covered);
    assert.equal(state.pinned, pinned);
    assert.equal(state.foreground, command !== 'cover');
    assert.deepEqual(await page.evaluate(() => window.botmeld!.windowPin!('read')), {ok:true, data:pinned});
  }
  async function pin(target: boolean) {
    const reply = await page.evaluate(value => window.botmeld!.windowPin!(value), target);
    assert.deepEqual(reply, {ok:true, data:target});
    await check('read', 0, target);
  }
  await check('cover', 2, false);
  // Model the old placement behind an ordinary shell anchor. This uses
  // only our own test HWNDs, even on a runner with no Explorer shell.
  await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setAlwaysOnTop(true));
  const baseline = await driver.next('behind');
  console.log('floating placement behind ordinary anchor', baseline);
  assert.ok(!baseline.pinned && baseline.covered > 0);
  await page.evaluate(() => window.botmeld!.windowPin!(false));
  for (const click of ['caption', 'body', 'caption', 'body']) {
    await check('cover', 2, false);
    await check(click, 0, false);
    await pin(true);
    await check('cover', 0, true);
    await check(click, 0, true);
    await pin(false);
  }
  // Exercise OS hit testing too, including the case where focus never left.
  // The unpaired app has the same draggable title and native activation hooks.
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.style.cssText = 'position:fixed;inset:100px auto auto 60px;width:160px;height:100px;z-index:99999';
    button.id = 'first-click';
    button.onclick = () => { button.textContent += 'x'; };
    document.body.append(button);
  });
  for (const cover of ['cover', 'behind']) {
    for (const click of ['clickCaption', 'clickClient']) {
      await check(cover, 2, false);
      await check(click, 0, false);
      await pin(true);
      await check('cover', 0, true);
      await check('clickCaption', 0, true);
      await pin(false);
    }
  }
  assert.equal(await page.locator('#first-click').textContent(), 'xx');
  await check('cover', 2, false);
});
