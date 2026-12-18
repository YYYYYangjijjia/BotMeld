import { createPublicKey, createHash, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { gt, valid } from 'semver';
import { serverProtocol } from '../src/platform.ts';

export type Source = { repository: string; publicKey: string };
export type Channel = 'stable' | 'beta';
export function releaseChannel(version: string): Channel {
  if (
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(version) ||
    valid(version) !== version
  )
    throw Error('invalid_version');
  return version.includes('-') ? 'beta' : 'stable';
}
export function source(repository?: string, publicKey?: string): Source | undefined {
  if (!repository && !publicKey) return;
  if (
    !repository ||
    !/^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(repository) ||
    /\/\.{1,2}$/.test(repository) ||
    !publicKey ||
    !/^[a-z\d+/]{59}=$/i.test(publicKey)
  )
    throw Error('invalid_update_source');
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('invalid_public_key');
  return { repository, publicKey };
}
export const setupName = (version: string) => `BotMeld-Setup-${version}-x64.exe`;
export async function sha512(file: string) {
  const hash = createHash('sha512');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('base64');
}
export type Release = {
  version: string;
  path: string;
  sha512: string;
  files: { url: string; sha512: string; size: number }[];
  serverProtocol: number;
  signature?: string;
  tag?: string;
  packages?: unknown;
};
// Sign the actual install decision, independent of YAML serialization and GitHub's release notes.
export function signedFields(repository: string, r: Release) {
  return Buffer.from(
    JSON.stringify([
      'botmeld/windows/x64/v1',
      repository,
      r.version,
      r.serverProtocol,
      r.path,
      r.files[0].size,
      r.sha512,
    ]),
  );
}
export function verifyRelease(source: Source, r: Release, channel: Channel, current?: string) {
  const file = r.files?.[0];
  if (
    (releaseChannel(r.version) === 'beta' && channel !== 'beta') ||
    (current && (!gt(r.version, current) || r.tag !== 'v' + r.version)) ||
    !Number.isSafeInteger(r.serverProtocol) ||
    r.path !== setupName(r.version) ||
    r.packages != null ||
    !Array.isArray(r.files) ||
    r.files.length !== 1 ||
    !file ||
    Object.keys(file).some((k) => !['url', 'size', 'sha512'].includes(k)) ||
    file.url !== r.path ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.sha512 !== r.sha512 ||
    !/^[a-z\d+/]{86}==$/i.test(r.sha512) ||
    typeof r.signature !== 'string' ||
    !/^[a-z\d+/]{86}==$/i.test(r.signature) ||
    !verify(
      null,
      signedFields(source.repository, r),
      {
        key: Buffer.from(source.publicKey, 'base64'),
        type: 'spki',
        format: 'der',
      },
      Buffer.from(r.signature, 'base64'),
    )
  )
    throw Error('untrusted_update');
  if (r.serverProtocol !== serverProtocol) throw Error('incompatible_update');
}
