import { tr } from '../src/locale.ts';
import { app, dialog, Notification, shell, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { createHash } from 'node:crypto';

const appId = 'app.botmeld.desktop';
const portable = process.platform === 'win32' && app.isPackaged;
export function identify() {
  app.setAppUserModelId(appId);
  if (!portable) return;
  // A portable directory has no installer to provide a stable toast activator.
  // Use one app-specific identifier across launches and moves (UUIDv8 layout).
  const hex = createHash('sha256')
    .update('toast/' + appId)
    .digest('hex');
  app.setToastActivatorCLSID(
    '{' +
      [
        hex.slice(0, 8),
        hex.slice(8, 12),
        '8' + hex.slice(13, 16),
        'a' + hex.slice(17, 20),
        hex.slice(20, 32),
      ].join('-') +
      '}',
  );
}
function shortcut() {
  const path = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'BotMeld.lnk');
  const options = {
    appUserModelId: appId,
    target: process.execPath,
    toastActivatorClsid: app.toastActivatorCLSID,
  };
  const previous = existsSync(path) ? shell.readShortcutLink(path) : undefined;
  if (previous && previous.appUserModelId !== appId) throw Error('shortcut_conflict');
  const normalize = (id?: string) => id?.replace(/[{}]/g, '').toLowerCase();
  const valid =
    !!previous &&
    !previous.args &&
    win32.relative(previous.target, options.target) === '' &&
    normalize(previous.toastActivatorClsid) === normalize(options.toastActivatorClsid);
  return { path, valid, previous, options };
}
export async function testNotice(win: BrowserWindow, activate: () => void) {
  if (!Notification.isSupported()) throw Error('notice_unsupported');
  if (portable) {
    const info = shortcut();
    if (!info.valid) {
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'BotMeld',
        message: tr('为 Windows 通知添加开始菜单快捷方式？'),
        detail:
          tr(info.previous ? '仅为当前用户更新 BotMeld 快捷方式并发送测试通知。不会设为开机启动。' : '仅为当前用户创建 BotMeld 快捷方式并发送测试通知。不会设为开机启动。'),
        buttons: [tr('取消'), tr('继续')],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
      });
      if (choice.response !== 1) return false;
      const current = shortcut();
      if (
        !current.valid &&
        !shell.writeShortcutLink(current.path, current.previous ? 'replace' : 'create', current.options)
      )
        throw Error('shortcut_failed');
    }
  }
  if (!(await showNotice(tr('测试通知'), tr('桌面提醒已就绪。点击返回 BotMeld。'), activate)))
    throw Error('notice_failed');
  return true;
}

const notices=new Map<string,Notification>();
export function dismiss(item:string){
  notices.get(item)?.close();
  notices.delete(item);
}
export function noticePermission(){
  if(!Notification.isSupported())return 'denied';
  return portable&&!shortcut().valid?'ask':'granted';
}
// A requested toast is not proof that the system could display it.
export async function showNotice(title: string, body: string, activate: () => void, item?:string) {
  if (!Notification.isSupported()) return false;
  try {
    if (portable && !shortcut().valid) return false;
    const notice = new Notification({ title: title.slice(0, 64), body: body.slice(0, 160), silent: true });
    if(item){
      dismiss(item);
      notices.set(item,notice);
      const clear=()=>{if(notices.get(item)===notice)notices.delete(item)};
      notice.once('close',clear);
      notice.once('failed',clear);
    }
    notice.once('click', activate);
    return await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), 7000);
      const done = (ok: boolean) => {
        clearTimeout(timeout);
        resolve(ok);
      };
      notice.once('show', () => done(true));
      notice.once('failed', () => done(false));
      notice.show();
    });
  } catch {
    return false;
  }
}
