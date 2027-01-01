import { contextBridge, ipcRenderer } from 'electron';
import type { Platform, Frame, UpdateStatus } from '../src/platform.ts';
import type { PageState } from '../src/browser.ts';

const platform: Platform = {
  kind:'windows',
  windowPin: action => ipcRenderer.invoke('bm:window-pin', action),
  onWindowPin: fn => {
    const listener = (_: unknown, value: boolean) => fn(value);
    ipcRenderer.on('bm:window-pin-changed', listener);
    return () => ipcRenderer.removeListener('bm:window-pin-changed', listener);
  },
  ...(process.platform === 'win32' && {
    closeToTray: (enabled?: boolean) => ipcRenderer.invoke('bm:close-to-tray', enabled),
  }),
  notificationPermission:()=>ipcRenderer.invoke('bm:permission'),
  dismiss:item=>{void ipcRenderer.invoke('bm:dismiss',item)},
  voice: frame=>ipcRenderer.invoke('bm:voice',frame),
  speechKey: command=>ipcRenderer.invoke('bm:speech-key',command),
  setLocale: (language) => ipcRenderer.send('bm:locale', language),
  setCaptionColors: (background, symbols) => ipcRenderer.send('bm:caption', background, symbols),
  sshProfile: () => ipcRenderer.invoke('bm:ssh-profile'),
  update: (command) => ipcRenderer.invoke('bm:update', command),
  onUpdate: (fn) => {
    const listener = (_: unknown, state: UpdateStatus) => fn(state);
    ipcRenderer.on('bm:update-status', listener);
    return () => ipcRenderer.removeListener('bm:update-status', listener);
  },
  transports: () => ipcRenderer.invoke('bm:transports'),
  switchTransport: (target) => ipcRenderer.invoke('bm:switch-transport', target),
  restore: () => ipcRenderer.invoke('bm:restore'),
  pair: (data) => ipcRenderer.invoke('bm:pair', data),
  forget: () => ipcRenderer.invoke('bm:forget'),
  call: (route, params) => ipcRenderer.invoke('bm:call', route, params),
  watch: (key, cursor, session) => ipcRenderer.invoke('bm:watch', key, cursor, session),
  unwatch: () => {
    void ipcRenderer.invoke('bm:unwatch');
  },
  subscribe: (fn) => {
    const listener = (_: unknown, f: Frame) => fn(f);
    ipcRenderer.on('bm:frame', listener);
    return () => ipcRenderer.removeListener('bm:frame', listener);
  },
  readDrafts: () => ipcRenderer.invoke('bm:readDrafts'),
  saveDrafts: (deviceId, value) => ipcRenderer.invoke('bm:saveDrafts', deviceId, value),
  copyImage: (png) => ipcRenderer.invoke('bm:copyImage', png),
  copyText: (text) => ipcRenderer.invoke('bm:copyText', text),
  previewCache: command => ipcRenderer.invoke('bm:previewCache', command),
  historyCache: (command, deviceId, instanceId) => ipcRenderer.invoke('bm:historyCache', command, deviceId, instanceId),
  saveFile: (name, bytes) => ipcRenderer.invoke('bm:saveFile', name, bytes),
  notify: (item, title, body) => ipcRenderer.invoke('bm:notify', item, title, body),
  testNotification: () => ipcRenderer.invoke('bm:testNotification'),
  external: (url) => ipcRenderer.invoke('bm:external', url),
  browser: (command) => ipcRenderer.invoke('bm:browser', command),
  onBrowser: (fn) => {
    const listener = (_: unknown, page: PageState) => fn(page);
    ipcRenderer.on('bm:browser-state', listener);
    return () => ipcRenderer.removeListener('bm:browser-state', listener);
  },
};
contextBridge.exposeInMainWorld('botmeld', platform);
