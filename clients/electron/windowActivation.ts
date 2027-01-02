import type { BrowserWindow } from 'electron';

// Windows asks an inactive window how to handle the first click before
// Chromium sees it. A draggable caption may never emit a DOM mouse event.
const WM_MOUSEACTIVATE = 0x21;
const WM_LBUTTONDOWN = 0x201, WM_NCLBUTTONDOWN = 0xa1;
const HTCLIENT = 1, HTCAPTION = 2;

export function activateOnClick(win: BrowserWindow) {
  const raise = () => {
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isEnabled()) return;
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
  // A child surface can consume WM_MOUSEACTIVATE. Leave the original click
  // intact so a button, text selection or drag still works on the first try.
  win.webContents.on('before-mouse-event', (_, mouse) => {
    if (mouse.type === 'mouseDown' && mouse.button === 'left' && !win.isFocused()) raise();
  });
}
