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
  assert.equal(workflow.on.workflow_dispatch.inputs.intel.default, false);
  assert.equal(workflow.jobs.ipa['runs-on'], "${{ inputs.intel && 'macos-26-intel' || 'macos-26' }}");
  assert.match(workflow.jobs.ipa.if, /\[build-ios\]/);
  assert.doesNotMatch(file, /secrets\.|gh release/);
  assert.match(file, /actions\/upload-artifact@[a-f0-9]{40}/);
  assert.match(file, /out-ios\/source\.json/);
  assert.match(file, /out-ios\/\*\.ipa/);
});

test('only a published iOS pre-release advances the catalog automatically and leaves Windows Latest alone', () => {
  const job = (name: string) => load(readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8'));
  const catalog = job('ios-catalog');
  assert.deepEqual(catalog.on.release.types, ['published']);
  assert.equal(catalog.concurrency['cancel-in-progress'], false);
  assert.match(catalog.jobs.publish.if, /release\.prerelease && startsWith\(github\.event\.release\.tag_name, 'ios-v'\)/);
  assert.equal(catalog.jobs.publish.steps[0].with.ref, 'main');
  assert.match(catalog.jobs.publish.steps[1].run, /clients\/scripts\/ios-catalog\.py "\$TAG"/);
  const windows = job('windows-release');
  assert.deepEqual(windows.on.push.tags, ['v*']);
  assert.ok(windows.on.push['branches-ignore'].includes('ios-catalog'));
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
