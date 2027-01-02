import { memo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

export default memo(function Formula({ source, display, className }: {
  source: string; display: boolean; className: string;
}) {
  const width = source.startsWith('[') || (!display && source.startsWith('$')) ? 1 : 2;
  const tex = source.slice(width, -width).trim();
  if (!tex) return source;
  try {
    const html = katex.renderToString(tex, {
      displayMode: display, trust: false, throwOnError: true, strict: 'ignore', maxSize: 20,
    });
    return <span className={className} data-tex={source}
      dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    // Invalid TeX should leave the original expression readable and copyable.
    return source;
  }
});
