import { useEffect, useMemo, useState } from 'react';
import { unzipSync, strFromU8 } from 'fflate';
import { tr } from './locale.ts';
import { sizeLabel } from './files.ts';
import { Empty } from './shared.tsx';

const part =
  /^(?:word\/document\.xml|ppt\/(?:presentation|slides\/slide\d+)\.xml|xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml|(?:ppt\/(?:slides\/)?|word\/|xl\/)_rels\/(?:presentation|slide\d+|document|workbook)\.xml\.rels|(?:ppt|word)\/media\/image\d+\.(?:png|jpe?g|webp|gif))$/i;
const tags = (parent: Document | Element, tag: string) => Array.from(parent.getElementsByTagNameNS('*', tag));
const words = (el: Element) =>
  tags(el, 't')
    .map((n) => n.textContent)
    .join('')
    .slice(0, 4096);
const attr = (el: Element, name: string) =>
  Array.from(el.attributes).find((a) => a.localName === name)?.value ?? '';
type Page = { label: string; path: string };

function archive(name: string, bytes: Uint8Array) {
  if (bytes.length < 22) throw new Error('invalid_zip');
  const listing = /\.zip$/i.test(name);
  const entries: { name: string; size: number }[] = [];
  let total = 0,
    count = 0,
    limited = false;
  // No disk extraction, external relationships, document HTML or macro handling.
  const files = unzipSync(bytes, {
    filter(entry) {
      if (++count > 5000 || entry.name.length > 2048) throw new Error('entry_limit');
      if (listing) {
        if (entries.length < 300) entries.push({ name: entry.name, size: entry.originalSize });
        else limited = true;
        return false;
      }
      if (!part.test(entry.name)) return false;
      const size = Math.max(entry.size, entry.originalSize);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('invalid_size');
      if (size > 4 * 1024 * 1024 || total + size > 24 * 1024 * 1024) {
        limited = true;
        return false;
      }
      total += size;
      return true;
    },
  });
  function xml(path: string) {
    if (!files[path]) return;
    const raw = strFromU8(files[path]);
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('unsupported_xml');
    const doc = new DOMParser().parseFromString(raw, 'application/xml');
    if (tags(doc, 'parsererror').length) throw new Error('invalid_xml');
    return doc;
  }
  function relationships(path: string) {
    const rels = xml(path.replace(/([^/]+)$/, '_rels/$1.rels'));
    const map = new Map<string, string>();
    if (rels)
      for (const rel of tags(rels, 'Relationship')) {
        const target = attr(rel, 'Target');
        if (attr(rel, 'TargetMode') === 'External' || !target || /[:\\?#]/.test(target)) continue;
        const url = new URL(target, 'https://document.invalid/' + path);
        const key = url.pathname.slice(1);
        if (url.host === 'document.invalid' && files[key]) map.set(attr(rel, 'Id'), key);
      }
    return map;
  }
  const sheets = /\.xlsx$/i.test(name);
  const pages: Page[] = [];
  if (sheets || /\.pptx$/i.test(name)) {
    const index = sheets ? 'xl/workbook.xml' : 'ppt/presentation.xml';
    const doc = xml(index);
    if (doc) {
      const rels = relationships(index);
      for (const n of tags(doc, sheets ? 'sheet' : 'sldId')) {
        if (sheets && ['hidden', 'veryHidden'].includes(attr(n, 'state'))) continue;
        const id = Array.from(n.attributes).find((a) => a.localName === 'id' && a.prefix)?.value;
        const path = id ? rels.get(id) : undefined;
        if (path?.startsWith(sheets ? 'xl/worksheets/' : 'ppt/slides/'))
          pages.push({ label: attr(n, 'name') || String(pages.length + 1), path });
      }
    }
  } else if (!listing) pages.push({ label: name, path: 'word/document.xml' });
  const strings = sheets ? xml('xl/sharedStrings.xml') : undefined;
  const shared = strings ? tags(strings, 'si').map(words) : [];
  return { listing, entries, limited, sheets, pages, files, xml, relationships, shared };
}

function content(book: ReturnType<typeof archive>, page: Page) {
  const doc = book.xml(page.path);
  if (!doc) return;
  let limited = book.limited;
  if (book.sheets) {
    const rows: string[][] = [];
    let cells = 0,
      budget = 200000;
    for (const row of tags(doc, 'row')) {
      const fields: string[] = [];
      if (rows.length >= 300 || cells >= 3000 || budget <= 0) {
        limited = true;
        break;
      }
      for (const c of tags(row, 'c')) {
        const letters = /^[A-Z]+/.exec(attr(c, 'r'))?.[0];
        const col = letters
          ? [...letters].reduce((i, ch) => 26 * i + ch.charCodeAt(0) - 64, 0) - 1
          : fields.length;
        if (col >= 40 || budget <= 0) {
          limited = true;
          break;
        }
        while (fields.length < col) fields.push('');
        const v = tags(c, 'v')[0]?.textContent ?? '';
        const t = attr(c, 't');
        const text = t === 's' ? (book.shared[Number(v)] ?? '') : t === 'inlineStr' ? words(c) : v;
        fields[col] = text.slice(0, 4096);
        budget -= fields[col].length;
      }
      cells += fields.length;
      rows.push(fields);
    }
    return { rows, limited };
  }
  const paras = tags(doc, 'p');
  const text = paras.slice(0, 1500).map(words).filter(Boolean).join('\n');
  const rels = book.relationships(page.path);
  const images = tags(doc, 'blip')
    .map((n) => rels.get(attr(n, 'embed')))
    .flatMap((path) => {
      if (!path || !/\/media\//.test(path)) return [];
      return [path];
    });
  limited ||= paras.length > 1500 || images.length > 12 || text.length > 200000;
  return { text: text.slice(0, 200000), images: images.slice(0, 12), limited };
}

function Picture({ bytes }: { bytes: Uint8Array }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes.slice()]));
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes]);
  return <img src={src} alt="" loading="lazy" />;
}

