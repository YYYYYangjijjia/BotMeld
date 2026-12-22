// Only tracked release inputs. Never bundle the working directory or live state.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkVersion } from './version.mjs';

const version = checkVersion();
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(process.argv[2] ?? 'release');
const name = 'BotMeld-Server-' + version + '.tar.gz';
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
if (JSON.parse(git('show', 'HEAD:server/package.json')).version !== version)
  throw Error('Commit version changes before packaging');
const files = ['server/src', 'server/examples', 'server/scripts', 'server/test', 'server/deploy',
  'server/package.json', 'server/package-lock.json', 'server/tsconfig.json', 'server/README.md',
  'shared', 'LICENSE', 'SECURITY.md', 'docs'];
const archive = git('archive', '--format=tar.gz', '--prefix=BotMeld-Server-' + version + '/', 'HEAD', '--', ...files);
mkdirSync(dir, {recursive:true});
const sum = createHash('sha256').update(archive).digest('hex');
writeFileSync(join(dir, name), archive, {flag:'wx'});
writeFileSync(join(dir, name + '.sha256'), sum + '  ' + name + '\n', {flag:'wx'});
console.log(name, sum);
