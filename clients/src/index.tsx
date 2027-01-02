import { themeTokens } from './themeTokens.ts';
import { AndroidChoice } from './AndroidChoice.tsx';
import { isMobile } from './platform.ts';
import { alertTarget, isTimerAlert, routineIssue } from './timeline.ts';
import { tr, setLocale, onLocaleChange, locale } from './locale.ts';
import type { PackId } from '../../server/src/visual-format.ts';
import { onVisualChange, visualSnapshot, visualRevision } from './visualStore.ts';
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { PanelLeft, RefreshCw, X } from 'lucide-react';
import { botFor, Client, type Data } from './client.ts';
import { PhoneSurface } from './PhoneSurface.tsx';
import { Context, hasConversationRail, activityLookup, themes, type Sheet, type Theme, useUI } from './context.ts';
import { explain } from './errors.ts';
import { IOSUpdateNotice } from './IOSUpdate.tsx';
import { Connect } from './Connect.tsx';
import { TextChevron, Companions, Icon, Logo } from './shared.tsx';
import { MobileHome, Navigation } from './Navigation.tsx';
import { Conversation } from './Conversation.tsx';
import { PanelScope } from './PanelScope.tsx';
import { usePhonePanel } from './usePhonePanel.ts';
import { usePhoneChat } from './usePhoneChat.ts';
import { PhoneBotRail } from './PhoneBotRail.tsx';
import { usePhoneSwipe } from './usePhoneSwipe.ts';
import { useNavigation } from './useNavigation.ts';
import { MonitorProvider } from './monitorState.tsx';
import { useDirectoryOrder } from './directoryOrder.ts';
import { Sheets } from './Sheets.tsx';
import { nativeTarget } from './native-state.ts';
import { installHints } from './hints.ts';
import { closeLocalSheets, closeSheet, guardSheetSelection } from './sheet.ts';
import { useDevice } from './useDevice.ts';
import { useAmbient } from './Ambient.tsx';
import { TitleBar } from './TitleBar.tsx';
import { useLayout, useVisualViewport } from './layout.tsx';
import './palette.css';
import './app.css';
import './navigation.css';
import './forms.css';
import './chat.css';
import './attachments.css';
import './panels.css';
import './responsive.css';
import './workbench.css';
import './ambient.css';
import './phoneHeader.css';
import './iosSheets.css';
import './native-context.css';
import './titleBar.css';

