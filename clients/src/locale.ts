import { english } from './english.ts';

export type Locale = 'zh-CN' | 'en';
export type Label = keyof typeof english;
const listeners = new Set<() => void>();
let current: Locale = 'zh-CN';
export const locale = () => current;
export function onLocaleChange(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

// Also used by Electron dialogs. Never translate server content by inspecting
// the DOM or applying substitutions to user input.
export function setLocale(next: Locale) {
  if (next !== 'zh-CN' && next !== 'en') return;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
    window.botmeld?.setLocale?.(next);
  }
  if (current === next) return;
  current = next;
  for (const notify of listeners) notify();
}
export function tr(key: Label, ...values: unknown[]): string {
  const copy = current === 'en' ? english[key] : key;
  if (!values.length) return copy;
  return copy.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
}

// Status maps are defined at module scope and read in many components.
// Evaluate labels at access time so language changes don't require a reload.
export function translated<T extends Record<string, Label | ''>>(source: T) {
  const result = {} as { [K in keyof T]: string };
  for (const key of Object.keys(source)) {
    const text = source[key];
    Object.defineProperty(result, key, { enumerable: true, get: () => (text ? tr(text) : '') });
  }
  return result;
}
