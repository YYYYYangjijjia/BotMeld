import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { engineFixture } from './chat-fixture.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { materialSearch, materialTool, pdfText } from '../src/materials.ts';
import { paper, upload } from './material-fixture.ts';
import { dialog } from './dialog.ts';
import { crc32, deflateSync } from 'node:zlib';
import { ManagedTools } from '../src/managed-tools.ts';
import { workspace } from '../src/workspace.ts';

test('managed chats receive only lightweight references, only the explicitly delegated file reaches each independent Worker', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bm-material-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, 'frames');
  const { app, store, cmd, replies, state, task, l } = team(t, {
    chatEngines: engineFixture(t, trace, true),
  });
  await app.inspect('claude');
  await app.inspect('antigravity');
  cmd('alice', 'bot', { name: 'Alice', provider: 'claude', model: 'sonnet' });
  cmd('bob', 'bot', { name: 'Bob', provider: 'antigravity', model: 'gem' });
  const id = upload(app, 'alice', 'paper.txt', Buffer.from('review-资料'));
  const secret = upload(app, 'alice', 'draft.txt', Buffer.from('withheld-value'));
  const image = upload(app, 'alice', 'pic.binary', Buffer.from('89504e470d0a1a0a0088', 'hex'));
  const send = (sessionId: string, id: string, attachments: string[]) =>
    store.fromDevice('server', () =>
      app.command({ kind: 'message', id, text: 'review', sessionId, attachments }),
    );
  await send('alice', 'a1', [id, secret, image]);
  const second = upload(app, 'bob', 'other.png', Buffer.from('ffd8ff012345', 'hex'));
  await send('bob', 'b1', [second]);
  await until(() => ['alice', 'bob'].every((sid) => replies(sid).length && !state(sid)?.active));
  const basis = { basedOn: [{ messageId: 'a1', version: 1 }], attachmentIds: [id] };
  assert.throws(
    () => task('alice', 'bad', 'review', { ...basis, attachmentIds: [second] }),
    /attachment_not_ready/,
  );
  assert.throws(
    () => task('alice', 'other', 'review', { ...basis, ownerId: 'bob' }),
    /invalid_attachment_target/,
  );
  const tasks = ['claude', 'antigravity'].map((workerProvider) =>
    task('alice', 'review', 'assess', { ...basis, workerProvider }),
  );
  await until(() => tasks.every((k) => l.task(k).status === 'submitted'));
  const frames = readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(frames.every((frame) => !frame.blocks));
  assert.ok(frames.some(({ text }) => text.includes(image)));
  assert.ok(frames.some(({ text }) => text.includes(second)));
  assert.doesNotMatch(JSON.stringify(frames), /review-资料|withheld-value|botmeld-uploads|iVBORw0/);
  const delegated = frames.filter(({ text }) => text.startsWith('Execute the following'));
  assert.equal(delegated.length, 2);
  for (const { text } of delegated) {
    assert.ok(text.includes(id));
    assert.match(text, /paper.txt/);
    assert.doesNotMatch(text, /withheld-value|botmeld-uploads|draft.txt/);
  }
  assert.doesNotMatch(
    JSON.stringify([store.after(0, 100), app.snapshot()]),
    /withheld-value|review-资料|botmeld-uploads/,
  );
});

