import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { value, type Api, type Member } from './api.ts';
import type { PreviewCommand } from './platform.ts';

export const previewLimits = { minMiB: 512, defaultMiB: 1024, maxMiB: 8192 } as const;
export const MiB = 1024 * 1024;
const preference = 'botmeld.preview.limitMiB.v1';
export function validPreviewLimit(amount: number) {
  return Number.isInteger(amount) && amount >= previewLimits.minMiB && amount <= previewLimits.maxMiB;
}
function limitMiB() {
  try {
    const amount = Number(localStorage.getItem(preference));
    if (validPreviewLimit(amount)) return amount;
  } catch {
    // Online previews still work if the device blocks local preferences.
  }
  return previewLimits.defaultMiB;
}
const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
export const previewTag = (id: string) => hash(encoder.encode(id)).slice(0, 32);
type Origin = { bot?: string; project?: string; session?: string };

export function previewOrigin(member?: Member, projectId?: string): Origin {
  const project = projectId ?? (member?.scope.kind === 'project' ? member.scope.id : undefined);
  const bot = member?.role === 'worker' ? (member.managerId ?? member.creatorId) : member?.id;
  return {
    session: member?.sessionId ? previewTag(member.sessionId) : undefined,
    project: project ? previewTag(project) : undefined,
    bot: bot && !member?.quick && !member?.direct ? previewTag(bot) : undefined,
  };
}

