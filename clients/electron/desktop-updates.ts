import { tr } from '../src/locale.ts';
import { app, dialog, type BrowserWindow } from 'electron';
import { NsisUpdater } from 'electron-updater';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateStatus, UpdateCommand } from '../src/platform.ts';
import { source } from './release.ts';
import { Updates, nsisDriver, type DownloadDriver } from './updates.ts';

export function desktopUpdates(publish: (status: UpdateStatus) => void) {
  const packaged = app.isPackaged && process.platform === 'win32';
  const installed = packaged && existsSync(join(process.resourcesPath, 'app-update.yml'));
  const metadata = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));
  const feed = installed ? source(metadata.updates?.repository, metadata.updates?.publicKey) : undefined;
  let driver: DownloadDriver | undefined;
  if (feed) {
    const [owner, repo] = feed.repository.split('/');
    const updater = new NsisUpdater({ provider: 'github', owner, repo });
    updater.on('error', () => updates.installError());
    driver = nsisDriver(updater);
  }
  const updates = new Updates({
    version: metadata.version,
    dir: app.getPath('userData'),
    publish,
    driver,
    source: feed,
    mode: !packaged ? 'development' : !installed ? 'portable' : feed ? 'installed' : 'local',
  });
  updates.start();
  return async (win: BrowserWindow, action: UpdateCommand) => {
    if (action === 'install') {
      const status = await updates.command('status');
      if (!win.isFocused() || status.phase !== 'ready') return status;
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        title: tr('更新 BotMeld'),
        message: tr("重启并安装 v{0}？", status.next),
        detail: tr('服务器上的任务会继续运行。未提交的表单内容不会保存。内置 SSH 将自动重连。'),
        buttons: [tr('稍后'), tr('重启并安装')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1 || (await updates.command('status')).revision !== status.revision)
        return updates.command('status');
    }
    return updates.command(action);
  };
}
