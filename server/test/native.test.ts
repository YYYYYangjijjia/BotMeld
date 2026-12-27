import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { NativeExecution, NativeProvider, NativeResult, NativeThread } from '../src/native/provider.ts';
import type { NativePage, NativeRow } from '../src/native/contracts.ts';
import { NativeJournal } from '../src/native/journal.ts';
import { DirectoryAccess } from '../src/directory-access.ts';
import { serverFolders } from '../src/project-files.ts';
import { randomUUID } from 'node:crypto';
import { administrator } from '../src/devices.ts';
import { Store } from '../src/store.ts';
import { Fault, type Dict } from '../src/common.ts';
import { connected, request } from './connected.ts';
import { until } from './util.ts';

function thread(id: string, cwd: string): NativeThread {
  return {
    engine: 'codex',
    id,
    cwd,
    title: id,
    model: 'model',
    account: 'original',
    profile: 'profile',
    state: 'idle',
    version: '0',
    updatedAt: 1,
    features: {
      read: true,
      observe: true,
      send: true,
      pause: false,
      interrupt: true,
      takeover: true,
      convert: true,
    },
  };
}
const projectId = 'study';
async function suite(t: TestContext) {
  const calls: NativeExecution[] = [],
    stops: string[] = [];
  const done = new Map<string, ReturnType<typeof Promise.withResolvers<NativeResult>>>();
  let begin: Promise<void> | undefined, inspect: Promise<void> | undefined;
  const snapshots = new Map<string, NativeThread>();
  const provider: NativeProvider = {
    engine: 'codex',
    scan: async (cwd) =>
      ['one', 'two', 'wrong'].map((id) => {
        if (!snapshots.has(id)) snapshots.set(id, thread(id, id === 'wrong' ? cwd + '/nested' : cwd));
        return structuredClone(snapshots.get(id)!);
      }),
    read: async (key) => {
      await inspect;
      const current = snapshots.get(key.id)!;
      if (key.profile !== current.profile || key.account !== current.account)
        throw new Fault('native_changed', 409);
      return {
        thread: structuredClone(current),
        messages: [{ id: 'history', role: 'assistant', text: 'personal original content' }],
      };
    },
    inspectManaged: async (_cwd, id) => structuredClone(snapshots.get(id)!),
    takeover: async (input) => {
      input.commit();
      const task = Promise.withResolvers<NativeResult>();
      input.started({
        id: input.thread.externalTurn!,
        interrupt: async () => {
          stops.push('explicit');
          task.resolve({ status: 'interrupted' });
        },
      });
      input.detach!.addEventListener(
        'abort',
        () => task.resolve({ status: 'uncertain', reason: 'native_detached' }),
        { once: true },
      );
      return task.promise;
    },
    run: async (input) => {
      await begin;
      input.commit();
      calls.push(input);
      const key = input.thread.id;
      const task = Promise.withResolvers<NativeResult>();
      done.set(key, task);
      input.started({
        id: 'turn' + calls.length,
        interrupt: async () => {
          stops.push(key);
        },
      });
      input.output({ kind: 'delta', text: 'visible live only' });
      input.output({ kind: 'tool', id: 'tool1', name: 'reading', state: 'running' });
      return task.promise;
    },
  };
  const s = await connected(t, Date.now, [], [provider]);
  t.after(async () => {
    for (const v of done.values()) v.resolve({ status: 'completed' });
    await s.server.close();
  });
  const alice = s.cmd('owner', 'project', { name: 'Study', projectId, coordinatorName: 'Alice' });
  const a = (await s.pair('windows', true)).c;
  const b = await s.pair('android', true);
  const guest = (await s.pair('ios')).c;
  const api = (input: Dict, client = a) => request<NativePage>(client, '/native', { projectId, ...input });
  const list = () => api({ kind: 'list' });
  const page = await list();
  assert.equal(page.items.length, 2);
  let seq = 0;
  const edit = async (r: NativeRow, kind: string, extra: Dict = {}, client = a) =>
    (await api({ kind, version: r.version, key: r.key, commandId: 'op' + ++seq, ...extra }, client))
      .items[0]!;
  const link = async (index = 0) => edit(page.items[index]!, 'link');
  const grant = (r: NativeRow) => edit(r, 'grant', { writable: true, allowedBots: [alice.memberId] });
  const status = async (r: NativeRow) => (await api({ kind: 'status', key: r.key })).items[0]!;
  const read = (r: NativeRow) => api({ kind: 'read', key: r.key });
  const end = async (id: string, result: NativeResult = { status: 'completed' }) => {
    done.get(id)!.resolve(result);
    const key = page.items.find((r) => r.title === id)!.key;
    await until(() => !s.app.native!.runs.busy(key));
  };
  const waitStart = (promise: Promise<void>) => {
    begin = promise;
  };
  const waitInspect = (promise: Promise<void>) => {
    inspect = promise;
  };
  return {
    ...s,
    provider,
    a,
    b,
    guest,
    api,
    list,
    link,
    grant,
    read,
    edit,
    status,
    page,
    alice,
    calls,
    stops,
    end,
    snapshots,
    waitStart,
    waitInspect,
  };
}
function target(r: NativeRow) {
  return { runId: r.run!.id, turnId: r.run!.turnId, control: r.run!.control };
}

