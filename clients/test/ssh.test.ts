import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SshTunnel, sshProfile } from '../electron/ssh.ts';

const launcher = readFileSync(new URL('../scripts/Connect.cmd', import.meta.url), 'utf8');
// Join the quoted fragments passed by cmd.exe to PowerShell. Keep SSH entirely local to this test.
const command = Array.from(launcher.matchAll(/^  "([^"]+)"(?: \^)?\r?$/gm), (m) => m[1]).join(' ');
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const installed = spawnSync(shell, ['-NoProfile', '-Command', 'exit 0']).status === 0;

test('SSH launcher uses only an explicit host or the local profile, never a bundled default', (t) => {
  assert.match(command, /Read-Host/);
  if (!installed && !process.env.CI) return t.skip('PowerShell unavailable');
  assert.ok(installed);
  const dir = mkdtempSync(join(tmpdir(), 'botmeld-ssh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'BotMeld'));
  const profile = { host: 'example-host', serverDir: '/srv/demo/server', path: '/opt/node/bin:/usr/bin' };
  const save = (config: object) => writeFileSync(join(dir, 'BotMeld', 'ssh.json'), JSON.stringify(config));
  function launch(input: string, expected?: string[]) {
    const result = spawnSync(
      shell,
      [
        '-NoProfile',
        '-Command',
        'function ssh.exe { Write-Output ("SSH_ARGS=" + ($args -join "|")); $global:LASTEXITCODE = 0 }; ' +
          command,
      ],
      { input, env: { ...process.env, APPDATA: dir }, encoding: 'utf8', timeout: 8000 },
    );
    assert.ifError(result.error);
    const args = result.stdout.match(/SSH_ARGS=([^\r\n]*)/)?.[1];
    if (!expected) {
      assert.notEqual(result.status, 0);
      assert.equal(args, undefined);
      return;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(args?.split('|'), [
      '-t',
      '-o',
      'ExitOnForwardFailure=yes',
      '-L',
      '127.0.0.1:47380:127.0.0.1:47380',
      ...expected,
    ]);
  }
  launch('\n');
  launch('user@example.org\n/srv/demo/server\n', [
    'user@example.org',
    'cd /srv/demo/server && npm run desktop',
  ]);
  save(profile);
  launch('\n', [profile.host, 'cd /srv/demo/server && env PATH=/opt/node/bin:/usr/bin npm run desktop']);
  launch('another\n/opt/demo/server\n', ['another', 'cd /opt/demo/server && npm run desktop']);
  const attach = 'tmux -L botmeld attach-session -t =server';
  launch('another\n@running\n', ['another', attach]);
  save({ ...profile, serverDir: '@running' });
  launch('\n', [profile.host, attach]);
  launch('another\n@running; exit\n');
  for (const change of [{ host: '-option' }, { serverDir: '/srv/demo; exit' }, { path: '/bin:.' }]) {
    save({ ...profile, ...change });
    launch('\n');
  }
});

test('in-app SSH reads just the local host hint and never executes input as arguments', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'BotMeld'));
  const file = join(dir, 'BotMeld', 'ssh.json');
  assert.equal(await sshProfile(dir), '');
  writeFileSync(
    file,
    '\uFEFF' + JSON.stringify({ host: 'demo@my-server', serverDir: '/other', path: '/bin' }),
  );
  assert.equal(await sshProfile(dir), 'demo@my-server');
  const tunnel = new SshTunnel(() => {
    throw new Error('unexpected SSH process');
  });
  for (const host of ['-Fconfig', 'a b', 'one@two@three', 'a;echo', 'a\nb', 'a&b', '', 'a:22', 'ssh://a']) {
    writeFileSync(file, JSON.stringify({ host }));
    assert.equal(await sshProfile(dir), '');
    await assert.rejects(tunnel.open(host, 'http://127.0.0.1:47380'), /ssh_invalid_target/);
  }
  for (const origin of [
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'https://example.org',
    'http://127.0.0.1:80/path',
  ])
    await assert.rejects(tunnel.open('demo', origin), /ssh_invalid_target/);
});

test('SSH requires known host keys, distinguishes login failures and redacts diagnostics', async () => {
  for (const [text, error] of [
    ['Host key verification failed.', 'ssh_host_key'],
    ['Permission denied', 'ssh_auth'],
  ]) {
    const tunnel = new SshTunnel((args) => {
      assert.ok(args.includes('StrictHostKeyChecking=yes'));
      assert.ok(args.includes('BatchMode=yes'));
      assert.deepEqual(args.slice(-2), ['--', 'demo@my-server']);
      return spawn(
        process.execPath,
        ['-e', 'console.error(process.argv[1]);process.exitCode=1;', text + ' private test detail'],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
    });
    await assert.rejects(tunnel.open('demo@my-server', 'http://127.0.0.1:47380'), { message: error });
    assert.throws(() => tunnel.url(), /connection_lost/);
  }
});
