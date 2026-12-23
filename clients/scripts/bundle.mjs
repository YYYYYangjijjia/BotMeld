import { verifyAppFiles } from './app-files.mjs';
import { appIcon } from './app-icon.mjs';
import { build } from 'esbuild';
import { releaseChannel, source } from '../electron/release.ts';
import { copyFile, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
await mkdir('build', { recursive: true });
releaseChannel(pkg.version);
const updates = source(process.env.BOTMELD_RELEASE_REPOSITORY, process.env.BOTMELD_UPDATE_PUBLIC_KEY);
const result = await build({
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  bundle: true,
  outdir: 'build',
  outExtension: { '.js': '.cjs' },
  external: ['electron'],
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  legalComments: 'inline',
  metafile: true,
});
// Include the licenses for the bundled main-process dependencies as well as the UI.
const modules = new Set(
  Object.keys(result.metafile.inputs)
    .map((p) => p.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1])
    .filter(Boolean),
);
const notices = [await readFile('build/ui/THIRD-PARTY.md', 'utf8')];
for (const dir of [...modules].sort()) {
  const { name, version, author, license: spdx } = JSON.parse(await readFile(dir + '/package.json', 'utf8'));
  const license = (await readdir(dir)).find((file) => /^licen[cs]e(\.\w+)?$/i.test(file));
  notices.push('## ' + name + ' ' + version);
  if (license) notices.push(await readFile(dir + '/' + license, 'utf8'));
  else if (spdx === 'MIT' && typeof author === 'string') {
    // lazy-val declares its MIT license and author only in package.json.
    const mit = await readFile('node_modules/ws/LICENSE', 'utf8');
    notices.push('MIT · ' + author, mit.slice(mit.indexOf('Permission is hereby granted')));
  } else throw Error('Missing license for ' + name);
}
await writeFile('build/ui/THIRD-PARTY.md', notices.join('\n\n'));
await copyFile('../LICENSE', 'build/LICENSE');
await writeFile('build/tray.png', appIcon(32));
await writeFile(
  'build/package.json',
  JSON.stringify({
    name: 'botmeld',
    productName: 'BotMeld',
    version: pkg.version,
    updates,
    author: 'BotMeld',
    license: 'SEE LICENSE IN LICENSE',
    private: true,
    main: 'main.cjs',
    description: 'BotMeld personal agent workspace',
  }),
);
verifyAppFiles(await readdir('build', { recursive: true }));