test('discovery and linkage check project, device, profile and managed ownership', async (t) => {
  const { api, guest, read, page, link, snapshots, edit, list, app, store } = await suite(t);
  const key = page.items[0]!.key;
  await assert.rejects(api({ kind: 'list' }, guest), /native_denied/);
  await assert.rejects(api({ kind: 'list', cwd: '..' }), /unknown_field/);
  await assert.rejects(api({ kind: 'read', key }), /native_not_found/);
  assert.ok(!JSON.stringify(page).includes('profile'));
  const linked = await link();
  assert.equal(linked.writable, false);
  await assert.rejects(edit(linked, 'send', { text: 'no' }), /native_denied/);
  assert.equal((await read(linked)).messages?.length, 1);
  await assert.rejects(edit(linked, 'grant', { writable: true, allowedBots: ['no'] }), /member_not_found/);
  await assert.rejects(api({ kind: 'status', key, projectId: 'elsewhere' }), /project_not_found/);
  snapshots.get('one')!.profile = 'different';
  await assert.rejects(read(linked), /native_changed/);
  const invalid = (await list()).items.find((v) => v.key === key)!;
  assert.equal(invalid.reason, 'native_changed');
  assert.equal(invalid.features.read, false);
  await edit(invalid, 'unlink');
  assert.equal(app.native!.journal.get(key), undefined);
  assert.equal(JSON.stringify(store.after(0)).includes('personal original content'), false);
});

test('separate active sessions, reconnect relay, streaming, tool status, stale stop and receipt storage', async (t) => {
  const { calls, b, api, edit, grant, link, status, stops, end, store } = await suite(t);
  const a = await grant(await link()),
    other = await grant(await link(1));
  const request = {
    kind: 'send',
    text: '  Exact\nprompt  ',
    commandId: 'same',
    key: a.key,
    version: a.version,
  };
  const responses = await Promise.all([api(request), api(request)]);
  assert.equal(responses[0]!.items[0]!.run?.id, responses[1]!.items[0]!.run?.id);
  await assert.rejects(api({ ...request, text: 'another' }), /native_conflict/);
  await assert.rejects(api(request, b.c), /native_conflict/);
  await edit(other, 'send', { text: 'different' });
  assert.deepEqual(
    calls.map((e) => e.text),
    [request.text, 'different'],
  );
  const r = await status(a);
  assert.equal(r.run?.text, 'visible live only');
  assert.equal(r.run?.tools?.[0]?.state, 'running');
  assert.equal(r.run?.received, true);
  await assert.rejects(edit(r, 'pause', target(r)), /native_unsupported/);
  await assert.rejects(edit(await status(other), 'interrupt', target(r)), /native_control_changed/);
  const interrupt = { kind: 'interrupt', commandId: 'stop', key: a.key, version: r.version, ...target(r) };
  assert.equal((await api(interrupt)).items[0]!.run?.phase, 'interrupting');
  await api(interrupt);
  assert.deepEqual(stops, ['one']);
  assert.equal((await status(other)).run?.phase, 'running');
  await end('one', { status: 'interrupted' });
  await end('two');
  const resumed = await status(a);
  assert.equal(resumed.run?.phase, 'interrupted');
  assert.equal(resumed.run?.text, undefined);
  await edit(resumed, 'send', { text: 'new' });
  await api(interrupt);
  await assert.rejects(edit(await status(a), 'interrupt', target(r)), /native_control_changed/);
  assert.equal((await status(a)).run?.phase, 'running');
  assert.equal(stops.length, 1);
  await end('one');
  const serialized = JSON.stringify([
    ...store.after(0),
    ...store.db.prepare('SELECT data FROM native_receipts').all(),
  ]);
  assert.doesNotMatch(serialized, /Exact|visible live only|personal original content|different/);
});

test('claim, permissions, required approval and verified uncertain state never replay input', async (t) => {
  const { grant, link, edit, b, status, calls, api, end, app } = await suite(t);
  const r = await edit(await grant(await link()), 'claim');
  await assert.rejects(edit(r, 'send', { text: 'other' }, b.c), /native_denied/);
  await edit(r, 'send', { text: 'approved?' });
  const approval = calls[0]!.approval!('abc', 'review this operation');
  const live = await status(r);
  const card = app.inbox.page('server').items.find((i) => i.native?.key === r.key);
  assert.ok(card && !card.closed);
  const data = { ...target(live), id: live.run?.approval?.id, approve: true };
  await assert.rejects(edit(live, 'approval', data, b.c), /native_denied/);
  await edit(live, 'approval', data);
  assert.equal(await approval, true);
  await assert.rejects(edit(live, 'approval', data), /native_control_changed/);
  await end('one', { status: 'uncertain' });
  const final = await status(r);
  await assert.rejects(edit(final, 'send', { text: 'replay' }), /native_review_required/);
  const checked = await edit(final, 'review');
  assert.equal(checked.run, undefined);
  const released = await edit(checked, 'release');
  assert.equal(released.controller, 'none');
  assert.equal((await api({ kind: 'read', key: released.key })).receipts?.[0]?.phase, 'uncertain');
  assert.equal(calls.length, 1);
});

