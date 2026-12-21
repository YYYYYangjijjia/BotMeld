// Codex stores PNGs under generated_images/<thread>/<imageGeneration item>.png.
// Match the public receipt used by Runtime.receive, including for older turns.
// Never accept a native path or thread ID from a device, Markdown or tool output.
import { opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { digest, Fault } from '../common.ts';
import { projectFiles, type ReadChunk } from '../project-files.ts';
import { directory } from '../repositories/paths.ts';
import type { Ledger } from '../work/ledger.ts';

const missing = () => new Fault('project_file_unavailable', 404);
type Match = { root: string; file: string; pin: string };
const known = new Map<string, Match>();

async function locate(home: string, threads: Set<string>, session: string, turn: string, item: string) {
  const key = digest([home, session, turn, item]);
  const cached = known.get(key);
  for (const thread of threads) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(thread)) continue;
    const root = join(home, 'generated_images', thread);
    if (cached?.root === root) return cached;
    try {
      const pin = directory(root);
      const entries = await opendir(root);
      let seen = 0;
      for await (const entry of entries) {
        if (++seen > 8192) break;
        if (!entry.isFile() || !/^[a-zA-Z0-9_-]{1,180}\.png$/.test(entry.name)) continue;
        if (digest([session, turn, entry.name.slice(0, -4)]).slice(0, 24) !== item) continue;
        const found = { root, pin, file: entry.name };
        if (known.size >= 256) known.delete(known.keys().next().value!);
        known.set(key, found);
        return found;
      }
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
        !(error instanceof Fault && error.code === 'repository_unavailable')
      )
        throw missing();
    }
  }
  throw missing();
}

export async function generatedImage(
  ledger: Ledger,
  memberId: string,
  receipt: unknown,
  path: string,
  request: 'file' | 'thumbnail' | ReadChunk,
) {
  if (
    typeof receipt !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(receipt) ||
    !Number.isSafeInteger(Number(receipt))
  )
    throw missing();
  const member = ledger.member(memberId);
  const session = member.sessionId;
  const visible = () => {
    if (
      ledger.member(memberId).sessionId !== session ||
      ledger.removedScope(member.scope) ||
      ledger.deleted(session)
    )
      throw missing();
  };
  visible();
  const row = ledger.db
    .prepare("SELECT payload FROM events WHERE seq=? AND session_id=? AND source='codex'")
    .get(Number(receipt), session);
  if (!row) throw missing();
  const event = JSON.parse(String(row.payload));
  if (
    event.type !== 'tool.completed' ||
    event.tool !== 'imageGeneration' ||
    event.status !== 'completed' ||
    !/^[0-9a-f]{24}$/.test(event.itemId) ||
    path !== 'image-' + event.itemId + '.png'
  )
    throw missing();
  const threads = new Set<string>();
  const bound = ledger.state(session)?.binding;
  if (bound) threads.add(bound.nativeId);
  for (const r of ledger.db
    .prepare(
      `SELECT native FROM managed_threads
      WHERE session=? AND engine='codex' AND (first_seq IS NULL OR first_seq<=?)
      ORDER BY archived IS NULL DESC,archived DESC`,
    )
    .all(session, Number(receipt)))
    threads.add(String(r.native));
  const { root, pin, file } = await locate(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
    threads,
    session,
    event.turnId,
    event.itemId,
  );
  // The workspace reader pins the directory, rejects links and verifies each chunk.
  if (directory(root) !== pin) throw missing();
  if (typeof request === 'string') {
    const detail = await projectFiles(root, '', file, pin, undefined, 'bots', undefined, request);
    visible();
    return { ...detail, item: { ...detail.item, name: path }, path, folder: undefined };
  }
  const part = await projectFiles(root, '', file, pin, request);
  visible();
  if (!('content' in part)) throw missing();
  return part;
}
