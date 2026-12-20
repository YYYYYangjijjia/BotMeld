import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const engines = ['codex', 'claude', 'antigravity'] as const;
type Engine = (typeof engines)[number];

// Keep remote host names, credentials and query strings on the device.
export function nativeReference(value: string): { id: string; engine?: Engine } | undefined {
  const raw = value.trim();
  if (!raw || raw.length > 4096) return;
  const text = raw.match(/^\[[^\]\r\n]*\]\(([^\s]+)\)$/u)?.[1] ?? raw;
  if (/[\s\\]/u.test(text)) return;
  let engine: Engine | undefined;
  let id = text;
  if (!uuid.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return;
    }
    if (url.username || url.password || url.port) return;
    const scheme = url.protocol.slice(0, -1);
    if (scheme === 'https') {
      const host = url.hostname;
      if (host === 'chatgpt.com' && url.pathname.startsWith('/codex/')) engine = 'codex';
      if (host === 'claude.ai' && url.pathname.startsWith('/code/')) engine = 'claude';
      if (host === 'antigravity.google') engine = 'antigravity';
    } else if (engines.includes(scheme as Engine) || scheme === 'claude-code' || scheme === 'agy') {
      engine = scheme === 'claude-code' ? 'claude' : scheme === 'agy' ? 'antigravity' : (scheme as Engine);
    }
    if (!engine) return;
    const ids = [url.hostname, ...url.pathname.split('/'), ...url.hash.slice(1).split('/')].filter((v) =>
      uuid.test(v),
    );
    for (const field of [
      'id',
      'threadId',
      'sessionId',
      'conversationId',
      'thread_id',
      'session_id',
      'conversation_id',
    ]) {
      for (const v of url.searchParams.getAll(field)) if (uuid.test(v)) ids.push(v);
    }
    if (new Set(ids).size !== 1) return;
    id = ids[0]!;
  }
  return { engine, id: id.toLowerCase() };
}

export function nativeKeys(projectId: string, value: string): Set<string> | undefined {
  if (!value.trim()) return;
  const keys = new Set<string>();
  const ref = nativeReference(value);
  if (!ref) return keys;
  const { engine, id } = ref;
  for (const candidate of engine ? [engine] : engines) {
    const data = JSON.stringify([projectId, candidate, id.toLowerCase()]);
    keys.add(bytesToHex(sha256(new TextEncoder().encode(data))));
  }
  return keys;
}
