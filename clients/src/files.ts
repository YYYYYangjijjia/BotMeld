import { sha256 as digest } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { cachedPreview, previewOrigin } from './preview-cache.ts';
import { operationId, type Api, type Results, type Message, type Member } from './api.ts';

export type Part = NonNullable<Message['attachments']>[number];
export type Stored = Results['attachments']['items'][number];
export type Picked = { id: string; file: File };
export const maxFile = 32 * 1024 * 1024;
export function sizeLabel(n: number) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1024 / 1024).toFixed(1) + ' MiB';
}
export function encode(bytes: Uint8Array) {
  let binary = '';
  for (let n = 0; n < bytes.length; n += 8192) binary += String.fromCharCode(...bytes.subarray(n, n + 8192));
  return btoa(binary);
}
export function attachmentLimits(limits?: { fileLimit: number; countLimit: number }) {
  const cap = (value: number | undefined, fallback: number, max: number) =>
    value && Number.isSafeInteger(value) && value > 0 ? Math.min(max, value) : fallback;
  return {
    fileLimit: cap(limits?.fileLimit, maxFile, 512 * 1024 * 1024),
    countLimit: cap(limits?.countLimit, 8, 64),
  };
}

// The resume protocol needs a digest before the first chunk. Two bounded
// passes over the original File avoid retaining a full-resolution copy in JS.
async function slice(file: File, at: number, length: number) {
  const part = await file
    .slice(at, at + length)
    .arrayBuffer()
    .catch(() => {
      throw new Error('file_unavailable');
    });
  if (part.byteLength !== Math.min(length, file.size - at)) throw Error('file_unavailable');
  return new Uint8Array(part);
}

export async function upload(
  api: Api,
  sessionId: string,
  p: Picked,
  valid: () => boolean,
  progress: (bytes: number) => void,
): Promise<Part> {
  const { id, file } = p;
  const checksum = digest.create();
  const block = 512 * 1024;
  for (let at = 0; at < file.size; at += block) {
    if (!valid()) throw Error('connection_lost');
    checksum.update(await slice(file, at, block));
  }
  const hash = bytesToHex(checksum.digest());
  if (!valid()) throw new Error('connection_lost');
  let res = await api.call('upload', {
    kind: 'begin',
    id,
    sessionId,
    name: file.name,
    bytes: file.size,
    hash,
  });
  let previous = -1;
  for (;;) {
    if (!valid()) throw new Error('connection_lost');
    if (
      res.id !== id ||
      !('ready' in res) ||
      !Number.isSafeInteger(res.offset) ||
      res.offset <= previous ||
      res.offset > file.size
    )
      throw new Error('attachment_offset');
    const { offset, chunk, ready } = res;
    progress(offset);
    if (ready && offset === file.size) break;
    if (offset >= file.size || !Number.isSafeInteger(chunk) || chunk < 1 || chunk > 256 * 1024)
      throw new Error('attachment_offset');
    previous = offset;
    const content = encode(await slice(file, offset, chunk));
    if (!valid()) throw Error('connection_lost');
    res = await api.call('upload', { kind: 'append', id, offset, content });
  }
  return { id, name: file.name, bytes: file.size };
}

export async function readFile(
  api: Api,
  item: Stored,
  valid: () => boolean,
  progress: (bytes: number) => void,
  source?: Member,
) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > maxFile)
    throw new Error('attachment_size');
  return cachedPreview(
    api,
    ['attachment', item.sessionId, item.id, item.hash],
    item.name,
    item.bytes,
    valid,
    async () => {
      const latest = (await api.call('attachments', { id: item.id })).items[0];
      if (
        !latest?.messageId ||
        latest.id !== item.id ||
        latest.hash !== item.hash ||
        latest.sessionId !== item.sessionId
      )
        throw Error('attachment_changed');
    },
    () => downloadAttachment(api, item, valid, progress),
    { expectedHash: item.hash, origin: previewOrigin(source) },
  );
}

async function downloadAttachment(
  api: Api,
  item: Stored,
  valid: () => boolean,
  progress: (n: number) => void,
) {
  const reader = operationId();
  const result = new Uint8Array(item.bytes);
  const checksum = digest.create();
  for (let offset = 0; offset < item.bytes; ) {
    if (!valid()) throw new Error('connection_lost');
    const res = await api.call('upload', {
      kind: 'read',
      id: item.id,
      offset,
      reader,
    });
    if (
      res.id !== item.id ||
      !('content' in res) ||
      !res.content ||
      res.offset !== offset ||
      res.content.length > 350000
    )
      throw new Error('attachment_changed');
    const binary = atob(res.content);
    if (offset + binary.length > item.bytes) throw new Error('attachment_changed');
    for (let i = 0; i < binary.length; i++) result[offset + i] = binary.charCodeAt(i);
    checksum.update(result.subarray(offset, offset + binary.length));
    offset += binary.length;
    progress(offset);
  }
  if (bytesToHex(checksum.digest()) !== item.hash) throw new Error('attachment_checksum');
  if (!valid()) throw new Error('connection_lost');
  return result;
}

export type ProjectEntry = Extract<Results['projectFiles'], { items: unknown }>['items'][number];
export type FileLocation =
  | { projectId: string; folder?: string }
  | { memberId: string; generated?: string }
  | { server: '1' };
export async function readProjectFile(
  api: Api,
  location: FileLocation,
  path: string,
  item: ProjectEntry,
  valid: () => boolean,
  progress: (offset: number) => void,
  { resolvedLink, source }: { resolvedLink?: boolean; source?: Member } = {},
) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > maxFile)
    throw new Error('project_file_too_large');
  const download = () => downloadProjectFile(api, location, path, item, valid, progress);
  if (!item.revision) return download();
  return cachedPreview(
    api,
    ['file', location, path, item.revision],
    item.name,
    item.bytes,
    valid,
    async () => {
      // The gallery has already resolved this exact file link on this open.
      if (resolvedLink) return;
      const parent = path.split('/').slice(0, -1).join('/');
      const listing = await api.call('projectFiles', {
        ...location,
        path: parent,
      });
      if (
        !('items' in listing) ||
        !listing.items.some((i) => i.name === item.name && i.revision === item.revision)
      )
        throw Error('project_file_changed');
    },
    download,
    { origin: previewOrigin(source, 'projectId' in location ? location.projectId : undefined) },
  );
}

async function downloadProjectFile(
  api: Api,
  location: FileLocation,
  path: string,
  item: ProjectEntry,
  valid: () => boolean,
  progress: (n: number) => void,
) {
  const result = new Uint8Array(item.bytes);
  let offset = 0;
  do {
    if (!valid()) throw new Error('connection_lost');
    const chunk = await api.call('projectFiles', {
      ...location,
      path,
      revision: item.revision,
      offset,
    });
    if (!valid()) throw new Error('connection_lost');
    if (
      !('content' in chunk) ||
      chunk.revision !== item.revision ||
      chunk.bytes !== item.bytes ||
      chunk.offset !== offset ||
      typeof chunk.content !== 'string' ||
      chunk.content.length > 350000
    )
      throw new Error('project_file_changed');
    const decoded = atob(chunk.content);
    if (decoded.length !== Math.min(256 * 1024, result.length - offset))
      throw new Error('project_file_changed');
    for (let i = 0; i < decoded.length; i++) result[offset + i] = decoded.charCodeAt(i);
    offset += decoded.length;
    progress(offset);
  } while (offset < result.length);
  if (!valid()) throw new Error('connection_lost');
  return result;
}
