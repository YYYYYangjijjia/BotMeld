import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { activateOnClick } from '../electron/windowActivation.ts';

function fixture() {
  let activate!: (unused: Buffer, param: Buffer) => void;
  let renderer!: (event: object, mouse: { type: string; button: string }) => void;
  const calls: string[] = [];
  const state = { focused: false, visible: true, minimized: false, enabled: true };
  activateOnClick({
    hookWindowMessage(type: number, listener: typeof activate) {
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
    content(type = 'mouseDown', button = 'left') { renderer({}, { type, button }); },
  };
}

test('one click raises the Windows caption or content without waiting for drag or toggling pin', () => {
  for (const [hit, message] of [[1, 0x201], [2, 0xa1], [2, 0x201]]) {
    const w = fixture();
    w.native(hit, message);
    w.content();
    assert.deepEqual(w.calls, ['focus', 'raise']);
  }
  const w = fixture();
  w.state.focused = true;
  w.native(1, 0x201);
  assert.deepEqual(w.calls, ['raise']);
});

test('renderer fallback raises once and ignores hover, other buttons, system controls and modal owners', () => {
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
  w.content();
  assert.deepEqual(w.calls, ['focus', 'raise']);
});
