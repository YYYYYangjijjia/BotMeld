import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { value, type Api } from './api.ts';
import type { PreviewCommand } from './platform.ts';

export const previewLimit = 256 * 1024 * 1024;
const maxEntries = 512;
const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

// Files are private to the current native pairing. Never persist paths, URLs or
// credentials in the metadata. The first line is followed by the original bytes.
function metadata(line: string) {
  try {
    const { name, checksum, key } = JSON.parse(line);
    if (typeof name === 'string' && typeof checksum === 'string') return { name, checksum, key };
  } catch {
    /* Unreadable entries can still be selected and removed. */
  }
}
async function command(api: Api, request: PreviewCommand) {
  const invoke = api.platform.previewCache;
  if (!invoke) throw Error('cache_unavailable');
  return value(await invoke(request));
}
export async function previewDirectory(api: Api, details = true) {
  const result = await command(api, { kind: 'list', details });
  if (!result || !('items' in result)) throw Error('cache_unavailable');
  const items = result.items
    .map(({ header, ...file }) => ({
      ...file,
      name: header && metadata(header)?.name,
    }))
    .sort((a, b) => b.at - a.at);
  return {
    directory: result.directory,
    items,
    used: items.reduce((n, item) => n + item.size, 0),
  };
}

let generation = 0;
let writes = Promise.resolve();
function serialize(fn: () => Promise<void>) {
  const next = writes.then(fn);
  writes = next.catch(() => {});
  return next;
}
export function clearPreviews(api: Api, selected?: string[]) {
  generation++;
  return serialize(async () => {
    const keys = selected ?? (await previewDirectory(api, false)).items.map((item) => item.key);
    if (keys.length) await command(api, { kind: 'remove', keys });
  });
}

// Only after current authorization and version checks may the caller use a hit.
// A full disk, OS eviction or a damaged entry must not break an online preview.
export async function cachedPreview(
  api: Api,
  identity: unknown[],
  name: string,
  size: number,
  valid: () => boolean,
  authorize: () => Promise<void>,
  download: () => Promise<Uint8Array<ArrayBuffer>>,
  expectedHash?: string,
) {
  if (!valid()) throw Error('connection_lost');
  if (!api.platform.previewCache) return download();
  const epoch = generation;
  const key = hash(encoder.encode(JSON.stringify([1, ...identity, size])));
  const cached = await command(api, { kind: 'read', key }).catch(() => null);
  if (!valid()) throw Error('connection_lost');
  if (cached instanceof Uint8Array && epoch === generation) {
    const end = cached.subarray(0, 1024).indexOf(10);
    const head = end > 0 && metadata(new TextDecoder().decode(cached.subarray(0, end)));
    if (head && head.key === key && cached.length === size + end + 1) {
      const bytes = cached.subarray(end + 1);
      if ((!expectedHash || expectedHash === head.checksum) && hash(bytes) === head.checksum) {
        await authorize();
        if (!valid()) throw Error('connection_lost');
        if (epoch === generation) return bytes;
      }
    }
  }
  const bytes = await download();
  if (!valid()) throw Error('connection_lost');
  const header = encoder.encode(JSON.stringify({ key, name, checksum: expectedHash ?? hash(bytes) }) + '\n');
  if (header.length <= 1024 && epoch === generation) {
    await serialize(async () => {
      if (!valid() || epoch !== generation) return;
      const { items } = await previewDirectory(api, false);
      const packed = new Uint8Array(header.length + bytes.length);
      packed.set(header);
      packed.set(bytes, header.length);
      let remaining = previewLimit - packed.length;
      const keys = items
        .filter((item) => item.key !== key)
        .filter((item, i) => i >= maxEntries - 1 || (remaining -= item.size) < 0)
        .map((item) => item.key);
      if (keys.length) await command(api, { kind: 'remove', keys });
      if (valid() && epoch === generation) await command(api, { kind: 'write', key, bytes: packed });
    }).catch(() => {
      /* Cache is optional. The verified original is still usable. */
    });
  }
  if (!valid()) throw Error('connection_lost');
  return bytes;
}
