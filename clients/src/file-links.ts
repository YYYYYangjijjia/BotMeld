import type { Root, RootContent } from 'mdast';
import { mime } from './file-types.ts';

export type LinkTarget = { path: string; label: string; generated?: string };
export function workspacePath(raw: string) {
  if (!raw || raw.length > 4096 || /^(?!file:\/\/\/|sandbox:\/)[a-z][a-z0-9+.-]*:/i.test(raw)) return;
  let path: string;
  try {
    path = decodeURIComponent(raw.split(/[?#]/, 1)[0].replace(/^(?:file:\/\/|sandbox:)/i, '')).replace(
      /^(\.\/)+/,
      '',
    );
  } catch {
    return;
  }
  if (
    !path ||
    path.length > 2048 ||
    /[\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) ||
    path
      .replace(/^\//, '')
      .split('/')
      .some((n) => !n || n.startsWith('.')) ||
    /^(?:[a-z][a-z0-9+.-]*:|~)/i.test(path)
  )
    return;
  if (!/(?:\.[a-z0-9]{1,16}|\/(?:Dockerfile|Makefile|README|LICENSE))$/i.test(path)) return;
  return path;
}

function content(n: RootContent): string {
  if (n.type === 'image') return n.alt ?? '';
  if ('value' in n) return n.value;
  return 'children' in n ? n.children.map(content).join('') : '';
}

// Group adjacent Markdown image links after parsing, leaving code samples,
// unrelated links, plain prose and user-authored HTML alone.
export function fileLinks() {
  return (tree: Root) => {
    const definitions = new Map(
      tree.children.flatMap((n) => (n.type === 'definition' ? [[n.identifier, n.url] as const] : [])),
    );
    function walk(node: Root | RootContent) {
      if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return;
      const nodes: RootContent[] = node.children;
      const target = (n: RootContent) => {
        const href =
          n.type === 'image' || n.type === 'link'
            ? n.url
            : n.type === 'imageReference' || n.type === 'linkReference'
              ? definitions.get(n.identifier)
              : undefined;
        const path = href && workspacePath(href);
        return path ? { path, label: content(n).trim().slice(0, 160) || path.split('/').at(-1)! } : undefined;
      };
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const first = target(n);
        if (!first) {
          walk(n);
          continue;
        }
        const group = [first];
        let end = i;
        if (mime(first.path)?.startsWith('image/')) {
          for (let j = i + 1; j < nodes.length && group.length < 24; j++) {
            const next = nodes[j];
            if (next.type === 'break' || (next.type === 'text' && /^[\s·|，、,•]*$/.test(next.value)))
              continue;
            const t = target(next);
            if (!t || !mime(t.path)?.startsWith('image/')) break;
            group.push(t);
            end = j;
          }
        }
        nodes.splice(i, end - i + 1, {
          type: 'emphasis',
          children: [],
          data: { hName: 'span', hProperties: { 'data-bm-files': JSON.stringify(group) } },
        });
      }
    }
    walk(tree);
  };
}
