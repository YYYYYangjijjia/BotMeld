import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { writeFileSync, chmodSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { Client } from '../scripts/client.ts';
import { listen } from '../src/http.ts';
import { administrator } from '../src/devices.ts';
import { hotwords, SpeechSettings, type SpeechStatus } from '../src/speech/settings.ts';
import { providerError, Transcript } from '../src/speech/doubao.ts';
import { workspace } from '../src/workspace.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { request } from './connected.ts';

const secret = () => randomBytes(24).toString('hex');
const partial = 'conversation.item.input_audio_transcription.partial';
const completed = 'conversation.item.input_audio_transcription.completed';
const send = (ws: WebSocket, message: unknown) => ws.send(JSON.stringify(message));

async function fixture(t: TestContext, env = false, billing?: { accessKey: string; secretKey: string }) {
  const s = team(t);
  const directory = join(s.root, 'settings');
  mkdirSync(directory, { mode: 0o700 });
  const key = secret();
  const provider = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  await once(provider, 'listening');
  const endpoint = provider.address();
  assert.ok(endpoint && typeof endpoint !== 'string');
  const upstreams: WebSocket[] = [];
  const events: Record<string, unknown>[] = [];
  provider.on('connection', (ws) => {
    upstreams.push(ws);
    ws.on('message', (blob, binary) => {
      assert.equal(binary, false);
      events.push(JSON.parse(blob.toString()));
    });
  });
  const token = secret();
  const server = await listen(s.app, {
    token,
    speech: {
      directory,
      billing,
      apiKey: env ? key : undefined,
      connect(apiKey) {
        assert.ok(apiKey === key);
        return new WebSocket('ws://127.0.0.1:' + endpoint.port);
      },
    },
  });
  t.after(async () => {
    await server.close();
    for (const ws of provider.clients) ws.terminate();
    provider.close();
  });
  const pair = (manage = false) => {
    const devices = s.app.devices;
    const invitation = devices.command(administrator, { kind: 'invite', manage });
    assert.ok('inviteId' in invitation);
    const { device, token } = devices.pair({
      ...devices.identity,
      inviteId: invitation.inviteId,
      code: invitation.code,
      name: 'Test',
      platform: 'windows',
    });
    return { device, client: new Client(server.port, token) };
  };
  const viewer = pair(),
    manager = pair(true);
  const admin = new Client(server.port, token);
  const command = (data: unknown, peer = manager.client) => request<SpeechStatus>(peer, '/speech', data);
  const configure = async (extra = {}) =>
    command({
      kind: 'settings',
      enabled: true,
      delay: 'medium',
      useHotwords: true,
      hotwords: ['Ｃｏｄｅｘ', '实验组'],
      revision: (await command({ kind: 'status' })).revision,
      ...(!env && { apiKey: key }),
      ...extra,
    });
  const connect = (client = viewer.client, suffix = '') =>
    new WebSocket(client.root.replace('http:', 'ws:') + '/speech' + suffix, { headers: client.headers });
  const stream = async (client = viewer.client) => {
    const socket = connect(client);
    const replies: { kind: string; text?: string; error?: string }[] = [];
    socket.on('message', (data) => replies.push(JSON.parse(data.toString())));
    await once(socket, 'open');
    return { socket, replies, control: (data: unknown) => send(socket, data) };
  };
  const start = async (extra = {}, client = viewer.client) => {
    const d = await stream(client);
    const count = upstreams.length;
    d.control({ kind: 'start', ...extra });
    await until(() => upstreams.length > count && events.some((e) => e.type === 'session.create'));
    const remote = upstreams.at(-1)!;
    send(remote, { type: 'session.created' });
    await until(() => d.replies.some((m) => m.kind === 'ready'));
    return { ...d, remote };
  };
  return {
    ...s,
    directory,
    key,
    viewer,
    manager,
    admin,
    pair,
    connect,
    command,
    configure,
    stream,
    start,
    events,
    upstreams,
  };
}

test('speech IAM can be tested before saving, retained, replaced and removed by a managing device only', async (t) => {
  const { command, configure, viewer, directory, key, start } = await fixture(t);
  const path = join(directory, 'speech.json');
  const initial = await command({ kind: 'status' });
  assert.deepEqual(initial.iam, { source: 'off', project: 'default', sharedAvailable: false });
  const iam = { source: 'dedicated', project: 'voice_lab', accessKey: secret(), secretKey: secret() };
  const testIam = { kind: 'testIam', revision: initial.revision, iam };
  const fetchLocal = globalThis.fetch;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return fetchLocal(input, init);
    requests.push(url.hostname);
    if (url.hostname === 'billing.volcengineapi.com') return Response.json({ Result: { AvailableBalance: '1' } });
    if (url.hostname === 'open.volcengineapi.com' && JSON.parse(String(init?.body)).ProjectName === iam.project)
      return Response.json({ Result: { TotalCount: 0, PageNumber: 1, Packs: [] } });
    throw Error('unexpected request');
  });
  await assert.rejects(command(testIam, viewer.client), { code: 'device_admin_required' });
  await assert.rejects(command({ ...testIam, kind: 'settings' }, viewer.client), { code: 'device_admin_required' });
  const invalid = { code: 'speech_invalid_settings' };
  await assert.rejects(configure({ iam: { source: 'shared', project: 'default' } }), invalid);
  await assert.rejects(configure({ iam: { ...iam, secretKey: undefined } }), invalid);
  await assert.rejects(configure({ iam: { ...iam, project: iam.secretKey } }), invalid);
  await assert.rejects(configure({ iam: { ...iam, accessKey: key } }), invalid);
  assert.equal(requests.length, 0);
  const tested = await command(testIam);
  assert.deepEqual(tested, { ...initial, iamTest: { pack: 'none', balance: true } });
  assert.deepEqual(requests.sort(), ['billing.volcengineapi.com', 'open.volcengineapi.com']);
  assert.equal(statSync(path, { throwIfNoEntry: false }), undefined);
  const status = await configure({ iam });
  assert.deepEqual(status.iam, { source: 'dedicated', project: iam.project, sharedAvailable: false });
  const view = await command({ kind: 'status' }, viewer.client);
  assert.equal(view.iam, undefined);
  const written = readFileSync(path, 'utf8');
  for (const k of [iam.secretKey, iam.accessKey]) {
    assert.ok(!JSON.stringify([status, view]).includes(k));
    assert.ok(!written.includes(k));
  }
  assert.equal(statSync(join(directory, 'connection.key')).mode & 0o777, 0o600);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  await assert.rejects(command(testIam), { code: 'speech_stale_settings' });
  assert.equal(requests.length, 2);
  const { socket } = await start();
  await configure(); // old clients omit IAM entirely
  await configure({ iam: { source: 'dedicated', project: 'other' } });
  const loaded = new SpeechSettings(directory).allowance();
  assert.ok(loaded.auth?.secretKey === iam.secretKey && loaded.auth?.accessKey === iam.accessKey);
  assert.equal(loaded.project, 'other');
  assert.equal(JSON.parse(written).iam.cipher, JSON.parse(readFileSync(path,'utf8')).iam.cipher);
  await configure({ iam: { ...iam, accessKey: secret(), secretKey: secret() } });
  assert.notEqual(JSON.parse(written).iam.cipher, JSON.parse(readFileSync(path,'utf8')).iam.cipher);
  await configure({ iam: { source: 'off' } });
  assert.equal(new SpeechSettings(directory).allowance().auth, undefined);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).iam, { source: 'off' });
  assert.equal(socket.readyState, WebSocket.OPEN);
  socket.close();
});

