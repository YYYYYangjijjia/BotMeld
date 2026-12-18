import { test } from 'node:test';
import assert from 'node:assert/strict';
import { address, viewable } from '../src/browser.ts';

test('browser address defaults to HTTPS and never silently turns private phrases into web searches', () => {
  assert.equal(address(' example.com/one ')?.href, 'https://example.com/one');
  assert.equal(address('localhost:3000/one')?.href, 'http://localhost:3000/one');
  assert.equal(address('localhost:443/one')?.href, 'http://localhost:443/one');
  assert.equal(address('https:////example.org/'), undefined);
  assert.ok(viewable(address('http://127.0.0.1:81/')!));
  assert.ok(viewable(address('http://[::1]/')!));
  assert.ok(!viewable(address('http://example.com/')!));
  assert.ok(!viewable(address('http://localhost.invalid/')!));
  for (const raw of [
    '',
    'secret',
    'what did I say',
    'C:/Windows',
    'file:///tmp/a',
    'data:,bad',
    'about:blank',
    'botmeld://workspace/',
    'ftp://example.com',
    'javascript:alert(1)',
    'https://a:b@example.com',
    'https://ex\u202eample.com',
    'https://ex\nample.com',
    'https://example.com/' + 'a'.repeat(5000),
  ]) {
    assert.equal(address(raw), undefined, raw.slice(0, 32));
  }
});
