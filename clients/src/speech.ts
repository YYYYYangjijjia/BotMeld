export type { SpeechStatus } from '../../server/src/speech/settings.ts';
export type VoiceRoute = 'synced' | 'local' | 'relay';
export type SpeechKeyCommand = { deviceId: string } & (
  | { op: 'has' | 'clear' | 'forget' }
  | { op: 'save'; apiKey: string }
  | { op: 'sync' | 'hasSynced'; revision: string }
);
export function voiceRoute(requested: VoiceRoute | undefined,
    status: { manage: boolean; syncAvailable?: boolean }, native: boolean): VoiceRoute {
  if (!native || requested === 'relay') return 'relay';
  if (requested === 'local') return 'local';
  return status.manage && status.syncAvailable ? 'synced' : 'relay';
}
export type VoiceInput =
  | { action: 'open'; id: string; route?: VoiceRoute; hints?: { delay: 'medium' | 'high'; keywords: string[] }; hotwords: string[]; projectHotwords: string[]; useHotwords: boolean }
  | { action: 'audio'; id: string; bytes: Uint8Array }
  | { action: 'pause' | 'resume' | 'finish' | 'cancel'; id: string };
export type VoiceOutput = { id: string } & (
  | { kind: 'ready' }
  | { kind: 'partial' | 'final'; text: string }
  | { kind: 'error'; error: string }
);
export type DictationOptions = {
  route?: VoiceRoute;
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
        route: ['local','synced','relay'].includes(row.route) ? row.route : undefined,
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

export function appendVoice(text: string, transcript: string) {
  const segment = transcript.trim();
  return !segment ? text : text + (text && !/\s$/.test(text) ? '\n' : '') + segment;
}

export type VoiceZone = 'keep' | 'cancel' | 'send';
export const voiceArc = 'M -25 68 Q 60 40 145 35';

// Coordinates match the mirrored stroked paths in the 375 × 180 SVG. x is
// linear along the quadratic, with a semicircular cap toward the centre.
export function voiceZone(x: number, y: number, previous: VoiceZone): VoiceZone {
  if (x < 0 || x > 375 || y < 0 || y > 180) return 'keep';
  const side = x < 187.5 ? 'cancel' : 'send';
  const local = Math.min(x, 375 - x);
  const t = (local + 25) / 170;
  const distance = local > 145
    ? Math.hypot(local - 145, y - 35)
    : Math.abs(y - (68 - 56 * t + 23 * t * t));
  // Leave the gap between the two caps neutral even after magnetism.
  return distance <= (previous === side ? 37 : 30) ? side : 'keep';
}
