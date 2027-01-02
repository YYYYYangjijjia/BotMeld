import { tr, setLocale } from '../src/locale.ts';
import {
  app,
  autoUpdater,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  protocol,
  safeStorage,
  session,
  shell,
  dialog,
  clipboard,
  ClipboardItem,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { identify, showNotice, testNotice, dismiss, noticePermission } from './notifications.ts';
import { join, extname } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { Link, result } from './link.ts';
import { previewStore } from './preview-cache.ts';
import { LocalVault } from './vault.ts';
import { sshProfile } from './ssh.ts';
import { desktopUpdates } from './desktop-updates.ts';
import { windowsTray } from './tray.ts';
import { activateOnClick, windowPin } from './windowActivation.ts';
import type { Frame, PreviewCommand, UpdateCommand } from '../src/platform.ts';
import type { VoiceInput } from '../src/speech.ts';
import { Browser } from './browser.ts';
import type { PageCommand } from '../src/browser.ts';

const home = 'botmeld://workspace/';
const overlay = process.platform === 'win32' || process.platform === 'linux';
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
identify();
protocol.registerSchemesAsPrivileged([
  { scheme: 'botmeld', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
let win: BrowserWindow | undefined;
function focus() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function allowed(e: IpcMainInvokeEvent | IpcMainEvent) {
  return (
    !!win &&
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === e.sender.mainFrame &&
    e.senderFrame.url === home
  );
}
async function launch() {
  Menu.setApplicationMenu(null);
  protocol.handle('botmeld', async (req) => {
    const url = new URL(req.url);
    const local = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = mime[extname(local)];
    if (
      url.host !== 'workspace' ||
      req.method !== 'GET' ||
      !type ||
      !/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(local)
    )
      return new Response(null, { status: 404 });
    try {
      const bytes = await readFile(join(__dirname, 'ui', local));
      return new Response(new Uint8Array(bytes), {
        headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  const send = (frame: Frame) => {
    if (win && !win.isDestroyed() && win.webContents.getURL() === home)
      win.webContents.send('bm:frame', frame);
  };
  const vault = new LocalVault(app.getPath('userData'));
  const link = new Link(vault, send);
  const recording=(wc:Electron.WebContents|null)=>!!win && !win.isDestroyed() && win.isFocused() &&
    wc===win.webContents && wc.getURL()===home && link.speech.active;
  session.defaultSession.setPermissionCheckHandler((wc,perm,origin,info)=>
    perm==='media' && info.mediaType==='audio' && recording(wc) &&
      (origin===home || origin===home.slice(0,-1)));
  session.defaultSession.setPermissionRequestHandler((wc,perm,done,info)=>
    done(perm==='media' && recording(wc) && info.requestingUrl===home && info.isMainFrame &&
      'mediaTypes' in info && info.mediaTypes?.length===1 && info.mediaTypes[0]==='audio'));
  app.on('will-quit', () => link.disconnect());
  const bind = <T extends unknown[]>(name: string, fn: (...args: T) => unknown) => {
    ipcMain.handle('bm:' + name, (e, ...args) =>
      allowed(e) ? result(() => fn(...(args as T))) : { ok: false, error: 'invalid_sender' },
    );
  };
  bind('ssh-profile', () => sshProfile(app.getPath('appData')));
  const tray = process.platform === 'win32'
    ? windowsTray({ app, autoUpdater, Menu, Tray }, focus, () => nativeImage.createFromPath(join(__dirname, 'tray.png')))
    : undefined;
  if (tray) {
    tray.start();
    bind('close-to-tray', tray.preference);
  }
  bind('restore', () => link.restore());
  bind('window-pin', (action: 'read' | boolean) => windowPin(win!, action));
  const update = desktopUpdates((state) => {
    if (win && !win.isDestroyed() && win.webContents.getURL() === home)
      win.webContents.send('bm:update-status', state);
  });
  bind('update', (command: UpdateCommand) => update(win!, command));
  bind('transports', () => link.transports());
  bind('switch-transport', link.switchTransport.bind(link));
  bind('pair', link.pair.bind(link));
  let browser: Browser;
  bind('browser', (command: PageCommand) => browser.command(command));
  const cache = previewStore(app.getPath('userData'), () => link.previewScope());
  const history = previewStore(app.getPath('userData'), () => link.previewScope(), 'HistoryCache');
  bind('previewCache', cache);
  bind('historyCache', async (q: PreviewCommand, device: string, instance: string) => {
    const scope = link.previewScope();
    if (scope.deviceId !== device || scope.instanceId !== instance) throw Error('not_paired');
    if (!vault.persistent) throw Error('keyring_unavailable');
    if (q.kind === 'write') {
      if (!(q.bytes instanceof Uint8Array) || q.bytes.length > 8 * 1024 * 1024) throw Error('invalid_cache');
      const bytes = safeStorage.encryptString(new TextDecoder('utf8', { fatal: true }).decode(q.bytes));
      return history({ ...q, bytes });
    }
    const result = await history(q.kind === 'list' ? { kind: 'list' } : q);
    return result instanceof Uint8Array
      ? new TextEncoder().encode(safeStorage.decryptString(Buffer.from(result))) : result;
  });
  bind('forget', async () => {
    browser.close();
    try {
      await Promise.all([cache({kind:'forget'}), history({kind:'forget'})]);
    } catch (error) {
      // Unpairing must remain possible with a missing vault or unavailable disk.
      if ((error as Error).message !== 'not_paired') console.warn('preview_cache_cleanup_failed');
    }
    return link.forget();
  });
  bind('call', link.call.bind(link));
  bind('speech-key', link.speechKey.bind(link));
  bind('voice',(frame:VoiceInput)=>{
    if(frame?.action==='open' && !win?.isFocused()) throw Error('speech_cancelled');
    return link.voice(frame);
  });
  bind('watch', link.watch.bind(link));
  bind('unwatch', () => link.unwatch());
  bind('readDrafts', () => link.drafts());
  bind('saveDrafts', (device: string, value: string) => link.drafts(device, value));
  bind('saveFile', async (name: string, bytes: Uint8Array) => {
    if (
      typeof name !== 'string' ||
      !name ||
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > 32 * 1024 * 1024 ||
      !win?.isFocused()
    )
      throw new Error('invalid_attachment');
    let safe =
      name
        .replace(/[\x00-\x1f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]/gu, '_')
        .replace(/^[. ]+|[. ]+$/g, '')
        .slice(0, 180) || tr('附件');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) safe = '_' + safe;
    if (
      !/\.(jpe?g|png|gif|webp|avif|bmp|tiff?|heic|md|txt|pdf|docx?|xlsx?|pptx?|csv|tsv|json|mp4|mov|m4v|webm|ogv|mkv|weba|mp3|wav|aac|flac|ogg|oga|m4a|opus|zip|7z|rar|tar|gz|log|jsonl|yml|yaml|xml|rtf|odt|ods|odp)$/i.test(
        safe,
      )
    )
      safe += '.bin';
    const selected = await dialog.showSaveDialog(win, {
      title: tr('保存附件副本'),
      defaultPath: join(app.getPath('downloads'), safe),
    });
    if (selected.canceled || !selected.filePath) return false;
    try {
      await writeFile(selected.filePath, bytes, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      throw new Error((e as NodeJS.ErrnoException).code === 'EEXIST' ? 'file_exists' : 'save_failed');
    }
    return true;
  });
  // Only the rendered PNG leaves the active workspace. Do not expose clipboard reads.
  bind('copyImage', async (png: Uint8Array) => {
    if (!win?.isFocused() || !(png instanceof Uint8Array) || png.byteLength > 32 * 1024 * 1024)
      throw new Error('clipboard_denied');
    const image = new Blob([new Uint8Array(png)], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': image })]);
    return null;
  });
  // Copy plain text from the active workspace. Paste is still a user gesture
  // in the editor. No host clipboard read is exposed to renderer code.
  bind('copyText', async (text: string) => {
    if (typeof text !== 'string' || text.length > 4_000_000 || !win?.isFocused())
      throw new Error('clipboard_denied');
    await clipboard.writeText(text);
    return null;
  });
  bind('external', async (raw: string) => {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || raw.length > 4096)
      throw new Error('invalid_link');
    const answer = await dialog.showMessageBox(win!, {
      type: 'question',
      title: 'BotMeld',
      message: tr('在系统浏览器中打开？'),
      detail: url.href,
      buttons: [tr('取消'), tr('打开')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response === 1) await shell.openExternal(url.href);
    return null;
  });
  bind('permission',noticePermission);
  bind('dismiss',(item:string)=>dismiss(item));
  bind('testNotification', () => testNotice(win!, focus));
  ipcMain.on('bm:locale', (e, language: unknown) => {
    if (allowed(e) && (language === 'zh-CN' || language === 'en')) setLocale(language);
  });
  // Only the local main frame can change the two colours. Electron owns all window controls.
  ipcMain.on('bm:caption', (e, color: unknown, symbolColor: unknown) => {
    if (!overlay || !allowed(e)) return;
    const hex = /^#[\da-f]{6}$/i;
    if (typeof color !== 'string' || typeof symbolColor !== 'string' || !hex.test(color) || !hex.test(symbolColor))
      return;
    win!.setBackgroundColor(color);
    win!.setTitleBarOverlay({ color, symbolColor, height: 34 });
  });
  ipcMain.handle('bm:notify', (e, item: string, title: string, body: string) => {
    if (!allowed(e) || ![item, title, body].every((v) => typeof v === 'string')) return false;
    return showNotice(title, body, () => {
      focus();
      send({ kind: 'openInbox', item });
    },item);
  });
  const open = async () => {
    const dark = nativeTheme.shouldUseDarkColors;
    const backgroundColor = dark ? '#101217' : '#f5f6f9';
    const w = (win = new BrowserWindow({
      width: 1436,
      height: 930,
      minWidth: 760,
      minHeight: 530,
      backgroundColor,
      ...(overlay && {
        titleBarStyle: 'hidden',
        titleBarOverlay: { height: 34, color: backgroundColor, symbolColor: dark ? '#f1f5fc' : '#111622' },
      }),
      show: false,
      title: 'BotMeld',
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        devTools: !app.isPackaged,
        spellcheck: false,
      },
    }));
    tray?.attach(w);
    if (process.platform === 'win32') activateOnClick(w);
    // Electron reports the requested level in the change event. Read back
    // the effective level instead, including after external window changes.
    const syncPin = () => {
      if (!w.webContents.isDestroyed() && w.webContents.getURL() === home)
        w.webContents.send('bm:window-pin-changed', w.isAlwaysOnTop());
    };
    w.on('always-on-top-changed', syncPin);
    w.on('focus', syncPin);
    browser = new Browser(w, (page) => {
      if (!w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL() === home)
        w.webContents.send('bm:browser-state', page);
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.on('will-attach-webview', (e) => e.preventDefault());
    w.webContents.on('did-start-navigation', () => link.unwatch());
    w.on('blur',()=>link.speech.stop('speech_cancelled'));
    w.once('ready-to-show', () => w.show());
    w.on('closed', () => {
      link.unwatch();
      if (win === w) win = undefined;
    });
    await w.loadURL(home);
  };
  app.on('activate', () => {
    if (!win) void open();
  });
  await open();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', focus);
  app.on('window-all-closed', () => app.quit());
  app
    .whenReady()
    .then(launch)
    .catch(() => {
      dialog.showErrorBox('BotMeld', tr('无法启动工作台，请确认已完整解压客户端。'));
      app.exit(1);
    });
}
