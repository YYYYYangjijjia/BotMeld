// Run alone in a managed check. No credentials, real engines or user databases.
// Milliseconds are relative to the UI action. Transport delay is added in each direction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '../src/client.ts';
import { until } from '../../server/test/util.ts';
import { host, setup } from './link-host.ts';
import { inviteText } from '../src/platform.ts';

for (const rtt of [0, 400]) test('isolated sync probe, extra RTT ' + rtt, async t => {
  const s = await setup(t);
  const second = host();
  const peer = { ...s.grant, invitation: inviteText(await s.invite(s.admin, true)) };
  for (const sid of ['alice','bob', ...Array.from({ length: 12 }, (_, n) => 'extra'+n)]) s.w.register(sid);
  // Long-used instance. Closed cards must not affect the visible list.
  for (let n = 0; n < 202; n++) s.store.transaction(() => {
    const {seq, at} = s.store.append('alice', {type:'inbox.read', itemId:'old'+n}, 'user');
    const data = {id:'old'+n, sessionId:'alice', seq, at, revision:seq, kind:'handoff', closed:true};
    s.store.db.prepare('INSERT INTO attention VALUES(?,?,?)').run(data.id, seq, JSON.stringify(data));
  });
  let row, start, inflight = 0, delay = 0;
  const tick = () => +(performance.now()-start).toFixed(1);
  const at = key => { if (row) row.ms[key] ??= tick() };
  const prepare = s.store.db.prepare.bind(s.store.db);
  s.store.db.prepare = sql => {
    const statement = prepare(sql);
    for (const action of ['all', 'iterate','get']) {
      const read = statement[action].bind(statement);
      statement[action] = (...args) => {
        if (row) row.dbReads++;
        return read(...args);
      };
    }
    return statement;
  };
  const receive = ({request}) => {
    if (request.url === '/v1/messages' || request.method==='POST' && request.url==='/v1/inbox') at('receive');
  };
  const startHttp = channel('http.server.request.start');
  startHttp.subscribe(receive);
  t.after(()=>startHttp.unsubscribe(receive));
  const append = s.store.append.bind(s.store);
  let pending = [];
  s.store.append = (sid,event,...args) => {
    const e = append(sid,event,...args);
    if (row) pending.push(event.type);
    return e;
  };
  t.after(s.store.subscribe(() => {
    for (const name of pending) {
      if (name === 'input.accepted' || name === 'inbox.read') at('commit');
      if (name === 'turn.started') at('engine');
      if (name === 'message.delta' || name === 'message.completed') at('output');
    }
    pending = [];
  }));
  async function open(h, grant) {
    const b = h.bridge;
    b.kind = 'ios';
    const {call,subscribe,saveDrafts} = b;
    b.saveDrafts = async (...args) => {
      const response = await saveDrafts(...args);
      at('saved');
      return response;
    };
    b.call = async (route,params) => {
      if (row) {
        row.calls[route]=(row.calls[route] ?? 0)+1;
        if (route==='postMessage' || route==='mark') at('request');
      }
      inflight++;
      try {
        if (delay) await sleep(delay);
        const response = await call(route,params);
        if (row) row.bytes += Buffer.byteLength(JSON.stringify(response));
        if (delay) await sleep(delay);
        if (route==='postMessage' || route==='mark') at('receipt');
        return response;
      } finally { inflight--; }
    };
    b.subscribe = fn => subscribe(frame => {
      const deliver = () => {
        if (row && frame.kind==='batch') {
          row.events += frame.entries.length;
          row.bytes += Buffer.byteLength(JSON.stringify(frame.entries));
          at('event');
        }
        fn(frame);
      };
      if (delay) setTimeout(deliver,delay); else deliver();
    });
    const c = new Client(b);
    t.after(c.start());
    await until(()=>c.snapshot().status==='pair');
    await c.connect(grant);
    await until(()=>c.snapshot().refresh && c.snapshot().timeline);
    return c;
  }
  const c = await open(s,s.grant), other = await open(second,peer);
  const unread = client => client.snapshot().inbox.some(i=>i.kind==='message' && i.sessionId==='alice');
  t.after(c.subscribe(() => {
    if (!row) return;
    row.notifications++;
    const data = c.snapshot();
    if (row.action==='read' && !unread(c) || row.action==='switch' && data.selected==='bob' ||
        data.outbox.some(m=>m.text===row.action)) at('feedback');
    if (data.timeline?.messages.some(m=>m.direction==='out' && m.text===row.action && m.status==='complete')) at('reply');
  }));
  async function idle() {
    do {
      await until(()=>!inflight, 10000);
      await sleep(150 + delay);
    } while (inflight);
  }
  function begin(action) {
    row={action, rtt, ms:{},calls:{},bytes:0,dbReads:0,events:0,notifications:0};
    start=performance.now();
  }
  async function finish() {
    await idle();
    row.total = Object.values(row.calls).reduce((a,b)=>a+b,0);
    console.log('sync-probe', JSON.stringify(row));
    row=undefined;
  }
  await c.select('bob');
  await until(()=>c.snapshot().timeline);
  await c.select('alice');
  await idle();
  delay=rtt/2;
  for (let n=0;n<3;n++) {
    const text='sample'+n;
    begin(text);
    c.enqueue('alice',text);
    await until(()=>row.ms.reply!==undefined && unread(c) && unread(other) && !c.snapshot().outbox.length,15000);
    await finish();
    c.setViewing('alice');
    begin('read');
    const through=c.snapshot().timeline.cursor;
    await Promise.all([c.readVisible('alice',through), c.readVisible('alice',through)]);
    await until(()=>!unread(c) && !unread(other),12000);
    at('bothRead');
    await finish();
    c.setViewing(undefined);
    begin('switch');
    c.draft('alice','草稿');
    for (const sid of ['bob','alice','bob','alice']) {
      const select = c.select(sid);
      assert.equal(c.snapshot().selected,sid);
      assert.ok(c.snapshot().timeline?.messages.every(m=>m.sessionId===sid));
      await select;
    }
    assert.equal(c.snapshot().drafts.alice.text,'草稿');
    await until(()=>c.snapshot().desk?.botId==='alice',15000);
    at('desk');
    await finish();
  }
  begin('offline');
  s.disconnect();
  c.enqueue('alice','offline');
  await until(()=>row.ms.reply!==undefined && !c.snapshot().outbox.length,20000);
  await finish();
  assert.deepEqual(s.replies('alice').map(m=>m.text),['sample0','sample1','sample2','offline']);
});
