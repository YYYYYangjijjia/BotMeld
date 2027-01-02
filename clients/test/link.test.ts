import { sealSpeech, speechRecipient } from '../../server/src/speech/envelope.ts';
import { openSpeechKey } from '../electron/speechKey.ts';
import { SshTunnel } from '../electron/ssh.ts';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from '../../server/test/connected.ts';
import { timeline, workspace } from '../../server/src/workspace.ts';
import { feedbackAnchors, finalAnswerShown, projectEvents } from '../src/timeline.ts';
import { until } from '../../server/test/util.ts';
import { Client } from '../src/client.ts';
import { inviteText, parseInvite, type Frame, type Platform, type Route } from '../src/platform.ts';
import { Link, problem, serverAddress } from '../electron/link.ts';

import { host, setup } from './link-host.ts';

test('manual unread remains local through failed sync, refresh and restart, without warnings or notifications', async t => {
  const memory = new Map<string, string>();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => memory.set(k, v),
    removeItem: (k: string) => memory.delete(k),
  } });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const { bridge, grant, w, l, cmd, vault, disconnect } = await setup(t);
  w.register('anna', 'Anna');
  const client = new Client(bridge);
  const stop = client.start();
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().status === 'ready');
  const bot = (c: Client) => c.snapshot().home!.members.find(m => m.sessionId === 'anna')!;
  const call = bridge.call;
  let failures = 0;
  bridge.call = async (route, p) => {
    if (route === 'work' && p?.kind === 'markConversationUnread') {
      failures++;
      return { ok: false, error: 'connection_lost' };
    }
    return call(route, p);
  };
  client.markUnread(bot(client));
  assert.ok(bot(client).unreadMark);
  await client.refresh();
  assert.equal(failures, 1);
  assert.ok(bot(client).unreadMark);
  assert.equal(l.member('anna').unreadMark, undefined);
  assert.equal(client.snapshot().warning, undefined);
  disconnect();
  client.clearUnread(bot(client));
  assert.equal(bot(client).unreadMark, undefined);
  client.markUnread(bot(client));
  const saved = bot(client).unreadMark;
  assert.ok(saved);
  stop();

  const next = host(vault);
  const other = new Client(next.bridge);
  t.after(other.start());
  await until(() => l.member('anna').unreadMark === saved);
  assert.equal(bot(other).unreadMark, saved);
  assert.equal(other.snapshot().selected, 'anna');
  next.disconnect();
  other.clearUnread(bot(other));
  assert.equal(bot(other).unreadMark, undefined);
  const newer = cmd('anna', 'markConversationUnread');
  await other.connect();
  await until(() => bot(other).unreadMark === newer.id);
  assert.equal(other.snapshot().warning, undefined);
  assert.deepEqual(other.snapshot().inbox, []);
  other.clearUnread(bot(other));
  await until(() => !l.member('anna').unreadMark);
  assert.equal(bot(other).unreadMark, undefined);
});

test('network failures distinguish DNS and TLS negotiation from a rejected certificate', () => {
  assert.equal(problem({ cause: { code: 'EAI_AGAIN' } }), 'dns_failed');
  assert.equal(problem({ code: 'ERR_SSL_WRONG_VERSION_NUMBER' }), 'handshake_failed');
  assert.equal(problem({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), 'certificate_invalid');
  assert.equal(problem({ cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } }), 'certificate_invalid');
  assert.equal(problem({ code: 'UND_ERR_CONNECT_TIMEOUT' }), 'timeout');
});
test('route change retries verification without forgetting the device or replaying drafts on an untrusted route', async t => {
  const { bridge, grant, w, disconnect, app, replies } = await setup(t);
  w.register('alice');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().status === 'ready' && !!client.snapshot().timeline);
  const device = client.snapshot().account!.deviceId;
  const restore = bridge.restore;
  let attempts = 0;
  bridge.restore = async () => ++attempts === 1 ? { ok: false, error: 'certificate_invalid' } : restore();
  disconnect();
  client.enqueue('alice', 'after changing routes');
  await until(() => attempts === 1 && client.snapshot().status === 'offline', 5000);
  assert.equal(client.snapshot().account?.deviceId, device);
  assert.ok(client.snapshot().timeline);
  assert.equal(app.messages.page('alice').messages.length, 0);
  assert.equal(client.snapshot().outbox.length, 1);
  await until(() => client.snapshot().status === 'ready' && attempts >= 2 && !client.snapshot().outbox.length, 6500);
  assert.equal(client.snapshot().account?.deviceId, device);
  // The fixture echoes the input verbatim. Include the completed reply in the assertion.
  await until(() => replies('alice').at(-1)?.status === 'complete');
  assert.deepEqual(app.messages.page('alice').messages.map(m => [m.direction, m.text]), [
    ['in', 'after changing routes'],
    ['out', 'after changing routes'],
  ]);
});
test('only loopback HTTP or HTTPS, one-use grants, no renderer credential or arbitrary endpoints', async (t) => {
  for (const raw of [
    'http://example.invalid',
    'http://localhost.evil.invalid',
    'ws://localhost',
    'file:///test',
    'https://a:b@x/',
    'https://x?secret=1',
    'https://x#fragment',
    'https://x\\bad',
  ])
    assert.throws(() => serverAddress(raw));
  for (const raw of ['', 'BM1.any', 'BM2.', 'https://x', 'BM1.' + 'a'.repeat(200)])
    assert.throws(() => parseInvite(raw), /bad_invitation/);
  assert.equal(serverAddress('  http://localhost:4545/ '), 'http://127.0.0.1:4545');
  assert.equal(serverAddress('https://example.invalid/a/b/'), 'https://example.invalid/a/b');
  const { link, grant, vault } = await setup(t);
  const parsed = parseInvite(grant.invitation);
  await assert.rejects(
    link.pair({ ...grant, invitation: inviteText({ ...parsed, instanceId: 'z'.repeat(22) }) }),
    /different_server/,
  );
  assert.equal(vault.value, null);
  const info = await link.pair(grant);
  assert.ok(info.manage && info.persistent);
  assert.ok(vault.read()?.token && !JSON.stringify(info).includes(vault.read()!.token));
  assert.ok(!('token' in (await host(vault).link.restore())!));
  await assert.rejects(host().link.pair(grant), /invalid_invitation/);
  await assert.rejects(link.pair(grant), /already_paired/);
  for (const key of ['../devices', 'constructor', 'identity', '__proto__', 'pair', 'https://other.invalid'])
    await assert.rejects(link.call(key as Route), /invalid_route/);
  await assert.rejects(link.call('workspace', { bad: {} }), /invalid_query/);
  assert.throws(() => link.drafts('another', 'draft'), /invalid_drafts/);
  assert.throws(() => link.watch('x', -1), /invalid_cursor/);
  link.forget();
  assert.ok((await link.restore()) === null);
  await assert.rejects(link.call('workspace'), /not_paired/);
});

test('restart flushes drafts and refuses to lose staged files or failed writes', async (t) => {
  const { bridge, grant, w, vault } = await setup(t);
  w.register('alice');
  const client = new Client(bridge);
  const stop = client.start();
  t.after(stop);
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().status === 'ready');
  const sid = client.snapshot().selected!;
  client.draft(sid, 'not sent');
  assert.equal(await client.prepareUpdate(), undefined);
  assert.equal(JSON.parse(vault.contents).drafts[sid].text, 'not sent');
  client.selectFiles(sid, [new File(['sample'], 'sample.txt')]);
  assert.match((await client.prepareUpdate())!, /附件/);
  client.unselect(sid, client.snapshot().staged[sid][0].id);
  bridge.saveDrafts = async () => ({ ok: false, error: 'keyring_write_failed' });
  assert.match((await client.prepareUpdate())!, /无法保存/);
});
test('disconnect after Server commit, offline draft and restart replay only ordinary messages, once', async (t) => {
  const { bridge, grant, w, vault, app, replies } = await setup(t);
  w.register('alice');
  w.register('bob');
  const client = new Client(bridge);
  const stop = client.start();
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline);
  const call = bridge.call;
  let attempts = 0;
  bridge.call = async (key, p) => {
    const r = await call(key, p);
    if (key === 'postMessage' && r.ok && attempts++ === 0) return { ok: false, error: 'connection_lost' };
    return r;
  };
  client.enqueue('alice', '已送到服务端，回执丢失');
  await until(() => client.snapshot().status === 'offline');
  const quotes = [{messageId:'first',version:1,excerpt:'片段'}, {messageId:'second',version:2}];
  client.draft('bob', '写到一半', quotes, '一段没有发出的文字');
  client.draft('board:lab', '公开内容');
  client.enqueue('alice', '离线时追加的问题');
  await client.select('bob');
  await client.persist();
  stop();
  assert.equal(JSON.parse(vault.contents).outbox.length, 2);
  const saved = JSON.parse(vault.contents);
  saved.drafts['board:lab'].quote = quotes[1];
  vault.contents = JSON.stringify(saved);
  const next = host(vault);
  const restarted = new Client(next.bridge);
  t.after(restarted.start());
  await until(() => restarted.snapshot().status === 'ready' && !restarted.snapshot().outbox.length);
  assert.equal(restarted.snapshot().selected, 'bob');
  assert.equal(restarted.snapshot().drafts.bob.paste, '一段没有发出的文字');
  assert.deepEqual(restarted.snapshot().drafts.bob.quotes, quotes);
  assert.deepEqual(restarted.snapshot().drafts['board:lab'].quotes,[quotes[1]]);
  assert.equal(restarted.snapshot().drafts['board:lab'].text, '公开内容');
  assert.equal(app.messages.page('bob').messages.length, 0);
  await restarted.select('alice');
  await until(
    () =>
      replies('alice').length >= 1 &&
      restarted.snapshot().timeline?.messages.some((m) => m.direction === 'out'),
  );
  const sent = app.messages.page('alice').messages.filter((m) => m.direction === 'in');
  assert.deepEqual(
    sent.map((m) => m.text),
    ['已送到服务端，回执丢失', '离线时追加的问题'],
  );
  assert.equal(new Set(sent.map((m) => m.id)).size, 2);
  assert.equal(JSON.parse(vault.contents).outbox.length, 0);
});