test('missing speech monitoring vault key preserves dictation and the recoverable sealed pair', async (t) => {
  const { configure, directory, key } = await fixture(t);
  const iam = { source: 'dedicated', project: 'default', accessKey: secret(), secretKey: secret() };
  await configure({ iam });
  const vault = join(directory, 'connection.key');
  renameSync(vault, vault + '.saved');
  const settings = new SpeechSettings(directory);
  assert.ok(settings.status(administrator).iam?.needsKeys);
  assert.equal(settings.allowance().auth, undefined);
  assert.ok(settings.session({ kind: 'start' }).apiKey === key);
  const peer = { ...administrator, id: 'manager' };
  settings.save(peer, { kind: 'settings', revision: settings.status(peer).revision, enabled: true, hotwords: [] });
  renameSync(vault + '.saved', vault);
  assert.ok(new SpeechSettings(directory).allowance().auth?.accessKey === iam.accessKey);
});

test('shared speech IAM follows Server credential rotation without copying keys or changing the ASR key', async (t) => {
  const billing = { accessKey: secret(), secretKey: secret() };
  const { configure, directory } = await fixture(t, true, billing);
  const iam = { source: 'shared', project: 'lab' };
  const status = await configure({ iam });
  assert.deepEqual(status.iam, { ...iam, sharedAvailable: true });
  assert.equal(status.source, 'env');
  for (const k of Object.values(billing)) assert.ok(!readFileSync(join(directory, 'speech.json'), 'utf8').includes(k));
  const rotated = { accessKey: secret(), secretKey: secret() };
  assert.equal(new SpeechSettings(directory, undefined, rotated).allowance().auth, rotated);
  await configure({ iam: { source: 'off' } });
  assert.equal(new SpeechSettings(directory, undefined, rotated).allowance().auth, undefined);
});

