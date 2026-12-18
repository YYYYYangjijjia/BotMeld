import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Fault, codeOf } from './common.ts';
import { administrator, type Devices } from './devices.ts';

export function managementInvite(devices: Devices) {
  const invite = devices.command(administrator, { kind: 'invite', manage: true });
  if (!('code' in invite)) throw new Fault('invalid_invitation');
  return ['BM1', invite.instanceId, invite.inviteId, invite.code].join('.');
}

// The SSH login must be the owner of this Server. Never mount this handler
// on the loopback HTTP listener, including when no reverse proxy is present.
export async function listenForPairing(devices: Devices, dir: string, address: string) {
  const url = URL.parse(address);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    /[?#\\]/.test(address) ||
    !/^\/[\w./-]*$/.test(url.pathname)
  )
    throw new Fault('invalid_public_url');
  const origin = url.href.replace(/\/+$/, '');
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & 0o077)
    throw new Fault('private_state_dir_required');
  const path = join(dir, 'pair.sock');
  if (Buffer.byteLength(path) > 107) throw new Fault('pairing_path_too_long');
  // The Store already holds this state directory's exclusive SQLite lock.
  // Recover a socket left by a crash, never replace a file or symlink.
  const previous = lstatSync(path, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isSocket() || previous.uid !== info.uid) throw new Fault('pairing_path_in_use');
    unlinkSync(path);
  }
  const socket = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Connection', 'close');
    if (
      request.method !== 'POST' ||
      request.url !== '/invite' ||
      request.headers['x-botmeld-pair'] !== '1' ||
      request.headers.origin !== undefined
    ) {
      response.writeHead(403).end();
      return;
    }
    try {
      const invitation = managementInvite(devices);
      response.end(JSON.stringify({ origin, invitation }));
    } catch (error) {
      response
        .writeHead(error instanceof Fault ? error.status : 500)
        .end(JSON.stringify({ error: codeOf(error) }));
    }
  });
  socket.setTimeout(5000, (client) => client.destroy());
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(path, () => {
      socket.off('error', reject);
      resolve();
    });
  });
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    socket.close();
    throw error;
  }
  return () => {
    socket.close();
    socket.closeAllConnections();
  };
}
