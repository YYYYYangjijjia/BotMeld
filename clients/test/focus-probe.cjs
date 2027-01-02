const { app, BrowserWindow } = require('electron');
const { activateOnClick } = require('../focus.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const wait = require('node:timers/promises').setTimeout;
const assert = require('node:assert/strict');
function handle(w) {
  return Number(w.getNativeWindowHandle().readBigUInt64LE());
}
async function message(target, other, hit, button) {
  const { stdout } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-File',
    require('node:path').join(__dirname, 'focus-probe.ps1'), handle(target), handle(other),
    process.pid, hit, button].map(String));
  return stdout.trim();
}
const timeout = setTimeout(() => app.exit(2), 45000);
app.whenReady().then(async () => {
  const main = new BrowserWindow({ show:false, x:30, y:30, width:800, height:540, titleBarStyle:'hidden',titleBarOverlay:{height:34} });
  const other = new BrowserWindow({show:false,x:230,y:30,width:400,height:420});
  activateOnClick(main);
  await main.loadURL('data:text/html,<div style="app-region:drag;height:34px">Caption</div><p>Chat</p>');
  await other.loadURL('data:text/html,Ordinary');
  for (const [hit,button] of [[1,0x201],[2,0xa1],[2,0x201],[1,0x201]]) {
    main.show();main.focus();
    await wait(120);
    other.show();other.focus();other.moveTop();
    await wait(180);
    console.log('before',hit,button,main.isFocused(),other.isFocused());
    const report = await message(main, other, hit, button);
    await wait(100);
    console.log(report,'after',main.isFocused(), other.isFocused(), 'pinned',main.isAlwaysOnTop());
    assert.equal(report,'covered -> front');
    assert.equal(main.isAlwaysOnTop(),false);
  }
  clearTimeout(timeout);
  app.exit(0);
}).catch(e=>{ console.error(e); app.exit(1); });
