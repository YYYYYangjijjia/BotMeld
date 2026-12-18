import { packager } from '@electron/packager';
import { sign } from '@electron/windows-sign';
import { build, Platform, Arch } from 'electron-builder';
import { setupName, source } from '../electron/release.ts';
import {
  flipFuses,
  getCurrentFuseWire,
  FuseVersion,
  FuseState,
  FuseV1Options as Fuse,
} from '@electron/fuses';
import { listPackage, getRawHeader, extractFile } from '@electron/asar';
import { Resvg } from '@resvg/resvg-js';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { ZipFile } from 'yazl';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.env.BOTMELD_OUTPUT ?? join(root, 'out'));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const metadata = JSON.parse(await readFile(join(root, 'build/package.json'), 'utf8'));
const feed = source(process.env.BOTMELD_RELEASE_REPOSITORY, process.env.BOTMELD_UPDATE_PUBLIC_KEY);
assert.equal(metadata.version, pkg.version);
assert.deepEqual(metadata.updates, feed, 'Rebuild the application with the same update source');
const publisher = process.env.BOTMELD_WINDOWS_PUBLISHER;
if (publisher || process.env.CSC_LINK || process.env.CSC_KEY_PASSWORD) {
  assert.ok(
    publisher && process.env.CSC_LINK && process.env.CSC_KEY_PASSWORD && process.platform === 'win32',
    'Windows signing requires a publisher, local certificate file and password on Windows',
  );
}
const electronVersion = pkg.devDependencies.electron;
const zipName = 'BotMeld-' + pkg.version + '-windows-x64.zip';
const electronZipDir = process.env.ELECTRON_ZIP_DIR;
async function sha256(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}
if (electronZipDir) {
  const sums = JSON.parse(await readFile(join(root, 'node_modules/electron/checksums.json'), 'utf8'));
  const name = `electron-v${electronVersion}-win32-x64.zip`;
  assert.equal(await sha256(join(electronZipDir, name)), sums[name], 'Electron runtime failed checksum');
}

