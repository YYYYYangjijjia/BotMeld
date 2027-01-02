import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Api } from '../src/api.ts';
import { reportAsset, publicAsset, reportReader } from '../src/report-assets.ts';

test('report references stay under the original workspace and restrict resource types',()=>{
  const resolve=(path:string)=>reportAsset('reports/a/view.html',path);
  assert.deepEqual(resolve('../图/%E6%B5%8B.png?rev=1'),{directory:'reports/图',name:'测.png',type:'image/png'});
  for (const ref of ['../../../x.jpg','/x.jpg','//x/x.jpg','file:x.png','http://a/x.png','.ssh/key.jpg',
    '%2e%2e/x.png','x%2Fz.png','x%5Cz.jpg','x.env','x.html','x.exe','a\\b.js']) assert.equal(resolve(ref),undefined);
  for (const url of ['http://example.com','https://localhost','https://127.1','https://[::1]/a',
    'https://example.com:8443','https://a:b@example.com','https://app.local']) assert.equal(publicAsset(url),undefined);
  assert.equal(publicAsset('https://example.com/x.png')?.hostname,'example.com');
});

test('report loads local captions and data alongside audio, images and video',()=>{
  for (const [name,type] of Object.entries({'sub.vtt':'text/vtt','sub.srt':'application/x-subrip',
    'map.geojson':'application/geo+json','note.txt':'text/plain','photo.jfif':'image/jpeg','star.apng':'image/apng',
    'track.aiff':'audio/aiff','clip.3gp':'video/3gpp'}))
    assert.equal(reportAsset('report.html',name)?.type,type);
});

test('large report video overlaps reads and reports bytes even when chunks finish out of order',async()=>{
  const unit=256*1024;
  const item={name:'clip.mp4',bytes:unit*4+37,revision:'final'};
  const progress:number[]=[];
  let peak=0,active=0;
  const api={platform:{},call:async (_:string,{offset}:{offset?:number})=>{
    if (offset===undefined) return {items:[item]};
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,offset===0?25:1));
    active--;
    return {...item,offset,content:Buffer.alloc(Math.min(unit,item.bytes-offset),offset/unit).toString('base64')};
  }} as unknown as Api;
  const read=reportReader(api,{path:'watch.html',location:{projectId:'work'}},()=>true,
    (_url,received,total)=>progress.push(total?received:-1));
  const {bytes}=await read(item.name);
  assert.equal(peak,3);
  assert.deepEqual([0,1,2,3,4].map(i=>bytes[i*unit]),[0,1,2,3,4]);
  assert.equal(bytes.at(-1),4);
  assert.equal(progress[0],0);
  assert.equal(progress.at(-2),item.bytes);
  assert.equal(progress.at(-1),-1);
  assert.ok(progress.slice(1,-1).every((v,i)=>v>progress[i]));
});

test('changed project video never combines revisions or publishes stale progress',async()=>{
  const item={name:'clip.mp4',bytes:256*1024*10,revision:'v1'};
  let calls=0;
  const progress:number[]=[];
  const api={platform:{},call:async (_:string,{offset}:{offset?:number})=>{
    if (offset===undefined) return {items:[item]};
    calls++;
    if (offset) await new Promise(resolve=>setTimeout(resolve,8));
    return {...item,offset,revision:offset?'v1':'v2',content:Buffer.alloc(256*1024).toString('base64')};
  }} as unknown as Api;
  const read=reportReader(api,{path:'watch.html',location:{projectId:'work'}},()=>true,
    (_url,received,total)=>progress.push(total?received:-1));
  await assert.rejects(read(item.name),/project_file_changed/);
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(calls,3);
  assert.deepEqual(progress,[0,-1]);
});
