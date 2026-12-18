export type PageRect = { x: number; y: number; width: number; height: number };
export type PageCommand =
  | { action: 'go' | 'open'; address: string }
  | { action: 'select' | 'remove'; tab: number }
  | { action: 'new' }
  | { action: 'place'; rect?: PageRect }
  | { action: 'status' | 'reload' | 'back' | 'forward' | 'stop' | 'close' };
export type PageState = {
  active: number;
  tabs: { id: number; title: string; url: string; loading: boolean }[];
  url: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  revision: number;
  focusAddress?: true;
  problem?: 'blocked' | 'download' | 'failed' | 'popup' | 'limit';
};

export function isLocal(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

// The default for a bare hostname is HTTPS. Don't turn unknown words,
// file paths or clipboard contents into a search request.
export function address(text: string) {
  if (typeof text !== 'string' || text.length > 4096) return;
  const raw = text.trim();
  if (!raw || /[\s\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(raw)) return;
  const relative = !/^https?:\/\/[^/]/i.test(raw);
  if (relative && !/^(?:localhost|\[::1\]|[\w\p{L}-]+(?:\.[\w\p{L}-]+)+)(?::\d+)?(?:[/?#]|$)/iu.test(raw))
    return;
  try {
    const scheme = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(raw)
      ? 'http://'
      : 'https://';
    const url = new URL(relative ? scheme + raw : raw);
    if (!url.hostname || url.username || url.password || url.href.length > 4096) return;
    return url;
  } catch {
    return;
  }
}

export function viewable(url: URL) {
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url));
}
