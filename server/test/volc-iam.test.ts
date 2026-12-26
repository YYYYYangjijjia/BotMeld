import assert from 'node:assert/strict';
import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { takeVolcIam } from '../src/volc-iam.ts';

test('optional IAM is consumed before constructing child environments, separately from speech', () => {
  const env = { BOTMELD_DOUBAO_API_KEY: 'speech' };
  assert.equal(takeVolcIam(env), undefined);
  const pair = { ...env, BOTMELD_VOLC_BILLING_AK: 'one', BOTMELD_VOLC_BILLING_SK: 'two' };
  assert.deepEqual(takeVolcIam(pair), { accessKey: 'one', secretKey: 'two' });
  assert.deepEqual(pair, env);
});

test('a single private IAM source, no execution, no mixing keys or following links', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-iam-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'private.env');
  const env = () => ({ BOTMELD_VOLC_IAM_FILE: file, BOTMELD_VOLC_BILLING_SK: 'old' });
  writeFileSync(file, 'BOTMELD_VOLC_BILLING_AK=one\n', { mode: 0o600 });
  const incomplete = env();
  assert.throws(() => takeVolcIam(incomplete), /missing_iam/);
  assert.deepEqual(incomplete, {});
  writeFileSync(file, 'BOTMELD_VOLC_BILLING_AK=one\nBOTMELD_VOLC_BILLING_SK=two\nEXTRA=ignored\n');
  const active = env();
  assert.deepEqual(takeVolcIam(active), { accessKey: 'one', secretKey: 'two' });
  assert.deepEqual(active, {});
  chmodSync(file, 0o640);
  assert.throws(() => takeVolcIam(env()), /private_env_file_required/);
  chmodSync(file, 0o600);
  symlinkSync(file, join(dir, 'sym'));
  assert.throws(() => takeVolcIam({}, join(dir, 'sym')), /private_env_file_required/);
  linkSync(file, join(dir, 'hard'));
  assert.throws(() => takeVolcIam(env()), /private_env_file_required/);
});
