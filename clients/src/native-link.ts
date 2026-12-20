import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const engines = ['codex', 'claude', 'antigravity'] as const;
type Engine = (typeof engines)[number];

// Local lookup only. The link is never followed or sent to the server.
// Match the opaque native/journal.bindingKey within the selected directory.
export function nativeKeys(projectId: string, value: string): Set<string> | undefined {
  const text = value.trim();
  if (!text) return;
  const keys = new Set<string>();
  if (text.length > 4096 || /[\s\\]/u.test(text)) return keys;
  let engine: Engine | undefined;
  let id = text;
  if (!uuid.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return keys;
    }
    if (url.username || url.password || url.port) return keys;
    const scheme = url.protocol.slice(0, -1);
    if (scheme === 'https') {
      const host = url.hostname;
      if (host === 'chatgpt.com' && url.pathname.startsWith('/codex/')) engine = 'codex';
      if (host === 'claude.ai' && url.pathname.startsWith('/code/')) engine = 'claude';
      if (host === 'antigravity.google') engine = 'antigravity';
    } else if (engines.includes(scheme as Engine) || scheme === 'claude-code' || scheme === 'agy') {
      engine = scheme === 'claude-code' ? 'claude' : scheme === 'agy' ? 'antigravity' : (scheme as Engine);
    }
    if (!engine) return keys;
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
    if (new Set(ids).size !== 1) return keys;
    id = ids[0]!;
  }
  for (const candidate of engine ? [engine] : engines) {
    const data = JSON.stringify([projectId, candidate, id.toLowerCase()]);
    keys.add(bytesToHex(sha256(new TextEncoder().encode(data))));
  }
  return keys;
}