test('settings use a private replace-only credential and project-scoped terms without journal or workspace leakage', async (t) => {
  const { command, configure, viewer, key, store, app, cmd, directory, admin } = await fixture(t);
  const initial = await command({ kind: 'status' });
  assert.equal(initial.source, 'none');
  assert.ok(!initial.configured && !initial.enabled && initial.manage);
  await assert.rejects(
    command({ kind: 'settings', revision: initial.revision, enabled: false, hotwords: [] }, viewer.client),
    { code: 'device_admin_required' },
  );
  await assert.rejects(configure({ hotwords: ['/private/file'] }), { code: 'speech_invalid_settings' });
  await assert.rejects(configure({ apiKey: 'bad\nvalue' }), { code: 'speech_invalid_settings' });
  await assert.rejects(
    command(
      { kind: 'settings', revision: initial.revision, enabled: true, hotwords: [], apiKey: key },
      admin,
    ),
    { code: 'device_admin_required' },
  );
  const saved = await configure();
  assert.ok(saved.configured && saved.enabled && saved.source === 'file');
  assert.equal(statSync(join(directory, 'speech.json')).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(saved).includes(key));
  assert.ok(!JSON.stringify(await command({ kind: 'status' }, viewer.client)).includes(key));
  const restored = new SpeechSettings(directory).status(administrator);
  assert.ok(restored.enabled && restored.source === 'file');
  await assert.rejects(configure({ revision: initial.revision }), { code: 'speech_stale_settings' });
  cmd('one', 'project', { projectId: 'p1', name: 'Research' });
  cmd('two', 'project', { projectId: 'p2', name: 'Study' });
  const project = {
    kind: 'project',
    projectId: 'p1',
    revision: saved.revision,
    projectWords: ['同位素', '同位素'],
    includeFilenames: true,
  };
  await assert.rejects(command(project, viewer.client), { code: 'device_admin_required' });
  const p = await command(project);
  assert.ok(p.includeFilenames);
  assert.deepEqual(p.projectWords, ['同位素']);
  assert.equal((await command({ kind: 'status' })).projectWords, undefined);
  assert.deepEqual((await command({ kind: 'status', projectId: 'p2' })).projectWords, []);
  assert.deepEqual(
    (await command({ kind: 'status', projectId: 'p1' }, viewer.client)).projectWords,
    p.projectWords,
  );
  await assert.rejects(command({ ...project, projectId: 'missing' }), { code: 'project_not_found' });
  const home = workspace(app);
  assert.equal(home.speech, true);
  for (const text of [key, '同位素', '实验组'])
    assert.ok(!JSON.stringify([home, store.after(0, 128)]).includes(text));
  const cleared = await command({
    kind: 'settings',
    enabled: false,
    revision: p.revision,
    hotwords: [],
    clearKey: true,
  });
  assert.equal(cleared.source, 'none');
  assert.ok(!readFileSync(join(directory, 'speech.json'), 'utf8').includes(key));
  chmodSync(join(directory, 'speech.json'), 0o644);
  assert.throws(() => new SpeechSettings(directory).status(administrator), { code: 'speech_storage' });
});

