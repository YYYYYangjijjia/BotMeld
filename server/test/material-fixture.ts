import { createHash, randomBytes } from 'node:crypto';
import type { Runtime } from '../src/runtime.ts';

export function upload(app: Runtime, sessionId: string, name: string, data: Buffer, device = 'server') {
  const id = randomBytes(16).toString('hex');
  app.uploads.command(device, {
    kind: 'begin',
    id,
    sessionId,
    name,
    bytes: data.length,
    hash: createHash('sha256').update(data).digest('hex'),
  });
  for (let offset = 0; offset < data.length; offset += 65536)
    app.uploads.command(device, {
      kind: 'append',
      id,
      offset,
      content: data.subarray(offset, offset + 65536).toString('base64'),
    });
  return id;
}

export function paper(marker: string) {
  const text = 'BT /F1 14 Tf 40 700 Td (' + marker + ') Tj ET';
  const objects = [
    '/Type /Catalog /Pages 2 0 R',
    '/Type /Pages /Count 1 /Kids [3 0 R]',
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 620 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R',
    '/Type /Font /Subtype /Type1 /BaseFont /Helvetica',
    '/Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
  ];
  let data = '%PDF-1.4\n';
  let index = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [i, value] of objects.entries()) {
    index += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += i + 1 + ' 0 obj\n<< ' + value + (i < 4 ? ' >>' : '') + '\nendobj\n';
  }
  return Buffer.from(
    data + index + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF\n',
  );
}
