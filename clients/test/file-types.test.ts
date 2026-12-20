import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeText, formatJson, mime, tablePreview, textLimit } from '../src/file-types.ts';

test('table preview preserves delimiters, escaped quotes and multiline fields within its row budget', () => {
  assert.deepEqual(tablePreview('\uFEFF\nName;Note\r\nA;"hello, ""reader""\nnext line"\nB;', false).rows, [
    ['Name', 'Note'],
    ['A', 'hello, "reader"\nnext line'],
    ['B', ''],
  ]);
  assert.deepEqual(tablePreview('A\tB\n"One\tvalue"\t2', true).rows, [
    ['A', 'B'],
    ['One\tvalue', '2'],
  ]);
  assert.equal(tablePreview('name,val\n1,"bad', false).unclosed, true);
  const many = tablePreview('a,b\n'.repeat(5000), false);
  assert.equal(many.rows.length, 300);
  assert.equal(many.limited, true);
  assert.equal(tablePreview('row,'.repeat(400), false).rows[0]?.length, 40);
  assert.deepEqual(tablePreview('"A, B";C\n1;2', false).rows, [
    ['A, B', 'C'],
    ['1', '2'],
  ]);
});

test('format JSON with a depth and size budget', () => {
  assert.equal(formatJson('['.repeat(10000) + ']'.repeat(10000)), undefined);
  assert.equal(formatJson('["bad"] [{"x": 1}]'), undefined);
  const obj = { a: ['[{}]'.repeat(100)] };
  assert.equal(formatJson(JSON.stringify(obj)), JSON.stringify(obj, null, 2));
});

test('binary or invalid input never becomes text and SVG stays source-only', () => {
  assert.equal(decodeText(new Uint8Array([65, 0, 66])), undefined);
  assert.equal(decodeText(new Uint8Array([255, 242, 83])), undefined);
  assert.equal(mime('image.svg'), 'text/plain');
  assert.equal(mime('demo.PDF'), 'application/pdf');
  const beginning = 's'.repeat(textLimit - 1);
  assert.equal(decodeText(new TextEncoder().encode(beginning + '界')), beginning);
});

test('workspace paths are local to the speaker and never auto-load external or hidden files',async()=>{
  const {workspacePath}=await import('../src/file-links.ts');
  assert.equal(workspacePath('file:///a/b%20c.png'),'/a/b c.png');
  assert.equal(workspacePath('./表格.xlsx#sheet'),'表格.xlsx');
  for(const url of ['https://example.invalid/a.png','//host/abc','file://external/x.png','.%2e/key.png',
    '.secret/test.jpg','data:text/plain,hi.txt','%2F%2Fexample.com/a.png','/a/%00.png','bad%23%zz.png'])
    assert.equal(workspacePath(url),undefined);
  assert.equal(mime('a.MOV'),'video/quicktime');
  assert.equal(mime('a.mp4'),'video/mp4');
  assert.equal(mime('a.WAV'),'audio/wav');
  assert.match(mime('b.xlsx')!,/spreadsheet/);
});
