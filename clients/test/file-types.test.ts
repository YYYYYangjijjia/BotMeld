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

test('a Bot can separate adjacent galleries, standalone detail and repeated presets',async()=>{
  const { fileLinks } = await import('../src/file-links.ts');
  const titles = ['gallery:4:3 pair',undefined,'gallery:4:3 pair',undefined,'inline',undefined,'inline',
    'gallery:16:9 detail',undefined,'gallery:3:4 compact',undefined,'gallery:9:16 detail'];
  const tree: import('mdast').Root = { type:'root', children:titles.map((title,i) =>
    ({type:'paragraph', children:[{type:'image',url:i+'.png',title}]})) };
  fileLinks({chat:true})(tree);
  const groups = (tree.children[0] as import('mdast').Paragraph).children.map(n =>
    JSON.parse((n.data as {hProperties:Record<string,string>}).hProperties['data-bm-files']));
  assert.deepEqual(groups.map(g=>[g.length,g[0].columns]),
    [[2,2],[2,2],[1,undefined],[1,undefined],[1,undefined],[2,1],[3,3]]);
  assert.deepEqual(groups.flat().map(f=>f.path),titles.map((_,i)=>i+'.png'));
  assert.equal(groups.at(-1).at(-1).ratio,undefined);
});

test('only supported gallery ratios on local images affect chat, never arbitrary titles or reports',async()=>{
  const { fileLinks } = await import('../src/file-links.ts');
  for (const [title,expected] of [['gallery:1:1','1:1'],['gallery:4:3','4:3'],['gallery:3:4','3:4'],
    ['gallery:9:16','9:16'],['gallery:16:9','16:9'],['other title',undefined],['gallery:16:9;display:none',undefined]]) {
    for (const chat of [true,false]) {
      const tree: import('mdast').Root = { type: 'root', children: [
        { type:'paragraph', children:[{ type:'image', url:'one.png',title }] },
        { type:'paragraph', children:[{ type:'image', url:'two.png' }] },
        { type:'paragraph', children:[{ type:'image', url:'https://example.invalid/three.png',title }] },
      ]};
      fileLinks({chat})(tree);
      assert.equal(tree.children.length,chat ? 2 : 3);
      const first = tree.children[0] as import('mdast').Paragraph;
      const data = first.children[0].data as {hProperties?:Record<string,string>};
      const files = JSON.parse(data.hProperties!['data-bm-files']);
      assert.equal(files[0].ratio,chat ? expected : undefined);
      assert.equal(files.length,chat ? 2 : 1);
      assert.equal((tree.children.at(-1) as import('mdast').Paragraph).children[0].type,'image');
    }
  }
});
