import { operationId, type Api } from './api.ts';
import { type FileLocation, type ProjectEntry, type Stored, projectRange } from './files.ts';
import { code } from './errors.ts';

export type MediaFile = { location: FileLocation; path: string; item: ProjectEntry } | { attachment: Stored };

export function streamable(name: string, size: number) {
  return (
    size > 1024 * 1024 &&
    /\.(mp4|m4v|mov|m4a)$/i.test(name) &&
    ('MediaSource' in globalThis || 'ManagedMediaSource' in globalThis)
  );
}

export function mediaReader(api: Api, file: MediaFile, valid: () => boolean) {
  const reader = operationId();
  const item = 'attachment' in file ? file.attachment : file.item;
  async function part(offset: number) {
    if ('location' in file) return projectRange(api, file.location, file.path, file.item, offset);
    const { id, bytes } = file.attachment;
    const res = await api.call('upload', { kind: 'read', id, reader, offset });
    if (res.id !== id || !('content' in res) || res.offset !== offset || res.content.length > 350000)
      throw Error('attachment_changed');
    const result = Uint8Array.from(atob(res.content), (c) => c.charCodeAt(0));
    if (result.length !== Math.min(256 * 1024, bytes - offset)) throw Error('attachment_changed');
    return result;
  }
  return {
    size: item.bytes,
    async read(offset: number) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= item.bytes) throw Error('invalid_chunk');
      for (let attempt = 0; valid(); attempt++) {
        try {
          const bytes = await part(offset);
          if (!valid()) break;
          return bytes.buffer;
        } catch (e) {
          if (
            attempt >= 4 ||
            !['connection_lost', 'timeout', 'stream_lost', 'gateway_busy', 'dns_failed'].includes(code(e))
          )
            throw e;
          await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
        }
      }
      throw Error('connection_lost');
    },
  };
}
