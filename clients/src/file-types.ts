const types: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  ico: 'image/x-icon',
  jfif: 'image/jpeg',
  apng: 'image/apng',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  '3gp': 'video/3gpp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  caf: 'audio/x-caf',
  aiff: 'audio/aiff',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
};

// Preview only. The original bytes always go to the user's save dialog.
export function mime(name: string) {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  if (['png', 'gif', 'webp', 'bmp', 'avif'].includes(extension)) return 'image/' + extension;
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (Object.hasOwn(types, extension)) return types[extension];
  if (extension === 'pdf') return 'application/pdf';
  if (
    /\.(md|markdown|mdx|txt|log|csv|tsv|json[cl]?|ya?ml|toml|tsx?|[mc]?jsx?|py|rs|c|cpp|h|css|html?|xml|svg|sql|sh|java|go|rb|ini|diff|patch|r|swift|kt|dart|tex|bib|rst|vue|srt|vtt|ps1|conf|lua|gradle|php|ipynb|ndjson|ics|cs|scala|properties|env|m|jl|sass|scss|ass)$/i.test(
      name,
    )
  )
    return 'text/plain';
}

export const textLimit = 256 * 1024;
export function decodeText(bytes: Uint8Array) {
  const part = bytes.subarray(0, textLimit);
  if (part.includes(0)) return;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(part, { stream: part.length < bytes.length });
  } catch {
    return;
  }
}

// Keep the DOM bounded. CSV quoting can contain delimiters, escaped quotes
// and whole lines. Enterprise exports also use semicolon-separated CSV.
export function tablePreview(input: string, tsv: boolean) {
  const text = input.replace(/^\uFEFF/, '').replace(/^[\r\n]+/, '');
  let separator = tsv ? '\t' : ',';
  if (!tsv) {
    let inside = false;
    for (const c of text) {
      if (c === '"') inside = !inside;
      if (!inside && (c === ',' || c === ';')) {
        separator = c;
        break;
      }
      if (!inside && (c === '\r' || c === '\n')) break;
    }
  }
  const rows: string[][] = [];
  let quoted = false,
    field = '',
    row: string[] = [],
    limited = false,
    cells = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted && c === '"' && text[i + 1] === '"') {
      field += '"';
      i++;
    } else if (c === '"' && (quoted || !field)) {
      quoted = !quoted;
    } else if (c === undefined || (!quoted && (c === separator || c === '\n' || c === '\r'))) {
      if (row.length < 40) {
        row.push(field);
        cells++;
      } else limited = true;
      field = '';
      if (c === separator) continue;
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (row.length > 1 || row[0]) rows.push(row);
      row = [];
      if (rows.length >= 300 || cells >= 3000) {
        if (i + 1 < text.length) limited = true;
        break;
      }
    } else field += c;
  }
  return { rows, limited, unclosed: quoted };
}

// Indentation on a deeply nested JSON file can cost far more than the file
// itself. Restrict formatting to modest depths. Raw text remains available.
export function formatJson(text: string) {
  let depth = 0,
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted && c === '\\') i++;
    else if (!quoted && (c === '[' || c === '{')) {
      if (++depth > 32) return;
    } else if (!quoted && (c === ']' || c === '}')) depth--;
  }
  try {
    const pretty = JSON.stringify(JSON.parse(text), null, 2);
    if (pretty.length <= textLimit) return pretty;
  } catch {
    /* Malformed JSON remains available as text. */
  }
}
