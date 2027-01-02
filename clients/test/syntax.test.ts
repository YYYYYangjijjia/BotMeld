import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/syntax.ts';
import { syntaxColors } from '../../server/src/visual-format.ts';
test('highlighting is lossless and covers code categories in real language snippets', () => {
  const cases = [
    [
      'typescript',
      'const MAX = 3; function count(row: Record<string, number>) { return row.size + MAX; } // OK',
    ],
    ['python', 'def greet(name):\n    print("嗨，" + name) # hello\n'],
    ['json', '{"name": "A\\\"B", "active":true}'],
    ['SQL', "SELECT id FROM orders WHERE state='active' -- pending\n"],
    ['sh', 'echo "hello" # note'],
    ['rust', 'pub fn main() { let n: i32 = 1; }'],
    ['diff', '-before\n+after\n'],
  ];
  const seen = new Set<string>();
  for (const [language, source] of cases) {
    const tokens = tokenize(source, language)!;
    assert.equal(tokens.map((t) => t.text).join(''), source);
    assert.ok(tokens.some((t) => t.kind));
    for (const { kind } of tokens) if (kind) seen.add(kind);
  }
  for (const k of syntaxColors.slice(2)) assert.ok(seen.has(k), k);
  assert.equal(tokenize('untrusted', 'unknown'), undefined);
  assert.equal(tokenize('let n=1;'.repeat(2000), 'js'), undefined);
  assert.equal(tokenize('/*' + 'a'.repeat(80000), 'js')?.[0]?.kind, 'comment');
});