test('only same-project switches bridge read-only project lists while the new Bot is loading', async (t) => {
  const { bridge, grant, cmd } = await setup(t);
  cmd('home', 'project', {
    projectId: 'sample', name: '课题组', coordinatorName: 'Alice', team: [{ name: 'Bob', title: '分析' }],
  });
  cmd('other', 'project', { projectId: 'other', name: '其他项目', coordinatorName: 'Carol' });
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().board);
  const member = (name: string) => client.snapshot().home!.members.find((m) => m.name === name)!;
  const alice = member('Alice'), bob = member('Bob'), carol = member('Carol');
  await client.select(alice.sessionId);
  await until(() => client.snapshot().desk?.botId === alice.id);
  await until(() => !!client.snapshot().timeline);
  const alicePage = client.snapshot().timeline;
  const { current, history } = client.snapshot().desk!;
  const posts = client.snapshot().board!.items;
  const original = bridge.call;
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  bridge.call = async (key, params) => {
    if (key === 'desk') await hold.promise;
    return original(key, params);
  };
  for (const m of [bob, alice, bob]) {
    await client.select(m.sessionId);
    const data = client.snapshot();
    assert.equal(data.projectActivity?.board?.items, posts);
    assert.equal(data.projectActivity?.board?.subscription, undefined);
    assert.equal(data.projectActivity?.current, current);
    assert.equal(data.projectActivity?.history, history);
    assert.ok(!('members' in data.projectActivity!));
    assert.equal(data.desk, undefined);
    if (m === alice) assert.equal(data.timeline, alicePage);
    else assert.ok(!data.timeline || data.timeline.messages.every(message => message.sessionId === bob.sessionId));
    assert.equal(data.board, undefined);
  }
  await until(() => !!client.snapshot().timeline);
  assert.equal(client.snapshot().desk, undefined, 'a delayed desk does not block message rendering');
  await client.select(carol.sessionId);
  assert.equal(client.snapshot().projectActivity, undefined);
  hold.resolve();
  await until(() => client.snapshot().desk?.botId === carol.id);
  assert.equal(client.snapshot().projectActivity, undefined);
});

test('project board pagination is skipped on unchanged Bot and Worker switches and refreshed on edits', async t => {
  const { bridge, grant, cmd, app } = await setup(t);
  const sid = cmd('home', 'project', {
    projectId: 'sample', name: '课题组', coordinatorName: 'Alice', team: [{ name: 'Bob', title: '分析' }],
  }).sessionId;
  const worker = cmd(sid, 'worker', { name: 'Reader' }).sessionId;
  app.work.board.command({ kind: 'post', id: 'firstPost', sessionId: sid, text: '初稿' });
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().board);
  const bob = client.snapshot().home!.members.find(m => m.name === 'Bob')!;
  const original = bridge.call;
  const posts = client.snapshot().board!.items;
  let requests = 0, addPost = false;
  bridge.call = async (key, params) => {
    if (key === 'board') requests++;
    if (key === 'workspace' && addPost) {
      addPost = false;
      app.work.board.command({ kind: 'post', id: 'secondPost', sessionId: sid, text: '新增交接' });
    }
    return original(key, params);
  };
  for (const session of [bob.sessionId, worker, sid]) {
    await client.select(session);
    await until(() => !!client.snapshot().desk && !!client.snapshot().board);
    assert.equal(client.snapshot().board!.items, posts);
    assert.equal(requests, 0);
  }
  addPost = true;
  await client.select(bob.sessionId);
  await until(() => client.snapshot().board?.items.at(-1)?.text === '新增交接');
  assert.ok(requests > 0);
  assert.equal(client.snapshot().desk?.botId, bob.id);
});

test('late timeline cannot replace the next session, and device revocation closes every surface', async (t) => {
  const { bridge, grant, w, admin, chat, vault } = await setup(t);
  w.register('alice');
  w.register('bob');
  await chat('alice', 'alpha');
  await chat('bob', 'beta');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().timeline?.messages.some((m) => m.text === 'alpha'));
  const original = bridge.call;
  const hold = Promise.withResolvers<void>();
  let delayed = false;
  bridge.call = async (key, p) => {
    const r = await original(key, p);
    if (key === 'timeline' && p?.sessionId === 'alice' && !delayed) {
      delayed = true;
      await hold.promise;
    }
    return r;
  };
  void client.refresh();
  await until(() => delayed);
  await client.select('bob');
  hold.resolve();
  await until(() => client.snapshot().timeline?.messages.some((m) => m.text === 'beta'));
  assert.ok(client.snapshot().timeline?.messages.every((m) => m.sessionId === 'bob'));
  await request(admin, '/devices', { kind: 'revoke', deviceId: vault.value!.deviceId });
  await until(() => client.snapshot().status === 'locked', 8000);
  for (const key of ['home', 'account', 'timeline', 'board', 'desk', 'selected'] as const)
    assert.ok(!client.snapshot()[key]);
  await client.forget();
  assert.equal(client.snapshot().status, 'pair');
  assert.ok(!vault.value && !vault.contents);
});

test('streamed output appears before completion and an interrupted stream stays distinct from the next turn', async (t) => {
  const { bridge, grant, w, app, state } = await setup(t);
  w.register('alice');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline);
  client.enqueue('alice', 'stream');
  await until(() =>
    client.snapshot().timeline?.messages.some((m) => m.status === 'streaming' && m.text === 'first'),
  );
  assert.ok(state('alice')?.active);
  // The WebSocket can deliver both the interrupt and the next reply before
  // even one timeline refresh returns. Hold a real, now stale HTTP page.
  const original = bridge.call;
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  let delayed = false;
  bridge.call = async (key, p) => {
    const r = await original(key, p);
    if (key === 'timeline' && !delayed) {
      delayed = true;
      await hold.promise;
    }
    return r;
  };
  void client.refresh();
  await until(() => delayed);
  await client.api.post('command', {
    kind: 'stop',
    sessionId: 'alice',
    turnId: state('alice')!.active!.turnId,
  });
  await until(() => !state('alice')?.active);
  client.enqueue('alice', 'next');
  await until(() =>
    client.snapshot().timeline?.messages.some((m) => m.status === 'complete' && m.text.includes('next')),
  );
  const expected = app.messages.page('alice').messages;
  function check() {
    const live = client.snapshot().timeline!.messages;
    assert.deepEqual(live.map((m) => m.id), expected.map((m) => m.id));
    assert.equal(live.find((m) => m.text === 'first')?.status, 'partial');
    assert.equal(live[2].text, 'next');
    assert.equal(live[2].delivery, expected[2].delivery);
  }
  check();
  const before = client.snapshot().refresh;
  hold.resolve();
  await until(() => client.snapshot().refresh > before);
  check();
});