test('the environment key is read-only, and invalid local credential files fail closed', async (t) => {
  const { key, directory, configure, command } = await fixture(t, true);
  assert.equal((await configure()).source, 'env');
  assert.ok(!readFileSync(join(directory, 'speech.json'), 'utf8').includes(key));
  await assert.rejects(configure({ clearKey: true }), { code: 'speech_key_managed' });
  await assert.rejects(configure({ apiKey: secret() }), { code: 'speech_key_managed' });
  const nested = join(directory, 'nested');
  mkdirSync(nested, { mode: 0o700 });
  symlinkSync(join(directory, 'speech.json'), join(nested, 'speech.json'));
  assert.throws(() => new SpeechSettings(nested).status(administrator), { code: 'speech_storage' });
  const old = await command({ kind: 'status' });
  assert.ok(old.configured && old.enabled);
  chmodSync(directory, 0o755);
  await assert.rejects(configure({ enabled: false }), { code: 'speech_storage' });
  assert.equal((await command({ kind: 'status' })).revision, old.revision);
});

test('paired PCM reaches only an approved session, partials replace by item, final waits for session.closed', async (t) => {
  const { configure, start, events, store, key, app } = await fixture(t);
  await configure({ delay: 'high' });
  const cursor = store.latest();
  const d = await start({ projectHotwords: ['Codex', '  实验组 '], hotwords: ['Alice', 'alice'] });
  const setup = events[0]!;
  assert.deepEqual(setup.session, {
    type: 'transcription',
    audio: {
      input: {
        format: { type: 'pcm', rate: 16000 },
        transcription: {
          model: 'seed-asr-realtime-2.0',
          delay: 'high',
          keywords: ['Codex', '实验组', 'Alice'],
        },
        turn_detection: { type: 'server_vad', silence_duration_ms: 800 },
      },
    },
  });
  const bytes = randomBytes(6400);
  d.socket.send(bytes);
  await until(() => events.length === 3);
  assert.equal(events[1]?.type, 'input_audio_buffer.append');
  assert.ok(Buffer.concat(events.slice(1).map((e) => Buffer.from(String(e.audio), 'base64'))).equals(bytes));
  const emit = (type: string, id: string, extra = {}) => send(d.remote, { type, item_id: id, ...extra });
  emit('input_audio_buffer.speech_started', 'one');
  emit(partial, 'one', { partial_transcript: '一' });
  emit(partial, 'one', { partial_transcript: '一共' });
  emit('conversation.item.done', 'one');
  emit('input_audio_buffer.speech_started', 'two');
  emit(partial, 'two', { partial_transcript: '二' });
  emit(completed, 'one', { transcript: '第一句。', usage: { type: 'duration', audio_duration_ms: 100 } });
  emit(completed, 'one', { transcript: '重复' });
  emit(partial, 'one', { partial_transcript: '晚到' });
  await until(() => d.replies.some((r) => r.text === '第一句。二'));
  d.control({ kind: 'finish' });
  await until(() => events.at(-1)?.type === 'session.close');
  assert.ok(!d.replies.some((r) => r.kind === 'final'));
  emit(completed, 'two', { transcript: '第二句。', usage: { type: 'duration', audio_duration_ms: 200 } });
  send(d.remote, { type: 'session.closed' });
  await until(() => d.socket.readyState === WebSocket.CLOSED);
  assert.doesNotMatch(JSON.stringify(d.replies), /audio_duration_ms|durationMs/);
  assert.deepEqual(
    d.replies.map((r) => r.text),
    [undefined, '一', '一共', '一共二', '第一句。二', '第一句。第二句。', '第一句。第二句。'],
  );
  assert.equal(d.replies.at(-1)?.kind, 'final');
  assert.equal(store.latest(), cursor);
  assert.ok(!JSON.stringify([events, d.replies]).includes(key));
  // A subsequent dictation with no usage field must work identically.
  const next = await start();
  const before = events.length;
  next.socket.send(bytes);
  next.control({ kind: 'finish' });
  await until(() => events.length > before && events.at(-1)?.type === 'session.close');
  send(next.remote, { type: completed, item_id: 'new', transcript: '第二次。' });
  send(next.remote, { type: 'session.closed' });
  await until(() => next.socket.readyState === WebSocket.CLOSED);
  assert.equal(next.replies.at(-1)?.kind, 'final');
  assert.equal('lastDictation' in app.monitors, false);
});