// Files are private to the current native pairing. Never persist paths, URLs or
// credentials in the metadata. The first line is followed by the verified bytes.
function metadata(line: string) {
  try {
    const { name, checksum, key, bot, project, session, sourceHash } = JSON.parse(line);
    if (typeof name === 'string' && typeof checksum === 'string')
      return {
        name,
        checksum,
        key,
        sourceHash,
        session: typeof session === 'string' ? session : undefined,
        bot: typeof bot === 'string' ? bot : undefined,
        project: typeof project === 'string' ? project : undefined,
      };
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
  const items = result.items.map(({ header, ...file }) => {
    const parsed = header ? metadata(header) : undefined;
    const meta = parsed?.key === file.key ? parsed : undefined;
    return { ...file, name: meta?.name, bot: meta?.bot, project: meta?.project, session: meta?.session };
  });
  if (details) items.sort((a, b) => b.at - a.at);
  return {
    directory: result.directory,
    items,
    used: items.reduce((n, item) => n + item.size, 0),
    limitMiB: limitMiB(),
  };
}

type Directory = Awaited<ReturnType<typeof previewDirectory>>;
export function previewGroups(items: Directory['items'], by: 'bot' | 'project') {
  const groups = new Map<string, { tag: string; size: number; keys: string[] }>();
  for (const item of items) {
    const tag = item[by] ?? '';
    const group = groups.get(tag) ?? { tag, size: 0, keys: [] };
    group.size += item.size;
    group.keys.push(item.key);
    groups.set(tag, group);
  }
  return Array.from(groups.values()).sort((a, b) => b.size - a.size);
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

// Reserve a replacement once. Sort by last access only when space is needed.
async function trim(api: Api, list: Directory, incoming?: { key: string; size: number }) {
  let excess = list.used - list.limitMiB * MiB;
  if (incoming) excess += incoming.size - (list.items.find((item) => item.key === incoming.key)?.size ?? 0);
  if (excess <= 0) return;
  const keys: string[] = [];
  for (const item of list.items.sort((a, b) => a.at - b.at)) {
    if (item.key === incoming?.key) continue;
    keys.push(item.key);
    excess -= item.size;
    if (excess <= 0) break;
  }
  if (keys.length) await command(api, { kind: 'remove', keys });
}

export function setPreviewLimit(api: Api, amount: number) {
  return serialize(async () => {
    if (!validPreviewLimit(amount)) throw Error('invalid_preview_limit');
    const list = await previewDirectory(api, false);
    try {
      localStorage.setItem(preference, String(amount));
    } catch {
      throw Error('preview_limit_save_failed');
    }
    try {
      await trim(api, { ...list, limitMiB: amount });
    } catch {
      throw Error('preview_limit_cleanup_failed');
    }
  });
}

type PreviewSize = number | 'thumbnail';
const cacheKey = (identity: unknown[], size: PreviewSize) =>
  hash(encoder.encode(JSON.stringify([1, ...identity, size])));

async function readEntry(api: Api, key: string, size: PreviewSize) {
  const cached = await command(api, { kind: 'read', key }).catch(() => null);
  if (!(cached instanceof Uint8Array)) return;
  const end = cached.subarray(0, 1024).indexOf(10);
  const head = end > 0 && metadata(new TextDecoder().decode(cached.subarray(0, end)));
  if (!head || head.key !== key) return;
  const bytes = cached.subarray(end + 1);
  if (size === 'thumbnail' ? !bytes.length || bytes.length > 256 * 1024 : bytes.length !== size) return;
  if (hash(bytes) === head.checksum) return { head, bytes };
}

// Only immutable, submitted images have an identity available in offline
// history. The native store is already scoped to the paired instance/device.
type Picture = { id: string; name: string; bytes: number; removed?: boolean };
export function pictureIdentity(session: string, message: string, file: Picture) {
  return ['sent-image', session, message, file.id, file.name, file.bytes];
}

export async function localPicture(api: Api, session: string, message: string, file: Picture,
  variant: 'thumbnail' | 'original', valid: () => boolean) {
  if (!session || !message || file.removed || !valid() || !api.platform.previewCache) return;
  const epoch = generation;
  const size = variant === 'thumbnail' ? 'thumbnail' : file.bytes;
  const entry = await readEntry(api, cacheKey(pictureIdentity(session, message, file), size), size);
  if (entry && epoch === generation && valid() && entry.head.session === previewTag(session)) return entry.bytes;
}

// Generic file requests still require current authorization and version checks.
// A full disk, OS eviction or a damaged entry must not break an online preview.
export async function cachedPreview(
  api: Api,
  identity: unknown[],
  name: string,
  size: PreviewSize,
  valid: () => boolean,
  authorize: () => Promise<void>,
  download: () => Promise<Uint8Array<ArrayBuffer>>,
  { expectedHash, sourceHash, origin = {} }: { expectedHash?: string; sourceHash?: string; origin?: Origin } = {},
) {
  if (!valid()) throw Error('connection_lost');
  if (!api.platform.previewCache) return download();
  const epoch = generation;
  const key = cacheKey(identity, size);
  const entry = await readEntry(api, key, size);
  if (!valid()) throw Error('connection_lost');
  let reuse: Uint8Array<ArrayBuffer> | undefined;
  if (entry && epoch === generation && (!expectedHash || expectedHash === entry.head.checksum) &&
      (!sourceHash || sourceHash === entry.head.sourceHash)) {
    const { head, bytes } = entry;
    await authorize();
    if (!valid()) throw Error('connection_lost');
    if (epoch === generation) {
      // Upgrade legacy headers on the next authorized hit. Shared project
      // files keep one copy and the first known originating Bot.
      if (head.session || (head.bot && head.bot !== origin.bot) ||
          (head.project && head.project !== origin.project) ||
          (!origin.session && (!origin.bot || head.bot) && (!origin.project || head.project))) return bytes;
      origin = { ...origin, bot: head.bot ?? origin.bot, project: head.project ?? origin.project };
      reuse = bytes;
    }
  }
  const bytes = reuse ?? (await download());
  if (!valid()) throw Error('connection_lost');
  const header = encoder.encode(
    JSON.stringify({ key, name, checksum: expectedHash ?? hash(bytes), sourceHash, ...origin }) + '\n',
  );
  if (header.length <= 1024 && epoch === generation) {
    await serialize(async () => {
      if (!valid() || epoch !== generation) return;
      const list = await previewDirectory(api, false);
      if (header.length + bytes.length > list.limitMiB * MiB) return;
      const packed = new Uint8Array(header.length + bytes.length);
      packed.set(header);
      packed.set(bytes, header.length);
      await trim(api, list, { key, size: packed.length });
      if (valid() && epoch === generation) await command(api, { kind: 'write', key, bytes: packed });
    }).catch(() => {
      /* Cache is optional. The verified original is still usable. */
    });
  }
  if (!valid()) throw Error('connection_lost');
  return bytes;
}
