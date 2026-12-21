import test from 'node:test';
import assert from 'node:assert/strict';
import { checkVersion, iosVersion } from './version.mjs';

test('source version matches the client, server, locks and iOS targets', () => {
  assert.ok(checkVersion());
});

test('iOS uses a numeric version independently of the Windows Beta feed', () => {
  assert.equal(iosVersion('0.4.0'), '0.4.0');
  assert.equal(iosVersion('0.5.0-beta.2'), '0.5.0');
  for (const bad of ['0.4', '01.4.0', 'v0.4.0', '0.4.0-beta', '0.4.0-beta.0', '0.4.0-rc.1'])
    assert.throws(() => iosVersion(bad));
});
