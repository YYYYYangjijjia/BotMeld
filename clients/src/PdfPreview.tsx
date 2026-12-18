import { tr } from './locale.ts';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { AnnotationMode, getDocument, PDFWorker, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Empty, Icon, Loading } from './shared.tsx';

function Page({ pdf, number, zoom }: { pdf: PDFDocumentProxy; number: number; zoom: number }) {
  const surface = useRef<HTMLCanvasElement>(null);
  const [state, set] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    let drawing: RenderTask | undefined;
    void pdf
      .getPage(number)
      .then(async (page) => {
        if (!active) return;
        const { width, height } = page.getViewport({ scale: 1 });
        const scale = Math.min(3, 2000 / Math.max(width, height));
        if (!(width > 0 && height > 0 && scale > 0)) throw Error('invalid_page');
        const viewport = page.getViewport({ scale });
        const canvas = surface.current!;
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        drawing = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
        try {
          await drawing.promise;
          if (active) set('ready');
        } finally {
          page.cleanup();
        }
      })
      .catch(() => {
        if (active) set('failed');
      });
    return () => {
      active = false;
      drawing?.cancel();
    };
  }, [pdf, number]);
  if (state === 'failed') return <Empty>{tr("这一页无法绘制，可保存原件后查看。")}</Empty>;
  return (
    <div className="pdf-page scroll" tabIndex={0}>
      {state === 'loading' && <Loading />}
      <canvas
        ref={surface}
        aria-label={tr('PDF 第 {0} 页', number)}
        hidden={state !== 'ready'}
        style={{ width: zoom + '%' }}
      />
    </div>
  );
}

export default function PdfPreview({ bytes }: { bytes: Uint8Array<ArrayBuffer> }) {
  const [pdf, set] = useState<PDFDocumentProxy>();
  const [error, fail] = useState('');
  const [page, turn] = useState(1);
  const [zoom, scale] = useState(100);
  useEffect(() => {
    let active = true;
    // Only the bundled parser receives a copy. Keep the original buffer for
    // download and never pass a URL, a viewer, annotations or form scripts.
    const port = new Worker(workerUrl, { type: 'module' });
    const worker = PDFWorker.create({ port });
    const loading = getDocument({
      data: bytes.slice(),
      worker,
      useWorkerFetch: false,
      disableAutoFetch: true,
      enableXfa: false,
      useWasm: false,
      disableWorkerRendering: true,
      maxImageSize: 16_000_000,
      canvasMaxAreaInBytes: 32 * 1024 * 1024,
    });
    const failed = () => {
      if (active) fail(tr('无法预览此 PDF，请保存副本后查看。'));
    };
    port.onerror = failed;
    void loading.promise.then((document) => {
      if (active) set(document);
    }, failed);
    return () => {
      active = false;
      const release = () => {
        worker.destroy();
        port.terminate();
      };
      void loading.destroy().then(release, release);
    };
  }, [bytes]);
  if (error) return <Empty>{error}</Empty>;
  if (!pdf) return <Loading />;
  return (
    <div className="pdf-preview">
      <div className="row">
        <Icon label={tr("上一页")} icon={ChevronLeft} disabled={page <= 1} onClick={() => turn(page - 1)} />
        <small>
          {page} / {pdf.numPages}
        </small>
        <Icon
          label={tr("下一页")}
          icon={ChevronRight}
          disabled={page >= pdf.numPages}
          onClick={() => turn(page + 1)}
        />
        <span className="fill" />
        <Icon label={tr("缩小 PDF")} icon={ZoomOut} disabled={zoom <= 100} onClick={() => scale(zoom - 50)} />
        <Icon label={tr("放大 PDF")} icon={ZoomIn} disabled={zoom >= 300} onClick={() => scale(zoom + 50)} />
      </div>
      <Page key={page} pdf={pdf} number={page} zoom={zoom} />
    </div>
  );
}