test('revocation during launch, delayed reads, losing control and device removal recheck authority', async (t) => {
  const { edit, grant, link, api, b, read, status, calls, waitStart, waitInspect, admin, stops, end, app } =
    await suite(t);
  const start = Promise.withResolvers<void>();
  waitStart(start.promise);
  const r = await edit(await grant(await link()), 'send', { text: 'never delivered' });
  const limited = await edit(r, 'grant', { writable: false, allowedBots: [] });
  start.resolve();
  await until(() => !app.native!.runs.busy(r.key));
  assert.equal((await status(r)).run?.phase, 'rejected');
  assert.equal(calls.length, 0);
  const writable = await grant(limited);
  const owned = await edit(writable, 'claim', {}, b.c);
  await edit(owned, 'send', { text: 'active' }, b.c);
  await request(admin, '/devices', { kind: 'revoke', deviceId: b.id });
  await until(() => stops.length === 1);
  await end('one', { status: 'interrupted' });
  const released = await status(r);
  assert.equal(released.controller, 'none');
  const deferred = Promise.withResolvers<void>();
  waitInspect(deferred.promise);
  const result = read(r);
  await edit(released, 'unlink');
  deferred.resolve();
  await assert.rejects(result, /native_not_found|native_changed/);
  await assert.rejects(api({ kind: 'status', key: r.key }, b.c), /unauthorized/);
});

test('an authorized managed Bot can relay only the selected prompt for a current human turn', async (t) => {
  const { app, a, guest, link, grant, alice, edit, calls, status, end, replies } = await suite(t);
  const linked = await grant(await link());
  const { sessionId } = alice;
  const tool = async (client: typeof a, id: string, r: NativeRow) => {
    const prior = replies(sessionId).length;
    await request(client, '/messages', {
      id,
      sessionId,
      text:
        'Test tool:' +
        JSON.stringify({
          tool: 'native_session',
          args: {
            operation: 'send',
            key: r.key,
            version: r.version,
            text: '  Forward just this.\nNo other instructions.  ',
          },
        }),
    });
    await until(() => replies(sessionId).length > prior && replies(sessionId).at(-1)?.status === 'complete');
  };
  await tool(guest, 'fromguest', linked);
  assert.equal(calls.length, 0);
  await tool(a, 'fromowner', linked);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.text, '  Forward just this.\nNo other instructions.  ');
  assert.deepEqual(calls[0]?.images, []);
  const started = await status(linked);
  assert.equal(started.run?.source?.messageId, 'fromowner');
  assert.equal(started.run?.botId, alice.memberId);
  await end('one');
  const revoked = await edit(started, 'grant', { writable: true, allowedBots: [] });
  assert.equal(app.native!.forBot(projectId, alice.memberId!).length, 0);
  await assert.rejects(
    edit(revoked, 'send', { botId: alice.memberId, source: started.run!.source, text: 'relay again' }),
    /native_denied/,
  );
});

test('a source withdrawn during launch is not sent and cannot authorize future retries', async (t) => {
  const { a, grant, link, alice, status, waitStart, edit, calls, app } = await suite(t);
  const gate = Promise.withResolvers<void>();
  waitStart(gate.promise);
  await request(a, '/messages', { sessionId: alice.sessionId, id: 'fromowner', text: 'initial' });
  const row = await grant(await link());
  const source = { sessionId: alice.sessionId, messageId: 'fromowner', version: 1 };
  const next = await edit(row, 'send', { botId: alice.memberId, source, text: 'final' });
  await request(a, '/messages', { kind: 'withdraw', ...source, id: 'reject' });
  gate.resolve();
  await until(() => !app.native!.runs.busy(row.key));
  assert.equal(calls.length, 0);
  assert.equal((await status(next)).run?.reason, 'native_source_changed');
  await assert.rejects(
    edit(next, 'send', { botId: alice.memberId, source, text: 'final' }),
    /native_source_changed/,
  );
});

test('subscriptions wake only their authorized target, deduplicate and stop on revoke', async (t) => {
  const { app, store, link, grant, edit, alice, snapshots, read } = await suite(t);
  const watched = await edit(await grant(await link()), 'follow', { enabled: true, botId: alice.memberId });
  const subscribed = await edit(watched, 'follow', { enabled: true });
  const view = () => app.inbox.page('server').items.filter((i) => i.native?.key === watched.key && !i.closed);
  const notices = () =>
    store.db.prepare("SELECT data FROM notices WHERE json_extract(data,'$.source')='native'").all();
  snapshots.get('one')!.version = '1';
  const updated = await read(subscribed);
  await read(updated.items[0]!);
  assert.equal(view().length, 1);
  assert.equal(notices().length, 1);
  assert.doesNotMatch(JSON.stringify(notices()), /personal original content/);
  const cleared = await edit(updated.items[0]!, 'follow', { enabled: false });
  const stopped = await edit(cleared, 'follow', { enabled: false, botId: alice.memberId });
  snapshots.get('one')!.version = '2';
  await read(stopped);
  assert.equal(view().length, 0);
  assert.equal(notices().length, 1);
  assert.equal(app.work.board.pending().length, 0);
});

