import { tr } from './locale.ts';
import { createElement, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Empty, Loading } from './shared.tsx';
import { PicturePreview } from './LinkedMedia.tsx';
import { Rich } from './Rich.tsx';
import { decodeText, formatJson, mime, tablePreview, textLimit } from './file-types.ts';
import './file-preview.css';

const OfficePreview = lazy(() => import('./OfficePreview.tsx'));
const PdfPreview = lazy(() => import('./PdfPreview.tsx'));

export function useUrl(source?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!source) return;
    const src = URL.createObjectURL(source);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [source]);
  return url;
}

function Table({ text, tsv }: { text: string; tsv: boolean }) {
  const { rows, limited, unclosed } = useMemo(() => tablePreview(text, tsv), [text, tsv]);
  if (!rows.length) return <Empty>{tr("空表格")}</Empty>;
  return (
    <>
      <div className="preview-table scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {rows[0].map((cell, i) => (
                <th key={i}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(1).map((row, n) => (
              <tr key={n}>
                {row.map((cell, i) => (
                  <td key={i}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limited && <small>{tr("仅显示部分行或列，保存副本可查看全部数据。")}</small>}
      {unclosed && <small>{tr("引号未闭合，请切换到原文核对。")}</small>}
    </>
  );
}

// Sanitize before parsing into a detached tree, then create new React nodes. No
// original nodes, attributes, URLs, embedded documents or styles are mounted.
const safeTags = new Set(
  'h1 h2 h3 h4 h5 h6 p br hr ul ol li table thead tbody tfoot tr th td caption em strong b i blockquote pre code div section article main'.split(
    ' ',
  ),
);

function HtmlText({ text }: { text: string }) {
  const body = useMemo(() => {
    const source = document.implementation.createHTMLDocument('').createElement('div') as HTMLDivElement & {
      setHTML?(text: string, config: { sanitizer: SanitizerConfig }): void;
    };
    if (!source.setHTML) return;
    // Chromium checks event attributes against CSP before the sanitizer
    // removes them. Rename them to avoid spurious console violations. The
    // sanitizer still rejects every attribute, regardless of spelling.
    const inert = text.replace(/([\s/])on(?=[a-z]+\s*=)/gi, '$1data-ignored-');
    source.setHTML(inert, {
      sanitizer: {
        elements: [...safeTags],
        attributes: [],
        replaceWithChildrenElements: ['a', 'span', 'center', 'header', 'footer', 'figure', 'figcaption'],
      },
    });
    let count = 0;
    function copy(node: Node, depth: number): ReactNode[] {
      const result: ReactNode[] = [];
      for (const child of node.childNodes) {
        if (++count > 4000 || depth > 32) break;
        if (child.nodeType === Node.TEXT_NODE) result.push(child.textContent);
        else if (child instanceof Element && safeTags.has(child.localName)) {
          const tag = child.localName;
          const key = count;
          const children = copy(child, depth + 1);
          result.push(createElement(tag, { key }, ...children));
        }
      }
      return result;
    }
    return copy(source, 0);
  }, [text]);
  if (!body?.length) return <pre className="file-view scroll">{text}</pre>;
  return (
    <>
      <small>{tr("HTML 摘录 · 已忽略脚本、样式和外部资源")}</small>
      <div className="rich html-excerpt scroll">{body}</div>
    </>
  );
}
function TextPreview({ name, text, clipped }: { name: string; text: string; clipped: boolean }) {
  const [raw, setRaw] = useState(false);
  const display = useMemo(() => {
    if (/\.(md|markdown|mdx)$/i.test(name) && text.length < 60000 && !clipped) return <Rich text={text} />;
    if (/\.(csv|tsv)$/i.test(name)) return <Table text={text} tsv={/\.tsv$/i.test(name)} />;
    if (/\.html?$/i.test(name)) return <HtmlText text={text} />;
    if (/\.json$/i.test(name) && !clipped) {
      const formatted = formatJson(text);
      if (formatted) return <pre className="file-view scroll">{formatted}</pre>;
    }
    if (/\.(diff|patch)$/i.test(name)) {
      const lines = text.split('\n', 1501);
      if (lines.length <= 1500)
        return (
          <pre className="file-view scroll">
            {lines.map((line, i) => (
              <span
                key={i}
                className={
                  line.startsWith('+') ? 'file-add' : line.startsWith('-') ? 'file-remove' : undefined
                }
              >
                {line + '\n'}
              </span>
            ))}
          </pre>
        );
    }
  }, [name, text, clipped]);
  return (
    <>
      {display && (
        <button type="button" className="link" onClick={() => setRaw(!raw)}>
          {raw ? tr('返回预览') : tr('查看原文')}
        </button>
      )}
      {display && !raw ? display : <pre className="file-view scroll">{text || tr('空文件')}</pre>}
      {clipped && <small>{tr("仅显示开头 256 KiB，保存副本可查看全文。")}</small>}
    </>
  );
}

export function FilePreview({ name, bytes }: { name: string; bytes: Uint8Array<ArrayBuffer> }) {
  const type = mime(name);
  const file=useMemo(()=>({name,bytes}),[name,bytes]);
  const image = useMemo(
    () => (type && /^(image|video|audio)\//.test(type) ? new Blob([bytes], { type }) : undefined),
    [type, bytes],
  );
  const url = useUrl(image);
  const [broken, fail] = useState(false);
  if (/\.(xlsx|docx|pptx|zip)$/i.test(name))
    return <Suspense fallback={<Loading />}><OfficePreview key={name} name={name} bytes={bytes}/></Suspense>;
  if (image && type && !type.startsWith('image/')) {
    if (broken) return <Empty>{tr('当前设备无法播放此格式，可保存原件后打开。')}</Empty>;
    const Player = type.startsWith('video/') ? 'video' : 'audio';
    return <Player className="media-player" controls playsInline preload="metadata" src={url}
      aria-label={name} onError={()=>fail(true)} />;
  }
  if (image && !broken) return <PicturePreview file={file} src={url} fail={()=>fail(true)} />;
  if (type === 'application/pdf')
    return (
      <Suspense fallback={<Loading />}>
        <PdfPreview bytes={bytes} />
      </Suspense>
    );
  const text = !type || type === 'text/plain' ? decodeText(bytes) : undefined;
  if (text !== undefined)
    return (
      <div className="file-preview">
        <TextPreview name={name} text={text} clipped={bytes.length > textLimit} />
      </div>
    );
  return <Empty>{tr("此格式暂不支持预览，可保存副本后查看。")}</Empty>;
}
