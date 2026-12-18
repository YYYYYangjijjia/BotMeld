import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { Fault, type Dict } from '../common.ts';
import type { ControlHost } from '../native/codex-socket.ts';
import type { Launch } from './host.ts';

// A separate app-server reports notLoaded even when another client has the
// rollout open for writing. Check the Linux writer handles again after resume.
// This is an observation about this host, never a lock on a remote filesystem.
export function writerState(paths: Set<string>, ownPid?: number) {
  const own = new Set<string>(),
    foreign = new Set<string>();
  let known = process.platform === 'linux' && !!process.getuid;
  if (known && paths.size) {
    const uid = process.getuid!();
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      const dir = '/proc/' + pid;
      try {
        if (statSync(dir).uid !== uid) continue;
        // Only native Codex hosts write rollouts. Ignore unrelated processes,
        // including login agents whose descriptors are intentionally private.
        if (Number(pid) !== ownPid && !/^codex(?:$|[-_])/i.test(readFileSync(dir + '/comm', 'utf8').trim()))
          continue;
        for (const fd of readdirSync(dir + '/fd')) {
          try {
            const file = readlinkSync(dir + '/fd/' + fd);
            if (!paths.has(file)) continue;
            const flags = readFileSync(dir + '/fdinfo/' + fd, 'utf8').match(/^flags:\s*([0-7]+)/m)?.[1];
            if (!flags) known = false;
            else if (parseInt(flags, 8) & 3) (Number(pid) === ownPid ? own : foreign).add(file);
          } catch (e) {
            if (!gone(e)) known = false;
          }
        }
      } catch (e) {
        if (!gone(e)) known = false;
      }
    }
  }
  return { own, foreign, known };
}
function gone(e: unknown) {
  return ['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '');
}

const unverified = () => new Fault('native_unverified', 409);
// A configured socket may belong to a different Codex instance. Reading the
// same JSONL is insufficient: only a verified writer knows a live turn's state.
export function managedFile(thread: Dict, launch: Launch) {
  const env = launch.env ?? process.env;
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
  const path = thread.path;
  if (!home || !isAbsolute(home) || typeof path !== 'string') throw unverified();
  const part = relative(join(realpathSync(home), 'sessions'), path);
  if (isAbsolute(part) || part.startsWith('..' + sep) || !path.endsWith('-' + thread.id + '.jsonl'))
    throw unverified();
  const file = lstatSync(path);
  if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid?.() || realpathSync(path) !== path)
    throw unverified();
  return { path, file: [file.dev, file.ino] };
}

export function ownerOf(thread: Dict, launch: Launch, host: Pick<ControlHost, 'pid' | 'check'>) {
  host.check();
  const { path, file } = managedFile(thread, launch);
  const writers = writerState(new Set([path]), host.pid);
  if (!writers.known || !writers.own.has(path) || writers.foreign.has(path)) throw unverified();
  return file;
}
