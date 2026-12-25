import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verify } from './build-run.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bm-retain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const parent = join(root, 'tmp/builds');
  mkdirSync(parent, { recursive: true });
  const backup = join(root, 'runs', 'upgrade');
  mkdirSync(backup, { recursive: true });
  const version = '1.2.3';
  let seq = 1;
  function create(platform = 'ios') {
    const name = platform + '-' + String(seq++).padStart(6, '0');
    const dir = join(parent, name);
    mkdirSync(dir);
    for (const folder of ['tmp', 'work', 'checks']) mkdirSync(join(dir, folder));
    writeFileSync(join(dir, 'checks', 'verification.md'), 'ok');
    symlinkSync(backup, join(dir, 'work', 'dependencies'), 'dir');
    const meta = { name, platform, version, head: 'tested', ino: statSync(dir).ino };
    writeFileSync(join(dir, 'built.json'), JSON.stringify(meta));
    return dir;
  }
  const archive = join(root, 'runs/build-checks/ios');
  const finish = (dir, result = 'tested', status = 0, tag = 'ios-v1.2.3') =>
    verify(dir, tag, [process.execPath, '-e', 'process.exit(' + status + ')'], () => result, root);
  return { root, backup, archive, create, finish };
}

test('unpublished, mismatched, failed and non-owned directories stay intact', t => {
  const { root, backup, archive, create, finish } = fixture(t);
  const dir = create();
  assert.throws(() => finish(dir, 'different'));
  assert.throws(() => finish(dir, 'tested', 1));
  assert.throws(() => finish(dir, 'tested', 0, 'v1.2.3'));
  assert.throws(() => finish(backup));
  assert.ok(!existsSync(archive));
  const link = join(root, 'tmp/builds/ios-unsafe');
  symlinkSync(dir, link, 'dir');
  assert.throws(() => finish(link));
  assert.ok(existsSync(join(dir, 'checks/verification.md')));
});

test('only public verified builds rotate their own two receipts, leaving failures and other platforms alone', t => {
  const { root, backup, archive, create, finish } = fixture(t);
  const failed = create();
  const android = create('android');
  finish(android, 'tested', 0, 'android-v1.2.3');
  for (let i=0; i<3; ++i) {
    const dir = create();
    finish(dir);
    assert.ok(!existsSync(dir));
  }
  assert.ok(existsSync(failed) && existsSync(backup));
  assert.equal(readdirSync(join(root, 'runs/build-checks/android')).length, 1);
  const rounds = readdirSync(archive);
  assert.deepEqual(rounds, ['ios-000004', 'ios-000005']);
  for (const id of rounds) assert.deepEqual(readdirSync(join(archive, id)), ['verification.md', 'verified.json']);
});
