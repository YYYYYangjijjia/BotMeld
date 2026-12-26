import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build, cleanup, verify } from './build-run.mjs';

const cmd = (code = '') => [process.execPath,'-e',code];
const version = '1.2.3';
const ipa = 'BotMeld-1.2.3-18-iphoneos-unsigned.ipa';
const sha256 = createHash('sha256').update('package').digest('hex');
const published = (name=ipa,tag='ios-v1.2.3') => ({
  tag_name:tag, head:'tested', draft:false, published_at:'2026-01-01T00:00:00Z',
  assets:[{name,size:7,state:'uploaded',digest:'sha256:'+sha256}],
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bm-retain-'));
  t.after(() => rmSync(root, { recursive:true,force:true }));
  const parent = join(root,'tmp/builds'), backup = join(root,'runs/upgrade');
  mkdirSync(parent,{recursive:true});
  mkdirSync(backup,{recursive:true});
  let seq = 0;
  function candidate(platform='ios',file=ipa) {
    const name = platform+'-'+String(++seq).padStart(6,'0');
    const dir = join(parent,name);
    const paths = [dir,...['work','tmp','checks'].map(p=>join(dir,p))];
    for (const path of paths) mkdirSync(path);
    mkdirSync(join(dir,'work/release'));
    writeFileSync(join(dir,'work/release',file),'package');
    writeFileSync(join(dir,'tmp/part.download'),'data');
    writeFileSync(join(dir,'checks/verification.md'),'ok');
    symlinkSync(backup,join(dir,'work/dependencies'),'dir');
    const meta = {name,platform,version,head:'tested',ids:paths.map(p=>statSync(p).ino),check:false,modified:false};
    writeFileSync(join(dir,'run.json'),JSON.stringify(meta));
    writeFileSync(join(dir,'built.json'),JSON.stringify({assets:[{name:file,size:7,sha256}]}));
    return dir;
  }
  const finish = (dir,release=published(),command=cmd(),dry=false) =>
    verify(dir,release.tag_name,command,()=>release,root,dry);
  return { root,parent,backup,candidate,finish };
}

test('draft, failed verification, wrong commit, tag, name, size or digest never discard a candidate',t=>{
  const {root,backup,candidate,finish}=fixture(t);
  const dir=candidate(), ok=published();
  for (const bad of [{head:'other'},{draft:true},{published_at:null},{tag_name:'v1.2.3'},{assets:[]},
    ...[{name:'other.ipa'},{state:'new'},{size:8},{digest:null},{digest:'sha256:wrong'}].map(diff=>({assets:[{...ok.assets[0],...diff}]}))])
    assert.throws(()=>finish(dir,{...ok,...bad}));
  assert.throws(()=>finish(dir,ok,cmd('process.exit(12)')));
  assert.throws(()=>cleanup(dir,root));
  assert.throws(()=>finish(backup));
  assert.equal(finish(dir,ok,cmd('process.exit(1)'),true).dryRun,true);
  assert.equal(cleanup(dir,root,true).eligible,false);
  assert.ok(existsSync(join(dir,'work/release',ipa)) && existsSync(join(dir,'tmp/part.download')));
  const link=join(root,'tmp/builds/ios-unsafe');
  symlinkSync(dir,link,'dir');
  assert.throws(()=>finish(link));
  mkdirSync(dir+'.lock');
  assert.throws(()=>finish(dir));
});

test('public verification cleans exactly this run and rotates only its own platform evidence',t=>{
  const {root,backup,candidate,finish}=fixture(t);
  const failed=candidate();
  const apk='BotMeld-1.2.3-release.apk';
  finish(candidate('android',apk),published(apk,'android-v1.2.3'));
  for (let i=0;i<3;++i) {
    const dir=candidate(), result=finish(dir);
    assert.ok(!existsSync(dir) && result.freedBytes>0);
    assert.equal(cleanup(dir,root).freedBytes,0);
    const receipt=JSON.parse(readFileSync(result.receipt));
    assert.equal(receipt.assets[0].sha256,sha256);
    assert.equal(receipt.publishedAt,published().published_at);
  }
  assert.ok(existsSync(failed) && existsSync(backup));
  assert.equal(readdirSync(join(root,'runs/build-checks/android')).length,1);
  assert.deepEqual(readdirSync(join(root,'runs/build-checks/ios')).sort(),['ios-000004','ios-000005']);
});

test('check success, failed build, packaging in a check and a parallel test keep separate trees',async t=>{
  const {root,parent}=fixture(t);
  const script=join(process.env.BM_SOURCE || join(import.meta.dirname,'..'),'scripts/build-run.mjs');
  const parallel = () => new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[script,'check','server','--',...cmd(`
      const fs=require('node:fs');
      fs.writeFileSync(process.env.BM_CHECKS+'/first.txt',process.env.BM_RUN);
      setTimeout(()=>{},500);
    `)],{env:{...process.env,BOTMELD_RESULTS:root},stdio:['ignore','ignore','inherit']});
    child.once('error',reject);
    child.once('exit',resolve);
  });
  assert.deepEqual(await Promise.all([parallel(),parallel()]),[0,0]);
  const logs=join(root,'runs/test-checks/server');
  const copies=readdirSync(logs).map(p=>readFileSync(join(logs,p,'first.txt'),'utf8'));
  assert.equal(new Set(copies).size,2);
  assert.ok(copies.every(dir=>!existsSync(dir)));
  assert.throws(()=>build('windows',cmd('process.exit(17)'),false,root));
  assert.throws(()=>build('ios',cmd("require('node:fs').writeFileSync(process.env.BM_ASSETS+'/candidate.ipa','keep')"),true,root));
  const before=readdirSync(parent);
  assert.equal(before.length,2);
  const result=build('server',cmd("require('node:assert').equal(require('node:os').tmpdir(),process.env.TEMP)"),true,root);
  assert.ok(result.freedBytes>0 && existsSync(result.receipt));
  assert.deepEqual(readdirSync(parent),before);
});
