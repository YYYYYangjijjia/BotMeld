import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readdirSync, symlinkSync, renameSync, readFileSync, lstatSync } from 'node:fs';
import { connected, request } from './connected.ts';
import type { Uploads } from '../src/uploads.ts';
import { until } from './util.ts';
import { upload } from './material-fixture.ts';

const path = '/attachments';
const id1 = '1'.repeat(32),
  id2 = '2'.repeat(32);
const part = (id: string, data: Buffer, offset = 0) => ({
  kind: 'append',
  id,
  offset,
  content: data.toString('base64'),
});
const begin = (id: string, data: Buffer, name = '数据样本.csv') => ({
  kind: 'begin',
  id,
  sessionId: 'alice',
  name,
  bytes: data.length,
  hash: createHash('sha256').update(data).digest('hex'),
});
const msg = (id: string, attachments: string[], sessionId = 'alice') => ({
  kind: 'message',
  sessionId,
  text: 'check-upload',
  attachments,
  id,
});
type List = ReturnType<Uploads['list']>;

test('only the sending device and conversation can bind a staged upload, partial retries and message replay are safe', async (t) => {
  const { app, pair, admin, server, replies, state, store } = await connected(t);
  t.after(() => server.close());
  app.work.register('alice');
  app.work.register('bob');
  const { c } = await pair('windows');
  const { c: other } = await pair('ios');
  const data = randomBytes(300000);
  const content = begin(id1, data);
  const post = (obj: unknown) => request<{ offset: number; ready: boolean }>(c, path, obj);
  await assert.rejects(request(c, path, content, true), /unauthorized/);
  assert.equal((await post(content)).offset, 0);
  await assert.rejects(request(other, path, part(id1, data.subarray(0, 10))), /attachment_not_found/);
  assert.deepEqual((await request<List>(other, path)).items, []);
  assert.equal((await post(part(id1, data.subarray(0, 230000)))).offset, 230000);
  await assert.rejects(post(part(id1, data.subarray(0, 1))), /attachment_offset/);
  await assert.rejects(request(c, '/messages', msg('early', [id1])), /attachment_not_ready/);
  assert.equal((await post(content)).offset, 230000);
  assert.equal((await post(part(id1, data.subarray(230000), 230000))).ready, true);
  assert.equal((await post(content)).offset, data.length);
  const image = Buffer.from('89504e470d0a1a0a0088', 'hex');
  await post(begin(id2, image, '图.png'));
  await post(part(id2, image));
  await assert.rejects(request(c, '/messages', msg('duplicate', [id2, id2])), /invalid_attachment/);
  await assert.rejects(request(c, '/messages', msg('bob_upload', [id1], 'bob')), /attachment_not_ready/);
  await assert.rejects(request(other, '/messages', msg('other', [id1])), /attachment_not_ready/);
  await assert.rejects(
    request(c, '/messages', { ...msg('task', [id1]), taskId: 'task' }),
    /invalid_attachment_target/,
  );
  const send = () => request(c, '/messages', msg('photo', [id1, id2]));
  const receipt = await send();
  assert.deepEqual(await send(), receipt);
  await assert.rejects(request(c, '/messages', msg('replay', [id1])), /attachment_not_ready/);
  const list = async () => request<List>(other, path + '?sessionId=alice');
  const one = async () => (await list()).items.find((x) => x.id === id1)!;
  const change = async (kind: string, extra = {}) =>
    request(other, path, { kind, id: id1, version: (await one()).version, ...extra });
  assert.equal((await list()).used, data.length + image.length);
  await until(() => replies('alice').length && !state('alice')?.active);
  assert.equal(replies('alice')[0]?.text, '300000 file, 10 image');
  const timeline = app.messages.page('alice').messages;
  assert.equal(timeline[0]!.attachments?.[0]?.name, content.name);
  assert.doesNotMatch(JSON.stringify([timeline, store.after(0, 100)]), /\.botmeld-uploads|89504e470d0a/);
  const reader = '3'.repeat(32);
  const read = async (offset: number) =>
    Buffer.from(
      (await request<{ content: string }>(admin, path, { kind: 'read', id: id1, offset, reader })).content,
      'base64',
    );
  const old = await one();
  const a = await read(0);
  await assert.rejects(change('remove'), /attachment_busy/);
  assert.deepEqual(Buffer.concat([a, await read(a.length)]), data);
  await assert.rejects(
    request(other, path, { kind: 'remove', id: id1, version: old.version }),
    /stale_attachment/,
  );
  await change('pin', { pinned: true });
  await assert.rejects(change('remove'), /attachment_pinned/);
  await change('pin', { pinned: false });
  await change('remove');
  assert.equal((await list()).used, image.length);
  await assert.rejects(read(0), /attachment_not_found/);
  assert.equal(app.messages.page('alice').messages[0]!.attachments?.length, 2);
  assert.equal(app.messages.page('alice').messages[0]!.attachments?.[0]?.removed, true);
  await assert.rejects(post(content), /attachment_conflict/);
});

