import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

test('offline upgrade retention and rollback checks', { skip: process.platform !== 'linux' }, () => {
  execFileSync('python3', ['-IB', join(import.meta.dirname, 'upgrade_retention_test.py')]);
});
