import { useEffect, useRef, useState } from 'react';
import { useUI } from './context.ts';
import { mediaReader, type MediaFile } from './media-range.ts';
import { tr } from './locale.ts';
import { explain } from './errors.ts';

export function StreamPlayer({ file, fallback }: { file: MediaFile; fallback?: () => void }) {
  const {
    api,
    client,
    data: { account, scopeVersion, directoryRevision },
  } = useUI();
  const ref = useRef<HTMLVideoElement>(null);
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const item = 'attachment' in file ? file.attachment : file.item;
  const key = JSON.stringify(
    'attachment' in file
      ? [item.name, file.attachment.id, file.attachment.hash]
      : [file.location, file.path, file.item.revision],
  );
  useEffect(() => {
    const player = ref.current!;
    fail('');
    let active = true,
      close: (() => void) | undefined;
    const valid = () =>
      active &&
      client.snapshot().account === account &&
      client.snapshot().scopeVersion === scopeVersion &&
      client.snapshot().directoryRevision === directoryRevision;
    const failed = (e: Error) => {
      if (!valid()) return;
      if (e.message === 'media_unsupported' && fallback) fallback();
      else fail(explain(e));
    };
    void import('./media-stream.ts')
      .then(({ attach }) => {
        if (valid()) close = attach(player, mediaReader(api, file, valid), failed);
      })
      .catch(failed);
    return () => {
      active = false;
      close?.();
    };
  }, [api, client, key, attempt, account, scopeVersion, directoryRevision]);
  return (
    <>
      <video
        ref={ref}
        className="media-player"
        controls
        playsInline
        aria-label={item.name}
        hidden={!!error}
      />
      {error && (
        <div role="status">
          {error}{' '}
          <button
            className="link"
            onClick={() => {
              fail('');
              retry((n) => n + 1);
            }}
          >
            {tr('重试')}
          </button>
        </div>
      )}
    </>
  );
}
