import { tr } from '../src/locale.ts';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gt } from 'semver';
import { releaseChannel, sha512, verifyRelease, type Source, type Release } from './release.ts';
import type { UpdateCommand, UpdatePreferences, UpdateStatus } from '../src/platform.ts';

export interface DownloadDriver {
  check(channel: UpdatePreferences['channel']): Promise<Release | undefined>;
  download(progress: (percent: number) => void): Promise<string>;
  install(): void;
}
export function nsisDriver(updater: import('electron-updater').NsisUpdater): DownloadDriver {
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  return {
    async check(channel) {
      updater.channel = channel === 'beta' ? 'beta' : 'latest';
      updater.allowPrerelease = channel === 'beta';
      // Assigning channel turns this on in electron-updater.
      updater.allowDowngrade = false;
      const result = await updater.checkForUpdates();
      if (!result) throw Error('check_failed');
      if (result.isUpdateAvailable) return result.updateInfo as unknown as Release;
    },
    async download(onProgress) {
      const progress = ({ percent }: { percent: number }) => onProgress(percent);
      updater.on('download-progress', progress);
      try {
        const [file] = await updater.downloadUpdate();
        return file;
      } finally {
        updater.removeListener('download-progress', progress);
      }
    },
    install() {
      updater.quitAndInstall(true, true);
    },
  };
}
function preferences(input: UpdatePreferences): UpdatePreferences {
  const { channel, autoCheck, autoDownload } = input;
  if (
    (channel !== 'stable' && channel !== 'beta') ||
    typeof autoCheck !== 'boolean' ||
    typeof autoDownload !== 'boolean'
  )
    throw Error('invalid_settings');
  return { channel, autoCheck, autoDownload };
}
export class Updates {
  private driver?: DownloadDriver;
  private source?: Source;
  private state: UpdateStatus;
  private publish: (value: UpdateStatus) => void;
  private file: string;
  private release?: Release;
  private downloaded?: string;
  constructor(options: {
    version: string;
    mode: UpdateStatus['mode'];
    dir: string;
    publish: (value: UpdateStatus) => void;
    driver?: DownloadDriver;
    source?: Source;
  }) {
    this.publish = options.publish;
    this.driver = options.driver;
    this.source = options.source;
    this.file = join(options.dir, 'updates.json');
    const { mode, version } = options;
    this.state = {
      mode,
      version,
      repository: options.source?.repository,
      channel: releaseChannel(version),
      autoDownload: true,
      autoCheck: true,
      phase: 'idle',
      revision: 0,
    };
    if (existsSync(this.file)) {
      try {
        Object.assign(this.state, preferences(JSON.parse(readFileSync(this.file, 'utf8'))));
      } catch {
        this.state.autoCheck = this.state.autoDownload = false;
        this.state.problem = tr('更新偏好无法读取，已关闭自动检查和下载。');
      }
    }
  }
  private set(changes: Partial<UpdateStatus>) {
    this.state = { ...this.state, ...changes, revision: this.state.revision + 1 };
    this.publish(this.state);
  }
  start() {
    if (!this.driver || !this.source || this.state.mode !== 'installed') return;
    const check = () => {
      if (this.state.autoCheck) void this.command('check');
    };
    setTimeout(check, 12000).unref();
    setInterval(check, 6 * 3600000).unref();
  }
  async command(action: UpdateCommand) {
    const { phase } = this.state;
    if (
      action === 'status' ||
      this.state.mode !== 'installed' ||
      !this.driver ||
      !this.source ||
      ['checking', 'downloading', 'installing'].includes(phase)
    )
      return this.state;
    if (typeof action === 'object') {
      const saved = preferences(action);
      writeFileSync(this.file + '.new', JSON.stringify(saved), { mode: 0o600 });
      renameSync(this.file + '.new', this.file);
      const changed = saved.channel !== this.state.channel;
      if (changed) {
        this.release = this.downloaded = undefined;
        this.set({
          ...saved,
          phase: 'idle',
          next: undefined,
          percent: undefined,
          checked: undefined,
          problem: undefined,
        });
        if (saved.autoCheck) return this.check();
      } else {
        this.set({ ...saved, problem: phase === 'error' ? this.state.problem : undefined });
        if (saved.autoDownload && phase === 'available') await this.download();
      }
    } else if (action === 'check') {
      return this.check();
    } else if (action === 'download' && phase === 'available') {
      await this.download();
    } else if (action === 'install' && phase === 'ready' && this.release && this.downloaded) {
      this.set({ phase: 'installing' });
      try {
        if ((await sha512(this.downloaded)) !== this.release.sha512) throw Error('invalid_hash');
        this.driver.install();
      } catch {
        this.installError();
      }
    }
    return this.state;
  }
  installError() {
    if (this.state.phase === 'installing')
      this.set({ phase: 'error', problem: tr('无法校验或启动安装包，请重新检查更新。') });
  }
  private async check() {
    // Checking the feed leaves NSIS's pending installer intact. Starting a
    // replacement download can clear it, so never fall back after that point.
    const staged = this.state.phase === 'ready' && this.downloaded && existsSync(this.downloaded)
      ? this.release : undefined;
    if (!staged) this.release = this.downloaded = undefined;
    this.set({ phase: 'checking', next: staged?.version, percent: undefined, problem: undefined });
    try {
      const candidate = await this.driver!.check(this.state.channel);
      if (candidate) verifyRelease(this.source!, candidate, this.state.channel, this.state.version);
      if (staged && (!candidate || !gt(candidate.version, staged.version))) {
        this.set({ phase: 'ready', percent: 100, checked: Date.now() });
      } else if (!candidate) this.set({ phase: 'current', checked: Date.now() });
      else {
        this.downloaded = undefined;
        this.release = candidate;
        this.set({ phase: 'available', next: candidate.version, checked: Date.now() });
        if (this.state.autoDownload) await this.download();
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      this.set({
        phase: staged ? 'ready' : 'error',
        percent: staged ? 100 : undefined,
        problem:
          code === 'incompatible_update'
            ? tr('新版本需要不同的 Server 协议，请先查看发布说明。')
            : ['untrusted_update', 'invalid_version'].includes(code)
              ? tr('无法验证更新来源或版本，已拒绝下载。')
              : tr('检查更新失败，请确认网络和发布源后重试。'),
      });
    }
    return this.state;
  }
  private async download() {
    this.set({ phase: 'downloading', percent: 0 });
    try {
      const path = await this.driver!.download((n) => {
        const percent = Math.min(100, Math.max(0, Math.floor(n)));
        if (this.state.phase === 'downloading' && percent !== this.state.percent) this.set({ percent });
      });
      if ((await sha512(path)) !== this.release!.sha512) throw Error('invalid_hash');
      this.downloaded = path;
      this.set({ phase: 'ready', percent: 100 });
    } catch {
      this.set({ phase: 'error', problem: tr('下载或校验失败，请检查网络和可用空间后重试。') });
    }
  }
}
