import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportAsset, publicAsset } from '../src/report-assets.ts';

test('report references stay under the original workspace and restrict resource types',()=>{
  const resolve=(path:string)=>reportAsset('reports/a/view.html',path);
  assert.deepEqual(resolve('../图/%E6%B5%8B.png?rev=1'),{directory:'reports/图',name:'测.png',type:'image/png'});
  for (const ref of ['../../../x.jpg','/x.jpg','//x/x.jpg','file:x.png','http://a/x.png','.ssh/key.jpg',
    '%2e%2e/x.png','x%2Fz.png','x%5Cz.jpg','x.env','x.html','x.exe','a\\b.js']) assert.equal(resolve(ref),undefined);
  for (const url of ['http://example.com','https://localhost','https://127.1','https://[::1]/a',
    'https://example.com:8443','https://a:b@example.com','https://app.local']) assert.equal(publicAsset(url),undefined);
  assert.equal(publicAsset('https://example.com/x.png')?.hostname,'example.com');
});
