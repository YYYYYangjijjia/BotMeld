import { tr } from './locale.ts';
import { memo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalLink, FileText, Globe } from 'lucide-react';
import { address, isLocal } from './browser.ts';
import { CopyButton } from './shared.tsx';
import { useUI } from './context.ts';
import { value, type Member } from './api.ts';
import { fileLinks, type LinkTarget } from './file-links.ts';
import { LinkedMedia, ReportSpeaker } from './LinkedMedia.tsx';

// Only the exact report in the current authorized task list is actionable.
// Never turn a file path from Markdown into a filesystem or shell operation.
function ReportLink({ name, fallback }: { name: string; fallback: ReactNode }) {
  const { tasks, bot, open } = useUI();
  const t = tasks.find((t) => t.report?.name === name);
  if (!bot || !t?.report) return fallback;
  const version = t.report.version;
  return (
    <button
      className="link inline-report"
      title={name}
      onClick={() => open({ kind: 'report', botId: bot.id, taskId: t.taskId, version })}
    >
      <FileText size={14} />
      {t.title} · v{version}
    </button>
  );
}
function External({ href, children }: { href?: string; children?: ReactNode }) {
  const { api, notifyError, show } = useUI();
  if (href?.endsWith('.md') && !href.includes(':'))
    return <ReportLink name={href.split('/').at(-1)!} fallback={children} />;
  if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
  const url = address(href);
  const inside = api.platform.browser && url?.protocol === 'https:' && !isLocal(url);
  return (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (inside && !e.ctrlKey && !e.metaKey && !e.currentTarget.closest('dialog')) {
          show('web');
          void api.platform.browser!({ action: 'open', address: href }).then(value).catch(notifyError);
          return;
        }
        void api.platform.external(href).then(value).catch(notifyError);
      }}
    >
      {children}
      {inside ? <Globe size={12} /> : <ExternalLink size={12} />}
    </a>
  );
}
const components: Components = {
  a: External,
  span: ({ node, children }) => {
    const raw = node?.properties['data-bm-files'] ?? node?.properties.dataBmFiles;
    if (typeof raw !== 'string') return <span>{children}</span>;
    const group: LinkTarget[] = JSON.parse(raw);
    const target = group[0];
    const media = <LinkedMedia files={group} />;
    return target.path.endsWith('.md')
      ? <ReportLink name={target.path.split('/').at(-1)!} fallback={media} /> : media;
  },
  code: ({ children }) =>
    typeof children === 'string' && children.endsWith('.md') ? (
      <ReportLink name={children.split('/').at(-1)!} fallback={<code>{children}</code>} />
    ) : (
      <code>{children}</code>
    ),
  // Never request tracking pixels or dereference a Server path in a renderer.
  img: ({ src, alt }) => (
    <External href={typeof src === 'string' ? src : undefined}>{alt || tr('图片链接')}</External>
  ),
  table: ({ children }) => (
    <div className="table-scroll scroll">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children, node }) => {
    const element = node?.children[0];
    const first = element?.type === 'element' ? element.children[0] : undefined;
    const text = first?.type === 'text' ? first.value : '';
    return (
      <div className="source">
        {text && <CopyButton text={text} label={tr("复制代码")} />}
        <pre>{children}</pre>
      </div>
    );
  },
};
const plugins = [remarkGfm];
const withFiles = [remarkGfm, fileLinks];
export const Rich = memo(function Rich({ text, links = false, speaker }: { text: string; links?: boolean; speaker?: Member }) {
  return (
    <div className="rich">
      <ReportSpeaker value={speaker}>
        <Markdown components={components} remarkPlugins={links ? withFiles : plugins} skipHtml>
          {text}
        </Markdown>
      </ReportSpeaker>
    </div>
  );
});
