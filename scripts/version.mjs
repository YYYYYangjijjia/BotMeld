// clients/package.json drives Windows update feeds. Check the other manifests
// without requiring any installed npm packages or rewriting lock dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const version = JSON.parse(read('clients/package.json')).version;
export function iosVersion(value) {
  const match = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-beta\.[1-9]\d*)?$/.exec(value);
  assert(match, 'Expected X.Y.Z or X.Y.Z-beta.N');
  return match[1];
}
export function checkVersion() {
  const mobile = iosVersion(version);
  for (const dir of ['clients', 'server']) {
    const manifest = JSON.parse(read(dir + '/package.json'));
    const lock = JSON.parse(read(dir + '/package-lock.json'));
    for (const item of [manifest, lock, lock.packages['']]) {
      assert.equal(item.version, version, dir + ' version mismatch');
    }
  }
  const project = read('clients/ios/App/App.xcodeproj/project.pbxproj');
  const targets = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)];
  assert(targets.length >= 2 && targets.every(m => m[1] === mobile), 'iOS marketing version mismatch');
  return version;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const value = checkVersion();
  console.log(process.argv[2] === '--ios' ? iosVersion(value) : value);
}
