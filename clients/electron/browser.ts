import { session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import {
  address,
  isLocal,
  viewable,
  type PageCommand,
  type PageRect,
  type PageState,
} from '../src/browser.ts';

// Own exactly one private tab per desktop window. Mounting another work panel
// only detaches the view. Closing the tab ends its session.
export class Browser {
  private host: BrowserWindow;
  private emit: (page: PageState) => void;
  private partition?: Session;
  private view?: WebContentsView;
  private rect?: PageRect;
  private local?: string;
  private cleanup = Promise.resolve(true);
  private generation = 0;
  private revision = 0;
  private url = '';
  private problem?: PageState['problem'];

  constructor(window: BrowserWindow, emit: (page: PageState) => void) {
    this.host = window;
    this.emit = emit;
    const close = () => this.close();
    window.webContents.on('did-start-navigation', close);
    window.webContents.on('render-process-gone', close);
    window.once('closed', close);
  }

  private state(): PageState {
    const page = this.view?.webContents;
    return {
      revision: this.revision,
      url: this.url,
      problem: this.problem,
      loading: !!page?.isLoadingMainFrame(),
      back: !!page?.navigationHistory.canGoBack(),
      forward: !!page?.navigationHistory.canGoForward(),
    };
  }

  private notify(problem?: PageState['problem']) {
    this.problem = problem;
    this.revision++;
    this.emit(this.state());
  }

  private allowed(raw: string, initiator?: string) {
    if (!/^https?:\/\//i.test(raw)) return false;
    const url = address(raw);
    return (
      !!url &&
      viewable(url) &&
      (!isLocal(url) || (this.local === url.origin && (!initiator || initiator === url.origin)))
    );
  }

  private isolate() {
    // No persist: prefix. No BotMeld custom protocol, cookies or preload.
    const isolated = session.fromPartition('botmeld-private-' + this.host.id, { cache: false });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_page, _permission, done) => done(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, done) => done(null));
    isolated.on('will-download', (event) => {
      event.preventDefault();
      if (this.view) this.notify('download');
    });
    isolated.webRequest.onBeforeRequest((details, done) => {
      const main = details.resourceType === 'mainFrame';
      const raw = details.url;
      const asset = !main && /^(?:data:|blob:|about:blank$)/.test(raw);
      const web = !main ? raw.replace(/^ws(s?):/, 'http$1:') : raw;
      // Every new top-level navigation needs a real HTTP(S) URL, including
      // redirects. Opening a local development origin is an explicit choice.
      done({ cancel: !this.view || !(asset || this.allowed(web, details.initiatorOrigin)) });
    });
    return isolated;
  }

  private create() {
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
    this.view = view;
    const contents = view.webContents;
    contents.on('before-input-event', (event, input) => {
      if (
        input.type !== 'keyDown' ||
        !(input.control || input.meta) ||
        input.alt ||
        input.key.toLowerCase() !== 'l'
      )
        return;
      event.preventDefault();
      if (view !== this.view || !view.getVisible()) return;
      this.host.webContents.focus();
      this.emit({ ...this.state(), focusAddress: true });
    });
    contents.setWindowOpenHandler(() => {
      if (view === this.view) this.notify('popup');
      return { action: 'deny' };
    });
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
      if (this.allowed(event.url)) return;
      event.preventDefault();
      if (view === this.view && event.isMainFrame) this.notify('blocked');
    };
    contents.on('will-frame-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('did-start-navigation', (event) => {
      if (view === this.view && event.isMainFrame) this.notify();
    });
    const committed = () => {
      if (this.view !== view) return;
      const raw = contents.getURL();
      if (!this.allowed(raw)) {
        // Never leave an old origin in the address bar if the current URL
        // cannot safely be represented there (for example a huge pushState).
        this.url = '';
        this.place(undefined);
        this.notify('failed');
        return;
      }
      this.url = raw;
      if (!isLocal(new URL(raw))) this.local = undefined;
      this.notify();
    };
    contents.on('did-navigate', committed);
    contents.on('did-navigate-in-page', (_event, _url, main) => {
      if (main) committed();
    });
    contents.on('did-stop-loading', () => {
      if (this.view === view) this.notify(this.problem);
    });
    contents.on('did-fail-load', (_event, code, _description, raw, main) => {
      if (this.view !== view || !main || code === -3) return;
      if (this.allowed(raw)) this.url = raw;
      this.notify(this.problem ?? 'failed');
    });
    contents.on('render-process-gone', () => {
      if (this.view === view) this.notify('failed');
    });
    contents.on('destroyed', () => {
      if (this.view === view) {
        this.close();
        this.notify('failed');
      }
    });
    view.setVisible(false);
    this.host.contentView.addChildView(view);
    this.place(this.rect);
    return view;
  }

  private place(rect?: PageRect) {
    if (rect && ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite))
      throw Error('invalid_link');
    this.rect = rect;
    const view = this.view;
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

  close() {
    const view = this.view;
    this.generation++;
    this.view = undefined;
    this.rect = undefined;
    this.local = undefined;
    this.problem = undefined;
    this.url = '';
    if (!view) return;
    if (!this.host.isDestroyed()) this.host.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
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
    this.notify();
  }

  async command(cmd: PageCommand) {
    if (!cmd || typeof cmd !== 'object') throw Error('invalid_link');
    const page = this.view?.webContents;
    switch (cmd.action) {
      case 'status':
        break;
      case 'place':
        this.place(cmd.rect);
        break;
      case 'close':
        this.close();
        break;
      case 'go': {
        const url = address(cmd.address);
        if (!url || !viewable(url)) throw Error('invalid_link');
        const generation = this.generation;
        if (!(await this.cleanup)) throw Error('browser_cleanup_failed');
        if (generation !== this.generation || this.host.isDestroyed()) throw Error('invalid_link');
        this.local = isLocal(url) ? url.origin : undefined;
        const target = (this.view ?? this.create()).webContents;
        if (!target.getURL()) this.url = url.href;
        // The load events above also cover link clicks, history and redirects.
        // Never return website exceptions or document content over IPC.
        void target.loadURL(url.href).catch(() => {
          if (this.view?.webContents === target && !target.getURL() && !target.isLoading())
            this.notify(this.problem ?? 'failed');
        });
        this.notify();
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
        this.local = isLocal(url) ? url.origin : undefined;
        history.goToOffset(offset);
        break;
      }
      default:
        throw Error('invalid_link');
    }
    return this.state();
  }
}
