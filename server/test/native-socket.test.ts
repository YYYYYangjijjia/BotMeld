import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { Wire } from '../src/codex/wire.ts';
import { Fault, type Dict } from '../src/common.ts';
import { createCodexProvider } from '../src/native/codex.ts';
import { privateEndpoint, withControlHost } from '../src/native/codex-socket.ts';
import { execute } from '../src/native/codex-turn.ts';
import type { NativeExecution, NativeOutput, NativeThread, NativeTurn } from '../src/native/provider.ts';

const thread: NativeThread = {
  engine: 'codex',
  id: 'fixture',
  cwd: '/synthetic',
  account: 'a',
  profile: 'p',
  model: 'm',
  title: 'test',
  updatedAt: 1,
  state: 'busy',
  externalTurn: 'borrowed',
  version: 'version',
  features: {
    read: true,
    send: false,
    observe: true,
    interrupt: true,
    takeover: true,
    pause: false,
    convert: false,
  },
};
const request: NativeExecution = {
  thread,
  text: '',
  commit: () => assert.fail('unexpected commit'),
  started: () => assert.fail('unexpected start'),
  output: () => assert.fail('unexpected output'),
};

test('takeover is off by default and never accepts a prompt, images or an idle thread', async () => {
  assert.equal(createCodexProvider().takeover, undefined);
  const { takeover } = createCodexProvider('invalid');
  for (const patch of [
    { text: 'should never be sent' },
    { images: ['image'] },
    { thread: { ...thread, state: 'idle' as const } },
    { thread: { ...thread, externalTurn: undefined } },
  ])
    await assert.rejects(takeover!({ ...request, ...patch }), { code: 'native_changed' });
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await takeover!({ ...request, detach: aborted.signal }), {
    status: 'uncertain',
    reason: 'native_detached',
  });
});

test(
  'only private sockets are candidates and a plain WebSocket listener cannot be a Codex host',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'bm-sock-'));
    const path = join(dir, 'control');
    const http = httpServer();
    const ws = new WebSocketServer({ server: http });
    t.after(() => {
      for (const s of ws.clients) s.terminate();
      ws.close();
      http.close();
      rmSync(dir, { recursive: true, force: true });
    });
    http.listen(path);
    await once(http, 'listening');
    chmodSync(path, 0o600);
    assert.equal(privateEndpoint(path).path, path);
    await assert.rejects(
      withControlHost(path, async () => assert.fail()),
      { code: 'native_unverified' },
    );
    assert.equal(ws.clients.size, 0);
    const link = join(dir, 'link');
    symlinkSync(path, link);
    const file = join(dir, 'file');
    writeFileSync(file, 'fixture', { mode: 0o600 });
    for (const name of [link, file, 'relative', 'wss://localhost/'])
      assert.throws(() => privateEndpoint(name), { code: 'native_unverified' });
    chmodSync(path, 0o660);
    assert.throws(() => privateEndpoint(path), { code: 'native_unverified' });
    chmodSync(path, 0o600);
    chmodSync(dir, 0o750);
    assert.throws(() => privateEndpoint(path), { code: 'native_unverified' });
    chmodSync(dir, 0o700);
    // Exercise the real WebSocket transport without a Codex installation or
    // registry. No listener outside this fixture can ever be selected.
    ws.on('connection', (client) =>
      client.on('message', (raw) => {
        const frame = JSON.parse(raw.toString());
        client.send(JSON.stringify({ id: frame.id, result: { method: frame.method } }));
      }),
    );
    const conn = new WebSocket('ws://localhost/', { createConnection: () => connect({ path }) });
    const wire = new Wire(
      conn,
      () => assert.fail(),
      () => {},
    );
    await once(conn, 'open');
    assert.deepEqual(await wire.request('thread/read', {}), { method: 'thread/read' });
    const closed = once(conn, 'close');
    wire.end();
    await closed;
    assert.equal(http.listening, true);
  },
);