test('proposal anchors match the source version and reply turn, including silent and multi-output turns', async (t) => {
  const { w, app, chat } = await setup(t);
  w.register('alice');
  await chat('alice', 'initial');
  const messages = () => timeline(app, 'alice', 0, 50).messages;
  await until(() => messages().some(m => m.direction === 'out' && m.status === 'complete'));
  const [source, reply] = messages();
  assert.ok(source.turnId && reply.turnId === source.turnId);
  assert.deepEqual(feedbackAnchors([source]).get(source.id), [source]);
  const final = { ...reply, id: 'final', seq: reply.seq + 1 };
  const unrelated = { ...reply, id: 'other', turnId: 'other', seq: final.seq + 1 };
  assert.deepEqual([...feedbackAnchors([source, reply, final, unrelated])], [[final.id, [source]]]);
  const edited = { ...source, version: source.version + 1 };
  assert.deepEqual([...feedbackAnchors([edited, reply])], [[source.id, [edited]]]);
  assert.equal(feedbackAnchors([{ ...source, withdrawn: true }, reply]).size, 0);
});

test('live human edits and withdrawals keep their place, invalidate quotes and exclude internal inputs', async (t) => {
  const { w, app, chat, store } = await setup(t);
  const sessionId = 'alice';
  w.register(sessionId);
  await chat(sessionId, 'initial');
  await until(() => app.messages.page(sessionId).messages.some((m) => m.status === 'complete'));
  await app.command({ kind: 'pause', id: 'pause', sessionId });
  const member = workspace(app).members[0];
  const base = timeline(app, sessionId, 0, 50);
  const live = () => projectEvents(base, store.after(base.cursor), member);
  await chat(sessionId, 'version one', 'note');
  await app.command({
    kind: 'message', id: 'quote', sessionId, text: 'quoted',
    references: [{ messageId: 'note', version: 1, excerpt: 'one' }],
  });
  const first = live();
  assert.equal(first.messages.at(-1)?.references[0]?.valid, true);
  assert.equal(first.messages.at(-1)?.references[0]?.excerpt, 'one');
  await app.command({ kind: 'edit', id: 'edit', sessionId, messageId: 'note', version: 1, text: 'version two' });
  const next = live();
  assert.equal(next.messages.at(-2)?.text, 'version two');
  assert.equal(next.messages.at(-2)?.seq, first.messages.at(-2)?.seq);
  assert.equal(next.messages.at(-1)?.references[0]?.valid, false);
  assert.equal(next.messages.at(-1)?.references[0]?.excerpt, undefined);
  await app.command({ kind: 'withdraw', id: 'withdraw', sessionId, messageId: 'note', version: 2 });
  store.transaction(() => {
    store.append(
      sessionId,
      { type: 'input.accepted', messageId: 'private', hidden: true, version: 1, text: 'hidden' },
      'server',
    );
    store.append(
      sessionId,
      { type: 'input.delivery', messageId: 'note', version: 1, delivery: 'delivered' },
      'server',
    );
  });
  const end = live();
  assert.equal(end.messages.at(-2)?.withdrawn, true);
  assert.equal(end.messages.at(-2)?.text, '');
  assert.equal(end.messages.at(-2)?.delivery, 'withdrawn');
  assert.deepEqual(end.messages.map((m) => m.id), app.messages.page(sessionId).messages.map((m) => m.id));
  assert.deepEqual(projectEvents(end, store.after(base.cursor), member), end);
});

test('quick drafts protect only their device, and deletion prunes an offline outbox before replay', async (t) => {
  const { bridge, grant, w, admin, vault, disconnect } = await setup(t);
  w.register('alice');
  const client = new Client(bridge);
  const stop = client.start();
  t.after(stop);
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline);
  const sid = 'private_chat';
  await client.api.post('work', { kind: 'chat', sessionId: sid, name: '独立对话' });
  const m = () => client.snapshot().home?.members.find((member) => member.sessionId === sid);
  await until(() => m()?.quick);
  assert.equal(m()?.recent, undefined);
  await client.select(sid);
  client.enqueue(sid, 'text in a private chat');
  await until(() =>
    client
      .snapshot()
      .timeline?.messages.some((item) => item.direction === 'out' && item.status === 'complete'),
  );
  await until(() => !m()?.busy && !m()?.draftBlocked);
  const call = bridge.call;
  const flags: boolean[] = [];
  bridge.call = async (key, p) => {
    if (key === 'quick' && p?.kind === 'draft') {
      assert.deepEqual(Object.keys(p).sort(), ['commandId', 'kind', 'present', 'sessionId']);
      flags.push(p.present as boolean);
    }
    return call(key, p);
  };
  client.draft(sid, 'local');
  client.draft(sid, 'local secret');
  await until(() => m()?.deviceDraft && m()?.draftBlocked);
  await assert.rejects(
    client.api.call('quick', {
      kind: 'delete',
      commandId: 'in_use',
      confirmed: true,
      targets: [{ sessionId: sid, version: m()!.quickVersion }],
    }),
    /quick_busy/,
  );
  client.selectFiles(sid, [new File(['sample'], 'sample.txt')]);
  client.draft(sid, '');
  assert.ok(m()?.deviceDraft);
  client.unselect(sid, client.snapshot().staged[sid][0].id);
  await until(() => !m()?.draftBlocked);
  assert.deepEqual(flags, [true, false]);
  client.setShowQuick(false);
  disconnect();
  client.enqueue(sid, 'offline message');
  client.draft(sid, 'local draft');
  client.draft('board:papers', 'unrelated');
  await client.persist();
  stop();
  await request(admin, '/quick', {
    commandId: 'remote_delete',
    kind: 'delete',
    targets: [{ sessionId: sid, version: m()!.quickVersion }],
    confirmed: true,
  });
  const restored = host(vault);
  const restoredCall = restored.bridge.call;
  let replayed = false;
  restored.bridge.call = async (key, p) => {
    if (key === 'postMessage') replayed = true;
    return restoredCall(key, p);
  };
  const restarted = new Client(restored.bridge);
  t.after(restarted.start());
  await until(() => !!restarted.snapshot().timeline);
  const state = restarted.snapshot();
  assert.equal(state.showQuick, false);
  assert.equal(state.selected, 'alice');
  assert.equal(state.drafts['board:papers']?.text, 'unrelated');
  assert.equal(state.drafts[sid], undefined);
  assert.equal(state.outbox.length, 0);
  assert.equal(replayed, false);
  await restarted.persist();
  assert.doesNotMatch(vault.contents, /offline message|local draft/);
});

