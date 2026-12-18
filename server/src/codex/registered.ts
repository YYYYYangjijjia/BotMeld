import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { Fault, record } from '../common.ts';
import type { Launch } from './host.ts';
import type { Wire } from './wire.ts';

// The App Server returns the location, not the tool inventory. Only inspect
// the original session_meta header of this verified, local, managed binding.
// No history search, changes to the rollout, or reads of Codex's own DB.
function header(path: string, home: string, threadId: string) {
  const root = join(home, 'sessions');
  const part = relative(root, path);
  if (
    !isAbsolute(path) ||
    isAbsolute(part) ||
    part.startsWith('..' + sep) ||
    !basename(path).startsWith('rollout-') ||
    !path.endsWith('-' + threadId + '.jsonl')
  )
    return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      stat.nlink !== 1 ||
      realpathSync('/proc/self/fd/' + fd) !== path
    )
      return;
    const chunk = Buffer.allocUnsafe(16 * 1024);
    const parts: Buffer[] = [];
    for (let i = 0; i < 64; i++) {
      const n = readSync(fd, chunk);
      if (!n) return;
      const end = chunk.subarray(0, n).indexOf(10);
      parts.push(Buffer.from(chunk.subarray(0, end === -1 ? n : end)));
      if (end === -1) continue;
      const first: unknown = JSON.parse(Buffer.concat(parts).toString());
      if (
        !record(first) ||
        first.type !== 'session_meta' ||
        !record(first.payload) ||
        first.payload.id !== threadId
      )
        return;
      const tools = first.payload.dynamic_tools;
      if (!Array.isArray(tools) || tools.length > 512) return;
      const names = new Set<string>();
      for (const tool of tools) {
        if (!record(tool) || typeof tool.name !== 'string' || tool.name.length > 128) return;
        if (!tool.namespace) names.add(tool.name);
      }
      return [...names];
    }
  } finally {
    closeSync(fd);
  }
}

export async function registeredTools(wire: Wire, launch: Launch, threadId: string, fallback: string[]) {
  if (!/^[\w-]{1,100}$/.test(threadId) || process.platform !== 'linux') return fallback;
  const env = launch.env ?? process.env;
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
  if (!home || !isAbsolute(home)) return fallback;
  try {
    const read = await wire.request('thread/read', { threadId, includeTurns: false }, 4000);
    if (
      record(read) &&
      record(read.thread) &&
      read.thread.id === threadId &&
      typeof read.thread.path === 'string'
    )
      return header(read.thread.path, home, threadId) ?? fallback;
  } catch (error) {
    // Missing/older metadata is not grounds to abandon a user's old thread.
    if (
      error instanceof Fault &&
      !['unsupported_method', 'invalid_params', 'engine_rpc_error'].includes(error.code)
    )
      throw error;
  }
  return fallback;
}
