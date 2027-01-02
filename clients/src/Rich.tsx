import { SyntaxCode } from './SyntaxCode.tsx';
import { tr } from './locale.ts';
import { Children, lazy, Suspense, memo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { chatMath } from './math.ts';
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
      aria-description={name}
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
// Give short ordinals and parenthetical labels a chance to wrap as a unit.
// Preserve the original text for copying, and leave links and code untouched.
function cellText(child: ReactNode) {
  if (typeof child !== 'string') return child;
  const parts = child.split(/(第 *\d{1,4} *\p{Script=Han}|（[^（）\n]{1,6}）)/u);
  if (parts.length === 1) return child;
  return parts.map((part, i) => i % 2 ? <span key={i} className="cell-unit">{part}</span> : part);
}

const Formula = lazy(() => import('./Formula.tsx'));
const components: Components = {
  a: External,
  span: ({ node, children }) => {
    const source = node?.properties['data-formula'];
    if (typeof source === 'string') {
      const display = source.startsWith('[') || source.startsWith('$$') || source.startsWith('\\[');
      const className = display ? 'formula display-formula' : 'formula';
      return <Suspense fallback={<span className={className + ' formula-loading'}>{source}</span>}>
        <Formula source={source} display={display} className={className} />
      </Suspense>;
    }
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
  td: ({ children, style }) => <td style={style}>{Children.map(children, cellText)}</td>,
  table: ({ children }) => (
    <div className="table-scroll scroll">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children, node }) => {
    const element = node?.children[0];
    const classes = element?.type === 'element' ? element.properties?.className : undefined;
    const language = Array.isArray(classes) ? classes.map(String).find((s) => s.startsWith('language-'))?.slice(9) : undefined;
    const first = element?.type === 'element' ? element.children[0] : undefined;
    const text = first?.type === 'text' ? first.value : '';
    return (
      <div className="source">
        {text && <CopyButton text={text} label={tr("复制代码")} />}
        <pre>{language && text ? <code><SyntaxCode source={text} language={language} /></code> : children}</pre>
      </div>
    );
  },
};
const plugins = [remarkGfm, chatMath];
const withFiles = [remarkGfm, chatMath, fileLinks];
const chatFiles = [remarkGfm, chatMath, () => fileLinks({ chat: true })];
export const Rich = memo(function Rich({ text, links = false, speaker }: { text: string; links?: boolean; speaker?: Member }) {
  return (
    <div className="rich">
      <ReportSpeaker value={speaker}>
        <Markdown components={components} remarkPlugins={!links ? plugins : speaker ? withFiles : chatFiles} skipHtml>
          {text}
        </Markdown>
      </ReportSpeaker>
    </div>
  );
});
