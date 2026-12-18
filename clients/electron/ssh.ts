import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function validTarget(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9.-]*)?$/.test(value)
  );
}

// Only the host hint from the old launcher is useful for a running service.
// Never expose the remote path, environment, or OpenSSH configuration to the page.
export async function sshProfile(appData: string) {
  try {
    const profile = JSON.parse(
      (await readFile(join(appData, 'BotMeld', 'ssh.json'), 'utf8')).replace(/^\uFEFF/, ''),
    );
    return validTarget(profile?.host) ? profile.host : '';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return '';
    throw new Error('ssh_profile_unavailable');
  }
}

const local = '127.0.0.1';
function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, local, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('ssh_unavailable'));
      });
    });
  });
}
function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(port, local);
    const done = (ready: boolean) => {
      socket.destroy();
      resolve(ready);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(300, () => done(false));
  });
}

const executable =
  process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh';
const options = [
  '-T',
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'ForwardAgent=no',
  '-o',
  'PermitLocalCommand=no',
  '-o',
  'ControlPath=none',
  '-o',
  'ConnectTimeout=12',
];

function failure(message: string) {
  if (/host key verification|host key is known|identification has changed/i.test(message))
    return 'ssh_host_key';
  if (/permission denied|authentication failed/i.test(message)) return 'ssh_auth';
  if (/open failed|connect failed/i.test(message)) return 'ssh_service';
}

// Fixed command. No renderer-supplied paths or remote shell fragments.
// The response belongs only to the main process and must never be logged.
const issue =
  'exec curl -q -sS --noproxy "*" --max-time 7 --unix-socket "${BOTMELD_STATE_DIR:-$HOME/.local/state/botmeld}/pair.sock" -X POST -H "X-BotMeld-Pair: 1" http://localhost/invite';

export function issueOverSsh(host: string, signal: AbortSignal) {
  if (!validTarget(host)) throw new Error('ssh_invalid_target');
  const args = [...options, '-n', '-o', 'ClearAllForwardings=yes', '--', host, issue];
  return new Promise<{ origin: string; invitation: string }>((resolve, reject) => {
    execFile(
      executable,
      args,
      { windowsHide: true, timeout: 22000, maxBuffer: 8192, encoding: 'utf8', signal },
      (error, stdout, stderr) => {
        if (error) {
          const reason =
            error.code === 'ENOENT'
              ? 'ssh_missing'
              : (failure(stderr) ?? (error.code === 255 ? 'ssh_unavailable' : 'ssh_pair_unavailable'));
          return reject(new Error(reason));
        }
        let data;
        try {
          data = JSON.parse(stdout);
        } catch {
          return reject(new Error('ssh_pair_invalid'));
        }
        if (data?.error === 'too_many_invitations') return reject(new Error('too_many_invitations'));
        if (typeof data?.origin !== 'string' || typeof data.invitation !== 'string')
          return reject(new Error('ssh_pair_invalid'));
        resolve({ origin: data.origin, invitation: data.invitation });
      },
    );
  });
}

function launch(args: string[]) {
  return spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, shell: false });
}

type Forward = { key: string; ready: Promise<string>; stop(): void; url?: string };

export class SshTunnel {
  private start: typeof launch;
  private active?: Forward;

  constructor(start = launch) {
    this.start = start;
  }
  close() {
    const previous = this.active;
    this.active = undefined;
    previous?.stop();
  }
  // Never send credentials to the saved remote port on the user's computer.
  // Only a live forward can supply a local transport URL.
  url() {
    if (!this.active?.url) throw new Error('connection_lost');
    return this.active.url;
  }
  async open(host: string, origin: string): Promise<string> {
    const match = /^http:\/\/127\.0\.0\.1(?::(\d{1,5}))?$/.exec(origin);
    if (!validTarget(host) || !match) throw new Error('ssh_invalid_target');
    const port = Number(match[1] ?? 80);
    if (!port || port > 65535) throw new Error('ssh_invalid_target');
    const key = host + ':' + port;
    if (this.active?.key === key) return this.active.ready;
    this.close();
    const forward: Forward = {
      key,
      ready: Promise.resolve().then(() => this.forward(forward, host, port)),
      stop: () => {},
    };
    this.active = forward;
    try {
      return await forward.ready;
    } catch (error) {
      if (this.active === forward) this.close();
      throw error;
    }
  }
  private async forward(current: Forward, host: string, remote: number) {
    const port = await freePort();
    if (this.active !== current) throw new Error('connection_lost');
    const child = this.start([
      '-N',
      ...options,
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=2',
      '-L',
      local + ':' + port + ':' + local + ':' + remote,
      '--',
      host,
    ]);
    current.stop = () => child.kill();
    let reason = 'ssh_unavailable';
    child.stderr.setEncoding('utf8').on('data', (message: string) => {
      reason = failure(message) ?? reason;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') reason = 'ssh_missing';
    });
    child.once('close', () => {
      if (this.active === current) this.active = undefined;
    });
    const deadline = Date.now() + 16000;
    while (this.active === current && Date.now() < deadline) {
      if (await listening(port)) {
        // Give a failed bind time to exit before the instance check.
        await delay(100);
        if (this.active !== current || child.exitCode !== null || child.signalCode !== null) break;
        current.url = 'http://' + local + ':' + port;
        return current.url;
      }
      await delay(100);
    }
    throw new Error(reason);
  }
}
