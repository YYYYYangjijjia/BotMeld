import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareHttps } from '../scripts/prepare-https.ts';

test('prepare both Nginx snippets in a new private directory without changing the backend path', t => {
  const sample = prepareHttps([]);
  t.after(() => rmSync(sample, { recursive: true }));
  const custom = prepareHttps(['/apps/bots', '51480']);
  t.after(() => rmSync(custom, { recursive: true }));
  assert.notEqual(sample, custom);
  assert.equal(statSync(custom).mode & 0o077, 0);
  for (const name of ['nginx-http.conf', 'nginx-location.conf']) {
    assert.deepEqual(readFileSync(join(sample, name)), readFileSync(new URL('../deploy/' + name, import.meta.url)));
    assert.equal(statSync(join(custom, name)).mode & 0o077, 0);
  }
  const http = readFileSync(join(custom, 'nginx-http.conf'), 'utf8');
  const site = readFileSync(join(custom, 'nginx-location.conf'), 'utf8');
  assert.ok(http.includes('/apps/bots/v1/pair $binary_remote_addr;'));
  assert.ok(site.includes('location ^~ /apps/bots/v1/ {'));
  assert.ok(site.includes('proxy_pass http://127.0.0.1:51480/v1/;'));
  assert.doesNotMatch(http + site, /\/botmeld|47380/);
});

test('HTTPS template arguments cannot inject directives, traverse paths or select reserved ports', () => {
  for (const path of ['/', 'abc', '//abc', '/a/../x', '/.', '/a/', '/$host', '/a;return', '/a\nb', '/a#b'])
    assert.throws(() => prepareHttps([path]), /Usage/);
  for (const port of ['0', '443', '8443', '65536', '1024;','01234'])
    assert.throws(() => prepareHttps(['/bots', port]), /Usage/);
  assert.throws(() => prepareHttps(['/bots', '47380', 'extra']), /Usage/);
});
