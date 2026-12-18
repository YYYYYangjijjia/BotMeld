import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listenForPairing } from '../src/ssh-pairing.ts';
import { connected } from './connected.ts';

function local(socketPath: string, headers: Record<string, string> = {}) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const req = request({ socketPath, method: 'POST', path: '/invite', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8').on('data', (chunk) => (body += chunk));
      res.once('end', () => resolve({ status: res.statusCode, body }));
    });
    req.once('error', reject);
    req.end();
  });
}

test('the optional SSH issuer is private, single-use, bound to one instance and never served on TCP', async (t) => {
  const { root, app, server, admin } = await connected(t);
  const socket = join(root, 'pair.sock');
  const headers = { 'X-BotMeld-Pair': '1' };
  const stop = await listenForPairing(app.devices, root, 'https://server.example.com/botmeld/');
  try {
    assert.equal(lstatSync(socket).mode & 0o777, 0o600);
    assert.equal((await local(socket)).status, 403);
    assert.equal((await local(socket, { ...headers, Origin: 'https://example.com' })).status, 403);
    for (const endpoint of ['/invite', '/v1/invite']) {
      const response = await fetch(new URL(endpoint, admin.root), { method: 'POST', headers });
      assert.ok([401, 404].includes(response.status));
    }
    const result = await local(socket, headers);
    assert.equal(result.status, 200);
    const { origin, invitation } = JSON.parse(result.body);
    assert.equal(origin, 'https://server.example.com/botmeld');
    const [prefix, instanceId, inviteId, code] = invitation.split('.');
    assert.equal(prefix, 'BM1');
    assert.equal(instanceId, app.devices.identity.instanceId);
    const input = { instanceId, inviteId, code, protocol: 1, platform: 'windows', name: 'test' };
    const device = app.devices.pair(input);
    assert.ok(device.device.manage);
    assert.throws(() => app.devices.pair(input), /invalid_invitation/);
    assert.ok(!JSON.stringify(await admin.page()).includes(code));
  } finally {
    stop();
    await server.close();
  }
  assert.ok(!existsSync(socket));
});

test('SSH issuer refuses unsecured addresses and does not replace unrelated files', async (t) => {
  const { root, app, server } = await connected(t);
  t.after(() => server.close());
  for (const url of [
    'http://example.org',
    'https://x:y@example.org',
    'https://example.org/?code=x',
    'https://example.org/#a',
    'https://example.org/\\x',
  ])
    await assert.rejects(listenForPairing(app.devices, root, url), /invalid_public_url/);
  const path = join(root, 'pair.sock');
  writeFileSync(path, 'other file');
  await assert.rejects(listenForPairing(app.devices, root, 'https://example.org'), /pairing_path_in_use/);
  assert.equal(readFileSync(path, 'utf8'), 'other file');
});