// One embedded PNG per scale, including a 256px Explorer icon.
async function iconFile() {
  const svg = (await readFile(join(root, 'public/mark.svg'), 'utf8'))
    .replace(
      '><path',
      '><rect width="28" height="28" rx="6" fill="#f6f9ff"/><g transform="translate(2 2) scale(.85)"><path',
    )
    .replace('</svg>', '</g></svg>');
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const icons = sizes.map((size, index) => {
    const image = Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());
    const n = 6 + 16 * index;
    header[n] = header[n + 1] = size % 256;
    header.writeUInt16LE(1, n + 4);
    header.writeUInt16LE(32, n + 6);
    header.writeUInt32LE(image.length, n + 8);
    header.writeUInt32LE(offset, n + 12);
    offset += image.length;
    return image;
  });
  return Buffer.concat([header, ...icons]);
}
const fuses = {
  version: FuseVersion.V1,
  [Fuse.RunAsNode]: false,
  [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
  [Fuse.EnableNodeCliInspectArguments]: false,
  [Fuse.EnableEmbeddedAsarIntegrityValidation]: true,
  [Fuse.OnlyLoadAppFromAsar]: true,
  [Fuse.GrantFileProtocolExtraPrivileges]: false,
};
async function verify(dir, exe) {
  const wire = await getCurrentFuseWire(exe);
  for (const [i, enabled] of Object.entries(fuses))
    if (i !== 'version') {
      assert.equal(
        wire[i],
        enabled ? FuseState.ENABLE : FuseState.DISABLE,
        'Missing Electron fuse ' + Fuse[i],
      );
    }
  const data = await readFile(exe);
  const pe = data.readUInt32LE(0x3c);
  assert.equal(data.toString('ascii', pe, pe + 2), 'PE');
  assert.equal(data.readUInt16LE(pe + 4), 0x8664);
  const { entries } = NtExecutableResource.from(NtExecutable.from(data));
  assert.equal(Resource.IconGroupEntry.fromEntries(entries)[0].icons.length, 9);
  const integrity = entries.find((entry) => entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR');
  const asar = join(dir, 'resources', 'app.asar');
  const value = createHash('sha256').update(getRawHeader(asar).headerString).digest('hex');
  assert.deepEqual(JSON.parse(Buffer.from(integrity.bin).toString('utf8')), [
    { alg: 'SHA256', file: 'resources\\app.asar', value },
  ]);
  const files = listPackage(asar).map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    files.every((file) =>
      /^\/(LICENSE|main\.cjs|preload\.cjs|package\.json|ui(\/(?:index\.html|mark\.svg|THIRD-PARTY\.md|assets(\/[\w.-]+\.(?:css|js))?))?)$/.test(
        file,
      ),
    ),
    'Unexpected file in application',
  );
  for (const path of ['/main.cjs', '/preload.cjs', '/ui/index.html', '/ui/mark.svg', '/ui/THIRD-PARTY.md'])
    assert.ok(files.includes(path), path);
  const html = extractFile(asar, 'ui/index.html').toString('utf8');
  const packedMetadata = JSON.parse(extractFile(asar, 'package.json').toString('utf8'));
  assert.equal(packedMetadata.license, 'SEE LICENSE IN LICENSE');
  assert.deepEqual(extractFile(asar, 'LICENSE'), await readFile(join(root, '..', 'LICENSE')));
  assert.equal(packedMetadata.version, pkg.version);
  assert.deepEqual(packedMetadata.updates, feed);
  assert.match(html, /Content-Security-Policy/);
  for (const [, asset] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g))
    assert.ok(files.includes('/ui/' + asset), asset);
  console.log('Checked PE x64, 9 icon sizes, ASAR hash, packaged files and 6 runtime fuses.');
}
async function zip(dir, target) {
  const archive = new ZipFile();
  const stream = pipeline(archive.outputStream, createWriteStream(target, { flags: 'wx' }));
  async function add(folder, prefix) {
    for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(folder, entry.name),
        key = prefix + '/' + entry.name;
      if (entry.isDirectory()) await add(path, key);
      else if (entry.isFile())
        archive.addFile(path, key, { compress: true, compressionLevel: 6, mode: 0o100644 });
      else throw Error('unexpected_file_type');
    }
  }
  archive.on('error', (e) => archive.outputStream.destroy(e));
  await add(dir, 'BotMeld');
  archive.end();
  await stream;
}
await mkdir(out, { recursive: true, mode: 0o750 });
const tmp = await mkdtemp(join(out, '.package-'));
try {
  const icon = join(tmp, 'BotMeld.ico');
  await writeFile(icon, await iconFile());
  const [dir] = await packager({
    dir: join(root, 'build'),
    out: tmp,
    platform: 'win32',
    arch: 'x64',
    name: 'BotMeld',
    executableName: 'BotMeld',
    appVersion: pkg.version,
    appCopyright: 'BotMeld',
    electronVersion,
    electronZipDir,
    icon,
    prune: false,
    asar: true,
    asarIntegrityDigest: true,
    win32metadata: { CompanyName: 'BotMeld', ProductName: 'BotMeld', FileDescription: 'BotMeld Desktop' },
  });
  const exe = join(dir, 'BotMeld.exe');
  await flipFuses(exe, fuses);
  await verify(dir, exe);
  if (publisher)
    await sign({
      files: [exe],
      certificateFile: process.env.CSC_LINK,
      certificatePassword: process.env.CSC_KEY_PASSWORD,
    });
  const text = async (path) => (await readFile(join(root, path), 'utf8')).replace(/\r?\n/g, '\r\n');
  await writeFile(join(dir, 'Connect.cmd'), await text('scripts/Connect.cmd'));
  await writeFile(join(dir, '快速开始.txt'), '\ufeff' + (await text('scripts/windows.txt')));
  await writeFile(join(dir, 'NOTICES.txt'), await text('build/ui/THIRD-PARTY.md'));
  // Electron ships its own LICENSE beside the executable. Keep it intact.
  await writeFile(join(dir, 'BotMeld-LICENSE.txt'), await readFile(join(root, '..', 'LICENSE')), {
    flags: 'wx',
  });
  const target = join(tmp, zipName);
  await zip(dir, target);
  // The ZIP has no installer marker. Trust settings live in the integrity-checked ASAR.
  await writeFile(
    join(dir, 'resources', 'app-update.yml'),
    JSON.stringify({
      updaterCacheDirName: 'botmeld-updater',
      ...(publisher ? { publisherName: [publisher] } : {}),
    }),
  );
  const setup = setupName(pkg.version);
  await build({
    targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
    projectDir: root,
    prepackaged: dir,
    publish: 'never',
    config: {
      appId: 'app.botmeld.desktop',
      productName: 'BotMeld',
      electronVersion,
      directories: { app: 'build', buildResources: 'public', output: tmp },
      publish: null,
      forceCodeSigning: !!publisher,
      win: {
        icon,
        executableName: 'BotMeld',
        ...(publisher ? { signtoolOptions: { publisherName: publisher } } : {}),
      },
      nsis: {
        artifactName: setup,
        oneClick: false,
        allowToChangeInstallationDirectory: true,
        allowElevation: false,
        perMachine: false,
        deleteAppDataOnUninstall: false,
        installerIcon: icon,
        uninstallerIcon: icon,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        include: join(root, 'scripts', 'shortcuts.nsh'),
        differentialPackage: true,
      },
    },
  });
  for (const file of [zipName, setup, setup + '.blockmap']) {
    const digest = await sha256(join(tmp, file));
    await rename(join(tmp, file), join(out, file));
    await writeFile(join(out, file + '.sha256'), digest + '  ' + file + '\n');
    console.log(file + '  SHA256 ' + digest);
  }
} finally {
  // This run's unique staging folder only, never the configured output root.
  await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
}
