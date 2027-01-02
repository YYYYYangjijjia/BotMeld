import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unified } from 'unified';
import parse from 'remark-parse';
import gfm from 'remark-gfm';
import { chatMath } from '../src/math.ts';
import { fileLinks } from '../src/file-links.ts';

const parser = unified().use(parse).use(gfm).use(chatMath).use(fileLinks, { chat: true });
function formulas(text: string) {
  const matches: string[] = [];
  JSON.stringify(parser.runSync(parser.parse(text)), (key, value) => {
    if (key === 'data-formula') matches.push(value);
    return value;
  });
  return matches;
}

test('math keeps raw delimiters, line breaks, subscripts and escaped symbols', () => {
  const samples = [String.raw`\(x_i^2\)`, '$x+y$', '$$a=b$$', String.raw`\[
\min_{\mathcal T} \lambda_1 L_{\text{motion}}
+\lambda_2 L_{\text{smoothness}}
+\lambda_3 L_{\text{preservation}}
\]`, String.raw`$$
\begin{pmatrix} a & b \\ c & d \end{pmatrix}
$$`, String.raw`$x+\$5$`];
  assert.deepEqual(formulas(samples.join('，再看')), samples);
  assert.deepEqual(formulas('**公式 $x$** 和 `$y$`'), ['$x$']);
});
test('prices, escaped delimiters, code, file targets and partial replies stay literal', () => {
  for (const text of ['$5 到 $10，或 $20', '$5–$10', 'USD $5.50, $12.75', '\\$x\\$', '未完 $x',
    '`$x$`', '~~~tex\n$$a=b$$\n~~~', '[下载](reports/$x$.pdf)', String.raw`\[ x_1 + x_2`])
    assert.deepEqual(formulas(text), [], text);
});

test('standalone math including legacy bracket lines leaves ordinary links intact', async () => {
  const { objective } = await import('./formula-fixture.ts');
  const bare = objective.replace('\\[','[').replace('\\]',']');
  assert.deepEqual(formulas(objective),[objective]);
  assert.deepEqual(formulas(bare),[bare]);
  assert.deepEqual(formulas('[\nordinary prose\n]\n\n[notes](notes.pdf)'),[]);
  for (let i = 0; i < objective.length; i++) assert.deepEqual(formulas(objective.slice(0,i)),[]);
  assert.deepEqual(formulas('> '+objective.replaceAll('\n','\n> ')), [objective]);
});
