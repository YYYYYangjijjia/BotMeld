import './syntax.css';
import { memo, useEffect, useState } from 'react';
import type { Token } from './syntax.ts';

export const SyntaxCode = memo(function SyntaxCode({
  source,
  language,
}: {
  source: string;
  language: string;
}) {
  const [result, set] = useState<{ source: string; language: string; tokens: Token[] }>();
  useEffect(() => {
    if (!source || !language || source.length > 96 * 1024) return;
    let current = true;
    // Streaming fences stay plain while changing. Don't parse the whole
    // unfinished fence on every token or wait for the chunk to show content.
    const timer = setTimeout(() => {
      void import('./syntax.ts')
        .then(({ tokenize }) => {
          if (!current) return;
          const tokens = tokenize(source, language);
          if (tokens) set({ source, language, tokens });
        })
        .catch(() => {
          /* Optional chunk unavailable. Keep the original text. */
        });
    }, 90);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, language]);
  if (result?.source !== source || result.language !== language) return source;
  return result.tokens.map(({ kind, text }, i) =>
    kind ? (
      <span key={i} className={'syntax-' + kind}>
        {text}
      </span>
    ) : (
      text
    ),
  );
});