export default function OfficePreview({ name, bytes }: { name: string; bytes: Uint8Array }) {
  const [index, set] = useState(0);
  const book = useMemo(() => {
    try {
      return archive(name, bytes);
    } catch {
      return undefined;
    }
  }, [name, bytes]);
  const item = useMemo(() => {
    try {
      if (book?.pages[index]) return content(book, book.pages[index]);
    } catch {
      return undefined;
    }
  }, [book, index]);
  const unavailable = <Empty>{tr('未能提取内容，请保存原件后查看。')}</Empty>;
  if (!book) return unavailable;
  const { listing, entries, pages, sheets } = book;
  return (
    <div className="file-preview office-preview">
      <small>{listing ? tr('压缩包目录') : tr('内容预览 · 排版、图表和公式请查看原件')}</small>
      {pages.length > 1 && (
        <div className="office-nav">
          <button aria-label={tr('上一页')} disabled={!index} onClick={() => set(index - 1)}>
            ‹
          </button>
          <select
            aria-label={sheets ? tr('工作表选择') : tr('幻灯片选择')}
            value={index}
            onChange={(e) => set(Number(e.target.value))}
          >
            {pages.map((p, i) => (
              <option key={i} value={i}>
                {p.label} / {pages.length}
              </option>
            ))}
          </select>
          <button
            aria-label={tr('下一页')}
            disabled={index + 1 === pages.length}
            onClick={() => set(index + 1)}
          >
            ›
          </button>
        </div>
      )}
      {listing ? (
        <div className="preview-table scroll">
          <table>
            <tbody>
              {entries.map((e, i) => (
                <tr key={i}>
                  <td>{e.name}</td>
                  <td>{sizeLabel(e.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : item?.rows ? (
        <div key={index} className="preview-table scroll" tabIndex={0}>
          <table>
            <tbody>
              {item.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : item && (item.text || item.images?.length) ? (
        <article key={index}>
          {item.text}
          {item.images?.map((path, i) => (
            <Picture key={i} bytes={book.files[path]} />
          ))}
        </article>
      ) : (
        unavailable
      )}
      {(book.limited || item?.limited) && <small>{tr('仅显示部分内容，请保存原件查看全部。')}</small>}
    </div>
  );
}
