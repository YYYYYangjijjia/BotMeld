import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverFolders } from '../src/project-files.ts';
import { tmpdir } from 'node:os';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  linkSync,
  renameSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { connected, request } from './connected.ts';

test('project reads revalidate every chunk and reject stale, hidden, oversized and linked content', async (t) => {
  const { app, cmd, server, pair } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('windows');
  cmd('home', 'project', { projectId: 'papers', name: 'Papers' });
  const root = app.work.files.workspace({ kind: 'project', id: 'papers' });
  const path = join(root, 'chart.pdf');
  const original = Buffer.alloc(300000, 17);
  writeFileSync(path, original, { mode: 0o600 });
  writeFileSync(join(root, 'credentials.json'), 'private', { mode: 0o600 });
  writeFileSync(join(root, 'empty'), '', { mode: 0o600 });
  writeFileSync(join(root, 'large'), '', { mode: 0o600 });
  truncateSync(join(root, 'large'), 32 * 1024 * 1024 + 1);
  const endpoint = '/project-files?projectId=papers';
  const list = async () =>
    (await request<{ items: { name: string; revision: string }[] }>(c, endpoint)).items;
  const read = (name: string, revision: string, offset = 0) =>
    request<{ offset: number; content: string }>(
      c,
      endpoint + '&path=' + encodeURIComponent(name) + '&revision=' + revision + '&offset=' + offset,
    );
  const [file, empty, large] = await list();
  assert.equal(file?.name, 'chart.pdf');
  assert.equal(empty?.name, 'empty');
  assert.equal((await read(empty!.name, empty!.revision)).content, '');
  await assert.rejects(read(large!.name, large!.revision), /project_file_too_large/);
  await assert.rejects(read('credentials.json', file!.revision), /invalid_project_path/);
  await assert.rejects(read(file!.name, 'bad'), /invalid_project_path/);
  await assert.rejects(read(file!.name, file!.revision, original.length), /project_file_changed/);
  const first = await read(file!.name, file!.revision);
  const bytes = Buffer.from(first.content, 'base64');
  assert.equal(bytes.length, 256 * 1024);
  const second = await read(file!.name, file!.revision, bytes.length);
  assert.equal(second.offset, bytes.length);
  assert.deepEqual(Buffer.concat([bytes, Buffer.from(second.content, 'base64')]), original);
  writeFileSync(path, Buffer.alloc(original.length, 31));
  await assert.rejects(read(file!.name, file!.revision, bytes.length), /project_file_changed/);
  const changed = (await list())[0]!;
  renameSync(path, join(root, 'other'));
  writeFileSync(path, original, { mode: 0o600 });
  await assert.rejects(read(changed.name, changed.revision), /project_file_changed/);
  symlinkSync(path, join(root, 'symlink'));
  linkSync(path, join(root, 'hardlink'));
  for (const name of ['chart.pdf', 'symlink', 'hardlink'])
    await assert.rejects(read(name, file!.revision), /project_file_unavailable/);
});

test('server directories are pinned, read-only and only visible on a managing device', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-folder-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const library = join(dir, 'Library');
  mkdirSync(library, { mode: 0o700 });
  assert.throws(() => serverFolders('/', []), /repository_configuration/);
  assert.throws(() => serverFolders(library, [join(library, 'state')]), /repository_configuration/);
  const { app, w, l, pair, server } = await connected(
    t,
    Date.now,
    [],
    undefined,
    undefined,
    serverFolders(library, []),
  );
  t.after(() => server.close());
  const owner = (await pair('windows', true)).c;
  const guest = (await pair('android')).c;
  assert.equal((await request<{ serverFolders: boolean }>(guest, '/workspace')).serverFolders, false);
  const endpoint = '/project-files?server=1&path=';
  await assert.rejects(request(guest, endpoint), /device_admin_required/);
  writeFileSync(join(library, 'work.md'), 'owner', { mode: 0o600 });
  writeFileSync(join(library, '.env'), 'hidden');
  const { items } = await request<{ items: { name: string; revision: string }[] }>(
    owner,
    endpoint + 'Library',
  );
  assert.deepEqual(
    items.map((x) => x.name),
    ['work.md'],
  );
  const chunk = endpoint + 'Library/work.md&offset=0&revision=' + items[0]!.revision;
  await assert.rejects(request(guest, chunk), /device_admin_required/);
  assert.equal(
    (await request<{ content: string }>(owner, chunk)).content,
    Buffer.from('owner').toString('base64'),
  );
  for (const path of ['Library/../state', '/etc', 'Library/.env', 'Library&projectId=x'])
    await assert.rejects(request(owner, endpoint + path), /invalid_project_path|invalid_query/);
  w.register('papers', 'Papers');
  const m = l.actor('papers')!;
  const base = app.work.files.workspace(m.scope);
  writeFileSync(join(base, 'work.md'), 'member', { mode: 0o600 });
  assert.equal(
    (await request<{ text: string }>(guest, '/project-files?memberId=' + m.id + '&path=work.md')).text,
    'member',
  );
  renameSync(library, library + '-old');
  mkdirSync(library, { mode: 0o700 });
  await assert.rejects(request(owner, endpoint + 'Library'), /repository_changed/);
});
