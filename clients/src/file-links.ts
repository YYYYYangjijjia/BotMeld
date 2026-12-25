import type { Root, RootContent } from 'mdast';
import { mime } from './file-types.ts';

const galleryRatios = ['1:1', '4:3', '3:4', '16:9', '9:16'] as const;
export type GalleryRatio = typeof galleryRatios[number];
export type LinkTarget = {
  path: string; label: string; generated?: string;
  ratio?: GalleryRatio; columns?: 1 | 2 | 3; inline?: boolean;
};

// Markdown titles may choose presets, never arbitrary CSS or pixel sizes.
function layout(title: string | null | undefined) {
  if (title === 'inline') return { inline: true };
  if (!title?.startsWith('gallery:')) return;
  const [shape, density, ...rest] = title.slice(8).split(' ');
  const ratio = galleryRatios.find(value => value === shape);
  if (!ratio || rest.length) return;
  if (!density) return { ratio };
  if (density === 'compact') return { ratio, columns: 3 as const };
  if (density === 'pair') return { ratio, columns: 2 as const };
  if (density === 'detail' && (ratio === '16:9' || ratio === '4:3')) return { ratio, columns: 1 as const };
}
const separator = (n: RootContent) => n.type === 'break' ||
  (n.type === 'text' && /^[\s·|，、,•]*$/.test(n.value));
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
export function fileLinks({ chat = false } = {}) {
  return (tree: Root) => {
    const definitions = new Map(
      tree.children.flatMap((n) => (n.type === 'definition' ? [[n.identifier, n] as const] : [])),
    );
    function target(n: RootContent): LinkTarget | undefined {
      const link = n.type === 'image' || n.type === 'link' ? n :
        n.type === 'imageReference' || n.type === 'linkReference' ? definitions.get(n.identifier) : undefined;
      const path = link && workspacePath(link.url);
      if (!path) return;
      const label = content(n).trim().slice(0, 160) || path.split('/').at(-1)!;
      const preset = chat && mime(path)?.startsWith('image/') ? layout(link?.title) : undefined;
      return { path, label, ...preset };
    }
    // Bots often add blank lines between images. Combine only uninterrupted
    // runs of image-only paragraphs. Keep prose, lists and reports in place.
    if (chat) {
      const blocks: Root['children'] = [];
      let previous: Extract<RootContent, { type: 'paragraph' }> | undefined;
      for (const block of tree.children) {
        if (block.type === 'paragraph' && block.children.some(n => !separator(n)) &&
            block.children.every(n => separator(n) || mime(target(n)?.path ?? '')?.startsWith('image/'))) {
          if (previous) {
            previous.children.push(...block.children);
            continue;
          }
          previous = block;
        } else previous = undefined;
        blocks.push(block);
      }
      tree.children = blocks;
    }
    function walk(node: Root | RootContent) {
      if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return;
      const nodes: RootContent[] = node.children;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const first = target(n);
        if (!first) {
          walk(n);
          continue;
        }
        const group = [first];
        let end = i;
        if (!first.inline && mime(first.path)?.startsWith('image/')) {
          for (let j = i + 1; j < nodes.length && group.length < 24; j++) {
            const next = nodes[j];
            if (separator(next)) continue;
            const t = target(next);
            // A fresh marker starts a new strip, even for the same preset.
            if (!t || t.inline || t.ratio || !mime(t.path)?.startsWith('image/')) break;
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
