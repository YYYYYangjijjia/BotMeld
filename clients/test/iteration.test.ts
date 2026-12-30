import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import type { Api } from '../src/api.ts';
import { attachmentLimits, canAttach, upload } from '../src/files.ts';
import { iosUpdate, updateDue } from '../src/iosUpdates.ts';

test('iOS uses the original bundle, numeric versions and fixed destinations, never a Windows release', () => {
  const current = {
    version: '0.3.10', buildVersion: '12', localizedDescription: '语音', sha256: 'a'.repeat(64),
    downloadURL: 'https://github.com/YYYYYangjijjia/BotMeld/releases/download/ios-v0.3.10/BotMeld-0.3.10-12-iphoneos-unsigned.ipa',
  };
  const app = {bundleIdentifier: 'app.botmeld.mobile', versions: [current]};
  const check = (installed:string) => iosUpdate({installed,catalog:{apps:[app]}});
  assert.equal(check('0.3.9')?.next, '0.3.10');
  assert.equal(check('0.3.7')?.notes, '语音');
  assert.equal(check('0.3.10'),undefined);
  assert.equal(check('0.4.0'),undefined);
  assert.throws(() => check('0.3.7-beta'));
  app.bundleIdentifier = 'other';
  assert.throws(() => check('0.3.7'));
  app.bundleIdentifier = 'app.botmeld.mobile';
  current.downloadURL = 'https://example.org/file.ipa';
  assert.throws(() => check('0.3.7'));
  const start = 1000;
  assert.equal(updateDue(start,start+3600000,false),false);
  assert.equal(updateDue(start,start+3600000,true),true);
  assert.equal(updateDue(start,start+21600000,false),true);
});

test('direct attachments follow the current Worker assignment and advertised capabilities', () => {
  const worker = { role: 'worker', pinned: true } as const;
  const home = { workerResidency: true };
  assert.ok(canAttach(worker, home));
  assert.ok(!canAttach(worker, {}));
  assert.ok(!canAttach({ ...worker, taskId: 'assigned' }, home));
  assert.ok(!canAttach({ ...worker, pinned: false }, home));
  assert.ok(!canAttach({ ...worker, archived: true }, home));
  assert.ok(!canAttach({ ...worker, provider: 'claude' }, home));
  assert.ok(canAttach({ ...worker, provider: 'claude' }, { ...home, managedAttachments: true }));
  assert.ok(canAttach({ role: 'bot', quick: true }, {}));
  assert.ok(!canAttach({ role: 'bot', quick: true, provider: 'claude' }, { managedAttachments: true }));
});

test('file limits follow server, upload resumes at acknowledged offset without a whole-file buffer', async () => {
  assert.deepEqual(attachmentLimits(),{fileLimit:33554432,countLimit:8});
  assert.equal(attachmentLimits({fileLimit:134217728,countLimit:16}).countLimit,16);
  const bytes = Buffer.alloc(3*1024*1024+3,73);
  const file = new File([bytes],'test.png');
  file.arrayBuffer = () => { throw Error('whole file read'); };
  const id='1'.repeat(32);
  let offset = 1024;
  const api = {call:async (_:string,p:Record<string,unknown>) => {
    if (p.kind==='begin') assert.equal(p.hash, createHash('sha256').update(bytes).digest('hex'));
    else {
      assert.equal(p.offset,offset);
      const part = Buffer.from(String(p.content),'base64');
      assert.deepEqual(part,bytes.subarray(offset,offset+131072));
      offset += part.length;
    }
    return { id, chunk:131072,ready:offset===file.size,offset };
  }} as unknown as Api;
  await upload(api,'probe',{file,id},()=>true,()=>{});
  assert.equal(offset,bytes.length);
  await assert.rejects(upload(api,'probe',{file,id},()=>false,()=>{}),/connection_lost/);
});