test('private queue preserves files through corrections and protects busy attachments, withdrawal drops references', async (t) => {
  const { app, server, admin, state, replies, chat } = await connected(t);
  t.after(() => server.close());
  await chat('alice', 'check-config');
  await until(() => replies('alice').length && !state('alice')?.active);
  await app.command({ kind: 'pause', id: 'pause', sessionId: 'alice' });
  const upload = async (id: string) => {
    const data = Buffer.from('synthetic');
    await request(admin, path, begin(id, data));
    await request(admin, path, part(id, data));
  };
  await upload(id1);
  await upload(id2);
  await request(admin, '/messages', { ...msg('draft', [id1]), text: 'first' });
  await request(admin, '/messages', msg('cancel', [id2]));
  const r = (await request<List>(admin, path + '?id=' + id1)).items[0]!;
  await assert.rejects(
    request(admin, path, { kind: 'remove', id: id1, version: r.version }),
    /attachment_busy/,
  );
  await request(admin, '/messages', {
    kind: 'edit',
    id: 'edit_it',
    messageId: 'draft',
    version: 1,
    sessionId: 'alice',
    text: 'check-upload',
  });
  await request(admin, '/messages', {
    kind: 'withdraw',
    id: 'cancel_it',
    messageId: 'cancel',
    version: 1,
    sessionId: 'alice',
  });
  const last = app.messages.page('alice').messages.at(-1);
  assert.ok(last?.withdrawn && !last.attachments);
  await app.command({ kind: 'resume', id: 'resume', sessionId: 'alice' });
  await until(() => replies('alice').length === 2 && !state('alice')?.active);
  assert.equal(replies('alice').at(-1)?.text, '9 file');
});

test('bounded uploads reject malformed names, wrong checksum and symlink substitution, only expired drafts are reaped', async (t) => {
  let time = Date.now();
  const { app, server, admin, root } = await connected(t, () => time);
  t.after(() => server.close());
  app.work.register('alice');
  const data = Buffer.from('safe');
  const post = (o: unknown) => request(admin, path, o);
  const dir = join(root, '.botmeld-uploads');
  const config = begin(id1, data);
  await assert.rejects(post({ ...config, name: '../outside' }), /invalid_attachment/);
  await assert.rejects(post({ ...config, sessionId: 'unknown' }), /invalid_attachment_target/);
  await assert.rejects(post({ ...config, bytes: 128 * 1024 * 1024 + 1 }), /attachment_size/);
  await post(config);
  await assert.rejects(post(part(id1, Buffer.from('fail'))), /attachment_checksum/);
  assert.deepEqual(readdirSync(dir), []);
  await post(config);
  await post(part(id1, data.subarray(0, 1)));
  time += 24 * 60 * 60 * 1000 + 1;
  await post(begin(id2, data));
  await post(part(id2, data));
  const [file, ...other] = readdirSync(dir);
  assert.deepEqual(other, []);
  const p = join(dir, file!);
  assert.equal(lstatSync(p).mode & 0o077, 0);
  renameSync(p, join(root, 'valuable'));
  symlinkSync(join(root, 'valuable'), p);
  await assert.rejects(request(admin, '/messages', msg('invalid', [id2])), /attachment_missing/);
  const item = (await request<List>(admin, path)).items[0]!;
  await assert.rejects(post({ kind: 'remove', id: id2, version: item.version }), /attachment_missing/);
  assert.deepEqual(readFileSync(join(root, 'valuable')), data);
});

