import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PreviewCommand, PreviewDirectory, PreviewResult } from '../src/platform.ts';

const valid = (key: string) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
const max = 32 * 1024 * 1024 + 1024;
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

export function previewStore(root: string, scope: () => { instanceId: string; deviceId: string },
  area: 'PreviewCache' | 'HistoryCache' = 'PreviewCache') {
  let queue = Promise.resolve();
  return (request: PreviewCommand | { kind: 'forget' }) => {
    const { instanceId, deviceId } = scope();
    const id = createHash('sha256')
      .update(JSON.stringify([instanceId, deviceId]))
      .digest('hex')
      .slice(0, 24);
    const parent = join(root, area);
    const directory = join(parent, id);
    const run = queue.then(async (): Promise<PreviewResult> => {
      if (request.kind !== 'forget') {
        const current = scope();
        if (current.deviceId !== deviceId || current.instanceId !== instanceId) throw Error('not_paired');
      }
      if (request.kind === 'write') await mkdir(parent, { recursive: true, mode: 0o700 });
      const base = await lstat(parent).catch((e) => {
        if (!missing(e)) throw e;
      });
      if (!base) return request.kind === 'list' ? { directory, items: [] } : null;
      if (!base.isDirectory()) throw Error('invalid_cache');
      if (request.kind === 'write') await mkdir(directory, { recursive: true, mode: 0o700 });
      const dir = await lstat(directory).catch((e) => {
        if (!missing(e)) throw e;
      });
      if (!dir) return request.kind === 'list' ? { directory, items: [] } : null;
      if (!dir.isDirectory()) throw Error('invalid_cache');
      if (request.kind === 'list') {
        const items: PreviewDirectory['items'] = [];
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const key = entry.name;
          if (!valid(key) || !entry.isFile()) continue;
          const path = join(directory, key);
          const info = await lstat(path);
          if (!info.isFile() || info.nlink !== 1) continue;
          let header: string | undefined;
          if (request.details) {
            const file = await open(path, 'r');
            try {
              const buf = Buffer.alloc(1024);
              await file.read(buf, 0, 1024, 0);
              header = buf.toString('utf8').split('\n', 1)[0];
            } finally {
              await file.close();
            }
          }
          items.push({ key, size: info.size, at: info.mtimeMs, header });
        }
        return { directory, items };
      }
      if (request.kind === 'remove' || request.kind === 'forget') {
        const keys = request.kind === 'forget' ? (await readdir(directory)).filter(valid) : request.keys;
        if (!Array.isArray(keys) || !keys.every(valid)) throw Error('invalid_cache');
        for (const key of keys)
          await unlink(join(directory, key)).catch((e) => {
            if (!missing(e)) throw e;
          });
        return null;
      }
      if (!valid(request.key)) throw Error('invalid_cache');
      const path = join(directory, request.key);
      if (request.kind === 'write') {
        if (!(request.bytes instanceof Uint8Array) || request.bytes.length > max)
          throw Error('invalid_cache');
        const tmp = join(directory, randomUUID() + '.tmp');
        try {
          await writeFile(tmp, request.bytes, { flag: 'wx', mode: 0o600 });
          await rename(tmp, path);
        } finally {
          await unlink(tmp).catch((e) => {
            if (!missing(e)) throw e;
          });
        }
        return null;
      }
      if (request.kind !== 'read') throw Error('invalid_cache');
      const info = await lstat(path).catch((e) => {
        if (!missing(e)) throw e;
      });
      if (!info?.isFile() || info.nlink !== 1 || info.size > max) return null;
      const file = await open(path, 'r');
      try {
        const bytes = await file.readFile();
        const now = new Date();
        await utimes(path, now, now);
        return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      } finally {
        await file.close();
      }
    });
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
}