test('device-only authentication, no credentials in errors, and no provider access while disabled', async (t) => {
  const { connect, admin, stream, configure, upstreams, start, key, events } = await fixture(t);
  await assert.rejects(once(connect(admin), 'open'), /403/);
  await assert.rejects(once(connect(undefined, '?token=reject'), 'open'), /400/);
  const unconfigured = await stream();
  unconfigured.control({ kind: 'start' });
  await until(() => unconfigured.replies.length);
  assert.equal(unconfigured.replies[0]?.error, 'speech_not_configured');
  await configure({ enabled: false });
  const disabled = await stream();
  disabled.control({ kind: 'start' });
  await until(() => disabled.replies.length);
  assert.equal(disabled.replies[0]?.error, 'speech_disabled');
  await configure();
  const malformed = await stream();
  malformed.control({ kind: 'start', endpoint: 'unsupported' });
  await until(() => malformed.replies.length);
  assert.equal(malformed.replies[0]?.error, 'speech_protocol');
  assert.equal(upstreams.length, 0);
  const d = await start({ useHotwords: false });
  assert.ok(!JSON.stringify(events[0]).includes('keywords'));
  send(d.remote, { type: 'session.failed', error: { code: 'authentication_error', message: key } });
  await until(() => d.socket.readyState === WebSocket.CLOSED);
  assert.deepEqual(d.replies.at(-1), { kind: 'error', error: 'speech_auth' });
});

test('one stream per device, cancellation, backpressure, revoke and key rotation stop upstream sessions', async (t) => {
  const { configure, command, start, stream, app, viewer, manager } = await fixture(t);
  const cfg = await configure();
  const a = await start();
  const duplicate = await stream();
  await until(() => duplicate.replies.length);
  assert.equal(duplicate.replies[0]?.error, 'speech_busy');
  const b = await start({}, manager.client);
  a.control({ kind: 'cancel' });
  await until(() => a.remote.readyState === WebSocket.CLOSED);
  assert.equal(b.remote.readyState, WebSocket.OPEN);
  const c = await start();
  c.socket.send(Buffer.alloc(3));
  await until(() => c.remote.readyState === WebSocket.CLOSED);
  assert.equal(c.replies.at(-1)?.error, 'speech_invalid_audio');
  const d = await start();
  for (let i = 0; i < 25; i++) d.socket.send(Buffer.alloc(6400));
  await until(() => d.remote.readyState === WebSocket.CLOSED);
  assert.equal(d.replies.at(-1)?.error, 'speech_audio_rate');
  const e = await start();
  app.devices.command(administrator, { kind: 'revoke', deviceId: viewer.device.id });
  await until(() => e.remote.readyState === WebSocket.CLOSED);
  assert.equal(b.remote.readyState, WebSocket.OPEN);
  const next = await command({ kind: 'settings', revision: cfg.revision, enabled: true, hotwords: ['新词'] });
  assert.equal(b.remote.readyState, WebSocket.OPEN);
  await command({ kind: 'settings', revision: next.revision, enabled: true, apiKey: secret(), hotwords: [] });
  await until(() => b.remote.readyState === WebSocket.CLOSED);
  assert.equal(b.replies.at(-1)?.error, 'speech_cancelled');
});