function borrowed(options: { stale?: boolean; race?: boolean; pendingShell?: boolean } = {}) {
  const ready = Promise.withResolvers<NativeTurn>();
  const methods: string[] = [];
  const output: NativeOutput[] = [];
  let committed = 0;
  let emit!: (method: string, p: Dict, id?: number) => void;
  const turnId = 'borrowed',
    threadId = thread.id;
  const tool = { type: 'commandExecution', id: 'cmd', processId: 'p', status: 'inProgress' };
  function end(id = turnId) {
    emit('turn/completed', { threadId, turn: { id, status: 'interrupted' } });
  }
  const wire = {
    request: async (method: string, p: Dict) => {
      methods.push(method);
      if (method === 'turn/interrupt') {
        assert.deepEqual(p, { threadId, turnId });
        emit('item/completed', { threadId, turnId, item: { ...tool, status: 'interrupted' } });
        end();
        return {};
      }
      if (method === 'thread/backgroundTerminals/list')
        return { data: options.pendingShell ? [{ itemId: 'cmd', processId: 'p' }] : [] };
      if (method === 'thread/turns/list') return { data: [{ id: turnId, status: 'interrupted', items: [] }] };
      assert.fail('a borrowed turn cannot start work, send a reply or terminate a terminal');
    },
    decline: () => assert.fail('must not decline a native request'),
    respond: () => assert.fail('must not answer a native request'),
  } as unknown as Wire;
  const result = execute(
    wire,
    {
      ...request,
      commit: () => {
        committed++;
      },
      started: ready.resolve,
      output: (e) => output.push(e),
    },
    (listener) => {
      emit = listener;
    },
    {
      id: turnId,
      verify: async () => {
        if (options.stale) throw new Fault('native_changed', 409);
      },
      attach: async () => {
        if (options.race) end();
        return [tool];
      },
    },
  );
  return {
    ready: ready.promise,
    output,
    methods,
    result,
    emit: (method: string, p: Dict, id?: number) => emit(method, { threadId, turnId, ...p }, id),
    end,
    committed: () => committed,
  };
}

test('borrowed turns display already-running tools, ignore unrelated frames and interrupt just one turn', async () => {
  const a = borrowed();
  const turn = await a.ready;
  assert.equal(turn.id, 'borrowed');
  assert.equal(a.committed(), 1);
  assert.equal(a.output[0]?.kind, 'tool');
  assert.equal(a.output[0]?.kind === 'tool' && a.output[0].state, 'running');
  a.end('another');
  a.emit('item/agentMessage/delta', { turnId: 'unrelated', itemId: 'msg', delta: 'ignored' });
  a.emit('item/commandExecution/requestApproval', {}, 10);
  a.emit('item/agentMessage/delta', { itemId: 'msg', delta: 'visible' });
  assert.deepEqual(a.output.slice(1), [{ kind: 'delta', text: 'visible' }]);
  await turn.interrupt!();
  assert.deepEqual(await a.result, { status: 'interrupted' });
  await assert.rejects(turn.interrupt!(), { code: 'native_control_changed' });
  assert.deepEqual(a.methods, ['turn/interrupt', 'thread/backgroundTerminals/list', 'thread/turns/list']);
});

test('stale control and a completion racing the snapshot both prevent interrupt', async () => {
  const a = borrowed({ stale: true });
  const turn = await a.ready;
  await assert.rejects(turn.interrupt!(), { code: 'native_changed' });
  assert.equal((await a.result).status, 'uncertain');
  assert.deepEqual(a.methods, []);
  const race = borrowed({ race: true });
  await assert.rejects(race.result, { code: 'native_control_changed' });
  assert.equal(race.committed(), 0);
  assert.deepEqual(race.methods, []);
});

test('a live terminal after a borrowed interruption is reported, never terminated', async () => {
  const a = borrowed({ pendingShell: true });
  await (
    await a.ready
  ).interrupt!();
  assert.deepEqual(await a.result, { status: 'uncertain', reason: 'native_active_tools' });
  assert.equal(a.methods.includes('thread/backgroundTerminals/terminate'), false);
});