test('attachment_read checks UTF-8 byte offsets, page extraction, stale messages and foreign inputs', async (t) => {
  const { app, l, store } = team(t);
  const { state } = dialog(app, 'alice');
  const text = 'A'.repeat(4095) + '汉字';
  const txt = upload(app, 'alice', 'example.txt', Buffer.from(text));
  const pdf = upload(app, 'alice', 'paper.pdf', paper('PageMarker'));
  const pic = upload(app, 'alice', 'image.bin', Buffer.from('ffd8ff1234', 'hex'));
  const binary = upload(app, 'alice', 'bad.txt', Buffer.from('hello\u0000sample'));
  const submit = { id: 'input', sessionId: 'alice' };
  store.fromDevice('server', () => store.reserve(submit.id, submit.sessionId, 'test'));
  const input = { ...submit, kind: 'message' as const, text: 'paper', attachments: [txt, pdf, pic, binary] };
  assert.throws(() => app.messages.accept(state, input, submit, undefined, true), /text_only_engine/);
  app.messages.accept(state, input, submit);
  const work = state.queue.shift()!;
  state.active = { turnId: 'input', phase: 'running', questions: [], provider: 'antigravity' };
  const prompt = app.messages.render(state, work);
  assert.match(prompt, /attachment_read/);
  assert.doesNotMatch(prompt, /AAAAAA|PageMarker|base64|botmeld-uploads/);
  const tool = materialTool(app.work, l.actor('alice')!, state);
  const read = (id: string, extra = {}) => tool.run({ id, ...extra }, new AbortController().signal);
  await assert.rejects(read(txt), /attachment_not_ready/);
  app.messages.transition(state, work, 'sending', 'input', 'start');
  app.messages.observed(state, 'input', {
    type: 'input.observed',
    turnId: 'input',
    clientId: 'input',
    itemId: 'input',
  });
  assert.equal(JSON.parse(await read(txt, { offset: 4095 })).text, '汉字');
  await assert.rejects(read(binary), /attachment_not_text/);
  assert.equal(readFileSync(JSON.parse(await read(txt, { mode: 'image' })).path, 'utf8'), text);
  assert.match(await read(pic, { mode: 'image' }), /^data:image\/jpeg;base64,/);
  await assert.rejects(read(txt, { path: '/other' }), /unknown_field/);
  await assert.rejects(read('a'.repeat(32)), /attachment_not_ready/);
  if (pdfText) {
    assert.equal(JSON.parse(await read(pdf, { page: 1 })).text, 'PageMarker');
    await assert.rejects(read(pdf, { page: 2 }), /pdf_page_unavailable/);
  }
  const { path } = JSON.parse(await read(txt, { mode: 'native' }));
  assert.equal(readFileSync(path, 'utf8'), text);
  const pending = read(txt);
  const edit = { id: 'remove', sessionId: 'alice' };
  store.reserve(edit.id, edit.sessionId, 'test2');
  app.messages.accept(state, { ...edit, kind: 'withdraw', messageId: 'input', version: 1 }, edit);
  await assert.rejects(pending, /attachment_not_ready/);
  assert.throws(() => readFileSync(path), /ENOENT/);
  await assert.rejects(read(txt), /attachment_not_ready/);
});

