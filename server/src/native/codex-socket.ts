import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, isAbsolute, join } from 'node:path';
import WebSocket from 'ws';
import { digest, Fault } from '../common.ts';
import { Wire } from '../codex/wire.ts';

const unverified = () => new Fault('native_unverified', 409);
const changed = () => new Fault('native_changed', 409);
const codex = /^codex(?:$|[-_])/i;

// No daemon discovery. Codex redirects long Unix socket names to this exact
// per-user hash. Every other symlink, including a linked ancestor, is refused.
export function privateEndpoint(name: string) {
  if (process.platform !== 'linux' || !process.getuid || !isAbsolute(name) || /[\0\r\n]/.test(name))
    throw unverified();
  const uid = process.getuid();
  function entry(path: string) {
    const parent = dirname(path);
    const dir = lstatSync(parent);
    if (!dir.isDirectory() || realpathSync(parent) !== parent || dir.uid !== uid || dir.mode & 0o077)
      throw unverified();
    const file = lstatSync(path);
    if (file.uid !== uid || file.nlink !== 1) throw unverified();
    return file;
  }
  let path = name;
  let stat = entry(path);
  if (stat.isSymbolicLink()) {
    const hash = createHash('sha256').update(name).digest('hex');
    path = join('/tmp', 'codex-daemon-' + uid, hash);
    if (readlinkSync(name) !== path) throw unverified();
    stat = entry(path);
  }
  if (!stat.isSocket() || stat.mode & 0o077 || realpathSync(path) !== path || Buffer.byteLength(path) > 107)
    throw unverified();
  return { path, dev: stat.dev, ino: stat.ino };
}

// Linux has separate file and kernel socket inodes. Match the listening
// descriptor, not an accepted client or just a process with the same name.
function listener(name: string, expectedPid?: number) {
  const endpoint = privateEndpoint(name);
  const inodes = readFileSync('/proc/net/unix', 'utf8')
    .split('\n')
    .filter((line) => line.endsWith(' ' + endpoint.path))
    .map((line) => line.match(/^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+) (.+)$/))
    .filter((match) => match && match[2] === endpoint.path);
  if (inodes.length !== 1) throw unverified();
  const inode = inodes[0]![1]!;
  const pids = expectedPid ? [String(expectedPid)] : readdirSync('/proc');
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    const root = '/proc/' + pid;
    try {
      if (
        lstatSync(root).uid !== process.getuid!() ||
        !codex.test(readFileSync(root + '/comm', 'utf8').trim()) ||
        !codex.test(basename(readlinkSync(root + '/exe')))
      )
        continue;
      const owns = readdirSync(root + '/fd').some((fd) => {
        try {
          return readlinkSync(root + '/fd/' + fd) === 'socket:[' + inode + ']';
        } catch {
          return false; // descriptors close while being enumerated
        }
      });
      if (!owns) continue;
      const stat = readFileSync(root + '/stat', 'utf8');
      const birth = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19];
      if (birth)
        return { path: endpoint.path, pid: Number(pid), identity: digest([endpoint, inode, pid, birth]) };
    } catch {
      // A missing or unreadable listener can never supply a control grant.
    }
  }
  throw unverified();
}

type Listener = (method: string, params: unknown) => void;
export type ControlHost = {
  wire: Wire;
  pid: number;
  identity: string;
  check: () => void;
  listen: (onNotification: Listener, onDisconnect: () => void) => void;
};

// Return a private client connection. The listener is owned by Codex. Closing
// the wire must never stop that process or detach any other connection.
export async function connectCodexSocket(
  name: string,
  receive: ConstructorParameters<typeof Wire>[1],
  failed: ConstructorParameters<typeof Wire>[2],
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw changed();
  const { pid, path, identity } = listener(name);
  const check = () => {
    if (signal?.aborted || listener(name, pid).identity !== identity) throw changed();
  };
  const socket = new WebSocket('ws://localhost/', {
    createConnection: () => connect({ path }),
    handshakeTimeout: 2500,
    perMessageDeflate: false,
    followRedirects: false,
    maxPayload: 16 * 1024 * 1024,
  });
  const ready = Promise.withResolvers<void>();
  socket.once('open', () => ready.resolve());
  const wire = new Wire(socket, receive, (error) => {
    ready.reject(error);
    failed(error);
  });
  try {
    await ready.promise;
    check();
    return { wire, pid, identity, check };
  } catch (error) {
    wire.end();
    throw error;
  }
}

// Open one client of the configured host. Never acknowledge, reject or approve
// its server requests: the original native client keeps that responsibility.
export async function withControlHost<T>(
  name: string,
  use: (host: ControlHost) => Promise<T>,
  signal?: AbortSignal,
) {
  let receive: Listener | undefined, failed: (() => void) | undefined;
  const { wire, pid, identity, check } = await connectCodexSocket(
    name,
    (method, params, id) => {
      if (id === undefined) receive?.(method, params);
    },
    () => failed?.(),
    signal,
  );
  const detach = () => wire.end();
  signal?.addEventListener('abort', detach, { once: true });
  try {
    check();
    await wire.request(
      'initialize',
      {
        clientInfo: { name: 'native_session_client', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      },
      3000,
    );
    wire.notify('initialized');
    return await use({
      pid,
      identity,
      check,
      wire,
      listen: (next, ended) => {
        receive = next;
        failed = ended;
      },
    });
  } finally {
    signal?.removeEventListener('abort', detach);
    wire.end();
  }
}