test('missing tails are never silently promoted and service hints are bounded', () => {
  const t = new Transcript();
  t.accept({ type: partial, item_id: 'a', partial_transcript: '草稿' });
  assert.throws(() => t.final(), { code: 'speech_incomplete' });
  assert.throws(() => new Transcript().final(), { code: 'speech_no_text' });
  assert.equal(providerError({ code: 'rate_limit_error' }), 'speech_provider_limited');
  assert.equal(providerError({ code: 'server_overloaded' }), 'speech_provider_busy');
  assert.equal(providerError({ code: 'audio_input_timeout' }), 'speech_timeout');
  assert.equal(hotwords(Array.from({ length: 36 }, (_, i) => 'word' + i)).length, 32);
  assert.deepEqual(hotwords(['ＡＢ  词'], ['ab 词'], ['A']), ['ＡＢ 词', 'A']);
});

test('unready and empty uploads cannot start billing loops and unrelated devices share a global cap', async (t) => {
  const { configure, stream, start, pair, upstreams } = await fixture(t);
  await configure();
  const early = await stream();
  early.socket.send(Buffer.alloc(3200));
  await until(() => early.socket.readyState === WebSocket.CLOSED);
  assert.equal(early.replies.at(-1)?.error, 'speech_protocol');
  assert.equal(upstreams.length, 0);
  const empty = await start();
  empty.control({ kind: 'finish' });
  await until(() => empty.socket.readyState === WebSocket.CLOSED);
  assert.equal(empty.replies.at(-1)?.error, 'speech_no_audio');
  const a = await stream(),
    b = await stream(pair().client),
    c = await stream(pair().client);
  const busy = await stream(pair().client);
  await until(() => busy.socket.readyState === WebSocket.CLOSED);
  assert.equal(busy.replies.at(-1)?.error, 'speech_busy');
  for (const d of [a, b, c]) d.control({ kind: 'cancel' });
  await until(() => a.socket.readyState === WebSocket.CLOSED);
  for (let i = 0; i < 7; i++) {
    const d = await stream();
    d.control({ kind: 'cancel' });
    await until(() => d.socket.readyState === WebSocket.CLOSED);
  }
  const limited = await stream();
  await until(() => limited.socket.readyState === WebSocket.CLOSED);
  assert.equal(limited.replies.at(-1)?.error, 'speech_device_limit');
});

test('short dictations have no minute quota and errors identify the limiting side', async t => {
  const {configure,start,upstreams} = await fixture(t);
  await configure();
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  for (let i = 0; i < 31; i++) {
    const d = await start();
    if (i === 0) {
      send(d.remote, {type:'session.failed',error:{code:'server_overloaded'}});
    } else d.control({kind:'cancel'});
    await until(() => d.socket.readyState === WebSocket.CLOSED);
    if (!i) assert.equal(d.replies.at(-1)?.error,'speech_provider_busy');
    now += 1800;
  }
  assert.equal(upstreams.length,31);
});

test('the HTTPS proxy allowlist forwards the native speech sync marker and device public key', () => {
  const config = readFileSync(new URL('../deploy/nginx-location.conf', import.meta.url), 'utf8');
  const api = config.match(/location\s+\^~\s+\/botmeld\/v1\/\s*\{([^}]*)\}/)?.[1];
  assert.ok(api);
  const directives = api.replace(/#.*$/gm, '').split(';').map(line => line.trim().replace(/\s+/g, ' '));
  assert.ok(directives.includes('proxy_pass_request_headers off'));
  for (const name of ['X-BotMeld-Speech-Key', 'X-BotMeld-Speech-Public']) {
    const source = '$http_' + name.toLowerCase().replaceAll('-', '_');
    assert.ok(directives.includes('proxy_set_header ' + name + ' ' + source), name);
  }
});

