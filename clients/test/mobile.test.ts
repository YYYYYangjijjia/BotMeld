import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { mobilePlatform, phoneInvitation, type NativeBridge } from '../src/mobile.ts';
import { imageScale } from '../src/messageImage.ts';
import { freshNotices, permits } from '../src/deviceSync.ts';
import type { Attention } from '../src/api.ts';
import type { Params, Frame } from '../src/platform.ts';
import { until } from '../../server/test/util.ts';

function phone(kind: 'ios' | 'android' = 'ios') {
  const commands: Params[] = [];
  let send: Parameters<NativeBridge['addListener']>[1];
  const platform = mobilePlatform({
    async invoke(args) {
      commands.push(args);
      return { data: null };
    },
    async addListener(name, cb) {
      assert.equal(name, 'frame');
      send = cb;
    },
  }, kind);
  return { commands, platform, send: (e: Parameters<typeof send>[0]) => send(e) };
}
test('iOS quota inspection stays read-only and only a confirmed selection uses the reset route', async () => {
  const { platform, commands } = phone();
  const selection = { selection: 'b'.repeat(64), id: 'a'.repeat(32) };
  await platform.call('engine');
  await platform.call('redeemReset', selection);
  await platform.call('engine');
  assert.deepEqual(commands, [
    { action: 'api', path: 'engine' },
    { action: 'api', path: 'engine/reset', body: JSON.stringify(selection) },
    { action: 'api', path: 'engine' },
  ]);
});
test('service protection keeps reads separate from versioned settings and one-time approvals', async () => {
  const { platform, commands } = phone();
  const toggles = {version: 7, toggles: [{id:'example', enabled:false}]};
  const decision = {version: 7, proposalId:'review', approve:true};
  await platform.call('protectedServices');
  await platform.call('saveProtectedServices', toggles);
  await platform.call('saveProtectedServices', decision);
  assert.deepEqual(commands.map(c => [c.path, c.body]), [
    ['protected-services', undefined],
    ['protected-services', JSON.stringify(toggles)],
    ['protected-services', JSON.stringify(decision)],
  ]);
});
const invitation = ['BM1', 'p'.repeat(22), 'q'.repeat(16), 'r'.repeat(16)].join('.');
const origin = 'https://example.invalid/service';
test('phone QR round trip is HTTPS-only, contains one invite, never a persistent credential', async () => {
  const payload = JSON.stringify(phoneInvitation(JSON.stringify({ origin, invitation, token: 'discard' })));
  assert.deepEqual(JSON.parse(payload), { origin, invitation });
  const { modules } = QRCode.create(payload);
  const size = (modules.size + 8) * 5;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 20; y < size - 20; y++)
    for (let x = 20; x < size - 20; x++) {
      if (!modules.get(Math.floor(y / 5) - 4, Math.floor(x / 5) - 4)) continue;
      const offset = (y * size + x) * 4;
      pixels.fill(0, offset, offset + 3);
    }
  assert.equal(jsQR(pixels, size, size)?.data, payload);
  for (const url of [
    'http://localhost',
    'https://a:b@x',
    'https://x?a=b',
    'https://x/#bad',
    'file:///test',
  ]) {
    assert.throws(() => phoneInvitation(JSON.stringify({ origin: url, invitation })));
  }
  assert.throws(() => phoneInvitation(JSON.stringify({ origin, invitation: 'invalid' })));
  const { platform, commands } = phone();
  assert.equal((await platform.pair({ origin: 'http://localhost', name: 'SE', invitation })).ok, false);
  assert.equal(commands.length, 0);
  await platform.pair({ origin: origin + '/', name: 'SE', invitation });
  assert.equal(commands[0].origin, origin);
  assert.equal(commands[0].protocol, 1);
  await platform.call('timeline', { sessionId: 'bot', before: 20 });
  assert.equal(commands[1].path, 'timeline?sessionId=bot&before=20');
  await platform.call('mark', { kind: 'read' });
  assert.equal(commands[2].body, '{"kind":"read"}');
  await platform.call('engine', {provider:'claude'});
  await platform.call('engine', {provider:'antigravity'});
  assert.equal(commands[3].path, 'engine?provider=claude');
  assert.equal(commands[4].path, 'engine?provider=antigravity');
  assert.equal(commands[4].body, undefined);
  await platform.call('usage', { provider: 'antigravity', days: 7 });
  assert.equal(commands[5].path, 'usage?provider=antigravity&days=7');
  assert.equal(commands[5].body, undefined);
  assert.equal((await platform.call('constructor' as 'mark')).ok, false);
});
test('phone ignores the retired route and forwards only known network failures', async () => {
  const { send, platform } = phone();
  const frames: Frame[] = [];
  platform.subscribe(frame => frames.push(frame));
  const close = (key: string, error: string) => send({ kind: 'socket', name: 'events', key, state: 'closed', error });
  await platform.watch('old', 22, 'a');
  await platform.watch('current', 22, 'a');
  close('old', 'certificate_invalid');
  close('current', 'handshake_failed');
  await platform.watch('next', 22, 'a');
  close('next', 'internal socket diagnostic');
  assert.deepEqual(frames, [
    { kind: 'closed', key: 'current', error: 'handshake_failed' },
    { kind: 'closed', key: 'next', error: 'stream_lost' },
  ]);
});
test('cold inbox tap, stream replacement, background, keyed audio commands and final transcript', async () => {
  const { commands, send, platform } = phone();
  const frames: Frame[] = [];
  send({ kind: 'openInbox', item: 'request' });
  platform.subscribe((f) => frames.push(f));
  assert.deepEqual(frames.shift(), { kind: 'openInbox', item: 'request' });
  await platform.watch('old', 20, 'a');
  await platform.watch('new', 36, 'b');
  await platform.replay!('new',36);
  assert.deepEqual(commands.at(-1),{action:'replay',key:'new',after:'36'});
  send({ kind: 'socket', name: 'events', key: 'old', state: 'closed' });
  send({ kind: 'socket', name: 'events', key: 'new', state: 'ready' });
  send({ kind: 'socket', name: 'events', key: 'new', state: 'data', text: '{"seq":37}' });
  await until(() => frames.length === 2);
  assert.deepEqual(frames.pop(), { kind: 'batch', key: 'new', entries: [{ seq: 37 }] });
  const voice = platform.voice!;
  const id = 'record';
  await voice({ id, action: 'open', hotwords: ['test'], useHotwords: true, projectHotwords: [] });
  await voice({ id, action: 'audio', bytes: new Uint8Array([42, 1]) });
  const event = { kind: 'socket', name: 'speech', key: id } as const;
  send({ ...event, state: 'ready' });
  assert.equal(commands.at(-1)?.bytes, undefined);
  send({ ...event, state: 'data', text: '{"kind":"ready"}' });
  await voice({ id, action: 'finish' });
  await until(() => commands.filter((c) => c.action === 'audio').length === 3);
  assert.equal(commands.at(-2)?.bytes, 'KgE=');
  send({ ...event, state: 'data', text: '{"kind":"final","text":"早上好"}' });
  assert.deepEqual(frames.at(-1), { kind: 'voice', event: { id, kind: 'final', text: '早上好' } });
  send({ kind: 'lifecycle', active: false });
  assert.deepEqual(frames.at(-1), { kind: 'lifecycle', active: false });
});
test('mobile dictation paces a slow handshake backlog, sends finish last and drops cancelled audio', async () => {
  const {commands,send,platform} = phone();
  const voice = platform.voice!;
  async function enqueue(id: string, count: number) {
    await voice({id,action:'open',hotwords:[],projectHotwords:[],useHotwords:false});
    const event = {kind:'socket',name:'speech',key:id} as const;
    for (let i=0; i<count; i++)
      await voice({id,action:'audio',bytes:new Uint8Array(3200).fill(i)});
    await voice({id,action:'finish'});
    send({...event,state:'ready'});
    const start = performance.now();
    send({...event,state:'data',text:'{"kind":"ready"}'});
    return start;
  }
  const start = await enqueue('slow', 18);
  const packets = (id:string) => commands.filter(c=>c.key===id && typeof c.bytes==='string');
  try {
    await until(()=>packets('slow').length>0);
    assert.ok(packets('slow').length < 18);
    await until(()=>commands.some(c=>c.line==='{"kind":"finish"}'),4000);
    assert.ok(performance.now()-start >= 1300);
    assert.deepEqual(packets('slow').map(p=>atob(String(p.bytes)).charCodeAt(0)), Array.from({length:18},(_,i)=>i));
  } finally {
    await voice({id:'slow',action:'cancel'});
  }
  await enqueue('aborted', 10);
  await until(()=>packets('aborted').length>0);
  await voice({id:'aborted',action:'cancel'});
  const sent = packets('aborted').length;
  await new Promise(resolve=>setTimeout(resolve,140));
  assert.equal(packets('aborted').length,sent);
  assert.equal(commands.some(c=>c.key==='aborted' && c.line==='{"kind":"finish"}'),false);
});