test('conversion is explicit, preserves the binding, and external handover locks managed chat across failures', async (t) => {
  const { api, app, grant, link, edit, list, snapshots, chat } = await suite(t);
  const r = await grant(await link());
  await assert.rejects(edit(r, 'convert', { name: 'Sam' }), /native_denied/);
  const command = {
    kind: 'convert',
    commandId: 'convert1',
    key: r.key,
    version: r.version,
    name: 'Sam',
    confirm: true,
  };
  const { convertedSession } = await api(command);
  assert.ok(convertedSession);
  assert.equal((await api(command)).convertedSession, convertedSession);
  assert.equal(app.work.ledger.state(convertedSession)?.binding?.nativeId, 'one');
  const page = await list();
  assert.equal(page.items.filter((i) => i.key === r.key).length, 1);
  const own = page.items.find((i) => i.managed?.sessionId === convertedSession)!;
  assert.equal(own.controller, 'mine');
  await assert.rejects(api({ kind: 'read', key: r.key }), /native_not_found/);
  const away = await edit(own, 'release');
  assert.ok(away.managed?.command);
  await assert.rejects(chat(convertedSession, 'not until returned'), /native_away/);
  const engine = snapshots.get('one')!;
  engine.state = 'busy';
  await assert.rejects(edit(away, 'claim'), /native_busy/);
  engine.state = 'idle';
  engine.account = 'other';
  await assert.rejects(edit(away, 'claim'), /native_changed/);
  engine.account = 'original';
  const back = await edit(away, 'claim');
  assert.equal(back.controller, 'mine');
  assert.equal(app.native!.away(convertedSession), false);
  await assert.rejects(edit(own, 'release'), /native_changed/);
});