setLocale(localStorage.getItem('language') === 'en' ? 'en' : 'zh-CN');
function App({ client }: { client: Client }) {
  useVisualViewport();
  useEffect(() => isMobile(client.api.platform.kind) ? guardSheetSelection() : installHints(), [client]);
  useSyncExternalStore(onLocaleChange,locale);
  const data = useSyncExternalStore(client.subscribe, client.snapshot);
  useEffect(() => client.start(), [client]);
  const packs = useSyncExternalStore(onVisualChange, visualSnapshot);
  const [theme, setBase] = useState<Theme>(() => {
    const key = localStorage.getItem('palette');
    return themes.find(([id]) => id === key)?.[0] ?? 'mist';
  });
  // Keep the built-in preference as the offline fallback. A downloaded theme
  // is opt-in and belongs to just this Server on this installation.
  useLayoutEffect(() => localStorage.setItem('palette', theme), [theme]);
  const legacyKey = 'bm:palette:' + data.account?.instanceId;
  const paletteKey = legacyKey + ':device:' + data.account?.deviceId;
  useLayoutEffect(() => {
    const legacy = localStorage.getItem(legacyKey);
    if (!data.account || !legacy) return;
    if (!localStorage.getItem(paletteKey)) localStorage.setItem(paletteKey, legacy);
    localStorage.removeItem(legacyKey);
  }, [legacyKey, paletteKey, data.account]);
  const [selection, select] = useState<{ key: string; id: string }>();
  const selected = useMemo(() => selection?.key === paletteKey ? selection.id : localStorage.getItem(paletteKey) ?? localStorage.getItem(legacyKey),
    [selection, paletteKey, legacyKey]);
  const custom = packs.find(p => p.type === 'theme' && !p.target && p.id === selected);
  const active = custom ?? packs.find(p => p.type === 'theme' && p.target === theme);
  const palette = custom?.id ?? theme;
  const workshop = data.home?.visuals?.workshop;
  const intent = workshop?.selection;
  const appliedKey = legacyKey + ':request:' + data.account?.deviceId;
  const setTheme = (id: Theme | PackId) => {
    // A later manual choice also supersedes an in-flight download.
    if (intent) localStorage.setItem(appliedKey, intent.key);
    const base = themes.find(([key]) => key === id);
    if (base) {
      localStorage.removeItem(paletteKey);
      setBase(base[0]);
    } else localStorage.setItem(paletteKey, id);
    select({ key: paletteKey, id });
  };
  useLayoutEffect(() => {
    if (!intent || localStorage.getItem(appliedKey)===intent.key) return;
    const previous = appliedKey + ':prior';
    const next = intent.theme === 'undo' ? localStorage.getItem(previous) ?? theme : intent.theme;
    if (!themes.some(([id])=>id===next) &&
        (visualRevision!==(workshop?.extended??workshop?.catalog??data.home?.visuals)?.revision ||
          !packs.some(p=>p.type==='theme'&&p.id===next))) return;
    localStorage.setItem(previous,palette);
    setTheme(next as Theme|PackId);
  },[intent,appliedKey,packs,palette,theme,workshop,data.home?.visuals]);
  const [darkChoice, chooseDark] = useState(() => {
    const stored = localStorage.getItem('dark');
    return stored === null ? null : stored === 'true';
  });
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const dark = darkChoice ?? systemDark;
  const setDark = (value: boolean | null) => {
    if (value === null) localStorage.removeItem('dark');
    else localStorage.setItem('dark', String(value));
    chooseDark(value);
  };
  useEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setSystemDark(system.matches);
    sync();
    system.addEventListener('change', sync);
    return () => system.removeEventListener('change', sync);
  }, []);
  const contrast = useMemo(() => matchMedia('(forced-colors: active), (prefers-contrast: more)'), []);
  const [accessible, setAccessible] = useState(contrast.matches);
  useEffect(() => {
    const sync = () => setAccessible(contrast.matches);
    contrast.addEventListener('change', sync);
    return () => contrast.removeEventListener('change', sync);
  }, [contrast]);
  useLayoutEffect(() => {
    const tint = !accessible && active?.type === 'theme' ? active[dark ? 'dark' : 'light'] : undefined;
    const base = custom?.type === 'theme' ? custom.base ?? 'mist' : theme;
    for (const [token, color] of Object.entries(themeTokens(tint))) {
      if (color) document.body.style.setProperty('--bm-' + token, color);
      else document.body.style.removeProperty('--bm-' + token);
    }
    document.body.className = `pal-${base} ${dark ? 'dark' : 'light'}`;
    document.body.toggleAttribute('data-duotone', themes.some(([key, , kind]) => key === base && kind === '撞色'));
    document.body.toggleAttribute('data-custom-theme', !!tint);
    const colors = getComputedStyle(document.body);
    if (isMobile(client.api.platform.kind)) {
      // The keyboard can pan the scroll view before WebKit paints the new viewport.
      const paper = colors.getPropertyValue('--paper').trim();
      document.documentElement.style.backgroundColor = paper;
      const scheme = dark ? 'dark' : 'light';
      document.documentElement.style.colorScheme = scheme;
      // Forcing the resolved system color on UIWindow would freeze prefers-color-scheme.
      client.api.platform.setPageBackground?.(paper, darkChoice === null ? 'system' : scheme);
    }
    window.botmeld?.setCaptionColors?.(
      colors.getPropertyValue('--side').trim(),
      colors.getPropertyValue('--ink').trim(),
    );
  }, [theme, custom, active, dark, darkChoice, client, accessible]);
  if (!data.home) return <Connect data={data} client={client} />;
  return (
    <Workspace
      key={data.account?.deviceId}
      {...{ data, client, home: data.home, theme, palette, setTheme, dark, darkChoice, setDark }}
    />
  );
}
type Props = Pick<ReturnType<typeof useUI>, 'client' | 'home' | 'theme' | 'palette' | 'dark' | 'darkChoice' | 'setTheme' | 'setDark'> & {
  data: Data;
};
function Workspace(props: Props) {
  const { client, data, home } = props;
  useEffect(() => {
    return () => { void client.api.platform.browser?.({ action: 'close' }); };
  }, [client]);
  const members = home.members;
  const current = members.find((m) => m.sessionId === data.selected);
  const project =
    current?.scope.kind === 'project' ? home.projects.find((p) => p.id === current.scope.id) : undefined;
  const bot = current && botFor(current, home);
  const session = home.sessions.find((s) => s.id === data.selected);
  const currentTasks = data.desk?.current ?? data.projectActivity?.current;
  const memberActivity = useMemo(() => activityLookup(members, home.sessions, currentTasks), [members, home.sessions, currentTasks]);
  const [panelDialog, fromPanel] = useState(false);
  const [stack, stackTo] = useState<Sheet[]>([]);
  const [toast, say] = useState('');
  const online = data.status === 'ready';
  const panes = useLayout(!!current);
  const { narrow, phone, toggleLeft } = panes;
  // Keep permissions and writes bound to the actual transport state. Delay
  // only the mobile presentation, including the first catch-up after resume.
  const syncing = !!data.replayPending || !!data.historyPending;
  const waiting = !online || syncing;
  const [showPhoneDisconnect, showDisconnect] = useState(false);
  const showOffline = !online && (!phone || showPhoneDisconnect);
  useEffect(() => {
    if (!phone || !waiting || data.suspended) {
      showDisconnect(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      showDisconnect(false);
      if (!document.hidden) timer = setTimeout(() => showDisconnect(true), 1800);
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [phone, waiting, data.suspended]);
  const [notified, ack] = useState(false);
  const pending = data.issues.filter((i) => i.available && !i.automatic);
  // A peer can finish the open approval while this device is showing it.
  // Leave history and in-progress free text answers alone.
  useEffect(() => {
    if (data.status !== 'ready') return;
    stackTo((pages) => {
      const remaining = pages.filter(page => {
        if (page.kind !== 'issue' || page.issue.phase !== 'open' || page.issue.request.kind !== 'approval')
          return true;
        return data.issues.some(i => i.requestId === page.issue.requestId && i.available && !i.automatic &&
          i.revision === page.issue.revision);
      });
      return remaining.length === pages.length ? pages : remaining;
    });
  }, [data.issues, data.status]);
  const api = client.api;
  const ambient = useAmbient(phone || api.platform.kind === 'windows', say, panes.workspace, panes.expanded || !!panes.drawer);
  const desktop = !!api.platform.windowPin && !phone;
  const directory = useDirectoryOrder(api.platform.windowPin && data.account
    ? 'directory:' + data.account.instanceId + ':' + data.account.deviceId : undefined, say);
  const [petSize, setPetSize] = useState(() => {
    const v = Number(localStorage.getItem('botmeld.pocketSize'));
    return v === 26 || v === 30 ? v : 22;
  });
  const [petTilt, setPetTilt] = useState(() => localStorage.getItem('botmeld.pocketTilt') !== 'false');
  const [petEnabled, setPetEnabled] = useState(() => localStorage.getItem('botmeld.titlePet') !== 'false');
  // A delayed capture or response must not reopen a dismissed sheet or
  // replace a different page. Keep the same live modal and focus trap.
  const changeSheet = (next: Sheet[]) => {
    const change = () => stackTo(prior => prior.at(-1) === stack.at(-1) ? next : prior);
    if (!desktop || !next.length || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return change();
    const transition = document.startViewTransition({ types: ['sheet'], update: () => flushSync(change) });
    // Resizing during capture invalidates Chromium's snapshots. Don't keep
    // input frozen waiting for an animation if the renderer falls behind.
    const skip = () => transition.skipTransition();
    window.addEventListener('resize', skip, { once: true });
    const deadline = window.setTimeout(skip, 350);
    void transition.ready.catch(error => {
      if (!['AbortError', 'InvalidStateError', 'TimeoutError'].includes(error.name)) throw error;
      // Losing the snapshots is recoverable. A failed page update is not.
      return transition.updateCallbackDone;
    }).finally(() => {
      window.clearTimeout(deadline);
      window.removeEventListener('resize', skip);
    });
  };
  const open = (s: Sheet, scoped = false) => {
    // Native sessions bind their own project and turn. Keep this modal
    // mounted when a window resize collapses or restores the inspector.
    if (!stack.length) fromPanel(scoped && s.kind !== 'native');
    say('');
    if (desktop && stack.length) changeSheet([...stack, s]);
    else stackTo(prior => [...prior, s]);
  };
  const dismiss = (leave: () => void) => {
    const page = stack.at(-1);
    const guard = page?.kind === 'protectedServices' && page.controls.current;
    if (guard) guard.leave(leave);
    else leave();
  };
  const close = () => dismiss(() => stackTo([]));
  // Another device can delete the source while an editor, confirmation
  // or transfer sheet is open. Discard the entire dependent stack.
  useEffect(() => {
    stackTo((pages) => {
      const gone = pages.findIndex(
        (p) =>
          ((p.kind === 'quick' || p.kind === 'quickRename' || p.kind === 'handoff') &&
            !members.some((m) => m.quick && m.sessionId === p.sessionId)) ||
          ((p.kind === 'project' || p.kind === 'repositories' || p.kind === 'newBot') &&
            !!p.project && !home.projects.some((entry) => entry.id === p.project?.id)),
      );
      return gone < 0 ? pages : pages.slice(0, gone);
    });
  }, [members, home.projects]);
  const back = () => dismiss(() => changeSheet(stack.slice(0, -1)));
  const { route, setRoute, bindings, toggleRight, atHome, tabs, selectPage, returnsHome, view } = useNavigation(
    client,
    home,
    current,
    panes,
    close,
    say,
  );
  const onHome = phone && atHome;
  const preview = home.visuals?.workshop?.preview;
  useEffect(() => {
    if(!preview || preview.sessionId!==current?.sessionId || !online || onHome ||
        stack.length || panes.drawer || data.suspended || data.replayPending) return;
    const seen='bm:preview:'+data.account?.instanceId+':'+data.account?.deviceId;
    if(localStorage.getItem(seen)===preview.key) return;
    const show=()=>{
      if(document.hidden || document.activeElement?.matches('textarea:not(:placeholder-shown),input,[contenteditable=true]:not(:empty)')) return;
      localStorage.setItem(seen,preview.key);
      stackTo(pages=>pages.length ? pages : [{kind:'visualWorkshop',sessionId:preview.sessionId}]);
    };
    const timer=setTimeout(show,180);
    document.addEventListener('focusout',show);
    document.addEventListener('visibilitychange',show);
    return ()=>{ clearTimeout(timer);document.removeEventListener('focusout',show);document.removeEventListener('visibilitychange',show) };
  },[preview?.key,current?.sessionId,online,onHome,stack.length,panes.drawer,data.suspended,data.replayPending,data.account]);
  useLayoutEffect(() => {
    if (isMobile(api.platform.kind)) closeLocalSheets();
  }, [onHome, panes.drawer, data.selected]);
  const panelOpen = phone && panes.drawer === 'right';
  const panelBack = usePhonePanel(panes.workspace, route, panelOpen, setRoute, bindings.navigateBack);
  const phoneView = phone ? (onHome ? 'home' : 'chat') : undefined;
  const railBot = phone && !onHome && current && hasConversationRail(home, current) ? current : undefined;
  const { rail, openRail, closeRail, chatBack } = usePhoneChat(panes.workspace, phoneView, !stack.length && !panes.drawer,
    data.selected, returnsHome, bindings.navigateBack, !!railBot);
  const { handlers: swipe, overview } = usePhoneSwipe(
    panes.workspace,
    onHome && !stack.length && panes.drawer !== 'right' ? tabs : undefined,
    panes.drawer === 'left', selectPage, toggleLeft,
  );
  useDevice(client,data,!onHome&&!stack.length&&!panes.drawer&&!panes.expanded&&!rail);
  const tasks = [...(data.desk?.current ?? []), ...(data.desk?.history ?? [])];
  const ui = {
    ...props,
    phone, onHome,
    directory: desktop ? directory : undefined,
    ambient,
    titlePet: api.platform.windowPin || phone ? {
      pocket: phone ? {
        size:petSize, tilt:petTilt,
        change(size:number,tilt:boolean){
          setPetSize(size);setPetTilt(tilt);
          try {
            localStorage.setItem('botmeld.pocketSize', String(size));
            localStorage.setItem('botmeld.pocketTilt', String(tilt));
          } catch { say(tr('无法保存顶栏偏好，本次更改仅在当前窗口生效。')); }
        },
      } : undefined,
      enabled: petEnabled,
      set(value: boolean) {
        setPetEnabled(value);
        try { localStorage.setItem('botmeld.titlePet', String(value)); }
        catch { say(tr('无法保存顶栏偏好，本次更改仅在当前窗口生效。')); }
      },
    } : undefined,
    api,
    members,
    memberActivity,
    current,
    project,
    bot,
    session,
    ...bindings,
    navigateBack: chatBack,
    openRail,
    open,
    replaceSheet: (s: Sheet) => changeSheet([s]),
    close,
    back,
    online: online && !data.suspended,
    showOffline,
    pending,
    tasks,
    say,
    notifyError: (e: unknown) => say(explain(e)),
  };
  const warning = data.warning || toast;
  useEffect(() => {
    if (warning) {
      const id = setTimeout(
        () => {
          client.warn();
          say('');
        },
        data.warning ? 4500 : 2400,
      );
      return () => clearTimeout(id);
    }
  }, [warning, client]);
  useEffect(() => {
    if (!data.openItem || !data.refresh) return;
    // The native notification only carries an opaque inbox ID. Resolve it
    // against fresh authorizations and revisions, never a cached action.
    const item = data.inbox.find((i) => i.id === data.openItem && !i.closed);
    const member = members.find((m) => m.sessionId === item?.sessionId);
    const request = pending.find((i) => i.requestId === item?.requestId);
    client.handled();
    const native = nativeTarget(item);
    if (item?.kind==='device'||data.openItem.startsWith('operation:'))return open({kind:'devices'});
    if (!item || (!member && !item.monitorId && !native) || (item.requestId && !request)) {
      open({ kind: 'inbox' });
      return;
    }
    if (!item.readAt) {
      void client.markInbox([item]).catch(client.warn);
    }
    if (native) open({ kind: 'native', ...native });
    else if (item.monitorId) open({ kind: 'monitorDetail', id: item.monitorId });
    else if (request) open({ kind: 'issue', issue: request });
    else if (item.kind === 'quota') open({ kind: 'engine' });
    else if (item.taskId && member?.role === 'bot')
      open({ kind: 'task', taskId: item.taskId, botId: member.id });
    else if (member && routineIssue(item)) open({ kind:'routines', member });
    else if (data.home?.timelineReminders && isTimerAlert(item)) bindings.jump(item.sessionId, alertTarget(item));
    else if (item.messageId) bindings.jump(item.sessionId, item.messageId);
    else bindings.go(item.sessionId);
  }, [client, data.openItem, data.refresh]);
  useEffect(() => {
    if (online && !notified) {
      ack(true);
      void client.inspect().catch(() => {
        /* The engine sheet shows the exact error and retry action. */
      });
    }
  }, [online, notified, client]);
  const handleBack = () => {
    if (api.platform.kind === 'android') {
      if (!window.dispatchEvent(new Event('botmeldBack', { cancelable: true }))) return true;
      const local = document.querySelector<HTMLDialogElement>('dialog[data-local][open]');
      if (local) {
        closeSheet(local);
        return true;
      }
    }
    if (stack.length) {
      back();
      return true;
    }
    if (panelOpen) {
      panelBack();
      return true;
    }
    if (panes.drawer || panes.expanded) {
      panes.read();
      return true;
    }
    if (rail || panes.workspace.current?.hasAttribute('data-rail-drag')) {
      closeRail();
      return true;
    }
    if (bindings.answer && !onHome) {
      bindings.reply();
      return true;
    }
    if (phone && !onHome) {
      chatBack();
      return true;
    }
    return false;
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || stack.length) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape' && handleBack()) e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (k === 'k') {
          e.preventDefault();
          open({ kind: 'search' });
        }
        if (k === 'n') {
          e.preventDefault();
          open({ kind: 'create' });
        }
        if (k === 'b') {
          e.preventDefault();
          toggleLeft();
        }
        if (k === 'i') {
          e.preventDefault();
          open({ kind: 'inbox' });
        }
      }
    };
    document.addEventListener('keydown', key);
    const off = api.platform.onBack?.(handleBack);
    return () => {
      off?.();
      document.removeEventListener('keydown', key);
    };
  });
  const snack = warning ? (
    <button
      type="button"
      className="toast"
      role="status"
      onClick={() => {
        client.warn();
        say('');
      }}
    >
      {warning}
      <X size={14} />
    </button>
  ) : data.submitting ? (
    <span className="toast clip" role="status" style={{pointerEvents:'none', position:'absolute', transform:'translateX(-50%)'}}>
      {data.submitting}
    </span>
  ) : null;
  const dialog = stack.length ? <Sheets stack={stack} snack={snack} /> : null;
  const localDialog = panelDialog && !!route && panes.right;
  const half = phone && route?.kind === 'bot' && !route.full;
  const hide = phone ? panelBack : panes.toggleRight;
  const chatBanner = !desktop && phone && current && !onHome && !panes.drawer && !panes.expanded && !rail;
  const banner = (
    <>
      {online && home.maintenance && (
        <div role="status" className="network">{tr('服务器正在准备升级，消息会保留，恢复后自动投递。')}</div>
      )}
      {phone && online && syncing && showPhoneDisconnect && (
        <div role="status" className="network">{data.replayPending ? tr('正在同步') : tr('正在同步会话…')}</div>
      )}
      {showOffline && (
        <div role="status" className="network">
          {phone ? tr('连接异常，正在尝试重连…') : data.problem ?? tr('正在重新连接…')}
          <span>{tr("普通私聊可暂存，恢复后自动发送")}</span>
          {window.botmeld?.switchTransport && <button className="link" onClick={() => open({kind:'devices'})}>{tr('切换连接')}</button>}
          <button className="link" onClick={() => void client.connect()}>
            <RefreshCw size={13} /> {tr("重连")}
          </button>
        </div>
      )}
    </>
  );
  return (
    <Context value={ui}><MonitorProvider>
      <div className="shell" data-caption={desktop || undefined}>
        {!desktop && !chatBanner && banner}
        <div
          {...(onHome ? swipe : {})}
          ref={panes.workspace}
          className={panes.classes + (half ? ' half-work' : '')}
          style={panes.style}
          data-phone-view={phoneView}
          data-phone-panel={panelOpen || undefined}
          data-bot-rail={rail}
          data-ambient={ambient?.mode}
        >
          {desktop && <TitleBar collapsed={!panes.left} toggleLeft={toggleLeft} />}
          {desktop && banner}
          {phone && (
            <div className="home-layer" inert={!onHome || !!panes.drawer}>
              <PhoneSurface ui={ui} covered={!onHome && !!rail}>
                <MobileHome tabs={tabs} selectPage={selectPage} overview={overview} active={onHome} petPaused={!!stack.length || !!panes.drawer || panes.expanded} />
              </PhoneSurface>
              <span className="chat-shade" aria-hidden="true" />
            </div>
          )}
          {(panes.drawer || onHome) && (
            <button
              inert={!panes.drawer}
              type="button"
              aria-label={tr("收起菜单")}
              className="scrim"
              onClick={panes.drawer === 'right' && phone ? hide : panes.read}
            />
          )}
          <nav aria-label={tr("会话")} className="left" inert={!panes.left} aria-hidden={!panes.left}>
            <div className="nav-content">
              <Navigation caption={desktop} close={panes.read} collapse={ambient && !phone ? toggleLeft : undefined} />
            </div>
          </nav>
          {panes.separator('left')}
          <main className="stage" inert={onHome || !!panes.drawer || panes.expanded || rail === 'open'}>
            <div className="stage-content">
              {current ? <Conversation {...{ toggleLeft, toggleRight }} panelOpen={panes.right}
                covered={!!rail && !showOffline && !home.maintenance && !showPhoneDisconnect}
                banner={chatBanner && banner} /> : <Fresh start={toggleLeft} />}
            </div>
          </main>
          {railBot && <PhoneBotRail key={railBot.id} bot={railBot} state={rail} close={closeRail} view={view} />}
          {panes.separator('right')}
          <aside id="work-panel" className="right" aria-label={tr("工作台侧栏")} inert={!panes.right}>
            <div className="panel-content" ref={panes.panelContent}>
              {route && (
                <PanelScope
                  {...{ route, setRoute, narrow, phone, hide }}
                  visible={panes.right}
                  open={(s) => open(s, true)}
                  expanded={panes.expanded}
                  expand={panes.maximize}
                >
                  {localDialog && dialog}
                </PanelScope>
              )}
            </div>
          </aside>
        </div>
      </div>
      {stack.length ? !localDialog && dialog : snack}
    </MonitorProvider></Context>
  );
}
function Fresh({ start }: { start: () => void }) {
  const { open, data } = useUI();
  return (
    <div className="fresh">
      <Icon label={tr("切换导航")} icon={PanelLeft} className="open-nav" onClick={start} />
      <Companions />
      <h1>{data.selected ? tr('正在打开对话…') : tr('从哪儿开始？')}</h1>
      {!data.selected && (
        <>
          <p>{tr("和一个常驻助手聊聊，或让一支团队持续跟进项目。")}</p>
          <div className="row">
            <button className="primary" onClick={() => open({ kind: 'newBot', starter:true })}>
              {tr("创建全局助手")}
              <TextChevron size={15} />
            </button>
            <button className="secondary" onClick={() => open({ kind: 'newProject' })}>
              {tr("新建项目")}
            </button>
          </div>
          <button className="link" onClick={() => open({kind:'create'})}>{tr('简短的问答可以直接开始独立对话。')}</button>
        </>
      )}
    </div>
  );
}
const root = createRoot(document.getElementById('root')!);
const host=(window as Window & {Capacitor?:{getPlatform():string}}).Capacitor?.getPlatform();
document.documentElement.dataset.platform=window.botmeld?.kind??host??'web';
if (window.botmeld) root.render(<><App client={new Client(window.botmeld)} />
  {window.botmeld.kind === 'android' && <AndroidChoice />}</>);
else if (host === 'ios' || host === 'android') {
  void import('./mobile.ts').then(({mobilePlatform})=>{
    window.botmeld = mobilePlatform(undefined, host);
    root.render(<><App client={new Client(window.botmeld)} />{host === 'ios' ? <IOSUpdateNotice platform={window.botmeld} /> : <AndroidChoice />}</>);
  }).catch(()=>root.render(<main className="welcome">{tr('设备连接需要更新')}</main>));
}
else
  root.render(
    <main className="welcome">
      <div className="connect">
        <Logo />
        <h1>{tr("请从 BotMeld 客户端打开")}</h1>
        <p>{tr("此页面需要使用设备端的安全连接。")}</p>
      </div>
    </main>,
  );