test('native speech sync is separate from status, management-only, revocable and never returns billing keys', async t => {
  const { manager, viewer, command, configure, key, admin, app } = await fixture(t);
  const { publicKey } = generateKeyPairSync('rsa', {modulusLength:2048});
  const spki = publicKey.export({type:'spki',format:'der'}).toString('base64');
  const ios = publicKey.export({type:'pkcs1',format:'der'}).toString('base64');
  const sync = (c: Client, native = true, recipient = spki) => fetch(c.root + '/speech-key', {
    headers: { ...c.headers, ...(native && { 'X-BotMeld-Speech-Key': 'sync', 'X-BotMeld-Speech-Public': recipient }) },
  });
  assert.equal((await sync(manager.client)).status, 409);
  const saved = await configure({ iam: { source: 'dedicated', accessKey: secret(), secretKey: secret(), project: 'lab' } });
  assert.ok(saved.syncAvailable);
  const status = await command({ kind: 'status' }, viewer.client);
  assert.ok(!status.syncAvailable && !JSON.stringify(status).includes(key));
  assert.equal((await sync(admin)).status, 403);
  assert.equal((await sync(viewer.client)).status, 403);
  assert.equal((await sync(manager.client, false)).status, 404);
  const result = await sync(manager.client);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  async function readBox(response: Response) {
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body && typeof body === 'object' && 'box' in body && 'revision' in body);
    assert.equal(typeof body.box, 'string');
    return body;
  }
  const sealed = await readBox(result);
  assert.equal(sealed.revision,saved.revision);
  assert.deepEqual(Object.keys(sealed).sort(), ['box','revision']);
  assert.ok(!JSON.stringify(sealed).includes(key));
  assert.equal((await sync(manager.client,true,ios)).status,200);
  const other = generateKeyPairSync('rsa', {modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
  assert.equal((await sync(manager.client,true,other.toString('base64'))).status,409);
  assert.equal((await sync(manager.client,true,'malformed')).status,409);
  const rotated = secret();
  const next = await configure({ apiKey: rotated });
  assert.notEqual(next.revision, saved.revision);
  const updated = await readBox(await sync(manager.client));
  assert.equal(updated.revision,next.revision);
  assert.notEqual(updated.box,sealed.box);
  assert.ok(!JSON.stringify(updated).includes(rotated));
  await configure({ enabled: false });
  assert.equal((await sync(manager.client)).status, 409);
  await configure();
  const original = manager.device.permissionRevision;
  assert.equal(typeof original, 'number');
  let revision = Number(original);
  for (const [level, expected] of [['manager', 200], ['standard', 403], ['owner', 200]] as const) {
    app.devices.command(administrator, { kind: 'permission', deviceId: manager.device.id, revision, level });
    assert.equal((await sync(manager.client)).status, expected);
    revision++;
  }
  app.devices.command(administrator, { kind: 'revoke', deviceId: manager.device.id });
  assert.equal((await sync(manager.client)).status, 401);
});

test('legacy speech configuration becomes encrypted and missing wrapping key cannot overwrite it', t => {
  const {root} = team(t);
  const directory = join(root,'legacy');
  mkdirSync(directory,{mode:0o700});
  const apiKey = secret();
  const path = join(directory,'speech.json');
  writeFileSync(path,JSON.stringify({version:1,enabled:true,apiKey,delay:'medium',useHotwords:true,hotwords:[]}),{mode:0o600});
  for (let i=0;i<2;i++) {
    const settings = new SpeechSettings(directory);
    assert.equal(settings.session({kind:'start'}).apiKey,apiKey);
    assert.ok(!readFileSync(path,'utf8').includes(apiKey));
  }
  const sealed = readFileSync(path,'utf8');
  const file = join(directory,'speech.key');
  assert.equal(statSync(file).mode & 0o777,0o600);
  renameSync(file,file+'.saved');
  assert.throws(()=>new SpeechSettings(directory).status(administrator),{code:'speech_storage'});
  assert.equal(readFileSync(path,'utf8'),sealed);
});
