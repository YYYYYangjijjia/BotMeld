import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { activateOnClick, windowPin } from '../electron/windowActivation.ts';

function fixture() {
  let activate!: (unused: Buffer, param: Buffer) => void;
  let child!: (message: Buffer) => void;
  let caption!: (hit: Buffer) => void;
  let renderer!: (event: object, mouse: { type: string; button: string }) => void;
  const calls: string[] = [];
  const state = { focused: false, visible: true, minimized: false, enabled: true };
  activateOnClick({
    hookWindowMessage(type: number, listener: typeof activate) {
      if (type === 0x210) {
        child = message => listener(message, Buffer.alloc(8));
        return;
      }
      if (type === 0xa1) {
        caption = hit => listener(hit, Buffer.alloc(8));
        return;
      }
      assert.equal(type, 0x21);
      activate = listener;
    },
    webContents: { on(type: string, listener: typeof renderer) {
      assert.equal(type, 'before-mouse-event');
      renderer = listener;
    } },
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isEnabled: () => state.enabled,
    isMinimized: () => state.minimized,
    isFocused: () => state.focused,
    focus() { calls.push('focus'); state.focused = true; },
    moveTop() { calls.push('raise'); },
  } as unknown as BrowserWindow);
  return {
    state, calls,
    native(hit: number, button: number) {
      const p = Buffer.alloc(8);
      p.writeUInt16LE(hit);
      p.writeUInt16LE(button, 2);
      activate(Buffer.alloc(8), p);
    },
    child(message: number) {
      const p = Buffer.alloc(8);
      p.writeUInt16LE(message);
      p.writeUInt16LE(17, 2);
      child(p);
    },
    caption(hit = 2) { caption(Buffer.from([hit, 0])); },
    content(type = 'mouseDown', button = 'left') { renderer({}, { type, button }); },
  };
}

test('one click raises the Windows caption or content without waiting for drag or toggling pin', () => {
  for (const [hit, message] of [[1, 0x201], [2, 0xa1], [2, 0x201]]) {
    const w = fixture();
    w.native(hit, message);
    assert.deepEqual(w.calls, ['focus', 'raise']);
  }
  const w = fixture();
  w.state.focused = true;
  w.native(1, 0x201);
  assert.deepEqual(w.calls, ['raise']);
});

test('renderer fallback raises on click and ignores hover, other buttons, system controls and modal owners', () => {
  const w = fixture();
  w.native(8, 0xa1);
  w.native(9, 0xa1);
  w.native(20, 0xa1);
  w.native(2, 0xa4);
  w.content('mouseMove');
  w.content('mouseDown', 'right');
  w.state.enabled = false;
  w.native(1, 0x201);
  w.content();
  w.state.enabled = true;
  w.state.visible = false;
  w.content();
  w.state.visible = true;
  w.state.minimized = true;
  w.content();
  assert.deepEqual(w.calls, []);
  w.state.minimized = false;
  w.content();
  assert.deepEqual(w.calls, ['focus', 'raise']);
});

test('a covered but focused window receives no activation message on a fresh click', () => {
  const w = fixture();
  w.state.focused = true;
  w.caption(20);
  w.caption();
  w.child(1);
  w.child(0x204);
  w.child(0x201);
  w.content();
  w.state.enabled = false;
  w.child(0x201);
  assert.deepEqual(w.calls, ['raise', 'raise']);
});

test('pin bypasses floating placement, verifies the result and preserves foreground on unpin', () => {
  const calls: string[] = [];
  let top = false, focused = true, reject = false;
  const win = {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    isEnabled: () => true, isFocused: () => focused,
    setAlwaysOnTop(value: boolean, level?: string) {
      calls.push(level ?? String(value));
      if (!reject) top = value && level === 'pop-up-menu';
    },
    isAlwaysOnTop: () => top,
    moveTop() { calls.push('raise'); },
  } as unknown as BrowserWindow;
  assert.equal(windowPin(win, 'read', true), false);
  assert.equal(windowPin(win, true, true), true);
  assert.equal(windowPin(win, true, true), true);
  assert.equal(windowPin(win, false, true), false);
  assert.deepEqual(calls, ['pop-up-menu', 'raise', 'pop-up-menu', 'raise', 'false', 'raise']);
  calls.length = 0;
  focused = false;
  reject = true;
  assert.equal(windowPin(win, true, true), false);
  assert.deepEqual(calls, ['pop-up-menu']);
});
