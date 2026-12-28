// Render both Nginx includes together. The operator installs reviewed copies.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function prepareHttps([prefix = '/botmeld', port = '47380', ...extra]: string[]) {
  if (extra.length || !/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(prefix) ||
      prefix.split('/').some(part => part === '.' || part === '..') ||
      !/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || port === '8443')
    throw Error('Usage: node server/scripts/prepare-https.ts [/botmeld] [47380]. Use a path prefix and a port from 1024 to 65535 except 8443.');

  const render = (name: string) => readFileSync(new URL('../deploy/' + name, import.meta.url), 'utf8')
    .replaceAll('/botmeld', prefix)
    .replace('127.0.0.1:47380/', '127.0.0.1:' + port + '/');
  const http = render('nginx-http.conf');
  const site = render('nginx-location.conf');
  const dir = mkdtempSync(join(tmpdir(), 'botmeld-nginx-'));
  writeFileSync(join(dir, 'nginx-http.conf'), http, { mode: 0o600, flag: 'wx' });
  writeFileSync(join(dir, 'nginx-location.conf'), site, { mode: 0o600, flag: 'wx' });
  return dir;
}

if (import.meta.main) {
  try {
    console.log(prepareHttps(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