test('device administrators can change shared cache capacity without evicting files or losing reservations', async t => {
  const { app, pair, admin, server } = await connected(t);
  t.after(() => server.close());
  app.work.register('alice');
  const { c } = await pair('ios');
  const { c: second } = await pair('windows', true);
  const set = (limitMiB: number, revision = 0) => ({ kind: 'configure', limitMiB, revision });
  const initial = await request<List>(admin, path);
  assert.equal(initial.limit, 512 * 1048576);
  await assert.rejects(request(c, path, set(1)), /device_admin_required/);
  for (const invalid of [0, -1, 3.5, 32769])
    await assert.rejects(request(admin, path, set(invalid)), /invalid_cache_limit/);
  await request(admin, path, set(2));
  assert.equal((await request<List>(c, path)).limit, 2 * 1048576);
  await assert.rejects(request(second, path, set(1)), /stale_settings/);
  await request(c, path, begin(id1, Buffer.alloc(1048577)));
  await assert.rejects(request(admin, path, set(1, 1)), /cache_limit_in_use/);
  const next = begin(id2, Buffer.alloc(1048576));
  await assert.rejects(request(second, path, next), /attachment_quota/);
  await request(second, path, set(4, 1));
  await request(second, path, next);
  const end = await request<List>(c, path);
  assert.equal(end.revision, 2);
  assert.equal(end.used, 2097153);
  assert.equal(end.items[0]?.id, id1);
});

test('only management can save to the originating writable project, without overwriting paths or dropping originals', async t => {
  let now = Date.now();
  const { app, cmd, pair, admin, server, replies, state } = await connected(t, () => now);
  t.after(() => server.close());
  const sid = cmd('global', 'project', { name: 'Test', projectId: 'sample' }).sessionId;
  const file = Buffer.from('project sample');
  const id = upload(app, sid, 'original.csv', file);
  const draft = upload(app, sid, 'unused.csv', Buffer.from('unused'));
  const row = () => app.uploads.list('server', sid, id).items[0]!;
  const save = () => ({ kind: 'save', id, version: row().version });
  await assert.rejects(request(admin, path, save()), /attachment_not_ready/);
  await request(admin, '/messages', { ...msg('projectMessage', [id], sid), text: 'hello' });
  await until(() => replies(sid).length && !state(sid)?.active);
  const other = await pair('windows');
  await assert.rejects(request(other.c, path, save()), /device_admin_required/);
  await assert.rejects(request(admin, path, { ...save(), path: '/other' }), /unknown_field/);
  const saved = await request<{path:string}>(admin, path, save());
  assert.equal(saved.path, 'attachment-' + id + '.csv');
  const dest = join(app.work.files.workspace({ kind: 'project', id: 'sample' }), saved.path);
  assert.deepEqual(readFileSync(dest), file);
  await assert.rejects(request(admin, path, save()), /attachment_conflict/);
  now += 100 * 86_400_000;
  await app.sweep();
  assert.equal(app.uploads.list('server', sid, draft).items.length, 0);
  assert.equal(row().id, id);
  await request(admin, path, { ...save(), kind: 'remove' });
  assert.deepEqual(readFileSync(dest), file);
});
