import type { BrowserWindow } from 'electron';

// Windows asks an inactive window how to handle the first click before
// Chromium sees it. A draggable caption may never emit a DOM mouse event.
const WM_MOUSEACTIVATE = 0x21, WM_PARENTNOTIFY = 0x210;
const WM_LBUTTONDOWN = 0x201, WM_NCLBUTTONDOWN = 0xa1;
const HTCLIENT = 1, HTCAPTION = 2;

function interactive(win: BrowserWindow) {
  return !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isEnabled();
}

export function windowPin(win: BrowserWindow, target: 'read' | boolean, windows = process.platform === 'win32') {
  if (typeof target === 'boolean' && interactive(win)) {
    // Electron's default floating level restacks behind Shell_TrayWnd. If
    // that HWND is below normal windows this can undo the pin itself.
    if (windows && target) win.setAlwaysOnTop(true, 'pop-up-menu');
    else win.setAlwaysOnTop(target);
    // Keep an active window above its ordinary peers when unpinning too.
    if (windows && win.isFocused()) win.moveTop();
  }
  return win.isAlwaysOnTop();
}

export function activateOnClick(win: BrowserWindow) {
  const raise = () => {
    if (!interactive(win)) return;
    // Focus and z-order can disagree. Do not toggle the user's always-on-top
    // preference or queue a delayed raise after they switch away.
    if (!win.isFocused()) win.focus();
    win.moveTop();
  };
  win.hookWindowMessage(WM_MOUSEACTIVATE, (_, param) => {
    const hit = param.readUInt16LE(0);
    const button = param.readUInt16LE(2);
    if ((hit === HTCLIENT || hit === HTCAPTION) && (button === WM_LBUTTONDOWN || button === WM_NCLBUTTONDOWN))
      raise();
  });
  // An already active window can still be behind another HWND. In that
  // case Windows skips WM_MOUSEACTIVATE. Cover both hit regions without
  // eating the native click or raising on hover, drag or background work.
  win.hookWindowMessage(WM_NCLBUTTONDOWN, hit => {
    if (hit.readUInt16LE(0) === HTCAPTION) raise();
  });
  // Chromium's child HWND gets the click on an app-region:drag strip.
  // Its parent may receive only WM_PARENTNOTIFY, even on the caption.
  win.hookWindowMessage(WM_PARENTNOTIFY, event => {
    if (event.readUInt16LE(0) === WM_LBUTTONDOWN) raise();
  });
  win.webContents.on('before-mouse-event', (_, mouse) => {
    if (mouse.type === 'mouseDown' && mouse.button === 'left' && !win.isFocused()) raise();
  });
}
