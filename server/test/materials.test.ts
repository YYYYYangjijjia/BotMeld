import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { engineFixture } from './chat-fixture.ts';
import { team } from './team.ts';
import { until } from './util.ts';
import { materialTool, pdfText } from '../src/materials.ts';
import { paper, upload } from './material-fixture.ts';
import { dialog } from './dialog.ts';

test('managed chats receive text and native images, only the explicitly delegated file reaches each independent Worker', async (t) => {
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
  assert.equal(frames.find((f) => f.blocks?.[1].source)?.blocks[1].source.media_type, 'image/png');
  assert.equal(frames.find((f) => f.blocks?.[1].mimeType)?.blocks[1].mimeType, 'image/jpeg');
  const delegated = frames.filter(({ text }) => text.startsWith('Execute the following'));
  assert.equal(delegated.length, 2);
  for (const { text } of delegated) {
    assert.match(text, /review-资料/);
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
  const prompt = app.messages.render(state, work, [], { textBytes: 0, imageBytes: 0 });
  assert.match(prompt, /"nextOffset":4095/);
  assert.match(prompt, /image_input_unsupported/);
  assert.match(prompt, /unsupported_binary/);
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
  await assert.rejects(read(txt, { path: '/other' }), /unknown_field/);
  await assert.rejects(read('a'.repeat(32)), /attachment_not_ready/);
  if (pdfText) {
    assert.equal(JSON.parse(await read(pdf, { page: 1 })).text, 'PageMarker');
    await assert.rejects(read(pdf, { page: 2 }), /pdf_page_unavailable/);
  }
  const pending = read(txt);
  const edit = { id: 'remove', sessionId: 'alice' };
  store.reserve(edit.id, edit.sessionId, 'test2');
  app.messages.accept(state, { ...edit, kind: 'withdraw', messageId: 'input', version: 1 }, edit);
  await assert.rejects(pending, /attachment_not_ready/);
  await assert.rejects(read(txt), /attachment_not_ready/);
});
