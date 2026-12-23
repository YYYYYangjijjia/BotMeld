import type { BrowserWindow, NativeImage, Tray } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onLocaleChange, tr } from '../src/locale.ts';

type Desktop = Pick<typeof import('electron'), 'app' | 'autoUpdater' | 'Menu' | 'Tray'>;

// One preference per Windows profile. Closing the window must never strand
// the user without an icon, or cancel an explicit quit or installer restart.
export function windowsTray(desktop: Desktop, restore: () => void, loadIcon: () => NativeImage) {
  const { app, autoUpdater, Menu } = desktop;
  const file = join(app.getPath('userData'), 'close-to-tray');
  let tray: Tray | undefined;
  let quitting = false;
  const quit = () => {
    quitting = true;
  };
  app.on('before-quit', quit);
  autoUpdater.on('before-quit-for-update', quit);
  const current = () => (tray?.isDestroyed() ? undefined : tray);
  const destroy = () => {
    current()?.destroy();
    tray = undefined;
  };
  const menu = () => {
    current()?.setContextMenu(
      Menu.buildFromTemplate([
        { label: tr('打开 BotMeld'), click: restore },
        { type: 'separator' },
        { label: tr('退出 BotMeld'), click: () => app.quit() },
      ]),
    );
  };
  const unsubscribe = onLocaleChange(menu);
  app.once('will-quit', () => {
    unsubscribe();
    destroy();
  });

  function enable(save: boolean) {
    const icon = loadIcon();
    if (quitting || icon.isEmpty()) throw Error('tray_unavailable');
    tray = new desktop.Tray(icon);
    try {
      tray.setToolTip('BotMeld');
      tray.on('click', restore);
      tray.on('double-click', restore);
      menu();
      if (save) writeFileSync(file, '1');
    } catch (error) {
      destroy();
      throw error;
    }
  }

  return {
    start() {
      try {
        if (existsSync(file) && readFileSync(file, 'utf8') === '1') enable(false);
      } catch {
        // Keep the normal close action available if Windows cannot create a tray icon.
        console.warn('BotMeld: unavailable system tray, using normal window close.');
      }
    },
    attach(win: BrowserWindow) {
      win.on('session-end', quit);
      win.on('close', (event) => {
        if (quitting || !current()) return;
        event.preventDefault();
        win.hide();
      });
    },
    preference(enabled?: boolean) {
      if (enabled === true && !current()) enable(true);
      if (enabled === false && current()) {
        writeFileSync(file, '0');
        destroy();
      }
      return !!current();
    },
  };
}
