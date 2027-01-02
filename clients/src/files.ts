import { sha256 as digest } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { cachedPreview, pictureIdentity, previewOrigin, previewTag } from './preview-cache.ts';
import { operationId, type Api, type Results, type Message, type Member, type Home } from './api.ts';

export type Part = NonNullable<Message['attachments']>[number];
export type Stored = Results['attachments']['items'][number];
export type Picked = { id: string; file: File };
export const maxFile = 32 * 1024 * 1024;
export const isChatPicture = (name: string, size: number) =>
  size > 0 && size <= maxFile && /\.(png|jpe?g|webp|gif|avif)$/i.test(name);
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
export function canAttach(
  member: Pick<Member, 'role' | 'pinned' | 'archived' | 'taskId' | 'departure' | 'provider' | 'quick'>,
  home: Pick<Home, 'managedAttachments' | 'workerResidency'>,
) {
  if (member.taskId || member.departure || (member.provider && (member.quick || !home.managedAttachments)))
    return false;
  return member.role === 'bot' || (!!home.workerResidency && !!member.pinned && !member.archived);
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

export async function checkRaster(source: Blob) {
  const magic = String.fromCharCode(...new Uint8Array(await source.slice(0, 12).arrayBuffer()));
  if (!/^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF....WEBP|....ftypavi[fs])/s.test(magic))
    throw Error('unsupported_picture');
}

// The selected File is never replaced. Only this small derivative enters the
// preview cache until the user explicitly opens the original.
export async function shrinkPicture(source: Blob) {
  await checkRaster(source);
  const bitmap = await createImageBitmap(source);
  try {
    if (bitmap.width * bitmap.height > 40_000_000) throw Error('image_too_large');
    const canvas = document.createElement('canvas');
    // Keep screenshot text legible in the viewer. The strip alone crops.
    const limit = 160 * 1024;
    // Start at the original resolution for ordinary desktop/phone captures.
    // Cap a single encoding surface at about 16 MiB of RGBA pixels.
    const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height),
      Math.sqrt(4_194_304 / (bitmap.width * bitmap.height)));
    const ctx = canvas.getContext('2d')!;
    for (const factor of [1, .82, .64, .48, .32, .22]) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale * factor));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale * factor));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const pack = (type: string, quality: number) =>
        new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
      let blob = await pack('image/webp', .8);
      if (blob && blob.size <= limit) return new Uint8Array(await blob.arrayBuffer());
      // WebKit may return PNG when WebP encoding is not available.
      const jpeg = blob?.type !== 'image/webp';
      if (jpeg) {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      blob = await pack(jpeg ? 'image/jpeg' : 'image/webp', jpeg ? .76 : .70);
      if (blob && blob.size <= limit) return new Uint8Array(await blob.arrayBuffer());
    }
    throw Error('preview_unavailable');
  } finally {
    bitmap.close();
  }
}

export type PendingPicture = Promise<Uint8Array<ArrayBuffer> | undefined>;

// Encode one image at a time. The upload and post do not wait on image decoding.
// A failed encode still leaves the original attachment available.
export function preparePictures(files: Picked[]) {
  const pending = new Map<string, PendingPicture>();
  let last: PendingPicture = Promise.resolve(undefined);
  for (const { id, file } of files) {
    if (!isChatPicture(file.name, file.size)) continue;
    last = last.then(() => pending.has(id) ? shrinkPicture(file) : undefined).catch(() => undefined);
    pending.set(id, last);
  }
  return pending;
}

// Optional transfers run after the original upload. A missed preview must
// never turn an accepted message into a failed send or replay it.
export async function sharePictures(api: Api, pictures: Map<string, PendingPicture>, valid: () => boolean) {
  for (const [id, pending] of Array.from(pictures)) {
    const bytes = await pending;
    if (!valid()) break;
    if (!bytes) continue;
    try {
      await api.call('upload', { kind: 'putThumbnail', id, content: encode(bytes) });
    } catch {
      // Other devices fall back to the ordinary attachment link.
    }
  }
}

export async function readFile(
  api: Api,
  item: Stored,
  valid: () => boolean,
  progress: (bytes: number) => void,
  source?: Member,
  cacheOnly = false,
) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > maxFile)
    throw new Error('attachment_size');
  return cachedPreview(
    api,
    item.messageId && isChatPicture(item.name, item.bytes)
      ? pictureIdentity(item.sessionId, item.messageId, item)
      : ['attachment', item.sessionId, item.id, item.hash],
    item.name,
    item.bytes,
    valid,
    async () => {
      const latest = (await api.call('attachments', { id: item.id })).items[0];
      if (
        !latest?.messageId ||
        latest.id !== item.id ||
        latest.messageId !== item.messageId ||
        latest.hash !== item.hash ||
        latest.sessionId !== item.sessionId
      )
        throw Error('attachment_changed');
    },
    async () => {
      if (cacheOnly) throw Error('preview_not_cached');
      return downloadAttachment(api, item, valid, progress);
    },
    { expectedHash: item.hash, origin: { ...previewOrigin(source), session: previewTag(item.sessionId) } },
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
  | { server: '1' | 'hidden' | 'host' };

export function childPath(path: string, name: string) {
  return path && path !== '/' ? path + '/' + name : path + name;
}

export function filePart(api: Api, location: FileLocation, path: string, revision: string | undefined, offset: number) {
  const payload = { ...location, path, revision, offset };
  return 'server' in location && location.server === 'host'
    ? api.call('hostFiles', { ...payload, action: 'read' })
    : api.call('projectFiles', payload);
}

export async function projectRange(api: Api, location: FileLocation, path: string, item: ProjectEntry, offset: number) {
  const chunk = await filePart(api, location, path, item.revision, offset);
  if (!('content' in chunk) || chunk.revision !== item.revision || chunk.bytes !== item.bytes ||
      chunk.offset !== offset || typeof chunk.content !== 'string' || chunk.content.length > 350000)
    throw Error('project_file_changed');
  const binary = atob(chunk.content);
  if (binary.length !== Math.min(256 * 1024, item.bytes - offset)) throw Error('project_file_changed');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function readProjectFile(
  api: Api,
  location: FileLocation,
  path: string,
  item: ProjectEntry,
  valid: () => boolean,
  progress: (offset: number) => void,
  { resolvedLink, source, cachedOnly }: { resolvedLink?: boolean; source?: Member; cachedOnly?: boolean } = {},
) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > maxFile)
    throw new Error('project_file_too_large');
  const download = () => {
    if (cachedOnly) throw Error('preview_not_cached');
    return downloadProjectFile(api, location, path, item, valid, progress);
  };
  if (!item.revision || ('server' in location && location.server !== '1')) return download();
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
  // Each read is pinned to one revision. Keep several offsets in flight
  // to avoid a full network round trip between successive chunks.
  const part = 256 * 1024;
  let next = 0, received = 0, stopped = false;
  const pump = async () => {
    while (!stopped && next < Math.max(1, item.bytes)) {
      if (!valid()) throw new Error('connection_lost');
      const offset = next;
      next += part;
      const decoded = await projectRange(api, location, path, item, offset);
      if (stopped) return;
      if (!valid()) throw new Error('connection_lost');
      result.set(decoded, offset);
      received += decoded.length;
      progress(received);
    }
  };
  try {
    const slots = item.revision ? Math.min(3, Math.ceil(item.bytes / part)) : 1;
    await Promise.all(Array.from({length: Math.max(1, slots)}, pump));
  } finally {
    stopped = true;
  }
  if (!valid()) throw new Error('connection_lost');
  return result;
}
