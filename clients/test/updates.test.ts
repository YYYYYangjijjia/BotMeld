import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NsisUpdater } from 'electron-updater';
import {
  releaseChannel,
  setupName,
  signedFields,
  source,
  verifyRelease,
  type Release,
} from '../electron/release.ts';
import { Updates, nsisDriver, type DownloadDriver } from '../electron/updates.ts';
import type { UpdateStatus } from '../src/platform.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const trusted = source(
  'sample/desktop',
  publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
)!;
const data = Buffer.from('local installer fixture');
function release(version = '1.1.0', serverProtocol = 1) {
  const path = setupName(version);
  const sha512 = createHash('sha512').update(data).digest('base64');
  const r: Release = {
    version,
    tag: 'v' + version,
    serverProtocol,
    path,
    sha512,
    files: [{ url: path, size: data.length, sha512 }],
  };
  r.signature = sign(null, signedFields(trusted.repository, r), privateKey).toString('base64');
  return r;
}
function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bm-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t: TestContext) {
  const dir = workspace(t);
  const calls = { checks: 0, downloads: 0, installs: 0 };
  const file = join(dir, 'setup.exe');
  writeFileSync(file, data);
  const driver: DownloadDriver = {
    async check() {
      calls.checks++;
      return release();
    },
    async download(progress) {
      calls.downloads++;
      progress(26.4);
      return file;
    },
    install() {
      calls.installs++;
    },
  };
  const states: UpdateStatus[] = [];
  const create = () =>
    new Updates({
      version: '1.0.0',
      mode: 'installed',
      dir,
      driver,
      source: trusted,
      publish: (s) => states.push(s),
    });
  return { driver, file, calls, states, create };
}
test('release trust binds repository, version, exact installer, hash, channel and protocol', () => {
  assert.equal(source(), undefined);
  for (const name of ['../repo', 'https://github.com/test/name', 'user/..', 'user/a/b', 'user/repo?x=1'])
    assert.throws(() => source(name, trusted.publicKey));
  assert.throws(() => source('user/repo'));
  assert.throws(() => releaseChannel('1.2.3-rc.2'));
  const candidate = release();
  verifyRelease(trusted, candidate, 'stable', '1.0.0');
  assert.throws(() => verifyRelease({ ...trusted, repository: 'other/desktop' }, candidate, 'stable'));
  assert.throws(() => verifyRelease(trusted, release('1.2.0-beta.1'), 'stable'));
  assert.throws(() => verifyRelease(trusted, release('1.1.0', 2), 'stable'), /incompatible_update/);
  assert.throws(() => verifyRelease(trusted, candidate, 'beta', '1.2.0'));
  for (const change of [
    { tag: 'v1.1.1' },
    { signature: undefined },
    { packages: {} },
    { serverProtocol: 2 },
    { path: 'other.exe' },
    { files: [{ ...candidate.files[0], isAdminRightsRequired: true }] },
    { sha512: 'abcd' },
  ])
    assert.throws(() => verifyRelease(trusted, { ...candidate, ...change }, 'stable', '1.0.0'));
});
test('local builds do not initiate checks even on explicit commands', async (t) => {
  const { calls, driver } = fixture(t);
  const u = new Updates({
    version: '0.2.0',
    mode: 'local',
    dir: workspace(t),
    driver,
    publish: () => assert.fail(),
  });
  for (const action of ['check', 'download', 'install'] as const)
    assert.equal((await u.command(action)).phase, 'idle');
  assert.deepEqual(calls, { checks: 0, downloads: 0, installs: 0 });
});
test(
  'automatic checks coalesce, stream progress, and only explicit install restarts once',
  { timeout: 5000 },
  async (t) => {
    const { calls, states, create } = fixture(t);
    const updates = create();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    updates.start();
    t.mock.timers.tick(12000);
    assert.equal(calls.checks, 1);
    await updates.command('check');
    while ((await updates.command('status')).phase === 'downloading')
      await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, { checks: 1, downloads: 1, installs: 0 });
    assert.equal(states.at(-1)!.phase, 'ready');
    assert.ok(states.some((s) => s.percent === 26));
    t.mock.timers.tick(6 * 3600000);
    assert.equal(calls.checks, 1);
    await Promise.all([updates.command('install'), updates.command('install')]);
    assert.equal(calls.installs, 1);
  },
);
test('channel choices persist locally, invalidate old downloads and reject forged settings', async (t) => {
  const { create, calls } = fixture(t);
  const u = create();
  await u.command('check');
  const prefs = { channel: 'beta', autoCheck: false, autoDownload: false } as const;
  assert.equal((await u.command(prefs)).phase, 'idle');
  await u.command('install');
  assert.equal(calls.installs, 0);
  const v = create();
  assert.equal((await v.command('status')).channel, 'beta');
  assert.equal((await v.command('check')).phase, 'available');
  assert.equal(calls.downloads, 1);
  assert.equal((await v.command('download')).phase, 'ready');
  await assert.rejects(v.command({ ...prefs, channel: 'evil' as 'beta' }));
});
test('invalid manifest, incompatible server, network error and cache replacement fail closed', async (t) => {
  const { create, calls, driver, file } = fixture(t);
  const u = create();
  driver.check = async () => ({ ...release(), signature: 'bad' });
  assert.equal((await u.command('check')).phase, 'error');
  driver.check = async () => release('1.2.0', 2);
  assert.match((await u.command('check')).problem!, /协议/);
  driver.check = async () => {
    throw Error('sensitive message');
  };
  assert.doesNotMatch((await u.command('check')).problem!, /sensitive/);
  assert.equal(calls.downloads, 0);
  driver.check = async () => release();
  assert.equal((await u.command('check')).phase, 'ready');
  writeFileSync(file, 'replaced');
  assert.equal((await u.command('install')).phase, 'error');
  assert.equal((await u.command('check')).phase, 'error');
  assert.equal(calls.installs, 0);
});
test('real NSIS GitHub provider resolves stable, beta and beta to stable with offline transport', async (t) => {
  for (const [version, channel] of [
    ['1.1.0', 'stable'],
    ['1.2.0-beta.1', 'beta'],
    ['1.2.0', 'beta'],
  ] as const) {
    const dir = workspace(t);
    writeFileSync(join(dir, 'app-update.yml'), JSON.stringify({ updaterCacheDirName: 'botmeld-updater' }));
    const up = new NsisUpdater(null, {
      isPackaged: true,
      name: 'BotMeld',
      version: '1.0.0',
      userDataPath: dir,
      baseCachePath: dir,
      appUpdateConfigPath: join(dir, 'app-update.yml'),
      whenReady: async () => {},
      relaunch: () => assert.fail(),
      quit: () => assert.fail(),
      onQuit: () => {},
    });
    const r = release(version);
    delete r.tag;
    const requests: string[] = [];
    const root = '/sample/desktop/releases';
    const base = root + '/download/v' + version + '/';
    const manifest = releaseChannel(version) === 'beta' ? 'beta.yml' : 'latest.yml';
    const transport = {
      async request({ path }: { path: string }) {
        requests.push(path);
        if (path === root + '.atom')
          return `<feed><entry><title>Update</title><link href="https://github.com${root}/tag/v${version}"/><content>Release</content></entry></feed>`;
        if (path === root + '/latest') return JSON.stringify({ tag_name: 'v' + version });
        if (path === base + manifest) return JSON.stringify(r);
        throw Error('missing');
      },
      async download(url: URL, to: string) {
        assert.equal(url.href, 'https://github.com' + base + r.path);
        writeFileSync(to, data);
        return to;
      },
    };
    Object.assign(up, {
      httpExecutor: transport,
      _testOnlyOptions: { platform: 'win32' },
      disableDifferentialDownload: true,
    });
    up.setFeedURL({ provider: 'github', owner: 'sample', repo: 'desktop' });
    const u = new Updates({
      dir,
      mode: 'installed',
      version: '1.0.0',
      source: trusted,
      driver: nsisDriver(up),
      publish: () => {},
    });
    const errors: Error[] = [];
    up.on('error', (e) => errors.push(e));
    await u.command({ channel, autoCheck: false, autoDownload: true });
    const status = await u.command('check');
    assert.deepEqual(errors, []);
    assert.equal(status.phase, 'ready', requests.join(', ') + ' ' + status.problem);
    assert.equal(status.next, version);
    assert.equal(up.autoInstallOnAppQuit, false);
    assert.equal(up.allowDowngrade, false);
  }
});
