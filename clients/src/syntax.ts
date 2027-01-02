import type { Syntax } from '../../server/src/visual-format.ts';

type Kind = Exclude<keyof Syntax, 'foreground' | 'background'> | 'addition' | 'deletion';
export type Token = { text: string; kind?: Kind };
const languages = new Set(
  (
    'js jsx ts tsx mjs cjs javascript typescript python py sh bash shell zsh sql json jsonc ' +
    'c h cpp hpp c++ java cs csharp go rust rs swift kotlin kt ruby rb diff patch'
  ).split(' '),
);
const keywords = new Set(
  (
    'as async await break case catch class const continue default def defer del do else elif end enum ' +
    'except export extends false finally fn for from func function if implements import in instanceof interface is lambda let ' +
    'match namespace new nonlocal of package pass private protected public raise return static struct switch throw try ' +
    'type typeof use var while with yield abstract and not or then fi done echo local mut pub val where'
  ).split(' '),
);
const sql = new Set(
  (
    'add alter and as asc by case create delete desc distinct drop else end exists from group having in inner insert ' +
    'into is join left like limit not on or order outer right select set table then union update values when where'
  ).split(' '),
);
const types = new Set(
  (
    'bool boolean byte char double float int long number object short string str void String Array Map Set ' +
    'Record Promise Dict List Tuple Optional usize uint i32 u32 f32 f64'
  ).split(' '),
);
const constants = new Set('true false null undefined None True False NaN Infinity'.split(' '));

// One non-recursive scan. Keep all original characters, including whitespace.
// Language hints choose comments and identifier classes, never executable grammars.
export function tokenize(source: string, hint: string): Token[] | undefined {
  const lang = hint.toLowerCase();
  if (!languages.has(lang) || source.length > 96 * 1024) return;
  if (lang === 'diff' || lang === 'patch') {
    const lines = source.match(/[^\n]*\n|[^\n]+$/g);
    if (!lines || lines.length > 1500) return;
    return lines.map((text) => ({
      text,
      kind: text.startsWith('+') ? 'addition' : text.startsWith('-') ? 'deletion' : undefined,
    }));
  }
  const hash = /^(py|python|sh|bash|shell|zsh|ruby|rb)$/.test(lang);
  const parts: Token[] = [];
  // A sticky matcher keeps unfinished multi-line comments and strings linear
  // in streaming output. JS escaping remains text and is never parsed as HTML.
  const lex =
    /\s+|"(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?|`(?:\\[\s\S]|[^`\\])*`?|0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[\p{L}_$][\p{L}\d_$]*|[+\-*\/%=<>!&|^~?]|./uy;
  let pos = 0,
    previous = '';
  while (pos < source.length) {
    if (parts.length >= 4096) return;
    const ch = source[pos];
    let kind: Kind | undefined, end: number;
    if (hash ? ch === '#' : source.startsWith(lang === 'sql' ? '--' : '//', pos)) {
      kind = 'comment';
      const nl = source.indexOf('\n', pos);
      end = nl < 0 ? source.length : nl;
    } else if (!hash && source.startsWith('/*', pos)) {
      kind = 'comment';
      const close = source.indexOf('*/', pos + 2);
      end = close < 0 ? source.length : close + 2;
    } else {
      lex.lastIndex = pos;
      const word = lex.exec(source)?.[0];
      if (!word) return;
      end = lex.lastIndex;
      let i = end;
      while (source[i] === ' ' || source[i] === '\t') ++i;
      if (/^\s/.test(ch)) kind = undefined;
      else if (/'|"|`/.test(ch)) kind = source[i] === ':' ? 'property' : 'string';
      else if (/\d/.test(ch)) kind = 'number';
      else if (constants.has(word) || (lang === 'sql' && /^(null|true|false)$/i.test(word)))
        kind = 'constant';
      else if (lang === 'sql' ? sql.has(word.toLowerCase()) : keywords.has(word)) kind = 'keyword';
      else if (types.has(word) || ['class', 'struct', 'interface', 'type', 'enum', 'new'].includes(previous))
        kind = 'type';
      else if (/^[\p{L}_$]/u.test(word)) {
        if (source[i] === '(' || ['def', 'func', 'function', 'fn'].includes(previous)) kind = 'function';
        else if (previous === '.' || source[i] === ':') kind = 'property';
        else if (/^[A-Z][A-Z_\d]+$/.test(word)) kind = 'constant';
        else if (/^[A-Z]/.test(word)) kind = 'type';
        else kind = 'variable';
      } else kind = /[(){}[\].,;:]/.test(ch) ? 'punctuation' : 'operator';
      if (kind) previous = word;
    }
    parts.push({ text: source.slice(pos, end), kind });
    pos = end;
  }
  return parts;
}
