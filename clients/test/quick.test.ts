import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Member, Api } from '../src/api.ts';
import { assistant, changeQuick, mobileConversations, recentConversations } from '../src/quick.ts';
import type { Platform, Params } from '../src/platform.ts';

const member = (id: string, seq: number, obj: Partial<Member> = {}): Member => ({
  id,
  name: id,
  scope: { kind: 'private', id },
  sessionId: id,
  role: 'bot',
  pet: { kind: 'cat', color: '#001122' },
  recent: { text: 'hello', seq, at: seq, direction: 'in' },
  ...obj,
});

test('only human contact enters recent, with the device eye independent of Server hide and archive', () => {
  const members = [
    member('worker', 8, { role: 'worker' }),
    member('hidden', 6, { quick: true, hidden: true }),
    member('archived', 7, { quick: true, archived: true }),
    member('unstarted', 10, { quick: true, recent: undefined }),
    member('created', 12, { recent: undefined }),
    member('direct', 11, { direct: true }),
    member('latest', 5, { quick: true }),
    member('assistant', 4, { recent: { text: 'results', seq: 4, at: 4, direction: 'out' } }),
    member('older', 2, { scope: { kind: 'project', id: 'papers' } }),
    member('pinned', 1, { quick: true, pinned: true }),
  ];
  const ids = (ms: Member[]) => ms.map((m) => m.id);
  assert.deepEqual(ids(recentConversations(members, true)), ['pinned', 'latest', 'assistant', 'older']);
  assert.deepEqual(ids(recentConversations(members, false)), ['assistant', 'older']);
  assert.deepEqual(ids(recentConversations(members, true, true)), ['pinned', 'latest']);
  assert.deepEqual(ids(recentConversations(members, false, true)), []);
  assert.deepEqual(ids(members.filter(assistant)), ['created', 'assistant', 'older']);
});

test('a project pin ranks only within its level and does not mask recent team activity', () => {
  const scope = { kind: 'project', id: 'study' } as const;
  const projects = [{ id: 'study', name: 'Study', coordinatorId: 'lead' }];
  const lead = member('lead', 1, { scope });
  const peer = member('peer', 2, { scope, pinned: true });
  const members = [
    member('assistant', 3, { pinned: true }), peer, lead, member('new', 6),
    member('solo', 8, { pinned: true, quick: true }), member('latest', 5, { scope }),
    member('empty', 0, { scope, recent: undefined }), member('other', 4),
    member('worker', 10, { scope, role: 'worker', pinned: true }),
  ];
  const list = () => mobileConversations(members, projects, true)
    .map(r => [r.member.id, ...r.others.map(o => o.id)].join('/'));
  assert.deepEqual(list(), ['solo', 'assistant', 'new', 'lead/peer/latest/empty', 'other']);
  peer.pinned = false;
  assert.deepEqual(list(), ['solo', 'assistant', 'new', 'lead/latest/peer/empty', 'other']);
  lead.pinned = true;
  assert.deepEqual(list(), ['solo', 'lead/latest/peer/empty', 'assistant', 'new', 'other']);
  assert.equal(lead.recent?.at, 1);
  assert.deepEqual(mobileConversations([member('lead', 0, { scope, recent: undefined, pinned: true })], projects, true), []);
});

test('only private pinned Workers fold under their manager and keep their positions', () => {
  const owner = member('helper',0,{recent:undefined});
  const child = (name:string, time:number, patch:Partial<Member>={}) => member(name,time,
    {role:'worker',creatorId:owner.id,scope:owner.scope,pinned:true,...patch});
  const a = child('A',1);
  const b = child('B',3);
  const members = [a,child('archived',7,{archived:true}),owner,b,child('temp',6,{pinned:false}),
    child('other',9,{managerId:'unknown'}),member('elsewhere',2)];
  const list = () => mobileConversations(members,[],false).map(r => [r.member.id,...r.others.map(x=>x.id)]);
  assert.deepEqual(list(),[['helper','A','B'],['elsewhere']]);
  b.pinned = false;
  assert.deepEqual(list(),[['elsewhere'],['helper','A']]);
  a.pinned = false;
  assert.deepEqual(list(),[['elsewhere']]);
});

test('a batch is one versioned command with explicit deletion confirmation and no source text', async () => {
  const sent: Params[] = [];
  const api = new Api({
    call: async (route, params) => {
      assert.equal(route, 'quick');
      sent.push(JSON.parse(JSON.stringify(params)));
      return { ok: true, data: { ok: true } };
    },
  } as Platform);
  const items = [
    member('one', 1, { quick: true, quickVersion: 3 }),
    member('two', 2, { quick: true, quickVersion: 22 }),
  ];
  await changeQuick(api, 'archive', items);
  await changeQuick(api, 'delete', items);
  const targets = [
    { sessionId: 'one', version: 3 },
    { sessionId: 'two', version: 22 },
  ];
  assert.deepEqual(sent[0], { kind: 'archive', targets, commandId: sent[0].commandId });
  assert.deepEqual(sent[1], { kind: 'delete', targets, commandId: sent[1].commandId, confirmed: true });
  assert.notEqual(sent[0].commandId, sent[1].commandId);
});
