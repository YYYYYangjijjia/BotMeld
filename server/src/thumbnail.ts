import type { FileHandle } from 'node:fs/promises';
import { Fault } from './common.ts';

// Render only bounded raster input from the descriptor already opened by the
// workspace reader. Never give the decoder a path, URL, document or SVG.
let inFlight = 0;
function raster(b: Buffer) {
  return (
    b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    b.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
    /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) ||
    (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') ||
    /^ftypavi[fs]/.test(b.toString('latin1', 4, 12))
  );
}

export async function thumbnail(file: FileHandle, name: string, size: number) {
  if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(name) || !size || size > 32 * 1024 * 1024) return;
  if (inFlight >= 3) throw new Fault('server_busy', 503);
  ++inFlight;
  try {
    const bytes = Buffer.alloc(size);
    if ((await file.read(bytes, 0, size, 0)).bytesRead !== size) throw new Fault('project_file_changed', 409);
    if (!raster(bytes)) return;
    const { default: sharp } = await import('sharp');
    // A decoder failure should still allow the device to save the original.
    const small = await sharp(bytes, { limitInputPixels: 40_000_000, pages: 1 })
      .rotate()
      .resize(416, 416, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 2 })
      .timeout({ seconds: 6 })
      .toBuffer()
      .catch(() => undefined);
    return small && small.length <= 256 * 1024 ? small.toString('base64') : undefined;
  } finally {
    --inFlight;
  }
}
