import { SyntaxCode } from './SyntaxCode.tsx';
import { tr } from './locale.ts';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Empty, Loading } from './shared.tsx';
import { PicturePreview } from './PhotoViewer.tsx';
import { Rich } from './Rich.tsx';
import { decodeText, formatJson, mime, tablePreview, textLimit } from './file-types.ts';
import { maxFile } from './files.ts';
import { HtmlReport } from './HtmlReport.tsx';
import type { ReportSource } from './report-assets.ts';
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

function TextPreview({ name, text, clipped, source }: { source?:ReportSource; name: string; text: string; clipped: boolean }) {
  const [raw, setRaw] = useState(false);
  const display = useMemo(() => {
    if (/\.(md|markdown|mdx)$/i.test(name) && text.length < 60000 && !clipped) return <Rich text={text} />;
    if (/\.(csv|tsv)$/i.test(name)) return <Table text={text} tsv={/\.tsv$/i.test(name)} />;
    if (/\.html?$/i.test(name)) return !clipped && <HtmlReport text={text} source={source} />;
    if (/\.json$/i.test(name) && !clipped) {
      const formatted = formatJson(text);
      if (formatted) return <pre className="file-view scroll"><SyntaxCode source={formatted} language="json" /></pre>;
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
  }, [name, text, clipped, source]);
  return (
    <>
      {display && (
        <button type="button" className="link" onClick={() => setRaw(!raw)}>
          {raw ? tr('返回预览') : tr('查看原文')}
        </button>
      )}
      {display && !raw ? display : <pre className="file-view scroll">
        {text && !raw ? <SyntaxCode source={text} language={name.split('.').at(-1) ?? ''} /> : text || tr('空文件')}
      </pre>}
      {clipped && <small>{tr("仅显示开头 256 KiB，保存副本可查看全文。")}</small>}
    </>
  );
}

export function FilePreview({ name, bytes, source }: { source?:ReportSource; name: string; bytes: Uint8Array<ArrayBuffer> }) {
  const type = mime(name);
  const file=useMemo(()=>({name,bytes}),[name,bytes]);
  const image = useMemo(
    () => (type && /^(image|video|audio)\//.test(type) ? new Blob([bytes], { type }) : undefined),
    [type, bytes],
  );
  const report = /\.html?$/i.test(name) && bytes.length <= maxFile;
  const text = useMemo(() => {
    if (report) return new TextDecoder().decode(bytes);
    if (!type || type === 'text/plain') return decodeText(bytes);
  }, [report, type, bytes]);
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
  if (text !== undefined)
    return (
      <div className="file-preview">
        <TextPreview name={name} text={text} source={source} clipped={!report && bytes.length > textLimit} />
      </div>
    );
  return <Empty>{tr("此格式暂不支持预览，可保存副本后查看。")}</Empty>;
}
