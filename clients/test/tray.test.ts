import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, NativeImage } from 'electron';
import { windowsTray } from '../electron/tray.ts';
import { setLocale } from '../src/locale.ts';

function profile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bm-tray-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function launch(t: TestContext, dir: string, emptyIcon = false) {
  const icons: Icon[] = [];
  class Icon extends EventEmitter {
    items: { label?: string; click: () => void }[] = [];
    destroyed = false;
    constructor() {
      super();
      icons.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    setToolTip(name: string) {
      assert.equal(name, 'BotMeld');
    }
    setContextMenu(items: Icon['items']) {
      this.items = items;
    }
  }
  const app = Object.assign(new EventEmitter(), {
    getPath: () => dir,
    quit: () => app.emit('before-quit'),
  });
  const autoUpdater = new EventEmitter();
  let visible = true;
  const win = Object.assign(new EventEmitter(), {
    hide: () => {
      visible = false;
    },
  });
  const desktop = { app, autoUpdater, Tray: Icon, Menu: { buildFromTemplate: (items: unknown) => items } };
  const tray = windowsTray(
    desktop as unknown as Parameters<typeof windowsTray>[0],
    () => {
      visible = true;
    },
    () => ({ isEmpty: () => emptyIcon }) as NativeImage,
  );
  tray.attach(win as unknown as BrowserWindow);
  t.after(() => {
    app.emit('will-quit');
    setLocale('zh-CN');
  });
  function close() {
    let prevented = false;
    win.emit('close', {
      preventDefault() {
        prevented = true;
      },
    });
    return prevented;
  }
  return { ...tray, close, icons, app, win, autoUpdater, visible: () => visible };
}

test('Windows close to tray is local, opt-in, reversible and reuses the same window', (t) => {
  const dir = profile(t);
  const first = launch(t, dir);
  first.start();
  assert.equal(first.close(), false);
  assert.equal(first.preference(true), true);
  assert.equal(first.preference(true), true);
  assert.equal(first.icons.length, 1);
  const icon = first.icons[0];
  assert.equal(first.close(), true);
  assert.equal(first.visible(), false);
  icon.emit('click');
  assert.equal(first.visible(), true);
  assert.equal(first.close(), true);
  setLocale('en');
  assert.equal(icon.items[0].label, 'Open BotMeld');
  icon.items[0].click();
  assert.equal(first.visible(), true);
  assert.equal(icon.items[2].label, 'Quit BotMeld');
  icon.items[2].click();
  assert.equal(first.close(), false);
  first.app.emit('will-quit');
  assert.ok(icon.destroyed);
  const second = launch(t, dir);
  second.start();
  assert.equal(second.preference(), true);
  assert.equal(second.preference(false), false);
  assert.ok(second.icons[0].destroyed);
  assert.equal(second.close(), false);
  const third = launch(t, dir);
  third.start();
  assert.equal(third.preference(), false);
});

test('a missing tray icon, an installer restart or Windows shutdown never traps close', (t) => {
  const dir = profile(t);
  const failed = launch(t, dir, true);
  assert.throws(() => failed.preference(true), /tray_unavailable/);
  assert.equal(failed.close(), false);
  for (const event of ['before-quit-for-update', 'session-end']) {
    const w = launch(t, dir);
    w.preference(true);
    (event === 'session-end' ? w.win : w.autoUpdater).emit(event);
    assert.equal(w.close(), false);
  }
});