test('SSH pairing, events, tunnel loss and application restart retain one device and no local fallback', async (t) => {
  const { grant, vault, server } = await setup(t);
  const children: ReturnType<typeof spawn>[] = [];
  const tunnel = new SshTunnel((args) => {
    for (const flag of ['-N', '-T', 'ExitOnForwardFailure=yes']) assert.ok(args.includes(flag));
    const forward = args[args.indexOf('-L') + 1].split(':');
    const port = Number(forward[1]);
    assert.ok(port > 0);
    assert.deepEqual(forward, ['127.0.0.1', String(port), '127.0.0.1', String(server.port)]);
    // Replace only OpenSSH with an isolated TCP forward. Both protocols
    // must use this port rather than silently using the destination URL.
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
      const net=require('node:net');
      net.createServer(client => {
        const peer=net.connect(${server.port},'127.0.0.1');
        client.on('error',()=>peer.destroy());
        peer.on('error',()=>client.destroy());
        client.pipe(peer).pipe(client);
      }).listen(${port},'127.0.0.1');
    `,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    children.push(child);
    return child;
  });
  t.after(() => {
    tunnel.close();
    for (const item of children) item.kill();
  });
  const frames: Frame[] = [];
  const link = new Link(vault, (frame) => frames.push(frame), tunnel);
  const pair = { ...grant, sshHost: 'my-server' };
  const info = await link.pair(pair);
  assert.equal(info.sshHost, 'my-server');
  assert.equal(info.origin, grant.origin);
  assert.notEqual(tunnel.url(), grant.origin);
  assert.ok(!('token' in info));
  link.watch('test', 0);
  await until(() => frames.some((f) => f.kind === 'ready'));
  const exited = once(children[0], 'close');
  children[0].kill();
  await exited;
  await until(() => frames.some((f) => f.kind === 'closed'));
  await assert.rejects(link.call('workspace'), /connection_lost/);
  assert.equal((await link.restore())?.deviceId, info.deviceId);
  assert.equal(children.length, 2);
  link.disconnect();
  assert.throws(() => tunnel.url());
  const next = new Link(vault, () => {}, tunnel);
  assert.equal((await next.restore())?.deviceId, info.deviceId);
  assert.equal(children.length, 3);
  assert.ok(await next.call('workspace'));
  next.forget();
  assert.throws(() => tunnel.url());
  assert.equal(vault.read(), null);
});

test('switch routes without re-pairing, including a cold offline start and failure before promotion', async t => {
  const {server, grant, vault, app} = await setup(t);
  const other = await setup(t);
  // A tunnel double supplies only the TCP endpoint. Verify with real
  // identity, authenticated requests and a real events WebSocket.
  let endpoint = other.origin;
  class TestTunnel extends SshTunnel {
    opened = false;
    override async open() { this.opened = true; return endpoint }
    override url() { assert.ok(this.opened); return endpoint }
    override close() { this.opened = false }
  }
  const tunnel = new TestTunnel();
  const link = new Link(vault, () => {}, tunnel);
  t.after(() => link.disconnect());
  const paired = await link.pair(grant);
  link.drafts(paired.deviceId, 'drafts');
  const original = vault.read()!;
  const ssh = {kind:'ssh' as const, host:'test',port:server.port};
  await assert.rejects(link.switchTransport(ssh), /different_server/);
  assert.equal(tunnel.opened, false);
  assert.equal(vault.read(), original);
  assert.ok(await link.call('workspace'));
  endpoint = grant.origin;
  link.disconnect();
  const cold = new Link(vault, () => {}, tunnel);
  t.after(() => cold.disconnect());
  const next = await cold.switchTransport(ssh);
  assert.equal(next.deviceId, paired.deviceId);
  assert.equal(next.sshHost, 'test');
  assert.ok(!JSON.stringify([next,cold.transports()]).includes(original.token));
  assert.equal(cold.transports()?.direct, grant.origin);
  assert.equal(cold.drafts(),'drafts');
  assert.equal((await cold.restore())?.sshHost, 'test');
  const back = await cold.switchTransport({kind:'direct'});
  assert.equal(tunnel.opened, false);
  assert.equal(back.origin, paired.origin);
  assert.equal(back.sshHost, undefined);
  assert.equal(vault.read()?.token, original.token);
  assert.equal(app.devices.list().filter(d=>d.id===paired.deviceId).length,1);
  assert.equal(cold.drafts(),'drafts');
  assert.ok(await cold.call('workspace'));
});

test('one-time SSH bootstrap pins HTTPS, spends one invite and restores with no SSH or renderer secret', async (t) => {
  const { vault, grant, origin, w } = await setup(t);
  w.register('alice');
  const publicUrl = 'https://server.example.com/desk';
  const requests: string[] = [];
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.ok(url.startsWith(publicUrl + '/v1/'));
    assert.equal(options.redirect, 'error');
    const path = url.slice(publicUrl.length);
    requests.push(path);
    return real(origin + path, options);
  });
  let issued = 0;
  const issue = async (host: string) => {
    assert.equal(host, 'demo');
    issued++;
    return { origin: publicUrl + '/', invitation: grant.invitation };
  };
  const link = new Link(vault, () => {}, undefined, issue);
  const data = { pairViaSsh: 'demo', origin: '', name: 'windows' };
  const first = link.pair(data);
  await assert.rejects(link.pair(data), /pairing_busy/);
  const account = await first;
  assert.equal(account.origin, publicUrl);
  assert.equal(issued, 1);
  assert.ok(!('sshHost' in account) && !('token' in account) && !('invitation' in account));
  const saved = vault.read()!;
  assert.ok(!('sshHost' in saved) && !('pairViaSsh' in saved) && !('invitation' in saved));
  link.disconnect();
  const restored = new Link(
    vault,
    () => {},
    undefined,
    async () => {
      throw Error('SSH must not run on restore');
    },
  );
  assert.equal((await restored.restore())?.deviceId, account.deviceId);
  await restored.call('workspace');
  assert.deepEqual(requests, ['/v1/identity', '/v1/pair', '/v1/identity', '/v1/devices', '/v1/workspace']);
  restored.forget();
});

test('SSH auto pairing rejects wrong origins, wrong instances and mixed transport before sending an invitation', async (t) => {
  const { vault, grant } = await setup(t);
  const origin = 'https://server.example.com/desk';
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, origin + '/v1/identity');
    assert.equal(options.method, 'GET');
    requests++;
    return Response.json({ protocol: 1, instanceId: 'other' });
  });
  const boot = { origin, invitation: grant.invitation };
  const link = new Link(
    vault,
    () => {},
    undefined,
    async () => boot,
  );
  const data = { origin, pairViaSsh: 'demo', name: 'Windows' };
  await assert.rejects(link.pair({ ...data, origin: 'https://wrong.example.com' }), /ssh_origin_mismatch/);
  await assert.rejects(link.pair(Object.assign({}, data, { sshHost: 'other' }) as never), /invalid_pairing/);
  assert.equal(requests, 0);
  await assert.rejects(link.pair(data), /different_server/);
  boot.origin = 'http://127.0.0.1:47380';
  await assert.rejects(link.pair({ ...data, origin: '' }), /secure_connection_required/);
  assert.equal(requests, 1);
  assert.equal(vault.read(), null);
});

test('native drafts survive a desktop restart on the paired device and never join automatic chat replay', async (t) => {
  const { bridge, grant, w, vault, app } = await setup(t);
  w.register('alice', 'Alice');
  const client = new Client(bridge);
  const stop = client.start();
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  const draft = { text: '  native test\n ', pending: 'review-after-reconnect' };
  client.nativeDraft('native-slot', draft);
  assert.ok(await client.persist());
  stop();
  const restored = host(vault);
  const calls: unknown[] = [];
  const call = restored.bridge.call;
  restored.bridge.call = (route, params) => {
    if (route === 'native' || route === 'postMessage') calls.push(route);
    return call(route, params);
  };
  const next = new Client(restored.bridge);
  t.after(next.start());
  await until(() => next.snapshot().status === 'ready');
  assert.deepEqual(next.snapshot().nativeDrafts['native-slot'], draft);
  assert.deepEqual(next.snapshot().outbox, []);
  assert.deepEqual(calls, []);
  assert.equal(app.messages.page('alice').messages.length, 0);
});

test('phone inspection coalesces per engine and ignores a late result from before suspension', async t => {
  const {bridge, emit, grant} = await setup(t);
  bridge.kind = 'ios';
  const call = bridge.call;
  const late = Promise.withResolvers<void>();
  let requests = 0;
  bridge.call = async (route, params) => {
    if (route !== 'engine') return call(route, params);
    const request = ++requests;
    if (request === 1) await late.promise;
    return {ok:true, data:{ signedIn:true, models:[], quota:{primary:{remainingPercent:request},secondary:null} }};
  };
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().status === 'ready');
  const initial = Promise.all([client.inspect('claude'), client.inspect('claude')]);
  assert.equal(requests,1);
  await client.inspect('antigravity');
  emit({kind:'lifecycle',active:false});
  emit({kind:'lifecycle',active:true});
  await until(() => client.snapshot().status === 'ready');
  await client.inspect('claude',60_000);
  late.resolve();
  await initial;
  assert.equal((await client.inspect('claude',60_000)).quota?.primary?.remainingPercent,3);
  assert.equal(client.snapshot().engines?.antigravity?.quota?.primary?.remainingPercent,2);
  assert.equal(client.snapshot().engines?.claude?.quota?.primary?.remainingPercent,3);
  assert.equal(requests,3);
});

test('turn completion settles only its own session before a delayed workspace refresh', async t => {
  const { bridge, emit, grant, chat, replies, state, app } = await setup(t);
  for (const id of ['alice','bob']) {
    await chat(id, 'hello');
    await until(()=>!!replies(id).length && !state(id)?.active);
  }
  // Keep the initial page and workspace on the same cursor. Pairing below
  // also appends events, which are outside the simulated event stream.
  const base = workspace(app);
  const page = timeline(app, 'alice', 0, 50);
  let seq = base.cursor;
  let key = '';
  bridge.watch = async k => { key = k; return {ok:true,data:null}; };
  const call = bridge.call;
  let turnId = 'first';
  let cursor = seq;
  bridge.call = async (route, params) => {
    if (route === 'timeline' && params?.sessionId === 'alice') return {ok:true,data:page};
    if (route !== 'workspace') return call(route,params);
    return {ok:true, data:{ ...base, cursor,
      members:base.members.map(m => ({...m,busy:true})),
      sessions:base.sessions.map(s => ({...s,active:{turnId,phase:'running',questions:[]}})),
    }};
  };
  const client = new Client(bridge);
  t.after(client.start());
  await until(()=>client.snapshot().status==='pair');
  await client.connect(grant);
  emit({kind:'ready',key});
  await until(()=>!!client.snapshot().timeline && client.snapshot().refresh > 0);
  const active = (id='alice') => client.snapshot().home!.sessions.find(s=>s.id===id)?.active?.turnId;
  const busy = () => client.snapshot().home!.members.find(m=>m.sessionId==='alice')!.busy;
  const send = (event:object) => emit({kind:'batch',key,entries:[
    {seq:++seq,sessionId:'alice',source:'codex',at:Date.now(),event},
  ]});
  const finish = (turnId:string) => send({type:'turn.completed',turnId,status:'completed'});
  send({type:'message.completed',turnId,itemId:'reply',messageId:'reply',phase:'final_answer',text:'Done'});
  assert.equal(active(),'first');
  const running = client.snapshot().home!.sessions.find(s=>s.id==='alice')!.active!;
  const answered = () => finalAnswerShown(running,client.snapshot().timeline!);
  assert.equal(answered(),true);
  assert.equal(finalAnswerShown({...running,phase:'stopping'},client.snapshot().timeline!),false);
  send({type:'tool.started',turnId,itemId:'probe',tool:'commandExecution'});
  assert.equal(answered(),false);
  send({type:'tool.completed',turnId,itemId:'probe',tool:'commandExecution',status:'completed'});
  assert.equal(answered(),true);
  finish('other');
  assert.equal(active(),'first');
  finish('first');
  assert.equal(active(),undefined);
  assert.equal(busy(),false);
  assert.equal(active('bob'),'first');
  await client.refresh();
  assert.equal(active(),undefined);
  assert.equal(busy(),false);
  turnId = 'second';
  cursor = seq;
  await client.refresh();
  assert.equal(active(),'second');
  finish('first');
  assert.equal(active(),'second');
  assert.equal(busy(),true);
});

test('iOS keeps a healthy socket, catching up missed events without any reconnect state or duplicate', async t => {
  const {bridge,emit,grant,cmd,chat,replies,admin,app} = await setup(t);
  cmd('alice','bot',{name:'Alice'});
  bridge.kind = 'ios';
  const watch = bridge.watch;
  const keys: string[] = [];
  bridge.watch = (key,after,sid) => { keys.push(key); return watch(key,after,sid); };
  const unblock = Promise.withResolvers<void>();
  let pages = 0;
  bridge.replay = async (key,after) => {
    assert.equal(key, keys[0]);
    const data = await request<{entries: unknown[]; latest:number}>(admin,'/events?after='+after+'&limit=2');
    if (++pages === 1) await unblock.promise;
    return {ok:true, data};
  };
  const client = new Client(bridge);
  t.after(client.start());
  await until(()=>client.snapshot().status==='pair');
  await client.connect(grant);
  await until(()=>!!client.snapshot().timeline);
  const states = new Set<string>();
  t.after(client.subscribe(()=>states.add(client.snapshot().status)));
  client.draft('alice','unsent');
  emit({kind:'lifecycle',active:false});
  await chat('alice','while away');
  await until(()=>replies('alice')[0]?.status==='complete');
  emit({kind:'lifecycle',active:true});
  await until(()=>pages===1);
  await chat('alice','racing with replay');
  await until(()=>replies('alice')[1]?.status==='complete');
  const latest = app.store.latest();
  unblock.resolve();
  await until(()=>client.snapshot().timeline!.cursor >= latest);
  const rows = client.snapshot().timeline!.messages;
  assert.equal(new Set(rows.map(m=>m.id)).size,rows.length);
  assert.equal(rows.filter(m=>m.source==='user' && m.text==='while away').length,1);
  assert.equal(rows.filter(m=>m.source==='user' && m.text==='racing with replay').length,1);
  assert.equal(client.snapshot().drafts.alice.text,'unsent');
  assert.ok(pages>1);
  assert.equal(keys.length,1);
  assert.deepEqual([...states],['ready']);
});

test('iOS ignores a stale foreground check and replaces a lost socket only once', async t => {
  const {bridge,emit,grant,cmd,app} = await setup(t);
  cmd('alice','bot',{name:'Alice'});
  bridge.kind = 'ios';
  const watch = bridge.watch;
  let opened = 0, probes = 0;
  const first = Promise.withResolvers<void>();
  bridge.watch = (...args) => { opened++; return watch(...args); };
  bridge.replay = async (_key,after) => {
    if (++probes===1) {
      await first.promise;
      return {ok:false,error:'unauthorized'};
    }
    if (probes===3) return {ok:false,error:'stream_lost'};
    return {ok:true,data:{entries:app.store.after(after),latest:app.store.latest()}};
  };
  const client = new Client(bridge);
  t.after(client.start());
  await until(()=>client.snapshot().status==='pair');
  await client.connect(grant);
  await until(()=>!!client.snapshot().timeline);
  const resume = () => {
    emit({kind:'lifecycle',active:false});
    emit({kind:'lifecycle',active:true});
    emit({kind:'lifecycle',active:true});
  };
  resume();
  resume();
  first.resolve();
  await first.promise;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(probes,2);
  assert.equal(client.snapshot().status,'ready');
  assert.equal(opened,1);
  resume();
  await until(()=>opened===2 && client.snapshot().status==='ready');
  bridge.replay = async()=>({ok:false,error:'unauthorized'});
  resume();
  await until(()=>client.snapshot().status==='locked');
  assert.equal(opened,2);
});

test('foreground resume replays the missed range, retains drafts and handles authorized local actions once',async t=>{
  const {bridge,emit,grant,cmd,chat,replies,vault,app}=await setup(t);
  cmd('alice','bot',{name:'Alice'});
  cmd('bob','bot',{name:'Bob'});
  bridge.kind='ios';
  bridge.notificationPermission=async()=>({ok:true,data:'granted'});
  const banners:string[]=[];
  bridge.notify=async(_id,_title,text)=>{banners.push(text);return true};
  const watched:number[]=[];
  const watch=bridge.watch;
  bridge.watch=(key,cursor,sid)=>{watched.push(cursor);return watch(key,cursor,sid)};
  const client=new Client(bridge);
  t.after(client.start());
  await until(()=>client.snapshot().status==='pair');
  await client.connect(grant);
  await until(()=>!!client.snapshot().timeline&&!!client.snapshot().notificationSettings);
  const id=client.snapshot().account!.deviceId;
  await client.changeNotifications({enabled:true,defaultEnabled:false,bots:{alice:true}});
  client.setViewing('alice');
  await chat('alice','hello');
  await until(()=>client.snapshot().inbox.some(i=>i.kind==='message'&&!i.readAt));
  assert.equal(banners.length,0);
  await client.readVisible('alice',0);
  assert.equal(app.inbox.page(id,0,true).items[0]?.unreadCount,1);
  await client.readVisible('alice',app.store.latest());
  assert.ok(!client.snapshot().inbox.some(i=>i.kind==='message'&&!i.readAt), 'receipt updates badges immediately');
  await until(()=>!client.snapshot().inbox.some(i=>i.kind==='message'&&!i.readAt));
  client.draft('alice','local only');
  emit({kind:'lifecycle',active:false});
  assert.equal(client.snapshot().status,'offline');
  await until(()=>JSON.parse(vault.contents).drafts.alice?.text==='local only');
  await chat('bob','one');
  await until(()=>replies('bob')[0]?.status==='complete');
  const end=app.store.latest();
  emit({kind:'lifecycle',active:true});
  await until(()=>client.snapshot().status==='ready'&&client.snapshot().inbox.some(i=>i.sessionId==='bob'));
  assert.ok(watched.at(-1)!<end);
  assert.equal(client.snapshot().drafts.alice.text,'local only');
  assert.equal(client.snapshot().selected,'alice');
  client.setViewing(undefined);
  await chat('alice','new reply');
  await until(()=>banners.length===1);
  const item=client.snapshot().inbox.find(i=>i.sessionId==='alice')!;
  emit({kind:'openInbox',item:item.id});
  await until(()=>client.snapshot().openItem===item.id);
  client.handled();
  client.setViewing('alice');
  const row=await client.api.call('operation',{kind:'request',id:'localNotice',sessionId:'alice',capability:'notification.show',
    args:{label:'test OS notification'},targetId:id,expiresAt:Date.now()+120000}) as {id:string;state:string;version:number};
  assert.equal(row.state,'permission');
  await client.api.call('operation',{kind:'authorize',operationId:row.id,version:row.version,allow:true});
  await until(()=>app.deviceActions.page({id,manage:true},0).items[0]?.state==='done');
  await client.refresh();
  assert.equal(banners.filter(x=>x==='test OS notification').length,1);
  assert.equal(banners.length,2);
});

test('an approval retires on receipt while a failed answer and sibling stay pending', async t => {
  const { bridge, grant, w, task } = await setup(t);
  w.register('alice');
  const id = task('alice', 'review', 'two-identical');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  const pending = () => client.snapshot().issues.filter(i => i.taskId === id && i.available);
  await until(() => pending().length === 2 &&
    client.snapshot().inbox.filter(i => i.taskId === id && i.kind === 'approval').length === 2);
  const [first, other] = pending();
  const call = bridge.call;
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let failure = 'device_admin_required';
  bridge.call = async (route, params) => {
    if (route === 'command' && failure) return {ok:false,error:failure};
    const reply = await call(route,params);
    if (route === 'inbox' || route === 'requests') await release.promise;
    return reply;
  };
  const decide = () => client.answerRequest(first!, 'alice', {decision:'accept'});
  await assert.rejects(decide(), /device_admin_required/);
  assert.equal(pending().length,2);
  failure = 'stale_request';
  await assert.rejects(client.answerRequest({...first!,revision:'older'}, 'alice', {decision:'accept'}), /stale_request/);
  assert.equal(pending().length,2);
  failure = '';
  await decide();
  assert.deepEqual(pending().map(i => i.requestId),[other!.requestId]);
  assert.ok(!client.snapshot().inbox.some(i => i.requestId === first!.requestId));
  assert.ok(client.snapshot().inbox.some(i => i.requestId === other!.requestId));
  failure = 'request_expired';
  await assert.rejects(client.answerRequest(other!, 'alice',{decision:'decline'}), /request_expired/);
  assert.equal(pending().length,0);
  release.resolve();
});

for (const method of ['form','composer'] as const) {
  test('Worker question retires on '+method+' receipt before slow reads, preserving the other request', async t => {
    const {bridge,grant,w,task}=await setup(t);
    w.register('alice');
    const id=task('alice','help','personal');
    const other=task('alice','review','decision');
    const client=new Client(bridge);
    t.after(client.start());
    await until(()=>client.snapshot().status==='pair');
    await client.connect(grant);
    const count=()=>client.snapshot().home!.counts.sessions.alice ?? 0;
    await until(()=>count()===2 && client.snapshot().issues.some(i=>i.taskId===id && i.available) &&
      client.snapshot().inbox.some(i=>i.taskId===id));
    const issue=client.snapshot().issues.find(i=>i.taskId===id)!;
    if(issue.request.kind!=='question') assert.fail('expected Worker question');
    const key=issue.request.questions[0]!.id;
    const gate=Promise.withResolvers<void>();
    t.after(()=>gate.resolve());
    const call=bridge.call;
    let fail=true;
    bridge.call=async(route,params)=>{
      if(fail && (route==='command'||route==='postMessage')) return {ok:false,error:'invalid_answer'};
      const result=await call(route,params);
      if(route==='requests'||route==='inbox'||route==='workspace') await gate.promise;
      return result;
    };
    const send=()=>method==='form'
      ? client.answerRequest(issue,'alice',{answers:{[key]:['include']}})
      : client.replyRequest(issue,'alice','include');
    await assert.rejects(send(),/invalid_answer/);
    assert.equal(count(),2);
    fail=false;
    await send();
    assert.equal(count(),1);
    assert.equal(client.snapshot().home!.counts.total,1);
    assert.equal(client.snapshot().home!.members.find(m=>m.sessionId==='alice')?.pending,1);
    assert.ok(!client.snapshot().issues.some(i=>i.taskId===id && i.available));
    assert.ok(!client.snapshot().inbox.some(i=>i.requestId===issue.requestId));
    assert.ok(client.snapshot().issues.some(i=>i.taskId===other && i.available));
    gate.resolve();
  });
}

test('an older inbox read cannot resurrect an approval settled during a slow workspace refresh', async t => {
  const { bridge, grant, w, app, task } = await setup(t);
  w.register('alice');
  const id = task('alice', 'review', 'decision');
  const client = new Client(bridge);
  const call = bridge.call;
  const release = Promise.withResolvers<void>();
  let hold = false;
  let waiting = false;
  bridge.call = async (route, params) => {
    const reply = await call(route, params);
    // No polling response can help here. The other device's decision must
    // retire this exact revision via the live event stream alone.
    if (hold && (route === 'workspace' || route === 'requests' || route === 'inbox')) {
      if (route === 'requests') waiting = true;
      await release.promise;
    }
    return reply;
  };
  t.after(() => release.resolve());
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().issues.some(i => i.taskId === id) && client.snapshot().refresh > 0);
  const q = client.snapshot().issues.find(i => i.taskId === id)!;
  const alert = () => client.snapshot().inbox.some(i => i.requestId === q.requestId);
  assert.ok(alert());
  hold = true;
  const refreshing = client.refresh(false);
  await until(() => waiting);
  await app.command({
    kind: 'answer', id: 'peer-answer', sessionId: 'alice', requestId: q.requestId,
    revision: q.revision, answer: { decision: 'decline' },
  });
  await until(() => !alert() && !client.snapshot().issues.some(i => i.requestId === q.requestId));
  hold = false;
  release.resolve();
  await refreshing;
  assert.equal(client.snapshot().home!.counts.total,0);
  assert.ok(!client.snapshot().home!.members.find(m=>m.sessionId==='alice')?.needsHuman);
  assert.ok(!alert());
  assert.ok(!client.snapshot().issues.some(i => i.requestId === q.requestId));
});

test('switch A → B → A uses the first page synchronously, with no redundant timeline HTTP', async t => {
  const { bridge, grant, w, app, chat } = await setup(t);
  w.register('alice');
  w.register('bob');
  for (const id of ['alice','bob']) {
    await chat(id, id+'-private');
    await until(() => app.messages.page(id).messages.some(m => m.status === 'complete'));
  }
  const client = new Client(bridge);
  const original = bridge.call;
  const pages: string[] = [];
  bridge.call = (route, params) => {
    if (route === 'timeline') pages.push(String(params?.sessionId));
    return original(route, params);
  };
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  const first = () => client.snapshot().timeline?.messages[0]?.text;
  await until(() => first() === 'alice-private');
  await client.select('bob');
  await until(() => first() === 'bob-private');
  const rev = client.snapshot().refresh;
  const switching = client.select('alice');
  assert.equal(first(), 'alice-private');
  await switching;
  await until(() => client.snapshot().refresh > rev);
  assert.deepEqual(pages, ['alice','bob']);
});

test('library and service changes refresh receipts across conversations and do not evict messages', async t => {
  const { bridge, grant, w, app, chat, store } = await setup(t);
  for (const id of ['alice', 'bob']) {
    w.register(id);
    await chat(id, id + '-message');
    await until(() => app.messages.page(id).messages.some(m => m.status === 'complete'));
  }
  const client = new Client(bridge);
  const original = bridge.call;
  const pages: string[] = [];
  bridge.call = (route, params) => {
    if (route === 'timeline') pages.push(String(params?.sessionId));
    return original(route, params);
  };
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  const first = () => client.snapshot().timeline?.messages[0]?.text;
  await until(() => first() === 'alice-message');
  await client.select('bob');
  await until(() => first() === 'bob-message');
  store.transaction(() => store.append('library', {type:'session.skill',skillId:'sample',version:2}, 'user'));
  await until(() => pages.filter(p => p === 'bob').length >= 2);
  const switching = client.select('alice');
  assert.equal(first(), 'alice-message');
  await switching;
  await until(() => pages.filter(p => p === 'alice').length >= 2);
  const before = pages.length;
  store.transaction(() => store.append('services', {type:'session.connection',serviceId:'demo',version:2}));
  await until(() => pages.length > before && pages.at(-1) === 'alice');
});

test('reconnect checks expanded history atomically and drops late pages after switching Bots', async t => {
  const { bridge, grant, w, app, chat, disconnect } = await setup(t);
  w.register('alice');
  w.register('bob');
  await chat('alice','hello');
  await until(() => app.messages.page('alice').messages.some(m => m.status === 'complete'));
  await app.command({kind:'pause',id:'pause_a',sessionId:'alice'});
  await chat('alice','remove me','old');
  await chat('alice','second','second');
  await chat('alice','latest','latest');
  const original = bridge.call;
  let hold: PromiseWithResolvers<void> | undefined;
  let waiting = 0;
  bridge.call = async (route,params) => {
    if (route !== 'timeline' || params?.sessionId !== 'alice') return original(route,params);
    const page = await original(route,{...params,limit:2});
    if (params.before && hold) {
      waiting++;
      await hold.promise;
    }
    return page;
  };
  const client = new Client(bridge);
  t.after(client.start());
  t.after(() => hold?.resolve());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline?.more);
  await client.older();
  const prior = client.snapshot().timeline!;
  assert.equal(prior.messages[1].text,'remove me');
  disconnect();
  await app.command({kind:'withdraw',id:'remove',sessionId:'alice',messageId:'old',version:1});
  hold = Promise.withResolvers<void>();
  await client.connect();
  await until(() => waiting === 1);
  assert.equal(client.snapshot().historyPending,'reconnect');
  assert.equal(client.snapshot().timeline,prior);
  hold.resolve();
  await until(() => !client.snapshot().historyPending);
  const checked = client.snapshot().timeline!;
  assert.equal(checked.messages.length,4);
  assert.equal(checked.messages[1].withdrawn,true);
  assert.equal(checked.messages[1].text,'');
  hold = Promise.withResolvers<void>();
  await client.connect();
  await until(() => waiting === 2);
  await client.select('bob');
  await until(() => !!client.snapshot().timeline);
  hold.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(client.snapshot().selected,'bob');
  assert.deepEqual(client.snapshot().timeline!.messages,[]);
});

test('inactive sessions receive edits, withdrawals and live deltas before HTTP catches up', async t => {
  const { bridge, grant, w, app, chat, store } = await setup(t);
  w.register('alice');
  w.register('bob');
  await chat('alice','hello');
  await until(() => app.messages.page('alice').messages.some(m => m.status === 'complete'));
  await app.command({kind:'pause',id:'pause_a',sessionId:'alice'});
  await chat('alice','question','editme');
  await chat('alice','remove me','removeme');
  let delivered = 0;
  const subscribe = bridge.subscribe;
  bridge.subscribe = fn => subscribe(frame => {
    fn(frame);
    if (frame.kind === 'batch') delivered = (frame.entries.at(-1) as {seq:number}).seq;
  });
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline);
  await client.select('bob');
  await until(() => !!client.snapshot().timeline);
  await app.command({kind:'edit',id:'change',sessionId:'alice',messageId:'editme',version:1,text:'revision'});
  await app.command({kind:'withdraw',id:'remove',sessionId:'alice',messageId:'removeme',version:1});
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  const call = bridge.call;
  bridge.call = async (route, params) => {
    if (route === 'timeline' && params?.sessionId === 'alice') await hold.promise;
    return call(route,params);
  };
  store.transaction(() => {
    store.append('alice', {type:'message.started',messageId:'line',turnId:'task',itemId:'output',text:'one'}, 'codex');
    store.append('alice', {type:'message.delta',messageId:'line',turnId:'task',itemId:'output',text:' two'}, 'codex');
  });
  await until(() => delivered >= store.latest());
  assert.equal(client.snapshot().timeline!.messages.length, 0);
  const switching = client.select('alice');
  const messages = client.snapshot().timeline!.messages.slice(-3);
  assert.equal(messages[0].text, 'revision');
  assert.equal(messages[1].withdrawn, true);
  assert.equal(messages[1].text, '');
  assert.equal(messages[2].text,'one two');
  assert.ok(client.snapshot().historyPending);
  await switching;
  hold.resolve();
  await until(() => !client.snapshot().historyPending);
});

test('a delayed A snapshot cannot overwrite the second visit to A or delay B', async t => {
  const { bridge, grant, w, app, chat } = await setup(t);
  w.register('alice');
  w.register('bob');
  await chat('alice','initial');
  await until(() => app.messages.page('alice').messages.some(m => m.status === 'complete'));
  await app.command({kind:'pause',id:'p',sessionId:'alice'});
  const client = new Client(bridge);
  const call = bridge.call;
  const hold = Promise.withResolvers<void>();
  let delayed = false;
  bridge.call = async (route,params) => {
    const reply = await call(route,params);
    if (route === 'timeline' && params?.sessionId === 'alice' && !delayed) {
      delayed = true;
      await hold.promise;
    }
    return reply;
  };
  t.after(() => hold.resolve());
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => delayed);
  await client.select('bob');
  await until(() => !!client.snapshot().timeline);
  await chat('alice','newer');
  await client.select('alice');
  await until(() => client.snapshot().timeline?.messages.at(-1)?.text === 'newer');
  hold.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(client.snapshot().timeline?.messages.filter(m => m.direction === 'in').map(m => m.text), ['initial','newer']);
});

test('paired restart renders disk history during a stalled read and does not mark cached content read', async t => {
  const { bridge, grant, w, chat, app, vault } = await setup(t);
  w.register('alice');
  await chat('alice','saved before restart');
  await until(() => app.messages.page('alice').messages.some(m => m.status === 'complete'));
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const install = (host: Platform) => {
    host.kind = 'ios';
    host.historyCache = async (command, device, instance) => {
      assert.equal(device, vault.value?.deviceId);
      assert.equal(instance, vault.value?.instanceId);
      if (command.kind === 'list') return {ok:true, data:{directory:'test',
        items:[...files].map(([key, bytes])=>({key,size:bytes.length,at:1}))}};
      if (command.kind === 'read') return {ok:true, data:files.get(command.key) ?? null};
      if (command.kind === 'remove') for (const key of command.keys) files.delete(key);
      if (command.kind === 'write') files.set(command.key, new Uint8Array(command.bytes));
      return {ok:true,data:null};
    };
  };
  install(bridge);
  const client = new Client(bridge);
  const stop = client.start();
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().timeline);
  await client.history.directory(client.snapshot().home!.members);
  stop();
  assert.equal(files.size,1);
  assert.ok(!vault.contents.includes('saved before restart'));

  await chat('alice','after restart');
  await until(() => app.messages.page('alice').messages.filter(m => m.status === 'complete').length === 2);
  const next = host(vault);
  install(next.bridge);
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  const call = next.bridge.call;
  let marks = 0;
  next.bridge.call = async (route,params) => {
    if (route === 'timeline') await hold.promise;
    if (route === 'mark') marks++;
    return call(route,params);
  };
  const restarted = new Client(next.bridge);
  t.after(restarted.start());
  await until(() => restarted.snapshot().status === 'ready' && !!restarted.snapshot().historyPending);
  assert.equal(restarted.snapshot().timeline?.messages[0].text,'saved before restart');
  restarted.setViewing('alice');
  await restarted.readVisible('alice', app.store.latest());
  assert.equal(marks,0);
  hold.resolve();
  await until(() => !!restarted.snapshot().timeline && !restarted.snapshot().historyPending);
  const messages = restarted.snapshot().timeline!.messages;
  assert.deepEqual(messages.map(m => m.id), app.messages.page('alice').messages.map(m => m.id));
  assert.ok(messages.some(m => m.text === 'after restart'));
  next.disconnect();
  assert.equal(restarted.snapshot().status, 'offline');
  assert.ok(restarted.snapshot().timeline?.messages.some(m => m.text === 'after restart'));
});

test('an inbox check marks a notification read and stale clears preserve a newer revision', async t => {
  const {bridge, grant, cmd, app} = await setup(t);
  cmd('alice','bot',{name:'Alice'});
  const client = new Client(bridge);
  t.after(client.start());
  await until(()=>client.snapshot().status==='pair');
  await client.connect(grant);
  await until(()=>client.snapshot().refresh > 0);
  const add = (reason:string)=>app.store.transaction(()=>app.store.append('alice',{
    type:'inbox.native',key:'native1',projectId:'project',reason,
  }));
  add('native_changed');
  await client.refreshAttention();
  await until(()=>client.snapshot().inbox.some(i=>i.kind==='native'));
  const first = client.snapshot().inbox.find(i=>i.kind==='native')!;
  assert.equal(first.needsAction, false);
  await client.markInbox([first]);
  assert.ok(client.snapshot().inbox.find(i=>i.id===first.id)?.readAt);
  add('updated');
  assert.equal(await client.markInbox([first],'clearProcessed'),0);
  await client.refreshAttention();
  await until(()=>client.snapshot().inbox.some(i=>i.id===first.id && i.revision>first.revision && !i.readAt));
});

test('native speech sync never returns secrets, caches one revision and rejects a late reply after forget', async t => {
  const {link,grant,vault}=await setup(t);
  const {deviceId}=await link.pair(grant);
  const deviceKey='local-test-voice';
  const serverKey='server-test-voice';
  assert.equal(await link.speechKey({op:'save',deviceId,apiKey:deviceKey}),true);
  assert.equal(await link.speechKey({op:'has',deviceId}),true);
  assert.ok(!JSON.stringify(await link.restore()).includes(deviceKey));
  await assert.rejects(link.speechKey({op:'has',deviceId:'other'}), /not_paired/);
  let calls=0;
  let resume = () => {};
  const deferred = new Promise<void>(done=>{resume=done;});
  const mock=t.mock.method(globalThis,'fetch', async (url: string, init:RequestInit) => {
    assert.equal(new URL(url).pathname,'/v1/speech-key');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-botmeld-speech-key'),'sync');
    assert.equal(headers.get('x-api-key'),null);
    assert.equal(init.redirect,'error');
    calls++;
    const {key} = speechRecipient(headers.get('x-botmeld-speech-public'));
    return Response.json(sealSpeech(key,deviceId,{apiKey:serverKey,revision:String(calls)}));
  });
  const sync = (revision:string) => link.speechKey({op:'sync',deviceId,revision});
  const saved = (revision:string) => link.speechKey({op:'hasSynced',deviceId,revision});
  assert.equal(await saved('1'),false);
  await assert.rejects(link.speechKey({op:'hasSynced',deviceId:'other',revision:'1'}), /not_paired/);
  assert.equal(await sync('1'),true);
  assert.equal(await saved('2'),false);
  assert.equal(await saved('1'),true);
  assert.equal(await sync('1'),true);
  assert.equal(calls,1);
  assert.ok(!JSON.stringify(vault.value).includes(serverKey));
  const { serverSpeech, speechIdentity } = vault.value!;
  assert.ok(serverSpeech && speechIdentity);
  assert.equal(openSpeechKey(speechIdentity,deviceId,serverSpeech),serverKey);
  assert.throws(()=>openSpeechKey(speechIdentity,'other',serverSpeech),/speech_key_mismatch/);
  assert.throws(()=>openSpeechKey(speechIdentity,deviceId,{...serverSpeech,revision:'9'}),/speech_key_mismatch/);
  assert.equal(vault.value?.speechApiKey,deviceKey);
  mock.mock.restore();
  link.disconnect();
  const restored=await link.restore();
  assert.ok(restored && !JSON.stringify(restored).includes(serverKey) && !JSON.stringify(restored).includes(deviceKey));
  assert.ok(!JSON.stringify(restored).includes('PRIVATE KEY'));
  const status=t.mock.method(globalThis,'fetch', async (url:string) => {
    assert.equal(new URL(url).pathname,'/v1/speech');
    return Response.json({manage:true,syncAvailable:true,enabled:true,revision:'1'});
  });
  await link.call('speech',{kind:'status'});
  assert.equal(await sync('1'),true);
  assert.equal(status.mock.callCount(),1); // No second key download.
  status.mock.restore();
  const late=t.mock.method(globalThis,'fetch',async () => {
    await deferred;
    return Response.json({...serverSpeech,revision:'2'});
  });
  const pending=sync('2');
  await link.speechKey({op:'forget',deviceId});
  resume();
  await assert.rejects(pending,/speech_cancelled/);
  late.mock.restore();
  assert.equal(vault.value?.serverSpeech,undefined);
  assert.equal(await saved('1'),false);
  assert.equal(await link.speechKey({op:'has',deviceId}),true);
  assert.equal(await link.speechKey({op:'clear',deviceId}),false);
  assert.equal(await link.speechKey({op:'has',deviceId}),false);
  link.forget();
  assert.equal(vault.value,null);
});

test('slow inbox coalesces reads without stalling the selected desk, rejected reads reveal the latest revision', async t => {
  const {bridge, grant, w, chat, app} = await setup(t);
  w.register('alice');
  w.register('bob');
  bridge.kind = 'ios';
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().desk && !!client.snapshot().notificationSettings);
  const call = bridge.call;
  const gate = Promise.withResolvers<void>();
  const deny = Promise.withResolvers<void>();
  t.after(() => { gate.resolve(); deny.resolve(); });
  let pages = 0;
  bridge.call = async (key, args) => {
    if (key === 'inbox') {
      pages++;
      assert.equal(args?.open,1);
      await gate.promise;
    }
    if (key === 'mark' && args?.kind === 'readSession') {
      await deny.promise;
      return {ok:false,error:'stale_inbox_item'};
    }
    return call(key, args);
  };
  await client.select('bob');
  await until(() => client.snapshot().desk?.botId === 'bob' && pages === 1);
  // Device registration can advance the revision during navigation.
  const first = client.refreshAttention(), readCount = pages;
  const second = client.refreshAttention();
  assert.equal(pages,readCount);
  gate.resolve();
  await Promise.all([first,second]);
  const unread = () => client.snapshot().inbox.find(i => i.sessionId==='bob' && i.kind==='message');
  await chat('bob','first');
  await until(() => !!unread());
  client.setViewing('bob');
  const pending = client.readVisible('bob',app.store.latest());
  assert.equal(unread(),undefined);
  await chat('bob','newer');
  await until(() => unread()?.unreadCount===2);
  deny.resolve();
  await pending;
  assert.equal(unread()?.unreadCount,2);
});

test('per-session sends keep FIFO without blocking a sibling or repeating an in-flight approval', async t => {
  const {bridge,grant,w,task,app} = await setup(t);
  w.register('alice','Alice');
  w.register('bob','Bob');
  const id = task('alice','review','two-identical');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  const current = () => client.snapshot().issues.find(i => i.taskId===id && i.available);
  await until(() => !!current());
  const q = current()!;
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const call = bridge.call, messages:string[] = [];
  let decisions = 0;
  bridge.call = async (key,args) => {
    if (key === 'command') {
      decisions++;
      await gate.promise;
    }
    if (key === 'postMessage') {
      messages.push(String(args?.text));
      if (args?.text === 'first') await gate.promise;
    }
    return call(key,args);
  };
  const decide = () => client.answerRequest(q,'alice',{decision:'decline'});
  const pending = decide();
  await assert.rejects(decide(),/command_in_progress/);
  assert.match(client.snapshot().submitting!, /Alice/);
  assert.equal(decisions,1);
  client.enqueue('alice','first');
  client.enqueue('alice','second');
  client.enqueue('bob','third');
  await until(() => app.messages.page('bob').messages.some(m => m.direction==='out' && m.status==='complete'));
  assert.deepEqual(messages,['first','third']);
  gate.resolve();
  await pending;
  await until(() => !client.snapshot().outbox.length);
  assert.deepEqual(messages,['first','third','second']);
  assert.equal(decisions,1);
  assert.equal(client.snapshot().submitting,undefined);
});

test('rapid pins and shared edits show the last intent, coalesce, and reconcile refused and conflicting writes', async t => {
  const {bridge, grant, w, l} = await setup(t);
  w.register('alice');
  const client = new Client(bridge);
  t.after(client.start());
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => !!client.snapshot().desk);
  const call = bridge.call, gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  let pin = 0, saves = 0, refused = false;
  bridge.call = async (route,args) => {
    if (route === 'work' && args?.kind === 'pinConversation') {
      pin++;
      await gate.promise;
      if (refused) return {ok:false,error:'invalid_member'};
    }
    if (route === 'savePresets') {
      saves++;
      await gate.promise;
    }
    return call(route,args);
  };
  const current = () => client.snapshot().home!.members.find(m => m.sessionId==='alice')!;
  const firstPin = client.pinConversation('alice',true);
  assert.equal(current().pinned,true);
  await client.pinConversation('alice',false);
  assert.equal(current().pinned,false);
  await client.pinConversation('alice',true);
  const old = client.snapshot().presets;
  const edit = (name:string) => client.setPresets({...old,roles:[{name,title:'title',instructions:'do work'}]});
  const edits = [edit('first'),edit('second'),edit('last')];
  assert.equal(client.snapshot().presets.roles[0]?.name,'last');
  gate.resolve();
  await firstPin;
  assert.deepEqual(await Promise.all(edits),[false,false,true]);
  assert.equal(pin,1);
  assert.equal(saves,2);
  assert.equal(l.member('alice').pinned,true);
  assert.equal(client.snapshot().presets.roles[0]?.name,'last');
  refused = true;
  await client.pinConversation('alice',false);
  assert.equal(current().pinned,true);
  assert.equal(await edit('stale'),false);
  assert.equal(client.snapshot().presets.roles[0]?.name,'last');
});

test('Windows focus changes update presence immediately but defer the native shortcut check', async t => {
  const { bridge, grant } = await setup(t);
  let checks = 0;
  const states: boolean[] = [];
  const client = new Client({
    ...bridge,
    kind: 'windows',
    notificationPermission: async () => ({ ok: true, data: ++checks === 1 ? 'granted' : 'denied' }),
    call: async (key, params) => {
      if (key === 'operation' && params?.kind === 'register') states.push(params.foreground as boolean);
      return bridge.call(key, params);
    },
  });
  const stop = client.start();
  t.after(stop);
  await until(() => client.snapshot().status === 'pair');
  await client.connect(grant);
  await until(() => client.snapshot().systemPermission === 'granted');
  const before = client.snapshot();
  states.length = 0;
  for (const focus of [false, true, false, true]) client.focused(focus);
  assert.deepEqual(states, [false, true, false, true]);
  assert.equal(checks, 1);
  assert.equal(client.snapshot(), before);
  await until(() => client.snapshot().systemPermission === 'denied');
  assert.equal(checks, 2);
});
