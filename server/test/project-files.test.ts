import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverFolders } from '../src/project-files.ts';
import { tmpdir } from 'node:os';
import {
  chmodSync,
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

test('project reads revalidate every chunk and reject stale, hidden and linked content', async (t) => {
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
  const head = await read(large!.name, large!.revision);
  assert.equal(Buffer.from(head.content, 'base64').length, 256 * 1024);
  const tail = await read(large!.name, large!.revision, 32 * 1024 * 1024);
  assert.equal(tail.content, 'AA==');
  truncateSync(join(root, 'large'), 1);
  await assert.rejects(read(large!.name, large!.revision), /project_file_changed/);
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
test('paired devices resolve inline files against the speaker, bound originals and isolated thumbnails', async t => {
  const { app, cmd, server, pair } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('ios');
  cmd('home', 'project', { projectId: 'papers', name: 'Papers' });
  cmd('personal', 'bot', { name: 'Other' });
  const root = app.work.files.workspace({ kind: 'project', id: 'papers' });
  const { default: sharp } = await import('sharp');
  const original = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#287890' } })
    .png().toBuffer();
  const name = '样本 A.png';
  const path = join(root, name);
  writeFileSync(path, original, { mode: 0o600 });
  writeFileSync(join(root, 'test.xlsx'), 'sample');
  writeFileSync(join(root, 'fake.png'), '<svg/>');
  symlinkSync(path, join(root, 'alias.png'));
  const link = (file: string, preview = true, memberId = app.work.ledger.project('papers').coordinatorId) =>
    request<Awaited<ReturnType<typeof app.work.files.link>>>(c, '/file-link', { memberId, path: file, preview });
  const picture = await link(name);
  const bot = app.work.ledger.actor('personal')!;
  const base = app.work.files.workspace(bot.scope);
  const dir = join(base, 'image-test');
  mkdirSync(dir);
  chmodSync(dir, 0o775);
  const child = join(dir, name);
  writeFileSync(child, original);
  chmodSync(child, 0o664);
  const relative = 'image-test/' + name;
  const thumb = await link(relative,true,bot.id);
  assert.ok(thumb.thumbnail);
  const detail = await link(relative,false,bot.id);
  const url = '/project-files?memberId=' + bot.id + '&path=' + encodeURIComponent(relative) +
    '&offset=0&revision=' + detail.item.revision;
  assert.deepEqual(Buffer.from((await request<{content:string}>(c,url)).content,'base64'),original);
  const list = () => request<{items:{name:string}[]}>(c,'/project-files?memberId='+bot.id+'&path=image-test');
  assert.equal((await list()).items[0]?.name,name);
  chmodSync(child,0o666);
  await assert.rejects(request(c,url),/project_file_unavailable/);
  assert.equal((await list()).items.length,0);
  chmodSync(child,0o664);
  chmodSync(dir,0o777);
  await assert.rejects(link(relative,true,bot.id),/project_file_unavailable/);
  chmodSync(dir,0o775);
  chmodSync(base,0o770);
  await assert.rejects(link(relative,false,bot.id),/project_file_unavailable/);
  chmodSync(base,0o700);
  assert.ok(picture.thumbnail);
  const meta = await sharp(Buffer.from(picture.thumbnail, 'base64')).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 416);
  assert.equal(meta.height, 312);
  assert.equal(picture.item.bytes, original.length);
  assert.deepEqual((await link(path, false)).item, picture.item);
  assert.equal((await link('test.xlsx', false)).item.name, 'test.xlsx');
  assert.equal((await link('fake.png')).thumbnail, undefined);
  for (const invalid of ['alias.png', '../outside.png', '.hidden.png', '/etc/passwd', 'dir_012345678901234567/p.png'])
    await assert.rejects(link(invalid));
  await assert.rejects(link(path, true, 'personal'));
  await assert.rejects(request(c, '/file-link', {memberId: 'home', path: name, preview: true, server:'1'}));
  const originalUrl = '/project-files?projectId=papers&path=' + encodeURIComponent(name) +
    '&offset=0&revision=' + picture.item.revision;
  assert.deepEqual(Buffer.from((await request<{content:string}>(c, originalUrl)).content,'base64'),original);
  writeFileSync(path, 'new');
  await assert.rejects(request(c, originalUrl), /project_file_changed/);
  linkSync(path, join(root, 'another.png'));
  await assert.rejects(link(name));
});

test('reply links recover one missing parent only for an unambiguous workspace-relative directory', async t => {
  const { app, cmd, server, pair, script } = await connected(t);
  t.after(() => server.close());
  const { c } = await pair('ios');
  cmd('home', 'project', { projectId: 'album', name: 'Album' });
  cmd('elsewhere', 'bot', {name: 'Other'});
  const memberId = app.work.ledger.project('album').coordinatorId;
  const sid = app.work.ledger.member(memberId).sessionId;
  const scope = { kind: 'project', id: 'album' } as const;
  const root = app.work.files.workspace(scope);
  const folder = 'sample frames';
  const path = folder + '/步骤 1.png';
  mkdirSync(join(root,'notes',folder), {recursive:true});
  const { default: sharp } = await import('sharp');
  const bytes = await sharp({create:{width:24,height:24,channels:3,background:'#aff'}}).png().toBuffer();
  writeFileSync(join(root,'notes',path),bytes);
  const link = (path: string, preview = false, id = memberId) =>
    request<Awaited<ReturnType<typeof app.work.files.link>>>(c,'/file-link',{memberId:id,path,preview});
  const check = async (...paths: string[]) => JSON.parse(await script(sid,'file_link_check',{paths}));
  assert.deepEqual(await check(path,'notes/'+path,'missing.png'),[
    {path:'notes/'+path},{path:'notes/'+path},{error:'project_file_unavailable'}]);
  assert.deepEqual(await check('/outside.png','dir_012345678901234567/'+path),
    [{error:'invalid_project_path'},{error:'invalid_project_path'}]);
  const result = await link(path);
  assert.equal(result.path, 'notes/' + path);
  assert.ok((await link(path,true)).thumbnail);
  const read = () => request<{content:string}>(c, '/project-files?projectId=album&path=' +
    encodeURIComponent(result.path) + '&offset=0&revision=' + result.item.revision);
  assert.deepEqual(Buffer.from((await read()).content,'base64'),bytes);
  await assert.rejects(link(path,false,'elsewhere'));
  await assert.rejects(link(join(root,path)));
  await assert.rejects(link('步骤 1.png'));
  await assert.rejects(app.work.files.link(scope,path,false,true));
  await assert.rejects(link('../'+path));
  await assert.rejects(link('dir_012345678901234567/'+path));
  symlinkSync(join(root,'notes',folder),join(root,folder));
  await assert.rejects(link(path),/project_file_unavailable/);
  renameSync(join(root,folder),join(root,'alias'));
  mkdirSync(join(root,'second',folder),{recursive:true});
  writeFileSync(join(root,'second',path),'different');
  await assert.rejects(link(path),/project_link_ambiguous/);
  assert.deepEqual(await check(path),[{error:'project_link_ambiguous'}]);
  mkdirSync(join(root,folder));
  await assert.rejects(link(path),/project_file_unavailable/);
  writeFileSync(join(root,path),'exact');
  assert.equal((await link(path)).path,path);
  mkdirSync(join(root,'notes','alternate'));
  symlinkSync(join(root,path),join(root,'notes','alternate','test.png'));
  await assert.rejects(link('alternate/test.png'),/project_file_unavailable/);
  writeFileSync(join(root,'notes','alternate','real.png'),bytes);
  assert.equal((await link('alternate/real.png')).path,'notes/alternate/real.png');
  for (let i=0;i<34;i++) mkdirSync(join(root,'folder'+i));
  await assert.rejects(link('alternate/real.png'),/project_file_unavailable/);
  writeFileSync(join(root,'notes',path),'changed');
  await assert.rejects(read(),/project_file_changed/);
});

test('generated images require the exact Codex receipt, member and native filename on every read', async t => {
  const {imageReceipts} = await import('./generated-fixture.ts');
  const {app,cmd,server,admin,l} = await connected(t);
  t.after(()=>server.close());
  cmd('test','bot',{name:'A'});
  cmd('other','bot',{name:'B'});
  const memberId = l.actor('test')!.id;
  const other = l.actor('other')!.id;
  const {path,generated,file,png} = (await imageReceipts(t, app,'test',5))[0]!;
  const link = {memberId,path,generated,preview:true};
  const result = await request<{item:{revision:string;name:string};thumbnail:string}>(admin,'/file-link',link);
  assert.ok(result.thumbnail);
  assert.equal(result.item.name,path);
  assert.ok(!JSON.stringify(result).includes('exec-test'));
  const read = (member:string) => request<{content:string}>(admin,
    '/project-files?memberId='+member+'&path='+path+'&generated='+generated+'&revision='+result.item.revision+'&offset=0');
  assert.deepEqual(Buffer.from((await read(memberId)).content,'base64'),png);
  await assert.rejects(read(other),/project_file_unavailable/);
  for(const invalid of [{memberId:other},{generated:String(Number(generated)-1)},{path:'../a.png'},{generated:'../test'}])
    await assert.rejects(request(admin,'/file-link',{...link,...invalid}),/project_file_unavailable/);
  app.store.transaction(() => {
    for(let i=0;i<265;i++) app.store.append('test',{type:'tool.delta',turnId:'generated',itemId:'other',text:'a'},'codex');
  });
  const loaded=await request<{tools:{tool:string}[]}>(admin,'/timeline?sessionId=test');
  assert.equal(loaded.tools.filter(e=>e.tool==='imageGeneration').length,5);
  writeFileSync(file,png.subarray(0,50));
  await assert.rejects(read(memberId),/project_file_changed/);
  renameSync(file,file+'.moved');
  symlinkSync(file+'.moved',file);
  await assert.rejects(request(admin,'/file-link',link),/project_file_unavailable/);
});
