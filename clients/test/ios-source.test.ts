import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { load } = createRequire(import.meta.url)('js-yaml');

test('the iOS job requires an explicit opt-in, with no release credentials or upload to Releases', () => {
  const file = readFileSync(new URL('../../.github/workflows/ios-device.yml', import.meta.url), 'utf8');
  const workflow = load(file);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.on.push.branches, ['codex/mobile-phase-1']);
  assert.ok(workflow.on.workflow_dispatch.inputs.ref);
  assert.match(workflow.jobs.ipa.if, /\[build-ios\]/);
  assert.doesNotMatch(file, /secrets\.|gh release/);
  assert.match(file, /actions\/upload-artifact@[a-f0-9]{40}/);
  assert.match(file, /out-ios\/source\.json/);
  assert.match(file, /out-ios\/\*\.ipa/);
});

test(
  'iOS archive and source verification use device, simulator, version and digest fixtures',
  { skip: process.platform === 'win32' && 'The iPhoneOS build runs on macOS and checks also run on Linux' },
  () => {
    const cwd = new URL('../', import.meta.url);
    execFileSync('bash', ['-n', 'scripts/ios-build.sh'], { cwd });
    execFileSync('python3', ['-B', 'test/ios-package.py'], { cwd });
  },
);
