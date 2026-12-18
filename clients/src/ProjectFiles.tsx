import { ArrowLeft, FileText, Folder, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useRead, useUI } from './context.ts';
import { Empty, Icon, Loading, Row, Time } from './shared.tsx';
import { Rich } from './Rich.tsx';

export function ProjectFiles({ projectId }: { projectId: string }) {
  const { api } = useUI();
  const [path, set] = useState('');
  const result = useRead('files:' + projectId + ':' + path, () =>
    api.call('projectFiles', { projectId, path }),
  );
  const v = result.value;
  return (
    <section className="group">
      <div className="section-title">
        {path && (
          <Icon
            label="上一级目录"
            icon={ArrowLeft}
            onClick={() => set(path.split('/').slice(0, -1).join('/'))}
          />
        )}
        <h3 className="clip" title={path}>
          {path || '项目文件'}
        </h3>
        <Icon label="刷新项目文件" icon={RefreshCw} onClick={result.retry} />
      </div>
      {!v ? (
        <Loading error={result.error} retry={result.retry} />
      ) : 'text' in v ? (
        /\.(md|markdown)$/i.test(path) ? (
          <Rich text={v.text} />
        ) : (
          <pre className="source scroll">{v.text || '空文件'}</pre>
        )
      ) : (
        <>
          {v.items.map((i) => (
            <Row
              key={i.name}
              icon={i.folder ? Folder : FileText}
              titleText={i.name}
              detail={
                !i.folder ? (
                  <>
                    {i.bytes.toLocaleString()} B · <Time at={i.updatedAt} />
                  </>
                ) : undefined
              }
              onClick={() => set(path ? path + '/' + i.name : i.name)}
            />
          ))}
          {!v.items.length && <Empty>此目录暂无可查看的文件。</Empty>}
          {v.limited && <small>仅展示部分条目。可在服务器上查看完整目录。</small>}
        </>
      )}
    </section>
  );
}
