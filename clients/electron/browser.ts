import { session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import {
  address,
  isLocal,
  viewable,
  type PageCommand,
  type PageRect,
  type PageState,
} from '../src/browser.ts';

type Tab = {
  id: number;
  view?: WebContentsView;
  url: string;
  local?: string;
  problem?: PageState['problem'];
};

// The window owns one ephemeral browsing session. Origin grants, native
// views, history and navigation failures belong to individual tabs.
export class Browser {
  private host: BrowserWindow;
  private emit: (page: PageState) => void;
  private partition?: Session;
  private rect?: PageRect;
  private cleanup = Promise.resolve(true);
  private used = false;
  private serial = 1;
  private active: Tab = { id: 1, url: '' };
  private tabs = [this.active];
  private revision = 0;

  constructor(window: BrowserWindow, emit: (page: PageState) => void) {
    this.host = window;
    this.emit = emit;
    const close = () => this.close();
    window.webContents.on('did-start-navigation', close);
    window.webContents.on('render-process-gone', close);
    window.once('closed', close);
  }

  private state(): PageState {
    const page = this.active.view?.webContents;
    return {
      revision: this.revision,
      active: this.active.id,
      tabs: this.tabs.map(({ id, view, url }) => {
        const contents = view?.webContents;
        const title = contents
          ?.getTitle()
          .replace(/[\p{C}]/gu, '')
          .slice(0, 128);
        return {
          id,
          url,
          title: title && title !== url ? title : '',
          loading: !!contents?.isLoadingMainFrame(),
        };
      }),
      url: this.active.url,
      problem: this.active.problem,
      loading: !!page?.isLoadingMainFrame(),
      back: !!page?.navigationHistory.canGoBack(),
      forward: !!page?.navigationHistory.canGoForward(),
    };
  }

  private notify(tab: Tab, problem?: PageState['problem']) {
    if (!this.tabs.includes(tab)) return;
    tab.problem = problem;
    this.revision++;
    this.emit(this.state());
  }
  private allowed(tab: Tab | undefined, raw: string, initiator?: string) {
    if (!/^https?:\/\//i.test(raw)) return false;
    const url = address(raw);
    return (
      !!url &&
      viewable(url) &&
      (!isLocal(url) || (tab?.local === url.origin && (!initiator || initiator === url.origin)))
    );
  }

  private isolate() {
    // No persist: prefix. No BotMeld custom protocol, cookies or preload.
    const isolated = session.fromPartition('botmeld-private-' + this.host.id, { cache: false });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_page, _permission, done) => done(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, done) => done(null));
    isolated.on('will-download', (event, _item, owner) => {
      event.preventDefault();
      const tab = this.tabs.find((t) => t.view?.webContents === owner);
      if (tab) this.notify(tab, 'download');
    });
    isolated.webRequest.onBeforeRequest((details, done) => {
      const main = details.resourceType === 'mainFrame';
      const raw = details.url;
      const asset = !main && /^(?:data:|blob:|about:blank$)/.test(raw);
      const web = !main ? raw.replace(/^ws(s?):/, 'http$1:') : raw;
      // Every new top-level navigation needs a real HTTP(S) URL, including
      // redirects. Opening a local development origin is an explicit choice.
      const tab = this.tabs.find((t) => t.view?.webContents.id === details.webContentsId);
      done({ cancel: !(asset || this.allowed(tab, web, details.initiatorOrigin)) });
    });
    return isolated;
  }

  private create(tab: Tab) {
    const view = new WebContentsView({
      webPreferences: {
        session: (this.partition ??= this.isolate()),
        sandbox: true,
        contextIsolation: true,
        webSecurity: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        plugins: false,
        devTools: false,
        allowRunningInsecureContent: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
        spellcheck: false,
      },
    });
    this.used = true;
    tab.view = view;
    const contents = view.webContents;
    contents.on('before-input-event', (event, input) => {
      if (
        input.type !== 'keyDown' ||
        !(input.control || input.meta) ||
        input.alt ||
        this.active !== tab ||
        !view.getVisible()
      )
        return;
      const key = input.key.toLowerCase();
      if (!['t', 'w', 'l', 'tab'].includes(key)) return;
      event.preventDefault();
      this.host.webContents.focus();
      if (key === 't') this.add();
      if (key === 'w') this.remove(tab);
      if (key === 'tab')
        this.select(
          this.tabs[(this.tabs.indexOf(tab) + (input.shift ? -1 : 1) + this.tabs.length) % this.tabs.length]!,
        );
      if (key === 'l') this.emit({ ...this.state(), focusAddress: true });
    });
    contents.setWindowOpenHandler((details) => {
      // No opener, new browser window, POST replay, or local origin grant.
      if (tab === this.active && view.getVisible()) {
        if (details.postBody || !this.allowed(tab, details.url)) this.notify(tab, 'popup');
        else {
          const url = new URL(details.url);
          queueMicrotask(() => {
            if (this.active === tab && view.getVisible() && this.allowed(tab, url.href))
              this.add(url, details.disposition === 'background-tab');
          });
        }
      }
      return { action: 'deny' };
    });
    contents.on('page-title-updated', () => this.notify(tab, tab.problem));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('login', (event, _response, _auth, done) => {
      event.preventDefault();
      done();
    });
    contents.on('select-client-certificate', (event, _url, _certificates, done) => {
      event.preventDefault();
      // Passing no certificate explicitly rejects a site's client auth request.
      (done as () => void)();
    });
    const guard = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
      if (!event.isMainFrame && event.url === 'about:blank') return;
      if (this.allowed(tab, event.url)) return;
      event.preventDefault();
      if (event.isMainFrame) this.notify(tab, 'blocked');
    };
    contents.on('will-frame-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('did-start-navigation', (event) => {
      if (event.isMainFrame) this.notify(tab);
    });
    const committed = () => {
      if (tab.view !== view) return;
      const raw = contents.getURL();
      if (!this.allowed(tab, raw)) {
        // Never leave an old origin in the address bar if the current URL
        // cannot safely be represented there (for example a huge pushState).
        tab.url = '';
        if (this.active === tab) this.place(undefined);
        this.notify(tab, 'failed');
        return;
      }
      tab.url = raw;
      if (!isLocal(new URL(raw))) tab.local = undefined;
      this.notify(tab);
    };
    contents.on('did-navigate', committed);
    contents.on('did-navigate-in-page', (_event, _url, main) => {
      if (main) committed();
    });
    contents.on('did-stop-loading', () => {
      if (tab.view === view) this.notify(tab, tab.problem);
    });
    contents.on('did-fail-load', (_event, code, _description, raw, main) => {
      if (tab.view !== view || !main || code === -3) return;
      if (this.allowed(tab, raw)) tab.url = raw;
      this.notify(tab, tab.problem ?? 'failed');
    });
    contents.on('render-process-gone', () => {
      if (tab.view === view) this.notify(tab, 'failed');
    });
    contents.on('destroyed', () => {
      if (tab.view === view) this.remove(tab);
    });
    view.setVisible(false);
    contents.setAudioMuted(true);
    this.host.contentView.addChildView(view);
    if (this.active === tab) this.place(this.rect);
    return view;
  }

  private place(rect?: PageRect) {
    if (rect && ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite))
      throw Error('invalid_link');
    this.rect = rect;
    const view = this.active.view;
    if (!view || this.host.isDestroyed()) return;
    const [width, height] = this.host.getContentSize();
    const zoom = this.host.webContents.getZoomFactor();
    const x = Math.ceil((rect?.x ?? 0) * zoom),
      y = Math.ceil((rect?.y ?? 0) * zoom);
    const w = Math.min(width - x, Math.floor((rect?.width ?? 0) * zoom));
    const h = Math.min(height - y, Math.floor((rect?.height ?? 0) * zoom));
    // Keep the native title bar and trusted address controls above the guest.
    const show = !!rect && x >= 0 && y >= 80 && w >= 120 && h >= 48;
    if (show) view.setBounds({ x, y, width: w, height: h });
    if (!show && view.webContents.isFocused()) this.host.webContents.focus();
    view.webContents.setAudioMuted(!show);
    view.setVisible(show);
  }

  private select(tab: Tab) {
    const rect = this.rect;
    this.place();
    this.active = tab;
    this.place(rect);
    this.notify(tab, tab.problem);
    // Focus a fresh address bar in the renderer after it commits the new tab.
  }
  private add(url?: URL, background = false) {
    if (this.tabs.length >= 12) return this.notify(this.active, 'limit');
    const tab: Tab = { id: ++this.serial, url: '' };
    this.tabs.push(tab);
    if (url) this.load(tab, url);
    if (!background) this.select(tab);
  }
  private load(tab: Tab, url: URL) {
    tab.local = isLocal(url) ? url.origin : undefined;
    const target = (tab.view ?? this.create(tab)).webContents;
    if (!target.getURL()) tab.url = url.href;
    void target.loadURL(url.href).catch(() => {
      if (
        tab.view?.webContents === target &&
        !target.isDestroyed() &&
        !target.getURL() &&
        !target.isLoading()
      )
        this.notify(tab, tab.problem ?? 'failed');
    });
    this.notify(tab);
  }
  private dispose(tab: Tab) {
    const view = tab.view;
    if (!view) return;
    tab.view = undefined;
    if (!this.host.isDestroyed()) this.host.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }
  private remove(tab: Tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    if (this.tabs.length === 1) return this.close();
    this.tabs.splice(index, 1);
    this.dispose(tab);
    if (tab === this.active) this.select(this.tabs[Math.min(index, this.tabs.length - 1)]!);
    else this.notify(this.active, this.active.problem);
  }
  close() {
    const previous = this.tabs;
    this.active = { id: ++this.serial, url: '' };
    this.tabs = [this.active];
    for (const tab of previous) this.dispose(tab);
    this.notify(this.active);
    if (!this.partition || !this.used) return;
    this.used = false;
    const partition = this.partition!;
    // Do not reopen a partition until its old site data is gone. Fail closed
    // if the session cleanup could not finish.
    this.cleanup = Promise.all([
      partition.closeAllConnections(),
      partition.clearAuthCache(),
      partition.clearData(),
    ]).then(
      () => true,
      () => false,
    );
  }

  async command(cmd: PageCommand) {
    if (!cmd || typeof cmd !== 'object') throw Error('invalid_link');
    const page = this.active.view?.webContents;
    switch (cmd.action) {
      case 'status':
        break;
      case 'place':
        this.place(cmd.rect);
        break;
      case 'close':
        this.close();
        break;
      case 'new':
        this.add();
        break;
      case 'select':
      case 'remove': {
        const tab = this.tabs.find((t) => t.id === cmd.tab);
        if (!tab) throw Error('invalid_link');
        if (cmd.action === 'select') this.select(tab);
        else this.remove(tab);
        break;
      }
      case 'open':
      case 'go': {
        const url = address(cmd.address);
        if (!url || !viewable(url)) throw Error('invalid_link');
        const tab = this.active;
        if (!(await this.cleanup)) throw Error('browser_cleanup_failed');
        if (tab !== this.active || this.host.isDestroyed()) throw Error('invalid_link');
        if (cmd.action === 'open' && tab.view) this.add(url);
        else this.load(tab, url);
        break;
      }
      case 'stop':
        page?.stop();
        break;
      case 'reload':
        page?.reload();
        break;
      case 'back':
      case 'forward': {
        const history = page?.navigationHistory;
        const offset = cmd.action === 'back' ? -1 : 1;
        if (!history?.canGoToOffset(offset)) break;
        const entry = history.getEntryAtIndex(history.getActiveIndex() + offset);
        const url = address(entry.url);
        if (!url || !viewable(url)) throw Error('invalid_link');
        this.active.local = isLocal(url) ? url.origin : undefined;
        history.goToOffset(offset);
        break;
      }
      default:
        throw Error('invalid_link');
    }
    return this.state();
  }
}