test('server restart distinguishes pre-submission rejection from unknown acceptance and never persists stream bodies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-restart-'));
  const path = join(dir, 'probe.db');
  let store = new Store(path, 'test');
  try {
    const journal = new NativeJournal(store);
    for (const phase of ['opening', 'submitted', 'running'] as const)
      journal.write(phase, {
        id: phase,
        commandId: 'id' + phase,
        phase,
        received: phase === 'running',
        at: 1,
        control: 1,
        text: 'transient',
        tools: [{ id: 't', state: 'running', name: 'sensitive' }],
      });
    store.close();
    store = new Store(path, 'test');
    const restored = new NativeJournal(store);
    for (const phase of ['opening', 'submitted', 'running']) {
      const [v] = restored.receipts(phase);
      assert.equal(v?.phase, phase === 'opening' ? 'rejected' : 'uncertain');
      assert.equal(v?.tools, undefined);
      assert.equal(v?.text, undefined);
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('permissions apply to direct API and read/list through a managed Bot, even before the first tool call', async (t) => {
  const { link, alice, guest, replies, store, a } = await suite(t);
  const r = await link();
  for (const [i, operation] of ['list', 'read'].entries()) {
    const args = operation === 'list' ? { operation } : { operation, key: r.key };
    const ask = (id: string) => ({
      sessionId: alice.sessionId,
      id,
      text: 'Test tool:' + JSON.stringify({ tool: 'native_session', args }),
    });
    await request(guest, '/messages', ask('guest' + i));
    await until(() => replies(alice.sessionId)[2 * i]?.status === 'complete');
    assert.doesNotMatch(replies(alice.sessionId).at(-1)!.text, /personal original content|canRelay/);
    await request(a, '/messages', ask('owner' + i));
    await until(() => replies(alice.sessionId)[2 * i + 1]?.status === 'complete');
    assert.match(replies(alice.sessionId).at(-1)!.text, i ? /personal original content/ : /canRelay/);
  }
  const links = store.db.prepare('SELECT data FROM native_links').all();
  assert.doesNotMatch(JSON.stringify(links), /personal original content|"title"/);
});

test('invalid binding after an unknown result can be detached without claiming success, and new account has fresh receipts', async (t) => {
  const { link, grant, edit, read, list, status, end, snapshots, store } = await suite(t);
  const r = await grant(await link());
  await edit(r, 'send', { text: 'test' });
  await end('one', { status: 'uncertain' });
  const waiting = await status(r);
  await assert.rejects(edit(waiting, 'unlink', { abandon: true }), /native_review_required/);
  snapshots.get('one')!.account = 'newaccount';
  await assert.rejects(read(r), /native_changed/);
  const changed = await status(r);
  assert.equal(changed.features.read, false);
  assert.equal(changed.reason, 'native_changed');
  await assert.rejects(edit(changed, 'unlink'), /native_review_required/);
  await edit(changed, 'unlink', { abandon: true });
  const fresh = await edit((await list()).items.find((x) => x.key === r.key)!, 'link');
  assert.equal(fresh.writable, false);
  assert.equal(fresh.run, undefined);
  assert.equal((await read(fresh)).receipts?.length, 0);
  assert.equal(
    store.db
      .prepare("SELECT count(*) n FROM native_receipts WHERE json_extract(data,'$.phase')='uncertain'")
      .get()?.n,
    1,
  );
});

test('a followed terminal event and refresh of that same engine revision trigger only one wake', async (t) => {
  const { link, grant, edit, alice, end, read, snapshots, app, store } = await suite(t);
  const viewer = await edit(await grant(await link()), 'follow', { enabled: true });
  const subscribed = await edit(viewer, 'follow', { enabled: true, botId: alice.memberId });
  await edit(subscribed, 'send', { text: 'hello' });
  snapshots.get('one')!.version = 'after-reply';
  await end('one');
  const revision = app.inbox.page('server').items.find((i) => i.native?.key === subscribed.key)!.revision;
  await read(subscribed);
  assert.equal(
    app.inbox.page('server').items.find((i) => i.native?.key === subscribed.key)!.revision,
    revision,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM notices WHERE json_extract(data,'$.source')='native'").get()?.n,
    1,
  );
  snapshots.get('one')!.version = 'new-external';
  await read(subscribed);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM notices WHERE json_extract(data,'$.source')='native'").get()?.n,
    2,
  );
});

test('external turn authority is tied to its turn, release and revocation detach without interrupt', async (t) => {
  const { link, grant, edit, api, snapshots, app, status, read, b, stops, calls } = await suite(t);
  const r = await link();
  const thread = snapshots.get('one')!;
  thread.state = 'busy';
  thread.features.send = false;
  thread.externalTurn = 's1';
  const authorized = await grant((await read(r)).items[0]!);
  thread.externalTurn = 's2';
  await assert.rejects(edit(authorized, 'claim'), /native_changed/);
  const now = (await read(r)).items[0]!;
  await edit(now, 'claim');
  const live = await status(r);
  assert.equal(live.run?.external, true);
  assert.equal(live.run?.received, true);
  await assert.rejects(edit(live, 'interrupt', target(live), b.c), /native_denied/);
  await edit(live, 'release');
  await until(() => !app.native!.runs.busy(r.key));
  const returned = await status(r);
  assert.equal(returned.run?.phase, 'released');
  assert.equal(returned.controller, 'none');
  await edit(returned, 'claim', {}, b.c);
  await request(b.c, '/devices', { kind: 'revoke', deviceId: b.id });
  await until(() => !app.native!.runs.busy(r.key));
  assert.deepEqual(stops, []);
  assert.equal(calls.length, 0);
  await edit(await status(r), 'claim');
  const controlled = await status(r);
  await assert.rejects(edit(controlled, 'interrupt', target(live)), /native_control_changed/);
  await edit(controlled, 'interrupt', target(controlled));
  await until(() => !app.native!.runs.busy(r.key));
  assert.deepEqual(stops, ['explicit']);
  assert.equal((await api({ kind: 'status', key: r.key })).items[0]?.run?.phase, 'interrupted');
});

test('resident Bot proposals need a human decision, native binding is independently scoped and read-only', async (t) => {
  const { a, b, app, l, alice, page, edit, guest, replies, calls, api, waitInspect } = await suite(t);
  const { sessionId } = alice;
  async function ask(id: string, tool: string, args: Dict) {
    const start = replies(sessionId).length;
    await request(a, '/messages', { id, sessionId, text: 'Test tool:' + JSON.stringify({ tool, args }) });
    await until(
      () =>
        replies(sessionId).length > start &&
        replies(sessionId).at(-1)?.status === 'complete' &&
        app.work.proposals
          .page(sessionId, app.messages.page(sessionId).messages)
          .some((p) => p.messageId === id),
    );
    const p = app.work.proposals
      .page(sessionId, app.messages.page(sessionId).messages)
      .find((p) => p.messageId === id);
    assert.ok(p, replies(sessionId).at(-1)?.text);
    return p;
  }
  const profile = { name: 'Vera', title: 'Reviewer', instructions: 'Review papers independently.',
    pet: { kind: 'owl', color: '#6289ab', item: 'bow' } };
  const p = await ask('newbot', 'bot_propose', profile);
  assert.deepEqual(p.profile?.pet, profile.pet);
  assert.equal(p.status, 'pending');
  assert.equal(p.projectId, projectId);
  const proposal = { kind: 'botProposal', sessionId, proposalId: p.id, action: 'approve' };
  const names = () =>
    app.store.db.prepare("SELECT id FROM members WHERE json_extract(data,'$.name')='Vera'").all();
  assert.equal(names().length, 0);
  assert.throws(
    () =>
      app.work.command(
        { ...proposal, id: 'bad' },
        { turnId: 'bogus', member: l.actor(sessionId)!, basedOn: [] },
      ),
    /not_allowed/,
  );
  await assert.rejects(request(a, '/work', { ...proposal, id: 'extra', name: 'tampered' }));
  const [accepted, again] = await Promise.all(
    [a, b.c].map((device, i) =>
      request<{ memberId: string }>(device, '/work', { ...proposal, id: 'approve' + i }),
    ),
  );
  assert.ok(accepted && again);
  assert.equal(accepted.memberId, again.memberId);
  assert.equal(names().length, 1);
  const bot = l.bot(accepted.memberId);
  assert.deepEqual(l.appearance(bot), profile.pet);
  assert.deepEqual(bot.scope, { kind: 'project', id: projectId });
  assert.equal(bot.instructions, profile.instructions);
  assert.equal(app.native!.forBot(projectId, bot.id).length, 0);
  const grant = { botId: bot.id, proposalId: p.id, confirm: true };
  const row = page.items[0]!;
  await assert.rejects(edit(row, 'bindReadOnly', grant, guest), /native_denied/);
  await assert.rejects(edit(row, 'bindReadOnly', { ...grant, confirm: false }), /native_denied/);
  await assert.rejects(edit(row, 'bindReadOnly', { ...grant, botId: alice.memberId }), /stale_bot_proposal/);
  const cmd = { kind: 'bindReadOnly', commandId: 'unique', key: row.key, version: row.version, ...grant };
  const linked = (await api(cmd)).items[0]!;
  assert.equal(linked.linked, true);
  assert.equal(linked.writable, false);
  assert.deepEqual(linked.allowedBots, [bot.id]);
  assert.equal((await api(cmd)).items[0]!.version, linked.version);
  assert.equal(app.native!.forBot(projectId, bot.id).length, 1);
  assert.equal(app.native!.forBot(projectId, alice.memberId!).length, 0);
  await assert.rejects(edit(page.items[1]!, 'bindReadOnly', grant), /stale_bot_proposal/);
  await assert.rejects(edit(linked, 'send', { text: 'no write' }), /native_denied/);
  const bind = await ask('suggest', 'native_binding_propose', { hint: 'Follow this report.' });
  assert.ok(!bind.profile);
  const linkedAgain = await edit(linked, 'bindReadOnly', {
    botId: alice.memberId,
    proposalId: bind.id,
    confirm: true,
  });
  assert.deepEqual(linkedAgain.allowedBots, [bot.id, alice.memberId]);
  assert.equal(linkedAgain.writable, false);
  const late = await ask('revocable', 'native_binding_propose', { hint: 'Propose the other thread.' });
  const deferred = Promise.withResolvers<void>();
  waitInspect(deferred.promise);
  const pending = edit(page.items[1]!, 'bindReadOnly', { ...grant, proposalId: late.id });
  await request(a, '/messages', {
    kind: 'withdraw',
    sessionId,
    id: 'withdrawBinding',
    messageId: 'revocable',
    version: 1,
  });
  deferred.resolve();
  await assert.rejects(pending, /stale_bot_proposal/);
  assert.equal(calls.length, 0);
  const refused = await ask('another', 'bot_propose', { ...profile, name: 'Other' });
  await request(a, '/work', { ...proposal, id: 'drop', proposalId: refused.id, action: 'dismiss' });
  await assert.rejects(
    request(a, '/work', { ...proposal, id: 'late', proposalId: refused.id }),
    /stale_bot_proposal/,
  );
});

test('asking before file access does not hide authorized native history or break repeated batch binding', async (t) => {
  const { app, alice, link, edit, grant, snapshots, calls, script } = await suite(t);
  const botId = alice.memberId!;
  const cwd = snapshots.get('one')!.cwd;
  const roots = serverFolders(join(cwd, '..'), []);
  const dirs = new DirectoryAccess(app, roots);
  app.directories = dirs;
  const path = [...roots.folders.keys()][0]!;
  const rule = (mode: string) =>
    dirs.save({ path, mode, version: dirs.read(undefined, path).version }, administrator);
  const rows = [await link(0), await link(1)];
  rule('ask');
  const visible = () => app.native!.forBot(projectId, botId);
  for (const row of rows) {
    const bound = await edit(row, 'bindReadOnly', { botId, confirm: true });
    assert.equal(bound.projectRead, true);
    assert.ok(bound.allowedBots.includes(botId));
    assert.ok((await app.native!.readForBot(projectId, row.key, botId)).messages?.length);
    await assert.rejects(grant(bound), /directory_denied/);
  }
  assert.equal(visible().length, 2);
  assert.ok(visible().every((r) => !r.canRelay));
  assert.match(await script('owner', 'directory_files', { path }), /directory_request_required/);
  rule('none');
  assert.deepEqual(visible(), []);
  assert.throws(() => app.native!.readForBot(projectId, rows[0]!.key, botId), /native_denied/);
  rule('ask');
  const one = visible()[0]!;
  await edit({ ...rows.find((r) => r.key === one.key)!, version: one.version }, 'grant', {
    allowedBots: [],
    writable: false,
  });
  assert.equal(visible().length, 1);
  assert.equal(calls.length, 0);
});

test('external activity can advance during a read-only link but cannot replace the identity', async (t) => {
  const { snapshots, page, link, edit, read, alice, calls, stops } = await suite(t);
  const current = snapshots.get('one')!;
  current.state = 'busy';
  current.version = 'more-output';
  current.externalTurn = 'external';
  current.features.send = false;
  const linked = await link();
  assert.ok(linked.canBindReadOnly);
  current.version = 'next-output';
  const bound = await edit(linked, 'bindReadOnly', { botId: alice.memberId, confirm: true });
  assert.equal(bound.state, 'busy');
  assert.ok((await read(bound)).messages?.length);
  assert.deepEqual(bound.allowedBots, [alice.memberId]);
  snapshots.get('two')!.profile = 'another-profile';
  await assert.rejects(edit(page.items[1]!, 'link'), /native_changed/);
  assert.deepEqual([calls, stops], [[], []]);
});

async function sources(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'bm-native-locations-'));
  const previous = process.env.BOTMELD_PROJECT_ROOTS;
  process.env.BOTMELD_PROJECT_ROOTS = root;
  t.after(() => {
    if (previous === undefined) delete process.env.BOTMELD_PROJECT_ROOTS;
    else process.env.BOTMELD_PROJECT_ROOTS = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const s = await suite(t);
  const repos = s.app.work.files.repositories;
  const command = (args: Dict) => repos.command(args, () => administrator);
  const change = (projectId: string, args: Dict) =>
    command({
      projectId,
      confirmed: true,
      revision: repos.directories.locations(projectId, administrator).revision,
      ...args,
    });
  const attach = async (projectId: string, name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    const list = await command({ kind: 'list' });
    assert.equal(list.kind, 'list');
    const ticket = await command({ kind: 'scan', key: list.items.find((i) => i.name === name)!.key });
    assert.equal(ticket.kind, 'preview');
    await change(projectId, { kind: 'bind', token: ticket.token, role: 'extra', writable: false });
    const id = repos.directories.catalog({ kind: 'project', id: projectId })[0]!.id;
    return { path, remove: () => change(projectId, { kind: 'extra', id, action: 'remove' }) };
  };
  return { ...s, root, attach };
}

test('an indexed main thread may be read from a pinned attached subdirectory, never promoted by a rescan', async (t) => {
  const { attach, provider, snapshots, page, edit, list, read, alice, app, calls } = await sources(t);
  const { path, remove } = await attach(projectId, 'attached');
  let cwd = join(path, 'nested');
  mkdirSync(cwd);
  provider.inspectReadOnly = async (key, pin) => ({ ...key, readLocation: { cwd, pin: pin(cwd) } });
  const original = provider.read;
  provider.read = async (key) => {
    const h = await original(key);
    h.thread.readLocation = key.readLocation;
    return h;
  };
  const bound = await edit(page.items[0]!, 'bindReadOnly', { botId: alice.memberId, confirm: true });
  assert.equal(bound.features.send, false);
  assert.equal(bound.features.convert, false);
  snapshots.get('one')!.version = 'appended';
  const updated = (await list()).items.find((r) => r.key === bound.key)!;
  assert.equal(updated.features.send, false);
  assert.equal(updated.features.takeover, false);
  assert.ok((await read(updated)).messages?.length);
  await assert.rejects(edit(updated, 'grant', { writable: true, allowedBots: [] }), /native_denied/);
  assert.equal(app.native!.forBot(projectId, alice.memberId!).length, 1);
  await remove();
  assert.equal(app.native!.forBot(projectId, alice.memberId!).length, 0);
  await assert.rejects(read(updated), /native_changed/);
  cwd = tmpdir();
  await assert.rejects(edit(page.items[1]!, 'link'), /native_changed/);
  assert.equal(calls.length, 0);
});

test('an exact external preview is per-device, scoped and grants one read-only history after confirmation', async (t) => {
  const { cmd, attach, provider, snapshots, api, list, read, edit, alice, guest, b, calls, app } =
    await sources(t);
  cmd('admin', 'project', { projectId: 'second', name: 'Other project' });
  const { path, remove } = await attach('second', 'external');
  const id = randomUUID();
  const source = thread(id, path);
  source.state = 'busy';
  snapshots.set(id, source);
  provider.locate = async (_cwd, requested, allow) => {
    assert.equal(requested, id);
    allow(path);
    return structuredClone(source);
  };
  const query = { kind: 'locate', engine: 'codex', id };
  await assert.rejects(api(query, guest), /native_denied/);
  await assert.rejects(api({ ...query, id: 'bad' }), /native_not_found/);
  await assert.rejects(api({ ...query, path }), /unknown_field/);
  const candidate = (await api(query)).items[0]!;
  assert.equal(candidate.readOnlySource, 'Other project');
  assert.ok(!JSON.stringify(candidate).includes(path));
  assert.ok(!(await list()).items.some((i) => i.key === candidate.key));
  await assert.rejects(edit(candidate, 'link', { confirm: true }, b.c), /native_not_found/);
  await assert.rejects(edit(candidate, 'link'), /native_denied/);
  await assert.rejects(read(candidate), /native_not_found/);
  const linked = await edit(candidate, 'link', { confirm: true });
  const second = cmd(alice.sessionId,'bot',{projectId,name:'Reviewer'});
  assert.equal(app.native!.forBot(projectId, second.memberId!).length, 1);
  assert.equal(linked.features.send, false);
  assert.ok((await read(linked)).messages?.length);
  assert.ok((await list()).items.find((i) => i.key === linked.key)?.linked);
  assert.equal(app.native!.forBot(projectId, alice.memberId!).length, 1);
  await assert.rejects(edit(linked, 'grant', { writable: true, allowedBots: [] }), /native_denied/);
  await assert.rejects(edit(linked, 'convert', { name: 'Bad', confirm: true }), /native_denied/);
  await remove();
  await assert.rejects(read(linked), /native_changed/);
  assert.equal(calls.length, 0);
});

test('plain links follow project membership, explicit revocation survives new joins and project sharing can be restored', async (t) => {
  const { app, alice, link, edit, cmd, status } = await suite(t);
  const r = await link();
  const b = cmd(alice.sessionId, 'bot', { projectId, name: 'Bob' });
  assert.deepEqual((await status(r)).allowedBots, [alice.memberId, b.memberId]);
  assert.equal(app.native!.forBot(projectId, b.memberId!)[0]?.canRelay, false);
  const following = await edit(r, 'follow', { enabled: true, botId: b.memberId });
  const revoked = await edit(following, 'grant', { writable: false, allowedBots: [] });
  assert.deepEqual(revoked.followers, []);
  cmd(alice.sessionId, 'bot', { projectId, name: 'Clara' });
  assert.deepEqual((await status(revoked)).allowedBots, []);
  await assert.rejects(
    edit(revoked, 'grant', { writable: true, projectRead: true, allowedBots: [] }),
    /native_denied/,
  );
  const shared = await edit(revoked, 'grant', { writable: false, projectRead: true, allowedBots: [] });
  assert.equal(shared.allowedBots.length, 3);
  assert.equal(shared.projectRead, true);
});

for (const requestAccess of [false, true])
  test('task-scoped read via ' + (requestAccess ? 'Worker request' : 'explicit delegation'), async (t) => {
    const { alice, app, l, link, edit, a, replies, calls, stops } = await suite(t);
    const r = await link();
    const args = {
      key: 'read',
      title: 'Review',
      brief: 'native-task',
      ...(requestAccess ? {} : { nativeKeys: [r.key] }),
    };
    await request(a, '/messages', {
      sessionId: alice.sessionId,
      id: 'review',
      text: 'Test tool:' + JSON.stringify({ tool: 'work_delegate', args }),
    });
    await until(() => replies(alice.sessionId)[0]?.status === 'complete');
    const result = replies(alice.sessionId)[0]!.text;
    const owner = l.bot(alice.memberId!);
    const task = l.list(owner)[0];
    assert.ok(task, result);
    await until(() => !!l.task(task.id).reports.length);
    const saved = l.task(task.id);
    assert.equal(saved.reports[0]?.summary, 'read');
    assert.throws(() => app.native!.forBot(projectId, saved.executorId!), /bot_required/);
    assert.equal(app.native!.taskReads.keys(saved), undefined);
    assert.deepEqual(app.native!.taskReads.keys({ ...saved, status: 'running' }), [r.key]);
    const reads = app.native!.taskReads;
    assert.deepEqual(reads.keys({ ...saved, run: saved.run + 1 }), undefined);
    assert.deepEqual(reads.keys({ ...saved, version: saved.version + 1 }), undefined);
    const revoked = await edit(r, 'grant', { writable: false, allowedBots: [] });
    assert.deepEqual(reads.keys({ ...saved, status: 'running' }), []);
    await edit(revoked, 'grant', { writable: false, allowedBots: [owner.id] });
    assert.deepEqual(reads.keys({ ...saved, status: 'running' }), []);
    assert.deepEqual([calls, stops], [[], []]);
  });

test('a guest cannot delegate a project link and revocation while the Worker reads withholds the response', async (t) => {
  const { a, guest, alice, app, link, edit, l, waitInspect, replies, provider } = await suite(t);
  const r = await link();
  const owner = l.bot(alice.memberId!);
  const delegate = async (client: typeof a, id: string) => {
    const args = { key: id, title: 'Scoped review', brief: 'native-task', nativeKeys: [r.key] };
    await request(client, '/messages', {
      id,
      sessionId: owner.sessionId,
      text: 'Test tool:' + JSON.stringify({ tool: 'work_delegate', args }),
    });
  };
  await delegate(guest, 'guestAttempt');
  await until(() => replies(owner.sessionId)[0]?.status === 'complete');
  assert.match(replies(owner.sessionId)[0]!.text, /native_denied/);
  assert.equal(l.list(owner).length, 0);
  let started = false;
  const original = provider.read;
  provider.read = async (...args) => {
    started = true;
    return original(...args);
  };
  const gate = Promise.withResolvers<void>();
  waitInspect(gate.promise);
  try {
    await delegate(a, 'grantedReview');
    await until(() => started);
    await edit(r, 'grant', { writable: false, allowedBots: [] });
  } finally {
    gate.resolve();
  }
  const task = l.list(owner)[0]!;
  await until(() => !!l.task(task.id).reports.length);
  assert.equal(l.task(task.id).reports[0]?.summary, 'denied');
  assert.equal(app.native!.forBot(projectId, owner.id).length, 0);
});

test('a matching rollout header never transfers a write grant across a compression boundary', async t => {
  const { snapshots, list, app, edit, grant } = await suite(t);
  const current = snapshots.get('one')!;
  current.rollout = { compressed: false, pin: 'same' };
  const row = (await list()).items.find(item => item.title === 'one')!;
  const linked = await grant(await edit(row, 'link'));
  current.profile = 'different-inode';
  current.rollout.compressed = true;
  await list();
  assert.equal(app.native!.journal.get(linked.key)?.invalid, 'native_changed');
});

test('passive links accept verified profile refresh and normal compacted history without a review', async t => {
  const { link, app, snapshots, list, store } = await suite(t);
  const current = snapshots.get('one')!;
  const linked = await link();
  current.readIdentity = 'verified-file';
  current.version = 'compacted';
  await list();
  const get = () => app.native!.journal.get(linked.key)!;
  assert.equal(get().thread.version, 'compacted');
  current.profile = 'new-config';
  await list();
  assert.equal(get().thread.profile, 'new-config');
  assert.equal(get().writable, false);
  assert.ok(!get().invalid);
  current.account = 'other';
  await list();
  assert.equal(get().invalid, 'native_changed');
  assert.ok(!store.after(0).some(e => e.event.type === 'inbox.native' && e.event.reason === 'native_changed'));
});
