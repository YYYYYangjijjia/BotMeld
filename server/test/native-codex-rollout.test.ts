import assert from 'node:assert/strict';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { createCodexProvider } from '../src/native/codex.ts';
import { digest } from '../src/common.ts';
import { connected, request } from './connected.ts';
import type { NativePage } from '../src/native/contracts.ts';

const id = 'external';
const user = (n: number) => ({
  type: 'item_completed',
  thread_id: id,
  turn_id: 'turn',
  item: { type: 'UserMessage', id: 'u' + n, content: [{ type: 'text', text: 'question ' + n }] },
});
function transcript(cwd: string, events: unknown[], meta = {}) {
  const rows = [
    { type: 'session_meta', payload: { id, cwd, originator: 'cli', ...meta } },
    { type: 'response_item', payload: { role: 'user', text: 'private instructions' } },
    ...events.map((payload) => ({ type: 'event_msg', payload })),
  ];
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'bm-rollout-'));
  const sessions = join(root, 'sessions');
  mkdirSync(sessions);
  const plain = join(sessions, 'rollout-day-' + id + '.jsonl');
  const compressed = plain + '.zst';
  const { PATH, CODEX_HOME } = process.env;
  process.env.CODEX_HOME = root;
  process.env.PATH = root + ':' + PATH;
  t.after(() => {
    process.env.PATH = PATH;
    if (CODEX_HOME === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = CODEX_HOME;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    join(root, 'codex'),
    `#!${process.execPath}
const fs = require('node:fs'), home = process.env.CODEX_HOME;
const thread = {cwd:process.cwd(), source:'cli', originator:'cli', id:'external',
  path:home+'/sessions/rollout-day-external.jsonl'+(fs.existsSync(home+'/suffix') ? '.zst' : ''),
  updatedAt:1, model:'test', status:{type:'notLoaded'}};
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line);
  if (id === undefined) return;
  fs.appendFileSync(home+'/calls',method+' ');
  const result = {
    initialize:{},'config/read':{config:{}},'account/read':{account:{type:'chatgpt',email:'fixture'}},
    'thread/list':{data:[thread]},'thread/read':{thread},
    'thread/turns/list':{data:fs.existsSync(home+'/index') ? [{id:'turn',items:[
      {type:'agentMessage',id:'reply',text:'from native index'}]}] : []},
  }[method];
  if (!result) process.exit(1);
  console.log(JSON.stringify({id,result}));
});
`,
    { mode: 0o700 },
  );
  return { root, plain, compressed, provider: createCodexProvider() };
}

test('Codex discovers cold rollouts and prefers the native index without warming them', async (t) => {
  const { root, plain, compressed, provider } = fixture(t);
  const data = zstdCompressSync(transcript(root, [user(1)]));
  writeFileSync(compressed, data);
  writeFileSync(join(root, 'index'), '');
  const [thread] = await provider.scan(root);
  assert.ok(thread?.rollout?.compressed);
  assert.equal(thread.features.send, false);
  assert.equal(thread.features.convert, false);
  assert.equal(thread.features.takeover, false);
  writeFileSync(join(root, 'suffix'), '');
  assert.equal((await provider.locate!(root, id, (path) => assert.equal(path, root))).profile, thread.profile);
  assert.equal((await provider.read(thread)).messages[0]?.text, 'from native index');
  assert.ok(!readFileSync(join(root, 'calls'), 'utf8').includes('thread/resume'));
  assert.deepEqual(readFileSync(compressed), data);
  assert.throws(() => readFileSync(plain), { code: 'ENOENT' });
});

test('cold history without a projection pages visible messages only and respects rollbacks', async (t) => {
  const { root, compressed, provider } = fixture(t);
  writeFileSync(
    compressed,
    zstdCompressSync(
      transcript(root, [
        { type: 'task_started', turn_id: 'turn' },
        ...Array.from({ length: 51 }, (_, n) => user(n)),
        { type: 'item_completed', item: { type: 'Reasoning', text: 'private reasoning' } },
        {
          type: 'item_completed',
          thread_id: id,
          turn_id: 'turn',
          item: { type: 'AgentMessage', id: 'reply', content: [{ type: 'Text', text: 'answer' }] },
        },
        { type: 'task_started', turn_id: 'other' },
        { type: 'user_message', message: 'removed' },
        { type: 'thread_rolled_back', num_turns: 1 },
      ]),
    ),
  );
  const [thread] = await provider.scan(root);
  const last = await provider.read(thread!);
  assert.equal(last.more, true);
  assert.equal(last.messages.at(-1)?.text, 'answer');
  assert.equal(last.messages.at(-1)?.id, digest(['turn', 'reply']));
  const first = await provider.read(thread!, last.messages[0]!.id);
  assert.deepEqual(
    first.messages.map((m) => m.text),
    ['question 0', 'question 1'],
  );
  assert.doesNotMatch(JSON.stringify([first, last]), /private|removed/);
  await assert.rejects(provider.read(thread!, 'other'), /native_changed/);
});

test('invalid compressed paths, headers, managed origins and mixed threads fail closed', async (t) => {
  const { root, plain, compressed, provider } = fixture(t);
  const foreign = join(root, 'outside');
  const data = zstdCompressSync(transcript(root, [user(1)]));
  writeFileSync(foreign, data);
  for (const create of [symlinkSync, linkSync]) {
    create(foreign, compressed);
    assert.deepEqual(await provider.scan(root), []);
    rmSync(compressed);
  }
  for (const meta of [{ id: 'wrong' }, { cwd: root + '/other' }, { originator: 'botmeld-managed' }]) {
    writeFileSync(compressed, zstdCompressSync(transcript(root, [user(1)], meta)));
    assert.deepEqual(await provider.scan(root), []);
  }
  writeFileSync(compressed, 'not zstd');
  assert.deepEqual(await provider.scan(root), []);
  writeFileSync(
    compressed,
    zstdCompressSync(transcript(root, [user(1), { ...user(2), thread_id: 'foreign' }])),
  );
  symlinkSync(foreign, plain);
  assert.deepEqual(await provider.scan(root), []);
  rmSync(plain);
  const [thread] = await provider.scan(root);
  await assert.rejects(provider.read(thread!), /native_unverified/);
  renameSync(compressed, compressed + '.old');
  writeFileSync(compressed, data);
  await assert.rejects(provider.read(thread!), /native_changed/);
});

test('a confirmed read link survives a verified repack but not a replacement with different metadata', async (t) => {
  const { plain, compressed, provider } = fixture(t);
  const s = await connected(t, Date.now, [], [provider]);
  t.after(() => s.server.close());
  const projectId = 'study';
  const alice = s.cmd('owner', 'project', { name: 'Study', projectId, coordinatorName: 'Alice' });
  const cwd = s.app.native!.access.directory(projectId);
  const content = transcript(cwd, [user(1)]);
  writeFileSync(plain, content);
  const api = (params: object) => request<NativePage>(s.admin, '/native', { projectId, ...params });
  const list = async () => (await api({ kind: 'list' })).items[0]!;
  const row = await list();
  const { key, version } = row;
  await api({ kind: 'bindReadOnly', botId: alice.memberId, confirm: true, commandId: 'confirm', key, version });
  renameSync(plain, plain + '.saved');
  writeFileSync(compressed, zstdCompressSync(content));
  const read = await api({ kind: 'read', key });
  assert.equal(read.messages?.[0]?.text, 'question 1');
  assert.equal(read.items[0]?.features.send, false);
  assert.equal(s.app.native!.forBot(projectId, alice.memberId!).length, 1);
  renameSync(plain + '.saved', plain);
  rmSync(compressed);
  assert.equal((await list()).features.read, true);
  renameSync(plain, plain + '.saved');
  writeFileSync(compressed, zstdCompressSync(transcript(cwd, [user(1)], { timestamp: 'changed' })));
  assert.equal((await list()).features.read, false);
  assert.equal(s.app.native!.forBot(projectId, alice.memberId!).length, 0);
});