// A valid truecolor PNG, losslessly stored in uncompressed DEFLATE blocks.
function largePng() {
  const uint = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const chunk = (name: string, data: Buffer) => {
    const block = Buffer.concat([Buffer.from(name), data]);
    return Buffer.concat([uint(data.length), block, uint(crc32(block))]);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(1024), uint(1024), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.alloc((1024 * 3 + 1) * 1024), { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('large images, Office and arbitrary files stay out of prompts and only selected originals are materialized', async t => {
  const { app, l, store, root } = team(t);
  const { state, exchange } = dialog(app, 'alice');
  const png = largePng();
  assert.ok(png.length > 2 * 1024 * 1024);
  const names = ['a.png', 'b.png', 'c.csv', 'd.docx', 'e.xlsx', 'f.heic', 'g.zip', 'h.mp4', 'i.pptx'];
  const ids = names.map((name, i) => upload(app, 'alice', name, i < 2 ? png : Buffer.from('data-' + i)));
  const submit = { id: 'files', sessionId: 'alice' };
  store.fromDevice('server', () => store.reserve(submit.id, submit.sessionId, 'test'));
  app.messages.accept(state, { ...submit, kind: 'message', attachments: ids, text: 'second only' }, submit);
  const input = state.queue.shift()!;
  const prompt = app.messages.render(state, input);
  assert.ok(prompt.length < 3000);
  assert.doesNotMatch(prompt, /botmeld-uploads|iVBOR|data-/);
  for (const id of ids) assert.ok(prompt.includes(id));
  app.messages.transition(state, input, 'sending', 'files', 'start');
  app.messages.observed(state, 'files', {
    type: 'input.observed', turnId: 'files', clientId: 'files', itemId: 'files',
  });
  const member = l.actor('alice')!;
  const tool = materialTool(app.work, member, state);
  const search = materialSearch(app.work, member, state);
  const signal = new AbortController().signal;
  const open = async (id: string) => JSON.parse(await tool.run({ id, mode: 'native' }, signal)).path;
  state.active = { turnId: 'files', phase: 'running', questions: [], provider: 'claude' };
  const path = await open(ids[1]!);
  assert.deepEqual(readFileSync(path), png);
  assert.equal(await open(ids[1]!), path);
  assert.equal(store.db.prepare('SELECT count(*) n FROM attachment_copies').get()?.n, 1);
  const accessed = app.uploads.list('server').items.filter(f => f.accessedAt);
  assert.deepEqual(accessed.map(f => f.id), [ids[1]]);
  assert.equal(JSON.parse(await search.run({ query: 'a.png' }, signal)).items.length, 1);
  assert.equal(await tool.run({ id: ids[1], mode: 'image' }, signal), 'data:image/png;base64,' + png.toString('base64'));
  const cwd = app.work.files.workspace(member.scope);
  const tools = new ManagedTools({
    cwd, tools: [], instructions: '', approvals: false,
    policy: { write: true, web: false, memory: false, apps: false, extensions: [], subagents: false },
    attachmentPath: (p) => app.uploads.copies.permits('alice', state.active?.turnId, p),
  }, () => 'files', () => {});
  const allowed = (name: string, p: string) => {
    let result = false;
    tools.permission(1, name, { file_path: p }, ok => result = ok);
    return result;
  };
  assert.equal(allowed('Read', path), true);
  assert.equal(allowed('Write', path), false);
  const acp = (args: Record<string, unknown>, locations?: unknown) => {
    let result = false;
    tools.permission(1, 'read', args, ok => result = ok, locations);
    return result;
  };
  assert.ok(acp({ path }, [{ path }]));
  assert.ok(acp({}, [{ path }]));
  assert.equal(acp({ Path: path, file_path: '/other' }), false);
  assert.equal(acp({ path }, [{ path: '/other' }]), false);
  assert.equal(acp({ path: '/other' }), false);
  assert.equal(acp({ path }, [{ path }, { path }]), false);
  assert.equal(allowed('Read', path + '.txt'), false);
  assert.equal(allowed('Read', join(root, '.botmeld-uploads')), false);
  assert.equal(app.uploads.copies.permits('bob', 'files', path), false);
  const stash = path + '.bak';
  renameSync(path, stash);
  symlinkSync(stash, path);
  assert.equal(allowed('Read', path), false);
  await assert.rejects(open(ids[1]!), /attachment_changed/);
  unlinkSync(path);
  renameSync(stash, path);
  state.active = undefined;
  exchange('follow', 'look again', 'sure');
  assert.equal(existsSync(path), false);
  state.active = { turnId: 'follow', phase: 'running', questions: [], provider: 'antigravity' };
  assert.ok(JSON.parse(await search.run({ query: ids[1] }, signal)).items.some((r: {id:string}) => r.id === ids[1]));
  const fresh = await open(ids[1]!);
  assert.notEqual(fresh, path);
  assert.deepEqual(readFileSync(fresh), png);
  assert.deepEqual(readFileSync(await open(ids[4]!), 'utf8'), 'data-4');
  assert.deepEqual(readFileSync(await open(ids[3]!), 'utf8'), 'data-3');
  const foreign = dialog(app, 'bob');
  foreign.exchange('other', 'question', 'answer');
  foreign.state.active = { turnId: 'other', phase: 'running', questions: [] };
  await assert.rejects(materialTool(app.work, l.actor('bob')!, foreign.state).run({ id: ids[1], mode: 'native' }, signal), /attachment_not_ready/);
  assert.deepEqual(JSON.parse(await materialSearch(app.work, l.actor('bob')!, foreign.state).run({}, signal)).items, []);
  state.active = undefined;
  store.record(state, { type: 'session.stopped' });
  assert.equal(existsSync(fresh), false);
});

test('pinned Workers can revisit direct attachments only within their own human conversation', async t => {
  const { app, l, cmd, chat, replies, state, store, script, task } = team(t);
  cmd('owner', 'bot', { name: 'Owner' });
  const a = cmd('owner', 'worker', { name: 'A' }).sessionId;
  const b = cmd('owner', 'worker', { name: 'B' }).sessionId;
  const first = upload(app, a, 'notes.txt', Buffer.from('first window'));
  const second = upload(app, b, 'notes.txt', Buffer.from('second window'));
  const send = (sessionId: string, id: string, file: string) => store.fromDevice('server', () =>
    app.command({ id, sessionId, kind: 'message', text: 'review', attachments: [file] }));
  await assert.rejects(send(b, 'wrong', first), /attachment_not_ready/);
  await send(a, 'one', first);
  await send(b, 'two', second);
  await until(() => [a, b].every(sid => replies(sid).length && !state(sid)?.active));
  assert.equal(app.messages.page(a).messages[0]?.attachments?.[0]?.id, first);
  const found = JSON.parse(await script(a, 'attachment_search', { query: 'notes.txt' }));
  assert.deepEqual(found.items.map((row: { id: string }) => row.id), [first]);
  const other = l.actor(b)!;
  task('owner', 'review', 'hold', { workerId: other.id });
  await until(() => l.state(b)?.active?.phase === 'running');
  const signal = new AbortController().signal;
  await assert.rejects(materialSearch(app.work, other, l.state(b)!).run({}, signal), /attachment_not_ready/);
  await assert.rejects(materialTool(app.work, other, l.state(b)!).run({ id: second }, signal), /attachment_not_ready/);
  await chat(a, 'hold');
  await until(() => l.state(a)?.active?.phase === 'running' &&
    app.messages.deliveredInputs(a, l.state(a)!.active!.turnId).length);
  const member = l.actor(a)!;
  const read = materialTool(app.work, member, l.state(a)!);
  const search = materialSearch(app.work, member, l.state(a)!);
  assert.equal(JSON.parse(await read.run({ id: first }, signal)).text, 'first window');
  await assert.rejects(read.run({ id: second }, signal), /attachment_not_ready/);
  const { path } = JSON.parse(await read.run({ id: first, mode: 'native' }, signal));
  const turn = l.state(a)!.active!.turnId;
  assert.ok(app.uploads.copies.permits(a, turn, path));
  assert.ok(!app.uploads.copies.permits(b, turn, path));
  cmd(a, 'profile', { pinned: false });
  assert.ok(!app.uploads.copies.permits(a, turn, path));
  await assert.rejects(search.run({}, signal), /attachment_not_ready/);
  await assert.rejects(read.run({ id: first }, signal), /not_task_execution/);
});

test('pin and assignment changes invalidate staged Worker files without amending the task', async t => {
  const { app, cmd, store, task, l } = team(t);
  cmd('owner', 'bot', { name: 'Owner' });
  const { sessionId, workerId } = cmd('owner', 'worker', { name: 'Resident' });
  const uploadFile = () => upload(app, sessionId, 'notes.txt', Buffer.from('private draft'));
  const staged = uploadFile();
  const send = (id: string, extra = {}) => store.fromDevice('server', () =>
    app.command({ kind: 'message', sessionId, id, text: 'inspect', attachments: [staged], ...extra }));
  cmd(sessionId, 'profile', { pinned: false });
  assert.throws(uploadFile, /invalid_attachment_target/);
  await assert.rejects(send('afterUnpin'), /invalid_attachment_target/);
  cmd(sessionId, 'profile', { pinned: true });
  const taskId = task('owner', 'review', 'hold', { workerId });
  const { version } = l.task(taskId);
  assert.throws(uploadFile, /invalid_attachment_target/);
  await assert.rejects(send('assigned'), /invalid_attachment_target/);
  await assert.rejects(send('amend', { taskId, taskVersion: version }), /invalid_attachment_target/);
  assert.equal(l.task(taskId).version, version);
  assert.equal(l.task(taskId).attachmentIds, undefined);
});

test('active Workers get separate paths for an explicitly delegated subset and lose access after withdrawal', async t => {
  const { app, l, store, task, worker, replies, state } = team(t);
  app.work.register('owner');
  const ids = ['allowed', 'private'].map(s => upload(app, 'owner', s + '.txt', Buffer.from(s)));
  await store.fromDevice('server', () => app.command({
    id: 'source', sessionId: 'owner', kind: 'message', text: 'inspect', attachments: ids,
  }));
  await until(() => replies('owner').length && !state('owner')?.active);
  const subset = { attachmentIds: [ids[0]] };
  const parent = task('owner', 'analysis', 'hold', { ...subset, basedOn: [{messageId: 'source', version: 1}] });
  assert.throws(() => task('owner', 'unrelated', 'hold', {
    parentTaskId: parent, attachmentIds: [ids[1]],
  }), /invalid_attachment_target/);
  const child = task('owner', 'verify', 'hold', { ...subset, parentTaskId: parent });
  const group = [parent, child].map(worker);
  await until(() => group.every(m => l.state(m.sessionId)?.active?.phase === 'running'));
  const readers = group.map(m => materialTool(app.work, m, l.state(m.sessionId)!));
  const get = (i: number, id: string) => readers[i]!.run({ id, mode: 'native' }, new AbortController().signal);
  await assert.rejects(get(1, ids[1]!), /attachment_not_ready/);
  const copies = await Promise.all([0, 1].map(async i => JSON.parse(await get(i, ids[0]!)).path));
  assert.notEqual(copies[0], copies[1]);
  assert.ok(copies.every(path => readFileSync(path, 'utf8') === 'allowed'));
  await app.command({ kind: 'withdraw', sessionId: 'owner', id: 'withdraw', messageId: 'source', version: 1 });
  assert.ok(copies.every(path => !existsSync(path)));
  await assert.rejects(get(0, ids[0]!), /stale_execution|stale_turn|not_task_execution/);
  assert.ok(l.task(parent).stale && l.task(child).stale);
});

test('attachment limits are advertised and enforced without changing the transfer chunk size', t => {
  const { app } = team(t, { attachmentMiB: 2, attachmentCount: 1 });
  app.work.register('alice');
  const a = upload(app, 'alice', 'a', Buffer.from('a'));
  const b = upload(app, 'alice', 'b', Buffer.from('b'));
  assert.deepEqual(workspace(app).attachmentLimits, { fileLimit: 2 * 1024 * 1024, countLimit: 1 });
  assert.equal(app.uploads.list('server').countLimit, 1);
  assert.throws(() => app.uploads.prepare('server', 'alice', [a,b]), /invalid_attachment/);
  assert.throws(() => upload(app, 'alice', 'large', Buffer.alloc(2 * 1024 * 1024 + 1)), /attachment_size/);
});

test('ACP end_turn without an answer does not report a successful human interaction', async t => {
  const { app, cmd, chat, state } = team(t, { chatEngines: engineFixture(t) });
  await app.inspect('antigravity');
  cmd('bob', 'bot', { name: 'Bob', provider: 'antigravity', model: 'gem' });
  await chat('bob', 'mock-empty-reply');
  await until(() => state('bob')?.review);
  assert.equal(state('bob')?.review?.reason, 'empty_response');
});

test('same-project peer assignment delegates only the chosen original and preserves its source across continuation', async t => {
  const { app, cmd, l, store, task, worker, control, state, replies } = team(t);
  const sid = cmd('human', 'project', { name: 'Study', projectId: 'study' }).sessionId;
  const peer = cmd(sid, 'bot', { projectId: 'study', name: 'Reviewer' });
  const ids = ['allowed', 'private'].map(s => upload(app, sid, s + '.txt', Buffer.from(s)));
  await store.fromDevice('server', () => app.command({
    id: 'original', sessionId: sid, kind: 'message', text: 'review', attachments: ids,
  }));
  await until(() => replies(sid).length && !state(sid)?.active);
  const first = task(sid, 'Review', 'deliver', {
    basedOn: [{messageId:'original',version:1}], attachmentIds:[ids[0]], ownerId: peer.memberId,
  });
  await until(() => l.task(first).status === 'submitted' && !state(worker(first).sessionId)?.active);
  assert.equal(worker(first).creatorId, peer.memberId);
  assert.deepEqual(app.work.taskMaterials(l.task(first)).map(r=>r.id), [ids[0]]);
  assert.throws(() => app.work.taskMaterials(l.task(first), [ids[1]!]), /attachment_not_ready/);
  control(peer.sessionId, first, 'accept');
  await until(() => state(worker(first).sessionId)?.archived);
  const next = task(sid, 'Check again', 'hold', {
    mode: 'continue', previousTaskId: first, ownerId: peer.memberId,
  });
  await until(() => !!l.task(next).executorId && !!state(worker(next).sessionId)?.active);
  assert.equal(worker(first).id, worker(next).id);
  await until(() => l.state(worker(next).sessionId)?.active?.phase === 'running');
  const m = worker(next);
  const read = materialTool(app.work, m, l.state(m.sessionId)!);
  assert.equal(JSON.parse(await read.run({ id: ids[0] }, new AbortController().signal)).text, 'allowed');
});
