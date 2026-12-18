export type SpeechStatus = {
  configured: boolean;
  enabled: boolean;
  hotwords: string[];
  projectWords?: string[];
  includeFilenames?: boolean;
  revision: string;
  source: 'none' | 'env' | 'file';
  manage: boolean;
  delay: 'medium' | 'high';
  useHotwords: boolean;
};
export type VoiceInput =
  | { action: 'open'; id: string; hotwords: string[]; projectHotwords: string[]; useHotwords: boolean }
  | { action: 'audio'; id: string; bytes: Uint8Array }
  | { action: 'pause' | 'resume' | 'finish' | 'cancel'; id: string };
export type VoiceOutput = { id: string } & (
  | { kind: 'ready' }
  | { kind: 'partial' | 'final'; text: string }
  | { kind: 'error'; error: string }
);
export type DictationOptions = {
  shortcut: string;
  mode: 'hold' | 'toggle';
  autoSend: boolean;
  consent: boolean;
};
export const initialVoice: DictationOptions = {
  shortcut: 'Ctrl+Shift+M',
  mode: 'hold',
  autoSend: false,
  consent: false,
};
const prefKey = (device: string) => 'voice:' + device;
export function voiceSettings(device: string): DictationOptions {
  try {
    const row = JSON.parse(localStorage.getItem(prefKey(device)) ?? 'null');
    if (row && typeof row.shortcut === 'string')
      return {
        shortcut: row.shortcut,
        mode: row.mode === 'toggle' ? 'toggle' : 'hold',
        autoSend: row.autoSend === true,
        consent: row.consent === true,
      };
  } catch {}
  return { ...initialVoice };
}
export function setVoiceSettings(device: string, settings: DictationOptions) {
  localStorage.setItem(prefKey(device), JSON.stringify(settings));
}
type Key = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>;
export function chord(e: Key) {
  const key = e.code.replace(/^(Key|Digit)/, '');
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key)) return '';
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', key]
    .filter(Boolean)
    .join('+');
}
export function availableChord(e: Key) {
  const key = chord(e);
  if (!key || e.metaKey || (e.altKey && e.ctrlKey)) return false;
  if (['F1', 'F5', 'F10', 'F11', 'F12', 'Alt+F4', 'Alt+Space', 'Ctrl+Space'].includes(key)) return false;
  if (e.ctrlKey && ['KeyB', 'KeyI', 'KeyK', 'KeyN', 'KeyR', 'KeyW', 'KeyQ'].includes(e.code)) return false;
  if (e.ctrlKey && !e.shiftKey && /^(Key[ACFVXYZSTOUPL]|Digit)/.test(e.code)) return false;
  return e.ctrlKey || e.altKey || /^F\d+$/.test(e.code);
}
export function keywords(items: string[]) {
  const words = new Map<string, string>();
  for (const raw of items) {
    const word = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const key = word.toLowerCase();
    if (word && !/[\\/\p{C}]/u.test(word) && Array.from(word).length <= 32 && !words.has(key))
      words.set(key, word);
  }
  return [...words.values()];
}
export function insertVoice(text: string, from: number, to: number, transcript: string) {
  return text.slice(0, from) + transcript + text.slice(to);
}
