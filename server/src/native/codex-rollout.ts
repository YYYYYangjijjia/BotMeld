import { constants, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { constants as zlib, createZstdDecompress } from 'node:zlib';
import { digest, Fault, record, type Dict } from '../common.ts';
import type { NativeMessage, NativeThread } from './provider.ts';
import { page } from './personal.ts';

const unverified = () => new Fault('native_unverified', 409);
type File = {
  path: string;
  file: number[];
  stamp: number[];
  compressed: boolean;
};

// Codex may still advertise the original JSONL path after cold storage.
// Only try its exact sibling on ENOENT. Never follow an alias, even on open.
function resolveFile(t: Dict, home: string): File | undefined {
  if (typeof t.path !== 'string' || typeof t.id !== 'string' || !/^[\w-]{1,100}$/.test(t.id)) return;
  const plain = t.path.replace(/\.zst$/, '');
  const part = relative(join(home, 'sessions'), plain);
  if (
    !isAbsolute(plain) ||
    part.startsWith('..' + sep) ||
    isAbsolute(part) ||
    !plain.endsWith('-' + t.id + '.jsonl')
  )
    return;
  const direct = lstatSync(plain, { throwIfNoEntry: false });
  const path = direct ? plain : plain + '.zst';
  const stat = direct ?? lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || realpathSync(path) !== path)
    return;
  return { path, file: [stat.dev, stat.ino], stamp: [stat.size, stat.mtimeMs], compressed: !direct };
}

// The first record is session metadata. Stop after it for discovery. Only an
// explicit history read with an empty native index can consume the rest.
async function* lines(file: File, headerOnly: boolean) {
  const fd = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid!() ||
      stat.nlink !== 1 ||
      stat.dev !== file.file[0] ||
      stat.ino !== file.file[1] ||
      realpathSync('/proc/self/fd/' + fd.fd) !== file.path
    )
      throw unverified();
    const source = fd.createReadStream({ autoClose: false });
    const stream = file.compressed
      ? source.pipe(createZstdDecompress({ params: { [zlib.ZSTD_d_windowLogMax]: 26 } }))
      : source;
    if (stream !== source) source.on('error', (e) => stream.destroy(e));
    try {
      let bytes = 0,
        size = 0;
      const parts: Buffer[] = [];
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > 128 * 1024 * 1024) throw unverified();
        for (let start = 0; start < chunk.length; ) {
          const end = chunk.indexOf(10, start);
          const part = chunk.subarray(start, end < 0 ? chunk.length : end);
          size += part.length;
          if (size > (headerOnly ? 1 : 16) * 1024 * 1024) throw unverified();
          parts.push(part);
          if (end < 0) break;
          yield Buffer.concat(parts, size).toString('utf8');
          if (headerOnly) return;
          parts.length = 0;
          size = 0;
          start = end + 1;
        }
      }
      if (size) throw unverified();
    } finally {
      source.destroy();
    }
  } finally {
    await fd.close();
  }
}

export async function rollout(t: Dict, home: string, managed: boolean) {
  try {
    const file = resolveFile(t, home);
    if (!file) return;
    for await (const line of lines(file, true)) {
      const first: unknown = JSON.parse(line);
      if (!record(first) || first.type !== 'session_meta' || !record(first.payload)) return;
      const meta = first.payload;
      if (
        meta.id !== t.id ||
        (!managed && (meta.originator === 'botmeld' || meta.originator === 'botmeld-managed'))
      )
        return;
      // Ordinary sessions may have a separately verified alternate read location.
      // Raw compressed history requires the exact source directory.
      if (file.compressed && meta.cwd !== t.cwd) return;
      return { ...file, header: digest(line) };
    }
  } catch {
    // A single missing, unreadable or malformed rollout must not hide its peers.
    return;
  }
}

// No response_item fallback: role=user there also carries injected developer
// context. Only completed public chat items and legacy public events qualify.
export async function compressedHistory(
  thread: NativeThread,
  file: File & { header: string },
  before?: string,
) {
  const messages: NativeMessage[] = [];
  const turns: number[] = [];
  let ordinal = 0,
    retained = 0,
    current: string | undefined;
  try {
    for await (const line of lines(file, false)) {
      if (++ordinal > 500000) throw unverified();
      if (ordinal === 1) {
        if (!file.compressed || digest(line) !== file.header) throw unverified();
        continue;
      }
      const row: unknown = JSON.parse(line);
      if (!record(row) || row.type === 'session_meta' || !record(row.payload)) throw unverified();
      if (row.type !== 'event_msg') continue;
      const p = row.payload;
      if (p.thread_id !== undefined && p.thread_id !== thread.id) throw unverified();
      if (p.type === 'task_started') {
        current = typeof p.turn_id === 'string' ? p.turn_id : undefined;
        turns.push(messages.length);
        continue;
      }
      if (p.type === 'thread_rolled_back') {
        const count = p.num_turns;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || count > turns.length)
          throw unverified();
        messages.length = turns[turns.length - count]!;
        turns.length -= count;
        current = undefined;
        continue;
      }
      const item = p.type === 'item_completed' && record(p.item) ? p.item : undefined;
      const role =
        item?.type === 'UserMessage' || p.type === 'user_message'
          ? 'user'
          : item?.type === 'AgentMessage' || p.type === 'agent_message'
            ? 'assistant'
            : undefined;
      if (!role) continue;
      const text =
        item && Array.isArray(item.content)
          ? item.content
              .filter(
                (v) => record(v) && (v.type === 'Text' || v.type === 'text') && typeof v.text === 'string',
              )
              .map((v) => v.text)
              .join('')
          : p.message;
      if (typeof text !== 'string' || !text) continue;
      retained += Buffer.byteLength(text);
      if (retained > 16 * 1024 * 1024 || messages.length >= 50000) throw unverified();
      const turnId = typeof p.turn_id === 'string' ? p.turn_id : current;
      const id =
        turnId && typeof item?.id === 'string' ? digest([turnId, item.id]) : digest([thread.id, ordinal]);
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
      messages.push({ id, turnId, role, text, ...(Number.isFinite(at) && { at }) });
    }
    if (!ordinal || !messages.length) throw unverified();
  } catch {
    throw unverified();
  }
  return page(thread, messages, before);
}