test('Android catches up a short handshake backlog without dropping frames or overtaking finish', async () => {
  const {commands,send,platform} = phone('android');
  const id = 'delayed';
  await platform.voice!({id,action:'open',hotwords:[],projectHotwords:[],useHotwords:false});
  for (let i=0; i<9; i++)
    await platform.voice!({id,action:'audio',bytes:new Uint8Array(3200).fill(i)});
  await platform.voice!({id,action:'finish'});
  const event = {kind:'socket',name:'speech',key:id} as const;
  send({...event,state:'ready'});
  assert.equal(commands.some(c=>c.bytes),false);
  send({...event,state:'data',text:'{"kind":"ready"}'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commands.filter(c=>c.bytes).map(c=>atob(String(c.bytes)).charCodeAt(0)),[0,1,2,3,4,5,6,7,8]);
  assert.equal(commands.at(-1)?.line,'{"kind":"finish"}');
  await platform.voice!({id,action:'cancel'});
});
test('mute wins over overrides and an offline backlog does not trickle in after reconnect', () => {
  const p = { enabled: false, defaultEnabled: false, bots: { a: true } };
  assert.equal(permits(p, 'a'), false);
  assert.equal(permits({ ...p, enabled: true }, 'a'), true);
  assert.equal(permits({ ...p, enabled: true }, 'b'), false);
  const seen = new Set<string>();
  const all = Array.from({ length: 12 }, (_, index) => ({
    sessionId: String(index),
    notificationId: 'n' + index,
    at: index === 0 ? 0 : 199999,
    notify: true,
  })) as Attention[];
  assert.deepEqual(
    freshNotices(all, seen, '1', 200000).map((i) => i.sessionId),
    ['2', '3', '4'],
  );
  assert.equal(freshNotices(all, seen, undefined, 201000).length, 0);
});

test('message image scale preserves the full height within a mobile canvas budget', () => {
  assert.equal(imageScale(375,800),3);
  for (const [w,h] of [[375,30000],[1800,11000],[20000,430]]) {
    const scale = imageScale(w,h);
    assert.ok(scale > 0 && Math.max(w,h)*scale <= 16_000 && w*h*scale*scale <= 10_000_001);
  }
});

test('phone requests thumbnails on the paired server and hands originals to Photos or Files only on demand', async()=>{
  const {platform,commands}=phone();
  const params={memberId:'bot',path:'演示/图片.png',preview:true};
  await platform.call('fileLink',params);
  const bytes=new Uint8Array([0,1,255,128]);
  await platform.savePhoto!('图片.png',bytes);
  await platform.shareImage!('长图.png',bytes);
  await platform.saveFile!('演示.pptx',bytes);
  assert.deepEqual(commands,[
    {action:'api',path:'file-link',body:JSON.stringify(params)},
    {action:'savePhoto',name:'图片.png',content:'AAH/gA=='},
    {action:'shareImage',name:'长图.png',content:'AAH/gA=='},
    {action:'saveFile',name:'演示.pptx',content:'AAH/gA=='},
  ]);
});

test('Android shares HTTPS, replay and cache commands and only backgrounds at the root', async () => {
  const {platform, commands, send} = phone('android');
  assert.equal(platform.kind, 'android');
  assert.equal(platform.iosCatalog, undefined);
  assert.deepEqual(await platform.pair({origin:'http://example.invalid',invitation,name:'Android'}),
    {ok:false,error:'bad_address'});
  assert.equal(commands.length,0);
  await platform.watch('watchA',10,'alice');
  await platform.replay!('watchA',11);
  await platform.saveDrafts('device','draft');
  await platform.historyCache!({kind:'list'},'device','server');
  const off = platform.onBack!(() => true);
  send({kind:'back'});
  assert.equal(commands.length,4);
  off();
  send({kind:'back'});
  assert.deepEqual(commands,[
    {action:'watch',key:'watchA',after:'10',session:'alice'},
    {action:'replay',key:'watchA',after:'11'},
    {action:'drafts',deviceId:'device',contents:'draft'},
    {action:'historyCache',kind:'list',deviceId:'device',instanceId:'server'},
    {action:'background'},
  ]);
});

for (const os of ['ios','android'] as const) for (const route of ['synced','local'] as const)
  test(os+' '+route+' direct speaks provider JSON, preserves pre-roll, and only accepts complete finals', async () => {
    const { commands, send, platform } = phone(os);
    const frames: Frame[] = [];
    platform.subscribe(frame => frames.push(frame));
    const voice = platform.voice!;
    const id = 'direct';
    await voice({ action:'open', id, route, hints:{ delay:'high', keywords:['BotMeld'] },
      useHotwords:true, projectHotwords:[], hotwords:[] });
    assert.deepEqual(commands.at(-1), { action:'speech', key:id, route });
    await voice({ id, action:'audio', bytes:new Uint8Array([42,1]) });
    await voice({ id, action:'finish' });
    const socket = {kind:'socket',name:'speech',key:id} as const;
    const data = (type:string, fields = {}) => send({ ...socket, state:'data', text:JSON.stringify({type, ...fields}) });
    send({ ...socket, state:'ready' });
    const sent = () => commands.filter(c=>c.action === 'audio').map(c=>JSON.parse(String(c.line)));
    assert.deepEqual(sent()[0].session.audio.input.transcription.keywords, ['BotMeld']);
    assert.equal(sent().length,1);
    data('session.created');
    platform.unwatch(); // A BotMeld reconnect must not interrupt the independent provider socket.
    await until(()=>sent().length === 3);
    assert.deepEqual(sent().map(f=>f.type),['session.create','input_audio_buffer.append','session.close']);
    assert.equal(sent()[1].audio, 'KgE=');
    data('conversation.item.input_audio_transcription.partial',{item_id:'a',partial_transcript:'开'});
    data('conversation.item.input_audio_transcription.completed',{item_id:'a',transcript:'开头'});
    data('session.closed');
    assert.deepEqual(frames.at(-1), {kind:'voice',event:{kind:'final',id,text:'开头'}});
  });
