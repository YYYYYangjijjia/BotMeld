import { createPrivateKey, sign, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { dump, load } from 'js-yaml';
import {
  releaseChannel,
  setupName,
  sha512,
  signedFields,
  source,
  verifyRelease,
} from '../electron/release.ts';
import { serverProtocol } from '../src/platform.ts';

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.env.BOTMELD_OUTPUT ?? join(root, 'out'));
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const app = JSON.parse(await readFile(join(root, 'build/package.json'), 'utf8'));
const feed = source(process.env.BOTMELD_RELEASE_REPOSITORY, process.env.BOTMELD_UPDATE_PUBLIC_KEY);
const channel = releaseChannel(version);
const name = setupName(version);
assert.equal(app.version, version);
assert.deepEqual(app.updates, feed);
if (process.env.BOTMELD_RELEASE_TAG) {
  assert.equal(process.env.BOTMELD_RELEASE_TAG, 'v' + version, 'Release tag must match clients/package.json');
  assert.ok(feed, 'Release builds require a trusted source');
}
for (const asset of [name, name + '.blockmap', `BotMeld-${version}-windows-x64.zip`]) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(join(out, asset))) hash.update(bytes);
  assert.ok((await stat(join(out, asset))).size > 0);
  assert.equal(
    (await readFile(join(out, asset + '.sha256'), 'utf8')).trim(),
    hash.digest('hex') + '  ' + asset,
  );
}
const path = join(out, name);
const digest = await sha512(path);
const manifest = {
  version,
  files: [{ url: name, sha512: digest, size: (await stat(path)).size }],
  path: name,
  sha512: digest,
  releaseDate: new Date().toISOString(),
  serverProtocol,
};
const secret = process.env.BOTMELD_UPDATE_PRIVATE_KEY;
if (feed || secret) {
  assert.ok(feed && secret, 'Signed updates require the repository and matching Ed25519 key pair');
  const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), type: 'pkcs8', format: 'der' });
  assert.equal(key.asymmetricKeyType, 'ed25519');
  manifest.signature = sign(null, signedFields(feed.repository, manifest), key).toString('base64');
}
const yaml = dump(manifest, { lineWidth: -1 });
if (feed) verifyRelease(feed, load(yaml), channel);
const filename = channel === 'stable' ? 'latest.yml' : 'beta.yml';
await writeFile(join(out, filename), yaml);
console.log(filename, feed ? 'signature verified' : 'local preview only · updates disabled');
